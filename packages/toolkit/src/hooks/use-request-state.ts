import { useCallback, useMemo, useRef, useState } from "react"

/**
 * Der Schluessel einer Anfrage: dasselbe Objekt, solange keiner der Teile
 * sich aendert (Connector, Item, Quelle, aktiv ja/nein …). Aendert sich ein
 * Teil, ist es eine neue Anfrage.
 */
export function useRequestKey(...parts: unknown[]): object {
  // Die Teile SIND die Abhaengigkeiten.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => ({ parts }), parts)
}

/**
 * Zustand, der zu genau einer Anfrage gehoert — fuer alles, was asynchron aus
 * einer Anfrage folgt (Urteile, aufgeloeste Namen, Antworten, ein
 * optimistischer Eintrag). Gelesen wird er nur fuer den aktuellen Schluessel;
 * fuer eine andere Anfrage ist er `undefined`, schon im ersten Commit nach dem
 * Wechsel. Der Setzer nimmt den Schluessel, fuer den das Ergebnis gilt: Ein
 * spaetes Ergebnis einer alten Anfrage wird verworfen und nie der neuen
 * zugeordnet.
 */
export function useRequestState<T>(key: object): [
  value: T | undefined,
  set: (forKey: object, next: T | ((previous: T | undefined) => T)) => void,
] {
  const [state, setState] = useState<{ key: object; value: T } | null>(null)
  const aktuell = useRef(key)
  aktuell.current = key
  const set = useCallback((forKey: object, next: T | ((previous: T | undefined) => T)) => {
    if (forKey !== aktuell.current) return
    setState((previous) => {
      const prior = previous?.key === forKey ? previous.value : undefined
      const value = typeof next === "function" ? (next as (p: T | undefined) => T)(prior) : next
      return { key: forKey, value }
    })
  }, [])
  return [state?.key === key ? state.value : undefined, set]
}
