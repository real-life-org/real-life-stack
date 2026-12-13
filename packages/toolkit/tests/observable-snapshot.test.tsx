// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi } from "vitest"
import { createObservable, type Observable } from "@real-life/data-interface"

/**
 * Reacts Vertrag fuer `useSyncExternalStore`: Ein unveraenderter Getter
 * liefert fuer einen unveraenderten Store dasselbe Objekt. Liest eine
 * (suspendierte) Transition schon die Quelle B, darf der Getter von A danach
 * kein anderes Objekt liefern als vorher (Astra, Runde 4). Der Test haelt
 * die Getter fest, die der Hook React uebergibt, und ruft sie direkt auf.
 */
const getter: Array<() => unknown> = []
vi.mock("react", async (original) => {
  const react = await original<typeof import("react")>()
  return {
    ...react,
    useSyncExternalStore: <T,>(subscribe: (cb: () => void) => () => void, getSnapshot: () => T, getServer?: () => T) => {
      if (!getter.includes(getSnapshot)) getter.push(getSnapshot)
      return react.useSyncExternalStore(subscribe, getSnapshot, getServer)
    },
  }
})

const { useObservableSnapshot } = await import("../src/hooks/use-observable-snapshot")

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe("useObservableSnapshot: jeder Getter behaelt seinen eigenen letzten Stand", () => {
  it("A lesen, B lesen, A erneut lesen: A liefert dasselbe Objekt wie vorher", async () => {
    const A = createObservable<string[]>(["a"])
    const B = createObservable<string[]>(["b"])
    function Leser({ quelle }: { quelle: Observable<string[]> }) {
      useObservableSnapshot(quelle, [] as string[])
      return null
    }
    const host = document.createElement("div")
    const root = createRoot(host)
    getter.length = 0
    await act(async () => root.render(createElement(Leser, { quelle: A })))
    const getA = getter[0]!
    const vorher = getA()
    // Eine Transition (hier ein gewoehnlicher Render) liest B mit SEINEM Getter.
    await act(async () => root.render(createElement(Leser, { quelle: B })))
    const getB = getter.find((g) => g !== getA)!
    expect(getB()).not.toBe(vorher)
    // A ist unveraendert: Sein Getter liefert dasselbe Objekt wie zuvor.
    expect(getA()).toBe(vorher)
    await act(async () => root.unmount())
  })
})
