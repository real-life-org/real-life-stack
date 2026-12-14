// @vitest-environment jsdom
import { act, createElement, useLayoutEffect } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it } from "vitest"
import { createObservable, type Item, type User } from "@real-life/data-interface"

import { ConnectorProvider } from "../src/hooks/connector-context"
import { useReactions, type ReactionFailure } from "../src/hooks/use-reactions"

/**
 * Alle Ausgaenge eines Reaktionswechsels (👍 → 🎉, zwei alte eigene
 * Reaktionen r-a und r-b) ueber die Schritte und die Abbruchgruende. Das
 * Fehlerfeld entsteht aus dem, was der Versuch tatsaechlich tat; kein
 * Ausgang verwirft gesammelte Fehler. `error` ist genau dann `null`, wenn
 * das Ziel erreicht wurde oder der Versuch vor dem ersten Schreiben wegen
 * fremder Anmeldung aufhoerte.
 *
 * Die Sitzung wechselt still im Connector; die Oberflaeche zeigt weiter die
 * urspruengliche Anfrage (#675).
 */

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Loeschung = "ok" | "fail"
type Halt = { vor: 0 | 1 | 2; grund: "identity" | "read" } | null
type Fall = { a: Loeschung; b: Loeschung; halt: Halt; anlegen: "ok" | "fail" }

const U1: User = { id: "u1", displayName: "Ich" }
const U2: User = { id: "u2", displayName: "Timo" }
const reaktion = (id: string): Item => ({ id, type: "reaction", createdBy: "u1", createdAt: "2026-12-01T10:00:00.000Z", data: { emoji: "👍" }, relations: [{ predicate: "reactsTo", target: "item:p1" }] })

/** Was laut Regel herauskommen muss — unabhaengig vom Hook berechnet. */
function erwartet(fall: Fall) {
  const ids = ["r-a", "r-b"]
  const deleted: string[] = []
  const failedDeletes: string[] = []
  let skippedDeletes: string[] = []
  let stoppedBy: "identity" | "read" | null = null
  let anlegen: "ok" | "failed" | "skipped" = "skipped"
  let causes = 0
  for (const [i, id] of ids.entries()) {
    if (fall.halt?.vor === i) {
      stoppedBy = fall.halt.grund
      skippedDeletes = ids.slice(i)
      break
    }
    if ((id === "r-a" ? fall.a : fall.b) === "fail") { failedDeletes.push(id); causes += 1 } else deleted.push(id)
  }
  if (stoppedBy === null && failedDeletes.length === 0) {
    if (fall.halt?.vor === 2) stoppedBy = fall.halt.grund
    else anlegen = fall.anlegen === "ok" ? "ok" : "failed"
  }
  if (anlegen === "failed") causes += 1
  if (stoppedBy === "read") causes += 1
  const geschrieben = deleted.length + failedDeletes.length > 0
  let fehler: Partial<ReactionFailure> | null
  if (stoppedBy === null && failedDeletes.length === 0 && anlegen === "ok") fehler = null
  else if (!geschrieben && stoppedBy === "identity") fehler = null
  // Die Pruefung vor dem ersten Schreiben warf: nichts geaendert, die schon
  // bekannten faelligen Eintraege stehen in skippedDeletes (#677).
  else if (!geschrieben && stoppedBy === "read") fehler = { readFailed: true, deleted: [], failedDeletes: [], skippedDeletes, writeFailed: false, stoppedBy: "read" }
  else fehler = { readFailed: false, deleted, failedDeletes, skippedDeletes, writeFailed: anlegen !== "ok", stoppedBy }
  return { fehler, causes, geloescht: deleted, anlegenAufgerufen: anlegen !== "skipped" }
}

