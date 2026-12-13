import type { Item } from "@real-life/data-interface"
import { describeDataInterfaceContract } from "@real-life/data-interface/testing"
import { JsonConnector } from "../src/json-connector"

/**
 * The shared contract suite of data-interface against the JSON connector.
 * Items reach the connector only as the document its source serves, so the
 * harness plants stamped items that way: it serves them and loads again.
 * Cases that need writes return early; the read contract is tested in this
 * package's own files.
 */
const served = new WeakMap<JsonConnector, { items: Item[] }>()

describeDataInterfaceContract("JsonConnector", {
  async makeConnector() {
    const document = { items: [] as Item[] }
    const fetch = async () => new Response(JSON.stringify({ format: "rls-items/1", items: document.items }), { status: 200 })
    const connector = new JsonConnector({ sources: [{ id: "contract", url: "/contract/items.json" }], fetch })
    served.set(connector, document)
    // Started, not waited for: the observables of a case start unloaded, so
    // the cases on the end of the first read check something here.
    await connector.init()
    // A reader has no session; the suite needs an author id.
    return { connector, currentUserId: "user-contract", dispose: () => connector.dispose() }
  },
  async seedStampedItems({ connector }, items) {
    const json = connector as JsonConnector
    // The first answer was the empty document; plant after it, then load again.
    await json.getItems()
    served.get(json)!.items = items
    await json.refresh()
    const [status] = json.observeSourceStatus().current
    if (status.state !== "ok") throw new Error(`the source did not take the planted document: ${JSON.stringify(status.error)}`)
  },
  // The connector checks createdAt at its ingress and rejects a document
  // with second 60 as a whole (spec 13), so it never holds such an item.
  rejectsUnreadableInstants: "the JSON connector rejects a document with an unreadable createdAt at its ingress (spec 13)",
  // These cases test refused writes on foreign authors' items; a reader has no writes.
  cannotSeedForeignItem: "read-only connector: no writes to refuse",
})
