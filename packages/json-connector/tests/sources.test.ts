import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Item } from "@real-life/data-interface"
import { JsonConnector } from "../src/json-connector"
import type { JsonSource } from "../src/document"
import { FakeHttp, json, settle } from "./fake-http"

function item(id: string, data: Record<string, unknown> = {}): Item {
  return { id, type: "note", createdAt: "2026-11-19T00:00:00Z", createdBy: "lab", data: { title: id, ...data } }
}

function doc(ids: string[], users: unknown[] = []) {
  return { format: "rls-items/1", items: ids.map((id) => item(id)), users }
}

const url = (id: string) => `/data/${id}.json`

let http: FakeHttp
let connector: JsonConnector | undefined

function connect(sources: (Partial<JsonSource> & { id: string })[]) {
  connector = new JsonConnector({ sources: sources.map((s) => ({ url: url(s.id), ...s })), fetch: http.fetch })
  return connector
}

/** What a reader sees: every item with its source, and every status without its time. */
function picture(c: JsonConnector) {
  return {
    items: c.observe({}).current.map((i) => `${i._source}:${i.id}`),
    status: c.observeSourceStatus().current.map(({ id, state, error }) => ({ id, state, error })),
  }
}

beforeEach(() => {
  http = new FakeHttp()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(async () => {
  await connector?.dispose()
  vi.restoreAllMocks()
})

describe("several sources form one space", () => {
  it("in the order of the configuration, whatever order the answers come in", async () => {
    const c = connect([{ id: "a" }, { id: "b" }])
    await c.init()
    http.reply(url("b"), json(doc(["b1", "b2"])))
    await settle()
    http.reply(url("a"), json(doc(["a1"])))
    await settle()
    expect(picture(c).items).toEqual(["a:a1", "b:b1", "b:b2"])
  })

  it("a query for one source is loaded once that source answered, without waiting for the others", async () => {
    const c = connect([{ id: "a" }, { id: "b" }])
    await c.init()
    const onlyA = c.observe({ source: "a" })
    const all = c.observe({})
    http.reply(url("a"), json(doc(["a1"])))
    await settle()
    expect(onlyA.loaded).toBe(true)
    expect(onlyA.current.map((i) => i.id)).toEqual(["a1"])
    expect(all.loaded).toBe(false)
    await expect(c.getItems({ source: "a" })).resolves.toHaveLength(1)
  })

  it("a source that fails does not hide the others once its first attempt ended", async () => {
    const c = connect([{ id: "a" }, { id: "b" }, { id: "rooms" }])
    await c.init()
    const all = c.observe({})
    http.reply(url("a"), json(doc(["a1"])))
    http.reply(url("b"), json(doc(["b1"])))
    http.reply(url("rooms"), { status: 502 })
    await settle()
    expect(all.loaded).toBe(true)
    expect(all.current.map((i) => i.id)).toEqual(["a1", "b1"])
    expect(c.observeSourceStatus().current.map((s) => s.state)).toEqual(["ok", "ok", "failed"])
  })

  it("refresh(id) loads only that source and refuses an unknown one", async () => {
    const c = connect([{ id: "a" }, { id: "b" }])
    await c.init()
    http.reply(url("a"), json(doc([])))
    http.reply(url("b"), json(doc([])))
    await settle()
    const done = c.refresh("b")
    expect(http.requestsTo(url("a"))).toHaveLength(1)
    expect(http.requestsTo(url("b"))).toHaveLength(2)
    http.reply(url("b"), json(doc(["b1"])))
    await done
    await expect(c.refresh("nope")).rejects.toThrow(/unknown source/)
  })
})

describe("transform", () => {
  const rooms = { format: "rooms/2", rooms: [{ slug: "kitchen", name: "Kitchen" }] }
  const toItems = (raw: unknown) => ({
    format: "rls-items/1",
    items: (raw as typeof rooms).rooms.map((r) => ({ ...item(`room:${r.slug}`), data: { title: r.name } })),
  })

  it("maps the source's own form, and the result is checked like a document from the wire", async () => {
    http.serve(url("rooms"), json(rooms))
    const c = connect([{ id: "rooms", transform: toItems }])
    await c.init()
    expect((await c.getItems()).map((i) => [i.id, i.data.title, i._source])).toEqual([["room:kitchen", "Kitchen", "rooms"]])
  })

  it("a transform that throws is an error of this source", async () => {
    http.serve(url("rooms"), json({ unexpected: true }))
    const c = connect([{ id: "rooms", transform: toItems }])
    await c.init()
    await c.getItems()
    expect(c.observeSourceStatus().current[0]).toMatchObject({ state: "failed", error: { kind: "transform" } })
  })

  it("a transform result that breaks the format is rejected like any document", async () => {
    http.serve(url("rooms"), json(rooms))
    const c = connect([{ id: "rooms", transform: () => ({ format: "rls-items/1", items: [{ id: "x" }] }) }])
    await c.init()
    await c.getItems()
    expect(c.observeSourceStatus().current[0]).toMatchObject({ state: "failed", error: { kind: "item", itemId: "x" } })
  })

  it("the state does not follow an object the transform keeps and changes later", async () => {
    http.serve(url("rooms"), json(rooms))
    const kept = { format: "rls-items/1", items: [item("one")] }
    const c = connect([{ id: "rooms", transform: () => kept }])
    await c.init()
    await c.getItems()
    kept.items[0].data.title = "changed"
    kept.items.push(item("two"))
    expect((await c.getItems()).map((i) => [i.id, i.data.title])).toEqual([["one", "one"]])
  })
})

describe("collisions", () => {
  it("first load: the earlier source in the configuration keeps the id, in both arrival orders", async () => {
    const pictures = []
    for (const order of [["a", "b"], ["b", "a"]]) {
      http = new FakeHttp()
      const c = connect([{ id: "a" }, { id: "b" }])
      await c.init()
      const answers: Record<string, ReturnType<typeof json>> = { a: json(doc(["x", "a1"])), b: json(doc(["x", "b1"])) }
      for (const id of order) {
        http.reply(url(id), answers[id])
        await settle()
      }
      pictures.push(picture(c))
      await c.dispose()
    }
    expect(pictures[0]).toEqual(pictures[1])
    expect(pictures[0].items).toEqual(["a:x", "a:a1"])
    expect(pictures[0].status[1]).toMatchObject({ id: "b", state: "failed", error: { kind: "collision", itemId: "x", otherSource: "a" } })
  })

  it("first load: every arrival order of three sources gives the same picture", async () => {
    const documents: Record<string, string[]> = { a: ["x"], b: ["x", "y"], c: ["y"] }
    const orders = permutations(["a", "b", "c"])
    const pictures = []
    for (const order of orders) {
      http = new FakeHttp()
      const c = connect([{ id: "a" }, { id: "b" }, { id: "c" }])
      await c.init()
      for (const id of order) {
        http.reply(url(id), json(doc(documents[id])))
        await settle()
      }
      pictures.push({ order: order.join(""), ...picture(c) })
      await c.dispose()
    }
    for (const p of pictures) {
      expect({ ...p, order: undefined }).toEqual({ ...pictures[0], order: undefined })
    }
    expect(pictures[0].items).toEqual(["a:x", "c:y"])
    expect(pictures[0].status.map((s) => s.state)).toEqual(["ok", "failed", "ok"])
  })

  async function loadedAB(a: string[], b: string[]) {
    const c = connect([{ id: "a" }, { id: "b" }])
    await c.init()
    http.reply(url("a"), json(doc(a)))
    http.reply(url("b"), json(doc(b)))
    await settle()
    return c
  }

  it("later: a source that brings an id another source holds is rejected as a whole and keeps its last state", async () => {
    const c = await loadedAB(["x"], ["b1"])
    const b1 = (await c.getItem("b1"))!
    const done = c.refresh("b")
    http.reply(url("b"), json(doc(["b1", "x"])))
    await done
    await settle()
    expect(picture(c).items).toEqual(["a:x", "b:b1"])
    expect(await c.getItem("b1")).toBe(b1)
    expect(c.observeSourceStatus().current[1]).toMatchObject({ state: "stale", error: { kind: "collision", itemId: "x", otherSource: "a" } })
  })

  it("later: an earlier source does not take an id over from a later one", async () => {
    const c = await loadedAB(["a1"], ["x"])
    const done = c.refresh("a")
    http.reply(url("a"), json(doc(["a1", "x"])))
    await done
    await settle()
    expect(picture(c).items).toEqual(["a:a1", "b:x"])
    expect(c.observeSourceStatus().current[0]).toMatchObject({ state: "stale", error: { kind: "collision", itemId: "x", otherSource: "b" } })
  })

  it("a rejected document applies once the conflict is gone, without asking its source again", async () => {
    const c = await loadedAB(["x"], ["b1"])
    let done = c.refresh("b")
    http.reply(url("b"), json(doc(["b1", "x"])))
    await done
    const before = http.requestsTo(url("b")).length
    done = c.refresh("a")
    http.reply(url("a"), json(doc(["a2"])))
    await done
    await settle()
    expect(http.requestsTo(url("b"))).toHaveLength(before)
    expect(picture(c).items).toEqual(["a:a2", "b:b1", "b:x"])
    expect(c.observeSourceStatus().current.map((s) => [s.state, s.error])).toEqual([["ok", undefined], ["ok", undefined]])
  })

  it("a failed attempt does not drop the waiting document; a newer document replaces it", async () => {
    const c = await loadedAB(["x"], ["b1"])
    let done = c.refresh("b")
    http.reply(url("b"), json(doc(["b1", "x"])))
    await done
    done = c.refresh("b")
    http.reply(url("b"), new TypeError("offline"))
    await done
    done = c.refresh("a")
    http.reply(url("a"), json(doc(["a2"])))
    await done
    await settle()
    expect(picture(c).items).toEqual(["a:a2", "b:b1", "b:x"])

    done = c.refresh("a")
    http.reply(url("a"), json(doc(["a2", "y"])))
    await done
    done = c.refresh("b")
    http.reply(url("b"), json(doc(["b1", "y"])))
    await done
    done = c.refresh("b")
    http.reply(url("b"), json(doc(["b3"])))
    await done
    await settle()
    expect(picture(c).items).toEqual(["a:a2", "a:y", "b:b3"])
    expect(c.observeSourceStatus().current[1].state).toBe("ok")
  })

  it("a source displaced on first load keeps its newest document waiting, not an older one", async () => {
    const c = connect([{ id: "a" }, { id: "b" }, { id: "c" }])
    await c.init()
    http.reply(url("b"), json(doc(["b1"])))
    http.reply(url("c"), json(doc(["c1"])))
    await settle()
    let done = c.refresh("b")
    http.reply(url("b"), json(doc(["b1", "c1"])))
    await done
    http.reply(url("a"), json(doc(["b1"])))
    await settle()
    expect(picture(c).items).toEqual(["a:b1", "c:c1"])

    done = c.refresh("a")
    http.reply(url("a"), json(doc(["a1"])))
    await done
    await settle()
    expect(picture(c).items).toEqual(["a:a1", "c:c1"])
    expect(c.observeSourceStatus().current[1]).toMatchObject({ state: "failed", error: { kind: "collision", itemId: "c1", otherSource: "c" } })
  })

  it("the same user in two sources is fine; with different content it is a collision", async () => {
    const lab = { id: "lab", displayName: "RealLife Lab" }
    const c = connect([{ id: "a" }, { id: "b" }])
    await c.init()
    http.reply(url("a"), json(doc(["a1"], [lab])))
    http.reply(url("b"), json(doc(["b1"], [{ ...lab }])))
    await settle()
    expect(c.observeSourceStatus().current.map((s) => s.state)).toEqual(["ok", "ok"])

    const done = c.refresh("b")
    http.reply(url("b"), json(doc(["b1", "b2"], [{ id: "lab", displayName: "Someone else" }])))
    await done
    expect(await c.getUser("lab")).toEqual(lab)
    expect(picture(c).items).toEqual(["a:a1", "b:b1"])
    expect(c.observeSourceStatus().current[1]).toMatchObject({ state: "stale", error: { kind: "collision", itemId: "lab", otherSource: "a" } })
  })
})

function permutations<T>(values: T[]): T[][] {
  if (values.length <= 1) return [values]
  return values.flatMap((value, i) => permutations([...values.slice(0, i), ...values.slice(i + 1)]).map((rest) => [value, ...rest]))
}
