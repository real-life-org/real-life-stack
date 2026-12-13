import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Item } from "@real-life/data-interface"
import { JsonConnector, type JsonConnectorOptions } from "../src/json-connector"
import { FakeHttp, json, settle, type Reply } from "./fake-http"
import { Model } from "./model"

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
    // Both views took the state before the first call; after dispose it stays.
    const shown = all.current
    await settle()
    expect(all.current).toBe(shown)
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

describe("notifying several views (review #664)", () => {
  it("in a callback of one view every other active view already shows the same state", async () => {
    const c = connect()
    await c.init()
    const list = c.observe({})
    const detail = c.observeItem("x")
    const seen: unknown[] = []
    list.subscribe((v) => seen.push([v.map((i) => i.id), detail.current?.id ?? null, detail.loaded]))
    detail.subscribe(() => {})
    http.reply(URL_A, json(doc(item("x"))))
    await settle()
    expect(seen).toEqual([[["x"], "x", true]])
    expect(detail.current?.id).toBe("x")
  })

  it("a subscriber removed by an earlier callback of the same change is not called", async () => {
    const c = connect()
    await c.init()
    const list = c.observe({})
    const calls: string[] = []
    let stopSecond = () => {}
    list.subscribe(() => { calls.push("first"); stopSecond() })
    stopSecond = list.subscribe(() => calls.push("second"))
    http.reply(URL_A, json(doc(item("x"))))
    await settle()
    expect(calls).toEqual(["first"])
  })

  it("dispose in a callback: no further call, and no view changes afterwards, also not on a later read", async () => {
    const c = connect()
    await c.init()
    const status = c.observeSourceStatus()
    const list = c.observe({})
    const calls: unknown[] = []
    status.subscribe(() => { void c.dispose() })
    const stop = list.subscribe((v) => calls.push(v))
    const before = { current: list.current, loaded: list.loaded }
    http.reply(URL_A, json(doc(item("x"))))
    await settle()
    expect(calls).toEqual([])
    const during = { current: list.current, loaded: list.loaded }
    stop()
    expect(list.current).toBe(during.current)
    expect(list.loaded).toBe(during.loaded)
    expect(before.loaded).toBe(false)
  })
})

describe("no app code after the end of a request (review #664)", () => {
  it("a refresh from inside fetch joins the request and waits for its end", async () => {
    let reentered: Promise<void> | undefined
    let reenteredDone = false
    const inner = http.fetch
    const c = connect({
      fetch: (input, init) => {
        if (!reentered) {
          reentered = c.refresh()
          void reentered.then(() => { reenteredDone = true })
        }
        return inner(input, init)
      },
    })
    await c.init()
    await settle()
    expect(http.requests).toHaveLength(1)
    expect(reenteredDone).toBe(false)
    http.reply(URL_A, json(doc(item("one"))))
    await settle()
    expect(reenteredDone).toBe(true)
    expect(http.requests).toHaveLength(1)
  })

  it("a late answer after the timeout is not read at all", async () => {
    const c = connect({ timeoutMs: 1_000 })
    await c.init()
    const [open] = http.requestsTo(URL_A, true)
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    http.replyTo(open, json(doc(item("late"))))
    await settle()
    expect(open.response?.bodyUsed).toBe(false)
  })

  it.each([
    ["dispose", async (c: JsonConnector) => { await c.dispose() }],
    ["the timeout", async (_c: JsonConnector) => { await vi.advanceTimersByTimeAsync(1_000) }],
  ])("after %s no further piece of the body is pulled (review #664, round 2)", async (_name, end) => {
    const c = connect({ timeoutMs: 1_000 })
    await c.init()
    const gates: (() => void)[] = []
    const paced: { pulls: number; cancelled?: boolean; next: () => Promise<void> } = { pulls: 0, next: () => new Promise<void>((resolve) => gates.push(resolve)) }
    http.reply(URL_A, { ...json(doc(item("one"), item("two"))), chunkBytes: 8, paced })
    await settle()
    gates.shift()?.()
    await settle()
    const before = paced.pulls
    expect(before).toBeGreaterThan(0)
    await end(c)
    await settle()
    // The reader is released at once, not only when the next piece arrives.
    expect(paced.cancelled).toBe(true)
    while (gates.length > 0) {
      gates.shift()?.()
      await settle()
    }
    expect(paced.pulls).toBe(before)
  })

  it("a timeout while the body arrives keeps the transform from running", async () => {
    const transform = vi.fn((raw: unknown) => raw)
    const c = connect({ timeoutMs: 1_000, sources: [{ id: "a", url: URL_A, transform }] })
    await c.init()
    let open = () => {}
    const gate = new Promise<void>((resolve) => { open = resolve })
    http.reply(URL_A, { ...json(doc(item("slow"))), bodyGate: gate })
    await settle()
    await vi.advanceTimersByTimeAsync(1_000)
    open()
    await settle()
    expect(transform).not.toHaveBeenCalled()
    expect(c.observeSourceStatus().current[0]).toMatchObject({ state: "failed", error: { kind: "network" } })
  })

  it.each([
    ["the timeout", async (_c: JsonConnector) => { await vi.advanceTimersByTimeAsync(1_000) }],
    ["dispose", async (c: JsonConnector) => { await c.dispose() }],
  ])("after %s, a late answer reaches neither the body nor the transform", async (_name, end) => {
    const transform = vi.fn((raw: unknown) => raw)
    const c = connect({ timeoutMs: 1_000, sources: [{ id: "a", url: URL_A, transform }] })
    await c.init()
    await settle()
    const [open] = http.requestsTo(URL_A, true)
    await end(c)
    await settle()
    expect(open.signal?.aborted).toBe(true)
    http.replyTo(open, json(doc(item("late"))))
    await settle()
    expect(transform).not.toHaveBeenCalled()
  })
})

