import { VOCAB_BASE, type Item, type User } from "@real-life/data-interface"
import { RLS_ITEMS_FORMAT, type SourceError } from "./document.js"

/** A checked document: own copies, items without `_source`. */
export interface CheckedDocument {
  items: Item[]
  users: User[]
}

export type CheckResult = { ok: true; document: CheckedDocument } | { ok: false; error: SourceError }

/** Deeper nesting is rejected instead of risking the call stack. */
const MAX_DEPTH = 64

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type JsonObject = { [key: string]: Json }
type Path = (string | number)[]

class NotJson {
  constructor(readonly path: Path, readonly message: string) {}
}

/**
 * Checks a document against `rls-items/1` (docs/spec/13-json-connector.md)
 * and returns a copy of it. The one check for everything that enters the
 * connector: a response parsed as JSON and whatever a `transform` returns.
 * Never throws; every input ends in a result.
 */
export function validateDocument(input: unknown): CheckResult {
  const path: Path = []
  let copy: Json
  try {
    copy = copyJson(input, path, 0)
  } catch (cause) {
    const notJson = cause instanceof NotJson ? cause : new NotJson([...path], "value cannot be read")
    return { ok: false, error: errorAt(notJson.path, notJson.message) }
  }
  return checkEnvelope(copy)
}

/**
 * Copies a value that must be JSON, reading every property exactly once, so
 * the check and the kept state see the same value even behind getters. The
 * path stack names the place of a failure.
 */
function copyJson(value: unknown, path: Path, depth: number): Json {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value
  if (typeof value === "number") {
    if (Number.isFinite(value)) return value
    throw new NotJson([...path], "number is not finite")
  }
  if (typeof value !== "object") throw new NotJson([...path], `${typeof value} is not a JSON value`)
  if (depth >= MAX_DEPTH) throw new NotJson([...path], `nested deeper than ${MAX_DEPTH} levels`)
  // The depth limit also ends a value that contains itself.
  if (Array.isArray(value)) {
    const length = value.length
    const out: Json[] = []
    for (let i = 0; i < length; i++) {
      path.push(i)
      const entry: unknown = value[i]
      if (entry === undefined) throw new NotJson([...path], "undefined in a list")
      out.push(copyJson(entry, path, depth + 1))
      path.pop()
    }
    return out
  }
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new NotJson([...path], "object is not a plain object")
  }
  const entries: [string, Json][] = []
  for (const key of Object.keys(value)) {
    path.push(key)
    const entry: unknown = (value as Record<string, unknown>)[key]
    if (entry === undefined) throw new NotJson([...path], "undefined is not a JSON value")
    entries.push([key, copyJson(entry, path, depth + 1)])
    path.pop()
  }
  // fromEntries defines own properties: a key "__proto__" stays data.
  return Object.fromEntries(entries)
}

function errorAt(path: Path, message: string): SourceError {
  if (path[0] === "items" && typeof path[1] === "number") {
    return { kind: "item", message, itemIndex: path[1], field: formatPath(path.slice(2)) || undefined }
  }
  return { kind: "format", message, field: formatPath(path) || undefined }
}

function formatPath(path: Path): string {
  let out = ""
  for (const segment of path) {
    if (typeof segment === "number") out += `[${segment}]`
    else out += out ? `.${segment}` : segment
  }
  return out
}

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function has(object: JsonObject, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key)
}

function isNonEmptyString(value: Json | undefined): value is string {
  return typeof value === "string" && value.length > 0
}

const FORMAT_PATTERN = /^rls-items\/([1-9][0-9]*)$/

function checkEnvelope(document: Json): CheckResult {
  if (!isObject(document)) return fail("format", "document is not an object")
  const format = has(document, "format") ? document.format : undefined
  const version = typeof format === "string" ? FORMAT_PATTERN.exec(format) : null
  if (!version) return fail("format", `format is not "${RLS_ITEMS_FORMAT}"`, { field: "format" })
  if (format !== RLS_ITEMS_FORMAT) {
    return fail("unsupported", `format ${String(format)} is not supported, only ${RLS_ITEMS_FORMAT}`, { field: "format" })
  }
  const items = has(document, "items") ? document.items : undefined
  if (!Array.isArray(items)) return fail("format", "items is not a list", { field: "items" })

  const users = checkUsers(has(document, "users") ? document.users : undefined)
  if (!users.ok) return users

  const out: Item[] = []
  const seen = new Set<string>()
  for (let index = 0; index < items.length; index++) {
    const checked = checkItem(items[index], index)
    if (!checked.ok) return checked
    if (seen.has(checked.item.id)) {
      return fail("item", `id ${checked.item.id} appears twice`, { itemIndex: index, itemId: checked.item.id, field: "id" })
    }
    seen.add(checked.item.id)
    out.push(checked.item)
  }
  return { ok: true, document: { items: out, users: users.users } }
}

