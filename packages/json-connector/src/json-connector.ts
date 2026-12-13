import {
  applyPagination,
  canonicalItem,
  findRelatedItems,
  matchesFilter,
  shallowEqual,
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
  /** Time for one request including its body; default 15 s. */
  timeoutMs?: number
}

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 15_000

/** A document of one source, prepared to become its state. */
interface Prepared {
  checked: CheckedDocument
  /** Canonical JSON of every item, by id: equal content keeps the object. */
  keys: Map<string, string>
  /** Canonical JSON of every user, by id: the same user in two sources must agree. */
  userKeys: Map<string, string>
  /** ETag and Last-Modified of the response; sent again only once this document is the state. */
  validators: Validators
}

interface Validators {
  etag?: string
  lastModified?: string
}

/** The state of one source: checked, frozen, ready to show. */
interface Held {
  prepared: Prepared
  items: Item[]
  users: User[]
}

/** Another source's state that holds an id a document brings. */
interface Conflict {
  other: Runtime
  id: string
}

type Outcome =
  | { kind: "document"; prepared: Prepared }
  | { kind: "not-modified" }
  | { kind: "error"; error: SourceError }

interface Runtime {
  /** Place in the configuration: decides collisions on first load. */
  readonly index: number
  readonly id: string
  readonly url: string
  readonly transform: ((raw: unknown) => unknown) | undefined
  readonly intervalMs: number | undefined
  /** The next interval request, while one is planned. */
  timer: ReturnType<typeof setTimeout> | null
  held: Held | null
  /** A newer checked document that was rejected for a collision; applies once the conflict is gone. */
  candidate: Prepared | null
  /** The one open request; a further load joins it. */
  inflight: { controller: AbortController; done: Promise<void> } | null
  firstSettled: boolean
  readonly firstAttempt: Promise<void>
  readonly settleFirst: () => void
  status: SourceStatus
  warned: string | null
}

interface LiveQuery {
  publish(): void
}

/**
 * Read-only connector for JSON documents over HTTP (docs/spec/13-json-connector.md).
 * Implements the core contract, relations and user lookup; it never writes.
 */
export class JsonConnector implements DataInterface, RelationCapable, UserLookup {
  readonly #sources: readonly Runtime[]
  readonly #fetch: typeof fetch
  readonly #maxBytes: number
  readonly #timeoutMs: number

  #started = false
  #disposed = false
  /** Changes with every state change; lets an unsubscribed observable catch up on read. */
  #version = 0
  #items: Item[] = []
  #byId = new Map<string, Item>()
  #users = new Map<string, User>()
  readonly #live = new Set<LiveQuery>()
  #flushScheduled = false
  #stopWatchingVisibility: (() => void) | null = null

