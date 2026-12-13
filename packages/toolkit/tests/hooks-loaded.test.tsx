// @vitest-environment jsdom
import { act, createElement, Profiler, startTransition, StrictMode, Suspense, useLayoutEffect, useState, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createObservable, itemContentHash, voteRecordInput, type AuthState, type Item, type ReactiveObservable, type RelationRecord, type User } from "@real-life/data-interface"

import { MockConnector } from "@real-life/mock-connector"

import { ConnectorProvider } from "../src/hooks/connector-context"
import { useCurrentUser, useOptionalCurrentUser } from "../src/hooks/use-auth"
import { useComments, useReplies } from "../src/hooks/use-comments"
import { useItem } from "../src/hooks/use-items"
import { useRelationRecords } from "../src/hooks/use-relation-records"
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

/** Unbehandelte Ablehnungen waehrend `tun` auffangen und zurueckgeben. */
async function fangeAblehnungen(tun: () => Promise<void>) {
  const fehler: unknown[] = []
  const vorher = process.listeners("unhandledRejection")
  process.removeAllListeners("unhandledRejection")
  const fang = (reason: unknown) => { fehler.push(reason) }
  process.on("unhandledRejection", fang)
  try {
    await tun()
    await new Promise((resolve) => setTimeout(resolve, 20))
  } finally {
    process.off("unhandledRejection", fang)
    for (const listener of vorher) process.on("unhandledRejection", listener as never)
  }
  return fehler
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
/** Protokolliert COMMITS (`useLayoutEffect` laeuft je Commit), nicht Renderaufrufe. */
const probe = (lese: (id: string) => { loading: boolean; n: number }): Probe => function Probe({ id }) {
  const stand = lese(id)
  useLayoutEffect(() => { log.push({ id, ...stand }) })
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
    const eintrag = { id, loading: r.isLoading, n: r.data.length }
    useLayoutEffect(() => { log.push(eintrag) })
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

/**
 * Beim Rendern wird nichts geschrieben, was ein verworfener Render
 * hinterlassen kann (Runde 5): Rendert eine Transition B und suspendiert,
 * bleibt A die aktive Anfrage — ein spaetes Ergebnis fuer A wird gezeigt.
 */
describe("useRequestState unter Suspense", () => {
  function welt() {
    const offen = new Map<string, () => void>()
    const data = {
      ...ohneBeziehungen(),
      getRelatedItems: (id: string) => new Promise<Item[]>((resolve) => {
        offen.set(id, () => resolve([{ ...KOMMENTAR, data: { content: "x", replyTo: "c0" } } as Item]))
      }),
      observeRelatedItems: () => createObservable<Item[]>([]),
    }
    return { data, antworte: (id: string) => offen.get(id)?.() }
  }
  const nie = new Promise<never>(() => {})
  function Haengt({ an }: { an: boolean }) {
    if (an) throw nie
    return null
  }
  let schalte: ((id: string) => void) | null = null
  function App() {
    const [stand, setStand] = useState({ id: "a", haengt: false })
    schalte = (id) => startTransition(() => setStand({ id, haengt: true }))
    const r = useReplies(stand.id, "c0")
    const eintrag = { id: stand.id, loading: r.isLoading, n: r.data.length }
    useLayoutEffect(() => { log.push(eintrag) })
    return <Haengt an={stand.haengt} />
  }

  it.each([["ohne Strict Mode", false], ["unter Strict Mode", true]] as Array<[string, boolean]>)("A sichtbar, B suspendiert, das Ergebnis fuer A trifft ein und wird gezeigt (%s)", async (_name, strikt) => {
    const w = welt()
    const baum = <Suspense fallback={null}><App /></Suspense>
    await zeige(w.data, strikt ? <StrictMode>{baum}</StrictMode> : baum)
    expect(letzter()).toMatchObject({ id: "a", loading: true, n: 0 })
    await act(async () => { schalte!("b") })
    await ruhe()
    // B ist nicht committet: Die Transition haengt, A bleibt sichtbar.
    expect(letzter()).toMatchObject({ id: "a" })
    await act(async () => { w.antworte("a") })
    await ruhe()
    expect(letzter()).toMatchObject({ id: "a", loading: false, n: 1 })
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
      const eintrag = { id: "x", loading: r.isLoading, n: r.data ? 1 : 0 }
      useLayoutEffect(() => { log.push(eintrag) })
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

/**
 * Die echte Relations-Fassade (`createDefaultRelationStore` im
 * Mock-Connector) liefert bei jedem Lesen von `current` ein neues Array.
 * Ohne Benachrichtigung darf das weder eine Schleife noch einen Commit
 * ausloesen — gezaehlt werden Commits (Profiler), nicht Renderaufrufe.
 */
describe("Stimmen mit der echten Relations-Fassade: keine Commits ohne Benachrichtigung", () => {
  const AUSSAGE = item("s1", "statement", { text: "Wir pflanzen Obstbaeume." })
  async function welt(befuellt: boolean) {
    const mock = new MockConnector(
      { items: [AUSSAGE], users: [{ id: "u1", displayName: "Ich" }], groups: [{ id: "g", name: "Garten", data: {} }], groupMembers: { g: ["u1"] }, groupItems: { g: [AUSSAGE.id] } } as never,
      { allowFixtureAuthors: true },
    )
    mock.setCurrentGroup("g")
    await mock.init()
    Object.assign(mock, { verifyRecordClaim: async () => "trusted", verifyItemClaim: async () => "trusted" })
    if (befuellt) {
      const hash = (await itemContentHash(AUSSAGE))!
      await mock.createRelationRecord(voteRecordInput("u1", "s1", "green", hash))
    }
    return mock
  }
  let commits = 0
  const gezaehlt = (node: ReactNode) => <Profiler id="p" onRender={() => { commits += 1 }}>{node}</Profiler>
  async function eingeschwungen() {
    for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  }

  it.each([
    ["useVotes, leer", false, Stimmen],
    ["useVotes, befuellt", true, Stimmen],
    ["useVoteUsers, leer", false, Abstimmende],
    ["useVoteUsers, befuellt", true, Abstimmende],
  ] as Array<[string, boolean, Probe]>)("%s", async (_name, befuellt, Probe) => {
    const mock = await welt(befuellt)
    commits = 0
    await zeige(mock, gezaehlt(<Probe id="s1" />))
    await eingeschwungen()
    if (befuellt) expect(letzter().n).toBe(1)
    const nachEinschwingen = commits
    commits = 0
    await eingeschwungen()
    expect({ nachEinschwingen, danach: commits }).toMatchObject({ danach: 0 })
  })

  it("useVotes laedt, bis die Urteile fuer den gelesenen Stand vorliegen (die eigene Stimme ist vorher unbekannt)", async () => {
    const mock = await welt(true)
    const offen: Array<() => void> = []
    Object.assign(mock, { verifyRecordClaim: () => new Promise((resolve) => { offen.push(() => resolve("trusted")) }) })
    await zeige(mock, <Stimmen id="s1" />)
    await eingeschwungen()
    // Records sind gelesen (der Mock laedt synchron), die Verifikation steht aus.
    expect(letzter()).toMatchObject({ loading: true, n: 0 })
    await act(async () => { while (offen.length) offen.shift()!() })
    await eingeschwungen()
    expect(letzter()).toMatchObject({ loading: false, n: 1 })
  })

  it("useVoteUsers loest Namen auf und ist abgeschaltet sofort leer und nicht ladend", async () => {
    const mock = await welt(true)
    function Schaltbar({ an }: { an: boolean }) {
      const r = useVoteUsers("s1", an)
      const eintrag = { id: "s1", loading: r.isLoading, n: r.data.length }
      useLayoutEffect(() => { log.push(eintrag) })
      return null
    }
    await zeige(mock, <Schaltbar an />)
    await eingeschwungen()
    expect(letzter()).toMatchObject({ loading: false, n: 1 })
    log = []
    await zeige(mock, <Schaltbar an={false} />)
    expect(log[0]).toMatchObject({ loading: false, n: 0 })
  })
})

describe("Optimistische Reaktion gehoert zu Connector und Item", () => {
  function zoegernderSchreiber() {
    let bestaetige: (() => void) | null = null
    const c = connector()
    const data = {
      ...c.data,
      createItem: (input: Partial<Item>) => new Promise<Item>((resolve) => { bestaetige = () => resolve({ ...item("neu", "reaction"), ...input } as Item) }),
      updateItem: async () => item("x", "reaction"), deleteItem: async () => {},
    }
    return { data, bestaetige: () => bestaetige?.() }
  }
  let reagiere: ((emoji: string) => Promise<void>) | null = null
  function Leiste({ id }: { id: string }) {
    const r = useReactions(id)
    reagiere = r.react
    const eintrag = { id, loading: r.isLoading, n: r.data.length }
    useLayoutEffect(() => { log.push(eintrag) })
    return null
  }

  it("auf A reagieren und vor der Bestaetigung zu B wechseln: B zeigt nichts davon", async () => {
    const z = zoegernderSchreiber()
    await zeige(z.data, <Leiste id="a" />)
    await act(async () => { void reagiere!("👍") })
    expect(letzter()).toMatchObject({ id: "a", n: 1 })
    log = []
    await zeige(z.data, <Leiste id="b" />)
    await act(async () => { z.bestaetige() })
    await ruhe()
    expect(log.filter((e) => e.id === "b").every((e) => e.n === 0)).toBe(true)
  })

  it("auf A reagieren und zu einem Connector ohne Beziehungen wechseln: nichts erscheint", async () => {
    const z = zoegernderSchreiber()
    await zeige(z.data, <Leiste id="a" />)
    await act(async () => { void reagiere!("👍") })
    log = []
    await zeige(ohneBeziehungen(), <Leiste id="a" />)
    await act(async () => { z.bestaetige() })
    await ruhe()
    expect(log.every((e) => e.n === 0)).toBe(true)
  })
})

/**
 * Drei getrennte Dinge bei Stimmen (Runde 3): erstes Lesen (noch nichts
 * bekannt), eigene Stimme bekannt oder nicht, laufende Nachpruefung neuer
 * Datensaetze. Bestaetigte Zahlen bleiben waehrend einer Nachpruefung
 * sichtbar; gesperrt wird nur, solange die EIGENE Stimme unbekannt ist.
 */
describe("Stimmen: erstes Lesen, eigene Stimme, Nachpruefung", () => {
  const AUSSAGE = item("s1", "statement", { text: "Wir pflanzen Obstbaeume." })
  const AUSSAGE2 = item("s2", "statement", { text: "Wir bauen ein Hochbeet." })
  let HASH = ""
  let HASH2 = ""
  const stimme = (id: string, voter: string, aussage = "s1"): RelationRecord => ({
    id, predicate: "votesOn", from: `global:${voter}`, to: `item:${aussage}`,
    fields: { value: "green", contentHash: aussage === "s1" ? HASH : HASH2 }, createdBy: voter, createdAt: "2026-12-01T10:00:00.000Z",
  })
  async function welt(start: (ich: string) => RelationRecord[], { loaded = true, zweite = [] as RelationRecord[] } = {}) {
    HASH = (await itemContentHash(AUSSAGE))!
    HASH2 = (await itemContentHash(AUSSAGE2))!
    const mock = new MockConnector(
      { items: [AUSSAGE, AUSSAGE2], users: [{ id: "u1", displayName: "Ich" }, { id: "u2", displayName: "Timo" }, { id: "u3", displayName: "Lea" }], groups: [{ id: "g", name: "Garten", data: {} }], groupMembers: { g: ["u1", "u2", "u3"] }, groupItems: { g: [AUSSAGE.id, AUSSAGE2.id] } } as never,
      { allowFixtureAuthors: true },
    )
    mock.setCurrentGroup("g")
    await mock.init()
    const records = createObservable<RelationRecord[]>(start("u1"), loaded)
    const records2 = createObservable<RelationRecord[]>(zweite.map((r) => ({ ...r, to: "item:s2", fields: { ...r.fields, contentHash: HASH2 } })), loaded)
    let halten = false
    const offen: Array<() => void> = []
    let namenHalten = false
    const offeneNamen: Array<() => void> = []
    const getUser = mock.getUser.bind(mock)
    Object.assign(mock, {
      observeRelationRecords: (filter?: { to?: string }) => (filter?.to === "item:s2" ? records2 : records),
      verifyItemClaim: async () => "trusted",
      verifyRecordClaim: () => (halten ? new Promise((resolve) => { offen.push(() => resolve("trusted")) }) : Promise.resolve("trusted")),
      getUser: (id: string) => (namenHalten ? new Promise((resolve) => { offeneNamen.push(() => resolve(getUser(id))) }) : getUser(id)),
    })
    return {
      mock, records, records2,
      halte: () => { halten = true },
      gibFrei: async () => { halten = false; await act(async () => { while (offen.length) offen.shift()!() }) },
      halteNamen: () => { namenHalten = true },
      gibNamenFrei: async () => { namenHalten = false; await act(async () => { while (offeneNamen.length) offeneNamen.shift()!() }) },
    }
  }
  async function eingeschwungen() {
    for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
  }
  type StimmStand = { loading: boolean; total: number; eigeneOffen: boolean }
  let stand: StimmStand[] = []
  function StimmProbe({ aussage = "s1" }: { aussage?: string }) {
    const r = useVotes(aussage)
    const eintrag = { loading: r.isLoading, total: r.data.total, eigeneOffen: r.myVotePending }
    useLayoutEffect(() => { stand.push(eintrag) })
    return null
  }

  it("eine fremde Stimme kommt dazu, ihre Pruefung steht aus: alte Zahlen bleiben, die eigene Stimme bleibt bekannt", async () => {
    const w = await welt((ich) => [stimme("v-ich", ich)])
    stand = []
    await zeige(w.mock, <StimmProbe />)
    await eingeschwungen()
    expect(stand.at(-1)).toEqual({ loading: false, total: 1, eigeneOffen: false })

    w.halte()
    stand = []
    await act(async () => { w.records.set([stimme("v-ich", "u1"), stimme("v-timo", "u2")]) })
    await eingeschwungen()
    expect(stand.length).toBeGreaterThan(0)
    expect(stand.every((s) => !s.loading && s.total === 1 && !s.eigeneOffen)).toBe(true)

    await w.gibFrei()
    await eingeschwungen()
    expect(stand.at(-1)).toEqual({ loading: false, total: 2, eigeneOffen: false })
  })

  it("die eigene Stimme kommt dazu und ist noch ungeprueft: eigene Stimme unbekannt, Zahlen bleiben", async () => {
    const w = await welt(() => [stimme("v-timo", "u2")])
    stand = []
    await zeige(w.mock, <StimmProbe />)
    await eingeschwungen()
    expect(stand.at(-1)).toEqual({ loading: false, total: 1, eigeneOffen: false })

    w.halte()
    await act(async () => { w.records.set([stimme("v-timo", "u2"), stimme("v-ich", "u1")]) })
    await eingeschwungen()
    expect(stand.at(-1)).toEqual({ loading: false, total: 1, eigeneOffen: true })

    await w.gibFrei()
    await eingeschwungen()
    expect(stand.at(-1)).toEqual({ loading: false, total: 2, eigeneOffen: false })
  })

  it("beim ersten Lesen ist noch nichts bekannt: laedt, und die eigene Stimme ist unbekannt", async () => {
    const w = await welt((ich) => [stimme("v-ich", ich)])
    w.halte()
    stand = []
    await zeige(w.mock, <StimmProbe />)
    await eingeschwungen()
    expect(stand.at(-1)).toEqual({ loading: true, total: 0, eigeneOffen: true })
  })

  type NamenStand = { loading: boolean; ids: string }
  let namen: NamenStand[] = []
  function NamenProbe({ an = true }: { an?: boolean }) {
    const r = useVoteUsers("s1", an)
    const eintrag = { loading: r.isLoading, ids: r.data.map((u) => u.id).sort().join(",") }
    useLayoutEffect(() => { namen.push(eintrag) })
    return null
  }

  it("useVoteUsers laedt waehrend der ersten Verifikation (nicht leer und fertig)", async () => {
    const w = await welt((ich) => [stimme("v-ich", ich)])
    w.halte()
    namen = []
    await zeige(w.mock, <NamenProbe />)
    await eingeschwungen()
    expect(namen.every((n) => n.loading)).toBe(true)
    await w.gibFrei()
    await eingeschwungen()
    expect(namen.at(-1)).toEqual({ loading: false, ids: "u1" })
  })

  it("useVoteUsers: eine zurueckgezogene Stimme verschwindet sofort, auch wenn die neue Namensaufloesung laeuft", async () => {
    const w = await welt((ich) => [stimme("v-ich", ich), stimme("v-timo", "u2")])
    namen = []
    await zeige(w.mock, <NamenProbe />)
    await eingeschwungen()
    expect(namen.at(-1)).toEqual({ loading: false, ids: "u1,u2" })

    // Rueckname von u1 und zugleich ein unbekannter Waehler (u3): Dessen
    // Namensanfrage ist wirklich offen, waehrend u1 schon verschwunden sein muss.
    w.halteNamen()
    namen = []
    await act(async () => { w.records.set([stimme("v-timo", "u2"), stimme("v-lea", "u3")]) })
    await eingeschwungen()
    expect(namen.length).toBeGreaterThan(0)
    expect(namen.every((n) => !n.ids.split(",").includes("u1"))).toBe(true)
    expect(namen.at(-1)).toMatchObject({ loading: true })
    await w.gibNamenFrei()
    await eingeschwungen()
    expect(namen.at(-1)).toEqual({ loading: false, ids: "u2,u3" })
  })

  // Der Inhalts-Hash der Aussage gehoert zur Anfrage: Solange er fehlt, ist
  // das erste Lesen nicht abgeschlossen und die eigene Stimme unbekannt.
  function halteHash() {
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    const offen: Array<() => void> = []
    let halten = true
    const spy = vi.spyOn(crypto.subtle, "digest").mockImplementation(((algorithm: AlgorithmIdentifier, data: BufferSource) =>
      halten
        ? new Promise<ArrayBuffer>((resolve, reject) => { offen.push(() => { digest(algorithm, data).then(resolve, reject) }) })
        : digest(algorithm, data)) as typeof crypto.subtle.digest)
    return {
      offen: () => offen.length,
      neueSofort: () => { halten = false },
      gibFrei: async () => { halten = false; await act(async () => { while (offen.length) offen.shift()!() }) },
      ende: () => spy.mockRestore(),
    }
  }

  it("Hash der Aussage angehalten: laedt, keine Zahlen, eigene Stimme unbekannt; danach gezaehlt", async () => {
    const w = await welt((ich) => [stimme("v-ich", ich)])
    const h = halteHash()
    try {
      stand = []
      await zeige(w.mock, <StimmProbe />)
      await eingeschwungen()
      expect(h.offen()).toBeGreaterThan(0)
      expect(stand.length).toBeGreaterThan(0)
      expect(stand.every((s) => s.loading && s.total === 0 && s.eigeneOffen)).toBe(true)
      await h.gibFrei()
      await eingeschwungen()
      expect(stand.at(-1)).toEqual({ loading: false, total: 1, eigeneOffen: false })
    } finally {
      h.ende()
    }
  })

  it("Wechsel der Aussage, waehrend der Hash der alten aussteht: der spaete Hash aendert an der neuen nichts", async () => {
    const w = await welt(() => [stimme("v-timo", "u2")], { zweite: [stimme("v-lea", "u3")] })
    const h = halteHash()
    try {
      stand = []
      await zeige(w.mock, <StimmProbe aussage="s1" />)
      await eingeschwungen()
      expect(stand.at(-1)).toMatchObject({ loading: true, total: 0 })
      h.neueSofort()
      await zeige(w.mock, <StimmProbe aussage="s2" />)
      await eingeschwungen()
      expect(stand.at(-1)).toEqual({ loading: false, total: 1, eigeneOffen: false })
      const vorher = stand.length
      await h.gibFrei()
      await eingeschwungen()
      // Kein neuer Stand durch den spaeten Hash von s1, und s2 bleibt bei seinen Zahlen.
      expect(stand.slice(vorher).every((s) => !s.loading && s.total === 1)).toBe(true)
      expect(stand.at(-1)).toEqual({ loading: false, total: 1, eigeneOffen: false })
    } finally {
      h.ende()
    }
  })

  it("ein abgelehnter Hash beendet das Laden: nichts zaehlt, keine Stimmabgabe, keine unbehandelte Ablehnung", async () => {
    const w = await welt((ich) => [stimme("v-ich", ich)])
    const spy = vi.spyOn(crypto.subtle, "digest").mockImplementation((() => Promise.reject(new Error("kein Hash"))) as typeof crypto.subtle.digest)
    let kannStimmen: boolean[] = []
    function MitStimmrecht() {
      const r = useVotes("s1")
      const eintrag = { loading: r.isLoading, total: r.data.total, eigeneOffen: r.myVotePending }
      const kann = r.canVote
      useLayoutEffect(() => { stand.push(eintrag); kannStimmen.push(kann) })
      return null
    }
    try {
      stand = []
      kannStimmen = []
      const fehler = await fangeAblehnungen(async () => {
        await zeige(w.mock, <MitStimmrecht />)
        await eingeschwungen()
      })
      expect(fehler).toEqual([])
      expect(stand.at(-1)).toEqual({ loading: false, total: 0, eigeneOffen: false })
      expect(kannStimmen.at(-1)).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  /** Am selben Connector meldet sich ein anderer Mensch an (u1 → u2). */
  async function wechsleNutzer(mock: MockConnector, id: string) {
    const intern = mock as unknown as { users: Array<{ id: string; displayName: string }>; currentUser: unknown; currentUserObs: { set(v: unknown): void }; authState: { set(v: unknown): void } }
    const user = intern.users.find((u) => u.id === id)!
    await act(async () => {
      intern.currentUser = user
      intern.currentUserObs.set(user)
      intern.authState.set({ status: "authenticated", user })
    })
  }

  it("Nutzerwechsel bei offener eigener Stimme: u2 sieht sie nicht als seine, und sie wird nicht unter u2 geschrieben", async () => {
    const w = await welt(() => [])
    const offen: Array<() => void> = []
    const lies = w.mock.getRelationRecords.bind(w.mock)
    Object.assign(w.mock, { getRelationRecords: (f: never) => new Promise((resolve) => { offen.push(() => { void lies(f).then(resolve) }) }) })
    const geschrieben = vi.spyOn(w.mock, "createRelationRecord")
    let stimme: ((v: "red") => Promise<void>) | null = null
    const meine: Array<string | undefined> = []
    function Aktion() {
      const r = useVotes("s1")
      stimme = r.vote as never
      const eintrag = r.data.myVote
      useLayoutEffect(() => { meine.push(eintrag) })
      return null
    }
    await zeige(w.mock, <Aktion />)
    await eingeschwungen()
    let laufend: Promise<void> | null = null
    await act(async () => { laufend = stimme!("red") })
    expect(meine.at(-1)).toBe("red")
    await wechsleNutzer(w.mock, "u2")
    await eingeschwungen()
    expect(meine.at(-1)).toBeUndefined()
    await act(async () => { while (offen.length) offen.shift()!(); await laufend })
    await eingeschwungen()
    expect(geschrieben).not.toHaveBeenCalled()
    expect(meine.at(-1)).toBeUndefined()
  })

  // Runde 4: „erstes Lesen abgeschlossen“ = Quelle geladen UND (leer ODER
  // Erstpruefung dieses Stands durch), gebunden an die konkrete Abfrage.
  it("leere Ladevorgabe, dann eine fremde Stimme bei angehaltener Pruefung: laedt durchgehend, bis die Pruefung durch ist", async () => {
    const w = await welt(() => [], { loaded: false })
    w.halte()
    stand = []
    namen = []
    await zeige(w.mock, <><StimmProbe /><NamenProbe /></>)
    await eingeschwungen()
    await act(async () => { w.records.set([stimme("v-timo", "u2")]); w.records.markLoaded() })
    await eingeschwungen()
    expect(stand.every((s) => s.loading)).toBe(true)
    expect(namen.every((n) => n.loading)).toBe(true)
    await w.gibFrei()
    await eingeschwungen()
    expect(stand.at(-1)).toEqual({ loading: false, total: 1, eigeneOffen: false })
    expect(namen.at(-1)).toEqual({ loading: false, ids: "u2" })
  })

  it("Wechsel der Aussage waehrend die Erstpruefung der neuen laeuft: der erste Commit der neuen laedt", async () => {
    const w = await welt(() => [stimme("v-timo", "u2")], { zweite: [stimme("v-lea", "u3")] })
    stand = []
    await zeige(w.mock, <StimmProbe aussage="s1" />)
    await eingeschwungen()
    expect(stand.at(-1)).toEqual({ loading: false, total: 1, eigeneOffen: false })
    w.halte()
    stand = []
    await zeige(w.mock, <StimmProbe aussage="s2" />)
    await eingeschwungen()
    expect(stand.length).toBeGreaterThan(0)
    expect(stand.every((s) => s.loading)).toBe(true)
    await w.gibFrei()
    await eingeschwungen()
    expect(stand.at(-1)).toEqual({ loading: false, total: 1, eigeneOffen: false })
  })

  it("Namensliste ab- und wieder einschalten, waehrend die Pruefung haengt: laedt, statt leer und fertig", async () => {
    const w = await welt(() => [stimme("v-timo", "u2")])
    namen = []
    await zeige(w.mock, <NamenProbe an />)
    await eingeschwungen()
    expect(namen.at(-1)).toEqual({ loading: false, ids: "u2" })
    await zeige(w.mock, <NamenProbe an={false} />)
    w.halte()
    namen = []
    await zeige(w.mock, <NamenProbe an />)
    await eingeschwungen()
    expect(namen.every((n) => n.loading)).toBe(true)
    await w.gibFrei()
    await eingeschwungen()
    expect(namen.at(-1)).toEqual({ loading: false, ids: "u2" })
  })
})

describe("Optimistische Reaktion beim Nutzerwechsel", () => {
  it("u1 reagiert, der Schreibweg haengt, u2 meldet sich an: keine Reaktion als die von u2, und nichts wird unter u2 geschrieben", async () => {
    const mock = new MockConnector(
      { items: [item("p1", "post")], users: [{ id: "u1", displayName: "Ich" }, { id: "u2", displayName: "Timo" }], groups: [{ id: "g", name: "Garten", data: {} }], groupMembers: { g: ["u1", "u2"] }, groupItems: { g: ["p1"] } } as never,
      { allowFixtureAuthors: true },
    )
    mock.setCurrentGroup("g")
    await mock.init()
    const offen: Array<() => void> = []
    const lies = mock.getRelatedItems.bind(mock)
    Object.assign(mock, { getRelatedItems: (...a: never[]) => new Promise((resolve) => { offen.push(() => { void (lies as (...x: never[]) => Promise<Item[]>)(...a).then(resolve) }) }) })
    const geschrieben = vi.spyOn(mock, "createItem")
    let reagiere: ((emoji: string) => Promise<void>) | null = null
    const meine: boolean[] = []
    function Leiste() {
      const r = useReactions("p1")
      reagiere = r.react
      const eintrag = r.data.some((x) => x.isMyReaction)
      useLayoutEffect(() => { meine.push(eintrag) })
      return null
    }
    await zeige(mock, <Leiste />)
    await ruhe()
    let laufend: Promise<void> | null = null
    await act(async () => { laufend = reagiere!("👍") })
    expect(meine.at(-1)).toBe(true)
    const intern = mock as unknown as { users: Array<{ id: string }>; currentUser: unknown; currentUserObs: { set(v: unknown): void }; authState: { set(v: unknown): void } }
    const u2 = intern.users.find((u) => u.id === "u2")!
    await act(async () => { intern.currentUser = u2; intern.currentUserObs.set(u2); intern.authState.set({ status: "authenticated", user: u2 }) })
    await ruhe()
    expect(meine.at(-1)).toBe(false)
    await act(async () => { while (offen.length) offen.shift()!(); await laufend })
    await ruhe()
    expect(geschrieben).not.toHaveBeenCalled()
    expect(meine.at(-1)).toBe(false)
  })
})

describe("Optimistische Reaktion: verzoegertes Fehlschlagen nach einem Wechsel", () => {
  it("auf A reagieren, zu B wechseln, dann scheitert das Schreiben: B bleibt unberuehrt, A zeigt beim Zurueckkehren nichts", async () => {
    let scheitere: (() => void) | null = null
    const c = connector()
    const data = {
      ...c.data,
      createItem: () => new Promise<Item>((_resolve, reject) => { scheitere = () => reject(new Error("Relay down")) }),
      updateItem: async () => item("x", "reaction"), deleteItem: async () => {},
    }
    let reagiere: ((emoji: string) => Promise<void>) | null = null
    function Leiste({ id }: { id: string }) {
      const r = useReactions(id)
      reagiere = r.react
      const eintrag = { id, loading: r.isLoading, n: r.data.length }
      useLayoutEffect(() => { log.push(eintrag) })
      return null
    }
    await zeige(data, <Leiste id="a" />)
    let ergebnis: Promise<void> | null = null
    await act(async () => { ergebnis = reagiere!("👍") })
    await ruhe()
    expect(letzter()).toMatchObject({ id: "a", n: 1 })
    log = []
    await zeige(data, <Leiste id="b" />)
    await act(async () => { scheitere!(); await ergebnis!.catch(() => {}) })
    await ruhe()
    expect(log.every((e) => e.id === "b" && e.n === 0)).toBe(true)
    log = []
    await zeige(data, <Leiste id="a" />)
    await ruhe()
    expect(log.every((e) => e.n === 0)).toBe(true)
  })
})

/**
 * Der Helfer merkt sich nichts ueber die Lebenszeit eines Abos hinaus: Ein
 * erneutes Mounten liest die Quelle, wie sie JETZT ist — schon im ersten
 * Commit (Astra, Runde 3).
 */
describe("useObservableSnapshot: erneutes Mounten liest den heutigen Stand", () => {
  it("A mounten, aushaengen, Quelle auf B, erneut mounten: der erste Commit zeigt B", async () => {
    const A = [item("a", "comment")]
    const B = [item("b", "comment")]
    const quelleObs = createObservable<Item[]>(A)
    const data = { ...connector().data, observeRelatedItems: () => quelleObs }
    const commits: string[] = []
    function Probe() {
      const r = useComments("x")
      const ids = r.data.map((c) => c.item.id).join(",")
      useLayoutEffect(() => { commits.push(ids) })
      return null
    }
    await zeige(data, <Probe />)
    expect(commits).toEqual(["a"])
    await act(async () => root.render(createElement(ConnectorProvider, { connector: data as never }, null)))
    quelleObs.set(B)
    commits.length = 0
    await zeige(data, <Probe />)
    expect(commits[0]).toBe("b")
    expect(commits.every((c) => c === "b")).toBe(true)
  })

  it("das Nutzer-Observable: Logout waehrend der Pause, der erste Commit nach dem erneuten Mounten zeigt niemanden", async () => {
    const ICH: User = { id: "u1", displayName: "Ich" }
    const state = createObservable<AuthState>({ status: "authenticated", user: ICH })
    const user = createObservable<User | null>(ICH)
    const data = {
      ...ohneBeziehungen(),
      getAuthState: () => state, getAuthMethods: () => [], authenticate: async () => ICH, logout: async () => {},
      getCurrentUser: async () => user.current, observeCurrentUser: () => user,
    }
    const commits: string[] = []
    function Probe() {
      const r = useOptionalCurrentUser()
      const wer = r.data?.id ?? "niemand"
      useLayoutEffect(() => { commits.push(wer) })
      return null
    }
    await zeige(data, <Probe />)
    expect(commits).toEqual(["u1"])
    await act(async () => root.render(createElement(ConnectorProvider, { connector: data as never }, null)))
    user.set(null)
    state.set({ status: "unauthenticated" })
    commits.length = 0
    await zeige(data, <Probe />)
    expect(commits[0]).toBe("niemand")
  })

  it("zwei Hooks auf derselben Abfrage mit zwei Fassaden-Objekten zeigen in jedem Commit dasselbe", async () => {
    const mock = new MockConnector(
      { items: [item("s1", "statement")], users: [{ id: "u1", displayName: "Ich" }], groups: [{ id: "g", name: "Garten", data: {} }], groupMembers: { g: ["u1"] }, groupItems: { g: ["s1"] } } as never,
      { allowFixtureAuthors: true },
    )
    mock.setCurrentGroup("g")
    await mock.init()
    const paare: Array<[string, string]> = []
    function Zwei() {
      const a = useRelationRecords({ predicate: "votesOn" })
      const b = useRelationRecords({ predicate: "votesOn" })
      const eintrag: [string, string] = [a.data.map((r) => r.id).join(","), b.data.map((r) => r.id).join(",")]
      useLayoutEffect(() => { paare.push(eintrag) })
      return null
    }
    await zeige(mock, <Zwei />)
    await act(async () => { await mock.createRelationRecord(voteRecordInput("u1", "s1", "green")) })
    await ruhe()
    expect(paare.at(-1)![0]).not.toBe("")
    expect(paare.every(([a, b]) => a === b)).toBe(true)
  })
})
