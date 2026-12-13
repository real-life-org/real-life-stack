import { describeDataInterfaceContract } from "@real-life/data-interface/testing"
import { MockConnector } from "../src/mock-connector.js"

describeDataInterfaceContract("MockConnector", {
  async makeConnector() {
    const connector = new MockConnector({
      items: [],
      groups: [{ id: "g1", name: "Contract Group", data: {} }, { id: "g2", name: "Move-Ziel", data: {} }],
      users: [{ id: "user-contract", displayName: "Contract User" }],
      groupMembers: { g1: ["user-contract"], g2: ["user-contract"] },
      groupItems: {},
    } as never, { allowFixtureAuthors: true })
    await connector.init()
    const user = await connector.getCurrentUser()
    if (!user) throw new Error("MockConnector should start authenticated")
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
  // Fixture items with their own createdAt, stored as a seed would be.
  async seedStampedItems({ connector }, items) {
    const store = connector as unknown as { storeItem(scope: string | null, item: unknown): void; currentGroup: { id: string } | null }
    for (const item of items) store.storeItem(store.currentGroup?.id ?? null, item)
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
