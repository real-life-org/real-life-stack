import { describe, expect, it } from "vitest"

import { createObservable } from "../src/index.js"
import type { Item, Observable } from "../src/index.js"
import { expectCreateReported, expectUpdateReplaces } from "../src/testing/contract-suite.js"

/**
 * Der Meldungsnachweis der Contract-Suite (Spec 02, Observable, Regel 7)
 * gegen absichtlich falsche Observables: Er darf nur bestehen, wenn eine
 * MELDUNG den neuen Stand traegt — nicht, wenn die Quelle nach der Meldung
 * still nachzieht. Die Suite selbst kennt keine Zeitannahme und wartet auf
 * die Meldung; hier zeigt eine kurze Frist, dass sie nicht besteht.
 */

const item = (id: string, title: string): Item => ({ id, type: "note", createdBy: "u1", createdAt: "2026-12-01T10:00:00.000Z", data: { title } })

/** "bestanden", "gescheitert" (Erwartung verletzt) oder "haengt" (keine passende Meldung). */
async function ausgang(pruefung: Promise<void>): Promise<string> {
  return Promise.race([
    pruefung.then(() => "bestanden", () => "gescheitert"),
    new Promise<string>((resolve) => setTimeout(() => resolve("haengt"), 200)),
  ])
}

/** Ein Observable, dessen Stand und Meldungen der Test von Hand fuehrt. */
function vonHand<T>(start: T) {
  let current = start
  const beobachter = new Set<() => void>()
  const observable: Observable<T> = {
    get current() { return current },
    loaded: true,
    subscribe(cb) { beobachter.add(cb); return () => beobachter.delete(cb) },
  }
  return {
    observable,
    setze: (wert: T) => { current = wert },
    melde: () => { for (const cb of [...beobachter]) cb() },
  }
}

describe("Meldungsnachweis: Anlegen", () => {
  it("ein korrektes Observable besteht", async () => {
    const q = createObservable<Item[]>([])
    const pruefung = expectCreateReported(q, async () => {
      const neu = item("n1", "a")
      q.set([neu])
      return neu
    })
    expect(await ausgang(pruefung)).toBe("bestanden")
  })

  it("Gegenprobe: meldet eine frische, noch leere Liste und fuegt das Item danach still in DIESELBE Liste ein", async () => {
    const q = vonHand<Item[]>([])
    const pruefung = expectCreateReported(q.observable, async () => {
      const neu = item("n1", "a")
      const frisch: Item[] = []
      q.setze(frisch)
      q.melde()
      frisch.push(neu)
      return neu
    })
    expect(await ausgang(pruefung)).not.toBe("bestanden")
  })
})

describe("Meldungsnachweis: Aktualisieren", () => {
  it("ein korrektes Observable besteht", async () => {
    const alt = item("i1", "alt")
    const liste = createObservable<Item[]>([alt])
    const einzeln = createObservable<Item | null>(alt)
    const pruefung = expectUpdateReplaces(liste, einzeln, "i1", "alt", "neu", async () => {
      const neu = item("i1", "neu")
      liste.set([neu])
      einzeln.set(neu)
    })
    expect(await ausgang(pruefung)).toBe("bestanden")
  })

  it("Gegenprobe: meldet neue Objekte mit Titel alt und mutiert sie danach still auf neu", async () => {
    const alt = item("i1", "alt")
    const liste = vonHand<Item[]>([alt])
    const einzeln = vonHand<Item | null>(alt)
    const pruefung = expectUpdateReplaces(liste.observable, einzeln.observable, "i1", "alt", "neu", async () => {
      const neuInListe = item("i1", "alt")
      const neuEinzeln = item("i1", "alt")
      liste.setze([neuInListe])
      einzeln.setze(neuEinzeln)
      liste.melde()
      einzeln.melde()
      ;(neuInListe.data as { title: string }).title = "neu"
      ;(neuEinzeln.data as { title: string }).title = "neu"
    })
    expect(await ausgang(pruefung)).not.toBe("bestanden")
  })
})
