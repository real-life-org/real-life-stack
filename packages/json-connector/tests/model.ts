/**
 * The collision rule of spec 13, written from its three sentences and not
 * from the connector, as the oracle of the tests:
 *
 * 1. First load: nothing shows until every source ended its first
 *    attempt; then one pass in configuration order over the first
 *    answers. A document applies unless it brings an id a source accepted
 *    before it; otherwise it waits.
 * 2. Afterwards whoever shows an id keeps it: a new document applies as a
 *    whole when no other source shows one of its ids; otherwise it waits
 *    and its source keeps what it shows.
 * 3. Whenever what a source shows changes, waiting documents are tried
 *    again in configuration order until none applies.
 *
 * State: who shows which id (a table), the waiting document of each
 * source, and the first answers until the pass.
 */

export interface ModelDoc {
  /** Identity of the document, e.g. the number of the request it answered. */
  ref: string
  ids: string[]
}

type State = "loading" | "ok" | "stale" | "failed"

interface Source {
  id: string
  /** The first answer, until the pass: a document or a failure. */
  first: ModelDoc | "failed" | undefined
  shown: ModelDoc | null
  waiting: ModelDoc | null
  failedLast: boolean
}

export class Model {
  readonly #sources: Source[]
  /** Who shows which id. */
  readonly #owner = new Map<string, Source>()
  #passed = false

  constructor(ids: string[]) {
    this.#sources = ids.map((id) => ({ id, first: undefined, shown: null, waiting: null, failedLast: false }))
  }

  get loaded(): boolean {
    return this.#passed
  }

  deliver(sourceId: string, doc: ModelDoc): void {
    const source = this.#source(sourceId)
    if (!this.#passed) {
      if (source.first !== undefined) throw new Error(`model: ${sourceId} answers twice before the first picture`)
      source.first = doc
      this.#passIfComplete()
      return
    }
    source.failedLast = false
    if (this.#free(source, doc)) {
      this.#show(source, doc)
      this.#advance()
    } else {
      source.waiting = doc
    }
  }

  fail(sourceId: string): void {
    const source = this.#source(sourceId)
    if (!this.#passed) {
      if (source.first !== undefined) throw new Error(`model: ${sourceId} answers twice before the first picture`)
      source.first = "failed"
      this.#passIfComplete()
      return
    }
    source.failedLast = true
  }

  /**
   * Items as `<source>:<id>`, in the shared order of data-interface. All
   * documents of the model carry the same createdAt, so that order is the
   * tie-break: id in code-point order, ascending.
   */
  items(): string[] {
    const shown = this.#sources.flatMap((s) => (s.shown?.ids ?? []).map((id) => ({ source: s.id, id })))
    shown.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
    return shown.map(({ source, id }) => `${source}:${id}`)
  }

  states(): State[] {
    return this.#sources.map((s) => {
      if (!this.#passed) return s.first === "failed" ? "failed" : "loading"
      const problem = s.failedLast || s.waiting !== null
      if (s.shown) return problem ? "stale" : "ok"
      return "failed"
    })
  }

  #source(id: string): Source {
    const source = this.#sources.find((s) => s.id === id)
    if (!source) throw new Error(`no source ${id}`)
    return source
  }

  #passIfComplete(): void {
    if (this.#sources.some((s) => s.first === undefined)) return
    this.#passed = true
    for (const source of this.#sources) {
      const first = source.first
      if (first === undefined || first === "failed") {
        source.failedLast = first === "failed"
        continue
      }
      if (this.#free(source, first)) this.#show(source, first)
      else source.waiting = first
    }
  }

  #free(source: Source, doc: ModelDoc): boolean {
    return doc.ids.every((id) => {
      const owner = this.#owner.get(id)
      return owner === undefined || owner === source
    })
  }

  #show(source: Source, doc: ModelDoc): void {
    for (const id of source.shown?.ids ?? []) this.#owner.delete(id)
    for (const id of doc.ids) this.#owner.set(id, source)
    source.shown = doc
    source.waiting = null
  }

  #advance(): void {
    for (let taken = true; taken;) {
      taken = false
      for (const source of this.#sources) {
        if (source.waiting && this.#free(source, source.waiting)) {
          this.#show(source, source.waiting)
          taken = true
          break
        }
      }
    }
  }
}
