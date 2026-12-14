import { useCallback, useEffect, useMemo, useRef, startTransition } from "react"
import type { ClaimVerdict, DataInterface, Item, RelationRecord, User, VoteValue } from "@real-life/data-interface"
import {
  VOTE_PREDICATE,
  partitionVotesByContent,
  hasClaimVerification,
  hasRelationRecords,
  hasRelationRecordWriter,
  isAuthenticatable,
  hasUserLookup,
  itemContent,
  itemContentHash,
  jcsCanonicalize,
  relationAuthorialPayload,
  voteRecordInput,
  votesFromRelationRecords,
} from "@real-life/data-interface"
import { useConnector } from "./connector-context"
import { standingStateCounts, useItemStandings } from "./use-item-standing"
import { useObservableSnapshot } from "./use-observable-snapshot"
import { useRequestKey, useRequestState } from "./use-request-state"
import { useResonancePopulation } from "./use-resonance-population"

/**
 * Claim-verdict filter (spec 08 L1–L3): returns only records the connector
 * vouches for (`valid` or `trusted`) — FAIL CLOSED from the first frame:
 * pending verification counts like invalid, connectors without the
 * verification capability yield an empty authorial aggregate, and the
 * transition is monotone (unverified → counted, never back for unchanged
 * records). The aggregator owns re-emission: state updates re-render
 * consumers once verification settles.
 */
/** Verdict key binds id + claim + SEMANTIC CONTENT — a stale id-keyed
    verdict must never carry over to changed content (a manipulated peer
    write would briefly count with the old "valid"). Null = unverifiable. */
function verdictKey(record: RelationRecord): string | null {
  try {
    return `${record.id}|${record.claim ?? ""}|${jcsCanonicalize(relationAuthorialPayload(record))}`
  } catch {
    return null
  }
}

const EMPTY_VERDICTS: ReadonlyMap<string, ClaimVerdict> = new Map()
const NO_RECORDS: RelationRecord[] = []
const NO_VOTE_USERS: VoteUser[] = []
const NO_NAMES: ReadonlyMap<string, { displayName: string; avatarUrl?: string }> = new Map()

/**
 * Which of those are cryptographically covered?
 *
 * @answers `RelationRecord[]`
 * @without empty — also while checking
 * @group relations
 * @see story rls-foundations-hooks--relations
 * @see spec docs/spec/08-relation-records.md
 */
export function useVerifiedRelationRecords(records: RelationRecord[]): RelationRecord[] {
  const connector = useConnector()
  return useRecordVerification(useRequestKey(connector), records, false).verified
}

/** Was aus einer Stimmen-Anfrage asynchron folgt — gebunden an genau diese Anfrage. */
interface Pruefstand {
  verdicts: ReadonlyMap<string, ClaimVerdict>
  /** Das erste Lesen dieser Anfrage ist abgeschlossen (bleibt dann wahr). */
  erstesLesenDurch: boolean
}

/**
 * Wie {@link useVerifiedRelationRecords}, dazu der Pruefstand — alles an
 * `anfrage` gebunden (Connector, Aussage, aktiv ja/nein), nie nur an den
 * Connector:
 * - `firstReadDone`: Die Quelle ist geladen UND (das Ergebnis ist leer ODER
 *   die Erstpruefung dieses Stands ist durch). Eine leere Vorgabe bei
 *   `loaded: false` beendet nichts. Einmal erreicht, bleibt es fuer diese
 *   Anfrage wahr.
 * - `unverified(record)`: fuer genau diesen Datensatz steht das Urteil aus
 *   (laufende Nachpruefung neuer Datensaetze).
 * Die Pruefung haengt am stabilen Stand (`records`); ohne neuen Stand der
 * Quelle laeuft sie nicht erneut. Urteile haengen am Inhalt des Datensatzes
 * (`verdictKey`).
 */
