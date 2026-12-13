import { useMemo } from "react"
import type { AuthState, User } from "@real-life/data-interface"
import { isAuthenticatable } from "@real-life/data-interface"
import { useConnector } from "./connector-context"
import { useObservableSnapshot } from "./use-observable-snapshot"

/**
 * Anmeldung ist eine Fähigkeit, kein Muss (`Authenticatable`). Ein Connector,
 * der nur liest, hat keine — „niemand angemeldet" ist dann die wahre Antwort,
 * kein Fehler. Deshalb antworten die lesenden Hooks hier leer, statt zu werfen.
 * Nur `useCurrentUser` besteht weiter auf der Fähigkeit: wer den angemeldeten
 * Menschen ohne Fallunterscheidung braucht, soll es früh merken.
 */
function useAuthConnector() {
  const connector = useConnector()
  if (!isAuthenticatable(connector)) {
    throw new Error("Connector does not support authentication")
  }
  return connector
}

/**
 * Who am I, if anyone at all?
 *
 * Like {@link useCurrentUser}, but a connector without authentication yields no
 * user instead of throwing. For code that only needs to know *whether* someone
 * is signed in, e.g. permission checks on a read-only connector.
 *
 * @answers `{data, isLoading}`
 * @without null
 * @group people
 * @see story rls-foundations-hooks--people
 * @see spec docs/spec/04-items-relations-groups-spaces.md
 */
export function useOptionalCurrentUser(): { data: User | null; isLoading: boolean } {
  const connector = useConnector()
  const observable = useMemo(
    () => (isAuthenticatable(connector) ? connector.observeCurrentUser() : null),
    [connector],
  )
  const authObservable = useMemo(
    () => (isAuthenticatable(connector) ? connector.getAuthState() : null),
    [connector],
  )
  const { data } = useObservableSnapshot(observable, null)
  const { data: authState } = useObservableSnapshot<AuthState | null>(authObservable, null)
  // „Laedt" heisst: die Anmeldung steht noch aus (`getAuthState()` →
  // `loading`). Ein `null` nach dem Abmelden ist ein gueltiger, geladener
  // Stand; ohne Auth-Faehigkeit gibt es nichts zu laden.
  return { data, isLoading: authState?.status === "loading" }
}

/**
 * Who am I? For surfaces that make no sense without sign-in.
 *
 * @answers `{data, isLoading}`
 * @without throws on render
 * @group people
 * @see story rls-foundations-hooks--people
 * @see spec docs/spec/04-items-relations-groups-spaces.md
 */
export function useCurrentUser() {
  const connector = useAuthConnector()
  const observable = useMemo(() => connector.observeCurrentUser(), [connector])
  const authObservable = useMemo(() => connector.getAuthState(), [connector])
  const { data } = useObservableSnapshot<User | null>(observable, null)
  const { data: authState } = useObservableSnapshot<AuthState>(authObservable, { status: "loading" })
  // „Laedt" nur, solange die Anmeldung aussteht (`loading`); abgemeldet ist
  // `null` ein geladener Stand, auch beim Start.
  return { data, isLoading: authState.status === "loading" }
}
