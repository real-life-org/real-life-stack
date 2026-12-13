// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createMemoryRouter, RouterProvider } from "react-router-dom"
import { createObservable, type DataInterface, type Item } from "@real-life/data-interface"
import { MockConnector } from "@real-life/mock-connector"

import { ConnectorProvider } from "../src/hooks/connector-context"
import { RoutedAppFrame } from "../src/components/router/routed-app-frame"

/**
 * Die Module mit einem Lese-Connector im echten Rahmen (wie
 * `lese-connector.test.tsx`): kein Schreiben, kein aktueller Nutzer, mit oder
 * ohne Gruppen. Was eine dieser Faehigkeiten braucht, bietet der Rahmen nicht
 * an — weder als Knopf noch ueber eine URL (Spec 03; calendar.md und
 * kanban.md, Capabilities). Der Plusknopf des Hosts ist das Vorbild.
 */

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.stubGlobal("matchMedia", (query: string) => ({
  matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {},
  addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false,
}))
class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal("ResizeObserver", ResizeObserverStub)
Element.prototype.scrollIntoView ??= function scrollIntoView() {}

const LESEN = new Set([
  "init", "dispose", "getItems", "getItem", "observe", "observeItem",
  "getRelatedItems", "observeRelatedItems",
  "getRelationRecords", "observeRelationRecords", "getRelationNeighbors", "observeRelationNeighbors",
])
/** Was ein Lese-Connector MIT Gruppen nicht kann: Items schreiben und anmelden. */
const SCHREIBEN_UND_ANMELDEN = new Set([
  "createItem", "updateItem", "deleteItem",
  "getAuthState", "authenticate", "logout", "getCurrentUser", "observeCurrentUser",
])

/** Derselbe Connector, reduziert auf die Methoden, die `erlaubt` durchlaesst. */
function reduziert(connector: DataInterface, erlaubt: (key: string) => boolean): DataInterface {
  return new Proxy(connector, {
    has: (target, key) => (typeof key === "string" && typeof Reflect.get(target, key) === "function" ? erlaubt(key) : key in target),
    get: (target, key) => {
      const value = Reflect.get(target, key, target)
      if (typeof value !== "function") return value
      return typeof key === "string" && erlaubt(key) ? value.bind(target) : undefined
    },
  }) as DataInterface
}
/** Nur der Lesevertrag: keine Gruppen, kein Schreiben, keine Anmeldung. */
const nurLesend = (c: DataInterface) => reduziert(c, (key) => LESEN.has(key))
/** Lesen samt Gruppen und Item-Zuordnung — aber kein Schreiben und kein Nutzer. */
const lesendMitGruppen = (c: DataInterface) => reduziert(c, (key) => !SCHREIBEN_UND_ANMELDEN.has(key))

const AUFGABE: Item = {
  id: "t-kompost", type: "task", createdBy: "u-me", createdAt: "2026-11-06T10:00:00.000Z",
  data: { title: "Kompost umsetzen", status: "todo" }, relations: [{ predicate: "assignedTo", target: "global:u-me" }],
}
const ZWEITE: Item = { id: "t-beet", type: "task", createdBy: "u-me", createdAt: "2026-11-07T10:00:00.000Z", data: { title: "Beet umgraben", status: "todo" } }

let host: HTMLDivElement
let root: Root
let connector: MockConnector

async function settle() {
  for (let round = 0; round < 5; round++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
  }
}

async function zeige(pfad: string, data: DataInterface) {
  const modul = pfad.split(/[/?]/)[2]
  const router = createMemoryRouter([{ path: "*", element: createElement(RoutedAppFrame, { fallbackModule: modul }) }], { initialEntries: [pfad] })
  await act(async () => {
    root.render(createElement(ConnectorProvider, { connector: data as never }, createElement(RouterProvider, { router }) as ReactNode))
  })
  await settle()
}

beforeEach(async () => {
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
  connector = new MockConnector(
    {
      items: [AUFGABE, ZWEITE],
      groups: [{ id: "g", name: "Garten", data: {} }, { id: "h", name: "Hof", data: {} }],
      users: [{ id: "u-me", displayName: "Ich" }],
      groupMembers: { g: ["u-me"], h: ["u-me"] },
      groupItems: { g: [AUFGABE.id], h: [ZWEITE.id] },
    } as never,
    { allowFixtureAuthors: true },
  )
  await connector.init()
  connector.setCurrentGroup("g")
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  document.body.innerHTML = ""
})

