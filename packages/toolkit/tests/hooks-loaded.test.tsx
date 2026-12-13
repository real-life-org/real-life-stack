// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createObservable, type AuthState, type Item, type ReactiveObservable, type RelationRecord, type User } from "@real-life/data-interface"

import { ConnectorProvider } from "../src/hooks/connector-context"
import { useCurrentUser, useOptionalCurrentUser } from "../src/hooks/use-auth"
import { useComments, useReplies } from "../src/hooks/use-comments"
import { useItem } from "../src/hooks/use-items"
import { useReactions, useReactionUsers } from "../src/hooks/use-reactions"
import { useVotes, useVoteUsers } from "../src/hooks/use-votes"

/**
 * `isLoading` folgt dem `loaded` des Observables (Spec 02, Observable, Regeln
 * 3 und 4): Ein async Connector liefert zuerst eine leere Liste mit
 * `loaded: false` und setzt `loaded` erst, wenn der erste Read settled — auch
 * bei leerem Ergebnis (`markLoaded`, ohne neuen Wert). Daten und Ladezustand
 * kommen dabei aus DERSELBEN Quelle: Wechselt das Item oder der Connector,
 * zeigt schon der erste Commit nichts mehr von der alten.
 */

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const item = (id: string, type: string, data: Record<string, unknown> = {}): Item =>
  ({ id, type, createdBy: "u1", createdAt: "2026-12-01T10:00:00.000Z", data }) as Item
const KOMMENTAR = item("c1", "comment", { content: "Gute Idee" })
const REAKTION = item("r1", "reaction", { emoji: "👍" })

/**
 * Ein Lese-Connector mit Beziehungen und Relation Records. Je Item und
 * Praedikat ein eigenes Observable; `befuellt` legt fest, welche Items schon
 * Kommentare und Reaktionen haben, `loaded` den Anfangszustand.
 */
function connector({ loaded = true, befuellt = [] as string[] } = {}) {
  const observables = new Map<string, ReactiveObservable<unknown>>()
  const beob = <T,>(key: string, initial: T) => {
    if (!observables.has(key)) observables.set(key, createObservable<T>(initial, loaded) as ReactiveObservable<unknown>)
    return observables.get(key) as ReactiveObservable<T>
  }
  const verwandte = (id: string, predicate: string) =>
    befuellt.includes(id) ? (predicate === "commentOn" ? [KOMMENTAR] : predicate === "reactsTo" ? [REAKTION] : []) : []
  const data = {
    init: async () => {}, dispose: async () => {},
    getItems: async () => [], observe: () => createObservable<Item[]>([]),
    getItem: async (id: string) => item(id, "statement"), observeItem: (id: string) => createObservable<Item | null>(item(id, "statement")),
    getRelatedItems: async (id: string, predicate: string) => verwandte(id, predicate),
    observeRelatedItems: (id: string, predicate: string) => beob(`${id}/${predicate}`, verwandte(id, predicate)),
    getRelationRecords: async () => [],
    observeRelationRecords: (filter?: { to?: string }) => beob(`records/${filter?.to ?? ""}`, [] as RelationRecord[]),
    getRelationNeighbors: async () => [], observeRelationNeighbors: () => createObservable<Item[]>([]),
  }
  /** Der erste Read settled: nur `loaded` kippt, der Wert bleibt derselbe. */
  const settle = () => { for (const o of observables.values()) o.markLoaded() }
  return { data, settle, observables }
}
/** Derselbe Bestand ohne Beziehungen und ohne Relation Records. */
function ohneBeziehungen() {
  return {
    init: async () => {}, dispose: async () => {},
    getItems: async () => [], observe: () => createObservable<Item[]>([]),
    getItem: async () => null, observeItem: () => createObservable<Item | null>(null),
  }
}

let host: HTMLDivElement
let root: Root
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

/** Jeder Render einer Probe landet hier — so laesst sich der ERSTE Commit nach einem Wechsel pruefen. */
let log: Array<{ id: string; loading: boolean; n: number }> = []
async function zeige(data: unknown, node: ReactNode) {
  await act(async () => { root.render(createElement(ConnectorProvider, { connector: data as never }, node)) })
}
async function ruhe() {
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
}
const letzter = () => log.at(-1)!

type Probe = (props: { id: string }) => ReactNode
const probe = (lese: (id: string) => { loading: boolean; n: number }): Probe => function Probe({ id }) {
  const stand = lese(id)
  log.push({ id, ...stand })
  return null
}
const Kommentare = probe((id) => { const r = useComments(id); return { loading: r.isLoading, n: r.data.length } })
const Reaktionen = probe((id) => { const r = useReactions(id); return { loading: r.isLoading, n: r.data.length } })
const Stimmen = probe((id) => { const r = useVotes(id); return { loading: r.isLoading, n: r.data.total } })
const Abstimmende = probe((id) => { const r = useVoteUsers(id); return { loading: r.isLoading, n: r.data.length } })

