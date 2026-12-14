// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { UseVotesResult } from "../src/hooks/use-votes"

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let votes: UseVotesResult
vi.mock("../src/hooks/use-votes", () => ({
  useVotes: () => votes,
  useVoteUsers: () => ({ data: [], isLoading: false }),
}))

const { VoteBar } = await import("../src/components/resonance/vote-bar")

/**
 * „N ohne Stimme" (resonance.md → Auswertung, Kennzahlen) is information in
 * its own right — also for readers who cannot vote and when nobody voted yet
 * (#515).
 */

let host: HTMLDivElement | null = null
async function render(result: UseVotesResult) {
  votes = result
  host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(createElement(VoteBar, { statementId: "s" })) })
  const text = host.textContent ?? ""
  await act(async () => { root.unmount() })
  return text
}
afterEach(() => { host?.remove(); host = null })

const summary = (extra: Partial<UseVotesResult["data"]>) => ({ green: 0, yellow: 0, red: 0, total: 0, ...extra })

describe("VoteBar without voting rights", () => {
  it('shows „ohne Stimme" for a known person set even with zero votes', async () => {
    const text = await render({ data: summary({ noVote: 3 }), vote: async () => {}, isLoading: false, myVotePending: false, canVote: false })
    expect(text).toContain("0 Stimmen · 3 ohne Stimme")
  })

  it("stays hidden when there is nothing to show at all", async () => {
    const text = await render({ data: summary({}), vote: async () => {}, isLoading: false, myVotePending: false, canVote: false })
    expect(text).toBe("")
  })
})

/**
 * Solange die Stimmen laden (`isLoading`, aus `loaded` des Observables), zeigt
 * die Leiste keine Zahlen: „0 · 0 · 0" waere eine Behauptung ueber einen
 * Bestand, der noch nicht gelesen ist (Spec 02, Observable, Regel 3).
 */
describe("VoteBar while votes load", () => {
  it("shows the buttons with their counts once loaded", async () => {
    const text = await render({ data: summary({}), vote: async () => {}, isLoading: false, myVotePending: false, canVote: true })
    expect(text).toBe("0000 Stimmen")
  })

  it("shows no counts while loading, even with voting rights", async () => {
    const text = await render({ data: summary({}), vote: async () => {}, isLoading: true, myVotePending: true, canVote: true })
    expect(text).toBe("")
  })
})

/**
 * VoteActions im Detail: Solange die Stimmen (und damit die eigene) noch
 * laden, sind die Knoepfe da, aber nicht bedienbar — nichts springt, und
 * niemand stimmt auf einen Stand ab, der noch nicht gelesen ist.
 */
describe("VoteActions while votes load", () => {
  const edge = { predicate: "votesOn", label: "Stimme", qualifier: { values: [{ id: "green", label: "Ja" }, { id: "yellow", label: "Bedenken" }, { id: "red", label: "Nein" }] } } as never
  const statement = { id: "s", type: "statement", createdBy: "u", createdAt: "2026-12-01T10:00:00.000Z", data: {} } as never
  const reader = {
    init: async () => {}, dispose: async () => {}, getItems: async () => [], getItem: async () => null,
    observe: () => ({ current: [], loaded: true, subscribe: () => () => {} }),
    observeItem: () => ({ current: null, loaded: true, subscribe: () => () => {} }),
  }
  async function knoepfe(isLoading: boolean, myVotePending = isLoading) {
    votes = { data: summary({}), vote: async () => {}, isLoading, myVotePending, canVote: true }
    const { VoteActions } = await import("../src/components/resonance/vote-actions")
    const { ConnectorProvider } = await import("../src/hooks/connector-context")
    host = document.createElement("div")
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => { root.render(createElement(ConnectorProvider, { connector: reader as never }, createElement(VoteActions, { item: statement, edge }))) })
    const buttons = [...host.querySelectorAll("button")].map((b) => b.disabled)
    await act(async () => { root.unmount() })
    return buttons
  }

  it("buttons are usable once loaded", async () => {
    expect(await knoepfe(false)).toEqual([false, false, false])
  })

  it("buttons stay in place but disabled while loading", async () => {
    expect(await knoepfe(true)).toEqual([true, true, true])
  })

  it("buttons stay disabled while the own vote awaits its verdict, even after the first read", async () => {
    expect(await knoepfe(false, true)).toEqual([true, true, true])
  })
})

/**
 * Nach dem ersten Lesen bleibt die Leiste mit ihren bestaetigten Zahlen
 * stehen; ist die eigene Stimme noch ungeprueft, sind nur die Knoepfe
 * gesperrt.
 */
describe("VoteBar while the own vote awaits its verdict", () => {
  it("keeps the confirmed counts and disables the buttons", async () => {
    votes = { data: summary({ green: 2, total: 2 }), vote: async () => {}, isLoading: false, myVotePending: true, canVote: true }
    host = document.createElement("div")
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => { root.render(createElement(VoteBar, { statementId: "s" })) })
    expect(host.textContent).toContain("2 Stimmen")
    expect([...host.querySelectorAll("button")].map((b) => b.disabled)).toEqual([true, true, true])
    await act(async () => { root.unmount() })
  })
})
