import { afterEach, describe, expect, it } from "vitest"
import { JsonConnector } from "../src/json-connector"
import { FakeHttp, json } from "./fake-http"

/**
 * The configuration is checked once, when the connector is made (issue
 * #672). Real timers here: fake timers honour any delay, while Node and
 * browsers run a timer above 2_147_483_647 ms after 1 ms.
 */

const MAX_TIMER = 2_147_483_647
const URL_A = "/data/a.json"

let connector: JsonConnector | undefined
afterEach(async () => {
  await connector?.dispose()
  connector = undefined
})

const make = (options: Record<string, unknown>) => () => new JsonConnector({ fetch: new FakeHttp().fetch, ...options } as never)
const source = (extra: Record<string, unknown> = {}) => ({ sources: [{ id: "a", url: URL_A, ...extra }] })

describe("timer values above what a timer can hold are refused, naming source, field, value and limit", () => {
  it.each([
    ["intervalMs", source({ intervalMs: MAX_TIMER + 1 }), /sources\[0\] \("a"\)\.intervalMs.*2147483648.*2147483647/],
    ["intervalMs, 30 days", source({ intervalMs: 2_592_000_000 }), /sources\[0\] \("a"\)\.intervalMs.*2592000000.*2147483647/],
    ["timeoutMs of a source", source({ timeoutMs: 2_592_000_000 }), /sources\[0\] \("a"\)\.timeoutMs.*2592000000.*2147483647/],
    ["timeoutMs of the connector", { ...source(), timeoutMs: 2_592_000_000 }, /timeoutMs.*2592000000.*2147483647/],
  ])("%s", (_name, options, message) => {
    expect(make(options)).toThrow(TypeError)
    expect(make(options)).toThrow(message)
  })
})

describe("at the limit the timers hold (real timers)", () => {
  it("an interval and a timeout of 2_147_483_647 ms do not fire within 50 ms", async () => {
    const http = new FakeHttp()
    http.serve(URL_A, json({ format: "rls-items/1", items: [] }))
    connector = new JsonConnector({
      sources: [
        { id: "a", url: URL_A, intervalMs: MAX_TIMER },
        { id: "b", url: "/data/b.json", timeoutMs: MAX_TIMER },
      ],
      timeoutMs: MAX_TIMER,
      fetch: http.fetch,
    })
    await connector.init()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(http.requestsTo(URL_A)).toHaveLength(1)
    expect(connector.observeSourceStatus().current.map((s) => s.state)).toEqual(["loading", "loading"])
  })
})

describe("every field of the configuration is checked when the connector is made", () => {
  const bad: [string, Record<string, unknown>][] = [
    ["options not an object", null as never],
    ["sources missing", {}],
    ["sources empty", { sources: [] }],
    ["sources not a list", { sources: { id: "a" } }],
    ["source not an object", { sources: ["a"] }],
    ["id empty", { sources: [{ id: "", url: URL_A }] }],
    ["id not a string", { sources: [{ id: 1, url: URL_A }] }],
    ["id twice", { sources: [{ id: "a", url: URL_A }, { id: "a", url: "/b" }] }],
    ["url empty", { sources: [{ id: "a", url: "" }] }],
    ["url not a string", { sources: [{ id: "a", url: new URL("https://example.org") }] }],
    ["transform not a function", source({ transform: "x" })],
    ["unknown field of a source (a typo)", source({ intervalMS: 60_000 })],
    ["unknown field of the connector", { ...source(), timeout: 1000 }],
    ["fetch not a function", { ...source(), fetch: "x" }],
  ]
  for (const [field, extra] of [["intervalMs", "source"], ["timeoutMs", "source"], ["timeoutMs", "connector"], ["maxBytes", "connector"]] as const) {
    for (const [what, value] of [["NaN", Number.NaN], ["Infinity", Number.POSITIVE_INFINITY], ["negative", -1], ["zero", 0], ["a fraction", 1.5], ["a string", "60000"], ["unsafe", 2 ** 60]] as const) {
      bad.push([`${extra} ${field} ${what}`, extra === "source" ? source({ [field]: value }) : { ...source(), [field]: value }])
    }
  }
  bad.push(["intervalMs below 10 s", source({ intervalMs: 9_999 })])

  it.each(bad)("refuses: %s", (_name, options) => {
    expect(() => new JsonConnector(options === null ? (null as never) : ({ fetch: new FakeHttp().fetch, ...options } as never))).toThrow(TypeError)
  })

  it("accepts every field at its bounds", () => {
    connector = new JsonConnector({
      sources: [{ id: "a", url: URL_A, intervalMs: 10_000, timeoutMs: 1, transform: (raw) => raw }, { id: "b", url: "/b", intervalMs: MAX_TIMER, timeoutMs: MAX_TIMER }],
      fetch: new FakeHttp().fetch,
      timeoutMs: MAX_TIMER,
      maxBytes: Number.MAX_SAFE_INTEGER,
    })
    expect(connector).toBeInstanceOf(JsonConnector)
  })
})

