import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Item } from "@real-life/data-interface"
import { JsonConnector, type JsonConnectorOptions } from "../src/json-connector"
import { FakeHttp, json, settle, type Reply } from "./fake-http"

// Timers and the clock are fake; setImmediate and microtasks stay real, so
// `settle()` lets answers and notifications run without moving time.
const FAKE = { toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] as const }

const URL_A = "/data/a.json"
const URL_B = "/data/b.json"

function item(id: string, title = id): Item {
  return { id, type: "note", createdAt: "2026-11-19T00:00:00Z", createdBy: "lab", data: { title } }
}

function doc(...items: Item[]) {
  return { format: "rls-items/1", items }
}

let http: FakeHttp
let connector: JsonConnector | undefined

function connect(options: Partial<JsonConnectorOptions> = {}) {
  connector = new JsonConnector({ sources: [{ id: "a", url: URL_A }], fetch: http.fetch, ...options })
  return connector
}

async function answered(c: JsonConnector, reply: Reply | Error, sourceId?: string, url = URL_A) {
  const done = c.refresh(sourceId)
  http.reply(url, reply)
  await done
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: [...FAKE.toFake] })
  http = new FakeHttp()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(async () => {
  await connector?.dispose()
  connector = undefined
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe("the nine cases of the design", () => {
  it("1. an older answer that arrives after a newer one is dropped", async () => {
    const c = connect({ timeoutMs: 1_000 })
    await c.init()
    const [first] = http.requestsTo(URL_A, true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(first.signal?.aborted).toBe(true)
    const second = c.refresh()
    http.replyTo(http.requests[1], json(doc(item("second"))))
    await second
    http.replyTo(first, json(doc(item("first"))))
    await settle()
    expect((await c.getItems()).map((i) => i.id)).toEqual(["second"])
  })

  it("2. dispose during a request: no notification, no timer, no exception", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A, intervalMs: 10_000 }] })
    await c.init()
    const calls: unknown[] = []
    c.observe({}).subscribe((v) => calls.push(v))
    c.observeSourceStatus().subscribe((v) => calls.push(v))
    const [open] = http.requestsTo(URL_A, true)
    await c.dispose()
    http.replyTo(open, json(doc(item("late"))))
    await settle()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(calls).toEqual([])
    expect(http.requests).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("3. observe before the first answer: not loaded, then loaded, the subscriber called once", async () => {
    const c = connect()
    await c.init()
    const all = c.observe({})
    const calls: number[] = []
    all.subscribe((v) => calls.push(v.length))
    expect(all.loaded).toBe(false)
    http.reply(URL_A, json(doc(item("one"))))
    await settle()
    expect(all.loaded).toBe(true)
    expect(calls).toEqual([1])
  })

  it("4. the same content twice: no subscriber call, the same objects; a changed item alone gets a new object", async () => {
    const c = connect()
    await c.init()
    http.reply(URL_A, json(doc(item("one"), item("two"))))
    await settle()
    const before = await c.getItems()
    const all = c.observe({})
    const calls: Item[][] = []
    all.subscribe((v) => calls.push(v))
    const one = c.observeItem("one")
    const oneCalls: unknown[] = []
    one.subscribe((v) => oneCalls.push(v))

    await answered(c, json(doc(item("one"), item("two"))))
    expect(calls).toEqual([])
    expect((await c.getItems()).every((it, i) => it === before[i])).toBe(true)

    await answered(c, json(doc(item("one"), item("two", "changed"))))
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toBe(before[0])
    expect(calls[0][1]).not.toBe(before[1])
    expect(calls[0][1].data.title).toBe("changed")
    expect(oneCalls).toEqual([])
  })

  it("5. 304: no subscriber call", async () => {
    const c = connect()
    await c.init()
    http.reply(URL_A, json(doc(item("one")), { etag: '"v1"' }))
    await settle()
    const calls: unknown[] = []
    c.observe({}).subscribe((v) => calls.push(v))
    c.observeSourceStatus().subscribe((v) => calls.push(v))
    await answered(c, { status: 304 })
    expect(calls).toEqual([])
  })

  it("6. good, then an error, then good again: the items stay, the status goes ok, stale, ok", async () => {
    const c = connect()
    await c.init()
    http.reply(URL_A, json(doc(item("one"))))
    await settle()
    const [one] = await c.getItems()
    const states: string[] = []
    c.observeSourceStatus().subscribe((v) => states.push(v[0].state))
    await answered(c, { status: 503 })
    expect((await c.getItems())[0]).toBe(one)
    await answered(c, json(doc(item("one"))))
    expect((await c.getItems())[0]).toBe(one)
    expect(states).toEqual(["stale", "ok"])
  })

  // 7. Collisions in both arrival orders: tests/sources.test.ts ("first load").

  it("8. refresh during a request: exactly one request", async () => {
    const c = connect()
    await c.init()
    const first = c.refresh()
    const second = c.refresh("a")
    expect(http.requests).toHaveLength(1)
    http.reply(URL_A, json(doc()))
    await Promise.all([first, second])
    expect(http.requests).toHaveLength(1)
  })

  it("9. hidden page: no request on the interval; becoming visible: one at once", async () => {
    const page = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState })
    vi.stubGlobal("document", page)
    const c = connect({ sources: [{ id: "a", url: URL_A, intervalMs: 10_000 }] })
    await c.init()
    http.reply(URL_A, json(doc()))
    await settle()
    page.visibilityState = "hidden"
    page.dispatchEvent(new Event("visibilitychange"))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(http.requests).toHaveLength(1)
    page.visibilityState = "visible"
    page.dispatchEvent(new Event("visibilitychange"))
    expect(http.requests).toHaveLength(2)
  })
})

