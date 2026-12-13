import { describe, expect, it } from "vitest"
import { validateDocument } from "../src/validate"

const BASE = "https://real-life-stack.org/vocab/base/v1"

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "a",
    type: "note",
    createdAt: "2026-11-19T00:00:00.000Z",
    createdBy: "reallife-lab",
    "@context": [BASE],
    data: { title: "A" },
    ...overrides,
  }
}

function doc(items: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { format: "rls-items/1", items, ...extra }
}

function withoutKey(key: string): Record<string, unknown> {
  const it = item()
  delete it[key]
  return it
}

function rejects(input: unknown) {
  const result = validateDocument(input)
  if (result.ok) throw new Error(`expected a rejection, got ${JSON.stringify(result.document).slice(0, 200)}`)
  return result.error
}

function accepts(input: unknown) {
  const result = validateDocument(input)
  if (!result.ok) throw new Error(`expected acceptance, got ${JSON.stringify(result.error)}`)
  return result.document
}

describe("envelope", () => {
  it.each([null, 7, "x", true, [], [doc([])]])("rejects a non-object document %#", (input) => {
    expect(rejects(input).kind).toBe("format")
  })

  it("accepts an empty rls-items/1 document", () => {
    expect(accepts(doc([]))).toEqual({ items: [], users: [] })
  })

  it.each([
    [{ items: [] }],
    [{ format: 1, items: [] }],
    [{ format: "rls-feed/1", items: [] }],
    [{ format: "rls-items", items: [] }],
    [{ format: "rls-items/01", items: [] }],
  ])("rejects a missing or foreign format %#", (input) => {
    const error = rejects(input)
    expect(error.kind).toBe("format")
    expect(error.field).toBe("format")
  })

  it("names a later major version as unsupported, not as broken", () => {
    const error = rejects({ format: "rls-items/2", items: "anything" })
    expect(error.kind).toBe("unsupported")
    expect(error.field).toBe("format")
  })

  it.each([[{ format: "rls-items/1" }], [{ format: "rls-items/1", items: {} }]])("rejects items that are not a list %#", (input) => {
    const error = rejects(input)
    expect(error.kind).toBe("format")
    expect(error.field).toBe("items")
  })

  it("tolerates unknown top-level fields of the envelope", () => {
    expect(accepts(doc([item()], { generator: "lab", generatedAt: "now" })).items).toHaveLength(1)
  })
})

describe("users", () => {
  it.each([
    ["not a list", { users: {} }, "users"],
    ["entry not an object", { users: ["u"] }, "users[0]"],
    ["empty id", { users: [{ id: "" }] }, "users[0].id"],
    ["displayName not a string", { users: [{ id: "u", displayName: 3 }] }, "users[0].displayName"],
    ["avatarUrl not a string", { users: [{ id: "u", avatarUrl: null }] }, "users[0].avatarUrl"],
    ["duplicate id", { users: [{ id: "u" }, { id: "u" }] }, "users[1].id"],
  ])("rejects %s", (_name, extra, field) => {
    const error = rejects(doc([], extra))
    expect(error.kind).toBe("format")
    expect(error.field).toBe(field)
  })

  it("keeps the user fields and nothing else (no group admin flag from a document)", () => {
    const users = accepts(doc([], {
      users: [{ id: "reallife-lab", displayName: "RealLife Lab", avatarUrl: "/a.png", isAdmin: true, extra: 1 }],
    })).users
    expect(users).toEqual([{ id: "reallife-lab", displayName: "RealLife Lab", avatarUrl: "/a.png" }])
  })
})

