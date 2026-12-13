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
