import { useCallback, useEffect, useMemo, useRef } from "react"
import type { Item, User } from "@real-life/data-interface"
import { isWritable, hasRelations, hasUserLookup, isAuthenticatable, deriveContext } from "@real-life/data-interface"
import { useConnector } from "./connector-context"
import { useObservableSnapshot } from "./use-observable-snapshot"
import { useRequestKey, useRequestState } from "./use-request-state"

const NO_REACTION_ITEMS: Item[] = []
const NO_ENTRIES: Array<{ user: ReactionUser; item: Item }> = []
import { standingMark, standingStateCounts, useCanVerifyItems, useItemStandings } from "./use-item-standing"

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

/** Return value of useReactions hook. */
export interface UseReactionsResult {
  /** Aggregated reactions sorted by count (highest first). */
  data: AggregatedReaction[]
  /** Set or toggle the current user's reaction. Same emoji = remove, different emoji = switch. */
  react: (emoji: string) => Promise<void>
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
 * @answers `{data, isLoading, react, canReact}`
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
    () => relatedReactions.filter((reaction) => standingStateCounts(standings.get(reaction.id))),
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
  // Der Eintrag gehoert zu seiner Anfrage (Connector und Item): Nach einem
  // Wechsel gilt er nirgends, auch das spaete Schreibergebnis nicht.
  // Die eigene Reaktion gehoert dem Menschen, der geklickt hat: Die Nutzer-ID
  // ist Teil des Schluessels (Connector, Item, Nutzer). Nach einem
  // Nutzerwechsel gilt der Eintrag nicht mehr, auch nicht fuer spaete Setzer.
  const anfrage = useRequestKey(connector, itemId, currentUserId)
  const [bound, setBound] = useRequestState<{ emoji: string | null; writtenId?: string } | null>(anfrage)
  const rawPending = bound ?? null
  const pending = rawPending !== null && canRelate ? rawPending : null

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
    if (!rawPending) return
    if (!pending || (pending.emoji ?? undefined) === persistedMyReaction || writtenRejected) setBound(anfrage, null)
  }, [anfrage, rawPending, pending, persistedMyReaction, writtenRejected, setBound])

  const reactions: AggregatedReaction[] = useMemo(() => {
    const byEmoji = new Map<string, string[]>()
    const add = (emoji: string, userId: string | undefined) => {
      const ids = byEmoji.get(emoji) ?? []
      if (userId) ids.push(userId)
      byEmoji.set(emoji, ids)
    }
    for (const reaction of reactionItems) {
      if (pending && currentUserId && reaction.createdBy === currentUserId) continue
      const emoji = reaction.data.emoji
      if (typeof emoji !== "string" || !emoji) continue
      add(emoji, reaction.createdBy)
    }
    // The optimistic own reaction counts too, so the tooltip does not lag
    // behind the pill it belongs to.
    if (pending?.emoji) add(pending.emoji, currentUserId)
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

  const performReact = useCallback(async (emoji: string) => {
    if (!isWritable(connector) || !hasRelations(connector)) return

    const writableConnector = connector
    const requestId = ++latestRef.current
    const isSameEmoji = myReaction === emoji
    const fuer = anfrage
    setBound(fuer, { emoji: isSameEmoji ? null : emoji })

    try {
      const existingReactions = await writableConnector.getRelatedItems(itemId, "reactsTo", { direction: "to" })
      if (latestRef.current !== requestId) return

      let userId = currentUserId
      if (userId === undefined && isAuthenticatable(connector)) {
        userId = (await connector.getCurrentUser())?.id
        if (userId === undefined) {
          if (latestRef.current === requestId) setBound(fuer, null)
          return
        }
      }
      const existingMine = userId ? existingReactions.find((r) => r.createdBy === userId) : undefined
      if (latestRef.current !== requestId) return

      // Geschrieben wird nur unter der Anmeldung, unter der geklickt wurde:
      // Hat sich inzwischen ein anderer Mensch angemeldet, wird verworfen.
      const nochDerselbe = async () => !isAuthenticatable(connector) || (await connector.getCurrentUser())?.id === userId
      if (existingMine) {
        if (!(await nochDerselbe())) return
        await writableConnector.deleteItem(existingMine.id)
        if (latestRef.current !== requestId) return
      }

      if (!isSameEmoji) {
        if (!(await nochDerselbe())) return
        const data = { emoji }
        const written = await writableConnector.createItem({
          type: "reaction",
          createdBy: userId ?? "anonymous",
          "@context": deriveContext("reaction", data),
          data,
          relations: [{ predicate: "reactsTo", target: `item:${itemId}` }],
        })
        if (latestRef.current === requestId) {
          setBound(fuer, (current) => (current && current.emoji === emoji ? { ...current, writtenId: written.id } : current ?? null))
        }
      }
    } catch {
      if (latestRef.current === requestId) setBound(fuer, null)
    }
  }, [connector, itemId, anfrage, myReaction, currentUserId, setBound])

  const react = useCallback((emoji: string) => {
    const next = chainRef.current.then(() => performReact(emoji))
    chainRef.current = next.catch(() => undefined)
    return next
  }, [performReact])

  return {
    data: reactions,
    react,
    isLoading,
    canReact,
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
  /** Users who reacted, sorted reverse chronologically. */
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

        const filtered = emojiFilter
          ? reactionItems.filter((r: Item) => (r.data as { emoji?: string }).emoji === emojiFilter)
          : reactionItems

        // Sort reverse chronologically
        const sorted = [...filtered].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        )

        // Resolve user info
        const resolvedUsers: Array<{ user: ReactionUser; item: Item }> = await Promise.all(
          sorted.map(async (r) => {
            let displayName = r.createdBy
            let avatarUrl: string | undefined

            if (hasUserLookup(connector)) {
              try {
                const user = await connector.getUser(r.createdBy)
                if (user) {
                  displayName = user.displayName ?? user.id
                  avatarUrl = user.avatarUrl
                }
              } catch {
                // Fallback to createdBy ID
              }
            }

            return {
              item: r,
              user: {
                id: r.createdBy,
                displayName,
                avatarUrl,
                emoji: (r.data as { emoji?: string }).emoji ?? "",
              },
            }
          })
        )

        if (!cancelled) setGeladen(anfrage, resolvedUsers)
      } catch {
        if (!cancelled) setGeladen(anfrage, NO_ENTRIES)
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
