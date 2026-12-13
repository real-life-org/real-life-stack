import { readFileSync } from "node:fs"
import { afterEach, describe, expect, it } from "vitest"
import { JsonConnector } from "../src/json-connector"
import { FakeHttp, json, settle } from "./fake-http"

/**
 * Excerpts of the RealLife Lab data (strategy card 06, adventure M0, one
 * quest), already in rls-items/1 and split into two sources the way the
 * lab serves them. No code of the lab app: this checks reading, not the
 * lab's mapping.
 */
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"))

const CARD = "strategie-karte:karte-team-organisation-06"
const M0 = "adventure:rllv2-m0-grundlagen"

let connector: JsonConnector | undefined
afterEach(async () => {
  await connector?.dispose()
})

async function lab() {
  const http = new FakeHttp()
  http.serve("/daten/strategie.json", json(fixture("lab-strategy.json")))
  http.serve("/daten/rllv2.campaign.json", json(fixture("lab-campaign.json")))
  connector = new JsonConnector({
    sources: [
      { id: "strategie", url: "/daten/strategie.json" },
      { id: "kampagne", url: "/daten/rllv2.campaign.json" },
    ],
    fetch: http.fetch,
  })
  await connector.init()
  return connector
}

describe("probe with the RealLife Lab data", () => {
  it("both documents pass the check", async () => {
    const c = await lab()
    await c.getItems()
    expect(c.observeSourceStatus().current.map((s) => [s.id, s.state, s.error])).toEqual([
      ["strategie", "ok", undefined],
      ["kampagne", "ok", undefined],
    ])
  })

  it("card 06 is advanced by exactly the adventure M0 (advances, direction to), across the two sources", async () => {
    const c = await lab()
    const related = await c.getRelatedItems(CARD, "advances", { direction: "to" })
    expect(related.map((i) => [i.id, i._source])).toEqual([[M0, "kampagne"]])
    const observed = c.observeRelatedItems(CARD, "advances", { direction: "to" })
    await settle()
    expect(observed.loaded).toBe(true)
    expect(observed.current.map((i) => i.id)).toEqual([M0])
  })

  it("the adventures are found by type, the query the toolkit asks for the other end of an edge", async () => {
    const c = await lab()
    const adventures = c.observe({ type: "adventure" })
    await settle()
    expect(adventures.current.map((i) => i.id)).toEqual([M0, "adventure:rllv2-m1-erste-schritte"])
    const card = await c.getItem(CARD)
    expect(adventures.current.filter((a) => a.relations?.some((r) => r.predicate === "advances" && r.target === `item:${card!.id}`)).map((a) => a.id)).toEqual([M0])
  })

  it("the source behind the cards is named once", async () => {
    const c = await lab()
    expect(await c.getUser("reallife-lab")).toEqual({ id: "reallife-lab", displayName: "RealLife Lab" })
  })
})
