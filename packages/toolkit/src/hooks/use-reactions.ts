import { useCallback, useEffect, useMemo, useRef } from "react"
import type { Item, User } from "@real-life/data-interface"
import { isWritable, hasRelations, hasUserLookup, isAuthenticatable, deriveContext, hasItemType } from "@real-life/data-interface"
import { useConnector } from "./connector-context"
import { standingMark, standingStateCounts, useCanVerifyItems, useItemStandings } from "./use-item-standing"
import { useObservableSnapshot } from "./use-observable-snapshot"
import { useRequestKey, useRequestState } from "./use-request-state"

const NO_REACTION_ITEMS: Item[] = []
const NO_ENTRIES: Array<{ user: ReactionUser; item: Item }> = []

/** Aggregated reaction for a single emoji. */
export interface AggregatedReaction {
  /** The emoji character. */
  emoji: string
  /** Total count of users who reacted with this emoji. */
  count: number
  /** Whether this is the current user's reaction. At most one emoji can be true. */
  isMyReaction: boolean
  /**
   * Ids of the users behind this emoji. Comes free with the reaction ITEMS we
   * already observe (each carries `createdBy`), so a surface can name the
   * reactors without a second round trip. Optional: a consumer that only
   * builds counts (fixtures, stories) need not supply it.
   */
  userIds?: string[]
}

/**
 * What a reaction is: an item of type `reaction`. `reactsTo` alone does not
 * make one — the pills, the reaction users and taking a reaction back all use
 * this one rule.
 */
const isReaction = (item: Item) => hasItemType(item, "reaction")

/**
 * The full class IRI of a reaction (base/v1). It is NOT resolved to
 * `reaction` anywhere in the stack yet, so an item stored with it — alone or
 * in a class list — has no standing and is neither counted nor listed. It is
 * used for one thing only: taking back or switching one's reaction also
 * deletes such an old own item, as the hook did before it learned which items
 * are reactions. Matched as an exact class (`hasItemType`), never by
 * similarity; the stored type is left as it is. Not a second spelling of
 * `isReaction`, and not for counting.
 */
const REACTION_CLASS_IRI = "https://real-life-stack.org/vocab/base/v1#Reaction"

/**
 * Own items cleaned up when reacting: items whose type contains `reaction`
 * or the reaction class IRI (scalar or class list).
 */
const isOwnReactionToClean = (item: Item) => isReaction(item) || hasItemType(item, REACTION_CLASS_IRI)

/**
 * What went wrong in the last attempt to react (`useReactions().error`).
 * The pills already show what is really stored; this says what did not
 * happen — and, if the attempt ended part-way, what already did.
 */
export interface ReactionFailure {
  /** The emoji the attempt was for. */
  emoji: string
  /**
   * A read failed before anything was written, so nothing was changed. Two
   * cases, told apart by `stoppedBy`:
   * - reading the current reactions or the user failed (`stoppedBy: null`);
   *   nothing is known about own items, so `skippedDeletes` is empty;
   * - the identity check before the first write threw (`stoppedBy: "read"`);
   *   `skippedDeletes` lists the own items that were due.
   * `writeFailed` is false here: nothing was attempted. A read that fails
   * AFTER a write is not reported here but as `stoppedBy: "read"` with
   * `readFailed: false`.
   */
  readFailed: boolean
  /** Own reaction items this attempt deleted before it ended (ids). Empty: nothing was deleted. */
  deleted: string[]
  /** Own reaction items that could not be deleted (ids). */
  failedDeletes: string[]
  /** Own reaction items the attempt meant to delete but did not reach, because it stopped first (ids). */
  skippedDeletes: string[]
  /** Writing the new reaction failed, or was skipped because the attempt stopped or a delete failed. */
  writeFailed: boolean
  /**
   * Why the check right before a write stopped the attempt: another user was
   * signed in (`"identity"`), or the check itself threw (`"read"`). `null`
   * when no such check stopped it. A stop for `"identity"` before any write
   * is no error at all (`error` stays `null`): nothing happened.
   */
  stoppedBy: "identity" | "read" | null
  /** The underlying errors, in the order they happened. */
  causes: unknown[]
}

/** Return value of useReactions hook. */
export interface UseReactionsResult {
  /** Aggregated reactions sorted by count (highest first). */
  data: AggregatedReaction[]
  /**
   * Set or toggle the current user's reaction. Same emoji = remove, different
   * emoji = switch. Always resolves; a failure shows up in `error`, and the
   * pills show what is really left.
   */
  react: (emoji: string) => Promise<void>
  /**
   * The failure of the latest attempt on this item, or null. Bound to the
   * item and connector it happened on; the next successful attempt clears it.
   */
  error: ReactionFailure | null
  /** Whether the hook is loading initial data. */
  isLoading: boolean
  /** Whether the current user can react (authenticated + connector supports writing). */
  canReact: boolean
}