describe("foreign code sees only a whole state, in subscribed and fresh views (review #664, rounds 3 and 4)", () => {
  // A view subscribed before anything happens, and fresh handles read at the moment: both must show the same.
  let watched: ReturnType<JsonConnector["observe"]> | undefined
  const watch = (c: JsonConnector) => {
    watched = c.observe({})
    watched.subscribe(() => {})
  }
  const picture = (c: JsonConnector) => {
    const fresh = c.observe({ offset: 0 })
    const ids = (list: readonly Item[]) => list.map((i) => i.id)
    const agree = watched !== undefined && watched.loaded === fresh.loaded && ids(watched.current).join() === ids(fresh.current).join()
      && fresh.current.every((i) => c.observeItem(i.id).current === i)
    return { loaded: fresh.loaded, items: ids(fresh.current), states: c.observeSourceStatus().current.map((st) => st.state), agree }
  }

  it("a deferred fetch started by the first picture reads the whole first picture", async () => {
    const inner = http.fetch
    const seen: unknown[] = []
    let c!: JsonConnector
    c = connect({
      sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }],
      fetch: (input, init) => {
        if (http.requests.length >= 2) seen.push(picture(c))
        return inner(input, init)
      },
    })
    watch(c)
    await c.init()
    http.reply(URL_A, json(doc(item("a"))))
    await settle()
    const again = c.refresh("a")
    http.reply(URL_B, json(doc(item("x"))))
    await settle()
    expect(seen).toEqual([{ loaded: true, items: ["a", "x"], states: ["ok", "ok"], agree: true }])
    http.reply(URL_A, json(doc(item("a"))))
    await again
  })

  it("a warning reads the state it warns about", async () => {
    const seen: unknown[] = []
    let c!: JsonConnector
    vi.mocked(console.warn).mockImplementation(() => { seen.push(picture(c)) })
    c = connect({ sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }] })
    watch(c)
    await c.init()
    http.reply(URL_A, json(doc(item("x"))))
    http.reply(URL_B, json(doc(item("x"))))
    await settle()
    expect(seen).toEqual([{ loaded: true, items: ["x"], states: ["ok", "failed"], agree: true }])
  })

  it("a transform reads the last published state", async () => {
    const seen: unknown[] = []
    let c!: JsonConnector
    c = connect({ sources: [{ id: "a", url: URL_A, transform: (raw) => { seen.push(picture(c)); return raw } }] })
    watch(c)
    await c.init()
    http.reply(URL_A, json(doc(item("one"))))
    await settle()
    const done = c.refresh()
    http.reply(URL_A, json(doc(item("two"))))
    await done
    expect(seen).toEqual([
      { loaded: false, items: [], states: ["loading"], agree: true },
      { loaded: true, items: ["one"], states: ["ok"], agree: true },
    ])
  })

  it("a subscriber reads the whole new state in every view, status included", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }] })
    watch(c)
    await c.init()
    const seen: unknown[] = []
    c.observe({ source: "b" }).subscribe(() => seen.push(picture(c)))
    http.reply(URL_A, json(doc(item("a"))))
    http.reply(URL_B, json(doc(item("x"))))
    await settle()
    expect(seen).toEqual([{ loaded: true, items: ["a", "x"], states: ["ok", "ok"], agree: true }])
  })

  it("an abort listener of the transport reads the whole state", async () => {
    const seen: unknown[] = []
    let c!: JsonConnector
    const inner = http.fetch
    c = connect({
      timeoutMs: 1_000,
      sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }],
      fetch: (input, init) => {
        init?.signal?.addEventListener("abort", () => seen.push(picture(c)))
        return inner(input, init)
      },
    })
    watch(c)
    await c.init()
    http.reply(URL_A, json(doc(item("a"))))
    await settle()
    await vi.advanceTimersByTimeAsync(1_000)
    await settle()
    expect(seen).toEqual([{ loaded: false, items: [], states: ["loading", "loading"], agree: true }])
    expect(picture(c)).toEqual({ loaded: true, items: ["a"], states: ["ok", "failed"], agree: true })
  })

  it("code after getItems and refresh resolve reads the whole state", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }] })
    watch(c)
    await c.init()
    const seen: unknown[] = []
    void c.getItems().then(() => seen.push(picture(c)))
    http.reply(URL_A, json(doc(item("a"))))
    http.reply(URL_B, json(doc(item("x"))))
    await settle()
    const done = c.refresh("b").then(() => seen.push(picture(c)))
    http.reply(URL_B, json(doc(item("y"))))
    await done
    expect(seen).toEqual([
      { loaded: true, items: ["a", "x"], states: ["ok", "ok"], agree: true },
      { loaded: true, items: ["a", "y"], states: ["ok", "ok"], agree: true },
    ])
  })
})

