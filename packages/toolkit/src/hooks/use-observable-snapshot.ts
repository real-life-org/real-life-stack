import { startTransition, useCallback, useMemo, useSyncExternalStore } from "react"
import type { Observable } from "@real-life/data-interface"

/** Ein Stand des Observables: Wert und Ladezustand, als EIN Objekt. */
interface Snapshot<T> {
  value: T
  loaded: boolean
}

/**
 * Wert und Ladezustand eines Observables in React — die eine Naht zwischen
 * Observable und Hooks (Spec 02, Observable, Regeln 3, 4 und 7).
 *
 * `useSyncExternalStore` liest `current` und `loaded` der Quelle. Stabil ist
 * der Stand, weil die Quelle es ist: `current` liefert zwischen zwei
 * Aenderungen dieselbe Referenz (Regel 7). Das Paar `{ value, loaded }` wird
 * nur dann neu gebildet, wenn sich einer der beiden gerade gelesenen Werte
 * vom zuletzt gelesenen desselben Getters unterscheidet — ein reiner `loaded`-Wechsel ist
 * damit ein neuer Stand. Gemerkt wird nichts ueber die Lebenszeit der
 * Komponente hinaus; ein erneutes Mounten liest die Quelle, wie sie jetzt
 * ist. Ohne Quelle (`null`) ist das Ergebnis `empty` und nicht ladend; ein
 * fehlendes `loaded` gilt als geladen.
 *
 * Bricht eine Quelle Regel 7 (neue Referenz bei jedem Lesen), gleicht der
 * Helfer das nicht aus: React meldet dann einen ungecachten Snapshot und
 * bricht mit „Maximum update depth exceeded" ab.
 */
export function useObservableSnapshot<T>(observable: Observable<T> | null, empty: T): { data: T; isLoading: boolean } {
  const subscribe = useCallback(
    (onChange: () => void) => (observable ? observable.subscribe(() => startTransition(onChange)) : () => {}),
    [observable],
  )
  // Jeder Getter haelt SEINEN letzten Stand in seiner Closure, nicht in einem
  // gemeinsamen Ref der Komponente: Liest eine (suspendierte) Transition schon
  // eine andere Quelle, liefert der Getter der sichtbaren Quelle weiter
  // dasselbe Objekt (Reacts Vertrag fuer `useSyncExternalStore`).
  const getSnapshot = useMemo(() => {
    let zuletzt: Snapshot<T> | null = null
    return (): Snapshot<T> => {
      const value = observable ? observable.current : empty
      const loaded = observable ? observable.loaded !== false : true
      if (zuletzt && Object.is(zuletzt.value, value) && zuletzt.loaded === loaded) return zuletzt
      zuletzt = { value, loaded }
      return zuletzt
    }
  }, [observable, empty])

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return { data: snapshot.value, isLoading: !snapshot.loaded }
}