/**
 * How was reacted, and can I set my reaction?
 *
 * Hook for reading and toggling reactions on an item.
 * Reads from item.data.reactions (summary) and item.data.myReaction (current user).
 * Uses optimistic updates with latest-wins for rapid clicks.
 *
 * @answers `{data, isLoading, react, canReact, error}`
 * @without empty — `react` no-op
 * @group relations
 * @see story rls-foundations-hooks--relations
 * @see spec docs/spec/08-relation-records.md
 */
export function useReactions(itemId: string): UseReactionsResult {
  const connector = useConnector()
  const canRelate = hasRelations(connector)
  // The truth is the set of reaction ITEMS (reactsTo → this item). No
  // connector maintains a data.reactions summary on the parent — reading it
  // there left the pills at the mercy of the next item re-emit, which wiped
  // the optimistic state right after the write.
  const relatedObservable = useMemo(
    () => (canRelate ? connector.observeRelatedItems(itemId, "reactsTo", { direction: "to" }) : null),
    [canRelate, connector, itemId],
  )
  // Wert und `loaded` aus demselben Observable (Spec 02, Observable): Beim
  // Wechsel des Items oder Connectors zeigt schon der erste Commit die neue
  // Quelle; ohne RelationCapable sofort leer und nicht ladend.
  const { data: relatedReactions, isLoading } = useObservableSnapshot(relatedObservable, NO_REACTION_ITEMS)
  // Only reactions that count (spec 08 → Beleg erforderlich: attested or
  // unsigned) — invalid ones and those still being verified do not.
  const standings = useItemStandings(relatedReactions)
  const reactionItems = useMemo(
    () => relatedReactions.filter((reaction) => isReaction(reaction) && standingStateCounts(standings.get(reaction.id))),
    [relatedReactions, standings],
  )
  // Der angemeldete Mensch ueber denselben Helfer: Beim Connectorwechsel gilt
  // schon im ersten Commit der neue (ohne Anmeldung: niemand).
  const userObservable = useMemo(() => (isAuthenticatable(connector) ? connector.observeCurrentUser() : null), [connector])
  const currentUserId = useObservableSnapshot<User | null>(userObservable, null).data?.id

  const canWrite = isWritable(connector)
  // Authenticatable connectors additionally need a logged-in user — reactions
  // must never be written as "anonymous".
  const canReact = canWrite && canRelate && (!isAuthenticatable(connector) || currentUserId !== undefined)

  // Optimistic overlay for the current user's own reaction: applied on click,
  // dropped as soon as the related-items observable reflects the write.
  // `writtenId`: the reaction item the write produced — the overlay is bound
  // to exactly that item, so a final negative verdict on it withdraws it.
  // Der Eintrag gehoert zu seiner Anfrage: Connector, Item und der Mensch,
  // der geklickt hat. Nach einem Wechsel gilt er nirgends — weder als Anzeige
  // noch fuer spaete Setzer. Das Fehlerfeld nimmt denselben Schluessel.
  const anfrage = useRequestKey(connector, itemId, currentUserId)
  const [bound, setBound] = useRequestState<{ emoji: string | null; writtenId?: string } | null>(anfrage)
  const pending = canRelate ? bound ?? null : null

  const myReactionItem = useMemo(
    () => (currentUserId ? reactionItems.find((r) => r.createdBy === currentUserId) : undefined),
    [reactionItems, currentUserId],
  )
  const persistedMyReaction = typeof myReactionItem?.data.emoji === "string" ? myReactionItem.data.emoji : undefined
  const myReaction = pending ? pending.emoji ?? undefined : persistedMyReaction

  // The written reaction's verdict is FINAL and negative (spec 08: invalid
  // never counts). While it is still being verified the overlay stays — no
  // flicker; once rejected it is withdrawn.
  const writtenRejected = pending?.writtenId !== undefined && standings.get(pending.writtenId) === "invalid"

  useEffect(() => {
    if (!pending) return
    if ((pending.emoji ?? undefined) === persistedMyReaction || writtenRejected) setBound(anfrage, null)
  }, [anfrage, pending, persistedMyReaction, writtenRejected, setBound])

  const reactions: AggregatedReaction[] = useMemo(() => {
    const byEmoji = new Map<string, string[]>()
    const add = (emoji: string, userId: string | undefined) => {
      const ids = byEmoji.get(emoji) ?? []
      if (userId) ids.push(userId)
      byEmoji.set(emoji, ids)
    }
    // The optimistic own reaction counts too, so the tooltip does not lag
    // behind the pill it belongs to. It goes first: related items come newest
    // first, so the confirmed reaction usually leads its ties too. It can
    // still move once — another reaction with the same timestamp and a
    // smaller id, or another author's clock running ahead.
    if (pending?.emoji) add(pending.emoji, currentUserId)
    for (const reaction of reactionItems) {
      if (pending && currentUserId && reaction.createdBy === currentUserId) continue
      const emoji = reaction.data.emoji
      if (typeof emoji !== "string" || !emoji) continue
      add(emoji, reaction.createdBy)
    }
    return [...byEmoji.entries()]
      .map(([emoji, userIds]) => ({
        emoji,
        count: userIds.length,
        isMyReaction: emoji === myReaction,
        userIds,
      }))
      .sort((a, b) => b.count - a.count)
  }, [reactionItems, pending, currentUserId, myReaction])

  // Abort controller for latest-wins pattern
  const latestRef = useRef(0)
  // Serializes writes: a rapid second click waits for the first delete/create
  // pair instead of interleaving with it.
  const chainRef = useRef<Promise<void>>(Promise.resolve())

  // The failure of the latest attempt, bound to the same request (connector,
  // item, user): after a switch it is not shown anywhere.
  const [failure, setFailure] = useRequestState<ReactionFailure | null>(anfrage)
  const error = failure ?? null

  const performReact = useCallback(async (emoji: string) => {
    if (!isWritable(connector) || !hasRelations(connector)) return

    const writableConnector = connector
    const requestId = ++latestRef.current
    const isSameEmoji = myReaction === emoji
    const fuer = anfrage
    type Pending = { emoji: string | null; writtenId?: string } | null
    const setPending = (next: Pending | ((c: Pending | undefined) => Pending)) => setBound(fuer, next as never)
    setPending({ emoji: isSameEmoji ? null : emoji })
    // Eine einzige Abschlussstelle (finally): Nur wenn alle Schreibvorgaenge
    // dieses Klicks gelungen sind, bleibt der optimistische Eintrag stehen, bis
    // der gespeicherte Stand ihn einholt. Jeder andere Ausgang — Lesefehler,
    // Schreibfehler, Abbruch wegen fremder Anmeldung, fehlende Anmeldung —
    // nimmt ihn zurueck. Ueberholt ein neuerer Klick, hat der ihn ersetzt.
    let gelungen = false

    // Unmittelbar vor JEDEM Schreibaufruf: Ist noch der Mensch angemeldet, der
    // geklickt hat? Sonst bricht der Klick ab. Zwischen dieser Pruefung und
    // dem Schreiben bleibt ein Fenster, das nur der Connector schliessen kann.
    let userId = currentUserId
    const nochDerselbe = async () => !isAuthenticatable(connector) || (await connector.getCurrentUser())?.id === userId

    // Was dieser Klick tatsaechlich getan hat. Daraus entsteht an EINER
    // Stelle (finally) das Fehlerfeld; kein Ausgang verwirft Gesammeltes.
    const verlauf = {
      /** Lesen scheiterte, bevor ein Schreibaufruf erfolgte. */
      lesefehlerVorher: false,
      deleted: [] as string[],
      failedDeletes: [] as string[],
      skippedDeletes: [] as string[],
      anlegen: "entfallen" as "gelungen" | "gescheitert" | "entfallen" | "unnoetig",
      stoppedBy: null as "identity" | "read" | null,
      causes: [] as unknown[],
    }
    const geschrieben = () => verlauf.deleted.length + verlauf.failedDeletes.length > 0
    const fehlerfeld = (): ReactionFailure | null => {
      const ziel = verlauf.failedDeletes.length === 0 && verlauf.stoppedBy === null
        && (verlauf.anlegen === "gelungen" || verlauf.anlegen === "unnoetig")
      if (ziel && !verlauf.lesefehlerVorher) return null
      // Vor dem ersten Schreiben wegen fremder Anmeldung aufgehoert: nichts geschah.
      if (!geschrieben() && verlauf.stoppedBy === "identity") return null
      // Lesen scheiterte, bevor etwas geschrieben wurde: nichts geaendert.
      if (!geschrieben() && verlauf.lesefehlerVorher) {
        return { emoji, readFailed: true, deleted: [], failedDeletes: [], skippedDeletes: [], writeFailed: false, stoppedBy: null, causes: verlauf.causes }
      }
      if (!geschrieben() && verlauf.stoppedBy === "read") {
        return { emoji, readFailed: true, deleted: [], failedDeletes: [], skippedDeletes: verlauf.skippedDeletes, writeFailed: false, stoppedBy: "read", causes: verlauf.causes }
      }
      return {
        emoji,
        readFailed: false,
        deleted: verlauf.deleted,
        failedDeletes: verlauf.failedDeletes,
        skippedDeletes: verlauf.skippedDeletes,
        writeFailed: verlauf.anlegen === "gescheitert" || (verlauf.anlegen === "entfallen" && !isSameEmoji),
        stoppedBy: verlauf.stoppedBy,
        causes: verlauf.causes,
      }
    }
    // Die Pruefung vor einem Schreibaufruf: fremde Anmeldung oder ein Wurf
    // beim Pruefen beenden den Versuch; was noch ausstand, wird festgehalten.
    const darfSchreiben = async (ausstehend: string[]): Promise<boolean> => {
      try {
        if (await nochDerselbe()) return true
        verlauf.stoppedBy = "identity"
      } catch (cause) {
        verlauf.stoppedBy = "read"
        verlauf.causes.push(cause)
      }
      verlauf.skippedDeletes = ausstehend
      return false
    }
    // Ein ueberholter Klick meldet nichts; der neuere uebernimmt.
    let ueberholt = false

    try {
      let existingReactions: Item[]
      try {
        existingReactions = await writableConnector.getRelatedItems(itemId, "reactsTo", { direction: "to" })
      } catch (cause) {
        verlauf.lesefehlerVorher = true
        verlauf.causes.push(cause)
        return
      }
      if (latestRef.current !== requestId) { ueberholt = true; return }

      if (userId === undefined && isAuthenticatable(connector)) {
        try {
          userId = (await connector.getCurrentUser())?.id
        } catch (cause) {
          verlauf.lesefehlerVorher = true
          verlauf.causes.push(cause)
          return
        }
        // Niemand angemeldet: nichts geschah, kein Fehler; der Eintrag faellt (finally).
        if (userId === undefined) { verlauf.stoppedBy = "identity"; return }
      }
      // One reaction per user: all own items go, not just one — a leftover
      // would bring the reaction back after the overlay drops.
      const existingMine = userId ? existingReactions.filter((r) => isOwnReactionToClean(r) && r.createdBy === userId) : []
      if (latestRef.current !== requestId) { ueberholt = true; return }

      // Try every delete; one that fails must not hide the others, and no new
      // reaction is written on top of a leftover.
      const ids = existingMine.map((mine) => mine.id)
      for (const [index, id] of ids.entries()) {
        if (!(await darfSchreiben(ids.slice(index)))) return
        await writableConnector.deleteItem(id).then(
          () => { verlauf.deleted.push(id) },
          (cause: unknown) => { verlauf.failedDeletes.push(id); verlauf.causes.push(cause) },
        )
        if (latestRef.current !== requestId) { ueberholt = true; return }
      }
      if (verlauf.failedDeletes.length > 0) return

      if (isSameEmoji) {
        verlauf.anlegen = "unnoetig"
      } else {
        if (!(await darfSchreiben([]))) return
        let written: Item
        try {
          written = await writableConnector.createItem({
            type: "reaction",
            createdBy: userId ?? "anonymous",
            "@context": deriveContext("reaction", { emoji }),
            data: { emoji },
            relations: [{ predicate: "reactsTo", target: `item:${itemId}` }],
          })
        } catch (cause) {
          verlauf.anlegen = "gescheitert"
          verlauf.causes.push(cause)
          return
        }
        verlauf.anlegen = "gelungen"
        if (latestRef.current === requestId) {
          setPending((current) => (current && current.emoji === emoji ? { ...current, writtenId: written.id } : current ?? null))
        }
      }
      gelungen = true
    } finally {
      if (!ueberholt && latestRef.current === requestId) {
        setFailure(fuer, fehlerfeld())
        if (!gelungen) setPending(null)
      }
    }
  }, [connector, itemId, anfrage, myReaction, currentUserId, setBound, setFailure])

  const react = useCallback((emoji: string) => {
    const next = chainRef.current.then(() => performReact(emoji))
    chainRef.current = next.catch(() => undefined)
    return next
  }, [performReact])

  return {
    data: reactions,
    react,
    // Aus `loaded` des Observables (Spec 02, Observable, Regel 4).
    isLoading,
    canReact,
    error,
  }
}

