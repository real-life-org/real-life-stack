import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  getTypeManifest,
  hasGroupScope,
  hasGroups,
  hasMultiSource,
  hasRelationRecords,
  hasRelations,
  hasUserLookup,
  isAuthenticatable,
  isWritable,
  type Item,
} from "@real-life/data-interface"
import { JsonConnector } from "../src/json-connector"
import { FakeHttp, json, settle } from "./fake-http"

const BASE = "https://real-life-stack.org/vocab/base/v1"
const URL_A = "/data/a.json"

function item(id: string, overrides: Partial<Item> & Record<string, unknown> = {}): Item {
  return {
    id,
    type: "note",
    createdAt: "2026-11-19T00:00:00.000Z",
    createdBy: "reallife-lab",
    "@context": [BASE],
    data: { title: id },
    ...overrides,
  } as Item
}

function doc(items: Item[], users: unknown[] = []) {
  return { format: "rls-items/1", items, users }
}

let http: FakeHttp
let connector: JsonConnector
let warn: ReturnType<typeof vi.spyOn>

function connect(options: Partial<ConstructorParameters<typeof JsonConnector>[0]> = {}) {
  connector = new JsonConnector({ sources: [{ id: "a", url: URL_A }], fetch: http.fetch, ...options })
  return connector
}

