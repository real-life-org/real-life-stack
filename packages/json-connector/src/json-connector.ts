import {
  applyPagination,
  canonicalItem,
  findRelatedItems,
  matchesFilter,
  shallowEqual,
  sortNewestFirst,
  type DataInterface,
  type Item,
  type ItemFilter,
  type Observable,
  type RelatedItemsOptions,
  type RelationCapable,
  type Unsubscribe,
  type User,
  type UserLookup,
} from "@real-life/data-interface"
import type { JsonSource, SourceError, SourceStatus } from "./document.js"
import { validateDocument, type CheckedDocument } from "./validate.js"

export interface JsonConnectorOptions {
  /** The documents to read; their items form one space, in this order. */
  sources: JsonSource[]
  /** For tests and special transports; default `globalThis.fetch`. */
  fetch?: typeof fetch
  /** Largest accepted response body in bytes, counted while reading; default 5 MiB. */
  maxBytes?: number
  /** Time for one request including its body; default 15 s. A source may set its own. */
  timeoutMs?: number
}

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 15_000

/** A checked document as it came, before its items are frozen. */
interface Checked {
  checked: CheckedDocument
  /** Canonical JSON of every item, by id: equal content keeps the object. */
  keys: Map<string, string>
  /** Canonical JSON of every user, by id: the same user in two sources must agree. */
  userKeys: Map<string, string>
  /** ETag and Last-Modified of the response; sent again only once this document was shown. */
  validators: Validators
}

/** A checked document of one source with its frozen items, ready to show. */
interface Prepared extends Checked {
  items: Item[]
  users: User[]
  /** When this document was first shown. */
  takenAt?: string
}

interface Validators {
  etag?: string
  lastModified?: string
}

/** What keeps a document from applying: an id another source shows. */
interface Conflict {
  other: Runtime
  id: string
}

type Outcome =
  | { kind: "document"; document: Checked }
  /** `confirms`: the shown state whose validators the request sent, or null when it sent none. */
  | { kind: "not-modified"; confirms: Prepared | null }
  | { kind: "error"; error: SourceError }

interface Runtime {
  readonly id: string
  readonly url: string
  readonly transform: ((raw: unknown) => unknown) | undefined
  readonly intervalMs: number | undefined
  /** Time for one request of this source; the connector's unless the source sets its own. */
  readonly timeoutMs: number
  /** The next interval request, while one is planned. */
  timer: ReturnType<typeof setTimeout> | null
  /** Its answer to the first attempt, until the first picture is drawn. */
  first: Prepared | null
  /** What it shows. */
  shown: Prepared | null
  /** A newer document that waits because another source shows one of its ids. */
  waiting: Prepared | null
  /** The error of the last attempt, while it is the last word. */
  lastError: SourceError | null
  /** The one open request; a further load joins it. */
  inflight: { controller: AbortController; done: Promise<void> } | null
  /** A load asked for during the first load, after this source's first attempt: runs after the first picture. */
  deferred: { done: Promise<void>; start: () => void } | null
  firstSettled: boolean
  status: SourceStatus
  warned: string | null
}

interface LiveQuery {
  /** In #publish: take the new state; true when it changed. */
  update(): boolean
  /** After #publish: tell the subscribers that are still subscribed, if the value differs from what they were told. */
  notify(): void
  /** Drop every subscriber (dispose). */
  release(): void
}

/**
 * Read-only connector for JSON documents over HTTP (docs/spec/13-json-connector.md).
 * Implements the core contract, relations and user lookup; it never writes.
 */
export class JsonConnector implements DataInterface, RelationCapable, UserLookup {
  readonly #sources: readonly Runtime[]
  readonly #fetch: typeof fetch
  readonly #maxBytes: number

  #started = false
  #disposed = false
  /** Changes with every state change; lets an unsubscribed observable catch up on read. */
  #version = 0
  #items: Item[] = []
  #byId = new Map<string, Item>()
  #users = new Map<string, User>()
  readonly #live = new Set<LiveQuery>()
  /** Active observables by query, so the same query gets the same reference (reaktivitaet.md). */
  readonly #shared = new Map<string, Set<Observable<unknown>>>()
  #flushScheduled = false
  /** Active views changed by a publication and not yet told. */
  readonly #pending = new Set<LiveQuery>()
  /** True only inside #publish: the one place that writes the visible state. */
  #writing = false
  /**
   * What runs after the publication under way: notifications, warnings,
   * waiting getters, deferred loads. `afterDispose`: whether it still runs
   * once dispose() was called (by an earlier step, say); only settling
   * waiting promises does.
   */
  #afterwards: { step: () => void; afterDispose: boolean }[] = []
  #stopWatchingVisibility: (() => void) | null = null
  /** Whether the page's visibility is watched; without it the interval runs regardless. */
  #watchingVisibility = false
  /** Whether the first picture is drawn (spec 13: nothing shows before). */
  #pictured = false
  #settlePicture = () => {}
  readonly #picture = new Promise<void>((resolve) => { this.#settlePicture = resolve })