function useRecordVerification(anfrage: object, records: RelationRecord[], recordsLoading: boolean): {
  verified: RelationRecord[]
  firstReadDone: boolean
  unverified: (record: RelationRecord) => boolean
} {
  const connector = useConnector()
  const canVerify = hasClaimVerification(connector)
  const [stand, setStand] = useRequestState<Pruefstand>(anfrage)
  const leerUndGeladen = !recordsLoading && records.length === 0

  useEffect(() => {
    if (leerUndGeladen) {
      // Ein geladener, leerer Stand beendet das erste Lesen.
      setStand(anfrage, (prev) => (prev?.erstesLesenDurch ? prev : { verdicts: prev?.verdicts ?? EMPTY_VERDICTS, erstesLesenDurch: true }))
      return
    }
    if (records.length === 0) return
    if (!canVerify) {
      // Nichts zu pruefen: das erste Lesen endet mit dem geladenen Stand.
      if (!recordsLoading) setStand(anfrage, (prev) => (prev?.erstesLesenDurch ? prev : { verdicts: EMPTY_VERDICTS, erstesLesenDurch: true }))
      return
    }
    let cancelled = false
    const geladen = !recordsLoading
    ;(async () => {
      const entries: Array<readonly [string, ClaimVerdict | null]> = []
      for (const record of records) {
        const key = verdictKey(record)
        if (key === null) continue
        let verdict: ClaimVerdict | null
        try {
          verdict = await (connector as DataInterface & { verifyRecordClaim(r: RelationRecord): Promise<ClaimVerdict> }).verifyRecordClaim(record)
        } catch {
          // Ein abgelehnter Pruefer: Gab es fuer genau diesen Inhalt schon ein
          // Urteil dieser Anfrage, bleibt es (Neuabruf); sonst ist der
          // Datensatz invalid, nie eine unbehandelte Luecke.
          verdict = null
        }
        entries.push([key, verdict])
      }
      if (!cancelled) {
        startTransition(() => setStand(anfrage, (prev) => ({
          verdicts: new Map(entries.map(([key, verdict]) => [key, verdict ?? prev?.verdicts.get(key) ?? "invalid"] as const)),
          // Nur die Pruefung eines GELADENEN Stands beendet das erste Lesen.
          erstesLesenDurch: (prev?.erstesLesenDurch ?? false) || geladen,
        })))
      }
    })()
    return () => { cancelled = true }
  }, [anfrage, connector, canVerify, records, recordsLoading, leerUndGeladen, setStand])

  const verdicts = stand?.verdicts ?? EMPTY_VERDICTS
  const verified = useMemo(() => {
    if (!canVerify) return NO_RECORDS
    return records.filter((record) => {
      const key = verdictKey(record)
      if (key === null) return false
      const verdict = verdicts.get(key)
      return verdict === "valid" || verdict === "trusted"
    })
  }, [canVerify, records, verdicts])
  const firstReadDone = (stand?.erstesLesenDurch ?? false) || leerUndGeladen || (!canVerify && !recordsLoading)
  const unverified = useCallback(
    (record: RelationRecord) => {
      if (!canVerify) return false
      const key = verdictKey(record)
      return key !== null && !verdicts.has(key)
    },
    [canVerify, verdicts],
  )
  return { verified, firstReadDone, unverified }
}

/** The statement item, reactive — its wording decides which votes count. */
function useStatement(statementId: string): { statement: Item | null; loading: boolean } {
  const connector = useConnector()
  const observable = useMemo(() => connector.observeItem(statementId), [connector, statementId])
  const { data, isLoading } = useObservableSnapshot<Item | null>(observable, null)
  return { statement: data, loading: isLoading }
}

/**
 * Der zaehlende Wortlaut der Aussage: ihr Inhalts-Hash, sofern sie zaehlt
 * (Spec 08: Urteil positiv). Der Hash entsteht asynchron und gehoert zur
 * Anfrage (`useRequestState`): Ein Hash einer vorigen Aussage wird nie der
 * neuen zugeordnet, und er gilt nur fuer genau den Inhalt, aus dem er
 * berechnet wurde. `pending` heisst: Aussage, ihr Urteil oder ihr Hash
 * stehen noch aus — dann ist das erste Lesen nicht abgeschlossen.
 */