describe("items: required fields", () => {
  it("accepts a complete item", () => {
    expect(accepts(doc([item()])).items[0]).toEqual(item())
  })

  it.each(["x", 1, null, []])("rejects an item that is not an object %#", (entry) => {
    const error = rejects(doc([entry]))
    expect(error.kind).toBe("item")
    expect(error.itemIndex).toBe(0)
  })

  it.each([
    ["id missing", withoutKey("id"), "id"],
    ["id empty", item({ id: "" }), "id"],
    ["id not a string", item({ id: 5 }), "id"],
    ["type missing", withoutKey("type"), "type"],
    ["type empty", item({ type: "" }), "type"],
    ["type empty list", item({ type: [] }), "type"],
    ["type list with empty entry", item({ type: ["a", ""] }), "type"],
    ["type list with a number", item({ type: ["a", 1] }), "type"],
    ["createdBy missing", withoutKey("createdBy"), "createdBy"],
    ["createdBy empty", item({ createdBy: "" }), "createdBy"],
    ["data missing", withoutKey("data"), "data"],
    ["data a list", item({ data: [] }), "data"],
    ["data null", item({ data: null }), "data"],
  ])("rejects: %s", (_name, entry, field) => {
    const error = rejects(doc([entry]))
    expect(error.kind).toBe("item")
    expect(error.field).toBe(field)
  })

  it("accepts a list of classes as type", () => {
    expect(accepts(doc([item({ type: ["quest", "task"] })])).items[0].type).toEqual(["quest", "task"])
  })

  it("names index and id of the first offending item", () => {
    const error = rejects(doc([item({ id: "ok" }), item({ id: "bad", createdBy: "" })]))
    expect(error).toMatchObject({ kind: "item", itemIndex: 1, itemId: "bad", field: "createdBy" })
  })

  it("rejects a duplicate id within one document", () => {
    const error = rejects(doc([item({ id: "a" }), item({ id: "a" })]))
    expect(error).toMatchObject({ kind: "item", itemIndex: 1, itemId: "a", field: "id" })
  })
})

describe("items: date-time", () => {
  it.each([
    "2026-11-19T00:00:00Z",
    "2026-11-19T00:00:00.123Z",
    "2026-11-19T10:15:00+01:00",
    "2026-11-19t10:15:00z",
    "2024-02-29T00:00:00Z",
  ])("accepts %s", (createdAt) => {
    expect(accepts(doc([item({ createdAt })])).items[0].createdAt).toBe(createdAt)
  })

  it.each([
    "2026-11-19",
    "2016-12-31T23:59:60Z",
    "2026-12-31T23:59:60.5+01:00",
    "Thu, 19 Nov 2026 00:00:00 GMT",
    "2026-11-19 00:00:00Z",
    "2026-13-01T00:00:00Z",
    "2026-00-01T00:00:00Z",
    "2026-02-29T00:00:00Z",
    "2026-04-31T00:00:00Z",
    "2026-11-19T24:00:00Z",
    "2026-11-19T10:60:00Z",
    "2026-11-19T10:15:00",
    "2026-11-19T10:15:00+1:00",
    "2026-11-19T10:15:00+24:00",
    "",
    1700000000000,
  ])("rejects %s", (createdAt) => {
    const error = rejects(doc([item({ createdAt })]))
    expect(error).toMatchObject({ kind: "item", field: "createdAt" })
  })
})