describe("further orders (design, section 9.11)", () => {
  it("observe after dispose: an observable that never changes and starts nothing", async () => {
    const c = connect()
    await c.init()
    http.reply(URL_A, json(doc(item("one"))))
    await settle()
    await c.dispose()
    const all = c.observe({})
    const calls: unknown[] = []
    expect(() => all.subscribe((v) => calls.push(v))()).not.toThrow()
    expect(all.current.map((i) => i.id)).toEqual(["one"])
    expect(all.loaded).toBe(true)
    await c.refresh()
    await settle()
    expect(http.requests).toHaveLength(1)
    expect(calls).toEqual([])
  })

  it("two sources answering in the same microtask give one notification with both", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }] })
    await c.init()
    const calls: string[][] = []
    c.observe({}).subscribe((v) => calls.push(v.map((i) => i.id)))
    http.reply(URL_A, json(doc(item("a1"))))
    http.reply(URL_B, json(doc(item("b1"))))
    await settle()
    expect(calls).toEqual([["a1", "b1"]])
  })

  it("refresh(id) during init: one request for that source", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }] })
    await c.init()
    const refreshed = c.refresh("b")
    expect(http.requestsTo(URL_B)).toHaveLength(1)
    http.reply(URL_B, json(doc()))
    await refreshed
    expect(http.requestsTo(URL_B)).toHaveLength(1)
  })

  it("a notification already planned does not arrive after dispose", async () => {
    const c = connect()
    await c.init()
    const calls: unknown[] = []
    // The first observer disposes the connector while the notification of
    // the same change is under way (an app that unmounts on an error).
    c.observeSourceStatus().subscribe(() => { void c.dispose() })
    const all = c.observe({})
    all.subscribe((v) => calls.push(v))
    http.reply(URL_A, json(doc(item("one"))))
    await settle()
    expect(calls).toEqual([])
    expect(all.current).toEqual([])
    expect(all.loaded).toBe(false)
  })

  it("a later subscriber of the same observable is not told after an earlier one disposed", async () => {
    const c = connect()
    await c.init()
    const calls: unknown[] = []
    const all = c.observe({})
    all.subscribe(() => { void c.dispose() })
    all.subscribe((v) => calls.push(v))
    http.reply(URL_A, json(doc(item("one"))))
    await settle()
    expect(calls).toEqual([])
  })

  it("stale, then 304, then ok: the status is told, the items stay the same objects and no item observer is called", async () => {
    const c = connect()
    await c.init()
    http.reply(URL_A, json(doc(item("one")), { etag: '"v1"' }))
    await settle()
    await answered(c, new TypeError("offline"))
    const [one] = await c.getItems()
    const itemCalls: unknown[] = []
    c.observe({}).subscribe((v) => itemCalls.push(v))
    const states: string[] = []
    c.observeSourceStatus().subscribe((v) => states.push(v[0].state))
    await answered(c, { status: 304 })
    expect(states).toEqual(["ok"])
    expect(itemCalls).toEqual([])
    expect((await c.getItems())[0]).toBe(one)
  })
})