const HOOKS: Array<[string, Probe]> = [
  ["useComments", Kommentare],
  ["useReactions", Reaktionen],
  ["useVotes", Stimmen],
  ["useVoteUsers", Abstimmende],
]

beforeEach(() => { log = [] })

describe.each(HOOKS)("%s folgt `loaded`", (_name, Probe) => {
  it("laedt, solange der erste Read aussteht; danach geladen und leer", async () => {
    const c = connector({ loaded: false })
    await zeige(c.data, <Probe id="a" />)
    await ruhe()
    expect(letzter()).toMatchObject({ loading: true, n: 0 })

    await act(async () => { c.settle() })
    await ruhe()
    expect(letzter()).toMatchObject({ loading: false, n: 0 })
  })

  it("mit sofort geladenem Observable ist schon der erste Commit geladen", async () => {
    await zeige(connector().data, <Probe id="a" />)
    expect(log[0]).toMatchObject({ loading: false, n: 0 })
    expect(log.every((eintrag) => !eintrag.loading)).toBe(true)
  })

  it("beim Wechsel auf ein noch ladendes Item meldet schon der erste Commit „laedt“", async () => {
    const c = connector()
    await zeige(c.data, <Probe id="a" />)
    await ruhe()
    // B ist neu und noch nicht gelesen.
    c.observables.clear()
    const spaet = connector({ loaded: false })
    Object.assign(c.data, { observeRelatedItems: spaet.data.observeRelatedItems, observeRelationRecords: spaet.data.observeRelationRecords })
    log = []
    await zeige(c.data, <Probe id="b" />)
    expect(log[0]).toMatchObject({ id: "b", loading: true, n: 0 })
  })
})

describe.each([["useComments", Kommentare], ["useReactions", Reaktionen]] as Array<[string, Probe]>)("%s: Daten und Ladezustand aus derselben Quelle", (_name, Probe) => {
  it("Wechsel vom befuellten A auf das geladene, leere B zeigt im ersten Commit nichts von A", async () => {
    const c = connector({ befuellt: ["a"] })
    await zeige(c.data, <Probe id="a" />)
    await ruhe()
    expect(letzter()).toMatchObject({ id: "a", loading: false, n: 1 })

    log = []
    await zeige(c.data, <Probe id="b" />)
    expect(log[0]).toMatchObject({ id: "b", loading: false, n: 0 })
    expect(log.filter((e) => e.id === "b").every((e) => e.n === 0)).toBe(true)
  })

  it("Wechsel auf einen Connector ohne Beziehungen: sofort leer und nicht ladend", async () => {
    const c = connector({ befuellt: ["a"] })
    await zeige(c.data, <Probe id="a" />)
    await ruhe()
    expect(letzter().n).toBe(1)

    log = []
    await zeige(ohneBeziehungen(), <Probe id="a" />)
    expect(log[0]).toMatchObject({ loading: false, n: 0 })
    await ruhe()
    expect(letzter()).toMatchObject({ loading: false, n: 0 })
  })
})

describe("useVoteUsers: Namen gehoeren zu ihrer Quelle", () => {
  function Abgeschaltet({ id, an }: { id: string; an: boolean }) {
    const r = useVoteUsers(id, an)
    log.push({ id, loading: r.isLoading, n: r.data.length })
    return null
  }
  it("abgeschaltet: sofort nicht ladend und leer", async () => {
    const c = connector({ loaded: false })
    await zeige(c.data, <Abgeschaltet id="a" an />)
    await ruhe()
    expect(letzter().loading).toBe(true)
    log = []
    await zeige(c.data, <Abgeschaltet id="a" an={false} />)
    expect(log[0]).toMatchObject({ loading: false, n: 0 })
  })

  it("ohne Fähigkeit: sofort nicht ladend und leer", async () => {
    await zeige(ohneBeziehungen(), <Abgeschaltet id="a" an />)
    expect(log[0]).toMatchObject({ loading: false, n: 0 })
  })
})

describe("useItem: fehlendes `loaded` gilt als geladen", () => {
  it("ein Observable ohne Flag mit `null` heisst „geladen, Item fehlt“", async () => {
    const data = {
      ...ohneBeziehungen(),
      observeItem: () => ({ current: null, subscribe: () => () => {} }),
    }
    function Probe() {
      const r = useItem("x")
      log.push({ id: "x", loading: r.isLoading, n: r.data ? 1 : 0 })
      return null
    }
    await zeige(data, <Probe />)
    await ruhe()
    expect(letzter()).toMatchObject({ loading: false, n: 0 })
  })
})