function fail(kind: SourceError["kind"], message: string, details: Omit<SourceError, "kind" | "message"> = {}): { ok: false; error: SourceError } {
  return { ok: false, error: { kind, message, ...details } }
}

function checkUsers(users: Json | undefined): { ok: true; users: User[] } | { ok: false; error: SourceError } {
  if (users === undefined) return { ok: true, users: [] }
  if (!Array.isArray(users)) return fail("format", "users is not a list", { field: "users" })
  const out: User[] = []
  const seen = new Set<string>()
  for (let index = 0; index < users.length; index++) {
    const entry = users[index]
    const at = `users[${index}]`
    if (!isObject(entry)) return fail("format", "user is not an object", { field: at })
    const id = has(entry, "id") ? entry.id : undefined
    if (!isNonEmptyString(id)) return fail("format", "user id is not a non-empty string", { field: `${at}.id` })
    if (seen.has(id)) return fail("format", `user id ${id} appears twice`, { field: `${at}.id`, itemId: id })
    seen.add(id)
    const user: User = { id }
    for (const key of ["displayName", "avatarUrl"] as const) {
      if (!has(entry, key)) continue
      const value = entry[key]
      if (typeof value !== "string") return fail("format", `${key} is not a string`, { field: `${at}.${key}`, itemId: id })
      user[key] = value
    }
    out.push(user)
  }
  return { ok: true, users: out }
}

type ItemCheck = { ok: true; item: Item } | { ok: false; error: SourceError }

function checkItem(entry: Json, index: number): ItemCheck {
  if (!isObject(entry)) return fail("item", "item is not an object", { itemIndex: index })
  const id = has(entry, "id") ? entry.id : undefined
  if (!isNonEmptyString(id)) return fail("item", "id is not a non-empty string", { itemIndex: index, field: "id" })
  const problem = itemProblem(entry)
  if (problem) return fail("item", problem.message, { itemIndex: index, itemId: id, field: problem.field })
  const { _source: _ignored, ...item } = entry
  return { ok: true, item: item as unknown as Item }
}

interface Problem {
  field: string
  message: string
}

