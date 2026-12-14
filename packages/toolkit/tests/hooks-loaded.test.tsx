// @vitest-environment jsdom
import { act, Activity, createElement, Profiler, startTransition, StrictMode, Suspense, useLayoutEffect, useState, type ReactNode } from "react"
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

/**
 * Eine verdeckte Instanz bleibt dieselbe Anfrage (Runde 6): Ihre Effekte sind
 * abgeschaltet, ihr State bleibt. Ein Ergebnis, das waehrenddessen eintrifft,
 * gilt und ist beim Wiedereinblenden zu sehen.
 */
describe("useRequestState: verdeckt und wieder gezeigt", () => {
  it("ein Suspense-Fallback verdeckt A, die Antwort trifft ein, A wird wieder sichtbar: geladen", async () => {
    const offen = new Map<string, () => void>()
    const data = {
      ...ohneBeziehungen(),
      getRelatedItems: (id: string) => new Promise<Item[]>((resolve) => {
        offen.set(id, () => resolve([{ ...KOMMENTAR, data: { content: "x", replyTo: "c0" } } as Item]))
      }),
      observeRelatedItems: () => createObservable<Item[]>([]),
    }
    let wartet: { promise: Promise<void>; los: () => void } | null = null
    function Haengt() {
      if (wartet) throw wartet.promise
      return null
    }
    let setzeHaengt: ((an: boolean) => void) | null = null
    function App() {
      const [haengt, setHaengt] = useState(false)
      setzeHaengt = setHaengt
      const r = useReplies("a", "c0")
      const eintrag = { id: "a", loading: r.isLoading, n: r.data.length }
      useLayoutEffect(() => { log.push(eintrag) })
      return haengt ? <Haengt /> : null
    }
    await zeige(data, <Suspense fallback={<p>verdeckt</p>}><App /></Suspense>)
    expect(letzter()).toMatchObject({ loading: true, n: 0 })
    // Dringende Aktualisierung, kein Uebergang: Der Fallback verdeckt A.
    let los: () => void = () => {}
    wartet = { promise: new Promise<void>((resolve) => { los = resolve }), los: () => los() }
    await act(async () => { setzeHaengt!(true) })
    await ruhe()
    expect(host.textContent).toContain("verdeckt")
    await act(async () => { offen.get("a")!() })
    await ruhe()
    // Wieder sichtbar: Die Antwort, die waehrend des Verdeckens kam, gilt.
    const w = wartet
    wartet = null
    await act(async () => { w.los(); setzeHaengt!(false) })
    await ruhe()
    expect(host.textContent).not.toContain("verdeckt")
    expect(letzter()).toMatchObject({ loading: false, n: 1 })
  })

  it("<Activity>: eine optimistische Reaktion scheitert waehrend hidden; nach visible steht sie nicht mehr da", async () => {
    let scheitere: (() => void) | null = null
    const c = connector()
    const data = {
      ...c.data,
      createItem: () => new Promise<Item>((_resolve, reject) => { scheitere = () => reject(new Error("Relay down")) }),
      updateItem: async () => item("x", "reaction"), deleteItem: async () => {},
    }
    let reagiere: ((emoji: string) => Promise<void>) | null = null
    function Leiste() {
      const r = useReactions("a")
      reagiere = r.react
      const eintrag = { id: "a", loading: r.isLoading, n: r.data.length }
      useLayoutEffect(() => { log.push(eintrag) })
      return null
    }
    const mit = (mode: "visible" | "hidden") => <Activity mode={mode}><Leiste /></Activity>
    await zeige(data, mit("visible"))
    let laufend: Promise<void> | null = null
    await act(async () => { laufend = reagiere!("👍") })
    await ruhe()
    expect(letzter()).toMatchObject({ n: 1 })
    await zeige(data, mit("hidden"))
    await act(async () => { scheitere!(); await laufend!.catch(() => {}) })
    await ruhe()
    log = []
    await zeige(data, mit("visible"))
    await ruhe()
    expect(log.length).toBeGreaterThan(0)
    expect(letzter()).toMatchObject({ n: 0 })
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

/**
 * Ein gescheiterter NEUER Abruf derselben Anfrage ersetzt einen schon
 * geladenen Stand nicht durch leer (#677). Unter `<Activity>` bricht der
 * Leseeffekt beim Verbergen ab und liest beim Anzeigen neu.
 */
describe("Gescheiterter Neuabruf derselben Anfrage behaelt den guten Stand", () => {
  function erstGutDannFehler() {
    let aufrufe = 0
    const data = {
      ...ohneBeziehungen(),
      getRelatedItems: async (_id: string, predicate: string) => {
        aufrufe += 1
        if (aufrufe > 1) throw new Error("Relay down")
        return predicate === "commentOn" ? [{ ...KOMMENTAR, createdBy: "u1", data: { content: "x", replyTo: "c0" } } as Item] : [REAKTION]
      },
      observeRelatedItems: () => createObservable<Item[]>([{ ...KOMMENTAR, createdBy: "u1" } as Item]),
      getUser: async (id: string) => {
        if (aufrufe > 1) throw new Error("Lookup down")
        return { id, displayName: "Ich" }
      },
    }
    return { data, nachErstem: () => { aufrufe = Math.max(aufrufe, 1) } }
  }
  const Antworten = probe((id) => { const r = useReplies(id, "c0"); return { loading: r.isLoading, n: r.data.length } })
  const Reagierende = probe((id) => { const r = useReactionUsers(id); return { loading: r.isLoading, n: r.data.length } })

  it.each([["useReplies", Antworten], ["useReactionUsers", Reagierende]] as Array<[string, Probe]>)("%s: <Activity> aus und ein, der Neuabruf scheitert: der Eintrag bleibt", async (_name, Probe) => {
    const w = erstGutDannFehler()
    const mit = (mode: "visible" | "hidden") => <Activity mode={mode}><Probe id="a" /></Activity>
    await zeige(w.data, mit("visible"))
    await ruhe()
    expect(letzter()).toMatchObject({ loading: false, n: 1 })
    await zeige(w.data, mit("hidden"))
    await ruhe()
    log = []
    await zeige(w.data, mit("visible"))
    await ruhe()
    expect(log.length).toBeGreaterThan(0)
    expect(log.every((e) => e.n === 1)).toBe(true)
    expect(letzter()).toMatchObject({ loading: false, n: 1 })
  })

  /**
   * Ein Fehler ist keine Auskunft: Der bekannte Name bleibt. Ein ERFOLGREICHES
   * `null` ist eine neue Auskunft (der Nutzer ist nicht mehr auffindbar): Name
   * und Avatar fallen, es steht die Autoren-Id (#678).
   */
  it.each([
    ["scheitert", "fehler", { name: "Ich", avatar: "ich.png" }],
    ["liefert null", "null", { name: "u1", avatar: undefined }],
  ] as const)("useComments: <Activity> aus und ein, die Namensabfrage %s", async (_name, zweite, erwartet) => {
    let lookups = 0
    const data = {
      ...ohneBeziehungen(),
      getRelatedItems: async () => [],
      observeRelatedItems: () => createObservable<Item[]>([{ ...KOMMENTAR, createdBy: "u1" } as Item]),
      getUser: async (id: string) => {
        lookups += 1
        if (lookups > 1) {
          if (zweite === "fehler") throw new Error("Lookup down")
          return null
        }
        return { id, displayName: "Ich", avatarUrl: "ich.png" }
      },
    }
    const autoren: Array<{ name: string; avatar?: string }> = []
    function Autor() {
      const r = useComments("a")
      const eintrag = { name: r.data[0]?.authorName ?? "-", avatar: r.data[0]?.authorAvatar }
      useLayoutEffect(() => { autoren.push(eintrag) })
      return null
    }
    const mit = (mode: "visible" | "hidden") => <Activity mode={mode}><Autor /></Activity>
    await zeige(data, mit("visible"))
    await ruhe()
    expect(autoren.at(-1)).toEqual({ name: "Ich", avatar: "ich.png" })
    await zeige(data, mit("hidden"))
    await ruhe()
    autoren.length = 0
    await zeige(data, mit("visible"))
    await ruhe()
    expect(lookups).toBeGreaterThan(1)
    expect(autoren.at(-1)).toEqual(erwartet)
    if (zweite === "fehler") expect(autoren.every((a) => a.name === "Ich" && a.avatar === "ich.png")).toBe(true)
  })

  /**
   * Dieselbe Regel fuer Antworten und Reagierende: Ein ERFOLGREICHER Neuabruf
   * ersetzt den alten Stand, auch durch leer; bei den Namen ersetzt ein
   * erfolgreiches `null` den Namen durch die Id, ein Fehler laesst ihn stehen.
   */
  function zweiterAbruf(liste: "gleich" | "leer", nutzer: "gleich" | "null" | "fehler") {
    let listen = 0
    let nachschlagen = 0
    const data = {
      ...ohneBeziehungen(),
      getRelatedItems: async (_id: string, predicate: string) => {
        listen += 1
        if (listen > 1 && liste === "leer") return []
        return predicate === "commentOn" ? [{ ...KOMMENTAR, createdBy: "u1", data: { content: "x", replyTo: "c0" } } as Item] : [REAKTION]
      },
      observeRelatedItems: () => createObservable<Item[]>([]),
      getUser: async (id: string) => {
        nachschlagen += 1
        if (nachschlagen > 1 && nutzer === "fehler") throw new Error("Lookup down")
        if (nachschlagen > 1 && nutzer === "null") return null
        return { id, displayName: "Ich", avatarUrl: "ich.png" }
      },
    }
    return { data, abrufe: () => listen }
  }
  type NamenStand = { loading: boolean; namen: string }
  const namensProbe = (lese: () => { loading: boolean; namen: string[] }) => function NamensProbe({ ziel }: { ziel: NamenStand[] }) {
    const r = lese()
    const eintrag = { loading: r.loading, namen: r.namen.join(",") }
    useLayoutEffect(() => { ziel.push(eintrag) })
    return null
  }
  const AntwortNamen = namensProbe(() => {
    const r = useReplies("a", "c0")
    return { loading: r.isLoading, namen: r.data.map((x) => `${x.authorName}/${x.authorAvatar ?? "-"}`) }
  })
  const ReagierendeNamen = namensProbe(() => {
    const r = useReactionUsers("a")
    return { loading: r.isLoading, namen: r.data.map((x) => `${x.displayName}/${x.avatarUrl ?? "-"}`) }
  })

  describe.each([["useReplies", AntwortNamen], ["useReactionUsers", ReagierendeNamen]] as const)("%s: der Neuabruf gelingt", (_name, Probe) => {
    it.each([
      ["leere Liste: der Eintrag faellt", "leer", "gleich", ""],
      ["Namensabfrage scheitert: der bekannte Name bleibt", "gleich", "fehler", "Ich/ich.png"],
      ["Namensabfrage liefert null: die Id ersetzt Name und Avatar", "gleich", "null", "u1/-"],
    ] as const)("%s", async (_fall, liste, nutzer, erwartet) => {
      const w = zweiterAbruf(liste, nutzer)
      const stand: NamenStand[] = []
      const mit = (mode: "visible" | "hidden") => <Activity mode={mode}><Probe ziel={stand} /></Activity>
      await zeige(w.data, mit("visible"))
      await ruhe()
      expect(stand.at(-1)).toEqual({ loading: false, namen: "Ich/ich.png" })
      await zeige(w.data, mit("hidden"))
      await ruhe()
      stand.length = 0
      await zeige(w.data, mit("visible"))
      await ruhe()
      expect(w.abrufe()).toBeGreaterThan(1)
      expect(stand.at(-1)).toEqual({ loading: false, namen: erwartet })
      if (nutzer === "fehler") expect(stand.every((s) => s.namen === "Ich/ich.png")).toBe(true)
    })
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
  // Verschiedener hashrelevanter Inhalt (`title`; `text` geht nicht in den
  // Hash ein), damit ein veralteter Hash der einen Aussage auffiele (#677).
  const AUSSAGE = item("s1", "statement", { title: "Obstbaeume", text: "Wir pflanzen Obstbaeume." })
  const AUSSAGE2 = item("s2", "statement", { title: "Hochbeet", text: "Wir bauen ein Hochbeet." })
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
      offeneNamen: () => offeneNamen.length,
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
    expect(HASH).not.toBe(HASH2)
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

  it("<Activity>: Stimme von u1, verdeckt, Wechsel auf u2, Abbruch, u1 kehrt zurueck: keine offene Stimme mehr", async () => {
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
    const mit = (mode: "visible" | "hidden") => <Activity mode={mode}><Aktion /></Activity>
    await zeige(w.mock, mit("visible"))
    await eingeschwungen()
    let laufend: Promise<void> | null = null
    await act(async () => { laufend = stimme!("red") })
    expect(meine.at(-1)).toBe("red")
    await zeige(w.mock, mit("hidden"))
    await wechsleNutzer(w.mock, "u2")
    await act(async () => { while (offen.length) offen.shift()!(); await laufend })
    await wechsleNutzer(w.mock, "u1")
    meine.length = 0
    await zeige(w.mock, mit("visible"))
    await eingeschwungen()
    expect(geschrieben).not.toHaveBeenCalled()
    expect(meine.length).toBeGreaterThan(0)
    expect(meine.at(-1)).toBeUndefined()
  })

  it("useVoteUsers loest fehlende Namen parallel auf, mit der Id als Rueckfall je Person", async () => {
    const w = await welt(() => [])
    w.halteNamen()
    namen = []
    await zeige(w.mock, <NamenProbe />)
    await eingeschwungen()
    await act(async () => { w.records.set([stimme("v-timo", "u2"), stimme("v-lea", "u3")]) })
    await eingeschwungen()
    // Beide Anfragen laufen gleichzeitig, nicht nacheinander.
    expect(w.offeneNamen()).toBe(2)
    await w.gibNamenFrei()
    await eingeschwungen()
    expect(namen.at(-1)).toEqual({ loading: false, ids: "u2,u3" })
  })

  it("useVoteUsers: scheitert eine Nachfrage, steht dort die Id, bei der anderen der Name", async () => {
    const w = await welt(() => [stimme("v-timo", "u2"), stimme("v-lea", "u3")])
    const getUser = w.mock.getUser.bind(w.mock)
    Object.assign(w.mock, { getUser: (id: string) => (id === "u3" ? Promise.reject(new Error("unbekannt")) : getUser(id)) })
    const namenListe: Array<Record<string, string>> = []
    function Namen() {
      const r = useVoteUsers("s1")
      const eintrag = Object.fromEntries(r.data.map((u) => [u.id, u.displayName]))
      useLayoutEffect(() => { namenListe.push(eintrag) })
      return null
    }
    await zeige(w.mock, <Namen />)
    await eingeschwungen()
    expect(namenListe.at(-1)).toEqual({ u2: "Timo", u3: "u3" })
  })

  it("Stimmen-Reparatur: die Anmeldung wechselt vor der Reparatur — kein Update, die optimistische Stimme ist weg", async () => {
    const w = await welt(() => [])
    const intern = w.mock as unknown as { users: Array<{ id: string }>; currentUser: unknown }
    // Der idempotente Create liefert einen vorhandenen, reparaturbeduerftigen
    // Datensatz; danach meldet sich still ein anderer Mensch an.
    Object.assign(w.mock, {
      createRelationRecord: async () => {
        intern.currentUser = intern.users.find((u) => u.id === "u2")
        return { ...stimme("v-ich", "u1"), fields: { value: "purple", contentHash: HASH } }
      },
    })
    const repariert = vi.spyOn(w.mock, "updateRelationRecord")
    let stimmeAb: ((v: "red") => Promise<void>) | null = null
    const meine: Array<string | undefined> = []
    function Aktion() {
      const r = useVotes("s1")
      stimmeAb = r.vote as never
      const eintrag = r.data.myVote
      useLayoutEffect(() => { meine.push(eintrag) })
      return null
    }
    await zeige(w.mock, <Aktion />)
    await eingeschwungen()
    await act(async () => { await stimmeAb!("red") })
    await eingeschwungen()
    expect(repariert).not.toHaveBeenCalled()
    expect(meine.at(-1)).toBeUndefined()
  })

  it.each([["Hash", "digest"], ["Urteile", "verify"]] as const)("<Activity> aus und ein, der Neuabruf (%s) scheitert: die bestaetigte Zahl bleibt", async (_name, was) => {
    const w = await welt(() => [stimme("v-timo", "u2")])
    stand = []
    const mit = (mode: "visible" | "hidden") => <Activity mode={mode}><StimmProbe /></Activity>
    await zeige(w.mock, mit("visible"))
    await eingeschwungen()
    expect(stand.at(-1)).toEqual({ loading: false, total: 1, eigeneOffen: false })
    await zeige(w.mock, mit("hidden"))
    await eingeschwungen()
    const spy = was === "digest"
      ? vi.spyOn(crypto.subtle, "digest").mockImplementation((() => Promise.reject(new Error("kein Hash"))) as typeof crypto.subtle.digest)
      : null
    if (was === "verify") Object.assign(w.mock, { verifyRecordClaim: () => Promise.reject(new Error("Pruefer weg")) })
    try {
      stand = []
      await zeige(w.mock, mit("visible"))
      await eingeschwungen()
      expect(stand.length).toBeGreaterThan(0)
      expect(stand.every((x) => x.total === 1)).toBe(true)
    } finally {
      spy?.mockRestore()
    }
  })

  // Die Gegenprobe: Ein GELUNGENER Neuabruf mit negativem Urteil ist eine
  // neue Auskunft und ersetzt den alten Stand (#678).
  it.each([["Urteil ueber die Stimme", "record"], ["Urteil ueber die Aussage", "item"]] as const)("<Activity> aus und ein, der Neuabruf gelingt negativ (%s): nichts zaehlt mehr", async (_name, was) => {
    const w = await welt(() => [stimme("v-timo", "u2")])
    stand = []
    const mit = (mode: "visible" | "hidden") => <Activity mode={mode}><StimmProbe /></Activity>
    await zeige(w.mock, mit("visible"))
    await eingeschwungen()
    expect(stand.at(-1)).toEqual({ loading: false, total: 1, eigeneOffen: false })
    await zeige(w.mock, mit("hidden"))
    await eingeschwungen()
    Object.assign(w.mock, was === "record" ? { verifyRecordClaim: async () => "invalid" } : { verifyItemClaim: async () => "invalid" })
    stand = []
    await zeige(w.mock, mit("visible"))
    await eingeschwungen()
    expect(stand.at(-1)).toMatchObject({ total: 0 })
  })

  // Jede Bedingung des ersten Lesens endet auch ohne die jeweilige Faehigkeit
  // sofort (#677): ohne Stimmen-Lesen gibt es nichts zu laden, auch wenn die
  // Aussage noch laedt.
  type VoteStand = { loading: boolean; total: number; eigeneOffen: boolean; kann: boolean }
  function VoteProbe({ log: ziel }: { log: VoteStand[] }) {
    const r = useVotes("s1")
    const e = { loading: r.isLoading, total: r.data.total, eigeneOffen: r.myVotePending, kann: r.canVote }
    useLayoutEffect(() => { ziel.push(e) })
    return null
  }

  it("ohne Stimmen-Lesen: sofort geladen, keine Stimmen, keine Stimmabgabe — auch wenn die Aussage noch laedt", async () => {
    const data = { ...ohneBeziehungen(), observeItem: () => createObservable<Item | null>(null, false) }
    const verlauf: VoteStand[] = []
    const namenVerlauf: boolean[] = []
    function Namen() {
      const r = useVoteUsers("s1")
      const l = r.isLoading
      useLayoutEffect(() => { namenVerlauf.push(l) })
      return null
    }
    await zeige(data, <><VoteProbe log={verlauf} /><Namen /></>)
    expect(verlauf[0]).toEqual({ loading: false, total: 0, eigeneOffen: false, kann: false })
    expect(namenVerlauf[0]).toBe(false)
  })

  it("ohne Stimmen-Schreiben: das erste Lesen endet normal, nur die Stimmabgabe entfaellt", async () => {
    const w = await welt((ich) => [stimme("v-ich", ich)])
    Object.assign(w.mock, { createRelationRecord: undefined, updateRelationRecord: undefined, deleteRelationRecord: undefined })
    const verlauf: VoteStand[] = []
    await zeige(w.mock, <VoteProbe log={verlauf} />)
    await eingeschwungen()
    expect(verlauf.at(-1)).toEqual({ loading: false, total: 1, eigeneOffen: false, kann: false })
  })

  it("ohne Verifikation: das erste Lesen endet mit dem geladenen Stand; ohne Urteil zaehlt nichts", async () => {
    const w = await welt((ich) => [stimme("v-ich", ich)])
    Object.assign(w.mock, { verifyRecordClaim: undefined, verifyItemClaim: undefined })
    const verlauf: VoteStand[] = []
    await zeige(w.mock, <VoteProbe log={verlauf} />)
    await eingeschwungen()
    expect(verlauf.at(-1)).toMatchObject({ loading: false, total: 0, eigeneOffen: false })
  })

  it("ohne Anmeldung: das erste Lesen endet, die Zahlen stehen, keine Stimmabgabe", async () => {
    const w = await welt(() => [stimme("v-timo", "u2")])
    // Ohne Authenticatable: die Anmelde-Methoden sind nicht vorhanden.
    const ohneAnmeldung = new Proxy(w.mock, {
      has: (target, key) => (key === "getAuthState" || key === "authenticate" ? false : key in target),
    })
    const verlauf: VoteStand[] = []
    await zeige(ohneAnmeldung, <VoteProbe log={verlauf} />)
    await eingeschwungen()
    expect(verlauf.at(-1)).toEqual({ loading: false, total: 1, eigeneOffen: false, kann: false })
  })

  it("ohne Nutzer-Nachschlagen: die Namensliste endet mit den Ids", async () => {
    const w = await welt(() => [stimme("v-timo", "u2")])
    Object.assign(w.mock, { getUser: undefined })
    namen = []
    await zeige(w.mock, <NamenProbe />)
    await eingeschwungen()
    expect(namen.at(-1)).toEqual({ loading: false, ids: "u2" })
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

describe("Autorennamen gehoeren zur Anfrage", () => {
  it("Kommentar B nach Connectorwechsel zeigt im ersten Commit nicht den Namen aus A", async () => {
    const kommentar = (id: string) => ({ ...item(id, "comment", { content: "x" }), createdBy: "u1" }) as Item
    const mitNamen = {
      ...ohneBeziehungen(),
      getRelatedItems: async () => [kommentar("ca")],
      observeRelatedItems: () => createObservable<Item[]>([kommentar("ca")]),
      getUser: async (id: string) => ({ id, displayName: "Ich" }),
    }
    const ohneNamen = {
      ...ohneBeziehungen(),
      getRelatedItems: async () => [kommentar("cb")],
      observeRelatedItems: () => createObservable<Item[]>([kommentar("cb")]),
    }
    const namen: Array<{ id: string; name: string | undefined }> = []
    function Autor({ id }: { id: string }) {
      const r = useComments(id)
      const eintrag = { id, name: r.data[0]?.authorName }
      useLayoutEffect(() => { namen.push(eintrag) })
      return null
    }
    await zeige(mitNamen, <Autor id="a" />)
    await ruhe()
    expect(namen.at(-1)).toEqual({ id: "a", name: "Ich" })
    const vorWechsel = namen.length
    await zeige(ohneNamen, <Autor id="b" />)
    expect(namen[vorWechsel]).toEqual({ id: "b", name: "u1" })
    await ruhe()
    expect(namen.at(-1)).toEqual({ id: "b", name: "u1" })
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
    const vorWechsel = meine.length
    await act(async () => { intern.currentUser = u2; intern.currentUserObs.set(u2); intern.authState.set({ status: "authenticated", user: u2 }) })
    // Schon der ERSTE Commit nach dem Wechsel zeigt die Reaktion nicht als die von u2.
    expect(meine.length).toBeGreaterThan(vorWechsel)
    expect(meine[vorWechsel]).toBe(false)
    await ruhe()
    expect(meine.at(-1)).toBe(false)
    await act(async () => { while (offen.length) offen.shift()!(); await laufend })
    await ruhe()
    expect(geschrieben).not.toHaveBeenCalled()
    expect(meine.at(-1)).toBe(false)
  })
})

/**
 * Jeder Ausgang einer optimistischen Aktion nimmt den Eintrag zurueck oder
 * ersetzt ihn — auch der Abbruch wegen fremder Anmeldung (Runde 7).
 */
describe("Optimistische Aktion: jeder Ausgang nimmt den Eintrag zurueck", () => {
  async function reaktionsWelt(eigene: Item[] = []) {
    const mock = new MockConnector(
      { items: [item("p1", "post"), ...eigene], users: [{ id: "u1", displayName: "Ich" }, { id: "u2", displayName: "Timo" }], groups: [{ id: "g", name: "Garten", data: {} }], groupMembers: { g: ["u1", "u2"] }, groupItems: { g: ["p1", ...eigene.map((e) => e.id)] } } as never,
      { allowFixtureAuthors: true },
    )
    mock.setCurrentGroup("g")
    await mock.init()
    const intern = mock as unknown as { users: Array<{ id: string }>; currentUser: unknown; currentUserObs: { set(v: unknown): void }; authState: { set(v: unknown): void } }
    const melde = (id: string) => {
      const u = intern.users.find((x) => x.id === id)!
      intern.currentUser = u
      intern.currentUserObs.set(u)
      intern.authState.set({ status: "authenticated", user: u })
    }
    return { mock, melde }
  }
  function halteLesen(mock: MockConnector) {
    const offen: Array<() => void> = []
    const lies = mock.getRelatedItems.bind(mock)
    Object.assign(mock, { getRelatedItems: (...a: never[]) => new Promise((resolve) => { offen.push(() => { void (lies as (...x: never[]) => Promise<Item[]>)(...a).then(resolve) }) }) })
    return () => { while (offen.length) offen.shift()!() }
  }
  let reagiere: ((emoji: string) => Promise<void>) | null = null
  const meine: boolean[] = []
  function Leiste() {
    const r = useReactions("p1")
    reagiere = r.react
    const eintrag = r.data.some((x) => x.isMyReaction)
    useLayoutEffect(() => { meine.push(eintrag) })
    return null
  }

  it("<Activity>: u1 klickt, verdeckt, Anmeldung wechselt auf u2, Abbruch, u1 kehrt zurueck: kein Eintrag mehr", async () => {
    const { mock, melde } = await reaktionsWelt()
    const gibFrei = halteLesen(mock)
    const geschrieben = vi.spyOn(mock, "createItem")
    meine.length = 0
    const mit = (mode: "visible" | "hidden") => <Activity mode={mode}><Leiste /></Activity>
    await zeige(mock, mit("visible"))
    await ruhe()
    let laufend: Promise<void> | null = null
    await act(async () => { laufend = reagiere!("👍") })
    expect(meine.at(-1)).toBe(true)
    await zeige(mock, mit("hidden"))
    await act(async () => { melde("u2") })
    await act(async () => { gibFrei(); await laufend })
    await act(async () => { melde("u1") })
    await ruhe()
    meine.length = 0
    await zeige(mock, mit("visible"))
    await ruhe()
    expect(geschrieben).not.toHaveBeenCalled()
    expect(meine.length).toBeGreaterThan(0)
    expect(meine.at(-1)).toBe(false)
  })

  it("derselbe Abbruch ohne Verdecken: nach der Rueckkehr von u1 kein Eintrag", async () => {
    const { mock, melde } = await reaktionsWelt()
    const gibFrei = halteLesen(mock)
    const geschrieben = vi.spyOn(mock, "createItem")
    meine.length = 0
    await zeige(mock, <Leiste />)
    await ruhe()
    let laufend: Promise<void> | null = null
    await act(async () => { laufend = reagiere!("👍") })
    await act(async () => { melde("u2") })
    await act(async () => { gibFrei(); await laufend })
    await act(async () => { melde("u1") })
    await ruhe()
    expect(geschrieben).not.toHaveBeenCalled()
    expect(meine.at(-1)).toBe(false)
  })

  /**
   * Teilweise ausgefuehrt (Runde 8): Endet ein Klick, nachdem schon etwas
   * geschrieben wurde, steht im Fehler, was geschah und was ausfiel. Die
   * Sitzung wechselt hier STILL (der Connector meldet sich unter einem
   * anderen Menschen, die Oberflaeche weiss es noch nicht) — so bleibt die
   * Anfrage von u1 aktiv und ihr Fehler sichtbar.
   */
  describe("teilweise ausgefuehrt: das Fehlerfeld sagt, was geschah", () => {
    const reaktion = (id: string, emoji = "👍") => ({ id, type: "reaction", createdBy: "u1", createdAt: "2026-12-01T10:00:00.000Z", data: { emoji }, relations: [{ predicate: "reactsTo", target: "item:p1" }] }) as Item
    let fehler: unknown = null
    function MitFehler() {
      const r = useReactions("p1")
      reagiere = r.react
      fehler = r.error
      return null
    }
    async function gespeichert(mock: MockConnector) {
      return (await mock.getRelatedItems("p1", "reactsTo", { direction: "to" })).map((r) => r.id).sort()
    }
    function nachErsterLoeschung(mock: MockConnector, danach: () => void) {
      const loesche = mock.deleteItem.bind(mock)
      let erste = true
      Object.assign(mock, {
        deleteItem: async (id: string) => {
          await loesche(id)
          if (erste) { erste = false; danach() }
        },
      })
    }
    const stillAuf = (mock: MockConnector, id: string) => {
      const intern = mock as unknown as { users: Array<{ id: string }>; currentUser: unknown }
      intern.currentUser = intern.users.find((u) => u.id === id)
    }

    it("👍 → 🎉: die Loeschung gelingt, vor dem Anlegen wechselt die Anmeldung", async () => {
      const { mock } = await reaktionsWelt([reaktion("r-a")])
      nachErsterLoeschung(mock, () => stillAuf(mock, "u2"))
      const angelegt = vi.spyOn(mock, "createItem")
      await zeige(mock, <MitFehler />)
      await ruhe()
      await act(async () => { await reagiere!("🎉") })
      await ruhe()
      expect(angelegt).not.toHaveBeenCalled()
      expect(await gespeichert(mock)).toEqual([])
      expect(fehler).toMatchObject({ emoji: "🎉", readFailed: false, deleted: ["r-a"], failedDeletes: [], skippedDeletes: [], writeFailed: true, stoppedBy: "identity" })
    })

    it("👍 → 🎉: die Loeschung gelingt, die Pruefung vor dem Anlegen wirft", async () => {
      const { mock } = await reaktionsWelt([reaktion("r-a")])
      nachErsterLoeschung(mock, () => { Object.assign(mock, { getCurrentUser: async () => { throw new Error("Sitzung weg") } }) })
      await zeige(mock, <MitFehler />)
      await ruhe()
      await act(async () => { await reagiere!("🎉") })
      await ruhe()
      expect(await gespeichert(mock)).toEqual([])
      // Kein „nichts geaendert“: die alte Reaktion ist schon weg.
      expect(fehler).toMatchObject({ emoji: "🎉", readFailed: false, deleted: ["r-a"], writeFailed: true, stoppedBy: "read" })
    })

    it("Wechsel zwischen zwei Loeschungen: der Rest bleibt, und der Fehler nennt ihn", async () => {
      const { mock } = await reaktionsWelt([reaktion("r-a"), reaktion("r-b")])
      nachErsterLoeschung(mock, () => stillAuf(mock, "u2"))
      await zeige(mock, <MitFehler />)
      await ruhe()
      await act(async () => { await reagiere!("🎉") })
      await ruhe()
      const rest = await gespeichert(mock)
      expect(rest).toHaveLength(1)
      const geloescht = ["r-a", "r-b"].filter((id) => !rest.includes(id))
      expect(fehler).toMatchObject({ emoji: "🎉", readFailed: false, deleted: geloescht, failedDeletes: [], skippedDeletes: rest, writeFailed: true, stoppedBy: "identity" })
    })
  })

  it("Identitaetswechsel zwischen zwei Loeschungen: die zweite findet nicht statt", async () => {
    const reaktion = (id: string) => ({ id, type: "reaction", createdBy: "u1", createdAt: "2026-12-01T10:00:00.000Z", data: { emoji: "👍" }, relations: [{ predicate: "reactsTo", target: "item:p1" }] }) as Item
    const { mock, melde } = await reaktionsWelt([reaktion("r-a"), reaktion("r-b")])
    const loesche = mock.deleteItem.bind(mock)
    const geloescht: string[] = []
    Object.assign(mock, {
      deleteItem: async (id: string) => {
        geloescht.push(id)
        await loesche(id)
        // Nach der ersten Loeschung meldet sich ein anderer Mensch an.
        melde("u2")
      },
    })
    await zeige(mock, <Leiste />)
    await ruhe()
    await act(async () => { await reagiere!("🎉") })
    await ruhe()
    expect(geloescht).toHaveLength(1)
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
