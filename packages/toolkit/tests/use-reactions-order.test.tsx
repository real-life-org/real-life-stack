// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import { SYSTEM_ITEM_TYPES, type Item } from "@real-life/data-interface"
import { MockConnector } from "@real-life/mock-connector"
import { ConnectorProvider } from "../src/hooks/connector-context"
import { groupVocabulary } from "../src/hooks/use-group-vocabulary"
import { contentTypesFromRegister } from "../src/components/composer/content-types"
import { useReactions, useReactionUsers, type UseReactionsResult, type UseReactionUsersResult } from "../src/hooks/use-reactions"

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/**
 * Related items come newest first (reaktivitaet.md §8), so among pills with
 * the same count the one with the most recent reaction leads. The optimistic
 * pill must stand where the confirmed one will, and taking a reaction back
 * must remove every own reaction item, not just one.
 */

const ME = "me"
const POST = "post-1"

const REACTION_IRI = "https://real-life-stack.org/vocab/base/v1#Reaction"

const reaction = (id: string, emoji: string, by: string, createdAt: string, type: string | string[] = "reaction"): Item =>
  ({ id, type: type as string, createdAt, createdBy: by, data: { emoji },
     relations: [{ predicate: "reactsTo", target: `item:${POST}` }] }) as Item

async function mountReactions(items: Item[]) {
  const all = [{ id: POST, type: "post", createdAt: "2026-01-01T00:00:00.000Z", createdBy: "a", data: {} } as Item, ...items]
  const connector = new MockConnector(
    {
      items: all,
      groups: [{ id: "g", name: "G", data: {} }],
      users: [{ id: ME, displayName: "Ich" }, { id: "a", displayName: "A" }, { id: "b", displayName: "B" }],
      groupMembers: { g: [ME, "a", "b"] },
      groupItems: { g: all.map((i) => i.id) },
    } as never,
    { allowFixtureAuthors: true },
  )
  await connector.init()
  connector.setCurrentGroup("g")
  await connector.authenticate("mock", {})

  const orders: string[][] = []
  let hook: UseReactionsResult | null = null
  let users: UseReactionUsersResult | null = null
  const Probe = ({ itemId }: { itemId: string }) => {
    hook = useReactions(itemId)
    users = useReactionUsers(itemId)
    orders.push(hook.data.map((r) => `${r.emoji}${r.count}${r.isMyReaction ? "*" : ""}`))
    return null
  }
  const host = document.createElement("div")
  const root = createRoot(host)
  const show = (itemId: string) => act(async () => {
    root.render(createElement(ConnectorProvider, { connector: connector as never }, createElement(Probe, { itemId })))
  })
  await show(POST)
  const settle = async () => {
    for (let round = 0; round < 5; round++) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
    }
  }
  await settle()
  return {
    connector,
    orders,
    hook: () => hook!,
    users: () => users!,
    show,
    settle,
    unmount: () => act(async () => root.unmount()),
  }
}

let cleanup: (() => Promise<void>) | null = null
afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