describe("interval and timeout", () => {
  it("without intervalMs a source loads once and then only on refresh()", async () => {
    const c = connect()
    await c.init()
    http.reply(URL_A, json(doc()))
    await settle()
    await vi.advanceTimersByTimeAsync(24 * 3_600_000)
    expect(http.requests).toHaveLength(1)
  })

  it("with intervalMs the next request follows that long after the previous one ended", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A, intervalMs: 10_000 }] })
    await c.init()
    await vi.advanceTimersByTimeAsync(9_000)
    http.reply(URL_A, json(doc()))
    await settle()
    await vi.advanceTimersByTimeAsync(9_999)
    expect(http.requests).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(http.requests).toHaveLength(2)
  })

  it("dispose stops a planned interval request", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A, intervalMs: 10_000 }] })
    await c.init()
    http.reply(URL_A, json(doc()))
    await settle()
    expect(vi.getTimerCount()).toBe(1)
    await c.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(http.requests).toHaveLength(1)
  })

  it("refuses an interval below 10 s", () => {
    http = new FakeHttp()
    expect(() => new JsonConnector({ sources: [{ id: "a", url: URL_A, intervalMs: 9_999 }], fetch: http.fetch })).toThrow(TypeError)
  })

  it("a request without an answer ends at the timeout as a network error", async () => {
    const c = connect({ timeoutMs: 5_000 })
    await c.init()
    const all = c.observe({})
    await vi.advanceTimersByTimeAsync(5_000)
    await settle()
    expect(all.loaded).toBe(true)
    expect(c.observeSourceStatus().current[0]).toMatchObject({ state: "failed", error: { kind: "network", message: "no answer within 5000 ms" } })
  })
})

