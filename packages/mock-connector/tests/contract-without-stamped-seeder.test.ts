import { describeDataInterfaceContract } from "@real-life/data-interface/testing"
import { MockConnector } from "../src/mock-connector.js"

/**
 * A third-party harness written before `seedStampedItems` existed: relation
 * capable, but neither a seeder nor a reason. The suite must keep running it —
 * the order-profile case shows as skipped, it does not fail.
 */
describeDataInterfaceContract("MockConnector (harness without seedStampedItems)", {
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
  bindsAuthorToSession: false,
  async seedForeignItem({ connector }, item) {
    await connector.createItem(item as never)
  },
  async movableTarget() {
    return "g2"
  },
  async groupScope({ connector }) {
    ;(connector as unknown as { setCurrentGroup(id: string): void }).setCurrentGroup("g1")
    await new Promise((resolve) => setTimeout(resolve, 0))
    return { open: "g1", other: "g2" }
  },
})
