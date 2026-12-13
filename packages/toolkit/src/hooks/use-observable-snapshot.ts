import { startTransition, useCallback, useMemo, useSyncExternalStore } from "react"
import type { Observable } from "@real-life/data-interface"

/** Ein Stand des Observables: Wert und Ladezustand, als EIN Objekt. */
interface Snapshot<T> {
  value: T
  loaded: boolean
}

/**
 * Der Stand je Observable. Er wird nur erneuert, wenn die Quelle sich meldet
 * (oder sich zwischen erstem Lesen und Abo nachweislich geaendert hat) —
 * nie beim blossen Lesen. Eine Quelle, deren Getter bei jedem Lesen ein
 * neues Array liefert (die Relations-Fassade), bleibt so zwischen zwei
 * Benachrichtigungen dieselbe Referenz: kein Folge-Effekt, kein Commit.
 */
const stand = new WeakMap<Observable<unknown>, Snapshot<unknown>>()

function lies<T>(observable: Observable<T>): Snapshot<T> {
  return { value: observable.current, loaded: observable.loaded !== false }
}

function standVon<T>(observable: Observable<T>): Snapshot<T> {
  let snapshot = stand.get(observable) as Snapshot<T> | undefined
  if (!snapshot) {
    snapshot = lies(observable)
    stand.set(observable, snapshot)
  }
  return snapshot
}

/**
 * Hat sich die Quelle seit dem gemerkten Stand geaendert? Erst die
 * Referenz, dann flach je Element, zuletzt der Inhalt — eine Fassade
 * erzeugt bei jedem Lesen neue Objekte mit demselben Inhalt. Laeuft nur
 * beim Abonnieren, nie je Render.
 */
function geaendert<T>(alt: Snapshot<T>, neu: Snapshot<T>): boolean {
  if (alt.loaded !== neu.loaded) return true
  const a = alt.value as unknown
  const b = neu.value as unknown
  if (Object.is(a, b)) return false
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => Object.is(x, b[i]))) return false
  try {
    return JSON.stringify(a) !== JSON.stringify(b)
  } catch {
    return true
  }
}

/**
 * Wert und Ladezustand eines Observables in React — die eine Naht zwischen
 * Observable und Hooks (Spec 02, Observable, Regeln 3 und 4).
 *
 * `useSyncExternalStore` liest einen Stand `{ value, loaded }`, der zwischen
 * zwei Benachrichtigungen der Quelle dieselbe Identitaet behaelt; ein reiner
 * `loaded`-Wechsel (`markLoaded` mit unveraendertem Wert) ist ein neuer
 * Stand. Wechselt die Quelle, liest schon der erste Commit die neue; ohne
 * Quelle (`null`) ist das Ergebnis `empty` und nicht ladend. Ein fehlendes
 * `loaded` gilt als geladen.
 */
export function useObservableSnapshot<T>(observable: Observable<T> | null, empty: T): { data: T; isLoading: boolean } {
  const leer = useMemo<Snapshot<T>>(() => ({ value: empty, loaded: true }), [empty])

  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!observable) return () => {}
      // Mehrere Hooks auf derselben Quelle hoeren dieselbe Meldung: Der Stand
      // wird nur einmal erneuert, alle lesen dann denselben.
      const melden = (value: T) => {
        const bisher = standVon(observable)
        const loaded = observable.loaded !== false
        if (!Object.is(bisher.value, value) || bisher.loaded !== loaded) stand.set(observable, { value, loaded })
        startTransition(onChange)
      }
      const unsubscribe = observable.subscribe(melden)
      // Zwischen erstem Lesen und Abo kann sich die Quelle geaendert haben.
      const gemerkt = standVon(observable)
      const jetzt = lies(observable)
      if (geaendert(gemerkt, jetzt)) {
        stand.set(observable, jetzt)
        onChange()
      }
      return unsubscribe
    },
    [observable],
  )
  const getSnapshot = useCallback(() => (observable ? standVon(observable) : leer), [observable, leer])

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return { data: snapshot.value, isLoading: !snapshot.loaded }
}
