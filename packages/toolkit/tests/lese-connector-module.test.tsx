// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createMemoryRouter, RouterProvider } from "react-router-dom"
import type { DataInterface, Item } from "@real-life/data-interface"
import { MockConnector } from "@real-life/mock-connector"

import { ConnectorProvider } from "../src/hooks/connector-context"
import { RoutedAppFrame } from "../src/components/router/routed-app-frame"

/**
 * Die Module mit einem Lese-Connector im echten Rahmen (wie
 * `lese-connector.test.tsx`): kein Schreiben, keine Gruppen, kein aktueller
 * Nutzer. Was eine dieser Faehigkeiten braucht, bietet das Modul nicht an
 * (Spec 03; calendar.md und kanban.md, Capabilities) — der Plusknopf des
 * Hosts ist das Vorbild.
 */

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.stubGlobal("matchMedia", (query: string) => ({
  matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {},
  addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false,
}))
class ResizeObserverStub { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal("ResizeObserver", ResizeObserverStub)

const LESEN = new Set([
  "init", "dispose", "getItems", "getItem", "observe", "observeItem",
  "getRelatedItems", "observeRelatedItems",
  "getRelationRecords", "observeRelationRecords", "getRelationNeighbors", "observeRelationNeighbors",
])

function nurLesend(connector: DataInterface): DataInterface {
  return new Proxy(connector, {
    has: (target, key) => (typeof key === "string" && typeof Reflect.get(target, key) === "function" ? LESEN.has(key) : key in target),
    get: (target, key) => {
      const value = Reflect.get(target, key, target)
      if (typeof value !== "function") return value
      return typeof key === "string" && LESEN.has(key) ? value.bind(target) : undefined
    },
  }) as DataInterface
}

const AUFGABE: Item = { id: "t-kompost", type: "task", createdBy: "u-me", createdAt: "2026-11-06T10:00:00.000Z", data: { title: "Kompost umsetzen", status: "todo" } }

let host: HTMLDivElement
let root: Root
let connector: MockConnector

async function settle() {
  for (let round = 0; round < 5; round++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
  }
}

async function zeige(modul: string, data: DataInterface) {
  const router = createMemoryRouter([{ path: "*", element: createElement(RoutedAppFrame, { fallbackModule: modul }) }], { initialEntries: [`/network/${modul}`] })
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
      items: [AUFGABE],
      groups: [{ id: "g", name: "Garten", data: {} }],
      users: [{ id: "u-me", displayName: "Ich" }],
      groupMembers: { g: ["u-me"] },
      groupItems: { g: [AUFGABE.id] },
    } as never,
    { allowFixtureAuthors: true },
  )
  await connector.init()
  connector.setCurrentGroup("g")
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const zeilen = () => [...host.querySelectorAll<HTMLElement>("[data-kanban-column]")]
const karte = () => host.querySelector<HTMLElement>(`[data-item-id='${AUFGABE.id}']`)
const tagErstellen = () => host.querySelectorAll("[aria-label='Event an diesem Tag erstellen']")
const gruppierung = () => host.querySelector("svg.lucide-layers, svg.lucide-layout-list")

async function oeffneFilter() {
  const pille = host.querySelector<HTMLElement>("[data-filter-pill-trigger]")
  expect(pille).not.toBeNull()
  await act(async () => { pille!.click() })
  await settle()
}

/** Eine Karte auf eine andere Spalte fallen lassen — der Teil des Ziehens, der schreibt. */
async function lasseFallen(spalte: HTMLElement, itemId: string) {
  const fehler: unknown[] = []
  const vorher = process.listeners("unhandledRejection")
  process.removeAllListeners("unhandledRejection")
  const fang = (reason: unknown) => { fehler.push(reason) }
  process.on("unhandledRejection", fang)
  try {
    const drop = new Event("drop", { bubbles: true, cancelable: true })
    Object.defineProperty(drop, "dataTransfer", { value: { getData: () => itemId, setData: () => {}, dropEffect: "move", effectAllowed: "move" } })
    await act(async () => { spalte.dispatchEvent(drop) })
    await settle()
  } finally {
    process.off("unhandledRejection", fang)
    for (const listener of vorher) process.on("unhandledRejection", listener as never)
  }
  return fehler
}

describe("Lese-Connector: der Kalender bietet kein Erstellen am Tag an", () => {
  it("mit schreibendem Connector startet ein freier Tag das Erstellen", async () => {
    await zeige("calendar", connector)
    expect(tagErstellen().length).toBeGreaterThan(0)
  })

  it("ohne isWritable fuehrt kein Tag ins Erstellen", async () => {
    await zeige("calendar", nurLesend(connector))
    expect(host.querySelector("[aria-label='Kalender']")).not.toBeNull()
    expect(tagErstellen().length).toBe(0)
  })
})

describe("Lese-Connector: das Kanban liest nur", () => {
  it("mit schreibendem Connector ist die Karte ziehbar und der Drop schreibt den Status", async () => {
    await zeige("kanban", connector)
    expect(karte()?.getAttribute("draggable")).toBe("true")
    const fehler = await lasseFallen(zeilen().at(-1)!, AUFGABE.id)
    expect(fehler).toEqual([])
    expect((await connector.getItem(AUFGABE.id))?.data.status).not.toBe("todo")
  })

  it("ohne isWritable laesst sich keine Karte verschieben, und es fliegt keine Ausnahme", async () => {
    await zeige("kanban", nurLesend(connector))
    expect(karte()).not.toBeNull()
    expect(karte()!.getAttribute("draggable")).toBeNull()
    const fehler = await lasseFallen(zeilen().at(-1)!, AUFGABE.id)
    expect(fehler).toEqual([])
    expect((await connector.getItem(AUFGABE.id))?.data.status).toBe("todo")
  })

  it("mit Gruppen und Nutzer: „Nur meine Aufgaben“ und die Gruppierung stehen da", async () => {
    await zeige("kanban", connector)
    expect(gruppierung()).not.toBeNull()
    await oeffneFilter()
    expect(host.ownerDocument.body.textContent).toContain("Nur meine Aufgaben")
  })

  it("ohne Nutzer kein „Nur meine Aufgaben“, ohne Gruppen keine Gruppierung", async () => {
    await zeige("kanban", nurLesend(connector))
    expect(gruppierung()).toBeNull()
    await oeffneFilter()
    expect(host.ownerDocument.body.textContent).not.toContain("Nur meine Aufgaben")
  })
})
