import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  SYSTEM_ITEM_TYPES,
  assertAuthoredTypeUnchanged,
  assertMayMutateAuthoredItem,
  canonicalItem,
  getTypeManifest,
  hasItemType,
  isAggregateVisibleItemType,
  isAuthoredItemType,
  isAuthorialItemType,
  itemContent,
  itemStanding,
  normalizeItemType,
  typeSpellings,
} from "../src/index.js"

/**
 * System types (`reaction`, `comment`, `relation`) have no manifest entry —
 * they are never offered as content types — but their classes have IRIs
 * like every other (spec 06, Regel 2 and 6). A stored item may carry the
 * full IRI; it is the same class as the short name (Regel 6), so author
 * binding and visibility must not depend on the spelling.
 */

function classIriFromContext(vocabPath: string, term: string): string {
  const file = fileURLToPath(new URL(`../../../docs/spec/schemas/vocab/${vocabPath}/context.jsonld`, import.meta.url))
  const context = (JSON.parse(readFileSync(file, "utf8")) as { "@context": Record<string, string> })["@context"]
  const [prefix, local] = context[term]!.split(":")
  return `${context[prefix!]}${local}`
}

const IRI = {
  reaction: classIriFromContext("base/v1", "reaction"),
  comment: classIriFromContext("base/v1", "comment"),
  relation: classIriFromContext("relation/v1", "relation"),
} as const

const SPELLINGS = (type: keyof typeof IRI) => [type, ["note", type], IRI[type], ["note", IRI[type]]] as const

describe("system types: one identity per class, whatever the spelling", () => {
  it("knows exactly the system types the item catalog lists", () => {
    expect(Object.keys(IRI).sort()).toEqual([...SYSTEM_ITEM_TYPES].sort())
  })

  it("normalises the class IRI of every system type to its short name — at the one central place", () => {
    for (const type of SYSTEM_ITEM_TYPES) {
      expect(normalizeItemType(IRI[type])).toEqual([type])
      expect(normalizeItemType(["note", IRI[type]])).toEqual(["note", type])
      expect(hasItemType({ type: IRI[type] }, type)).toBe(true)
      expect(canonicalItem({ id: "x", type: IRI[type] }).type).toBe(type)
      expect(typeSpellings(type)).toEqual([type, IRI[type]])
    }
  })

  it("keeps system types out of the manifest, so no create or filter menu offers them", () => {
    for (const type of SYSTEM_ITEM_TYPES) expect(getTypeManifest().has(type)).toBe(false)
  })

  it("binds the author for reaction and comment in every spelling", () => {
    for (const type of ["reaction", "comment"] as const) {
      for (const spelling of SPELLINGS(type)) {
        const t = spelling as unknown as string
        expect(isAuthorialItemType(t)).toBe(true)
        expect(isAuthoredItemType(t)).toBe(true)
        expect(itemStanding({ type: t, data: {} }, undefined)).toBe("unsigned")
        expect(itemContent({ type: t, data: {} })).not.toBeNull()
        expect(() => assertMayMutateAuthoredItem({ type: t, createdBy: "alice" }, "mallory", "delete")).toThrow()
      }
    }
  })

  it("binds the author of a relation record in every spelling", () => {
    for (const spelling of SPELLINGS("relation")) {
      const t = spelling as unknown as string
      expect(isAuthoredItemType(t)).toBe(true)
      expect(() => assertMayMutateAuthoredItem({ type: t, createdBy: "alice" }, "mallory", "update")).toThrow()
    }
  })

  it("hides system types from aggregating views in every spelling", () => {
    for (const type of SYSTEM_ITEM_TYPES) {
      for (const spelling of SPELLINGS(type)) {
        expect(isAggregateVisibleItemType(spelling as unknown as string)).toBe(false)
      }
    }
    expect(isAggregateVisibleItemType("post")).toBe(true)
  })

  it("re-typing between spellings of the same class is no type change; into or out of the class still is", () => {
    expect(() => assertAuthoredTypeUnchanged({ type: "reaction" }, { type: IRI.reaction })).not.toThrow()
    expect(() => assertAuthoredTypeUnchanged({ type: IRI.comment }, { type: "post" })).toThrow()
    expect(() => assertAuthoredTypeUnchanged({ type: "post" }, { type: IRI.reaction })).toThrow()
  })
})
