// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// jsdom has no matchMedia; AdaptivePanel queries it for its mode decision.
vi.stubGlobal("matchMedia", (query: string) => ({
  matches: false,
  media: query,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  onchange: null,
  dispatchEvent: () => false,
}))
import type { DataInterface, Item, User } from "@real-life/data-interface"
import { ProfilePanelHost } from "./App"

const ME: User = { id: "user-me", displayName: "Anton" }

function personItem(bio: string): Item {
  return {
    id: ME.id,
    type: "person",
    createdAt: "2026-08-05T10:00:00.000Z",
    createdBy: ME.id,
    data: { displayName: "Anton", bio },
  }
}

/** ProfileCapable-Fake: die Bio lebt im Profil-Item, nicht im User-Objekt. */
function makeConnector(bio: string) {
  const item = personItem(bio)
  return {
    getMyProfile: async () => item,
    observeMyProfile: () => ({ current: item, subscribe: () => () => {} }),
    updateMyProfile: async () => item,
    setFieldVisibility: async () => {},
    getPublicProfile: async () => null,
    syncProfile: async () => {},
    isProfileSyncPending: () => ({ current: false, subscribe: () => () => {} }),
    // Freigaben gehören seit Spec 12 Regel 14 zum ProfileCapable-Vertrag und
    // werden von hasProfile() geprüft — ein Fake ohne sie ist kein Fake dieses
    // Vertrags mehr.
    observeProfileShares: () => ({ current: {}, subscribe: () => () => {} }),
    acceptSpace: async () => {},
    declineSpace: async () => {},
    shareProfile: async () => {},
    revokeProfileShare: async () => {},
    getAuthState: () => ({ current: { status: "authenticated" as const, user: ME }, subscribe: () => () => {} }),
    getAuthMethods: () => [],
    authenticate: async () => ME,
    logout: async () => {},
    getCurrentUser: async () => ME,
    observeCurrentUser: () => ({ current: ME, subscribe: () => () => {} }),
    getUser: async () => null,
    init: async () => {},
    dispose: async () => {},
    getItems: async () => [],
    getItem: async () => null,
    observe: () => ({ current: [], subscribe: () => () => {} }),
    observeItem: () => ({ current: null, subscribe: () => () => {} }),
  } as unknown as DataInterface
}

let root: Root | null = null
let host: HTMLElement | null = null

afterEach(() => {
  act(() => root?.unmount())
  host?.remove()
  root = null
  host = null
})

describe("ProfilePanelHost — eigene Bio kommt aus dem Profil-Item", () => {
  it("zeigt die gespeicherte Bio beim Öffnen des eigenen Profils (kein hartes '')", async () => {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ProfilePanelHost
          userId={ME.id}
          currentUser={ME}
          connector={makeConnector("Baut Netze in Kassel")}
          onSaveProfile={async () => {}}
          onClose={() => {}}
        />,
      )
    })
    await act(async () => { await Promise.resolve() })
    const bioField = [...document.querySelectorAll("input, textarea")]
      .find((el) => (el as HTMLInputElement).value?.includes("Baut Netze in Kassel"))
    const bioText = document.body.textContent?.includes("Baut Netze in Kassel")
    expect(bioField || bioText, "gespeicherte Bio sichtbar").toBeTruthy()
  })

  it("ein rejectender Profil-Read crasht das Panel nicht (kein unhandledrejection)", async () => {
    const connector = makeConnector("egal")
    ;(connector as unknown as { getMyProfile: () => Promise<never> }).getMyProfile =
      () => Promise.reject(new Error("Profil-Backend down"))
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ProfilePanelHost
          userId={ME.id}
          currentUser={ME}
          connector={connector}
          onSaveProfile={async () => {}}
          onClose={() => {}}
        />,
      )
    })
    await act(async () => { await Promise.resolve() })
    // Panel steht (kein Crash): das Edit-Formular ist gerendert und der Name
    // kommt aus dem User-Objekt (der rejectende Read wird nur geloggt).
    expect(document.body.textContent).toContain("About me")
    expect([...document.querySelectorAll("input")].some((el) => el.value === "Anton")).toBe(true)
  })
})

/**
 * Das eigene Profil ist nur mit `ProfileCapable` ein Editor. Ohne die
 * Faehigkeit hat Speichern kein Ziel — das Formular schloesse wie nach
 * Erfolg und behielte nichts. Auch ein `?profile=<eigene ID>` in der URL
 * oeffnet dann die Leseansicht (Spec 03; Spec 12).
 */
describe("ProfilePanelHost — eigenes Profil ohne ProfileCapable", () => {
  function ohneProfil() {
    const full = makeConnector("egal") as unknown as Record<string, unknown>
    for (const key of ["getMyProfile", "observeMyProfile", "updateMyProfile", "setFieldVisibility", "getPublicProfile", "syncProfile", "isProfileSyncPending", "observeProfileShares", "acceptSpace", "declineSpace", "shareProfile", "revokeProfileShare"]) delete full[key]
    return full as unknown as DataInterface
  }
  async function zeige(connector: DataInterface) {
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(<ProfilePanelHost userId={ME.id} currentUser={ME} connector={connector} onSaveProfile={async () => {}} onClose={() => {}} />)
    })
    await act(async () => { await Promise.resolve() })
  }
  const nameFeld = () => [...document.querySelectorAll("input")].find((el) => el.value === "Anton") ?? null

  it("mit ProfileCapable oeffnet das eigene Profil als Editor", async () => {
    await zeige(makeConnector("egal"))
    expect(nameFeld()).not.toBeNull()
  })

  it("ohne ProfileCapable oeffnet das eigene Profil lesend", async () => {
    await zeige(ohneProfil())
    expect(document.body.textContent).toContain("Anton")
    expect(nameFeld()).toBeNull()
  })
})