describe("useReactions with newest-first related items", () => {
  it("puts the optimistic own pill where the confirmed one will stand (tie in count)", async () => {
    const view = await mountReactions([
      reaction("r-a", "❤️", "a", "2026-01-01T00:00:01.000Z"),
      reaction("r-b", "👍", "b", "2026-01-01T00:00:02.000Z"),
    ])
    cleanup = view.unmount
    expect(view.hook().data.map((r) => r.emoji)).toEqual(["👍", "❤️"])

    const before = view.orders.length
    await act(async () => { await view.hook().react("🎉") })
    await view.settle()

    const confirmed = view.hook().data.map((r) => `${r.emoji}${r.count}${r.isMyReaction ? "*" : ""}`)
    expect(confirmed).toEqual(["🎉1*", "👍1", "❤️1"])
    // Every render after the click that already shows the own pill shows it
    // at its final place: no jump from the end to the front.
    const withOwnPill = view.orders.slice(before).filter((order) => order.some((pill) => pill.startsWith("🎉")))
    expect(withOwnPill.length).toBeGreaterThan(0)
    for (const order of withOwnPill) expect(order).toEqual(confirmed)
  })

  it("taking a reaction back removes every own reaction item, so nothing of mine is left", async () => {
    const view = await mountReactions([
      reaction("r-old", "👍", ME, "2026-01-01T00:00:01.000Z"),
      reaction("r-new", "👍", ME, "2026-01-01T00:00:02.000Z"),
      reaction("r-a", "❤️", "a", "2026-01-01T00:00:03.000Z"),
    ])
    cleanup = view.unmount
    expect(view.hook().data.find((r) => r.emoji === "👍")).toMatchObject({ count: 2, isMyReaction: true })

    await act(async () => { await view.hook().react("👍") })
    await view.settle()

    const left = await view.connector.getRelatedItems(POST, "reactsTo", { direction: "to" })
    expect(left.filter((item) => item.createdBy === ME)).toEqual([])
    expect(view.hook().data.map((r) => `${r.emoji}${r.count}${r.isMyReaction ? "*" : ""}`)).toEqual(["❤️1"])
  })

  it("leaves an own item of another type that points with reactsTo alone — on taking back and on switching", async () => {
    for (const click of ["👍", "🎉"]) {
      const view = await mountReactions([
        reaction("r-mine", "👍", ME, "2026-01-01T00:00:01.000Z"),
        reaction("note-mine", "👍", ME, "2026-01-01T00:00:02.000Z", "comment"),
      ])
      // The comment counts by standing (authorial type) but is not a reaction:
      // one pill of one, and one row in the details.
      expect(view.hook().data.map((r) => `${r.emoji}${r.count}`)).toEqual(["👍1"])
      expect(view.users().data).toHaveLength(1)

      await act(async () => { await view.hook().react(click) })
      await view.settle()

      const left = await view.connector.getRelatedItems(POST, "reactsTo", { direction: "to" })
      expect(left.map((item) => item.id)).toContain("note-mine")
      expect(left.map((item) => item.id)).not.toContain("r-mine")
      await view.unmount()
    }
  })

  it("a failed FIRST delete among several own reactions: the rest is still deleted, react() resolves, the error names it", async () => {
    const view = await mountReactions([
      reaction("r-heart", "❤️", ME, "2026-01-01T00:00:01.000Z"),
      reaction("r-thumb", "👍", ME, "2026-01-01T00:00:02.000Z"),
      reaction("r-a", "🎉", "a", "2026-01-01T00:00:03.000Z"),
    ])
    cleanup = view.unmount
    const realDelete = view.connector.deleteItem.bind(view.connector)
    let calls = 0
    view.connector.deleteItem = async (id: string) => {
      calls++
      if (calls === 1) throw new Error("offline")
      return realDelete(id)
    }
    expect(view.hook().data.find((r) => r.isMyReaction)?.emoji).toBe("👍")
    expect(view.hook().error).toBeNull()

    await act(async () => { await view.hook().react("👍") })
    await view.settle()

    // Newest first: r-thumb was tried first and failed, r-heart was still deleted.
    const left = await view.connector.getRelatedItems(POST, "reactsTo", { direction: "to" })
    expect(left.filter((item) => item.createdBy === ME).map((item) => item.id)).toEqual(["r-thumb"])
    expect(view.hook().data.map((r) => `${r.emoji}${r.count}${r.isMyReaction ? "*" : ""}`)).toEqual(["🎉1", "👍1*"])
    expect(view.hook().error).toMatchObject({ emoji: "👍", failedDeletes: ["r-thumb"], writeFailed: false })
  })

  it("a single failed write sets the error, react() resolves, and a later success clears it", async () => {
    const view = await mountReactions([reaction("r-a", "🎉", "a", "2026-01-01T00:00:03.000Z")])
    cleanup = view.unmount
    const realCreate = view.connector.createItem.bind(view.connector)
    let fail = true
    view.connector.createItem = (async (...args: Parameters<typeof realCreate>) => {
      if (fail) throw new Error("offline")
      return realCreate(...args)
    }) as typeof realCreate

    await act(async () => { await view.hook().react("👍") })
    await view.settle()
    expect(view.hook().error).toMatchObject({ emoji: "👍", failedDeletes: [], writeFailed: true })
    expect(view.hook().data.map((r) => `${r.emoji}${r.count}${r.isMyReaction ? "*" : ""}`)).toEqual(["🎉1"])

    fail = false
    await act(async () => { await view.hook().react("👍") })
    await view.settle()
    expect(view.hook().error).toBeNull()
    expect(view.hook().data.find((r) => r.isMyReaction)?.emoji).toBe("👍")
  })

  it("the error belongs to its item: after switching to another item it is gone", async () => {
    const view = await mountReactions([])
    cleanup = view.unmount
    view.connector.createItem = (async () => { throw new Error("offline") }) as typeof view.connector.createItem

    await act(async () => { await view.hook().react("👍") })
    await view.settle()
    expect(view.hook().error).not.toBeNull()

    await view.show("post-2")
    await view.settle()
    expect(view.hook().error).toBeNull()
  })

  it("taking a reaction back whose READ fails reports a read failure, not a write failure", async () => {
    const view = await mountReactions([reaction("r-mine", "👍", ME, "2026-01-01T00:00:01.000Z")])
    cleanup = view.unmount
    view.connector.getRelatedItems = async () => { throw new Error("offline") }

    await act(async () => { await view.hook().react("👍") })
    await view.settle()

    expect(view.hook().error).toMatchObject({ emoji: "👍", readFailed: true, failedDeletes: [], writeFailed: false })
    expect(view.hook().data.map((r) => `${r.emoji}${r.count}${r.isMyReaction ? "*" : ""}`)).toEqual(["👍1*"])
  })
})

