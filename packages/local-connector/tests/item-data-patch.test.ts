import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Item } from "@real-life/data-interface"
import { hasItemDataPatch } from "@real-life/data-interface"

/**
 * Geteilter Fake-Speicher wie in group-patch-atomicity.test.ts: `update` läuft
 * gegen den AKTUELLEN Stand, zwei Instanzen sehen die Commits der anderen,
 * jeder Zugriff klont (structured clone, wie IndexedDB).
 */
const backing = new Map<string, unknown>()
const clone = <T>(value: T): T => (value === undefined ? value : structuredClone(value))
vi.mock("idb-keyval", () => ({
  get: vi.fn(async (key: string) => clone(backing.get(key))),
  set: vi.fn(async (key: string, value: unknown) => { backing.set(key, clone(value)) }),
  update: vi.fn(async (key: string, updater: (value: unknown) => unknown) => {
    backing.set(key, clone(updater(clone(backing.get(key)))))
  }),
  del: vi.fn(async (key: string) => { backing.delete(key) }),
  createStore: vi.fn().mockReturnValue({}),
}))

vi.stubGlobal("BroadcastChannel", class {
  onmessage = null
  postMessage() {}
  close() {}
})

import { LocalConnector } from "../src/local-connector.js"

const contact: Item = {
  id: "c1",
  type: "contact",
  createdBy: "u1",
  createdAt: "2026-12-20T10:00:00.000Z",
  data: { name: "Anna", phone: "123", member: { shares: 1, visible: true } },
}

const seed = () => ({
  items: [contact] as Item[],
  groups: [{ id: "g1", name: "Garten" }],
  users: [{ id: "u1", displayName: "Anton" }],
  groupMembers: { g1: ["u1"] },
  groupItems: { g1: ["c1"] },
})

async function makeConnector(): Promise<LocalConnector> {
  const connector = new LocalConnector(seed())
  await connector.init()
  connector.setCurrentGroup("g1")
  return connector
}

async function stored(): Promise<Item | null> {
  const fresh = await makeConnector()
  return fresh.getItem("c1")
}

describe("LocalConnector — updateItem mit mergeData über Instanzen", () => {
  beforeEach(() => {
    backing.clear()
  })

  it("sagt die Fähigkeit zu", async () => {
    expect(hasItemDataPatch(await makeConnector())).toBe(true)
  })

  it("zwei Instanzen ändern verschiedene Schlüssel und verlieren keinen", async () => {
    const a = await makeConnector()
    const b = await makeConnector() // hydriert VOR den Writes, RAM ist gleich alt

    await a.updateItem("c1", { data: { member: { shares: 3, visible: false } } }, { mergeData: true })
    // b kennt den Write von a nicht und ändert nur SEINEN Schlüssel.
    await b.updateItem("c1", { data: { phone: "456" } }, { mergeData: true })

    const item = await stored()
    expect(item?.data.phone).toBe("456")
    expect(item?.data.member).toEqual({ shares: 3, visible: false })
    expect(item?.data.name).toBe("Anna")
  })

  it("null löscht einen Schlüssel", async () => {
    const a = await makeConnector()
    await a.updateItem("c1", { data: { phone: null } }, { mergeData: true })
    expect((await stored())?.data).not.toHaveProperty("phone")
  })

  it("ohne die Option ersetzt data wie bisher", async () => {
    const a = await makeConnector()
    await a.updateItem("c1", { data: { name: "Anna B." } })
    expect((await stored())?.data).toEqual({ name: "Anna B." })
  })
})
