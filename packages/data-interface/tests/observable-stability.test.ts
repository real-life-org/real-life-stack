import { describe, expect, it } from "vitest"

import { BaseConnector, createDefaultRelationStore, createObservable } from "../src/index.js"
import type { CreateItemInput, DataInterface, Group, Item, ItemFilter } from "../src/index.js"

/**
 * Spec 02, Observable: `current` ist zwischen zwei Aenderungen dieselbe
 * Referenz; bei jeder Aenderung des Werts oder von `loaded` melden sich die
 * Beobachter. Gilt auch fuer Projektionen ueber einem anderen Observable
 * (Relations-Fassade, Nachbarn, Profil-Freigaben).
 */

const relation = (id: string, from: string, to: string, value = "green"): Item => ({
  id, type: "relation", createdBy: "u1", createdAt: "2026-12-01T10:00:00.000Z",
  data: { predicate: "votesOn", value },
  relations: [{ predicate: "from", target: from }, { predicate: "to", target: to }],
})
const ding = (id: string): Item => ({ id, type: "note", createdBy: "u1", createdAt: "2026-12-01T10:00:00.000Z", data: {} })

function quelle(relations: Item[], all: Item[] = [], loaded = true) {
  const relationsObs = createObservable<Item[]>(relations, loaded)
  const allObs = createObservable<Item[]>([...relations, ...all], loaded)
  const connector = {
    init: async () => {}, dispose: async () => {},
    getItems: async () => [], getItem: async () => null,
    observe: (filter?: ItemFilter) => (filter?.type === "relation" ? relationsObs : allObs),
    observeItem: () => createObservable<Item | null>(null),
    createItem: async () => { throw new Error("no") }, updateItem: async () => { throw new Error("no") }, deleteItem: async () => {},
    getAuthState: () => createObservable({ status: "unauthenticated" as const }), getAuthMethods: () => [],
    authenticate: async () => { throw new Error("no") }, logout: async () => {},
    getCurrentUser: async () => null, observeCurrentUser: () => createObservable(null),
  } as unknown as Parameters<typeof createDefaultRelationStore>[0]
  return { store: createDefaultRelationStore(connector), relationsObs, allObs }
}

describe("Relations-Fassade: stabile Referenz zwischen Aenderungen", () => {
  it("observeRelationRecords liefert zweimal dieselbe Liste, nach einer Aenderung eine neue", () => {
    const a = relation("r1", "global:u1", "item:s1")
    const q = quelle([a])
    const obs = q.store.observeRelationRecords({ predicate: "votesOn" })
    const erste = obs.current
    expect(obs.current).toBe(erste)

    const b = relation("r2", "global:u2", "item:s1")
    q.relationsObs.set([a, b])
    const zweite = obs.current
    expect(zweite).not.toBe(erste)
    expect(zweite).toHaveLength(2)
    expect(obs.current).toBe(zweite)
    // Der unveraenderte Datensatz behaelt sein Objekt.
    expect(zweite[0]).toBe(erste[0])
  })

  it("meldet einen reinen loaded-Wechsel und liefert dabei dieselbe Liste", () => {
    const q = quelle([], [], false)
    const obs = q.store.observeRelationRecords()
    const erste = obs.current
    const gemeldet: unknown[] = []
    obs.subscribe((value) => gemeldet.push(value))
    q.relationsObs.markLoaded()
    expect(obs.loaded).toBe(true)
    expect(gemeldet).toHaveLength(1)
    expect(gemeldet[0]).toBe(erste)
    expect(obs.current).toBe(erste)
  })

  it("die gemeldete Liste ist dieselbe, die `current` danach liefert", () => {
    const q = quelle([relation("r1", "global:u1", "item:s1")])
    const obs = q.store.observeRelationRecords()
    const gemeldet: unknown[] = []
    obs.subscribe((value) => gemeldet.push(value))
    q.relationsObs.set([relation("r1", "global:u1", "item:s1"), relation("r2", "global:u2", "item:s1")])
    expect(gemeldet).toHaveLength(1)
    expect(obs.current).toBe(gemeldet[0])
  })

  it("observeRelationNeighbors liefert zweimal dieselbe Liste", () => {
    const q = quelle([relation("r1", "item:a", "item:b")], [ding("a"), ding("b")])
    const obs = q.store.observeRelationNeighbors("item:a")
    const erste = obs.current
    expect(erste).toHaveLength(1)
    expect(obs.current).toBe(erste)
  })
})

describe("BaseConnector.observeProfileShares: stabile Referenz", () => {
  class Minimal extends BaseConnector {
    async getItems(_f?: ItemFilter): Promise<Item[]> { return [] }
    async getItem(_id: string): Promise<Item | null> { return null }
    async createItem(_i: CreateItemInput): Promise<Item> { throw new Error("no") }
    async updateItem(_id: string, _u: Partial<Item>): Promise<Item> { throw new Error("no") }
    async deleteItem(_id: string): Promise<void> {}
    setGroups(groups: Group[]): void { this.groupsObservable.set(groups) }
  }
  it("zweimal gelesen dieselbe Freigabe-Map, nach einer Gruppenaenderung eine neue", () => {
    const c = new Minimal() as Minimal & DataInterface
    c.setGroups([{ id: "g", name: "Garten", data: {} }])
    const obs = c.observeProfileShares()
    const erste = obs.current
    expect(obs.current).toBe(erste)
    c.setGroups([{ id: "g", name: "Garten", data: {} }, { id: "h", name: "Hof", data: {} }])
    expect(obs.current).not.toBe(erste)
    expect(obs.current).toEqual({ g: "accepted", h: "accepted" })
  })
})