const body = () => document.body
const composer = () => body().querySelector("[data-slot='composer-type'], [data-slot='composer-space']")
const spalten = () => [...host.querySelectorAll<HTMLElement>("[data-kanban-column]")]
const karte = (id = AUFGABE.id) => host.querySelector<HTMLElement>(`[data-item-id='${id}']`)
const tagErstellen = () => [...host.querySelectorAll<HTMLElement>("[aria-label='Event an diesem Tag erstellen']")]
const gruppierung = () => host.querySelector<HTMLElement>("button[aria-label='Gruppierung']")
const gruppenKoepfe = () => [...host.querySelectorAll<HTMLElement>("[data-kanban-group-head]")]

async function klick(el: Element) {
  await act(async () => { (el as HTMLElement).click() })
  await settle()
}

async function oeffneFilter() {
  const pille = host.querySelector<HTMLElement>("[data-filter-pill-trigger]")
  expect(pille).not.toBeNull()
  await klick(pille!)
}

/** Ein Ziehereignis mit einer DataTransfer-Attrappe, deren `dropEffect` sich ablesen laesst. */
function ziehEreignis(typ: "dragover" | "drop", itemId: string) {
  const dataTransfer = { getData: () => itemId, setData: () => {}, dropEffect: "none", effectAllowed: "move" }
  const event = new Event(typ, { bubbles: true, cancelable: true })
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer })
  return { event, dataTransfer }
}

/** Fehler, die ein Schreibversuch als unbehandelte Ablehnung hinterlaesst, auffangen. */
async function fangeAblehnungen(tun: () => Promise<void>) {
  const fehler: unknown[] = []
  const vorher = process.listeners("unhandledRejection")
  process.removeAllListeners("unhandledRejection")
  const fang = (reason: unknown) => { fehler.push(reason) }
  process.on("unhandledRejection", fang)
  try {
    await tun()
  } finally {
    process.off("unhandledRejection", fang)
    for (const listener of vorher) process.on("unhandledRejection", listener as never)
  }
  return fehler
}

async function lasseFallen(ziel: HTMLElement, itemId: string) {
  return fangeAblehnungen(async () => {
    await act(async () => { ziel.dispatchEvent(ziehEreignis("drop", itemId).event) })
    await settle()
  })
}

async function waehleGruppiert() {
  const schalter = gruppierung()
  expect(schalter).not.toBeNull()
  await act(async () => {
    schalter!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  })
  await settle()
  const eintrag = [...body().querySelectorAll<HTMLElement>("[role='menuitemcheckbox']")].find((el) => el.textContent?.includes("Nach Gruppe"))
  expect(eintrag).toBeDefined()
  await klick(eintrag!)
}

describe("Lese-Connector: der Kalender bietet kein Erstellen am Tag an", () => {
  it("mit schreibendem Connector oeffnet ein Klick auf einen freien Tag den Composer, vorbelegt mit dem Tag", async () => {
    await zeige("/network/calendar", connector)
    const tag = tagErstellen()[14]!
    expect(composer()).toBeNull()
    await klick(tag)
    expect(composer()).not.toBeNull()
    const werte = [...body().querySelectorAll<HTMLInputElement>("input")].map((el) => el.value)
    expect(werte.some((wert) => /^\d{4}-\d{2}-15/.test(wert))).toBe(true)
  })

  it("ohne isWritable oeffnet ein Klick auf einen Tag keinen Composer", async () => {
    await zeige("/network/calendar", nurLesend(connector))
    expect(tagErstellen()).toHaveLength(0)
    // Der Tag selbst und seine Zahl: Klicken waehlt hoechstens aus, erstellt nichts.
    const zellen = [...host.querySelectorAll<HTMLElement>(".grid.grid-cols-7 > div")]
    expect(zellen.length).toBeGreaterThan(14)
    await klick(zellen[14]!)
    const zahl = zellen[14]!.querySelector("button")
    if (zahl) await klick(zahl)
    expect(composer()).toBeNull()
  })
})

describe("Lese-Connector: keine Schreibflaeche ueber die URL", () => {
  it("mit schreibendem Connector oeffnet `?compose=event` den Composer", async () => {
    await zeige("/network/calendar?compose=event", connector)
    expect(composer()).not.toBeNull()
  })

  it("ohne isWritable oeffnet `?compose=event` nichts", async () => {
    await zeige("/network/calendar?compose=event", nurLesend(connector))
    expect(host.querySelector("[aria-label='Kalender']")).not.toBeNull()
    expect(composer()).toBeNull()
  })

  it("mit schreibendem Connector oeffnet `?edit` das Formular zum Bearbeiten", async () => {
    await zeige(`/network/kanban/${AUFGABE.id}?edit`, connector)
    expect(composer()).not.toBeNull()
  })

  it("ohne isWritable zeigt `?edit` die Leseansicht", async () => {
    await zeige(`/network/kanban/${AUFGABE.id}?edit`, nurLesend(connector))
    expect(composer()).toBeNull()
    // Das Detail ist wirklich offen — in seiner Leseansicht: der Titel als
    // Ueberschrift des Panels (das Board fuehrt ihn nur als h3 der Karte),
    // daneben das Aktionsmenue des Details.
    const titel = [...body().querySelectorAll("h2")].find((h) => h.textContent === "Kompost umsetzen")
    expect(titel).toBeDefined()
    expect(body().querySelector("[aria-label='Aktionen']")).not.toBeNull()
  })
})

