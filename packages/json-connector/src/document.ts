import type { Item, User } from "@real-life/data-interface"

/** The one format version this package reads. */
export const RLS_ITEMS_FORMAT = "rls-items/1"

/**
 * A document in the `rls-items/1` format (docs/spec/13-json-connector.md):
 * items in the shape of spec 02 and, optionally, the users they name.
 * Further top-level fields are tolerated within version 1.
 */
export interface RlsItemsDocument {
  format: typeof RLS_ITEMS_FORMAT
  items: Item[]
  users?: User[]
}

/** One HTTP source of a {@link JsonConnector}. */
export interface JsonSource {
  /** Unique within the connector; becomes `_source` of every item. */
  id: string
  /** Passed to `fetch` unchanged; relative URLs resolve against the page. */
  url: string
  /**
   * Maps the parsed JSON of the response to an `rls-items/1` document. A
   * pure function owned by the app. Without it the response itself must be
   * an `rls-items/1` document. Whatever it returns is checked like a
   * document that came over the wire.
   */
  transform?: (raw: unknown) => unknown
  /**
   * Reload interval in milliseconds, at least 10 000. Without it the source
   * is loaded once by `init()` and afterwards only by `refresh()`.
   */
  intervalMs?: number
  /**
   * Time for one request of this source including its body, in
   * milliseconds; default the connector's `timeoutMs`. Until every source
   * ended its first attempt nothing shows, so this bounds how long a
   * source that does not answer holds the first picture back.
   */
  timeoutMs?: number
}

export type SourceErrorKind =
  | "network"
  | "http"
  | "size"
  | "parse"
  | "transform"
  | "format"
  | "unsupported"
  | "item"
  | "collision"

export interface SourceError {
  kind: SourceErrorKind
  message: string
  /** Index of the offending entry in `items` (kind `item`) or `users`. */
  itemIndex?: number
  /** Id of the offending item or user, when it has one. */
  itemId?: string
  /** Path of the offending field, e.g. `relations[0].target`. */
  field?: string
  /** HTTP status of the response (kind `http`). */
  httpStatus?: number
  /** The other source that holds the colliding id (kind `collision`). */
  otherSource?: string
}

/**
 * - `loading`: the first attempt has not completed yet.
 * - `ok`: the last attempt confirmed the current state.
 * - `stale`: there is a current state, the last attempt failed.
 * - `failed`: there is no current state, the last attempt failed.
 */
export type SourceState = "loading" | "ok" | "stale" | "failed"

export interface SourceStatus {
  id: string
  state: SourceState
  /** When the current state of this source was taken over (ISO date-time). */
  lastGoodAt?: string
  error?: SourceError
}
