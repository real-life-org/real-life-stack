import { describe, expect, it, vi } from "vitest"
import type { Item } from "@real-life/data-interface"
import { WotConnector } from "../src/wot-connector.js"

/**
 * Spec 02, Observable, Regel 3: Ein asynchrones erstes Lesen startet mit
 * `loaded: false` und meldet den Abschluss — auch bei leerem Ergebnis und
 * wenn das Lesen scheitert (dann ohne Daten, aber geladen). Geprueft an den
 * echten Methoden des WotConnector; nur der Lesezugriff ist ersetzt.
 */
function connector() {
  const value = Object.create(WotConnector.prototype) as WotConnector & Record<string, unknown>
  value.relatedObservables = new Map()
  value.relatedObservableParams = new Map()
  const offen: Array<{ resolve: (items: Item[]) => void; reject: (error: unknown) => void }> = []
  value.getRelatedItems = vi.fn(() => new Promise<Item[]>((resolve, reject) => { offen.push({ resolve, reject }) }))
  return { connector: value, offen }
}
const ruhe = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("WotConnector.observeRelatedItems meldet das erste Lesen", () => {
  it("laedt, solange der erste Abruf offen ist; ein leeres Ergebnis wird als geladen gemeldet", async () => {
    const { connector: c, offen } = connector()
    const obs = c.observeRelatedItems("i1", "commentOn", { direction: "to" })
    expect(obs.loaded).toBe(false)
    const gesehen: boolean[] = []
    obs.subscribe(() => gesehen.push(obs.loaded !== false))
    offen[0]!.resolve([])
    await ruhe()
    expect(obs.loaded).toBe(true)
    expect(obs.current).toEqual([])
    expect(gesehen).toContain(true)
  })

  it("scheitert der erste Abruf, endet das Laden trotzdem", async () => {
    const { connector: c, offen } = connector()
    const fehler = vi.spyOn(console, "error").mockImplementation(() => {})
    const obs = c.observeRelatedItems("i1", "reactsTo", { direction: "to" })
    const gesehen: boolean[] = []
    obs.subscribe(() => gesehen.push(obs.loaded !== false))
    offen[0]!.reject(new Error("relay down"))
    await ruhe()
    expect(obs.loaded).toBe(true)
    expect(gesehen).toContain(true)
    fehler.mockRestore()
  })
})

describe("WotConnector: Aktivitaet meldet das erste Lesen", () => {
  function mitAktivitaet() {
    const value = Object.create(WotConnector.prototype) as WotConnector & Record<string, unknown>
    value.activityObservables = new Map()
    value.scopedActivityObservables = new Map()
    value.scopedActivityRefreshGeneration = new Map()
    const offen: Array<{ resolve: (entries: unknown[]) => void; reject: (error: unknown) => void }> = []
    const halte = () => new Promise<unknown[]>((resolve, reject) => { offen.push({ resolve, reject }) })
    value.getActivity = vi.fn(halte)
    value.getScopedActivity = vi.fn(halte)
    return { connector: value, offen }
  }

  it.each(["observeActivity", "observeScopedActivity"] as const)("%s: laedt, solange der erste Abruf offen ist; leer heisst danach geladen", async (methode) => {
    const { connector: c, offen } = mitAktivitaet()
    const obs = c[methode]() as { loaded?: boolean; current: unknown[]; subscribe(cb: () => void): () => void }
    expect(obs.loaded).toBe(false)
    const gesehen: boolean[] = []
    obs.subscribe(() => gesehen.push(obs.loaded !== false))
    offen[0]!.resolve([])
    await ruhe()
    expect(obs.loaded).toBe(true)
    expect(gesehen).toContain(true)
  })

  it.each(["observeActivity", "observeScopedActivity"] as const)("%s: scheitert der erste Abruf, endet das Laden trotzdem", async (methode) => {
    const { connector: c, offen } = mitAktivitaet()
    const fehler = vi.spyOn(console, "error").mockImplementation(() => {})
    const obs = c[methode]() as { loaded?: boolean; subscribe(cb: () => void): () => void }
    offen[0]!.reject(new Error("relay down"))
    await ruhe()
    expect(obs.loaded).toBe(true)
    fehler.mockRestore()
  })
})
