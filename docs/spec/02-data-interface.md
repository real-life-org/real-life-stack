# DataInterface Core

**Status:** Normativer Entwurf v0.1

Diese Spec beschreibt den kleinsten gemeinsamen RLS-Vertrag zwischen UI, Hooks und Connectoren. Der Core ist bewusst klein und read-only. Alles, was schreibt, authentifiziert, Gruppen verwaltet, Relations auflöst oder Trust-Daten bereitstellt, liegt in separaten Capabilities.

Code-Referenz: `packages/data-interface/src/index.ts`

## Zweck

`DataInterface` macht RLS backend-agnostisch:

```text
App Shell / Space Modules -> hooks -> DataInterface -> connector -> data source
```

Eine UI-Fläche darf gegen diesen Vertrag arbeiten, ohne zu wissen, ob die Daten aus Mock-Daten, IndexedDB, GraphQL, Supabase, WoT/Yjs oder einer anderen Quelle kommen.

## Core Types

### Item

Ein `Item` ist die generische Datenstruktur des RLS.

```ts
interface Item {
  id: string
  type: string
  createdAt: string
  createdBy: string
  "@context"?: string[]
  schema?: string
  schemaVersion?: number
  data: Record<string, unknown>
  relations?: Relation[]
  tags?: string[]
  _source?: string
  /** Space, in dem diese Instanz liegt; vom Connector beim Lesen gesetzt, kein Inhalt. `null` = global, fehlt = unbekannt. */
  spaceId?: string | null
}
```

Regeln:

