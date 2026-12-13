import { vi } from "vitest"
import { describeDataInterfaceContract } from "@real-life/data-interface/testing"

// Mock idb-keyval (no IndexedDB in Node)
vi.mock("idb-keyval", () => ({
  get: vi.fn().mockResolvedValue(undefined),
  set: vi.fn().mockResolvedValue(undefined),
  update: vi.fn(async (_key: string, updater: (value: unknown) => unknown) => { updater(undefined) }),
  del: vi.fn().mockResolvedValue(undefined),
  createStore: vi.fn().mockReturnValue({}),
}))

// Mock BroadcastChannel (not available in Node)
vi.stubGlobal("BroadcastChannel", class {
  onmessage = null
  postMessage() {}
  close() {}
})

import { LocalConnector } from "../src/local-connector.js"

describeDataInterfaceContract("LocalConnector", {
  async makeConnector() {
    // Fixture mode: the shared suite seeds foreign-author records to probe
    // the facade's collision/authorship rules — impossible through the
    // authoritative default ingress (it binds createdBy to the session).
    // The authoritative/trusted contract itself is covered in
    // vote-relation-store.contract.test.ts.
    const connector = new LocalConnector({
      items: [],
      groups: [{ id: "g1", name: "Contract Group" }, { id: "g2", name: "Move-Ziel" }],
      users: [{ id: "user-contract", displayName: "Contract User" }],
      groupMembers: { g1: ["user-contract"], g2: ["user-contract"] },
    }, { allowFixtureAuthors: true })
    await connector.init()
    const user = await connector.authenticate("local", {})
    return { connector, currentUserId: user.id }
  },
  async updatableGroup() {
    return "g1"
  },
  // Fixture-Modus (siehe makeConnector): der Harness simuliert mehrere Autoren.
  // Die regulaere Autorbindung deckt der connector-eigene Test ab.
  bindsAuthorToSession: false,
  // Der Fixture-Modus laesst createdBy durch — genau dafuer ist er da.
  async seedForeignItem({ connector }, item) {
    await connector.createItem(item as never)
  },
  // Stored data with its own createdAt, past the ingress — as it comes back
  // from IndexedDB or a seed.
  async seedStampedItems({ connector }, items) {
    const store = connector as unknown as { items: unknown[]; groupItems: Record<string, string[]>; currentGroup: { id: string } | null }
    for (const item of items) {
      store.items.push(item)
      const group = store.currentGroup?.id
      if (group) (store.groupItems[group] ??= []).push(item.id)
    }
  },
  // Zweiter Space aus dem Seed — echtes Ziel, damit der Move-Guard
  // tatsaechlich geprueft wird und nicht still uebersprungen.
  async movableTarget() {
    return "g2"
  },
  // 02 → Lesen/Anlegen in einem bestimmten Space: g1 offen, g2 nicht.
  async groupScope({ connector }) {
    ;(connector as unknown as { setCurrentGroup(id: string): void }).setCurrentGroup("g1")
    await new Promise((resolve) => setTimeout(resolve, 0))
    return { open: "g1", other: "g2" }
  },
})
