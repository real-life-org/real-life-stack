import { startTransition, useEffect, useRef, useState } from "react"
import type { Observable } from "@real-life/data-interface"

/**
 * Wert und Ladezustand eines Observables, beide aus DEMSELBEN Observable und
 * bei jedem Render frisch gelesen (Spec 02, Observable, Regeln 3 und 4).
 *
 * Wechselt die Quelle (anderes Item, anderer Connector, Faehigkeit weg),
 * zeigt so schon der erste Commit den Stand der neuen — nie die Daten der
 * alten mit dem `loaded` der neuen. Ohne Quelle (`null`) ist das Ergebnis
 * sofort `empty` und nicht ladend. Ein fehlendes `loaded` gilt als geladen.
 *
 * Das Abo stoesst nur neues Rendern an, auch wenn allein `loaded` kippt
 * (`markLoaded` meldet denselben Wert). Nach dem Abonnieren wird nur dann
 * nachgerendert, wenn sich zwischen Render und Abo wirklich etwas geaendert
 * hat.
 */
export function useObservableSnapshot<T>(observable: Observable<T> | null, empty: T): { data: T; isLoading: boolean } {
  const [, setTick] = useState(0)
  const data = observable ? observable.current : empty
  const isLoading = observable?.loaded === false
  const gesehen = useRef({ data, isLoading })
  gesehen.current = { data, isLoading }

  useEffect(() => {
    if (!observable) return
    const neu = () => startTransition(() => setTick((n) => n + 1))
    const unsubscribe = observable.subscribe(neu)
    if (observable.current !== gesehen.current.data || (observable.loaded === false) !== gesehen.current.isLoading) neu()
    return unsubscribe
  }, [observable])

  return { data, isLoading }
}