1. `createdAt` ist ein String, kein `Date`-Objekt: ein Zeitpunkt nach RFC 3339 (`date-time`) mit Zeitzone (`Z` oder Offset) und ohne Sekunde 60. Reine Datumswerte und Zeiten ohne Zone sind kein Zeitpunkt; ein solcher Wert gilt beim Ordnen als ältester ([reaktivitaet.md → Pagination](reaktivitaet.md#8-pagination-limit)).
2. Fachliche Felder liegen in `data`, nicht top-level. Ausnahmen: `@context`, `tags`, `relations` — orthogonale Achsen, nicht Inhalt.
3. `tags` ist eine top-level Liste von String- oder URN-Identifiern. Siehe [07-tags.md](07-tags.md).
4. `type` ist offen. RLS kennt Beispiele wie `task`, `event`, `post`, `place`, `person`, `comment` oder `reaction`, aber Connectoren dürfen weitere Typen liefern.
5. `@context` deklariert die aktiven Vocabularies. Siehe [06-schema-composition.md](06-schema-composition.md).
6. `schema` und `schemaVersion` können maschinenlesbare Schemata anzeigen, sind aber nicht erforderlich.
7. `_source` ist ein optionaler Hinweis auf die Datenquelle; UI darf daraus keine Trust-Aussage ableiten.
8. `spaceId` sagt, in welchem Space diese Instanz liegt. Es ist eine Angabe des Connectors über den Ort der Ablage, kein Inhalt. Siehe [Space einer Instanz](#space-einer-instanz).

### Space einer Instanz

**Status:** Normativer Entwurf (01.10.2026). Noch nicht umgesetzt; der Übergang steht unten.

Ein Item liegt in genau einem Space oder ist global. Wo es liegt, weiß nur der Connector: Er hat es aus einem Dokument, einer Tabelle oder einer Zuordnung dieses Space gelesen. Diese Angabe gehört an die gelesene Instanz und wird nicht nebenher nachgeschlagen.

Das Feld heißt `spaceId`, weil der Stack einen Kreis als *space* baut; RLTP baut ihn als *group* (Begriffsregister `meta/terms`, `rls:space` ≡ `rltp:Group`). Ältere Namen der Schnittstelle (`ItemFilter.group`, `getItemGroupId`, `ScopedActivityEntry.groupId`) meinen dieselbe Id.

`spaceId` hat drei Zustände:

| Wert | Bedeutung |
|---|---|
| Id | Die Instanz liegt in diesem Space: die Id einer Group oder die Id des persönlichen Space. |
| `null` | Die Instanz ist global: Sie liegt in keinem Space, und der Connector rechnet sie jedem Space zu ([Lesen in einem bestimmten Space](#lesen-in-einem-bestimmten-space-group), Regel 3), etwa globale `feature`-Items. |
| Feld fehlt | Unbekannt. Niemand weiß, wo die Instanz liegt. |

Regeln:

1. **Pflicht beim Lesen.** Jedes Item, das ein Connector liefert, MUSS `spaceId` tragen, als Id oder `null`. Das gilt für `getItems`, `getItem`, `observe` und `observeItem` und für jede andere Lesemethode, die Items liefert: Relation-Records ([08](08-relation-records.md)), Kommentare, Reaktionen, `observeRelatedItems` und Subjects des Activity-Logs ([10](10-activity-log.md)).
2. **Aus der Ablage.** Die Id ist die des Space, aus dessen Ablage der Connector die Instanz gelesen hat, in derselben Form wie `ItemFilter.group` ([Lesen in einem bestimmten Space](#lesen-in-einem-bestimmten-space-group), Regel 2). `null` steht nur für eine Instanz, die laut Ablage global ist.
3. **Persönlicher Space mit Id.** Ein Connector mit persönlichem Space („Privat“) MUSS ihm eine Id geben (`ItemGroupCapable.getPersonalGroupId()`). Persönliche Items tragen diese Id, nie `null`. Das gilt auch für Mock und Local.
4. **Nicht raten.** Kennt der Connector den Space einer Instanz nicht aus ihrer Ablage, MUSS er das Feld weglassen. Er DARF NICHT `null`, den geöffneten Space, den einzigen oder ersten passenden Space oder das Ergebnis einer Suche nach der nackten `id` einsetzen. Ein fehlendes Feld an einer gelieferten Instanz ist ein Fehler des Connectors; die Contract-Suite meldet ihn.
5. **Unbekannt schließt.** Eine Instanz ohne `spaceId` ist für jede Space-Prüfung unbekannt. Der Auflöser für Kanten-Ziele (`resolveTarget`, [06 → Verhältnis zu Relations](06-schema-composition.md#verhältnis-zu-relations)) lehnt sie ab: Als Träger hat sie kein `item:`-Ziel, als Kandidat ist sie kein Ziel. Eine Fläche DARF den fehlenden Wert NICHT ergänzen, auch nicht durch `null` ([04 → Space einer Instanz und Kanten-Ziele](04-items-relations-groups-spaces.md#space-einer-instanz-und-kanten-ziele)).
6. **Je Instanz.** Gibt es dieselbe `id` in mehreren Spaces, trägt jede Instanz ihren eigenen Space. Eine Fläche, die Items mehrerer Spaces zusammen zeigt oder indiziert, MUSS sie nach `spaceId` und Instanzschlüssel unterscheiden (`JSON.stringify([spaceId, instanzschlüssel])`, Instanzschlüssel nach [09 → Lesemodell](09-mirror-bridge.md#ablage-und-registry)), nie nach `id` allein.
7. **Passt zu `group`.** Ein Item aus `getItems({ group: g })` oder `observe({ group: g })` MUSS `spaceId === g` tragen oder, wenn es global ist, `null`.
8. **Reaktiv.** Wechselt ein Item den Space (`moveItemToGroup`), MÜSSEN `observe` und `observeItem` die Instanz mit dem neuen Wert melden, und eine Abfrage mit `group` des alten Space DARF sie danach nicht mehr liefern.
9. **Kein Inhalt.** `spaceId` wird nicht gespeichert, nicht signiert und nicht gehasht. Es steht nicht in `data`, wird nicht synchronisiert, ist nicht Teil einer signierten Payload ([08 → Autorbindung](08-relation-records.md#autorbindung-signedclaims), [09 → Snapshot-Form](09-mirror-bridge.md#snapshot-form)) und nicht Teil einer Relation-`id` ([08](08-relation-records.md#relationrecord-als-item), Regel 4). Der Connector setzt es beim Lesen aus der Ablage. Ein Schreiber übergeht es: Den Space beim Anlegen bestimmt nur `options.group` ([Anlegen in einem bestimmten Space](#anlegen-in-einem-bestimmten-space)), danach nur `moveItemToGroup`.
10. **Eine Quelle für Flächen.** Eine Fläche, die ein Item hat, MUSS dessen Space aus `spaceId` lesen. Sie DARF ihn NICHT über `getItemGroupId`, den geöffneten Space oder eine eigene Zuordnung aus angezeigten Items bestimmen.

#### Verhältnis zu `getItemGroupId` und `ItemFilter.group`

- `ItemFilter.group` wählt, welchen Space eine Abfrage liest. `spaceId` sagt, wo eine gelieferte Instanz liegt. Beide nutzen dieselben Ids (Regel 7).
- `ItemGroupCapable.getItemGroupId(itemId)` fragt mit der nackten `id`. Gibt es sie in mehreren Spaces, ist die Antwort mehrdeutig. `spaceId` löst sie ab (Regel 10).

Übergang:

1. Jeder Connector liefert `spaceId` nach den Regeln 1 bis 4; Mock und Local bekommen dafür eine Id des persönlichen Space. Die geteilte Contract-Suite prüft es.
2. `getItemGroupId` ist ab dann veraltet (`@deprecated`). Toolkit, Apps und `resolveTarget` lesen den Space nur noch aus `spaceId`.
3. Ruft niemand `getItemGroupId` mehr auf, entfällt es aus `ItemGroupCapable`. `moveItemToGroup` und `getPersonalGroupId` bleiben.

Bis Schritt 3 DARF `getItemGroupId` nur dort stehen, wo keine Instanz vorliegt, sondern nur eine `id`.

Hinweis (nicht normativ): Lebt künftig jeder Space in genau einer Datenquelle (Plan „Datenquellen pro Space“, rls#535), ist `spaceId` die Angabe, über die eine Fläche einer Instanz ihren Space und damit dessen Quelle zuordnen kann. Wie Quellen zusammengeführt werden, regelt dieser Abschnitt nicht.

### Relation

```ts
interface Relation {
  predicate: string
  target: string
  meta?: Record<string, unknown>
}
```

Relations verbinden Items mit anderen Items, Personen, Spaces oder externen Zielen. Details stehen in [04-items-relations-groups-spaces.md](04-items-relations-groups-spaces.md).

### Group und User

```ts
interface Group {
  id: string
  name: string
  members?: string[]
  data?: Record<string, unknown>
}

interface User {
  id: string
  displayName?: string
  avatarUrl?: string
}
```

`Group` ist der technische RLS-Begriff. In WoT- und RLNP-Kontexten entspricht das häufig einem Space. Details stehen in [04-items-relations-groups-spaces.md](04-items-relations-groups-spaces.md).

## Observable

```ts
interface Observable<T> {
  current: T
  subscribe(callback: (value: T) => void): Unsubscribe
  loaded?: boolean
}
```

Regeln:

1. `current` liefert synchron den letzten bekannten Wert.
2. `subscribe()` registriert Änderungen und gibt eine Unsubscribe-Funktion zurück.
3. `loaded` zeigt, ob der **initiale lokale Bestand gelesen** ist. Synchrone Quellen sind ab Erzeugung geladen; eine async Quelle (netz-/persistenzgestütztes `observe`) ist `false`, bis ihr erster Read settled — auch wenn das Ergebnis leer ist. Optional und „loaded by default": `false` heißt lädt-noch, alles andere geladen. So lässt sich **leer-weil-lädt** von **leer-weil-wirklich-leer** unterscheiden (Skeleton vs. Empty-State). Ein async Connector MUSS `loaded` nach Abschluss des ersten Reads setzen (auch bei leerem Resultat).
4. Hooks übersetzen Observables in React State; `isLoading` leitet sich aus `loaded` ab, nicht aus „Liste leer".
5. UI-Flächen sprechen den Connector nicht direkt an, wenn ein Hook existiert.
6. Reaktive Detailregeln stehen in [reaktivitaet.md](reaktivitaet.md).
7. `current` MUSS zwischen zwei Änderungen dieselbe Referenz liefern, auch bei einer Projektion über einem anderen Observable. Ein veröffentlichter Wert ist unveränderlich: Eine Änderung ersetzt den Wert, bei einer Liste die Liste und jedes geänderte Item durch ein neues Objekt; ein unverändertes Item DARF sein Objekt behalten. Ist `current` oder `loaded` anders als bei der letzten Meldung, MUSS den Beobachtern gemeldet werden. Mehrere Änderungen DÜRFEN zu einer Meldung gebündelt werden: Ein Beobachter erfährt, dass sich etwas geändert hat, und liest dann `current`; eine Meldung je Zwischenstand ist nicht verlangt. Ist nach einer Bündelung beides wieder wie bei der letzten Meldung (etwa ein Wert hin und zurück), DARF die Meldung entfallen.

### Readiness vs. Sync

`loaded` betrifft nur die **lokale Lese-Ebene** („ist der Bestand des Scopes gelesen?"), nicht die Netzwerk-Konvergenz. Bei local-first ist lokal die Wahrheit; das CRDT konvergiert, wann es kann. Drei komplementäre, nicht überlappende Signale:

| Signal | Ebene | Frage |
|---|---|---|
| `Observable.loaded` | Lesen | Initialer lokaler Bestand gelesen? → Skeleton vs. Empty-State |
| `getOutboxPendingCount()` | Schreiben | Wie viele eigene Änderungen warten aufs Netz? → Pending-Badge |
| `isProfileSyncPending()` | Schreiben (Profil) | Läuft gerade ein Profil-Publish? |

Die vierte denkbare Frage — „bin ich gegenüber dem Netz aktuell?" — beantwortet bei local-first bewusst niemand.

## Core Methods

```ts
interface DataInterface {
  init(): Promise<void>
  dispose(): Promise<void>
  getItems(filter?: ItemFilter): Promise<Item[]>
  getItem(id: string): Promise<Item | null>
  observe(filter: ItemFilter): Observable<Item[]>
  observeItem(id: string): Observable<Item | null>
}
```

Regeln:

1. `init()` bereitet den Connector vor. Hooks und Apps dürfen erst danach stabile Daten erwarten.
2. `dispose()` gibt lokale Ressourcen, Subscriptions oder Verbindungen frei.
3. `getItems()` und `getItem()` laden einmalig.
4. `observe()` und `observeItem()` liefern reaktive Sichten.
5. Der Core schreibt nie. Schreiben liegt in `ItemWriter`.
6. Der Core verwaltet keine Auth, Groups, Relations, Contacts, Profile, Messaging oder Confirmations.

## Filter

```ts
interface ItemFilter {
  type?: string
  hasField?: string[]
  hasTag?: string[]
  createdBy?: string
  source?: string
  group?: string
  bbox?: [number, number, number, number]
  limit?: number
  offset?: number
}
```

Mindestbedeutung:

| Feld | Bedeutung |
|---|---|
| `type` | Nur Items mit diesem `type` |
| `hasField` | Nur Items, deren `data` alle genannten Felder enthält |
| `hasTag` | Nur Items, deren top-level `tags` alle genannten Strings enthält (AND, leeres Array matched alle) — siehe [07-tags.md](07-tags.md) |
| `createdBy` | Nur Items dieser Autor-ID |
| `source` | Optionaler Quellenfilter, wenn ein Connector mehrere Quellen unterscheidet |
| `group` | Nur Items dieses Space, unabhängig vom geöffneten Space; siehe [Lesen in einem bestimmten Space](#lesen-in-einem-bestimmten-space-group) |
| `bbox` | Nur Items mit Position innerhalb der Bounding-Box `[west, south, east, north]` (GeoJSON-Längen-/Breitengrade). Viewport-begrenzte Abfrage (v.a. Karte); ein Connector ohne Geo-Index DARF clientseitig filtern, ein backend-gestützter Connector SOLLTE serverseitig einschränken. |
| `limit` / `offset` | UI-Paginierung über eine bereits geladene oder beobachtbare Menge |

`limit` und `offset` sind UI-Optimierungen. Sie ersetzen keine Trust-, Sichtbarkeits- oder Berechtigungslogik.

`bbox` ist der Daten-Seam für skalierende Karten: dieselbe Abfrage liefert lokal (voller Satz, clientseitig gefiltert) wie später backend-gestützt (z.B. GraphQL, serverseitig eingeschränkt) nur die Items im sichtbaren Ausschnitt. Serverseitiges **Clustering** bei sehr großen Mengen (Rückgabe aggregierter Cluster statt Einzel-Items) ist eine **zukünftige, separate Query** und nicht Teil von `ItemFilter` (der `Item[]` zurückgibt) — siehe [modules/map.md](modules/map.md) → Datenquelle.

### Lesen in einem bestimmten Space (`group`)

Ohne `group` liest ein Connector im Scope des geöffneten Space: im Space von `GroupManager.getCurrentGroup()`; ist keiner geöffnet (Übersicht) oder trägt der geöffnete Space `scope: "aggregate"`, in allen zugänglichen Spaces. `group` setzt den Space für eine einzelne Abfrage ausdrücklich. Wer die Menge des geöffneten Space nachträglich nach `getItemGroupId()` filtert, findet in einem anderen Space nichts; das ersetzt `group` nicht.

Regeln:

1. Mit `group` liefern `getItems()` und `observe()` die Items, die im Space `group` liegen und die der Nutzer lesen darf. Das gilt unabhängig davon, welcher Space geöffnet ist und ob einer geöffnet ist. Die übrigen Filterfelder gelten zusätzlich.
2. `group` ist die Id einer Group aus `GroupManager.getGroups()` oder die Id des persönlichen Space (`ItemGroupCapable.getPersonalGroupId()`, „Privat"). Ein unbekannter oder nicht zugänglicher Space ergibt eine leere Menge, nie Items eines anderen Space.
3. Items ohne Space, die ein Connector jedem Space zurechnet (etwa globale `feature`-Items), rechnet er mit `group` genauso zu wie im geöffneten Space.
4. Eine Abfrage mit `group` DARF den geöffneten Space NICHT wechseln (`setCurrentGroup`) und keinen anderen App-Zustand ändern.
5. `observe({ group, … })` MUSS Änderungen in diesem Space melden, auch solange er nicht geöffnet ist. `loaded` gilt wie in [Observable](#observable), Regel 3.
6. `group` versteht nur ein Connector, der es zusagt: `GroupScopeCapable` mit Type Guard `hasGroupScope()` ([03](03-capabilities.md)). Dieselbe Zusage deckt das Anlegen in einem Space ([Anlegen in einem bestimmten Space](#anlegen-in-einem-bestimmten-space)). Ein Connector übergeht unbekannte Filterfelder; ohne die Zusage würde er die Items des geöffneten Space liefern, als wären es die des angefragten. Eine Fläche DARF `group` darum NICHT an einen Connector ohne `hasGroupScope()` geben. Sie zeigt stattdessen, dass sie in diesem Space nicht lesen kann ([shared-components → Space des Formulars](modules/shared-components.md#space-des-formulars)).
7. `hasGroupScope()` und `hasItemGroups()` sind unabhängig. `ItemGroupCapable` beantwortet für ein bekanntes Item, in welchem Space es liegt (abgelöst durch [`spaceId`](#space-einer-instanz)), und verschiebt es; `GroupScopeCapable` liest die Items eines Space und legt in ihm an. Ein Connector mit `GroupManager` SOLLTE `GroupScopeCapable` erfüllen.

### Anlegen in einem bestimmten Space

```ts
interface GroupScopeCapable {
  readonly groupScope: true
  createItem(item: CreateItemInput, options?: { group?: string }): Promise<Item>
}
```

`ItemWriter.createItem(item)` legt im geöffneten Space an; ist keiner geöffnet, bestimmt der Connector den Space (etwa „Privat"). `options.group` nennt den Space ausdrücklich.

Regeln:

1. Mit `options.group` MUSS der Connector das Item unmittelbar im Space `group` anlegen. Das Anlegen ist atomar: Das Item liegt zu keinem Zeitpunkt in einem anderen Space und ist dort für niemanden sichtbar. Scheitert es, gibt es kein Item.
2. Anlegen und anschließendes `moveItemToGroup` erfüllt Regel 1 nicht und DARF NICHT als Anlegen mit `group` gelten.
3. `group` ist eine Id wie in [Lesen in einem bestimmten Space](#lesen-in-einem-bestimmten-space-group), Regel 2. Ist der Space unbekannt oder darf der Nutzer dort nicht schreiben, lehnt der Connector mit einem Fehler ab und legt nirgends an.
4. Das Anlegen mit `group` DARF den geöffneten Space NICHT wechseln.
5. Eine Fläche DARF `options.group` nur an einen Connector mit `hasGroupScope()` geben. Ein Connector ohne Zusage übergeht das zweite Argument und legte das Item im falschen Space an.

## Nicht-Ziele

`DataInterface` definiert bewusst nicht:

- das soziale Modell von RLNP,
- Spielregeln des Real Life Game,
- WoT-Kryptografie oder Attestation-Formate,
- Auth- und Account-Lebenszyklen,
- Schreib-, Sync-, Delivery- oder Retry-Status.

Diese Fähigkeiten werden über Capabilities, Connectoren oder andere Repositories beschrieben.