describe("broken loggers and other inputs (review #664, round 4)", () => {
  it.each(["warn", "error"] as const)("a console.%s that throws stops nothing: loaded, getters, the next request", async (method) => {
    const c = connect()
    const logger = vi.spyOn(console, method).mockImplementation(() => { throw new Error("logger down") })
    const rejections: unknown[] = []
    const onRejection = (reason: unknown) => rejections.push(reason)
    process.on("unhandledRejection", onRejection)
    try {
      if (method === "error") c.observe({}).subscribe(() => { throw new Error("subscriber bug") })
      const items = c.getItems()
      await c.init()
      http.reply(URL_A, method === "warn" ? { status: 503 } : json(doc(item("one"))))
      await expect(items).resolves.toBeDefined()
      await settle()
      expect(logger).toHaveBeenCalled()
      expect(c.observe({}).loaded).toBe(true)
      const next = c.refresh()
      http.reply(URL_A, json(doc(item("two"))))
      await next
      await settle()
      expect(c.observe({}).current.map((i) => i.id)).toEqual(["two"])
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(rejections).toEqual([])
    } finally {
      process.off("unhandledRejection", onRejection)
    }
  })

  it("a change from 0 to -0 is a change", async () => {
    const c = connect()
    await c.init()
    http.reply(URL_A, json({ format: "rls-items/1", items: [{ ...item("one"), data: { v: 0 } }] }))
    await settle()
    const before = (await c.getItem("one"))!
    const done = c.refresh()
    http.reply(URL_A, { status: 200, body: '{"format":"rls-items/1","items":[{"id":"one","type":"note","createdAt":"2026-11-19T00:00:00Z","createdBy":"lab","data":{"v":-0}}]}' })
    await done
    const after = (await c.getItem("one"))!
    expect(after).not.toBe(before)
    expect(Object.is(after.data.v, -0)).toBe(true)
  })

  it("refresh() before init() refuses, and nothing loads", async () => {
    const c = connect()
    await expect(c.refresh()).rejects.toThrow(/init\(\) first/)
    await settle()
    expect(http.requests).toHaveLength(0)
    expect(c.observe({}).loaded).toBe(false)
  })
})