/** The first rule the item breaks, in the order of the fields of spec 02. */
function itemProblem(item: JsonObject): Problem | null {
  const get = (key: string) => (has(item, key) ? item[key] : undefined)

  const type = get("type")
  const typeOk = isNonEmptyString(type) || (Array.isArray(type) && type.length > 0 && type.every(isNonEmptyString))
  if (!typeOk) return { field: "type", message: "type is not a non-empty string or a non-empty list of them" }
  if (!isDateTime(get("createdAt"))) return { field: "createdAt", message: "createdAt is not an ISO date-time" }
  if (!isNonEmptyString(get("createdBy"))) return { field: "createdBy", message: "createdBy is not a non-empty string" }
  if (!isObject(get("data"))) return { field: "data", message: "data is not an object" }

  if (has(item, "@context")) {
    const context = item["@context"]
    if (!Array.isArray(context) || context.length === 0) return { field: "@context", message: "@context is not a non-empty list" }
    if (context[0] !== VOCAB_BASE) return { field: "@context[0]", message: `@context does not start with ${VOCAB_BASE}` }
    for (let i = 0; i < context.length; i++) {
      if (!isUri(context[i])) return { field: `@context[${i}]`, message: "@context entry is not a URI" }
    }
  }
  if (has(item, "schema") && typeof item.schema !== "string") return { field: "schema", message: "schema is not a string" }
  if (has(item, "schemaVersion") && typeof item.schemaVersion !== "number") {
    return { field: "schemaVersion", message: "schemaVersion is not a number" }
  }
  if (has(item, "updatedAt") && !isDateTime(item.updatedAt)) return { field: "updatedAt", message: "updatedAt is not an ISO date-time" }
  if (has(item, "updatedBy") && !isNonEmptyString(item.updatedBy)) return { field: "updatedBy", message: "updatedBy is not a non-empty string" }

  if (has(item, "relations")) {
    const relations = item.relations
    if (!Array.isArray(relations)) return { field: "relations", message: "relations is not a list" }
    for (let i = 0; i < relations.length; i++) {
      const relation = relations[i]
      const at = `relations[${i}]`
      if (!isObject(relation)) return { field: at, message: "relation is not an object" }
      if (!isNonEmptyString(has(relation, "predicate") ? relation.predicate : undefined)) {
        return { field: `${at}.predicate`, message: "predicate is not a non-empty string" }
      }
      if (!isTarget(has(relation, "target") ? relation.target : undefined)) {
        return { field: `${at}.target`, message: "target is not item:<id>, space:<space>/item:<id> or global:<id>" }
      }
      if (has(relation, "meta") && !isObject(relation.meta)) return { field: `${at}.meta`, message: "meta is not an object" }
    }
  }

  if (has(item, "tags")) {
    const tags = item.tags
    if (!Array.isArray(tags)) return { field: "tags", message: "tags is not a list" }
    for (let i = 0; i < tags.length; i++) {
      if (!isNonEmptyString(tags[i])) return { field: `tags[${i}]`, message: "tag is not a non-empty string" }
    }
  }
  return null
}

/** The target forms of spec 04 (Target-Konventionen); whether the target exists is not checked. */
function isTarget(value: Json | undefined): boolean {
  if (typeof value !== "string") return false
  if (value.startsWith("item:")) return value.length > "item:".length
  if (value.startsWith("global:")) return value.length > "global:".length
  if (value.startsWith("space:")) {
    const rest = value.slice("space:".length)
    const separator = rest.indexOf("/item:")
    return separator > 0 && rest.length > separator + "/item:".length
  }
  return false
}

const URI_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:\S+$/

function isUri(value: Json | undefined): boolean {
  return typeof value === "string" && URI_PATTERN.test(value)
}

const DATE_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/

function isDateTime(value: Json | undefined): boolean {
  return dateTimeInstant(value) !== null
}

/**
 * A point in time without loss: whole seconds since 1970 and the digits
 * of the fraction of a second, without trailing zeros.
 */
export interface Instant {
  seconds: number
  fraction: string
}

/** Orders two instants: negative when `a` is earlier. */
export function compareInstants(a: Instant, b: Instant): number {
  if (a.seconds !== b.seconds) return a.seconds - b.seconds
  const length = Math.max(a.fraction.length, b.fraction.length)
  const left = a.fraction.padEnd(length, "0")
  const right = b.fraction.padEnd(length, "0")
  return left < right ? -1 : left > right ? 1 : 0
}

/**
 * An RFC 3339 `date-time` (the `format` of the base/v1 schema) as an
 * instant, or null when the value is not one. Checked and computed field
 * by field: no rule here relies on a date parser normalising for it, and
 * the fraction of a second keeps all its digits. A leap second counts as
 * the next second.
 */
export function dateTimeInstant(value: unknown): Instant | null {
  if (typeof value !== "string") return null
  const match = DATE_TIME_PATTERN.exec(value)
  if (!match) return null
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number)
  if (month < 1 || month > 12) return null
  if (day < 1 || day > daysInMonth(year, month)) return null
  if (hour > 23 || minute > 59 || second > 60) return null
  const sign = match[8] === "-" ? -1 : 1
  const offsetHours = match[9] === undefined ? 0 : Number(match[9])
  const offsetMinutes = match[10] === undefined ? 0 : Number(match[10])
  if (offsetHours > 23 || offsetMinutes > 59) return null
  const local = new Date(0)
  local.setUTCFullYear(year, month - 1, day)
  local.setUTCHours(hour, minute, second, 0)
  const seconds = local.getTime() / 1000 - sign * (offsetHours * 60 + offsetMinutes) * 60
  return { seconds, fraction: (match[7] ?? "").replace(/0+$/, "") }
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}