describe("the configuration is read once and copied (issue #673)", () => {
  it.each([
    ["a missing place", () => [, { id: "b", url: "/b" }]],
    ["a missing place after a valid source", () => [{ id: "a", url: URL_A }, ,]],
    ["undefined at a place", () => [{ id: "a", url: URL_A }, undefined]],
    ["null at a place", () => [null]],
    ["Array(1)", () => Array(1)],
  ])("refuses %s, naming the index", (_name, sources) => {
    const list = sources() as unknown[]
    const missing = Array.from({ length: list.length }, (_, i) => i).find((i) => list[i] === undefined || list[i] === null)!
    expect(make({ sources: list })).toThrow(TypeError)
    expect(make({ sources: list })).toThrow(`sources[${missing}]`)
  })

  it("refuses an array-like object instead of a list", () => {
    expect(make({ sources: { length: 1, 0: { id: "a", url: URL_A } } })).toThrow(TypeError)
  })

  it.each([
    ["options from a class", () => new (class { sources = [{ id: "a", url: URL_A }] })()],
    ["options with an inherited field", () => Object.assign(Object.create({ timeoutMs: 1 }), { sources: [{ id: "a", url: URL_A }] })],
    ["a source from a class", () => ({ sources: [new (class { id = "a"; url = URL_A })()] })],
    ["a source with an inherited field", () => ({ sources: [Object.assign(Object.create({ intervalMs: 10_000 }), { id: "a", url: URL_A })] })],
  ])("refuses %s: only plain objects, so no field comes from a prototype", (_name, options) => {
    expect(() => new JsonConnector(options() as never)).toThrow(TypeError)
  })

  it("reads every field once: a getter that answers differently on the second read changes nothing", async () => {
    let reads = 0
    const source = {
      id: "a",
      get url() {
        reads++
        return reads === 1 ? URL_A : "/elsewhere.json"
      },
    }
    const http = new FakeHttp()
    http.serve(URL_A, json({ format: "rls-items/1", items: [] }))
    connector = new JsonConnector({ sources: [source], fetch: http.fetch })
    expect(reads).toBe(1)
    await connector.init()
    await connector.getItems()
    expect(reads).toBe(1)
    expect(http.requests.map((r) => r.url)).toEqual([URL_A])
  })

  it("a list changed after the connector was made changes nothing", async () => {
    const http = new FakeHttp()
    http.serve(URL_A, json({ format: "rls-items/1", items: [] }))
    const sources: unknown[] = [{ id: "a", url: URL_A }]
    connector = new JsonConnector({ sources: sources as never, fetch: http.fetch })
    sources.length = 0
    sources.push(undefined)
    await connector.init()
    await expect(connector.getItems()).resolves.toEqual([])
    expect(http.requests.map((r) => r.url)).toEqual([URL_A])
  })
})