describe("what the connector hands out cannot be changed (review #664, round 5)", () => {
  const writeAttempts = (list: unknown[]) => {
    expect(Object.isFrozen(list)).toBe(true)
    expect(() => { (list as unknown[]).push("x") }).toThrow(TypeError)
    expect(() => Object.defineProperty(list, "0", { get: () => "x" })).toThrow(TypeError)
  }

  it("every list: the first value, observe, observeRelatedItems, the status list and its entries, getItems, getRelatedItems", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A }] })
    const all = c.observe({})
    writeAttempts(all.current as unknown[])
    writeAttempts(c.observeSourceStatus().current)
    await c.init()
    http.reply(URL_A, json(doc(item("one"), { ...item("two"), relations: [{ predicate: "p", target: "item:one" }] })))
    await settle()
    writeAttempts(all.current as unknown[])
    writeAttempts(c.observe({ limit: 1 }).current as unknown[])
    writeAttempts(c.observeRelatedItems("one", "p", { direction: "to" }).current as unknown[])
    const status = c.observeSourceStatus().current
    writeAttempts(status)
    expect(Object.isFrozen(status[0])).toBe(true)
    writeAttempts(await c.getItems())
    writeAttempts(await c.getRelatedItems("one", "p", { direction: "to" }))
  })

  it("a getter set on a handed-out list cannot run inside a publication (Astra's sequence)", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A }] })
    await c.init()
    http.reply(URL_A, json(doc(item("v", "1"))))
    await settle()
    const list = c.observe({})
    list.subscribe(() => {})
    c.observeItem("v").subscribe(() => {})
    expect(() => Object.defineProperty(list.current, "0", { get: () => { void c.dispose(); return undefined } })).toThrow(TypeError)
    const done = c.refresh()
    http.reply(URL_A, json(doc(item("v", "2"))))
    await done
    await settle()
    expect(list.current[0].data.title).toBe("2")
  })
})

describe("nothing queued for after a publication runs after dispose (review #664, round 5)", () => {
  it("a collision warning that disposes keeps the next warnings from running; getters still settle", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }, { id: "c", url: "/data/c.json" }] })
    const warnings: unknown[] = []
    vi.mocked(console.warn).mockImplementation((message) => { warnings.push(message); void c.dispose() })
    await c.init()
    const items = c.getItems()
    http.reply(URL_A, json(doc(item("x"))))
    http.reply(URL_B, json(doc(item("x"))))
    http.reply("/data/c.json", json(doc(item("x"))))
    await expect(items).resolves.toBeDefined()
    await settle()
    expect(warnings).toHaveLength(1)
  })

  it("an observer that disposes and then throws does not reach console.error (review #664, round 6)", async () => {
    const c = connect()
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    await c.init()
    c.observe({}).subscribe(() => {
      void c.dispose()
      throw new Error("after dispose")
    })
    http.reply(URL_A, json(doc(item("x"))))
    await settle()
    expect(errors).not.toHaveBeenCalled()
  })

  it("an observer that disposes: no further warning, observer call or request; pending promises settle", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }] })
    const calls: string[] = []
    vi.mocked(console.warn).mockImplementation(() => { calls.push("warn") })
    await c.init()
    http.reply(URL_A, json(doc(item("x"))))
    await settle()
    const deferred = c.refresh("a")
    c.observeSourceStatus().subscribe(() => { calls.push("status"); void c.dispose() })
    c.observe({}).subscribe(() => calls.push("items"))
    const items = c.getItems()
    http.reply(URL_B, json(doc(item("x"))))
    await expect(items).resolves.toBeDefined()
    await expect(deferred).resolves.toBeUndefined()
    await settle()
    const requests = http.requests.length
    expect(calls.filter((call) => call !== "warn")).toEqual(["status"])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(http.requests).toHaveLength(requests)
  })
})

describe("a value that changes and changes back within one notification", () => {
  it("keeps the reference of what was told last; nothing is told (review: reference stability)", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }] })
    await c.init()
    const k = (type: string) => ({ ...item("k"), type, relations: [{ predicate: "p", target: "item:root" }] })
    // a shows k (another type); b's k waits for it.
    http.reply(URL_A, json(doc(item("root"), { ...item("k"), type: "other" })))
    http.reply(URL_B, json(doc(k("t"))))
    await settle()
    const list = c.observe({ type: "t" })
    const related = c.observeRelatedItems("root", "p", { direction: "to" })
    const calls: string[] = []
    list.subscribe(() => calls.push("list"))
    related.subscribe(() => calls.push("related"))
    await settle()
    const toldList = list.current
    const toldRelated = related.current
    expect(toldList).toEqual([])
    expect(toldRelated).toEqual([])
    // In one turn: a drops k, so b's k moves up (B); then b drops it (back to A).
    const both = Promise.all([c.refresh("a"), c.refresh("b")])
    http.reply(URL_A, json(doc(item("root"))))
    http.reply(URL_B, json(doc()))
    await both
    await settle()
    expect(calls).toEqual([])
    expect(list.current).toBe(toldList)
    expect(related.current).toBe(toldRelated)
  })
})