beforeEach(() => {
  http = new FakeHttp()
  warn = vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(async () => {
  await connector?.dispose()
  warn.mockRestore()
})

describe("capabilities", () => {
  it("is a reader of items, relations and users, and nothing else", () => {
    connect()
    expect(isWritable(connector)).toBe(false)
    expect(hasGroups(connector)).toBe(false)
    expect(isAuthenticatable(connector)).toBe(false)
    expect(hasGroupScope(connector)).toBe(false)
    expect(hasMultiSource(connector)).toBe(false)
    expect(hasRelationRecords(connector)).toBe(false)
    expect(hasRelations(connector)).toBe(true)
    expect(hasUserLookup(connector)).toBe(true)
  })
})

describe("configuration", () => {
  it.each([
    [{ sources: [] }],
    [{ sources: [{ id: "", url: URL_A }] }],
    [{ sources: [{ id: "a", url: "" }] }],
    [{ sources: [{ id: "a", url: URL_A }, { id: "a", url: "/b" }] }],
    [{ sources: [{ id: "a", url: URL_A, transform: "x" }] }],
    [{ sources: [{ id: "a", url: URL_A }], maxBytes: 0 }],
    [{ sources: [{ id: "a", url: URL_A }], timeoutMs: -1 }],
  ])("refuses a broken configuration %#", (options) => {
    expect(() => new JsonConnector({ fetch: http.fetch, ...(options as object) } as never)).toThrow(TypeError)
  })

  it("does not follow later changes of the configuration object", async () => {
    const sources = [{ id: "a", url: URL_A }]
    connector = new JsonConnector({ sources, fetch: http.fetch })
    sources[0].url = "/elsewhere.json"
    sources.push({ id: "b", url: "/b.json" })
    await connector.init()
    expect(http.requests.map((r) => r.url)).toEqual([URL_A])
  })
})

describe("loading one source", () => {
  it("init() starts the request and returns without waiting for the answer", async () => {
    connect()
    await connector.init()
    expect(http.requestsTo(URL_A, true)).toHaveLength(1)
    expect(connector.observe({}).loaded).toBe(false)
  })

  it("getItems waits for the first answer and marks every item with its source", async () => {
    connect()
    await connector.init()
    const pending = connector.getItems()
    http.reply(URL_A, json(doc([item("one"), item("two")])))
    const items = await pending
    expect(items.map((i) => [i.id, i._source])).toEqual([["one", "a"], ["two", "a"]])
    expect(await connector.getItem("two")).toBe(items[1])
    expect(await connector.getItem("missing")).toBeNull()
  })

  it("keeps the items deeply frozen, so no reader changes the state of another", async () => {
    http.serve(URL_A, json(doc([item("one", { data: { nested: { n: 1 } }, tags: ["t"] })])))
    connect()
    await connector.init()
    const [one] = await connector.getItems()
    expect(Object.isFrozen(one)).toBe(true)
    expect(Object.isFrozen(one.data)).toBe(true)
    expect(Object.isFrozen(one.data.nested)).toBe(true)
    expect(Object.isFrozen(one.tags)).toBe(true)
  })

  it("brings a known class IRI to its short name (spec 06, rule 7) and keeps a foreign one", async () => {
    const taskIri = getTypeManifest().get("task")?.classIri
    expect(taskIri).toBeTruthy()
    http.serve(URL_A, json(doc([item("t", { type: taskIri! }), item("f", { type: "https://example.org/Foreign" })])))
    connect()
    await connector.init()
    const items = await connector.getItems()
    // Same createdAt: ordered by id, f before t.
    expect(items.map((i) => i.type)).toEqual(["https://example.org/Foreign", "task"])
  })
})

describe("before init() (review #664, round 3)", () => {
  it("getters wait for the first picture also when called before init(), and nothing is loaded", async () => {
    connect()
    const all = connector.observe({})
    let done = false
    const items = connector.getItems().then((v) => { done = true; return v })
    const one = connector.getItem("one")
    const related = connector.getRelatedItems("one")
    const user = connector.getUser("lab")
    await settle()
    expect(done).toBe(false)
    expect(all.loaded).toBe(false)
    expect(http.requests).toHaveLength(0)
    await connector.init()
    http.reply(URL_A, json(doc([item("one")], [{ id: "lab" }])))
    expect((await items).map((i) => i.id)).toEqual(["one"])
    expect((await one)?.id).toBe("one")
    expect(await related).toEqual([])
    expect(await user).toEqual({ id: "lab" })
  })

  it("dispose releases getters called before init()", async () => {
    connect()
    const items = connector.getItems()
    await connector.dispose()
    await expect(items).resolves.toEqual([])
  })
})

describe("reading", () => {
  const near = { type: "Point", coordinates: [9.5, 48.6] }
  const items = [
    item("t1", { type: "task", tags: ["garden"], createdBy: "ann", data: { title: "T1", status: "open", position: near } }),
    item("t2", { type: "task", createdBy: "bob", data: { title: "T2" } }),
    item("e1", { type: "event", "@context": [BASE, "https://real-life-stack.org/vocab/event/v1"], data: { title: "E1", start: "2026-12-01" } }),
    item("p1", { type: ["project", "task"], data: { title: "P1" } }),
  ]

  beforeEach(async () => {
    http.serve(URL_A, json(doc(items)))
    connect()
    await connector.init()
    await connector.getItems()
  })

  const ids = async (filter: Parameters<JsonConnector["getItems"]>[0]) => (await connector.getItems(filter)).map((i) => i.id)

  it.each([
    // All items share one createdAt: the shared order breaks the tie by id.
    [{}, ["e1", "p1", "t1", "t2"]],
    [{ type: "task" }, ["p1", "t1", "t2"]],
    [{ type: ["event", "project"] }, ["e1", "p1"]],
    [{ hasField: ["status"] }, ["t1"]],
    [{ hasTag: ["garden"] }, ["t1"]],
    [{ hasSchema: ["https://real-life-stack.org/vocab/event/v1"] }, ["e1"]],
    [{ createdBy: "bob" }, ["t2"]],
    [{ bbox: [9, 48, 10, 49] as [number, number, number, number] }, ["t1"]],
    [{ source: "a" }, ["e1", "p1", "t1", "t2"]],
    [{ source: "other" }, []],
    [{ limit: 2 }, ["e1", "p1"]],
    [{ offset: 1, limit: 2 }, ["p1", "t1"]],
    [{ type: "task", offset: 1 }, ["t1", "t2"]],
    [{ group: "anything" }, ["e1", "p1", "t1", "t2"]],
  ])("getItems and observe agree for %j", async (filter, expected) => {
    expect(await ids(filter)).toEqual(expected)
    expect(connector.observe(filter).current.map((i) => i.id)).toEqual(expected)
  })

  it("reads relations in both directions", async () => {
    connector.dispose()
    http = new FakeHttp()
    http.serve(URL_A, json(doc([
      item("card"),
      item("m0", { type: "adventure", relations: [{ predicate: "advances", target: "item:card" }, { predicate: "containsQuest", target: "item:q1" }] }),
      item("q1", { type: "quest" }),
    ])))
    connect()
    await connector.init()
    expect((await connector.getRelatedItems("card", "advances", { direction: "to" })).map((i) => i.id)).toEqual(["m0"])
    expect((await connector.getRelatedItems("m0", "containsQuest")).map((i) => i.id)).toEqual(["q1"])
    expect(connector.observeRelatedItems("card", "advances", { direction: "to" }).current.map((i) => i.id)).toEqual(["m0"])
  })
})

describe("order (spec reaktivitaet: filter, sort, slice)", () => {
  it("lists the newest createdAt first, compares instants across offsets, breaks ties by id (not by document or configuration order), and slices after sorting", async () => {
    http.serve(URL_A, json(doc([
      item("old", { createdAt: "2026-11-01T00:00:00Z" }),
      item("tie-2", { createdAt: "2026-11-10T00:00:00.000Z" }),
      item("east", { createdAt: "2026-11-19T10:00:00+02:00" }),
      item("tie-1", { createdAt: "2026-11-10T00:00:00Z" }),
      item("utc", { createdAt: "2026-11-19T09:00:00Z" }),
    ])))
    http.serve("/data/b.json", json(doc([item("tie-b", { createdAt: "2026-11-10T00:00:00+00:00" })])))
    connector = new JsonConnector({ sources: [{ id: "a", url: URL_A }, { id: "b", url: "/data/b.json" }], fetch: http.fetch })
    await connector.init()
    const ids = async (filter = {}) => (await connector.getItems(filter)).map((i) => i.id)
    expect(await ids()).toEqual(["utc", "east", "tie-1", "tie-2", "tie-b", "old"])
    expect(await ids({ limit: 1 })).toEqual(["utc"])
    expect(await ids({ offset: 2, limit: 2 })).toEqual(["tie-1", "tie-2"])
    expect(connector.observe({ limit: 2 }).current.map((i) => i.id)).toEqual(["utc", "east"])
  })
})

describe("order with fractions of a second (review #664, round 2)", () => {
  it("compares fractions beyond milliseconds without loss", async () => {
    http.serve(URL_A, json(doc([
      item("first", { createdAt: "2026-11-19T10:00:00.000000001Z" }),
      item("second", { createdAt: "2026-11-19T10:00:00.000000002Z" }),
      item("short", { createdAt: "2026-11-19T10:00:00.0000000015Z" }),
      item("plain", { createdAt: "2026-11-19T10:00:00Z" }),
    ])))
    connect()
    await connector.init()
    expect((await connector.getItems()).map((i) => i.id)).toEqual(["second", "short", "first", "plain"])
    expect((await connector.getItems({ limit: 1 })).map((i) => i.id)).toEqual(["second"])
  })
})

describe("users", () => {
  it("looks up the users of the document and answers null for anyone else", async () => {
    http.serve(URL_A, json(doc([item("one")], [{ id: "reallife-lab", displayName: "RealLife Lab" }])))
    connect()
    await connector.init()
    expect(await connector.getUser("reallife-lab")).toEqual({ id: "reallife-lab", displayName: "RealLife Lab" })
    expect(await connector.getUser("someone")).toBeNull()
  })
})

describe("observables", () => {
  it("are not loaded before the first answer, then loaded with one notification", async () => {
    connect()
    await connector.init()
    const all = connector.observe({})
    const one = connector.observeItem("one")
    const related = connector.observeRelatedItems("one")
    const calls: string[] = []
    all.subscribe(() => calls.push("all"))
    one.subscribe(() => calls.push("one"))
    related.subscribe(() => calls.push("related"))
    expect([all.loaded, one.loaded, related.loaded]).toEqual([false, false, false])
    expect(one.current).toBeNull()

    http.reply(URL_A, json(doc([item("one")])))
    await settle()
    expect([all.loaded, one.loaded, related.loaded]).toEqual([true, true, true])
    expect(all.current.map((i) => i.id)).toEqual(["one"])
    expect(one.current?.id).toBe("one")
    expect(calls).toEqual(["all", "one", "related"])
  })

  it("an empty first answer is loaded, not loading", async () => {
    connect()
    await connector.init()
    const all = connector.observe({})
    const calls: number[] = []
    all.subscribe((value) => calls.push(value.length))
    http.reply(URL_A, json(doc([])))
    await settle()
    expect(all.loaded).toBe(true)
    expect(calls).toEqual([0])
  })

  it("a failed first attempt is loaded too; the status says what is missing", async () => {
    connect()
    await connector.init()
    const all = connector.observe({})
    http.reply(URL_A, new TypeError("Failed to fetch"))
    await settle()
    expect(all.loaded).toBe(true)
    expect(all.current).toEqual([])
    expect(connector.observeSourceStatus().current).toEqual([
      { id: "a", state: "failed", error: { kind: "network", message: expect.stringContaining("Failed to fetch") } },
    ])
  })

  it("an observable read without subscribing still shows the current state", async () => {
    connect()
    await connector.init()
    const all = connector.observe({})
    http.reply(URL_A, json(doc([item("one")])))
    await settle()
    expect(all.current.map((i) => i.id)).toEqual(["one"])
    expect(all.loaded).toBe(true)
  })

  it("a subscriber that throws does not keep the others from being told", async () => {
    connect()
    await connector.init()
    const all = connector.observe({})
    const seen: number[] = []
    all.subscribe(() => { throw new Error("subscriber bug") })
    all.subscribe((value) => seen.push(value.length))
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    http.reply(URL_A, json(doc([item("one")])))
    await settle()
    expect(seen).toEqual([1])
    expect(error).toHaveBeenCalledTimes(1)
    error.mockRestore()
  })
})

describe("errors keep the last good state and name the cause", () => {
  async function loaded() {
    connect()
    await connector.init()
    http.reply(URL_A, json(doc([item("one")])))
    await settle()
    return (await connector.getItems())[0]
  }

  it.each([
    ["network", new TypeError("Failed to fetch"), { kind: "network" }],
    ["http", { status: 500, body: "oops" }, { kind: "http", httpStatus: 500 }],
    ["http 204", { status: 204 }, { kind: "http", httpStatus: 204 }],
    ["parse", { status: 200, body: "{not json" }, { kind: "parse" }],
    ["not UTF-8", { status: 200, body: new Uint8Array([0x7b, 0xff, 0x7d]) }, { kind: "parse" }],
    ["format", json({ format: "rls-feed/1", items: [] }), { kind: "format", field: "format" }],
    ["unsupported", json({ format: "rls-items/2", items: [] }), { kind: "unsupported" }],
    ["item", json(doc([item("one"), item("two", { createdBy: "" })])), { kind: "item", itemIndex: 1, itemId: "two", field: "createdBy" }],
  ])("%s", async (_name, answer, error) => {
    const before = await loaded()
    const done = connector.refresh()
    http.reply(URL_A, answer as never)
    await done
    await settle()
    expect((await connector.getItems())[0]).toBe(before)
    const [status] = connector.observeSourceStatus().current
    expect(status.state).toBe("stale")
    expect(status.lastGoodAt).toEqual(expect.any(String))
    expect(status.error).toMatchObject(error)
  })

  it("warns once per new error, not on every repetition", async () => {
    await loaded()
    for (const body of ["{x", "{x", "{y"]) {
      const done = connector.refresh()
      http.reply(URL_A, { status: 200, body: body === "{y" ? "[" : body })
      await done
    }
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it("rejects a body larger than maxBytes while reading it, also without Content-Length", async () => {
    connect({ maxBytes: 64 })
    await connector.init()
    const big = JSON.stringify(doc([item("one", { data: { text: "x".repeat(200) } })]))
    http.reply(URL_A, { status: 200, body: big, chunkBytes: 16 })
    await settle()
    expect(connector.observeSourceStatus().current[0]).toMatchObject({ state: "failed", error: { kind: "size" } })
  })

  it("accepts a body exactly at maxBytes", async () => {
    const body = JSON.stringify(doc([]))
    connect({ maxBytes: new TextEncoder().encode(body).byteLength })
    await connector.init()
    http.reply(URL_A, { status: 200, body, chunkBytes: 3 })
    await settle()
    expect(connector.observeSourceStatus().current[0].state).toBe("ok")
  })
})

describe("whatever is thrown, the attempt ends (review #664)", () => {
  const hostile: [string, () => unknown][] = [
    ["an object without prototype", () => Object.create(null)],
    ["a symbol", () => Symbol("thrown")],
    ["undefined", () => undefined],
    ["an object whose toString throws", () => ({ toString() { throw new Error("no") } })],
    ["an Error whose message getter throws", () => Object.defineProperty(new Error(), "message", { get() { throw new Error("no") } })],
    ["a proxy that throws on every trap", () => new Proxy({}, {
      get() { throw new Error("get") },
      getPrototypeOf() { throw new Error("proto") },
      has() { throw new Error("has") },
      ownKeys() { throw new Error("keys") },
      getOwnPropertyDescriptor() { throw new Error("descriptor") },
    })],
  ]
  const places: [string, string, (value: unknown) => void][] = [
    ["fetch", "network", (value) => http.rejectTo(http.requestsTo(URL_A, true)[0], value)],
    ["reading the body", "network", (value) => http.reply(URL_A, { status: 200, body: "{", failWith: { value } })],
    ["transform", "transform", () => http.reply(URL_A, json({ any: 1 }))],
    // An injected fetch may resolve with something that only looks like a Response.
    ["the response object", "network", (value) => http.resolveTo(http.requestsTo(URL_A, true)[0], { get status(): number { throw value } })],
  ]

  for (const [placeName, kind, deliver] of places) {
    it.each(hostile)(`${placeName} throws %s`, async (_name, make) => {
      const value = make()
      connector = new JsonConnector({
        sources: [{ id: "a", url: URL_A, transform: placeName === "transform" ? () => { throw value } : undefined }],
        fetch: http.fetch,
      })
      await connector.init()
      const all = connector.observe({})
      const first = connector.getItems()
      deliver(value)
      await expect(first).resolves.toEqual([])
      await settle()
      expect(all.loaded).toBe(true)
      expect(connector.observeSourceStatus().current[0]).toMatchObject({ state: "failed", error: { kind } })
      expect(typeof connector.observeSourceStatus().current[0].error?.message).toBe("string")
      // The next attempt is a new one and can succeed.
      const again = connector.refresh()
      if (placeName === "transform") http.reply(URL_A, json({ any: 2 }))
      else http.reply(URL_A, json(doc([item("one")])))
      await expect(again).resolves.toBeUndefined()
      expect(http.requestsTo(URL_A)).toHaveLength(2)
    })
  }
})

describe("status", () => {
  it("goes from loading to ok", async () => {
    connect()
    const status = connector.observeSourceStatus()
    expect(status.current).toEqual([{ id: "a", state: "loading" }])
    expect(Object.isFrozen(status.current[0])).toBe(true)
    await connector.init()
    http.reply(URL_A, json(doc([])))
    await settle()
    expect(status.current).toEqual([{ id: "a", state: "ok", lastGoodAt: expect.any(String) }])
  })
})

describe("dispose", () => {
  it("aborts the open request, and a late answer changes nothing", async () => {
    connect()
    await connector.init()
    const all = connector.observe({})
    const calls: unknown[] = []
    all.subscribe((value) => calls.push(value))
    const [request] = http.requestsTo(URL_A, true)
    await connector.dispose()
    expect(request.signal?.aborted).toBe(true)
    http.replyTo(request, json(doc([item("late")])))
    await settle()
    expect(calls).toEqual([])
    expect(all.current).toEqual([])
    expect(connector.observeSourceStatus().current[0].state).toBe("loading")
  })

  it("lets waiting reads finish instead of hanging", async () => {
    connect()
    await connector.init()
    const pending = connector.getItems()
    await connector.dispose()
    await expect(pending).resolves.toEqual([])
  })
})