describe("review #664, round 9", () => {
  it.each([
    ["length -1", -1],
    ["length NaN", Number.NaN],
    ["length 1.5", 1.5],
    ["length 2^32", 2 ** 32],
  ])("refuses a list whose length reads as %s", (_name, length) => {
    const list = new Proxy([{ id: "a", url: URL_A }], { get: (target, key) => (key === "length" ? length : Reflect.get(target, key)) })
    expect(make({ sources: list })).toThrow(TypeError)
  })

  it("refuses a place that only a prototype fills", () => {
    const list: unknown[] = new Array(1)
    Object.setPrototypeOf(list, Object.assign(Object.create(Array.prototype), { 0: { id: "a", url: URL_A } }))
    expect(make({ sources: list })).toThrow("sources[0] is missing")
  })

  it("calls transform without this: a later change of the source object cannot reach it", async () => {
    const http = new FakeHttp()
    http.serve(URL_A, json({ format: "rls-items/1", items: [] }))
    let seenThis: unknown = "not called"
    const source = {
      id: "a",
      url: URL_A,
      transform(this: unknown, raw: unknown) {
        seenThis = this
        return raw
      },
    }
    connector = new JsonConnector({ sources: [source], fetch: http.fetch })
    source.url = "/elsewhere.json"
    await connector.init()
    await connector.getItems()
    expect(seenThis).toBeUndefined()
  })

  it("accepts plain objects from another realm (an iframe), taking only their own fields", async () => {
    const { runInNewContext } = await import("node:vm")
    const foreign = runInNewContext(`({ sources: [{ id: "a", url: "${URL_A}", intervalMs: 10000 }], timeoutMs: 5000 })`) as Record<string, unknown>
    const http = new FakeHttp()
    http.serve(URL_A, json({ format: "rls-items/1", items: [] }))
    connector = new JsonConnector({ ...foreign, fetch: http.fetch } as never)
    expect(() => new JsonConnector(Object.assign(foreign, { fetch: http.fetch }) as never)).not.toThrow()
    const foreignClass = runInNewContext("new (class X { constructor() { this.sources = [] } })()")
    expect(() => new JsonConnector(foreignClass as never)).toThrow(TypeError)
  })
})

describe("only own fields, only root prototypes (issue #674)", () => {
  const nullDefaults = (fields: Record<string, unknown>) => Object.assign(Object.create(null), fields)

  it("refuses a source that inherits url from a prototype-less defaults object", () => {
    const defaults = nullDefaults({ url: "/default" })
    const source = Object.assign(Object.create(defaults), { id: "one" })
    const fetch = new FakeHttp().fetch
    expect(() => new JsonConnector({ sources: [source], fetch } as never)).toThrow(TypeError)
    expect(() => new JsonConnector({ sources: [source], fetch } as never)).toThrow("sources[0] must be a plain object")
  })

  it("refuses options that inherit a field from a prototype-less defaults object", () => {
    const defaults = nullDefaults({ timeoutMs: 1000 })
    const options = Object.assign(Object.create(defaults), { sources: [{ id: "a", url: URL_A }], fetch: new FakeHttp().fetch })
    expect(() => new JsonConnector(options as never)).toThrow("options must be a plain object")
  })

  it("refuses a chain of several prototypes", () => {
    const top = nullDefaults({ url: "/default" })
    const middle = Object.create(top)
    const source = Object.assign(Object.create(middle), { id: "one", url: URL_A })
    expect(make({ sources: [source] })).toThrow("sources[0] must be a plain object")
  })

  it("still accepts plain objects, Object.create(null) and frozen objects", async () => {
    const http = new FakeHttp()
    http.serve(URL_A, json({ format: "rls-items/1", items: [] }))
    const source = Object.freeze(Object.assign(Object.create(null), { id: "a", url: URL_A }))
    const options = Object.freeze(Object.assign(Object.create(null), { sources: Object.freeze([source]), fetch: http.fetch }))
    connector = new JsonConnector(options as never)
    await connector.init()
    await expect(connector.getItems()).resolves.toEqual([])
    expect(http.requests.map((r) => r.url)).toEqual([URL_A])
  })
})