function useWording(anfrage: object, statementId: string): { statement: Item | null; contentHash: string | null; pending: boolean } {
  const { statement, loading } = useStatement(statementId)
  const statements = useMemo(() => (statement ? [statement] : []), [statement])
  // Das Urteil ueber die Aussage haengt am Inhalt (verdictKey) und am Connector.
  const standing = useItemStandings(statements).get(statementId)
  const counts = statement !== null && standingStateCounts(standing)
  const contentKey = counts ? jcsCanonicalize(itemContent(statement!)) : null
  const [stand, setStand] = useRequestState<{ key: string; hash: string | null }>(anfrage)

  useEffect(() => {
    if (statement === null || contentKey === null) return
    let cancelled = false
    ;(async () => {
      // Ein Fehler ist eine abgeschlossene Berechnung ohne verwendbaren Hash:
      // Das Laden endet, es zaehlt nichts, Stimmabgabe ist nicht moeglich.
      let hash: string | null
      let gescheitert = false
      try {
        hash = await itemContentHash(statement)
      } catch {
        hash = null
        gescheitert = true
      }
      // Ein gescheiterter Neuabruf behaelt einen schon berechneten Hash
      // desselben Inhalts; nur ein gescheiterter erster endet ohne Hash.
      if (!cancelled) startTransition(() => setStand(anfrage, (bisher) => (gescheitert && bisher?.key === contentKey && bisher.hash !== null ? bisher : { key: contentKey, hash })))
    })()
    return () => { cancelled = true }
  }, [anfrage, statement, contentKey, setStand])

  const contentHash = contentKey !== null && stand?.key === contentKey ? stand.hash : null
  const pending = loading || standing === "pending" || (contentKey !== null && stand?.key !== contentKey)
  return { statement, contentHash, pending }
}

/**
 * Vote rule 5 (resonance.md): of the verified votes, only those cast on the
 * CURRENT wording of a statement with a positive verdict count. The others
 * are votes for another version — shown to their voter, never counted.
 */
function useVotesForWording(anfrage: object, statementId: string, verifiedRecords: RelationRecord[]) {
  const { statement, contentHash, pending } = useWording(anfrage, statementId)
  const partition = useMemo(() => {
    const all = votesFromRelationRecords(verifiedRecords)
    const { counted } = partitionVotesByContent(all, contentHash)
    const countedIds = new Set(counted.map((vote) => vote.recordId))
    // Everything verified that does not count for this wording: votes for an
    // earlier version and votes without a hash. Shown to their voter only.
    return { counted, notCounted: all.filter((vote) => !countedIds.has(vote.recordId)) }
  }, [verifiedRecords, contentHash])
  return { statement, contentHash, wordingPending: pending, ...partition }
}

/** Aggregated vote distribution for a statement. */
export interface VoteSummary {
  green: number
  yellow: number
  red: number
  total: number
  /** The current user's stance, if any. */
  myVote?: VoteValue
  /** The current user's stance on an EARLIER wording (or a vote without a
      content hash): it does not count until they vote again (resonance.md,
      vote rule 5). */
  myVoteOtherVersion?: VoteValue
  /** „Ohne Stimme": members of the chosen person set who did not vote
      (resonance.md → Auswertung); absent when the set's size is unknown. */
  noVote?: number
}

/** Return value of useVotes hook. */
export interface UseVotesResult {
  data: VoteSummary
  /** Set or toggle the current user's vote. Same value = withdraw, different value = switch. */
  vote: (value: VoteValue) => Promise<void>
  /** First read: nothing known yet (records not read, or no verdict for this connector yet). */
  isLoading: boolean
  /**
   * The own vote is not known yet: first read, or a record of the current
   * user still awaits its verdict. Voting controls stay disabled meanwhile —
   * a neutral-looking button would otherwise withdraw an existing vote.
   */
  myVotePending: boolean
  /** Whether the current user can vote (authenticated + connector has the record writer). */
  canVote: boolean
}

