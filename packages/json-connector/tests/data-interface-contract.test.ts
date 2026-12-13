import { describeDataInterfaceContract } from "@real-life/data-interface/testing"
import { JsonConnector } from "../src/json-connector"

/**
 * The shared contract suite of data-interface against the JSON connector.
 * Its cases plant items by writing, through seedForeignItem or through
 * seedStampedItems; none of these reaches this connector (reasons below),
 * so the cases return early or are skipped. The read contract is tested in
 * this package's own files, the shared order in tests/shared-order.test.ts.
 */
describeDataInterfaceContract("JsonConnector", {
  async makeConnector() {
    const fetch = async () => new Response(JSON.stringify({ format: "rls-items/1", items: [] }), { status: 200 })
    const connector = new JsonConnector({ sources: [{ id: "contract", url: "/contract/items.json" }], fetch })
    await connector.init()
    await connector.getItems()
    // A reader has no session; the suite needs an author id.
    return { connector, currentUserId: "user-contract", dispose: () => connector.dispose() }
  },
  // The order case plants an item stamped with second 60 and expects it last.
  // This connector checks createdAt at its ingress and rejects the whole
  // document instead (spec 13).
  cannotSeedStampedItems: "the JSON connector rejects a document with second 60 at its ingress (spec 13), so the case's item cannot be planted",
  // These cases test refused writes on foreign authors' items; a reader has no writes.
  cannotSeedForeignItem: "read-only connector: no writes to refuse",
})