/** User who reacted, for the ReactionDetails panel. */
export interface ReactionUser {
  id: string
  displayName: string
  avatarUrl?: string
  emoji: string
  /** The reaction carries no signature (spec 08 → Beleg erforderlich):
      shown and counted, subtly marked. */
  unsigned?: boolean
}

/** Return value of useReactionUsers hook. */
export interface UseReactionUsersResult {
  /** Users who reacted, in the connector's order: newest first (reaktivitaet.md §8). */
  data: ReactionUser[]
  /** Whether the data is still loading. */
  isLoading: boolean
}

/**
 * Who reacted with which emoji?
 *
 * Hook for loading the list of users who reacted to an item.
 * Lazy-loaded — only fetches when called.
 *
 * @answers `{data, isLoading}`
 * @without empty
 * @group relations
 * @see story rls-foundations-hooks--relations
 * @see spec docs/spec/08-relation-records.md
 */
export function useReactionUsers(itemId: string, emojiFilter?: string): UseReactionUsersResult {
  const connector = useConnector()
  const canRelate = hasRelations(connector)
  const canAuth = isAuthenticatable(connector)
  // Die Antwort gehoert zu ihrer Anfrage: Wechselt Item, Filter oder
  // Connector, laedt schon der erste Commit neu und zeigt nichts Altes.
  type Entry = { user: ReactionUser; item: Item }
  const anfrage = useRequestKey(connector, itemId, emojiFilter)
  const [geladen, setGeladen] = useRequestState<Entry[]>(anfrage)
  const entries = geladen ?? NO_ENTRIES
  const isLoading = canRelate && geladen === undefined

  useEffect(() => {
    if (!hasRelations(connector)) return

    const relConnector = connector
    let cancelled = false

    async function load() {
      try {
        const reactionItems = await relConnector.getRelatedItems(itemId, "reactsTo", { direction: "to" })
        if (cancelled) return

        // Same rule as the pills: only reactions, whatever else points with reactsTo.
        // Kept in the connector's order (newest first, reaktivitaet.md §8), so
        // the pill and the list name the same person first.
        const reactions = reactionItems.filter(isReaction)
        const filtered = emojiFilter
          ? reactions.filter((r: Item) => (r.data as { emoji?: string }).emoji === emojiFilter)
          : reactions

        // Resolve user info
        const resolvedUsers = await Promise.all(
          filtered.map(async (r) => {
            let displayName = r.createdBy
            let avatarUrl: string | undefined
            let lookupFailed = false

            if (hasUserLookup(connector)) {
              try {
                const user = await connector.getUser(r.createdBy)
                if (user) {
                  displayName = user.displayName ?? user.id
                  avatarUrl = user.avatarUrl
                }
              } catch {
                // Fallback to createdBy ID
                lookupFailed = true
              }
            }

            const entry: Entry = {
              item: r,
              user: {
                id: r.createdBy,
                displayName,
                avatarUrl,
                emoji: (r.data as { emoji?: string }).emoji ?? "",
              },
            }
            return { entry, lookupFailed }
          })
        )

        // Scheitert eine Namensabfrage, bleibt der bekannte Name dieser
        // Person; ein gelungenes `null` ersetzt ihn durch die Id.
        if (!cancelled) setGeladen(anfrage, (bisher) => resolvedUsers.map(({ entry, lookupFailed }) => {
          const known = lookupFailed ? bisher?.find((e) => e.user.id === entry.user.id) : undefined
          return known ? { ...entry, user: { ...entry.user, displayName: known.user.displayName, avatarUrl: known.user.avatarUrl } } : entry
        }))
      } catch {
        // Ein gescheiterter Neuabruf derselben Anfrage behaelt den guten Stand;
        // nur ein gescheiterter erster Abruf endet leer.
        if (!cancelled) setGeladen(anfrage, (bisher) => bisher ?? NO_ENTRIES)
      }
    }

    load()
    return () => { cancelled = true }
  }, [connector, anfrage, canAuth, itemId, emojiFilter, setGeladen])

  // Same rule as useReactions: only counting reactions, unsigned ones marked.
  const loadedItems = useMemo(() => entries.map((entry) => entry.item), [entries])
  const standings = useItemStandings(loadedItems)
  const verifiable = useCanVerifyItems()
  const users = useMemo(
    () => entries
      .filter((entry) => standingStateCounts(standings.get(entry.item.id)))
      .map((entry) => (standingMark(entry.item, standings.get(entry.item.id), verifiable) === "unsigned"
        ? { ...entry.user, unsigned: true }
        : entry.user)),
    [entries, standings, verifiable],
  )

  return { data: users, isLoading }
}