describe("what a subscriber saw belongs to its subscription (review #664, round 7)", () => {
  // a shows k (type "other"); b's k (type "t", pointing to root) waits, and c's k
  // (type "other") waits too. In one turn: a drops k, so b's k moves up (B) and
  // c's collision now names b, which warns; then b drops k and c's k moves up.
  // The list of type "t" and the relations to root go [] → [k] → [].
  async function threeSources(onWarn: () => void) {
    const c = connect({ sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }, { id: "c", url: "/data/c.json" }] })
    await c.init()
    const k = (source: string, type: string) => ({ ...item("k", source), type, relations: type === "t" ? [{ predicate: "p", target: "item:root" }] : undefined })
    http.reply(URL_A, json(doc(item("root"), k("a", "other"))))
    http.reply(URL_B, json(doc(k("b", "t"))))
    http.reply("/data/c.json", json(doc(k("c", "other"))))
    await settle()
    vi.mocked(console.warn).mockImplementation(onWarn)
    return {
      c,
      async turn() {
        const both = Promise.all([c.refresh("a"), c.refresh("b")])
        http.reply(URL_A, json(doc(item("root"))))
        http.reply(URL_B, json(doc()))
        await both
        await settle()
      },
    }
  }

  it("Astra's sequence: the first subscriber saw [] and stays silent; the second joined at [k] and learns the return to []", async () => {
    const first: unknown[] = []
    const second: unknown[] = []
    let joined: readonly Item[] | undefined
    let list!: ReturnType<JsonConnector["observe"]>
    const { c, turn } = await threeSources(() => {
      if (joined) return
      joined = list.current
      list.subscribe((v) => second.push(v))
    })
    list = c.observe({ type: "t" })
    list.subscribe((v) => first.push(v))
    const told = list.current
    expect(told).toEqual([])
    await turn()
    expect(joined?.map((i) => i.id)).toEqual(["k"])
    expect(first).toEqual([])
    expect(second).toEqual([[]])
    // The reference stays the one the first subscriber saw: for it nothing changed.
    expect(list.current).toBe(told)
    expect(second[0]).toBe(told)
  })

  it("joining during B: a relation view and a single view tell the joiner what follows", async () => {
    const relatedCalls: unknown[] = []
    const itemCalls: (Item | null)[] = []
    let related!: ReturnType<JsonConnector["observeRelatedItems"]>
    let single!: ReturnType<JsonConnector["observeItem"]>
    let joined = false
    const { c, turn } = await threeSources(() => {
      if (joined) return
      joined = true
      expect(related.current.map((i) => i._source)).toEqual(["b"])
      expect(single.current?._source).toBe("b")
      related.subscribe((v) => relatedCalls.push(v))
      single.subscribe((v) => itemCalls.push(v))
    })
    related = c.observeRelatedItems("root", "p", { direction: "to" })
    single = c.observeItem("k")
    related.subscribe(() => {})
    single.subscribe(() => {})
    await turn()
    expect(joined).toBe(true)
    expect(relatedCalls).toEqual([[]])
    expect(itemCalls.map((i) => i?._source)).toEqual(["c"])
  })
})

describe("init() never leaves a waiting getter without an end (issue #673)", () => {
  it("a fetch that throws at once: the getter ends, the source failed", async () => {
    const c = connect({ fetch: () => { throw new TypeError("no transport") } })
    const items = c.getItems()
    await c.init()
    await expect(items).resolves.toEqual([])
    expect(c.observeSourceStatus().current[0]).toMatchObject({ state: "failed", error: { kind: "network" } })
  })

  it("a page whose addEventListener throws: init resolves and the first picture comes", async () => {
    const page = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState })
    page.addEventListener = () => { throw new Error("no events here") }
    vi.stubGlobal("document", page)
    const c = connect({ sources: [{ id: "a", url: URL_A, intervalMs: 10_000 }] })
    const items = c.getItems()
    await expect(c.init()).resolves.toBeUndefined()
    http.reply(URL_A, json(doc(item("one"))))
    expect((await items).map((i) => i.id)).toEqual(["one"])
    // Without the listener the interval still runs.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(http.requests).toHaveLength(2)
  })

  it("a page whose visibilityState throws counts as visible: the interval keeps asking", async () => {
    const page = new EventTarget()
    Object.defineProperty(page, "visibilityState", { get() { throw new Error("no visibility") } })
    vi.stubGlobal("document", page)
    const c = connect({ sources: [{ id: "a", url: URL_A, intervalMs: 10_000 }] })
    const items = c.getItems()
    await c.init()
    http.reply(URL_A, json(doc(item("one"))))
    await items
    await vi.advanceTimersByTimeAsync(10_000)
    expect(http.requests).toHaveLength(2)
    page.dispatchEvent(new Event("visibilitychange"))
    await c.dispose()
  })
})