  constructor(options: JsonConnectorOptions) {
    // The whole configuration is checked here, once; nothing later checks again.
    const config = readOptions(options)
    this.#maxBytes = config.maxBytes
    const injected = config.fetch
    this.#fetch = injected ?? ((input, init) => globalThis.fetch(input, init))
    this.#sources = config.sources.map((source) => {
      return {
        ...source,
        timeoutMs: source.timeoutMs ?? config.timeoutMs,
        timer: null,
        first: null,
        shown: null,
        waiting: null,
        lastError: null,
        inflight: null,
        deferred: null,
        firstSettled: false,
        status: Object.freeze({ id: source.id, state: "loading" as const }),
        warned: null,
      }
    })
  }

  // --- Lifecycle ---

  /** Starts the first request of every source and returns without waiting for the network. */
  async init(): Promise<void> {
    if (this.#started || this.#disposed) return
    this.#started = true
    this.#watchVisibility()
    for (const source of this.#sources) void this.#load(source)
  }

  /** Aborts open requests; afterwards no observable changes or calls anyone any more. */
  async dispose(): Promise<void> {
    this.#assertOutside()
    if (this.#disposed) return
    this.#disposed = true
    for (const source of this.#sources) {
      source.inflight?.controller.abort()
      if (source.timer !== null) clearTimeout(source.timer)
      source.timer = null
      source.deferred?.start()
    }
    this.#settlePicture()
    this.#stopWatchingVisibility?.()
    this.#stopWatchingVisibility = null
    for (const query of this.#live) query.release()
    this.#live.clear()
    this.#shared.clear()
  }

  /**
   * Loads one source again, or all. A request already under way is not
   * doubled: the call waits for it. Never rejects because of the source;
   * the outcome is in {@link observeSourceStatus}.
   */
  async refresh(sourceId?: string): Promise<void> {
    if (this.#disposed) return
    // Without init() nothing loads (spec 13).
    if (!this.#started) throw new Error("JsonConnector: call init() first; refresh() does not start the connector")
    const sources = sourceId === undefined ? this.#sources : this.#sources.filter((s) => s.id === sourceId)
    if (sources.length === 0) throw new Error(`unknown source: ${sourceId}`)
    await Promise.all(sources.map((source) => this.#load(source)))
  }

  // --- Items ---

  async getItems(filter?: ItemFilter): Promise<Item[]> {
    const own = copyFilter(filter)
    await this.#firstPicture()
    // Frozen like every list the connector hands out; the DataInterface types it Item[].
    return Object.freeze(this.#select(own)) as Item[]
  }

  async getItem(id: string): Promise<Item | null> {
    await this.#firstPicture()
    return this.#byId.get(id) ?? null
  }

  observe(filter: ItemFilter): Observable<Item[]> {
    const own = copyFilter(filter)
    return this.#query(`items:${filterKey(own)}`, () => this.#select(own), () => this.#pictured)
  }

  observeItem(id: string): Observable<Item | null> {
    return this.#query(`item:${JSON.stringify(id)}`, () => this.#byId.get(id) ?? null, () => this.#pictured)
  }

  // --- Relations ---

  async getRelatedItems(itemId: string, predicate?: string, options?: RelatedItemsOptions): Promise<Item[]> {
    await this.#firstPicture()
    return Object.freeze(findRelatedItems(itemId, this.#items, predicate, options)) as Item[]
  }

  observeRelatedItems(itemId: string, predicate?: string, options?: RelatedItemsOptions): Observable<Item[]> {
    const own = options ? { ...options } : undefined
    const key = `related:${canonicalJson([itemId, predicate ?? null, own ?? null])}`
    return this.#query(key, () => findRelatedItems(itemId, this.#items, predicate, own), () => this.#pictured)
  }

  // --- Users ---

  async getUser(id: string): Promise<User | null> {
    await this.#firstPicture()
    return this.#users.get(id) ?? null
  }

  // --- Status (package API, not a capability) ---

  /** One status per source, in the order of the configuration. Always loaded. */
  observeSourceStatus(): Observable<SourceStatus[]> {
    return this.#query("status", () => this.#sources.map((s) => s.status), () => true)
  }

  // --- Loading ---

  #load(source: Runtime): Promise<void> {
    if (this.#disposed) return Promise.resolve()
    if (source.inflight) return source.inflight.done
    // During the first load each source answers once; a further request
    // of a source that has answered starts after the first picture.
    if (!this.#pictured && source.firstSettled) return this.#defer(source)
    if (source.timer !== null) clearTimeout(source.timer)
    source.timer = null
    // Registered, with the promise callers wait for, before the transport
    // is called: a refresh from inside fetch joins this request.
    let finish = () => {}
    const inflight = { controller: new AbortController(), done: new Promise<void>((resolve) => { finish = resolve }) }
    source.inflight = inflight
    void (async () => {
      let conditional = true
      for (;;) {
        // Every way out of a request, also a rejection nobody foresaw, ends in #commit.
        let outcome: Outcome
        try {
          outcome = await this.#fetchDocument(source, inflight.controller, conditional)
        } catch (cause) {
          outcome = failure("network", `request failed: ${describe(cause)}`)
        }
        // A 304 for a state that is no longer held asks once more, without validators.
        if (this.#commit(source, outcome) !== "reload") break
        inflight.controller = new AbortController()
        conditional = false
      }
      this.#plan(source)
    })().finally(finish)
    return inflight.done
  }

  #defer(source: Runtime): Promise<void> {
    if (!source.deferred) {
      let start = () => {}
      const done = new Promise<void>((resolve) => {
        start = () => {
          source.deferred = null
          resolve(this.#load(source))
        }
      })
      source.deferred = { done, start }
    }
    return source.deferred.done
  }

  /** Plans the next interval request, counted from the end of the last one. */
  #plan(source: Runtime): void {
    if (this.#disposed || !this.#pictured || source.intervalMs === undefined || source.inflight || source.timer !== null) return
    source.timer = setTimeout(() => {
      source.timer = null
      // A hidden page rests; becoming visible asks at once (#watchVisibility).
      if (!(this.#watchingVisibility && pageHidden())) void this.#load(source)
    }, source.intervalMs)
  }

  /**
   * Listens for the page becoming visible. Setting that up touches the
   * page (the global document, its listener); if any of it fails, init()
   * goes on, the interval runs without checking visibility, and one
   * warning says so. Otherwise a hidden page could stop the interval with
   * nothing to wake it.
   */
  #watchVisibility(): void {
    if (!this.#sources.some((s) => s.intervalMs !== undefined)) return
    try {
      if (typeof document === "undefined") return
      const page = document
      const onChange = () => {
        if (this.#disposed || pageHidden()) return
        for (const source of this.#sources) if (source.intervalMs !== undefined) void this.#load(source)
      }
      page.addEventListener("visibilitychange", onChange)
      this.#watchingVisibility = true
      this.#stopWatchingVisibility = () => {
        try {
          page.removeEventListener("visibilitychange", onChange)
        } catch {
          // Nothing to release then.
        }
      }
    } catch {
      this.#watchingVisibility = false
      try {
        console.warn("[json-connector] cannot watch page visibility; the interval runs without it")
      } catch {
        // A broken logger changes nothing here.
      }
    }
  }

  /** One request, ended by its answer, the timeout or dispose. Never rejects. */
  async #fetchDocument(source: Runtime, controller: AbortController, conditional: boolean): Promise<Outcome> {
    const timer = setTimeout(() => controller.abort(new DOMException("timeout", "TimeoutError")), source.timeoutMs)
    const stopped = new Promise<Outcome>((resolve) => {
      const onAbort = () => resolve(failure("network", abortMessage(controller.signal.reason, source.timeoutMs)))
      if (controller.signal.aborted) onAbort()
      else controller.signal.addEventListener("abort", onAbort, { once: true })
    })
    try {
      return await Promise.race([this.#request(source, controller.signal, conditional), stopped])
    } finally {
      clearTimeout(timer)
    }
  }

  async #request(source: Runtime, signal: AbortSignal, conditional: boolean): Promise<Outcome> {
    // The 304 answers exactly what was sent: remember which state that was.
    const sent = conditional ? source.shown : null
    const headers = conditionalHeaders(sent?.validators)
    const confirms = Object.keys(headers).length > 0 ? sent : null
    let response: Response
    try {
      this.#assertOutside()
      // no-store: the browser's HTTP cache never answers in place of the
      // source; the connector's own validators still go along.
      response = await this.#fetch(source.url, { signal, headers, cache: "no-store" })
    } catch (cause) {
      return failure("network", `request failed: ${describe(cause)}`)
    }
    // After the timeout or dispose nothing more is read and no app code runs.
    if (signal.aborted) return failure("network", "request aborted")
    if (response.status === 304) {
      void response.body?.cancel().catch(() => {})
      return { kind: "not-modified", confirms }
    }
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {})
      // i18n-exempt: technical detail for developers; an app words the error by its kind
      return { kind: "error", error: { kind: "http", message: `HTTP status ${response.status}`, httpStatus: response.status } }
    }
    const body = await readBody(response, this.#maxBytes, signal)
    if (!body.ok) return body.outcome
    if (signal.aborted) return failure("network", "request aborted")
    let raw: unknown
    try {
      raw = JSON.parse(body.text)
    } catch (cause) {
      return failure("parse", `response is not JSON: ${describe(cause)}`)
    }
    if (source.transform) {
      try {
        this.#assertOutside()
        // Called as a plain function, without this (README).
        const transform = source.transform
        raw = transform(raw)
      } catch (cause) {
        return failure("transform", `transform failed: ${describe(cause)}`)
      }
    }
    const checked = validateDocument(raw)
    if (!checked.ok) return { kind: "error", error: checked.error }
    const keys = new Map(checked.document.items.map((item) => [item.id, canonicalJson(item)]))
    const userKeys = new Map(checked.document.users.map((user) => [user.id, canonicalJson(user)]))
    return { kind: "document", document: { checked: checked.document, keys, userKeys, validators: validatorsOf(response) } }
  }

  /**
   * The one place where an answer changes the state, reached once per
   * request: the race in #fetchDocument ends it by its answer, the timeout
   * or dispose, whichever comes first, and a later answer reaches nothing.
   * Only then can the next request of the source start. Answers "reload"
   * when a 304 confirmed a state that is no longer the shown one.
   *
   * The new state is published in one step: what each source shows and
   * waits for, the statuses, the read indexes and the observable version.
   * Only after that does anything run that can reach foreign code
   * (warnings, waiting getters, deferred fetches); observers run later in
   * their microtask.
   */
  #commit(source: Runtime, outcome: Outcome): "done" | "reload" {
    if (this.#disposed) return "done"
    if (outcome.kind === "not-modified" && outcome.confirms !== null && outcome.confirms !== source.shown) return "reload"
    source.inflight = null
    this.#publish(() => {
      if (outcome.kind === "error") {
        source.lastError = outcome.error
      } else if (outcome.kind === "not-modified") {
        this.#confirm(source, outcome.confirms)
      } else {
        source.lastError = null
        const prepared = this.#prepare(source, outcome.document)
        if (this.#pictured) this.#offer(source, prepared)
        else source.first = prepared
      }
      source.firstSettled = true
      if (!this.#pictured && this.#sources.every((s) => s.firstSettled)) this.#drawFirstPicture()
    })
    return "done"
  }

  /**
   * The one function that writes the visible state, in one synchronous
   * piece: `write` changes what sources show and wait for; then the
   * statuses, the read indexes, the version and the value of every active
   * view follow. Nothing in it calls foreign code or settles a promise
   * (#assertOutside guards every such place). What has to follow is queued
   * and runs afterwards, each step on its own, so one that throws (a broken
   * logger) does not keep the others from running.
   */
  #publish(write: () => void): void {
    this.#assertOutside()
    this.#writing = true
    try {
      write()
      for (const source of this.#sources) {
        const warning = this.#updateStatus(source)
        if (warning !== null) this.#afterwards.push({ step: () => console.warn(warning), afterDispose: false })
      }
      this.#rebuild()
      this.#version++
      for (const query of this.#live) if (query.update()) this.#pending.add(query)
      if (this.#pending.size > 0) this.#afterwards.push({ step: () => this.#scheduleNotify(), afterDispose: false })
    } finally {
      this.#writing = false
    }
    const steps = this.#afterwards
    this.#afterwards = []
    for (const { step, afterDispose } of steps) {
      if (this.#disposed && !afterDispose) continue
      try {
        step()
      } catch {
        // A broken logger or subscriber; the remaining steps still run.
      }
    }
  }

  #assertInside(): void {
    if (!this.#writing) throw new Error("JsonConnector: visible state written outside #publish")
  }

  #assertOutside(): void {
    if (this.#writing) throw new Error("JsonConnector: foreign code reached inside #publish")
  }

  /**
   * Freezes the items and users of a document. One with unchanged content
   * keeps its object: compared first with what the source shows, then with
   * its waiting document and its first answer.
   */
  #prepare(source: Runtime, document: Checked): Prepared {
    const earlier = [source.shown, source.waiting, source.first]
      .filter((p): p is Prepared => p !== null)
      .map((p) => ({ p, items: new Map(p.items.map((i) => [i.id, i])), users: new Map(p.users.map((u) => [u.id, u])) }))
    const items = document.checked.items.map((item) => {
      const key = document.keys.get(item.id)
      for (const other of earlier) {
        const same = other.p.keys.get(item.id) === key ? other.items.get(item.id) : undefined
        if (same) return same
      }
      return deepFreeze(canonicalItem({ ...item, _source: source.id }))
    })
    const users = document.checked.users.map((user) => {
      const key = document.userKeys.get(user.id)
      for (const other of earlier) {
        const same = other.p.userKeys.get(user.id) === key ? other.users.get(user.id) : undefined
        if (same) return same
      }
      return deepFreeze({ ...user })
    })
    return { ...document, items, users }
  }

  /**
   * A 304 answers the validators that were sent, for the state that is
   * still shown (#commit): that state is current, and a newer document that
   * waits is outdated. Without validators sent, a 304 answers nothing we
   * asked; it is an error and drops nothing.
   */
  #confirm(source: Runtime, confirms: Prepared | null): void {
    this.#assertInside()
    if (!confirms) {
      source.lastError = { kind: "http", message: "HTTP status 304 without validators sent", httpStatus: 304 }
      return
    }
    source.waiting = null
    source.lastError = null
  }

  /**
   * Spec 13, rule 1: once every source ended its first attempt, one pass in
   * configuration order over the first answers. A document applies unless
   * it brings an id a source accepted before it; otherwise it waits.
   * Queues what follows once the picture is published: the waiting
   * getters resolve, the loads asked for in the meantime start, intervals
   * begin.
   */
  #drawFirstPicture(): void {
    this.#assertInside()
    this.#pictured = true
    for (const source of this.#sources) {
      const first = source.first
      source.first = null
      if (!first) continue
      if (this.#conflict(source, first)) source.waiting = first
      else this.#show(source, first)
    }
    this.#afterwards.push({ step: () => this.#settlePicture(), afterDispose: true })
    for (const source of this.#sources) {
      // After dispose the deferred loads are already released by dispose itself.
      this.#afterwards.push({
        step: () => {
          if (source.deferred) source.deferred.start()
          else this.#plan(source)
        },
        afterDispose: false,
      })
    }
  }

  /**
   * Spec 13, rules 2 and 3: a new document applies as a whole when no other
   * source shows one of its ids; otherwise it waits and its source keeps
   * what it shows. Whenever what a source shows changes, the waiting
   * documents are tried again in configuration order until none applies.
   * Every step makes one waiting document current, so this ends.
   */
  #offer(source: Runtime, document: Prepared): void {
    this.#assertInside()
    if (this.#conflict(source, document)) {
      source.waiting = document
      return
    }
    this.#show(source, document)
    for (let taken = true; taken;) {
      taken = false
      for (const waiting of this.#sources) {
        if (waiting.waiting && !this.#conflict(waiting, waiting.waiting)) {
          this.#show(waiting, waiting.waiting)
          taken = true
          break
        }
      }
    }
  }

  #show(source: Runtime, document: Prepared): void {
    this.#assertInside()
    source.shown = document
    source.waiting = null
    document.takenAt ??= new Date().toISOString()
  }

  /** The first id of a document another source shows: an item id, or a user id with other content. */
  #conflict(source: Runtime, document: Prepared): Conflict | null {
    for (const id of document.keys.keys()) {
      for (const other of this.#sources) {
        if (other !== source && other.shown?.keys.has(id)) return { other, id }
      }
    }
    for (const [id, key] of document.userKeys) {
      for (const other of this.#sources) {
        const theirs = other === source ? undefined : other.shown?.userKeys.get(id)
        if (theirs !== undefined && theirs !== key) return { other, id }
      }
    }
    return null
  }

  /**
   * The status of a source. Before the first picture: `loading`, or
   * `failed` once its first attempt failed. Afterwards the error of the
   * last attempt comes before a waiting document's `collision`.
   */
  #updateStatus(source: Runtime): string | null {
    this.#assertInside()
    if (!this.#pictured) {
      const error = source.firstSettled ? source.lastError : null
      return this.#setStatus(source, error ? { id: source.id, state: "failed", error } : { id: source.id, state: "loading" })
    }
    const conflict = source.waiting ? this.#conflict(source, source.waiting) : null
    const collision: SourceError | null = conflict
      ? { kind: "collision", message: `id ${conflict.id} is shown by source ${conflict.other.id}`, itemId: conflict.id, otherSource: conflict.other.id }
      : null
    const error = source.lastError ?? collision
    const lastGoodAt = source.shown?.takenAt
    return this.#setStatus(source, {
      id: source.id,
      state: source.shown ? (error ? "stale" : "ok") : "failed",
      ...(lastGoodAt ? { lastGoodAt } : {}),
      ...(error ? { error } : {}),
    })
  }

  /**
   * Replaces the status object only when something differs. Answers the
   * warning for a new error (once per error, not on every repetition),
   * which #publish writes after the state is published.
   */
  #setStatus(source: Runtime, next: SourceStatus): string | null {
    this.#assertInside()
    if (JSON.stringify(next) !== JSON.stringify(source.status)) source.status = deepFreeze(next)
    if (!next.error) {
      source.warned = null
      return null
    }
    const signature = JSON.stringify(next.error)
    if (signature === source.warned) return null
    source.warned = signature
    return `[json-connector] source "${source.id}": ${next.error.kind}: ${next.error.message}`
  }

  #rebuild(): void {
    this.#assertInside()
    const items: Item[] = []
    const byId = new Map<string, Item>()
    const users = new Map<string, User>()
    for (const source of this.#sources) {
      if (!source.shown) continue
      for (const item of source.shown.items) {
        items.push(item)
        byId.set(item.id, item)
      }
      for (const user of source.shown.users) if (!users.has(user.id)) users.set(user.id, user)
    }
    // The shared order of data-interface (reaktivitaet.md, Filter → Sort →
    // Slice): newest createdAt first, ties by id in code-point order.
    this.#items = sortNewestFirst(items)
    this.#byId = byId
    this.#users = users
  }

  // --- Reading helpers ---

  #select(filter: ItemFilter): Item[] {
    const matching = this.#items.filter((item) =>
      (filter.source === undefined || item._source === filter.source) && matchesFilter(item, filter))
    return applyPagination(matching, filter.limit, filter.offset)
  }

  /** Getters wait for the first picture, also when called before init(); dispose releases them. */
  async #firstPicture(): Promise<void> {
    await this.#picture
  }

  // --- Observables ---

  /** Tells the changed views in a microtask, so answers in one turn give one notification. */
  #scheduleNotify(): void {
    if (this.#flushScheduled) return
    this.#flushScheduled = true
    queueMicrotask(() => {
      this.#flushScheduled = false
      const changed = [...this.#pending]
      this.#pending.clear()
      if (this.#disposed) return
      for (const query of changed) query.notify()
    })
  }

  /**
   * An observable that is kept up to date only while someone subscribes:
   * #publish sets its value together with the state it shows. Without
   * subscribers it is released and computes its value from the published
   * state when it is read or subscribed again, so a fresh and a subscribed
   * handle of the same query always agree. A value and the `loaded` flag
   * change in one step, so a subscriber is told once.
   */
  #query<T>(key: string, compute: () => T, isLoaded: () => boolean): Observable<T> {
    // Any handle of this query that someone subscribes to answers for it.
    const [active] = this.#shared.get(key) ?? []
    if (active) return active as Observable<T>
    const connector = this
    // What each subscriber saw last belongs to its subscription: when it
    // joined, the value and loaded that current showed; afterwards what it
    // was told.
    const subscriptions = new Set<{ callback: (value: T) => void; seenValue: T; seenLoaded: boolean }>()
    // A list is frozen before it is handed out for the first time: no app
    // code can put a getter on it that would run inside #publish.
    const computeOut = (): T => {
      const next = compute()
      return (Array.isArray(next) ? Object.freeze(next) : next) as T
    }
    let value = computeOut()
    let loaded = isLoaded()
    let seen = this.#version
    const update = (): boolean => {
      if (seen === connector.#version) return false
      seen = connector.#version
      // A value that comes back to what a subscriber saw keeps that reference:
      // for that subscriber nothing changed, and current stays what it saw.
      const computed = computeOut()
      let nextValue = computed
      for (const subscription of subscriptions) {
        if (shallowEqual(subscription.seenValue, computed)) {
          nextValue = subscription.seenValue
          break
        }
      }
      const nextLoaded = isLoaded()
      const valueChanged = !shallowEqual(value, nextValue)
      const changed = valueChanged || nextLoaded !== loaded
      if (valueChanged) value = nextValue
      loaded = nextLoaded
      return changed
    }
    const catchUp = () => {
      if (subscriptions.size === 0) update()
    }
    const query: LiveQuery = {
      update,
      notify() {
        connector.#assertOutside()
        for (const subscription of [...subscriptions]) {
          // A callback may dispose the connector or remove a later subscriber.
          if (connector.#disposed) return
          if (!subscriptions.has(subscription)) continue
          // Told exactly when current or loaded differs from what it saw.
          if (shallowEqual(subscription.seenValue, value) && subscription.seenLoaded === loaded) continue
          subscription.seenValue = value
          subscription.seenLoaded = loaded
          try {
            subscription.callback(value)
          } catch (error) {
            // The subscriber may have disposed the connector; after that the app's logger is not called.
            if (connector.#disposed) return
            try {
              console.error("[json-connector] a subscriber threw", error)
            } catch {
              // A broken logger; the remaining subscribers are still told.
            }
          }
        }
      },
      release() {
        subscriptions.clear()
      },
    }
    const observable: Observable<T> = {
      get current() {
        catchUp()
        return value
      },
      get loaded() {
        catchUp()
        return loaded
      },
      subscribe(callback: (value: T) => void): Unsubscribe {
        if (connector.#disposed) return () => {}
        // The subscriber starts from what current shows at this moment.
        catchUp()
        const subscription = { callback, seenValue: value, seenLoaded: loaded }
        subscriptions.add(subscription)
        if (subscriptions.size === 1) {
          connector.#live.add(query)
          const handles = connector.#shared.get(key) ?? new Set()
          handles.add(observable as Observable<unknown>)
          connector.#shared.set(key, handles)
        }
        return () => {
          if (!subscriptions.delete(subscription)) return
          if (subscriptions.size > 0) return
          connector.#live.delete(query)
          const handles = connector.#shared.get(key)
          handles?.delete(observable as Observable<unknown>)
          if (handles?.size === 0) connector.#shared.delete(key)
        }
      },
    }
    return observable
  }
}

// --- Configuration ---

interface SourceConfig {
  id: string
  url: string
  transform: ((raw: unknown) => unknown) | undefined
  intervalMs: number | undefined
  timeoutMs: number | undefined
}

interface Config {
  sources: readonly SourceConfig[]
  fetch: typeof fetch | undefined
  maxBytes: number
  timeoutMs: number
}

const MIN_INTERVAL_MS = 10_000
/** The longest delay a timer holds: Node and browsers run a longer one after 1 ms. */
const MAX_TIMER_MS = 2_147_483_647
const OPTION_FIELDS = new Set(["sources", "fetch", "maxBytes", "timeoutMs"])
const SOURCE_FIELDS = new Set(["id", "url", "transform", "intervalMs", "timeoutMs"])

/**
 * Reads and checks the whole configuration, once, when the connector is
 * made; the connector keeps its own copy. Every field that is not right
 * is refused with its name, its value and the bound it breaks, rather
 * than misbehaving later (issue #672: a timer above MAX_TIMER_MS fires
 * after 1 ms). Unknown fields are refused too: a typo like intervalMS
 * would otherwise turn the interval off without a word.
 */
function readOptions(options: unknown): Config {
  if (!isPlainObject(options)) throw new TypeError("JsonConnector options must be a plain object")
  const given = options as Record<string, unknown>
  for (const key of Object.keys(given)) {
    if (!OPTION_FIELDS.has(key)) throw new TypeError(`unknown option "${key}"; known: ${[...OPTION_FIELDS].join(", ")}`)
  }
  const fetchGiven = ownField(given, "fetch")
  if (fetchGiven !== undefined && typeof fetchGiven !== "function") throw new TypeError("fetch must be a function")
  return Object.freeze({
    sources: readSources(ownField(given, "sources")),
    fetch: fetchGiven as typeof fetch | undefined,
    maxBytes: integerIn(ownField(given, "maxBytes"), "maxBytes", 1, Number.MAX_SAFE_INTEGER) ?? DEFAULT_MAX_BYTES,
    timeoutMs: integerIn(ownField(given, "timeoutMs"), "timeoutMs", 1, MAX_TIMER_MS) ?? DEFAULT_TIMEOUT_MS,
  })
}

/**
 * Only plain objects: no prototype, or Object.prototype of some realm (here
 * or in an iframe). A class instance, Object.create(defaults) or a longer
 * chain is refused, also when the defaults object itself has no prototype:
 * its fields would be inherited, not own.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  if (Object.prototype.toString.call(value) !== "[object Object]") return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === null || isObjectPrototype(prototype)
}

/** Object.prototype of a realm: no prototype of its own, and its own constructor is Object of that realm. */
function isObjectPrototype(prototype: unknown): boolean {
  if (typeof prototype !== "object" || prototype === null || Object.getPrototypeOf(prototype) !== null) return false
  const constructor: unknown = Object.getOwnPropertyDescriptor(prototype, "constructor")?.value
  return typeof constructor === "function" && constructor.name === "Object" && constructor.prototype === prototype
}

/**
 * The one way a field of the configuration is read: once, and only as the
 * object's own field. A field that is only inherited counts as not set.
 */
function ownField(object: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined
}

function readSources(value: unknown): readonly SourceConfig[] {
  if (!Array.isArray(value)) throw new TypeError("sources must be a list")
  // Every place from 0 to length - 1, read once: map and forEach skip a missing place.
  const length: unknown = value.length
  if (typeof length !== "number" || !Number.isInteger(length) || length < 1 || length > 2 ** 32 - 1) {
    throw new TypeError(`sources must be a non-empty list; its length is ${String(length)}`)
  }
  const ids = new Set<string>()
  const read: SourceConfig[] = []
  for (let index = 0; index < length; index++) {
    // An own entry: a place that only a prototype fills is missing.
    const source: unknown = Object.prototype.hasOwnProperty.call(value, index) ? value[index] : undefined
    if (source === undefined || source === null) throw new TypeError(`sources[${index}] is missing`)
    if (!isPlainObject(source)) throw new TypeError(`sources[${index}] must be a plain object`)
    const given = source
    const id = ownField(given, "id")
    const url = ownField(given, "url")
    const transform = ownField(given, "transform")
    const intervalMs = ownField(given, "intervalMs")
    const timeoutMs = ownField(given, "timeoutMs")
    if (typeof id !== "string" || id === "") throw new TypeError(`sources[${index}].id must be a non-empty string`)
    const name = `sources[${index}] ("${id}")`
    for (const key of Object.keys(given)) {
      if (!SOURCE_FIELDS.has(key)) throw new TypeError(`${name}: unknown field "${key}"; known: ${[...SOURCE_FIELDS].join(", ")}`)
    }
    if (ids.has(id)) throw new TypeError(`source id "${id}" appears twice`)
    ids.add(id)
    if (typeof url !== "string" || url === "") throw new TypeError(`${name}.url must be a non-empty string`)
    if (transform !== undefined && typeof transform !== "function") throw new TypeError(`${name}.transform must be a function`)
    read.push(Object.freeze({
      id,
      url,
      transform: transform as ((raw: unknown) => unknown) | undefined,
      intervalMs: integerIn(intervalMs, `${name}.intervalMs`, MIN_INTERVAL_MS, MAX_TIMER_MS),
      timeoutMs: integerIn(timeoutMs, `${name}.timeoutMs`, 1, MAX_TIMER_MS),
    }))
  }
  return Object.freeze(read)
}

/** An optional whole number within [min, max]; undefined when not given. */
function integerIn(value: unknown, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    const shown = typeof value === "number" ? String(value) : JSON.stringify(value)
    throw new TypeError(`${name} is ${shown}; it must be a whole number from ${min} to ${max}${max === MAX_TIMER_MS ? " (the longest delay a timer holds)" : ""}`)
  }
  return value
}

function copyFilter(filter: ItemFilter | undefined): ItemFilter {
  if (!filter) return {}
  const copy: ItemFilter = { ...filter }
  if (Array.isArray(filter.type)) copy.type = [...filter.type]
  if (filter.hasField) copy.hasField = [...filter.hasField]
  if (filter.hasTag) copy.hasTag = [...filter.hasTag]
  if (filter.hasSchema) copy.hasSchema = [...filter.hasSchema]
  if (filter.bbox) copy.bbox = [...filter.bbox] as ItemFilter["bbox"]
  return copy
}

// --- HTTP ---

/** True only when the page says it is hidden; a page that cannot tell counts as visible. */
function pageHidden(): boolean {
  try {
    return typeof document !== "undefined" && document.visibilityState === "hidden"
  } catch {
    return false
  }
}

function conditionalHeaders(validators: Validators | undefined): Record<string, string> {
  const headers: Record<string, string> = {}
  if (validators?.etag) headers["If-None-Match"] = validators.etag
  if (validators?.lastModified) headers["If-Modified-Since"] = validators.lastModified
  return headers
}

function validatorsOf(response: Response): Validators {
  const validators: Validators = {}
  const etag = response.headers.get("etag")
  const lastModified = response.headers.get("last-modified")
  if (etag) validators.etag = etag
  if (lastModified) validators.lastModified = lastModified
  return validators
}

type Body = { ok: true; text: string } | { ok: false; outcome: Outcome }

/**
 * Reads the body and counts its bytes as they arrive; stops past
 * `maxBytes`. At the timeout or dispose it releases the reader, so no
 * further piece is pulled.
 */
async function readBody(response: Response, maxBytes: number, signal: AbortSignal): Promise<Body> {
  const chunks: Uint8Array[] = []
  let total = 0
  if (response.body) {
    const reader = response.body.getReader()
    const release = () => { void reader.cancel().catch(() => {}) }
    signal.addEventListener("abort", release, { once: true })
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > maxBytes) {
          void reader.cancel().catch(() => {})
          return { ok: false, outcome: failure("size", `response is larger than ${maxBytes} bytes`) }
        }
        chunks.push(value)
      }
    } catch (cause) {
      return { ok: false, outcome: failure("network", `reading the response failed: ${describe(cause)}`) }
    } finally {
      signal.removeEventListener("abort", release)
    }
  }
  const bytes = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) }
  } catch {
    return { ok: false, outcome: failure("parse", "response is not UTF-8") }
  }
}