describe("Ohne ContactManager kein Kontakte-Dialog ueber die URL", () => {
  const kontakteDialog = () => [...body().querySelectorAll("[role='dialog']")].find((el) => el.textContent?.includes("Kontakte")) ?? null

  it("mit ContactManager oeffnet `?dialog=contacts` die Kontakte", async () => {
    Object.assign(connector, {
      getContacts: async () => [], observeContacts: () => createObservable([]),
      addContact: async () => ({}), activateContact: async () => {}, updateContactName: async () => {}, removeContact: async () => {},
    })
    await zeige("/network/feed?dialog=contacts", connector)
    expect(kontakteDialog()).not.toBeNull()
  })

  it("ohne ContactManager oeffnet `?dialog=contacts` nichts", async () => {
    await zeige("/network/feed?dialog=contacts", nurLesend(connector))
    expect(host.querySelector("[aria-label='Feed']")).not.toBeNull()
    expect(kontakteDialog()).toBeNull()
  })
})

describe("Lese-Connector: das Kanban liest nur", () => {
  it("mit schreibendem Connector ist die Karte ziehbar und der Drop schreibt den Status", async () => {
    await zeige("/network/kanban", connector)
    expect(karte()?.getAttribute("draggable")).toBe("true")
    const fehler = await lasseFallen(spalten().at(-1)!, AUFGABE.id)
    expect(fehler).toEqual([])
    expect((await connector.getItem(AUFGABE.id))?.data.status).not.toBe("todo")
  })

  it("ohne isWritable laesst sich keine Karte verschieben, und es fliegt keine Ausnahme", async () => {
    await zeige("/network/kanban", nurLesend(connector))
    expect(karte()).not.toBeNull()
    expect(karte()!.getAttribute("draggable")).toBeNull()
    const fehler = await lasseFallen(spalten().at(-1)!, AUFGABE.id)
    expect(fehler).toEqual([])
    expect((await connector.getItem(AUFGABE.id))?.data.status).toBe("todo")
  })

  it("mit Gruppen und Nutzer: „Nur meine Aufgaben“ und die Gruppierung stehen da", async () => {
    await zeige("/network/kanban", connector)
    expect(gruppierung()).not.toBeNull()
    await oeffneFilter()
    expect(body().textContent).toContain("Nur meine Aufgaben")
  })

  it("ohne Nutzer kein „Nur meine Aufgaben“, ohne Gruppen keine Gruppierung", async () => {
    await zeige("/network/kanban", nurLesend(connector))
    expect(gruppierung()).toBeNull()
    await oeffneFilter()
    expect(body().textContent).not.toContain("Nur meine Aufgaben")
  })
})

describe("Lese-Connector mit Gruppen: das gruppierte Kanban liest nur", () => {
  it("mit schreibendem Connector nimmt ein Gruppenkopf eine Karte an", async () => {
    await zeige("/network/kanban", connector)
    await waehleGruppiert()
    const koepfe = gruppenKoepfe()
    expect(koepfe.length).toBe(2)
    expect(karte()?.getAttribute("draggable")).toBe("true")
    const { event, dataTransfer } = ziehEreignis("dragover", AUFGABE.id)
    await act(async () => { koepfe[1]!.dispatchEvent(event) })
    expect(dataTransfer.dropEffect).toBe("move")
  })

  it("ohne isWritable: keine ziehbare Karte, kein Drop-Signal am Kopf, keine Verschiebung; Aufklappen bleibt", async () => {
    const verschiebe = vi.spyOn(connector, "moveItemToGroup")
    await zeige("/network/kanban", lesendMitGruppen(connector))
    await waehleGruppiert()
    const koepfe = gruppenKoepfe()
    expect(koepfe.length).toBe(2)
    // Gruppierte Spalten: read-only wie das ungruppierte Board.
    expect(karte()).not.toBeNull()
    expect(karte()!.getAttribute("draggable")).toBeNull()
    expect(karte(ZWEITE.id)!.getAttribute("draggable")).toBeNull()
    // Der Kopf der anderen Gruppe signalisiert keinen Drop und hebt sich nicht hervor.
    const ziel = koepfe.find((kopf) => kopf.textContent?.includes("Hof"))!
    const { event, dataTransfer } = ziehEreignis("dragover", AUFGABE.id)
    await act(async () => { ziel.dispatchEvent(event) })
    expect(dataTransfer.dropEffect).toBe("none")
    expect(ziel.className).not.toContain("ring-primary")
    const fehler = await lasseFallen(ziel, AUFGABE.id)
    expect(fehler).toEqual([])
    expect(verschiebe).not.toHaveBeenCalled()
    // Ein Drop auf eine gruppierte Spalte schreibt ebenfalls nichts.
    const spalteImHof = ziel.parentElement!.querySelectorAll<HTMLElement>("[data-kanban-column]")
    expect(spalteImHof.length).toBeGreaterThan(1)
    const fehlerSpalte = await lasseFallen(spalteImHof[spalteImHof.length - 1]!, ZWEITE.id)
    expect(fehlerSpalte).toEqual([])
    expect((await connector.getItem(ZWEITE.id))?.data.status).toBe("todo")
    // Auf- und Zuklappen bleibt.
    await klick(ziel.querySelector("button")!)
    expect(karte(ZWEITE.id)).toBeNull()
  })
})

