/**
 * The rule of spec 13 for which document of each source applies, written
 * once more without HTTP, freezing or observables, as the oracle of the
 * tests: from the sequence of delivered documents it gives the items and
 * the status a reader must see.
 *
 * Per source: the last state taken over (`held`) and the newest valid
 * document (`latest`). The picture is computed in configuration order:
 * for each source its newest document, else its held state, applies if it
 * collides with nothing chosen before it and is not barred by what a later
 * source shows. A change (a document other than the held state) is always
 * barred by what later sources show; once every source has ended its first
 * attempt, every document is. Repeated until the picture stays the same.
 */

export interface ModelDoc {
  /** Identity of the document, e.g. the number of the request it answered. */
  ref: string
  ids: string[]
}

type State = "loading" | "ok" | "stale" | "failed"

interface Source {
  id: string
  held: ModelDoc | null
  latest: ModelDoc | null
  shown: ModelDoc | null
  error: boolean
  attempted: boolean
}

export interface SourceView {
  shown: string | null
  latest: string | null
}

export class Model {
  readonly #sources: Source[]

  constructor(ids: string[]) {
    this.#sources = ids.map((id) => ({ id, held: null, latest: null, shown: null, error: false, attempted: false }))
  }

  deliver(sourceId: string, doc: ModelDoc): void {
    const settled = this.#allAttempted()
    const source = this.#source(sourceId)
    source.latest = doc
    source.error = false
    source.attempted = true
    this.#resolve(settled)
  }

  fail(sourceId: string): void {
    const settled = this.#allAttempted()
    const source = this.#source(sourceId)
    source.error = true
    source.attempted = true
    this.#resolve(settled)
  }

  /** Which document each source shows and which is its newest, by ref. */
  views(): SourceView[] {
    return this.#sources.map((s) => ({ shown: s.shown?.ref ?? null, latest: s.latest?.ref ?? null }))
  }

  #allAttempted(): boolean {
    return this.#sources.every((s) => s.attempted)
  }

  /** Items as `<source>:<id>`, in configuration and document order. */
  items(): string[] {
    return this.#sources.flatMap((s) => (s.shown?.ids ?? []).map((id) => `${s.id}:${id}`))
  }

  states(): State[] {
    return this.#sources.map((s) => {
      if (!s.attempted) return "loading"
      const problem = s.error || (s.latest !== null && s.shown !== s.latest)
      if (s.shown) return problem ? "stale" : "ok"
      return "failed"
    })
  }

  #source(id: string): Source {
    const source = this.#sources.find((s) => s.id === id)
    if (!source) throw new Error(`no source ${id}`)
    return source
  }

  #resolve(settled: boolean): void {
    let view = this.#sources.map((s) => s.shown)
    for (let round = 0; round <= this.#sources.length; round++) {
      const next = this.#choose(view, settled)
      const same = next.every((doc, i) => doc === view[i])
      view = next
      if (same) break
    }
    this.#sources.forEach((s, i) => {
      s.shown = view[i]
      if (s.shown) s.held = s.shown
    })
  }

  #choose(previous: (ModelDoc | null)[], settled: boolean): (ModelDoc | null)[] {
    const claimed = new Set<string>()
    return this.#sources.map((source, index) => {
      const shownLater = new Set<string>()
      for (let later = index + 1; later < this.#sources.length; later++) for (const id of previous[later]?.ids ?? []) shownLater.add(id)
      const barred = (doc: ModelDoc) => settled || (source.held !== null && doc !== source.held)
      const options = [source.latest, source.held].filter((d, i, all): d is ModelDoc => d !== null && all.indexOf(d) === i)
      const pick = options.find((doc) => doc.ids.every((id) => !claimed.has(id) && !(barred(doc) && shownLater.has(id)))) ?? null
      for (const id of pick?.ids ?? []) claimed.add(id)
      return pick
    })
  }
}
