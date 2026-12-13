import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react"

/**
 * Der Schluessel einer Anfrage: dasselbe Objekt, solange keiner der Teile
 * sich aendert (Connector, Item, Quelle, aktiv ja/nein …). Aendert sich ein
 * Teil, ist es eine neue Anfrage.
 *
 * Bedingung: Die Teile sind stabil — primitive Werte oder Referenzen, die
 * zwischen zwei Renders gleich bleiben, solange sich inhaltlich nichts
 * aendert (verglichen wird mit `Object.is`). Ein neues, inhaltlich gleiches
 * Objekt je Render ergaebe je Render eine neue Anfrage: Der Zustand ginge
 * verloren, und ein nachladender Effekt wuerde die Arbeit wiederholen.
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
 * Wechsel. Der Setzer nimmt den Schluessel, fuer den das Ergebnis gilt, und
 * nimmt nur Ergebnisse der AKTIVEN Anfrage an; ein spaetes Ergebnis einer
 * abgeloesten Anfrage wird verworfen.
 *
 * Gueltig ist die zuletzt COMMITTETE Anfrage — nie schon die gerenderte:
 * - Gerendert, aber nicht committet (eine Transition suspendiert): Die
 *   sichtbare Anfrage bleibt gueltig, ihr Ergebnis wird angenommen.
 * - Verdeckt (Suspense-Fallback, `<Activity mode="hidden">`): Effekte sind
 *   abgeschaltet, State und Anfrage bleiben; ein Ergebnis wird angenommen und
 *   ist beim Wiedereinblenden zu sehen. Das Abschalten eines Effekts allein
 *   entwertet nichts.
 * - Unmountet: Die Instanz ist weg; React verwirft Aktualisierungen an ihr.
 */
export function useRequestState<T>(key: object): [
  value: T | undefined,
  set: (forKey: object, next: T | ((previous: T | undefined) => T)) => void,
] {
  const [state, setState] = useState<{ key: object; value: T } | null>(null)
  // Die zuletzt committete Anfrage. Kein Aufraeumen: Ein verdeckter Baum
  // schaltet seine Effekte ab, bleibt aber dieselbe Anfrage.
  const aktiv = useRef<object | null>(null)
  useLayoutEffect(() => {
    aktiv.current = key
  }, [key])
  const set = useCallback((forKey: object, next: T | ((previous: T | undefined) => T)) => {
    if (forKey !== aktiv.current) return
    setState((previous) => {
      const prior = previous?.key === forKey ? previous.value : undefined
      const value = typeof next === "function" ? (next as (p: T | undefined) => T)(prior) : next
      return { key: forKey, value }
    })
  }, [])
  return [state?.key === key ? state.value : undefined, set]
}