describe("conditional requests", () => {
  it("sends ETag and Last-Modified of the state it holds", async () => {
    const c = connect()
    await c.init()
    expect(http.requests[0].headers.has("if-none-match")).toBe(false)
    http.reply(URL_A, json(doc(), { etag: '"v1"', "last-modified": "Wed, 18 Nov 2026 10:00:00 GMT" }))
    await settle()
    await answered(c, { status: 304 })
    expect(http.requests[1].headers.get("if-none-match")).toBe('"v1"')
    expect(http.requests[1].headers.get("if-modified-since")).toBe("Wed, 18 Nov 2026 10:00:00 GMT")
  })

  it("remembers them only for a state it took over, not for a rejected document", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }] })
    await c.init()
    http.reply(URL_A, json(doc(item("x"))))
    http.reply(URL_B, json(doc(item("b1")), { etag: '"b-1"' }))
    await settle()
    await answered(c, json(doc(item("b1"), item("x")), { etag: '"b-2"' }), "b", URL_B)
    await answered(c, json(doc(item("b1"), item("x")), { etag: '"b-2"' }), "b", URL_B)
    expect(http.requestsTo(URL_B)[2].headers.get("if-none-match")).toBe('"b-1"')
    await answered(c, json(doc(item("x"))), "a")
    expect(http.requestsTo(URL_B)).toHaveLength(3)
    expect(c.observeSourceStatus().current[1].state).toBe("stale")
    await answered(c, json(doc()), "a")
    expect(c.observeSourceStatus().current[1].state).toBe("ok")
    const next = c.refresh("b")
    expect(http.requestsTo(URL_B)[3].headers.get("if-none-match")).toBe('"b-2"')
    http.reply(URL_B, { status: 304 })
    await next
  })

  it("a 304 without a state it holds is an error", async () => {
    const c = connect()
    await c.init()
    http.reply(URL_A, { status: 304 })
    await settle()
    expect(c.observeSourceStatus().current[0]).toMatchObject({ state: "failed", error: { kind: "http", httpStatus: 304 } })
  })

  it("a 304 confirms the state it holds, so a document waiting for a collision is outdated", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }] })
    await c.init()
    http.reply(URL_A, json(doc(item("x"))))
    http.reply(URL_B, json(doc(item("b1")), { etag: '"b-1"' }))
    await settle()
    await answered(c, json(doc(item("b1"), item("x")), { etag: '"b-2"' }), "b", URL_B)
    await answered(c, { status: 304 }, "b", URL_B)
    expect(c.observeSourceStatus().current[1]).toMatchObject({ state: "ok" })
    await answered(c, json(doc()), "a")
    expect((await c.getItems()).map((i) => `${i._source}:${i.id}`)).toEqual(["b:b1"])
  })
})

describe("every order of requests, answers, timeouts and dispose", () => {
  /** A small seeded generator, so a failing walk can be replayed. */
  function random(seed: number) {
    let state = seed >>> 0
    return (n: number) => {
      state = (state * 1_664_525 + 1_013_904_223) >>> 0
      return state % n
    }
  }

  it("never shows an older state, never runs two requests, never changes after dispose", async () => {
    for (let seed = 1; seed <= 150; seed++) {
      http = new FakeHttp()
      const pick = random(seed)
      const c = connect({ timeoutMs: 1_000 })
      const seen: number[] = []
      const version = () => {
        const shown = c.observe({}).current[0]
        return shown ? Number(shown.id.slice(1)) : -1
      }
      c.observe({}).subscribe((v) => seen.push(v[0] ? Number(v[0].id.slice(1)) : -1))
      await c.init()
      let disposedAt: { version: number; requests: number; seen: number } | null = null
      let last = -1
      for (let step = 0; step < 25; step++) {
        const open = http.requests.filter((r) => !r.answered)
        switch (pick(disposedAt ? 4 : 5)) {
          case 0:
            void c.refresh()
            break
          case 1: {
            if (open.length === 0) break
            const request = open[pick(open.length)]
            const index = http.requests.indexOf(request)
            http.replyTo(request, pick(4) === 0 ? new TypeError("offline") : json(doc(item(`v${index}`))))
            break
          }
          case 2:
            await vi.advanceTimersByTimeAsync(1_000)
            break
          case 3:
            await settle()
            break
          case 4:
            await c.dispose()
            disposedAt = { version: version(), requests: http.requests.length, seen: seen.length }
            break
        }
        await settle()
        const now = version()
        expect(now, `seed ${seed}, step ${step}: the shown state went back`).toBeGreaterThanOrEqual(last)
        last = now
        const owned = http.requests.filter((r) => !r.answered && !r.signal?.aborted)
        expect(owned.length, `seed ${seed}, step ${step}: two requests at once`).toBeLessThanOrEqual(1)
        if (disposedAt) {
          expect(now, `seed ${seed}: changed after dispose`).toBe(disposedAt.version)
          expect(http.requests.length).toBe(disposedAt.requests)
          expect(seen.length).toBe(disposedAt.seen)
        }
      }
      for (let i = 1; i < seen.length; i++) expect(seen[i], `seed ${seed}: told without a change`).not.toBe(seen[i - 1])
      await c.dispose()
    }
  })
})
