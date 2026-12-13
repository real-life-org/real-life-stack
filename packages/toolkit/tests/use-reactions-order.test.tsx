// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import type { Item } from "@real-life/data-interface"
import { MockConnector } from "@real-life/mock-connector"
import { ConnectorProvider } from "../src/hooks/connector-context"
import { CommentSection } from "../src/components/comments/comment-section"
import { useComments, useReplies, type UseCommentsResult, type UseRepliesResult } from "../src/hooks/use-comments"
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

describe("an old own reaction stored under the full class IRI (as master did, it is cleaned up)", () => {
  const pills = (view: Awaited<ReturnType<typeof mountReactions>>) =>
    view.hook().data.map((r) => `${r.emoji}${r.count}${r.isMyReaction ? "*" : ""}`)
  const ownLeft = async (view: Awaited<ReturnType<typeof mountReactions>>) =>
    (await view.connector.getRelatedItems(POST, "reactsTo", { direction: "to" }))
      .filter((item) => item.createdBy === ME)
      .map((item) => item.id)

  for (const click of ["👍", "❤️"]) {
    it(`is deleted on the next click (${click === "👍" ? "taking back" : "switching"}), is neither counted nor listed, and an own comment stays`, async () => {
      const view = await mountReactions([
        reaction("r-iri", "👍", ME, "2026-01-01T00:00:01.000Z", REACTION_IRI),
        reaction("r-short", "👍", ME, "2026-01-01T00:00:02.000Z"),
        reaction("c-mine", "👍", ME, "2026-01-01T00:00:03.000Z", "comment"),
      ])
      cleanup = view.unmount
      // Counted and listed: only the short-name reaction.
      expect(pills(view)).toEqual(["👍1*"])
      expect(view.users().data).toHaveLength(1)

      await act(async () => { await view.hook().react(click) })
      await view.settle()

      const left = await ownLeft(view)
      expect(left).not.toContain("r-iri")
      expect(left).not.toContain("r-short")
      expect(left).toContain("c-mine")
      expect(pills(view)).toEqual(click === "👍" ? [] : ["❤️1*"])
    })
  }
  const EXTRA = "https://example.org/vocab#Extra"
  for (const [label, type] of [
    ["class list [IRI, other]", [REACTION_IRI, EXTRA]],
    ["class list [other, IRI]", [EXTRA, REACTION_IRI]],
    ["class list [IRI]", [REACTION_IRI]],
  ] as const) {
    for (const click of ["👍", "❤️"]) {
      it(`${label}: deleted on ${click === "👍" ? "taking back" : "switching"}; the comment and look-alike IRIs stay`, async () => {
        const view = await mountReactions([
          reaction("r-list", "👍", ME, "2026-01-01T00:00:01.000Z", [...type]),
          reaction("r-short", "👍", ME, "2026-01-01T00:00:02.000Z"),
          reaction("c-mine", "👍", ME, "2026-01-01T00:00:03.000Z", "comment"),
          // Only similar: another host, a trailing slash. Not the reaction class.
          reaction("x-host", "👍", ME, "2026-01-01T00:00:04.000Z", "https://real-life-stack.example/vocab/base/v1#Reaction"),
          reaction("x-slash", "👍", ME, "2026-01-01T00:00:05.000Z", `${REACTION_IRI}/`),
        ])
        cleanup = view.unmount
        expect(pills(view)).toEqual(["👍1*"])
        expect(view.users().data).toHaveLength(1)

        await act(async () => { await view.hook().react(click) })
        await view.settle()

        const left = await ownLeft(view)
        expect(left).not.toContain("r-list")
        expect(left).not.toContain("r-short")
        expect(left).toEqual(expect.arrayContaining(["c-mine", "x-host", "x-slash"]))
        expect(pills(view)).toEqual(click === "👍" ? [] : ["❤️1*"])
      })
    }
  }
})

describe("lists from relation queries keep the shared order (unreadable createdAt counts as oldest)", () => {
  // "2030-01-01" is a date, not an instant (spec 02): oldest, however late the date.
  const DATE_ONLY = "2030-01-01"
  const INSTANT = "2026-01-01T00:00:00Z"

  it("the reaction users come in the connector's order, not re-sorted by new Date()", async () => {
    const view = await mountReactions([
      reaction("r-date", "👍", "a", DATE_ONLY),
      reaction("r-instant", "👍", "b", INSTANT),
    ])
    cleanup = view.unmount
    const fromConnector = (await view.connector.getRelatedItems(POST, "reactsTo", { direction: "to" })).map((r) => r.createdBy)
    expect(fromConnector).toEqual(["b", "a"])
    expect(view.users().data.map((u) => u.id)).toEqual(fromConnector)
  })

  it("comments and replies, oldest first on purpose, are the exact reverse of that order", async () => {
    const comment = (id: string, by: string, createdAt: string, replyTo?: string): Item =>
      ({ id, type: "comment", createdAt, createdBy: by, data: { content: id, ...(replyTo ? { replyTo } : {}) },
         relations: [{ predicate: "commentOn", target: `item:${POST}` }] }) as Item
    const view = await mountReactions([
      comment("c-date", "a", DATE_ONLY),
      comment("c-instant", "b", INSTANT),
      comment("r-date", "a", DATE_ONLY, "c-instant"),
      comment("r-instant", "b", INSTANT, "c-instant"),
    ])
    cleanup = view.unmount
    let comments: UseCommentsResult | null = null
    let replies: UseRepliesResult | null = null
    const Probe = () => {
      comments = useComments(POST)
      replies = useReplies(POST, "c-instant")
      return null
    }
    const host = document.createElement("div")
    const root = createRoot(host)
    await act(async () => {
      root.render(createElement(ConnectorProvider, { connector: view.connector as never }, createElement(Probe)))
    })
    await view.settle()
    expect(comments!.data.map((c) => c.item.id)).toEqual(["c-date", "c-instant"])
    expect(replies!.data.map((c) => c.item.id)).toEqual(["r-date", "r-instant"])
    await act(async () => root.unmount())

    // The comment section builds its reply lists itself: same order.
    const sectionHost = document.createElement("div")
    const section = createRoot(sectionHost)
    await act(async () => {
      section.render(createElement(ConnectorProvider, { connector: view.connector as never }, createElement(CommentSection, { itemId: POST, hideInput: true })))
    })
    await view.settle()
    const text = sectionHost.textContent ?? ""
    expect(text).toContain("r-date")
    expect(text.indexOf("r-date")).toBeLessThan(text.indexOf("r-instant"))
    await act(async () => section.unmount())
  })
})
