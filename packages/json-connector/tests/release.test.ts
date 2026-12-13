import { afterEach, describe, expect, it, vi } from "vitest"
import type { Item, ItemFilter } from "@real-life/data-interface"

// Count how often the connector evaluates a filter: the measurable trace of
// an observable it still keeps up to date.
vi.mock("@real-life/data-interface", async (importOriginal) => {
  const original = await importOriginal<typeof import("@real-life/data-interface")>()
  return { ...original, matchesFilter: vi.fn(original.matchesFilter) }
})

const { matchesFilter } = await import("@real-life/data-interface")
const { JsonConnector } = await import("../src/json-connector")
const { FakeHttp, json, settle } = await import("./fake-http")

const URL_A = "/data/a.json"
const PROBE = "probe-user"

function doc(ids: string[]) {
  const items: Item[] = ids.map((id) => ({ id, type: "note", createdAt: "2026-11-19T00:00:00Z", createdBy: PROBE, data: {} }))
  return { format: "rls-items/1", items }
}

function probeEvaluations(): number {
  return vi.mocked(matchesFilter).mock.calls.filter(([, filter]) => (filter as ItemFilter).createdBy === PROBE).length
}

let connector: InstanceType<typeof JsonConnector> | undefined
afterEach(async () => {
  await connector?.dispose()
})

describe("observers that unsubscribe are released (changing map boxes)", () => {
  it("a released observable is no longer kept up to date, and is current again on its next read or subscription", async () => {
    const http = new FakeHttp()
    connector = new JsonConnector({ sources: [{ id: "a", url: URL_A }], fetch: http.fetch })
    await connector.init()
    http.reply(URL_A, json(doc(["one"])))
    await settle()

    const box = connector.observe({ createdBy: PROBE })
    const seen: number[] = []
    const stop = box.subscribe((value) => seen.push(value.length))

    let done = connector.refresh()
    http.reply(URL_A, json(doc(["one", "two"])))
    await done
    await settle()
    expect(seen).toEqual([2])

    stop()
    const before = probeEvaluations()
    done = connector.refresh()
    http.reply(URL_A, json(doc(["one", "two", "three"])))
    await done
    await settle()
    expect(probeEvaluations()).toBe(before)
    expect(seen).toEqual([2])

    expect(box.current.map((i) => i.id)).toEqual(["one", "three", "two"])
    box.subscribe((value) => seen.push(value.length))
    done = connector.refresh()
    http.reply(URL_A, json(doc(["four"])))
    await done
    await settle()
    expect(seen).toEqual([2, 1])
  })

  it("a subscriber starts from what current shows when it joins, and is told only what changes after that (review #664, round 7)", async () => {
    const http = new FakeHttp()
    connector = new JsonConnector({ sources: [{ id: "a", url: URL_A }], fetch: http.fetch })
    await connector.init()
    const box = connector.observe({ createdBy: PROBE })
    expect(box.current).toEqual([])
    http.reply(URL_A, json(doc(["one"])))
    await settle()
    const seen: number[] = []
    box.subscribe((value) => seen.push(value.length))
    expect(box.current.map((i) => i.id)).toEqual(["one"])
    await settle()
    expect(seen).toEqual([])
    const done = connector.refresh()
    http.reply(URL_A, json(doc(["one", "two"])))
    await done
    await settle()
    expect(seen).toEqual([2])
  })

  it("an active query is shared: the same filter gives the same observable while someone subscribes (review #664)", async () => {
    const http = new FakeHttp()
    connector = new JsonConnector({ sources: [{ id: "a", url: URL_A }], fetch: http.fetch })
    await connector.init()
    const c = connector
    const pairs: [() => unknown, string][] = [
      [() => c.observe({ createdBy: PROBE, limit: 3 }), "observe"],
      [() => c.observeItem("one"), "observeItem"],
      [() => c.observeRelatedItems("one", "advances", { direction: "to" }), "observeRelatedItems"],
      [() => c.observeSourceStatus(), "observeSourceStatus"],
    ]
    for (const [make, name] of pairs) {
      const first = make() as { subscribe(cb: () => void): () => void }
      const stop = first.subscribe(() => {})
      expect(make(), name).toBe(first)
      stop()
      expect(make(), `${name} after release`).not.toBe(first)
    }
  })

  it("handles taken before the first subscription stay shared while any subscription lives (review #664, round 2)", async () => {
    const http = new FakeHttp()
    connector = new JsonConnector({ sources: [{ id: "a", url: URL_A }], fetch: http.fetch })
    await connector.init()
    const filter = { createdBy: PROBE }
    const first = connector.observe(filter)
    const second = connector.observe(filter)
    const stopFirst = first.subscribe(() => {})
    const stopSecond = second.subscribe(() => {})
    stopFirst()
    expect(connector.observe(filter)).toBe(second)
    stopSecond()
    expect(connector.observe(filter)).not.toBe(second)
  })

  it("the same query in another field order is the same query (review #664, round 2)", async () => {
    const http = new FakeHttp()
    connector = new JsonConnector({ sources: [{ id: "a", url: URL_A }], fetch: http.fetch })
    await connector.init()
    const one = connector.observe({ limit: 1, createdBy: PROBE, hasTag: ["a", "b"] })
    const stop = one.subscribe(() => {})
    expect(connector.observe({ hasTag: ["b", "a"], createdBy: PROBE, limit: 1 })).toBe(one)
    stop()
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, 0])("limit %s: observe and getItems agree, as with applyPagination of data-interface (review #664, round 2)", async (limit) => {
    const http = new FakeHttp()
    connector = new JsonConnector({ sources: [{ id: "a", url: URL_A }], fetch: http.fetch })
    await connector.init()
    http.reply(URL_A, json(doc(["one", "two", "three"])))
    await settle()
    // A finite query with the same key shape is active first: it must not answer for this one.
    const other = connector.observe({ createdBy: PROBE, limit: 2 })
    const stop = other.subscribe(() => {})
    const observed = connector.observe({ createdBy: PROBE, limit }).current.map((i) => i.id)
    const fetched = (await connector.getItems({ createdBy: PROBE, limit })).map((i) => i.id)
    expect(observed).toEqual(fetched)
    const active = connector.observe({ createdBy: PROBE, limit: Number.NaN })
    const stopNaN = active.subscribe(() => {})
    expect(connector.observe({ createdBy: PROBE, limit: Number.POSITIVE_INFINITY })).not.toBe(active)
    stopNaN()
    stop()
  })
})