/**
 * How does the resonance stand, and how do I vote?
 *
 * Hook for reading and casting votes on a statement (Resonance module).
 *
 * Votes are RELATION RECORDS written through the auth-bound relation store
 * (docs/spec/08-relation-records.md): `createdBy` comes from the authenticated
 * identity, the canonical hash id binds (voter, statement) — one record per
 * tuple, structurally. The read side accepts only validated records
 * (`votesFromRelationRecords`): endpoint bound to the author, at most one
 * counted vote per (statement, voter). A vote counts only for the current
 * wording of a statement with a positive verdict: it carries the wording's
 * content hash (`fields.contentHash`), and votes for an earlier wording show
 * up as `myVoteOtherVersion` for their voter. See
 * docs/spec/modules/resonance.md (vote rule 5).
 *
 * @answers `{data, isLoading, vote, canVote}`
 * @without empty — without signature verification no vote counts
 * @group relations
 * @see story rls-foundations-hooks--relations
 * @see spec docs/spec/08-relation-records.md
 */
export function useVotes(statementId: string): UseVotesResult {
  const connector = useConnector()
  const canRead = hasRelationRecords(connector)
  const recordsObservable = useMemo(
    () => (canRead
      ? connector.observeRelationRecords({ predicate: VOTE_PREDICATE, to: `item:${statementId}` })
      : null),
    [canRead, connector, statementId],
  )
  // Wert und `loaded` aus demselben Observable (Spec 02, Observable): Beim
  // Wechsel der Aussage oder des Connectors zeigt schon der erste Commit die
  // neue Quelle; ohne Faehigkeit sofort leer und nicht ladend.
  const { data: records, isLoading: recordsLoading } = useObservableSnapshot(recordsObservable, NO_RECORDS)

  // Der angemeldete Mensch ueber denselben Helfer: Beim Connectorwechsel gilt
  // schon im ersten Commit der neue (ohne Anmeldung: niemand).
  const userObservable = useMemo(() => (isAuthenticatable(connector) ? connector.observeCurrentUser() : null), [connector])
  const currentUserId = useObservableSnapshot<User | null>(userObservable, null).data?.id

  // Votes are identity-bound and transparent — never written as "anonymous".
  // Without Authenticatable there is no identity, hence no voting.
  const canWrite = hasRelationRecordWriter(connector)
  const anfrage = useRequestKey(connector, statementId, recordsObservable)
  const { verified: verifiedRecords, firstReadDone, unverified } = useRecordVerification(anfrage, records, recordsLoading)
  const { contentHash, counted: votes, notCounted, wordingPending } = useVotesForWording(anfrage, statementId, verifiedRecords)
  // Drei getrennte Dinge: erstes Lesen (noch nichts bekannt → `isLoading`),
  // eigene Stimme bekannt oder nicht (`myVotePending`) und die laufende
  // Nachpruefung neuer Datensaetze, waehrend der bestaetigte Zahlen sichtbar
  // bleiben. Unbekannt ist die eigene Stimme beim ersten Lesen und solange
  // ein Datensatz des eigenen Nutzers ungeprueft ist — eine fremde neue
  // Stimme aendert daran nichts.
  // Erstes Lesen: Stimmen geladen und geprueft UND der zaehlende Wortlaut
  // (Aussage, Urteil, Hash) bekannt.
  // Ohne Stimmen-Lesen (keine Quelle) gibt es nichts zu laden — sofort
  // geladen, keine Stimmen, keine Stimmabgabe, unabhaengig von der Aussage.
  const isLoading = recordsObservable !== null && (!firstReadDone || wordingPending)
  const myVotePending = useMemo(
    () => isLoading || (currentUserId !== undefined && records.some((record) => record.from === `global:${currentUserId}` && unverified(record))),
    [isLoading, currentUserId, records, unverified],
  )
  // Voting needs a COUNTING wording: the verified content hash of a statement
  // with a positive verdict — never a hash computed from unverified content.
  const canVote = canWrite && canRead && isAuthenticatable(connector) && currentUserId !== undefined && contentHash !== null

  // Optimistic overlay for the own vote: applied on click, dropped as soon as
  // the records observable reflects the write. Bound to the wording it was
  // cast on: once that wording no longer counts (changed content, lost
  // verdict), the overlay is void and never counts.
  // Gebunden an die Anfrage (Connector, Aussage, Quelle) und an den Wortlaut.
  // Die eigene Aktion gehoert dem Menschen, der geklickt hat: Die Nutzer-ID
  // ist Teil des Schluessels. Nach einem Nutzerwechsel am selben Connector
  // gilt der Eintrag nicht mehr — weder als Anzeige noch fuer spaete Setzer.
  const eigeneAnfrage = useRequestKey(anfrage, currentUserId)
  const [bound, setBound] = useRequestState<{ value: VoteValue | null; contentHash: string } | null>(eigeneAnfrage)
  const rawPending = bound ?? null
  const pending = rawPending !== null && rawPending.contentHash === contentHash ? rawPending : null

  const persistedMyVote = useMemo(
    () => (currentUserId ? votes.find((vote) => vote.voterId === currentUserId)?.value : undefined),
    [votes, currentUserId],
  )
  const myVote = pending ? pending.value ?? undefined : persistedMyVote

  useEffect(() => {
    if (!rawPending) return
    if (!pending || (pending.value ?? undefined) === persistedMyVote) setBound(eigeneAnfrage, null)
  }, [eigeneAnfrage, rawPending, pending, persistedMyVote, setBound])

  // Personenmenge (Auswertung): the numbers count only the chosen people;
  // the own stance (myVote) stays independent of it.
  const population = useResonancePopulation()
  const inPopulation = useCallback(
    (voterId: string | undefined) => population.people === null || (voterId !== undefined && population.people.has(voterId)),
    [population],
  )
  const summary: VoteSummary = useMemo(() => {
    const result: VoteSummary = { green: 0, yellow: 0, red: 0, total: 0 }
    for (const vote of votes) {
      if (pending && currentUserId && vote.voterId === currentUserId) continue
      if (!inPopulation(vote.voterId)) continue
      result[vote.value] += 1
      result.total += 1
    }
    if (pending?.value && inPopulation(currentUserId)) {
      result[pending.value] += 1
      result.total += 1
    }
    if (myVote) result.myVote = myVote
    // Only against a counting wording: on a statement without a positive
    // verdict nothing counts, and "earlier version" would be wrong.
    const mineElsewhere = currentUserId && !myVote && contentHash !== null
      ? notCounted.find((vote) => vote.voterId === currentUserId)?.value
      : undefined
    if (mineElsewhere) result.myVoteOtherVersion = mineElsewhere
    if (population.size !== null) result.noVote = Math.max(0, population.size - result.total)
    return result
  }, [votes, notCounted, contentHash, pending, currentUserId, myVote, inPopulation, population])

  // Latest-wins + write chain, mirroring use-reactions.
  const latestRef = useRef(0)
  const chainRef = useRef<Promise<void>>(Promise.resolve())

  const performVote = useCallback(async (value: VoteValue) => {
    if (!hasRelationRecordWriter(connector) || !hasRelationRecords(connector)) return
    if (!isAuthenticatable(connector)) return

    // The vote binds the wording on display (resonance.md → Aktionen) — the
    // verified, counting one. Without it there is nothing to vote on.
    if (contentHash === null) return

    const requestId = ++latestRef.current
    const fuer = eigeneAnfrage
    const setPending = (next: { value: VoteValue | null; contentHash: string } | null) => setBound(fuer, next)
    // Unmittelbar vor JEDEM Schreibaufruf: Ist noch der Mensch angemeldet, der
    // geklickt hat? Sonst bricht der Klick ab. Zwischen dieser Pruefung und
    // dem Schreiben bleibt ein Fenster, das nur der Connector schliessen kann.
    const nochDerselbe = async (userId: string) => (await connector.getCurrentUser())?.id === userId
    // Optimistic feedback from the rendered state; the WRITE decision below
    // uses freshly read records, so serialized double-clicks resolve against
    // the true current stance, not a stale render.
    setPending({ value: myVote === value ? null : value, contentHash })
    // Eine einzige Abschlussstelle (finally): Nur wenn alle Schreibvorgaenge
    // gelungen sind, bleibt der Eintrag stehen, bis der gespeicherte Stand ihn
    // einholt; jeder andere Ausgang nimmt ihn zurueck. Ueberholt ein neuerer
    // Klick, hat der ihn ersetzt.
    let gelungen = false

    try {
      const userId = currentUserId ?? (await connector.getCurrentUser())?.id
      if (userId === undefined) return
      const freshRecords = await connector.getRelationRecords({
        predicate: VOTE_PREDICATE,
        to: `item:${statementId}`,
      })
      if (latestRef.current !== requestId) return
      const existingMine = votesFromRelationRecords(freshRecords)
        .find((vote) => vote.voterId === userId)

      if (existingMine) {
        if (!(await nochDerselbe(userId))) return
        if (existingMine.value === value && existingMine.contentHash === contentHash) {
          // Same stance on the same wording again — withdraw the own vote.
          if (latestRef.current === requestId) setPending({ value: null, contentHash })
          await connector.deleteRelationRecord(existingMine.recordId)
        } else {
          // Stance change, or a vote for an earlier wording renewed: update
          // the OWN record — the canonical id stays stable.
          await connector.updateRelationRecord(existingMine.recordId, { fields: { value, contentHash } })
        }
        gelungen = true
        return
      }
      if (!(await nochDerselbe(userId))) return
      const created = await connector.createRelationRecord(voteRecordInput(userId, statementId, value, contentHash))
      // Idempotent create returns a PRE-EXISTING canonical record UNCHANGED —
      // including one with an invalid or missing fields.value (or a stale
      // hash) that the validated read path rightly ignores (#211). Detect the
      // mismatch and repair the OWN record, otherwise the optimistic vote
      // never converges.
      if (created.fields?.value !== value || created.fields?.contentHash !== contentHash) {
        if (!(await nochDerselbe(userId))) return
        await connector.updateRelationRecord(created.id, { fields: { value, contentHash } })
      }
      gelungen = true
    } catch {
      // Write or read failed: the overlay drops (finally).
    } finally {
      if (!gelungen && latestRef.current === requestId) setPending(null)
    }
  }, [connector, statementId, contentHash, myVote, currentUserId, eigeneAnfrage, setBound])

  const vote = useCallback((value: VoteValue) => {
    const next = chainRef.current.then(() => performVote(value))
    chainRef.current = next.catch(() => undefined)
    return next
  }, [performVote])

  // Aus `loaded` des Observables (Spec 02, Observable, Regel 4); ohne
  // RelationRecordCapable gibt es nichts zu laden.
  return { data: summary, vote, isLoading, myVotePending, canVote }
}