  constructor(options: JsonConnectorOptions) {
    const sources = readSources(options?.sources)
    this.#maxBytes = positiveInteger(options.maxBytes, DEFAULT_MAX_BYTES, "maxBytes")
    this.#timeoutMs = positiveInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS, "timeoutMs")
    const injected = options.fetch
    if (injected !== undefined && typeof injected !== "function") throw new TypeError("fetch is not a function")
    this.#fetch = injected ?? ((input, init) => globalThis.fetch(input, init))
    this.#sources = sources.map((source, index) => {
      let settleFirst = () => {}
      const firstAttempt = new Promise<void>((resolve) => { settleFirst = resolve })
      return {
        ...source,
        index,
        timer: null,
        held: null,
        candidate: null,
        inflight: null,
        firstSettled: false,
        firstAttempt,
        settleFirst,
        status: { id: source.id, state: "loading" },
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

  /** Aborts open requests; afterwards no observable changes any more. */
  async dispose(): Promise<void> {
    if (this.#disposed) return
    this.#disposed = true
    for (const source of this.#sources) {
      source.inflight?.controller.abort()
      if (source.timer !== null) clearTimeout(source.timer)
      source.timer = null
      source.settleFirst()
    }
    this.#stopWatchingVisibility?.()
    this.#stopWatchingVisibility = null
    this.#live.clear()
  }

  /**
   * Loads one source again, or all. A request already under way is not
   * doubled: the call waits for it. Never rejects because of the source;
   * the outcome is in {@link observeSourceStatus}.
   */
  async refresh(sourceId?: string): Promise<void> {
    const sources = sourceId === undefined ? this.#sources : this.#sources.filter((s) => s.id === sourceId)
    if (sources.length === 0) throw new Error(`unknown source: ${sourceId}`)
    await Promise.all(sources.map((source) => this.#load(source)))
  }

  // --- Items ---

  async getItems(filter?: ItemFilter): Promise<Item[]> {
    const own = copyFilter(filter)
    await this.#firstAttempts(this.#relevant(own))
    return this.#select(own)
  }

  async getItem(id: string): Promise<Item | null> {
    await this.#firstAttempts(this.#sources)
    return this.#byId.get(id) ?? null
  }

  observe(filter: ItemFilter): Observable<Item[]> {
    const own = copyFilter(filter)
    const relevant = this.#relevant(own)
    return this.#query(() => this.#select(own), () => relevant.every((s) => s.firstSettled))
  }

  observeItem(id: string): Observable<Item | null> {
    return this.#query(() => this.#byId.get(id) ?? null, () => this.#allSettled())
  }

  // --- Relations ---

  async getRelatedItems(itemId: string, predicate?: string, options?: RelatedItemsOptions): Promise<Item[]> {
    await this.#firstAttempts(this.#sources)
    return findRelatedItems(itemId, this.#items, predicate, options)
  }

  observeRelatedItems(itemId: string, predicate?: string, options?: RelatedItemsOptions): Observable<Item[]> {
    const own = options ? { ...options } : undefined
    return this.#query(() => findRelatedItems(itemId, this.#items, predicate, own), () => this.#allSettled())
  }

  // --- Users ---

  async getUser(id: string): Promise<User | null> {
    await this.#firstAttempts(this.#sources)
    return this.#users.get(id) ?? null
  }

  // --- Status (package API, not a capability) ---

  /** One status per source, in the order of the configuration. */
  observeSourceStatus(): Observable<SourceStatus[]> {
    return this.#query(() => this.#sources.map((s) => s.status), () => true)
  }

  // --- Loading ---

  #load(source: Runtime): Promise<void> {
    if (this.#disposed) return Promise.resolve()
    if (source.inflight) return source.inflight.done
    const controller = new AbortController()
    if (source.timer !== null) clearTimeout(source.timer)
    source.timer = null
    const done = this.#fetchDocument(source, controller).then((outcome) => {
      this.#commit(source, outcome)
      this.#plan(source)
    })
    source.inflight = { controller, done }
    return done
  }

  /** Plans the next interval request, counted from the end of the last one. */
  #plan(source: Runtime): void {
    if (this.#disposed || source.intervalMs === undefined || source.inflight || source.timer !== null) return
    source.timer = setTimeout(() => {
      source.timer = null
      // A hidden page rests; becoming visible asks at once (#watchVisibility).
      if (!pageHidden()) void this.#load(source)
    }, source.intervalMs)
  }

  #watchVisibility(): void {
    if (typeof document === "undefined" || !this.#sources.some((s) => s.intervalMs !== undefined)) return
    const page = document
    const onChange = () => {
      if (this.#disposed || page.visibilityState !== "visible") return
      for (const source of this.#sources) if (source.intervalMs !== undefined) void this.#load(source)
    }
    page.addEventListener("visibilitychange", onChange)
    this.#stopWatchingVisibility = () => page.removeEventListener("visibilitychange", onChange)
  }

  /** One request, ended by its answer, the timeout or dispose. Never rejects. */
  async #fetchDocument(source: Runtime, controller: AbortController): Promise<Outcome> {
    const timer = setTimeout(() => controller.abort(new DOMException("timeout", "TimeoutError")), this.#timeoutMs)
    const stopped = new Promise<Outcome>((resolve) => {
      const onAbort = () => resolve(failure("network", abortMessage(controller.signal.reason, this.#timeoutMs)))
      if (controller.signal.aborted) onAbort()
      else controller.signal.addEventListener("abort", onAbort, { once: true })
    })
    try {
      return await Promise.race([this.#request(source, controller.signal), stopped])
    } finally {
      clearTimeout(timer)
    }
  }

  async #request(source: Runtime, signal: AbortSignal): Promise<Outcome> {
    let response: Response
    try {
      response = await this.#fetch(source.url, { signal, headers: conditionalHeaders(source.held?.prepared.validators) })
    } catch (cause) {
      return failure("network", `request failed: ${describe(cause)}`)
    }
    if (response.status === 304) {
      void response.body?.cancel().catch(() => {})
      return { kind: "not-modified" }
    }
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {})
      // i18n-exempt: technical detail for developers; an app words the error by its kind
      return { kind: "error", error: { kind: "http", message: `HTTP status ${response.status}`, httpStatus: response.status } }
    }
    const body = await readBody(response, this.#maxBytes)
    if (!body.ok) return body.outcome
    let raw: unknown
    try {
      raw = JSON.parse(body.text)
    } catch (cause) {
      return failure("parse", `response is not JSON: ${describe(cause)}`)
    }
    if (source.transform) {
      try {
        raw = source.transform(raw)
      } catch (cause) {
        return failure("transform", `transform failed: ${describe(cause)}`)
      }
    }
    const checked = validateDocument(raw)
    if (!checked.ok) return { kind: "error", error: checked.error }
    const keys = new Map(checked.document.items.map((item) => [item.id, canonicalJson(item)]))
    const userKeys = new Map(checked.document.users.map((user) => [user.id, canonicalJson(user)]))
    return { kind: "document", prepared: { checked: checked.document, keys, userKeys, validators: validatorsOf(response) } }
  }

  /**
   * The one place where an answer changes the state, reached once per
   * request: the race in #fetchDocument ends it by its answer, the timeout
   * or dispose, whichever comes first, and a later answer reaches nothing.
   * Only then can the next request of the source start.
   */
  #commit(source: Runtime, outcome: Outcome): void {
    if (this.#disposed) return
    source.inflight = null
    if (outcome.kind === "document") this.#offer(source, outcome.prepared, !source.firstSettled)
    else if (outcome.kind === "not-modified") this.#confirm(source)
    else this.#fail(source, outcome.error)
    if (!source.firstSettled) {
      source.firstSettled = true
      source.settleFirst()
    }
    this.#changed()
  }

  /**
   * The collision rule (spec 13): a document that brings an id another
   * source holds is rejected as a whole and waits as the candidate of its
   * source, which keeps its last state. Only on its first attempt does a
   * source earlier in the configuration win against later ones, so the
   * first load gives the same picture in every arrival order. After every
   * change the waiting candidates are tried again, in configuration order.
   */
  #offer(source: Runtime, prepared: Prepared, firstAttempt: boolean): void {
    const conflicts = this.#conflicts(source, prepared)
    if (conflicts.length === 0) {
      this.#apply(source, prepared)
    } else if (firstAttempt && conflicts.every((c) => c.other.index > source.index)) {
      for (const { other } of conflicts) {
        if (!other.held) continue
        other.candidate ??= other.held.prepared
        other.held = null
      }
      this.#apply(source, prepared)
    } else {
      source.candidate = prepared
    }
    for (let applied = true; applied;) {
      applied = false
      for (const waiting of this.#sources) {
        if (waiting.candidate && this.#conflicts(waiting, waiting.candidate).length === 0) {
          this.#apply(waiting, waiting.candidate)
          applied = true
        }
      }
    }
    for (const waiting of this.#sources) {
      if (!waiting.candidate) continue
      const [first] = this.#conflicts(waiting, waiting.candidate)
      this.#fail(waiting, {
        kind: "collision",
        message: `id ${first.id} is held by source ${first.other.id}`,
        itemId: first.id,
        otherSource: first.other.id,
      })
    }
    this.#rebuild()
  }

  /** The held states of other sources that share an item id, or a user id with other content. */
  #conflicts(source: Runtime, prepared: Prepared): Conflict[] {
    const conflicts: Conflict[] = []
    for (const id of prepared.keys.keys()) {
      for (const other of this.#sources) {
        if (other !== source && other.held?.prepared.keys.has(id)) conflicts.push({ other, id })
      }
    }
    for (const [id, key] of prepared.userKeys) {
      for (const other of this.#sources) {
        const otherKey = other === source ? undefined : other.held?.prepared.userKeys.get(id)
        if (otherKey !== undefined && otherKey !== key) conflicts.push({ other, id })
      }
    }
    return conflicts
  }

  /** Makes a document the state of its source: frozen items with `_source`, unchanged items keep their object. */
  #apply(source: Runtime, prepared: Prepared): void {
    const previous = new Map((source.held?.items ?? []).map((item) => [item.id, item]))
    const previousKeys = source.held?.prepared.keys
    const items = prepared.checked.items.map((item) => {
      const old = previous.get(item.id)
      if (old && previousKeys?.get(item.id) === prepared.keys.get(item.id)) return old
      return deepFreeze(canonicalItem({ ...item, _source: source.id }))
    })
    source.held = { prepared, items, users: prepared.checked.users.map((user) => deepFreeze({ ...user })) }
    source.candidate = null
    this.#setStatus(source, { id: source.id, state: "ok", lastGoodAt: new Date().toISOString() })
  }

  /**
   * A 304 answers the validators of the held state: that state is current.
   * A document waiting for a collision is then older than the source and
   * is dropped. Without a held state a 304 answers nothing we asked.
   */
  #confirm(source: Runtime): void {
    if (!source.held) {
      this.#fail(source, { kind: "http", message: "HTTP status 304 without a state to confirm", httpStatus: 304 })
      return
    }
    source.candidate = null
    const { lastGoodAt } = source.status
    this.#setStatus(source, { id: source.id, state: "ok", ...(lastGoodAt ? { lastGoodAt } : {}) })
  }

  #fail(source: Runtime, error: SourceError): void {
    const state = source.held ? "stale" : "failed"
    const lastGoodAt = source.held ? source.status.lastGoodAt : undefined
    this.#setStatus(source, { id: source.id, state, ...(lastGoodAt ? { lastGoodAt } : {}), error })
  }

  /** Replaces the status object only when something differs, and warns once per new error. */
  #setStatus(source: Runtime, next: SourceStatus): void {
    if (JSON.stringify(next) !== JSON.stringify(source.status)) source.status = deepFreeze(next)
    if (!next.error) {
      source.warned = null
      return
    }
    const signature = JSON.stringify(next.error)
    if (signature === source.warned) return
    source.warned = signature
    console.warn(`[json-connector] source "${source.id}": ${next.error.kind}: ${next.error.message}`)
  }

  #rebuild(): void {
    const items: Item[] = []
    const byId = new Map<string, Item>()
    const users = new Map<string, User>()
    for (const source of this.#sources) {
      if (!source.held) continue
      for (const item of source.held.items) {
        items.push(item)
        byId.set(item.id, item)
      }
      for (const user of source.held.users) if (!users.has(user.id)) users.set(user.id, user)
    }
    this.#items = items
    this.#byId = byId
    this.#users = users
  }