describe("„Nur meine Aufgaben“ folgt dem Auth-Zustand", () => {
  const authState = () => (connector as unknown as { authState: { set(v: unknown): void } }).authState
  const nutzer = () => (connector as unknown as { currentUserObs: { set(v: unknown): void } }).currentUserObs

  it("waehrend die Anmeldung laedt, bleibt der Filter wirksam: nichts Fremdes; angemeldet gefiltert; abgemeldet ruht er", async () => {
    await zeige("/network/kanban", connector)
    await oeffneFilter()
    const schalter = [...body().querySelectorAll<HTMLElement>("button")].find((el) => el.textContent?.trim() === "Nur meine Aufgaben")
    await klick(schalter!)
    expect(karte(ZWEITE.id)).toBeNull()

    // Die Anmeldung laedt (z. B. Sitzung wird wiederhergestellt): noch kein Nutzer bekannt.
    await act(async () => { nutzer().set(null); authState().set({ status: "loading" }) })
    await settle()
    expect(karte(ZWEITE.id)).toBeNull()

    await act(async () => { await connector.authenticate("mock", {}) })
    await settle()
    expect(karte()).not.toBeNull()
    expect(karte(ZWEITE.id)).toBeNull()

    await act(async () => { await connector.logout() })
    await settle()
    expect(karte()).not.toBeNull()
    expect(karte(ZWEITE.id)).not.toBeNull()
  })
})

describe("„Nur meine Aufgaben“ hoert auf den Auth-Zustand selbst", () => {
  it("bleibt der Nutzer null und wechselt nur der Zustand von loading auf unauthenticated, ruht der Filter", async () => {
    await zeige("/network/kanban", connector)
    await oeffneFilter()
    const schalter = [...body().querySelectorAll<HTMLElement>("button")].find((el) => el.textContent?.trim() === "Nur meine Aufgaben")
    await klick(schalter!)
    const auth = (connector as unknown as { authState: { set(v: unknown): void } }).authState
    const nutzer = (connector as unknown as { currentUserObs: { set(v: unknown): void } }).currentUserObs

    await act(async () => { nutzer.set(null); auth.set({ status: "loading" }) })
    await settle()
    expect(karte(ZWEITE.id)).toBeNull()

    // Nur der Auth-Zustand aendert sich; `currentUser` bleibt null. Ohne Abo
    // auf `getAuthState()` bliebe der Filter wirksam und die Karte weg.
    await act(async () => { auth.set({ status: "unauthenticated" }) })
    await settle()
    expect(karte(ZWEITE.id)).not.toBeNull()
  })
})

describe("„Nur meine Aufgaben“ ruht ohne Nutzer", () => {
  it("faellt der Nutzer weg, wirkt der Filter nicht mehr; kommt er zurueck, gilt er wieder", async () => {
    await zeige("/network/kanban", connector)
    await oeffneFilter()
    const schalter = [...body().querySelectorAll<HTMLElement>("button")].find((el) => el.textContent?.trim() === "Nur meine Aufgaben")
    expect(schalter).toBeDefined()
    await klick(schalter!)
    expect(karte()).not.toBeNull()
    expect(karte(ZWEITE.id)).toBeNull()

    await act(async () => { await connector.logout() })
    await settle()
    expect(karte()).not.toBeNull()
    expect(karte(ZWEITE.id)).not.toBeNull()

    await act(async () => { await connector.authenticate("mock", {}) })
    await settle()
    expect(karte()).not.toBeNull()
    expect(karte(ZWEITE.id)).toBeNull()
  })
})