describe("useReplies und useReactionUsers laden je Item neu", () => {
  /** Beziehungen, deren Antwort erst auf Zuruf kommt. */
  function zoegernd() {
    const offen: Array<() => void> = []
    const data = {
      ...ohneBeziehungen(),
      getRelatedItems: (id: string, predicate: string) => new Promise<Item[]>((resolve) => {
        offen.push(() => resolve(id === "a" ? (predicate === "commentOn" ? [{ ...KOMMENTAR, data: { content: "x", replyTo: "c0" } } as Item] : [REAKTION]) : []))
      }),
      observeRelatedItems: () => createObservable<Item[]>([]),
    }
    return { data, antworte: () => { while (offen.length) offen.shift()!() } }
  }
  const Antworten = probe((id) => { const r = useReplies(id, "c0"); return { loading: r.isLoading, n: r.data.length } })
  const Reagierende = probe((id) => { const r = useReactionUsers(id); return { loading: r.isLoading, n: r.data.length } })

  it.each([["useReplies", Antworten], ["useReactionUsers", Reagierende]] as Array<[string, Probe]>)("%s: nach dem Wechsel laedt der erste Commit, ohne die alten Daten", async (_name, Probe) => {
    const z = zoegernd()
    await zeige(z.data, <Probe id="a" />)
    await act(async () => { z.antworte() })
    await ruhe()
    expect(letzter()).toMatchObject({ id: "a", loading: false, n: 1 })

    log = []
    await zeige(z.data, <Probe id="b" />)
    expect(log[0]).toMatchObject({ id: "b", loading: true, n: 0 })
    await act(async () => { z.antworte() })
    await ruhe()
    expect(letzter()).toMatchObject({ id: "b", loading: false, n: 0 })
  })
})

describe("Auth-Hooks: „laedt“ heisst Auth-Zustand `loading`", () => {
  const ICH: User = { id: "u1", displayName: "Ich" }
  function auth(start: AuthState) {
    const state = createObservable<AuthState>(start)
    const user = createObservable<User | null>(start.status === "authenticated" ? start.user : null)
    const data = {
      ...ohneBeziehungen(),
      getAuthState: () => state, getAuthMethods: () => [], authenticate: async () => ICH, logout: async () => {},
      getCurrentUser: async () => user.current, observeCurrentUser: () => user,
    }
    return { data, state, user }
  }
  const Optional = probe(() => { const r = useOptionalCurrentUser(); return { loading: r.isLoading, n: r.data ? 1 : 0 } })
  const Pflicht = probe(() => { const r = useCurrentUser(); return { loading: r.isLoading, n: r.data ? 1 : 0 } })

  it.each([["useOptionalCurrentUser", Optional], ["useCurrentUser", Pflicht]] as Array<[string, Probe]>)("%s: abgemeldeter Start ist sofort nicht ladend", async (_name, Probe) => {
    await zeige(auth({ status: "unauthenticated" }).data, <Probe id="-" />)
    expect(log[0]).toMatchObject({ loading: false, n: 0 })
  })

  it.each([["useOptionalCurrentUser", Optional], ["useCurrentUser", Pflicht]] as Array<[string, Probe]>)("%s: Abmelden waehrend des Ladens beendet das Laden", async (_name, Probe) => {
    const a = auth({ status: "loading" })
    await zeige(a.data, <Probe id="-" />)
    expect(letzter()).toMatchObject({ loading: true, n: 0 })
    await act(async () => { a.state.set({ status: "unauthenticated" }) })
    await ruhe()
    expect(letzter()).toMatchObject({ loading: false, n: 0 })
  })

  it.each([["useOptionalCurrentUser", Optional], ["useCurrentUser", Pflicht]] as Array<[string, Probe]>)("%s: nach dem Logout ist `null` geladen", async (_name, Probe) => {
    const a = auth({ status: "authenticated", user: ICH })
    await zeige(a.data, <Probe id="-" />)
    expect(letzter()).toMatchObject({ loading: false, n: 1 })
    await act(async () => { a.user.set(null); a.state.set({ status: "unauthenticated" }) })
    await ruhe()
    expect(letzter()).toMatchObject({ loading: false, n: 0 })
  })

  it("useOptionalCurrentUser ohne Auth-Faehigkeit: nichts zu laden", async () => {
    await zeige(ohneBeziehungen(), <Optional id="-" />)
    expect(log[0]).toMatchObject({ loading: false, n: 0 })
  })
})