function failure(kind: SourceError["kind"], message: string): Outcome {
  return { kind: "error", error: { kind, message } }
}

function abortMessage(reason: unknown, timeoutMs: number): string {
  return reason instanceof DOMException && reason.name === "TimeoutError" ? `no answer within ${timeoutMs} ms` : "request aborted"
}

/** A message for any thrown value; never throws itself, whatever was thrown. */
function describe(cause: unknown): string {
  try {
    return cause instanceof Error ? String(cause.message) : String(cause)
  } catch {
    return "a value that cannot be shown"
  }
}

// --- Values ---

/**
 * The key of a filter: the same query in any field order, set-like lists
 * in any order, gives the same key; numbers that are not finite keep their
 * own key, because pagination treats them differently.
 */
function filterKey(filter: ItemFilter): string {
  const sets = new Set(["type", "hasField", "hasTag", "hasSchema"])
  const entries = Object.entries(filter)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, sets.has(key) && Array.isArray(value) ? [...value].sort() : value])
  return canonicalJson(Object.fromEntries(entries))
}

/** JSON with sorted keys: equal content, equal string. Non-finite numbers keep their own spelling. */
function canonicalJson(value: unknown): string {
  if (typeof value === "number" && !Number.isFinite(value)) return `"#${value}"`
  // JSON.stringify writes -0 as 0; a change between them is a change.
  if (Object.is(value, -0)) return "-0"
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (typeof value === "object" && value !== null) {
    const keys = Object.keys(value).sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(",")}}`
  }
  return JSON.stringify(value)
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key])
  }
  return value
}