/** Voter entry for the transparent voter list — votes are transparent by design. */
export interface VoteUser {
  id: string
  displayName: string
  avatarUrl?: string
  value: VoteValue
}

export interface UseVoteUsersResult {
  data: VoteUser[]
  isLoading: boolean
}

/**
 * Who voted how?
 *
 * Reactive list of voters (with stance) for a statement: subscribes to the
 * vote records and re-resolves display names when the set changes.
 *
 * @answers `{data, isLoading}`
 * @without empty
 * @group relations
 * @see story rls-foundations-hooks--relations
 * @see spec docs/spec/08-relation-records.md
 */
export function useVoteUsers(statementId: string, enabled = true): UseVoteUsersResult {
  const connector = useConnector()
  const canRead = hasRelationRecords(connector)
  const recordsObservable = useMemo(
    () => (enabled && canRead
      ? connector.observeRelationRecords({ predicate: VOTE_PREDICATE, to: `item:${statementId}` })
      : null),
    [enabled, canRead, connector, statementId],
  )
  // Wert und `loaded` aus demselben Observable (Spec 02, Observable): Beim
  // Wechsel der Aussage oder des Connectors zeigt schon der erste Commit die
  // neue Quelle; ohne Faehigkeit sofort leer und nicht ladend.
  const { data: records, isLoading: recordsLoading } = useObservableSnapshot(recordsObservable, NO_RECORDS)

  // Eine Anfrage: Connector, Aussage und ob die Liste aktiv ist (die Quelle).
  const anfrage = useRequestKey(connector, statementId, enabled, recordsObservable)
  const { verified: verifiedRecords, firstReadDone } = useRecordVerification(anfrage, records, recordsLoading)
  const { counted, wordingPending } = useVotesForWording(anfrage, statementId, verifiedRecords)
  const population = useResonancePopulation()
  const votes = useMemo(
    () => counted
      .filter((vote) => population.people === null || population.people.has(vote.voterId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [counted, population],
  )

  // Aufgeloeste Namen je Person, gebunden an ihre Quelle (das Stimmen-
  // Observable): Eine andere Quelle zeigt nie die Namen der alten; ohne
  // Quelle (abgeschaltet, keine Faehigkeit) ist das Ergebnis sofort leer.
  // Die Liste entsteht immer aus den AKTUELL gezaehlten Stimmen — eine
  // zurueckgezogene Stimme verschwindet sofort, auch waehrend neue Namen
  // noch aufgeloest werden.
  type Name = { displayName: string; avatarUrl?: string }
  const [aufgeloest, setAufgeloest] = useRequestState<ReadonlyMap<string, Name>>(anfrage)
  const names = recordsObservable !== null ? aufgeloest ?? NO_NAMES : NO_NAMES
  const users = useMemo<VoteUser[]>(
    () => (recordsObservable === null
      ? NO_VOTE_USERS
      : votes.flatMap((vote) => {
          const name = names.get(vote.voterId)
          return name ? [{ id: vote.voterId, displayName: name.displayName, avatarUrl: name.avatarUrl, value: vote.value }] : []
        })),
    [recordsObservable, votes, names],
  )
  const namenStehenAus = votes.some((vote) => !names.has(vote.voterId))
  // Erst geladen, wenn die Stimmen gelesen, zum ersten Mal geprueft und ihre
  // Namen aufgeloest sind — waehrend der ersten Pruefung nicht „leer und fertig".
  const isLoading = recordsObservable !== null && (!firstReadDone || wordingPending || namenStehenAus)

  useEffect(() => {
    if (!recordsObservable) return
    const fehlend = [...new Set(votes.map((vote) => vote.voterId))].filter((id) => !names.has(id))
    if (fehlend.length === 0) return
    let cancelled = false
    ;(async () => {
      // Unabhaengige Nachfragen laufen parallel; scheitert eine, steht dort die Id.
      const aufgeloest = await Promise.all(fehlend.map(async (id) => {
        try {
          const user = hasUserLookup(connector) ? await connector.getUser(id) : null
          return [id, { displayName: user?.displayName ?? id, avatarUrl: user?.avatarUrl }] as const
        } catch {
          return [id, { displayName: id }] as const
        }
      }))
      if (!cancelled) setAufgeloest(anfrage, new Map([...names, ...aufgeloest]))
    })()
    return () => { cancelled = true }
  }, [anfrage, connector, recordsObservable, votes, names, setAufgeloest])

  return { data: users, isLoading }
}
