import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Item } from "@real-life/data-interface"
import { JsonConnector } from "../src/json-connector"
import type { JsonSource } from "../src/document"
import { FakeHttp, json, settle } from "./fake-http"
import { Model } from "./model"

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

  it("nothing shows and nothing is loaded until every source ended its first attempt (review #664, round 2)", async () => {
    const c = connect([{ id: "a" }, { id: "b" }])
    await c.init()
    const onlyA = c.observe({ source: "a" })
    const all = c.observe({})
    http.reply(url("a"), json(doc(["a1"])))
    await settle()
    expect([onlyA.loaded, all.loaded]).toEqual([false, false])
    expect(onlyA.current).toEqual([])
    const pending = c.getItems({ source: "a" })
    http.reply(url("b"), json(doc(["b1"])))
    await expect(pending).resolves.toHaveLength(1)
    expect([onlyA.loaded, all.loaded]).toEqual([true, true])
    expect(all.current.map((i) => i.id)).toEqual(["a1", "b1"])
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

  it("a refresh during the first load waits for the first picture; the first picture comes from the first answers only (review #664, round 2)", async () => {
    for (const bFirst of [true, false]) {
      http = new FakeHttp()
      const c = connect([{ id: "a" }, { id: "b" }, { id: "c" }])
      await c.init()
      http.reply(url("a"), json(doc(["a"])))
      await settle()
      const again = c.refresh("a")
      if (bFirst) http.reply(url("b"), json(doc(["x"])))
      await settle()
      // The second request of A starts only after the first picture.
      expect(http.requestsTo(url("a"))).toHaveLength(1)
      if (!bFirst) http.reply(url("b"), json(doc(["x"])))
      http.reply(url("c"), json(doc([])))
      await settle()
      expect(picture(c).items).toEqual(["a:a", "b:x"])
      expect(http.requestsTo(url("a"))).toHaveLength(2)
      http.reply(url("a"), json(doc(["x"])))
      await again
      await settle()
      expect(picture(c).items, `B first: ${bFirst}`).toEqual(["a:a", "b:x"])
      expect(c.observeSourceStatus().current[0]).toMatchObject({ state: "stale", error: { kind: "collision", itemId: "x", otherSource: "b" } })
      await c.dispose()
    }
  })

  it("P, A, B: the first picture is the same in every arrival order, and afterwards whoever shows an id keeps it (review #664, round 2)", async () => {
    const documents: Record<string, string[]> = { p: ["a"], a: ["x", "a"], b: ["x", "b"] }
    for (const order of permutations(["p", "a", "b"])) {
      http = new FakeHttp()
      const c = connect([{ id: "p" }, { id: "a" }, { id: "b" }])
      await c.init()
      for (const id of order) http.reply(url(id), json(doc(documents[id])))
      await settle()
      expect(picture(c).items, order.join("")).toEqual(["p:a", "b:x", "b:b"])
      expect(picture(c).status.map((st) => st.state), order.join("")).toEqual(["ok", "failed", "ok"])
      const done = c.refresh("p")
      http.reply(url("p"), json(doc([])))
      await done
      await settle()
      expect(picture(c).items, order.join("")).toEqual(["b:x", "b:b"])
      await c.dispose()
    }
  })

  it("a first answer that waits is replaced by the newer document of its source (the b1 sequence under the first-load rule)", async () => {
    const c = connect([{ id: "a" }, { id: "b" }, { id: "c" }])
    await c.init()
    http.reply(url("b"), json(doc(["b1"])))
    http.reply(url("c"), json(doc(["c1"])))
    await settle()
    const changing = c.refresh("b")
    http.reply(url("a"), json(doc(["b1"])))
    await settle()
    expect(picture(c).items).toEqual(["a:b1", "c:c1"])
    http.reply(url("b"), json(doc(["b1", "c1"])))
    await changing
    let done = c.refresh("a")
    http.reply(url("a"), json(doc(["a1"])))
    await done
    await settle()
    // B never showed b1; its current document claims c1, which C shows.
    expect(picture(c).items).toEqual(["a:a1", "c:c1"])
    expect(c.observeSourceStatus().current[1]).toMatchObject({ state: "failed", error: { kind: "collision", itemId: "c1", otherSource: "c" } })
    done = c.refresh("c")
    http.reply(url("c"), json(doc(["c2"])))
    await done
    await settle()
    expect(picture(c).items).toEqual(["a:a1", "b:b1", "b:c1", "c:c2"])
  })

  it("after the first load a source keeps what it shows: b1 stays while its newer document waits, then follows", async () => {
    const c = connect([{ id: "a" }, { id: "b" }, { id: "c" }])
    await c.init()
    http.reply(url("a"), json(doc(["a0"])))
    http.reply(url("b"), json(doc(["b1"])))
    http.reply(url("c"), json(doc(["c1"])))
    await settle()
    let done = c.refresh("b")
    http.reply(url("b"), json(doc(["b1", "c1"])))
    await done
    done = c.refresh("a")
    http.reply(url("a"), json(doc(["b1"])))
    await done
    await settle()
    expect(picture(c).items).toEqual(["a:a0", "b:b1", "c:c1"])
    expect(picture(c).status.map((st) => st.state)).toEqual(["stale", "stale", "ok"])
    done = c.refresh("c")
    http.reply(url("c"), json(doc(["c2"])))
    await done
    await settle()
    expect(picture(c).items).toEqual(["a:a0", "b:b1", "b:c1", "c:c2"])
  })

  it("first load with chained conflicts of four sources: the same picture in all 24 arrival orders (review #664)", async () => {
    const documents: Record<string, string[]> = { a: ["x"], b: ["x", "y"], c: ["y", "z"], d: ["z"] }
    const seen = new Set<string>()
    for (const order of permutations(["a", "b", "c", "d"])) {
      http = new FakeHttp()
      const c = connect([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }])
      await c.init()
      for (const id of order) {
        http.reply(url(id), json(doc(documents[id])))
        await settle()
      }
      const p = picture(c)
      seen.add(JSON.stringify(p))
      expect(p.items, order.join("")).toEqual(["a:x", "c:y", "c:z"])
      expect(p.status.map((s) => s.state), order.join("")).toEqual(["ok", "failed", "ok", "failed"])
      await c.dispose()
    }
    expect(seen.size).toBe(1)
  })

  it("first load with generated conflict patterns: every arrival order gives the picture of the model", async () => {
    const ids = ["a", "b", "c", "d"]
    const pick = random(11)
    for (let pattern = 0; pattern < 25; pattern++) {
      const documents: Record<string, string[]> = {}
      for (const id of ids) {
        const own = new Set([`${id}0`])
        for (let k = pick(3); k > 0; k--) own.add(`p${pick(4)}`)
        documents[id] = [...own]
      }
      const model = new Model(ids)
      for (const id of ids) model.deliver(id, { ref: id, ids: documents[id] })
      for (const order of permutations(ids)) {
        http = new FakeHttp()
        const c = connect(ids.map((id) => ({ id })))
        await c.init()
        for (const id of order) http.reply(url(id), json(doc(documents[id])))
        await settle()
        const p = picture(c)
        const where = `${JSON.stringify(documents)} in order ${order.join("")}`
        expect(p.items, where).toEqual(model.items())
        expect(p.status.map((s) => s.state), where).toEqual(model.states())
        await c.dispose()
      }
    }
  })

  it("after the first load, generated changes give the picture of the model", async () => {
    const ids = ["a", "b", "c", "d"]
    const pick = random(5)
    for (let run = 0; run < 40; run++) {
      http = new FakeHttp()
      const model = new Model(ids)
      const c = connect(ids.map((id) => ({ id })))
      await c.init()
      let n = 0
      const next = (id: string) => {
        const own = new Set([`${id}${pick(3)}`])
        for (let k = pick(3); k > 0; k--) own.add(`p${pick(5)}`)
        return { ref: String(n++), ids: [...own] }
      }
      for (const id of ids) {
        const d = next(id)
        http.reply(url(id), json(doc(d.ids)))
        model.deliver(id, d)
      }
      await settle()
      for (let step = 0; step < 8; step++) {
        const id = ids[pick(ids.length)]
        const d = next(id)
        const done = c.refresh(id)
        http.reply(url(id), json(doc(d.ids)))
        await done
        await settle()
        model.deliver(id, d)
        const p = picture(c)
        expect(p.items, `run ${run} step ${step}`).toEqual(model.items())
        expect(p.status.map((s) => s.state), `run ${run} step ${step}`).toEqual(model.states())
      }
      await c.dispose()
    }
  })

  it("error precedence: a failed transport after a waiting document reports the transport error; the document keeps waiting", async () => {
    const c = await loadedAB(["x"], ["b1"])
    let done = c.refresh("b")
    http.reply(url("b"), json(doc(["b1", "x"])))
    await done
    expect(c.observeSourceStatus().current[1].error).toMatchObject({ kind: "collision" })
    done = c.refresh("b")
    http.reply(url("b"), new TypeError("offline"))
    await done
    expect(c.observeSourceStatus().current[1]).toMatchObject({ state: "stale", error: { kind: "network" } })
    done = c.refresh("a")
    http.reply(url("a"), json(doc([])))
    await done
    await settle()
    expect(picture(c).items).toEqual(["b:b1", "b:x"])
  })

  it("an unchanged shown item keeps its object after a different document waited (review #664, round 3)", async () => {
    const c = await loadedAB(["a"], ["x"])
    const before = (await c.getItem("a"))!
    const calls: unknown[] = []
    c.observeItem("a").subscribe((v) => calls.push(v))
    c.observe({}).subscribe((v) => calls.push(v))
    let done = c.refresh("a")
    http.reply(url("a"), json({ format: "rls-items/1", items: [item("a", { v: 2 }), item("x")] }))
    await done
    done = c.refresh("a")
    http.reply(url("a"), json(doc(["a"])))
    await done
    await settle()
    expect(await c.getItem("a")).toBe(before)
    expect(calls).toEqual([])
  })

  it("an item that moves up with its waiting document keeps the object it already showed", async () => {
    const c = await loadedAB(["a"], ["x"])
    const before = (await c.getItem("a"))!
    const calls: unknown[] = []
    c.observeItem("a").subscribe((v) => calls.push(v))
    let done = c.refresh("a")
    http.reply(url("a"), json(doc(["a", "x"])))
    await done
    done = c.refresh("b")
    http.reply(url("b"), json(doc([])))
    await done
    await settle()
    expect((await c.getItems()).map((i) => `${i._source}:${i.id}`)).toEqual(["a:a", "a:x"])
    expect(await c.getItem("a")).toBe(before)
    expect(calls).toEqual([])
  })

  it("an unchanged user keeps its object, also after a different document waited", async () => {
    const lab = { id: "lab", displayName: "RealLife Lab" }
    const c = connect([{ id: "a" }, { id: "b" }])
    await c.init()
    http.reply(url("a"), json(doc(["a"], [lab])))
    http.reply(url("b"), json(doc(["x"])))
    await settle()
    const before = await c.getUser("lab")
    let done = c.refresh("a")
    http.reply(url("a"), json(doc(["a"], [lab])))
    await done
    expect(await c.getUser("lab")).toBe(before)
    done = c.refresh("a")
    http.reply(url("a"), json(doc(["a", "x"], [{ id: "lab", displayName: "Other" }])))
    await done
    done = c.refresh("a")
    http.reply(url("a"), json(doc(["a"], [lab])))
    await done
    expect(await c.getUser("lab")).toBe(before)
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

/** A small seeded generator, so a failing run can be replayed. */
function random(seed: number) {
  let state = seed >>> 0
  return (n: number) => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0
    return state % n
  }
}

function permutations<T>(values: T[]): T[][] {
  if (values.length <= 1) return [values]
  return values.flatMap((value, i) => permutations([...values.slice(0, i), ...values.slice(i + 1)]).map((rest) => [value, ...rest]))
}