  // --- Reading helpers ---

  #relevant(filter: ItemFilter): readonly Runtime[] {
    return filter.source === undefined ? this.#sources : this.#sources.filter((s) => s.id === filter.source)
  }

  #select(filter: ItemFilter): Item[] {
    const matching = this.#items.filter((item) =>
      (filter.source === undefined || item._source === filter.source) && matchesFilter(item, filter))
    return applyPagination(matching, filter.limit, filter.offset)
  }

  #allSettled(): boolean {
    return this.#sources.every((s) => s.firstSettled)
  }

  async #firstAttempts(sources: readonly Runtime[]): Promise<void> {
    if (!this.#started) return
    await Promise.all(sources.map((s) => s.firstAttempt))
  }

  // --- Observables ---

  #changed(): void {
    this.#version++
    if (this.#flushScheduled) return
    this.#flushScheduled = true
    queueMicrotask(() => {
      this.#flushScheduled = false
      for (const query of [...this.#live]) query.publish()
    })
  }

  /**
   * An observable that is kept up to date only while someone subscribes.
   * Without subscribers it is released and catches up when it is read or
   * subscribed again; a value and the `loaded` flag change in one step, so
   * a subscriber is told once.
   */
  #query<T>(compute: () => T, isLoaded: () => boolean): Observable<T> {
    const connector = this
    const subscribers = new Set<(value: T) => void>()
    let value = compute()
    let loaded = isLoaded()
    let seen = this.#version
    const update = (): boolean => {
      seen = connector.#version
      const nextValue = compute()
      const nextLoaded = isLoaded()
      const valueChanged = !shallowEqual(value, nextValue)
      const changed = valueChanged || nextLoaded !== loaded
      if (valueChanged) value = nextValue
      loaded = nextLoaded
      return changed
    }
    const catchUp = () => {
      if (subscribers.size === 0 && seen !== connector.#version) update()
    }
    const query: LiveQuery = {
      publish() {
        // A subscriber may dispose the connector while a change is told.
        if (connector.#disposed || seen === connector.#version || !update()) return
        for (const subscriber of [...subscribers]) {
          if (connector.#disposed) return
          try {
            subscriber(value)
          } catch (error) {
            console.error("[json-connector] a subscriber threw", error)
          }
        }
      },
    }
    return {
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
        subscribers.add(callback)
        if (subscribers.size === 1) {
          connector.#live.add(query)
          if (seen !== connector.#version) connector.#changed()
        }
        let active = true
        return () => {
          if (!active) return
          active = false
          subscribers.delete(callback)
          if (subscribers.size === 0) connector.#live.delete(query)
        }
      },
    }
  }
}

// --- Configuration ---

interface SourceConfig {
  id: string
  url: string
  transform: ((raw: unknown) => unknown) | undefined
  intervalMs: number | undefined
}

const MIN_INTERVAL_MS = 10_000

/** Reads the configuration once; the connector keeps its own copy. */
function readSources(value: unknown): SourceConfig[] {
  if (!Array.isArray(value) || value.length === 0) throw new TypeError("sources must be a non-empty list")
  const ids = new Set<string>()
  return value.map((source: unknown, index) => {
    if (typeof source !== "object" || source === null) throw new TypeError(`sources[${index}] is not an object`)
    const { id, url, transform, intervalMs } = source as Record<string, unknown>
    if (typeof id !== "string" || id === "") throw new TypeError(`sources[${index}].id must be a non-empty string`)
    if (ids.has(id)) throw new TypeError(`source id "${id}" appears twice`)
    ids.add(id)
    if (typeof url !== "string" || url === "") throw new TypeError(`sources[${index}].url must be a non-empty string`)
    if (transform !== undefined && typeof transform !== "function") throw new TypeError(`sources[${index}].transform is not a function`)
    // Called on the object it came with, read once.
    const bound = transform === undefined ? undefined : (transform as (raw: unknown) => unknown).bind(source)
    if (intervalMs !== undefined && (typeof intervalMs !== "number" || !Number.isInteger(intervalMs) || intervalMs < MIN_INTERVAL_MS)) {
      throw new TypeError(`sources[${index}].intervalMs must be an integer of at least ${MIN_INTERVAL_MS}`)
    }
    return { id, url, transform: bound, intervalMs }
  })
}

function positiveInteger(value: unknown, fallback: number, name: string): number {
  if (value === undefined) return fallback
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) throw new TypeError(`${name} must be a positive integer`)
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

function pageHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden"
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

/** Reads the body and counts its bytes as they arrive; stops past `maxBytes`. */
async function readBody(response: Response, maxBytes: number): Promise<Body> {
  const chunks: Uint8Array[] = []
  let total = 0
  if (response.body) {
    const reader = response.body.getReader()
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

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

// --- Values ---

/** JSON with sorted keys: equal content, equal string. */
function canonicalJson(value: unknown): string {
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
