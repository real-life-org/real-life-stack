import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Item } from "@real-life/data-interface"
import { JsonConnector } from "../src/json-connector"
import { FakeHttp, json, settle } from "./fake-http"

/**
 * The shared time and order rule of data-interface (#666, issue #667) where
 * it goes beyond the shared contract case (which covers related items):
 * getItems and observe with limit, ties across sources, and the ingress,
 * which rejects a document whose createdAt is not an instant.
 */

const URL_A = "/data/a.json"
const URL_B = "/data/b.json"

function item(id: string, createdAt: string, relations?: Item["relations"]): Item {
  return { id, type: "note", createdAt, createdBy: "lab", data: { title: id }, ...(relations ? { relations } : {}) }
}

let http: FakeHttp
let connector: JsonConnector | undefined

beforeEach(() => {
  http = new FakeHttp()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(async () => {
  await connector?.dispose()
  vi.restoreAllMocks()
})

async function load(documents: Record<string, Item[]>) {
  const urls: Record<string, string> = { a: URL_A, b: URL_B }
  const ids = Object.keys(documents)
  for (const id of ids) http.serve(urls[id], json({ format: "rls-items/1", items: documents[id] }))
  connector = new JsonConnector({ sources: ids.map((id) => ({ id, url: urls[id] })), fetch: http.fetch })
  await connector.init()
  await connector.getItems()
  return connector
}

const ids = (items: readonly Item[]) => items.map((i) => i.id)
const SAME = "2026-11-19T10:00:00Z"

describe("ties by id in code-point order (issue #667)", () => {
  it("z then a at the same instant: limit 1 gives a, in getItems and observe", async () => {
    const c = await load({ a: [item("z", SAME), item("a", SAME)] })
    expect(ids(await c.getItems({ limit: 1 }))).toEqual(["a"])
    expect(ids(c.observe({ limit: 1 }).current)).toEqual(["a"])
    expect(ids(await c.getItems())).toEqual(["a", "z"])
  })

  it("the tie holds across sources: configuration order does not decide", async () => {
    const c = await load({ a: [item("z", SAME)], b: [item("a", SAME)] })
    expect(ids(await c.getItems({ limit: 1 }))).toEqual(["a"])
  })

})

describe("instants (issue #667)", () => {
  it("two zone spellings of the same moment are a tie, broken by id", async () => {
    const c = await load({ a: [item("z", "2026-11-19T12:00:00+02:00"), item("a", "2026-11-19T10:00:00.000Z"), item("m", "2026-11-19T09:59:59.999999999Z")] })
    expect(ids(await c.getItems())).toEqual(["a", "z", "m"])
  })

  it("second 60 is not a valid createdAt: the document is rejected like any other check failure", async () => {
    const c = await load({ a: [item("ok", SAME), item("leap", "2016-12-31T23:59:60Z")] })
    expect(await c.getItems()).toEqual([])
    expect(c.observeSourceStatus().current[0]).toMatchObject({ state: "failed", error: { kind: "item", itemId: "leap", field: "createdAt" } })
  })

  it("a date alone or a time without zone is not a valid createdAt", async () => {
    for (const createdAt of ["2026-11-19", "2026-11-19T10:00:00"]) {
      http = new FakeHttp()
      const c = await load({ a: [item("x", createdAt)] })
      expect(c.observeSourceStatus().current[0], createdAt).toMatchObject({ error: { kind: "item", field: "createdAt" } })
      await c.dispose()
    }
  })
})