describe("a reaction is a reaction in every spelling of its class", () => {
  const pills = (view: Awaited<ReturnType<typeof mountReactions>>) =>
    view.hook().data.map((r) => `${r.emoji}${r.count}${r.isMyReaction ? "*" : ""}`)
  const ownLeft = async (view: Awaited<ReturnType<typeof mountReactions>>) =>
    (await view.connector.getRelatedItems(POST, "reactsTo", { direction: "to" }))
      .filter((item) => item.createdBy === ME)
      .map((item) => item.id)

  for (const [label, type] of [["full class IRI", REACTION_IRI], ["class set with the IRI", ["note", REACTION_IRI]], ["class set with the short name", ["note", "reaction"]]] as const) {
    it(`${label}: counted, listed, taken back and replaced`, async () => {
      for (const click of ["👍", "❤️"]) {
        const view = await mountReactions([
          reaction("r-mine", "👍", ME, "2026-01-01T00:00:01.000Z", type as string | string[]),
          reaction("r-a", "🎉", "a", "2026-01-01T00:00:02.000Z"),
        ])
        expect(pills(view)).toEqual(["🎉1", "👍1*"])
        expect(view.users().data).toHaveLength(2)

        await act(async () => { await view.hook().react(click) })
        await view.settle()

        const left = await ownLeft(view)
        expect(left).not.toContain("r-mine")
        expect(left).toHaveLength(click === "👍" ? 0 : 1)
        await view.unmount()
      }
    })
  }

  it("mixed stock — an old own reaction under the IRI and a new one under the short name — counts both and replaces both", async () => {
    for (const click of ["👍", "❤️"]) {
      const view = await mountReactions([
        reaction("r-old", "👍", ME, "2026-01-01T00:00:01.000Z", REACTION_IRI),
        reaction("r-new", "👍", ME, "2026-01-01T00:00:02.000Z"),
      ])
      expect(pills(view)).toEqual(["👍2*"])
      expect(view.users().data).toHaveLength(2)

      await act(async () => { await view.hook().react(click) })
      await view.settle()

      const left = await ownLeft(view)
      expect(left.filter((id) => id === "r-old" || id === "r-new")).toEqual([])
      expect(pills(view)).toEqual(click === "👍" ? [] : ["❤️1*"])
      await view.unmount()
    }
  })
})

describe("system types are never offered as content types", () => {
  it("not in the create menu (register) and not in the filter vocabulary, in any spelling", () => {
    const created = contentTypesFromRegister().map((t) => t.id)
    for (const type of SYSTEM_ITEM_TYPES) expect(created).not.toContain(type)

    const items = [
      reaction("r1", "👍", "a", "2026-01-01T00:00:01.000Z"),
      reaction("r2", "👍", "a", "2026-01-01T00:00:01.000Z", REACTION_IRI),
      reaction("r3", "👍", "a", "2026-01-01T00:00:01.000Z", ["note", REACTION_IRI]),
      { id: "c1", type: "https://real-life-stack.org/vocab/base/v1#Comment", createdAt: "2026-01-01T00:00:01.000Z", createdBy: "a", data: {} } as Item,
      { id: "l1", type: "https://real-life-stack.org/vocab/relation/v1#Relation", createdAt: "2026-01-01T00:00:01.000Z", createdBy: "a", data: {} } as Item,
      { id: "p1", type: "post", createdAt: "2026-01-01T00:00:01.000Z", createdBy: "a", data: {} } as Item,
    ]
    expect(groupVocabulary(items).types.map((t) => t.id)).toEqual(["post"])
  })
})