describe("items: known optional fields", () => {
  it.each([
    ["relations not a list", item({ relations: {} }), "relations"],
    ["relation not an object", item({ relations: ["item:b"] }), "relations[0]"],
    ["predicate empty", item({ relations: [{ predicate: "", target: "item:b" }] }), "relations[0].predicate"],
    ["target without a known prefix", item({ relations: [{ predicate: "p", target: "b" }] }), "relations[0].target"],
    ["target item: without id", item({ relations: [{ predicate: "p", target: "item:" }] }), "relations[0].target"],
    ["target global: without id", item({ relations: [{ predicate: "p", target: "global:" }] }), "relations[0].target"],
    ["target space: without item part", item({ relations: [{ predicate: "p", target: "space:garden" }] }), "relations[0].target"],
    ["target space: with empty space id", item({ relations: [{ predicate: "p", target: "space:/item:b" }] }), "relations[0].target"],
    ["target space: with empty item id", item({ relations: [{ predicate: "p", target: "space:garden/item:" }] }), "relations[0].target"],
    ["meta a list", item({ relations: [{ predicate: "p", target: "item:b", meta: [] }] }), "relations[0].meta"],
    ["tags not a list", item({ tags: "a" }), "tags"],
    ["empty tag", item({ tags: ["a", ""] }), "tags[1]"],
    ["tag not a string", item({ tags: [1] }), "tags[0]"],
    ["@context empty", item({ "@context": [] }), "@context"],
    ["@context without base first", item({ "@context": ["https://example.org/v1", BASE] }), "@context[0]"],
    ["@context entry not a URI", item({ "@context": [BASE, "not a uri"] }), "@context[1]"],
    ["@context not a list", item({ "@context": BASE }), "@context"],
    ["schema not a string", item({ schema: 1 }), "schema"],
    ["schemaVersion not a number", item({ schemaVersion: "1" }), "schemaVersion"],
    ["updatedAt not a date-time", item({ updatedAt: "yesterday" }), "updatedAt"],
    ["updatedBy empty", item({ updatedBy: "" }), "updatedBy"],
  ])("rejects: %s", (_name, entry, field) => {
    const error = rejects(doc([entry]))
    expect(error).toMatchObject({ kind: "item", itemIndex: 0, itemId: "a", field })
  })

  it("accepts every target form of spec 04, also for a target that does not exist", () => {
    const relations = [
      { predicate: "advances", target: "item:missing-card" },
      { predicate: "assignedTo", target: "global:did:key:z6Mk" },
      { predicate: "mirrorOf", target: "space:garden/item:task-1", meta: { ts: 1 } },
    ]
    expect(accepts(doc([item({ relations })])).items[0].relations).toEqual(relations)
  })

  it("accepts an item without @context, and with further vocabularies after base", () => {
    expect(accepts(doc([withoutKey("@context")])).items[0]["@context"]).toBeUndefined()
    const context = [BASE, "https://lab.example.org/vocab/strategy/v1", "urn:rls:vocab:x"]
    expect(accepts(doc([item({ "@context": context })])).items[0]["@context"]).toEqual(context)
  })

  it("accepts schema, schemaVersion, tags and edit stamps", () => {
    const entry = item({ schema: "rls:task", schemaVersion: 2, tags: ["a", "urn:rls:tag:b"], updatedAt: "2026-11-20T00:00:00Z", updatedBy: "x" })
    expect(accepts(doc([entry])).items[0]).toEqual(entry)
  })

  it("passes unknown top-level item fields through unchanged", () => {
    expect(accepts(doc([item({ visibility: { level: "public" } })])).items[0].visibility).toEqual({ level: "public" })
  })

  it("drops a _source the document brings (the connector sets it)", () => {
    expect("_source" in accepts(doc([item({ _source: "elsewhere" })])).items[0]).toBe(false)
  })
})

