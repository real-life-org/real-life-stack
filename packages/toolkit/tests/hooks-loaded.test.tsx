// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createObservable, type Item, type ReactiveObservable, type RelationRecord } from "@real-life/data-interface"

import { ConnectorProvider } from "../src/hooks/connector-context"
import { useComments } from "../src/hooks/use-comments"
import { useReactions } from "../src/hooks/use-reactions"
import { useVotes, useVoteUsers } from "../src/hooks/use-votes"

/**
 * `isLoading` folgt dem `loaded` des Observables (Spec 02, Observable, Regeln
 * 3 und 4): Ein async Connector liefert zuerst eine leere Liste mit
 * `loaded: false` und setzt `loaded` erst, wenn der erste Read settled — auch
 * bei leerem Ergebnis (`markLoaded`, ohne neuen Wert). Bis dahin meldet der
 * Hook „lädt“, danach „geladen und leer“. `useItems` ist das Vorbild.
 */

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const STATEMENT: Item = { id: "s1", type: "statement", createdBy: "u1", createdAt: "2026-12-01T10:00:00.000Z", data: { text: "Wir pflanzen Obstbaeume." } }

/** Ein Lese-Connector mit Beziehungen und Relation Records; jedes Observable entsteht mit `loaded`. */
function connector(loaded: boolean) {
  const observables: ReactiveObservable<unknown>[] = []
  const merke = <T,>(o: ReactiveObservable<T>) => { observables.push(o as ReactiveObservable<unknown>); return o }
  const data = {
    init: async () => {}, dispose: async () => {},
    getItems: async () => [], observe: () => createObservable<Item[]>([]),
    getItem: async () => STATEMENT, observeItem: () => createObservable<Item | null>(STATEMENT),
    getRelatedItems: async () => [], observeRelatedItems: () => merke(createObservable<Item[]>([], loaded)),
    getRelationRecords: async () => [], observeRelationRecords: () => merke(createObservable<RelationRecord[]>([], loaded)),
    getRelationNeighbors: async () => [], observeRelationNeighbors: () => createObservable<Item[]>([]),
  }
  /** Der erste Read settled, leer: nur `loaded` kippt, der Wert bleibt derselbe. */
  const settle = () => { for (const o of observables) o.markLoaded() }
  return { data, settle, observables }
}

let host: HTMLDivElement
let root: Root
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host) })
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

async function zeige(data: unknown, node: ReactNode) {
  await act(async () => { root.render(createElement(ConnectorProvider, { connector: data as never }, node)) })
  await ruhe()
}
async function ruhe() {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
}
const stand = () => ({ ...host.querySelector("output")?.dataset })

function Kommentare() {
  const { data, isLoading } = useComments("s1")
  return <output data-loading={String(isLoading)} data-n={String(data.length)} />
}
function Reaktionen() {
  const { data, isLoading } = useReactions("s1")
  return <output data-loading={String(isLoading)} data-n={String(data.length)} />
}
function Stimmen() {
  const { data, isLoading } = useVotes("s1")
  return <output data-loading={String(isLoading)} data-n={String(data.total)} />
}
function Abstimmende() {
  const { data, isLoading } = useVoteUsers("s1")
  return <output data-loading={String(isLoading)} data-n={String(data.length)} />
}

const HOOKS: Array<[string, () => ReactNode]> = [
  ["useComments", () => <Kommentare />],
  ["useReactions", () => <Reaktionen />],
  ["useVotes", () => <Stimmen />],
  ["useVoteUsers", () => <Abstimmende />],
]

describe.each(HOOKS)("%s folgt `loaded`", (_name, probe) => {
  it("lädt, solange der erste Read aussteht; danach geladen und leer", async () => {
    const c = connector(false)
    await zeige(c.data, probe())
    expect(c.observables.length).toBeGreaterThan(0)
    expect(stand()).toEqual({ loading: "true", n: "0" })

    await act(async () => { c.settle() })
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(stand()).toEqual({ loading: "false", n: "0" })
  })

  it("mit sofort geladenem Observable ist er gleich geladen", async () => {
    const c = connector(true)
    await zeige(c.data, probe())
    expect(stand()).toEqual({ loading: "false", n: "0" })
  })
})