describe("watching the page cannot be set up (review #664, round 9)", () => {
  it("addEventListener throws and the page is hidden at the first tick: the interval runs without watching, once warned", async () => {
    const page = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState })
    page.addEventListener = () => { throw new Error("no events here") }
    vi.stubGlobal("document", page)
    const warnings: unknown[] = []
    vi.mocked(console.warn).mockImplementation((message) => { warnings.push(message) })
    const c = connect({ sources: [{ id: "a", url: URL_A, intervalMs: 10_000 }] })
    const items = c.getItems()
    await c.init()
    http.reply(URL_A, json(doc(item("one"))))
    await expect(items).resolves.toHaveLength(1)
    page.visibilityState = "hidden"
    await vi.advanceTimersByTimeAsync(10_000)
    expect(http.requests).toHaveLength(2)
    http.reply(URL_A, json(doc(item("one"))))
    await settle()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(http.requests).toHaveLength(3)
    expect(warnings.filter((w) => String(w).includes("visibility"))).toHaveLength(1)
  })

  it("reading the global document throws: init resolves, the getter ends, the interval runs, once warned", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "document")
    Object.defineProperty(globalThis, "document", { configurable: true, get() { throw new Error("no document") } })
    const warnings: unknown[] = []
    vi.mocked(console.warn).mockImplementation((message) => { warnings.push(message) })
    try {
      const c = connect({ sources: [{ id: "a", url: URL_A, intervalMs: 10_000 }] })
      const items = c.getItems()
      await expect(c.init()).resolves.toBeUndefined()
      http.reply(URL_A, json(doc(item("one"))))
      await expect(items).resolves.toHaveLength(1)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(http.requests).toHaveLength(2)
      expect(warnings.filter((w) => String(w).includes("visibility"))).toHaveLength(1)
      await c.dispose()
    } finally {
      if (descriptor) Object.defineProperty(globalThis, "document", descriptor)
      else delete (globalThis as { document?: unknown }).document
    }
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

  it("a source can have its own timeout, so a slow source holds the first picture back only that long", async () => {
    const c = connect({ timeoutMs: 15_000, sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B, timeoutMs: 2_000 }] })
    await c.init()
    http.reply(URL_A, json(doc(item("a1"))))
    await settle()
    const all = c.observe({})
    await vi.advanceTimersByTimeAsync(1_999)
    expect(all.loaded).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(all.loaded).toBe(true)
    expect(all.current.map((i) => i.id)).toEqual(["a1"])
    expect(c.observeSourceStatus().current[1]).toMatchObject({ state: "failed", error: { kind: "network", message: "no answer within 2000 ms" } })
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

  it("a 304 for a state that is no longer the held one loads again, without validators (review #664)", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }] })
    await c.init()
    http.reply(URL_A, json(doc(item("x"))))
    http.reply(URL_B, json(doc(item("b1")), { etag: '"v1"' }))
    await settle()
    await answered(c, json(doc(item("b1"), item("x")), { etag: '"v2"' }), "b", URL_B)
    // B asks with v1 while A frees x and B's v2 becomes the held state.
    const asking = c.refresh("b")
    const [sent] = http.requestsTo(URL_B, true)
    expect(sent.headers.get("if-none-match")).toBe('"v1"')
    await answered(c, json(doc()), "a")
    expect((await c.getItems()).map((i) => `${i._source}:${i.id}`)).toEqual(["b:b1", "b:x"])
    http.replyTo(sent, { status: 304 })
    await settle()
    const [again] = http.requestsTo(URL_B, true)
    expect(again).toBeDefined()
    expect(again.headers.has("if-none-match")).toBe(false)
    http.replyTo(again, json(doc(item("b1")), { etag: '"v1"' }))
    await asking
    await settle()
    expect((await c.getItems()).map((i) => `${i._source}:${i.id}`)).toEqual(["b:b1"])
    expect(c.observeSourceStatus().current[1]).toMatchObject({ state: "ok" })
  })

  it("a 304 when no validator was sent is an error and drops nothing (review #664)", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }] })
    await c.init()
    http.reply(URL_A, json(doc(item("x"))))
    http.reply(URL_B, json(doc(item("b1"))))
    await settle()
    await answered(c, json(doc(item("b1"), item("x"))), "b", URL_B)
    await answered(c, { status: 304 }, "b", URL_B)
    expect(http.requestsTo(URL_B)[2].headers.has("if-none-match")).toBe(false)
    expect(c.observeSourceStatus().current[1]).toMatchObject({ state: "stale", error: { kind: "http", httpStatus: 304 } })
    await answered(c, json(doc()), "a")
    expect((await c.getItems()).map((i) => `${i._source}:${i.id}`)).toEqual(["b:b1", "b:x"])
  })

  it("every request bypasses the HTTP cache and still carries the connector's own validators (review #664, round 9)", async () => {
    const c = connect({ sources: [{ id: "a", url: URL_A }, { id: "b", url: URL_B }] })
    await c.init()
    http.reply(URL_A, json(doc(item("x"))))
    http.reply(URL_B, json(doc(item("b1")), { etag: '"v1"' }))
    await settle()
    await answered(c, json(doc(item("b1"), item("x")), { etag: '"v2"' }), "b", URL_B)
    // b asks with v1; meanwhile a frees x, so b's v2 shows; the 304 then asks again without validators.
    const asking = c.refresh("b")
    const [sent] = http.requestsTo(URL_B, true)
    await answered(c, json(doc()), "a")
    http.replyTo(sent, { status: 304 })
    await settle()
    const [again] = http.requestsTo(URL_B, true)
    http.replyTo(again, json(doc(item("b1")), { etag: '"v1"' }))
    await asking
    expect(http.requests.map((r) => r.cache)).toEqual(http.requests.map(() => "no-store"))
    expect(sent.headers.get("if-none-match")).toBe('"v1"')
    expect(again.headers.has("if-none-match")).toBe(false)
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

describe("every order of requests, answers, timeouts and dispose, against the model", () => {
  /** A small seeded generator, so a failing walk can be replayed. */
  function random(seed: number) {
    let state = seed >>> 0
    return (n: number) => {
      state = (state * 1_664_525 + 1_013_904_223) >>> 0
      return state % n
    }
  }

  const IDS = ["a", "b", "c"]
  const urlOf = (id: string) => `/data/${id}.json`

  it("shows exactly what the model says after every answer that counts, tells every change once, and nothing after dispose", async () => {
    // How often each branch did something, over all seeds: each must be reached.
    const reached = new Map<string, number>()
    const hit = (branch: string) => reached.set(branch, (reached.get(branch) ?? 0) + 1)
    for (let seed = 1; seed <= 150; seed++) {
      http = new FakeHttp()
      const pick = random(seed)
      const model = new Model(IDS)
      const c = connect({ timeoutMs: 1_000, sources: IDS.map((id) => ({ id, url: urlOf(id) })) })
      const all = c.observe({})
      const show = () => `${all.loaded}|${all.current.map((i) => `${i._source}:${i.id}`).join(",")}`
      // What the subscriber saw last; it starts with what it read before subscribing.
      const told: string[] = [show()]
      all.subscribe((v) => told.push(`${all.loaded}|${v.map((i) => `${i._source}:${i.id}`).join(",")}`))
      await c.init()
      const sourceOf = (url: string) => IDS.find((id) => urlOf(id) === url)!
      // Answers whose body is held back: opening the gate lets them count.
      const held = new Map<(typeof http.requests)[number], { open: () => void; d: { ref: string; ids: string[] } }>()
      // A request lives until it is answered, or, with its body held, until the body arrives.
      const live = () => http.requests.filter((r) => !r.signal?.aborted && (!r.answered || held.has(r)))
      let disposed: { show: string; told: number; requests: number } | null = null
      // Subscribers that join at any point, also between answers whose
      // notifications are not out yet: each must end at what the model says.
      const joiners: { last: string }[] = []
      let n = 0
      const expectModel = (where: string) => {
        if (disposed) {
          hit("check after dispose")
          expect(show(), where).toBe(disposed.show)
          expect(told.length, where).toBe(disposed.told)
          expect(http.requests.length, where).toBe(disposed.requests)
          return
        }
        const expected = `${model.loaded}|${model.items().join(",")}`
        expect(show(), where).toBe(expected)
        joiners.forEach((joiner, i) => expect(joiner.last, `${where}: joiner ${i}`).toBe(expected))
        expect(told[told.length - 1], `${where}: last notification`).toBe(expected)
        expect(c.observeSourceStatus().current.map((st) => st.state), where).toEqual(model.states())
      }

      for (let step = 0; step < 40; step++) {
        const where = `seed ${seed}, step ${step}`
        // Every third seed disposes at a fixed step and goes on acting and checking.
        if (seed % 3 === 0 && step === 25) {
          await settle()
          await c.dispose()
          disposed = { show: show(), told: told.length, requests: http.requests.length }
          hit("dispose")
        }
        switch (pick(8)) {
          case 0:
            void c.refresh(IDS[pick(IDS.length)])
            hit("refresh")
            break
          case 1: {
            // A document arrives, its body held back.
            const open = live().filter((r) => !held.has(r))
            if (open.length === 0) break
            const request = open[pick(open.length)]
            const source = sourceOf(request.url)
            const ids = new Set([`${source}${pick(2)}`])
            for (let k = pick(3); k > 0; k--) ids.add(`p${pick(4)}`)
            let release = () => {}
            const gate = new Promise<void>((resolve) => { release = resolve })
            const d = { ref: String(n++), ids: [...ids] }
            http.replyTo(request, { ...json(doc(...d.ids.map((id) => item(id)))), bodyGate: gate })
            held.set(request, { open: release, d })
            hit("document arrives, body held")
            break
          }
          case 2: {
            // A held body arrives; the answer counts if its request still lives.
            const waiting = [...held.keys()]
            if (waiting.length === 0) break
            const request = waiting[pick(waiting.length)]
            const { open, d } = held.get(request)!
            held.delete(request)
            const counts = !request.signal?.aborted
            open()
            await settle()
            if (counts && !disposed) model.deliver(sourceOf(request.url), d)
            hit(counts ? "body arrives and counts" : "body arrives too late")
            expectModel(where)
            break
          }
          case 3: {
            // A fast error overtakes held bodies.
            const open = live().filter((r) => !held.has(r))
            if (open.length === 0) break
            const request = open[pick(open.length)]
            if (pick(2) === 0) http.replyTo(request, { status: 503 })
            else http.replyTo(request, new TypeError("offline"))
            await settle()
            if (!disposed) model.fail(sourceOf(request.url))
            hit("fast error")
            expectModel(where)
            break
          }
          case 4: {
            // Microtasks run only partly.
            for (let k = pick(8); k > 0; k--) await Promise.resolve()
            hit("microtasks half-run")
            break
          }
          case 5: {
            await settle()
            const timingOut = live()
            await vi.advanceTimersByTimeAsync(1_000)
            await settle()
            if (!disposed) for (const r of timingOut) model.fail(sourceOf(r.url))
            hit(timingOut.length > 0 ? "timeout ends requests" : "timeout with nothing open")
            expectModel(where)
            break
          }
          case 6: {
            await settle()
            hit("quiet check")
            expectModel(where)
            break
          }
          case 7: {
            if (disposed) break
            const joiner = { last: show() }
            all.subscribe((v) => { joiner.last = `${all.loaded}|${v.map((i) => `${i._source}:${i.id}`).join(",")}` })
            joiners.push(joiner)
            hit("subscriber joins")
            break
          }
        }
        const owned = IDS.map((id) => live().filter((r) => r.url === urlOf(id)).length)
        expect(Math.max(...owned), `${where}: two requests of one source`).toBeLessThanOrEqual(1)
      }
      for (let i = 1; i < told.length; i++) expect(told[i], `seed ${seed}: told without a change`).not.toBe(told[i - 1])
      if (model.loaded) hit("first picture drawn")
      if (model.states().includes("stale")) hit("ends with a stale source")
      await c.dispose()
    }
    for (const branch of [
      "refresh", "document arrives, body held", "body arrives and counts", "body arrives too late", "fast error",
      "microtasks half-run", "timeout ends requests", "timeout with nothing open", "quiet check", "dispose",
      "check after dispose", "first picture drawn", "ends with a stale source", "subscriber joins",
    ]) {
      expect(reached.get(branch) ?? 0, branch).toBeGreaterThan(0)
    }
  })
})