describe("values that are not JSON (from a transform)", () => {
  it.each([
    ["a function", { f: () => 1 }],
    ["a Date", { when: new Date(0) }],
    ["a Map", { m: new Map() }],
    ["a class instance", { c: new (class X { a = 1 })() }],
    ["a bigint", { n: BigInt(1) }],
    ["a symbol", { s: Symbol("s") }],
    ["NaN", { n: Number.NaN }],
    ["Infinity", { n: Number.POSITIVE_INFINITY }],
    ["undefined inside a list", { l: [1, undefined] }],
  ])("rejects %s inside data, naming the item", (_name, data) => {
    const error = rejects(doc([item({ data })]))
    expect(error).toMatchObject({ kind: "item", itemIndex: 0 })
    expect(error.field?.startsWith("data.")).toBe(true)
  })

  it("rejects a cycle without throwing", () => {
    const data: Record<string, unknown> = {}
    data.self = data
    expect(rejects(doc([item({ data })])).kind).toBe("item")
  })

  it("rejects nesting deeper than the limit without throwing", () => {
    let deep: unknown = 1
    for (let i = 0; i < 10_000; i++) deep = { d: deep }
    expect(rejects(doc([item({ data: { deep } })])).kind).toBe("item")
  })

  it("rejects a getter that throws, without throwing", () => {
    const data = Object.defineProperty({}, "boom", { enumerable: true, get() { throw new Error("boom") } })
    expect(rejects(doc([item({ data })])).kind).toBe("item")
  })

  it("rejects a document whose envelope cannot be read", () => {
    const hostile = new Proxy({}, { ownKeys() { throw new Error("no") } })
    expect(rejects(hostile).kind).toBe("format")
  })

  it("rejects undefined as an object property: it is not a JSON value (review #664)", () => {
    expect(rejects(doc([item({ data: { title: "A", gone: undefined } })]))).toMatchObject({ kind: "item", itemIndex: 0, field: "data.gone" })
    expect(rejects(doc([item()], { users: [{ id: "u", displayName: undefined }] }))).toMatchObject({ kind: "format", field: "users[0].displayName" })
  })

  it("keeps a __proto__ key as data and does not change the prototype", () => {
    const parsed = JSON.parse('{"title":"A","__proto__":{"polluted":true}}')
    const data = accepts(doc([item({ data: parsed })])).items[0].data
    expect(Object.getPrototypeOf(data)).toBe(Object.prototype)
    expect((data as { polluted?: unknown }).polluted).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(data, "__proto__")).toBe(true)
  })
})

describe("the result is a copy", () => {
  it("does not follow later changes of the input (a transform keeping its object)", () => {
    const entry = item({ data: { title: "A", nested: { n: 1 } }, tags: ["t"] })
    const input = doc([entry], { users: [{ id: "u", displayName: "U" }] })
    const result = accepts(input)
    ;(entry.data as { nested: { n: number } }).nested.n = 2
    ;(entry.tags as string[]).push("u")
    ;((input.users as { displayName: string }[])[0]).displayName = "changed"
    ;(input.items as unknown[]).push(item({ id: "late" }))
    expect(result.items[0].data).toEqual({ title: "A", nested: { n: 1 } })
    expect(result.items[0].tags).toEqual(["t"])
    expect(result.users[0].displayName).toBe("U")
    expect(result.items).toHaveLength(1)
  })

  it("reads every value once, so a getter cannot answer the check and the copy differently", () => {
    let reads = 0
    const entry = Object.defineProperty(item(), "createdBy", {
      enumerable: true,
      get() { reads++; return reads === 1 ? "lab" : "" },
    })
    expect(accepts(doc([entry])).items[0].createdBy).toBe("lab")
    expect(reads).toBe(1)
  })
})

describe("no input makes the check throw", () => {
  const broken: unknown[] = [
    undefined, null, 0, -1, "", "{}", [], {}, () => 1, Symbol("x"), BigInt(2),
    { format: null }, { format: "rls-items/1", items: null }, { format: "rls-items/1", items: [null, undefined] },
    { format: "rls-items/1", items: [{}] }, { format: "rls-items/1", items: [{ id: {} }] },
    { format: "rls-items/1", items: [], users: [null] }, { format: "rls-items/1", items: [], users: "x" },
    { format: "rls-items/1", items: [item({ relations: [null] })] },
    { format: "rls-items/1", items: [item({ relations: [{ predicate: "p", target: 1 }] })] },
    { format: "rls-items/1", items: [item({ "@context": [null] })] },
    { format: "rls-items/1", items: [item({ type: [null] })] },
    Object.create(null),
    new Proxy({}, { get() { throw new Error("x") }, ownKeys() { return ["format"] }, getOwnPropertyDescriptor() { return { enumerable: true, configurable: true } } }),
  ]

  it.each(broken.map((input, index) => [index, input]))("input %i ends in a result", (_index, input) => {
    expect(() => validateDocument(input)).not.toThrow()
  })
})