function welt(fall: Fall) {
  const bestand = [reaktion("r-a"), reaktion("r-b")]
  const geloescht: string[] = []
  let angelegt = 0
  let pruefung = 0
  const data = {
    init: async () => {}, dispose: async () => {},
    getItems: async () => [], getItem: async () => null,
    observe: () => createObservable<Item[]>([]), observeItem: () => createObservable<Item | null>(null),
    getRelatedItems: async () => bestand,
    observeRelatedItems: () => createObservable<Item[]>(bestand),
    getAuthState: () => createObservable({ status: "authenticated" as const, user: U1 }),
    getAuthMethods: () => [], authenticate: async () => U1, logout: async () => {},
    observeCurrentUser: () => createObservable<User | null>(U1),
    // Vor jedem Schreibaufruf fragt der Hook die Sitzung: 0 vor r-a, 1 vor r-b, 2 vor dem Anlegen.
    getCurrentUser: async () => {
      const schritt = pruefung++
      if (fall.halt?.vor === schritt) {
        if (fall.halt.grund === "read") throw new Error("Sitzung nicht lesbar")
        return U2
      }
      return U1
    },
    deleteItem: async (id: string) => {
      if ((id === "r-a" ? fall.a : fall.b) === "fail") throw new Error(`loeschen ${id}`)
      geloescht.push(id)
    },
    createItem: async (input: Partial<Item>) => {
      angelegt += 1
      if (fall.anlegen === "fail") throw new Error("anlegen")
      return { ...reaktion("neu"), ...input, id: "neu" } as Item
    },
    updateItem: async () => reaktion("x"),
  }
  return { data, geloescht: () => geloescht, angelegt: () => angelegt }
}

const faelle: Fall[] = []
for (const a of ["ok", "fail"] as const)
  for (const b of ["ok", "fail"] as const)
    for (const halt of [null, { vor: 0, grund: "identity" }, { vor: 0, grund: "read" }, { vor: 1, grund: "identity" }, { vor: 1, grund: "read" }, { vor: 2, grund: "identity" }, { vor: 2, grund: "read" }] as Halt[])
      for (const anlegen of ["ok", "fail"] as const) faelle.push({ a, b, halt, anlegen })

const name = (f: Fall) => `r-a ${f.a}, r-b ${f.b}, ${f.halt ? `Halt vor ${["r-a", "r-b", "Anlegen"][f.halt.vor]} (${f.halt.grund})` : "kein Halt"}, Anlegen ${f.anlegen}`

describe("Reaktionswechsel: jeder Ausgang, ein Fehlerfeld", () => {
  it.each(faelle.map((f) => [name(f), f] as const))("%s", async (_name, fall) => {
    const w = welt(fall)
    const host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    let react: ((emoji: string) => Promise<void>) | null = null
    let fehler: ReactionFailure | null = null
    function Probe() {
      const r = useReactions("p1")
      react = r.react
      const e = r.error
      useLayoutEffect(() => { fehler = e })
      return null
    }
    await act(async () => { root.render(createElement(ConnectorProvider, { connector: w.data as never }, createElement(Probe))) })
    await act(async () => { await react!("🎉") })
    await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
    const soll = erwartet(fall)
    expect(w.geloescht()).toEqual(soll.geloescht)
    expect(w.angelegt() > 0).toBe(soll.anlegenAufgerufen)
    if (soll.fehler === null) expect(fehler).toBeNull()
    else {
      expect(fehler).toMatchObject({ emoji: "🎉", ...soll.fehler })
      expect(fehler!.causes).toHaveLength(soll.causes)
    }
    await act(async () => root.unmount())
    host.remove()
  })

  it("Lesen der Reaktionen scheitert: nichts geschrieben, readFailed", async () => {
    const w = welt({ a: "ok", b: "ok", halt: null, anlegen: "ok" })
    Object.assign(w.data, { getRelatedItems: async () => { throw new Error("lesen") } })
    const host = document.createElement("div")
    document.body.append(host)
    const root = createRoot(host)
    let react: ((emoji: string) => Promise<void>) | null = null
    let fehler: ReactionFailure | null = null
    function Probe() {
      const r = useReactions("p1")
      react = r.react
      const e = r.error
      useLayoutEffect(() => { fehler = e })
      return null
    }
    await act(async () => { root.render(createElement(ConnectorProvider, { connector: w.data as never }, createElement(Probe))) })
    await act(async () => { await react!("🎉") })
    expect(w.geloescht()).toEqual([])
    expect(w.angelegt()).toBe(0)
    expect(fehler).toMatchObject({ emoji: "🎉", readFailed: true, deleted: [], failedDeletes: [], skippedDeletes: [], writeFailed: false, stoppedBy: null })
    await act(async () => root.unmount())
    host.remove()
  })
})
