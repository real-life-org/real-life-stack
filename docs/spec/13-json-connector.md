# JSON-Connector

**Status:** Normativer Entwurf v0.1

Diese Spec legt das Austauschformat `rls-items/1` fest und den Vertrag eines Lese-Connectors, der Dokumente dieses Formats per HTTP liest: wann ein Dokument gilt, was bei gleichen Ids geschieht, was ein Fehler bewirkt und wann eine Abfrage geladen ist. Abfragetakt, Sichtbarkeit der Seite und bedingte Abfrage beschreibt das README des Pakets.

Code-Referenzen:

- `packages/json-connector/src/validate.ts` (Prüfung des Dokuments)
- `packages/json-connector/src/json-connector.ts` (Laden, Kollisionen, Status, Observables)
- `packages/json-connector/src/document.ts` (`RlsItemsDocument`, `JsonSource`, `SourceStatus`)

## Einordnung

Der Connector implementiert den Kern aus [02-data-interface.md](02-data-interface.md), `RelationCapable` und `UserLookup` ([03-capabilities.md](03-capabilities.md)). Er schreibt nicht, kennt keine Gruppen und keine Anmeldung. Die Items aller Quellen eines Connectors bilden einen Space; `item:`-Verweise zwischen den Quellen gelten darum als Verweise im selben Space ([04-items-relations-groups-spaces.md](04-items-relations-groups-spaces.md)).

## Konfiguration

Die Konfiguration MUSS beim Anlegen des Connectors einmal gelesen, vollständig geprüft und in eigene, eingefrorene Werte kopiert werden; benutzt wird danach nur die Kopie. Was nicht stimmt, wird mit Feld, Wert und Grenze abgelehnt, statt später falsch zu wirken: jede Stelle der Quellenliste (auch eine unbesetzte), unbekannte Felder, Optionen und Quellen, die keine einfachen Objekte sind. Die Konfiguration stammt von der App und wird auf Fehler geprüft, nicht gegen Absicht gehärtet; fremde Eingabe sind die Dokumente.

| Feld | Erlaubt |
|---|---|
| `sources` | nicht leere Liste; je Quelle `id` (nicht leerer String, eindeutig), `url` (nicht leerer String), wahlfrei `transform` (Funktion), `intervalMs`, `timeoutMs` |
| `intervalMs` | ganze Zahl von 10 000 bis 2 147 483 647 |
| `timeoutMs` (Connector und Quelle) | ganze Zahl von 1 bis 2 147 483 647 |
| `maxBytes` | ganze Zahl von 1 bis `Number.MAX_SAFE_INTEGER` |
| `fetch` | Funktion |

2 147 483 647 ms (rund 24,8 Tage) ist die längste Verzögerung, die ein Timer hält; ein längerer Wert liefe in Node und im Browser schon nach 1 ms ab.

## Das Dokument

```json
{
  "format": "rls-items/1",
  "items": [
    {
      "id": "adventure:m0",
      "type": "adventure",
      "createdAt": "2026-11-19T00:00:00Z",
      "createdBy": "reallife-lab",
      "@context": ["https://real-life-stack.org/vocab/base/v1"],
      "data": { "title": "M0 Grundlagen" },
      "relations": [{ "predicate": "advances", "target": "item:card-06" }]
    }
  ],
  "users": [{ "id": "reallife-lab", "displayName": "RealLife Lab" }]
}
```

Regeln:

1. `format` MUSS `rls-items/<Hauptversion>` sein. Der Connector liest Version `1`. Ein Dokument einer anderen Hauptversion MUSS als „nicht unterstützt“ abgelehnt werden, getrennt von „ungültig“.
2. `items` MUSS eine Liste von Items in der Form aus [02-data-interface.md](02-data-interface.md) sein. `users` DARF fehlen; sonst ist es eine Liste von `{ id, displayName?, avatarUrl? }`.
3. Pflichtfelder eines Items: `id`, `type` (nicht leerer String oder nicht leere Liste nicht leerer Strings), `createdAt` (RFC 3339 `date-time` mit Zeitzone, ohne Sekunde 60, wie `instantOf` aus `data-interface` es liest), `createdBy` (nicht leerer String), `data` (Objekt). Bekannte wahlfreie Felder MÜSSEN, wenn vorhanden, ihre Form haben: `@context` nach [06-schema-composition.md](06-schema-composition.md) (Liste von URIs, `base/v1` zuerst), `tags` als nicht leere Strings ([07-tags.md](07-tags.md)), `relations` mit nicht leerem `predicate`, einem `target` in einer der Formen aus 04 und `meta` als Objekt, `schema` als String, `schemaVersion` als Zahl, `updatedAt` und `updatedBy` wie `createdAt` und `createdBy`.
4. Ein Ziel einer Relation, das es (noch) nicht gibt, ist kein Fehler.
5. Unbekannte Felder auf oberster Ebene eines Items oder des Dokuments MÜSSEN innerhalb von Version 1 hingenommen werden; die des Items werden unverändert durchgereicht. Neue Felder kommen in Version 1 nur wahlfrei hinzu. Fachliche Felder einer App gehören nach `data`.
6. Ein Dokument MUSS JSON sein. Eine Abbildung (`transform`) einer App MUSS ebenfalls einen JSON-Wert liefern; ihr Ergebnis wird geprüft wie ein Dokument aus dem Netz. Ein Wert, der kein JSON ist (auch `undefined` als Eigenschaft), MUSS abgelehnt werden.
7. `_source` setzt der Connector auf die Id der Quelle; ein `_source` im Dokument gilt nicht.
8. Nutzerangaben gelten in Version 1 als stabil: Eine Oberfläche DARF einen einmal aufgelösten Namen behalten.

## Geltung

1. Ein Dokument gilt ganz oder gar nicht. Erst nach vollständiger Prüfung wird es der Stand seiner Quelle; bis dahin bleibt der vorige Stand sichtbar.
2. Für die Observables gilt Regel 7 aus [02-data-interface.md](02-data-interface.md#observable): dieselbe Referenz zwischen zwei Änderungen, unveränderliche veröffentlichte Werte, Ersetzung bis auf die Ebene des Items, Bündelung von Meldungen. Darüber hinaus gilt hier: Ein Item oder Nutzer, dessen Inhalt gleich geblieben ist, MUSS sein bisheriges Objekt behalten (Regel 7 erlaubt es nur); verglichen wird zuerst mit dem, was die Quelle zeigt. Alles, was der Connector herausgibt (Items, Nutzer, Listen, Status), ist eingefroren, bevor es zum ersten Mal herausgegeben wird. Ein unverändertes Dokument benachrichtigt keinen Beobachter von Items (`observe`, `observeItem`, `observeRelatedItems`); der Status einer Quelle kann sich dabei ändern (Zeitpunkt, `stale` zu `ok`).
3. Listen sind in der gemeinsamen Reihenfolge von `data-interface` geordnet, bevor `limit` und `offset` gelten ([reaktivitaet.md](reaktivitaet.md), Filter → Sort → Slice): neuestes `createdAt` zuerst, Zeitpunkte ohne Verlust verglichen, bei gleichem Zeitpunkt nach Id aufsteigend in Codepunktordnung. Das gilt für `getItems` und `observe` (`sortNewestFirst`) wie für Beziehungen (`findRelatedItems`).
4. Ein neuer Stand wird in einem Schritt veröffentlicht: was jede Quelle zeigt und was wartet, die Status, die Lese-Indizes. Dazu gehört der Wert jeder abonnierten Sicht. Erst danach läuft etwas, das Code der App erreichen kann (Abruf, Abbildung, Warnung, wartende Aufrufe, Beobachter), jeder Schritt für sich: Wirft einer, laufen die übrigen. Was dieser Code liest, ist der ganze Stand, in abonnierten wie in frischen Sichten.
5. Zur Meldung nach Regel 7: Eine Benachrichtigung setzt zuerst jede aktive Sicht auf den neuen Stand und ruft erst dann die Beobachter; ein Beobachter, der während dessen abgemeldet wird, wird nicht mehr gerufen. Was ein Beobachter zuletzt gesehen hat, gehört zu seinem Abonnement: beim Beitritt der Wert samt `loaded`, den `current` in diesem Moment zeigt, danach das, was ihm gemeldet wurde. Gemeldet wird ihm genau dann, wenn `current` oder `loaded` davon abweicht; „die letzte Meldung“ aus Regel 7 ist hier also die letzte an diesen Beobachter. Kehrt ein Wert zu dem zurück, was ein Beobachter gesehen hat, behält `current` diese Referenz, und die Meldung an ihn entfällt.
6. Nach dem Abbau (`dispose`) ändert sich kein Observable mehr und niemand wird mehr gerufen, auch nicht durch eine späte Antwort. Das gilt auch für Schritte, die eine Veröffentlichung vor dem Abbau vorgemerkt hat (Warnungen, Benachrichtigungen, aufgeschobene Abrufe); wartende Aufrufe und `refresh` schließen ab. Nach Zeitüberschreitung oder Abbau liest der Connector keine Antwort mehr und ruft keine Abbildung der App mehr.

## Ids und Kollisionen

1. Ids der Quellen eines Connectors MÜSSEN eindeutig sein. Item-Ids MÜSSEN über alle Quellen eines Connectors verschieden sein; das zu sichern ist Sache der Erzeuger. Was der Connector bei gleichen Ids tut, regeln die folgenden Punkte.
2. **Erstes Laden.** Solange nicht jede Quelle ihren ersten Versuch beendet hat (Erfolg, Fehler oder Zeitüberschreitung), zeigt der Connector nichts. Dann folgt ein einziger Durchgang in der Reihenfolge der Konfiguration über die ersten Antworten: Das Dokument einer Quelle gilt, wenn es keine Item-Id einer vorher angenommenen Quelle bringt und keine Nutzer-Id mit anderem Inhalt als dort; sonst wartet es. Ein `refresh` einer Quelle, deren erster Versuch noch läuft, tritt diesem bei; ein weiterer Abruf einer Quelle, die schon geantwortet hat, beginnt erst nach dem Durchgang. Das erste Bild hängt damit nur von der Konfiguration und den ersten Antworten ab.
3. **Danach: Wer eine Id zeigt, behält sie.** Ein neues gültiges Dokument einer Quelle gilt als Ganzes, wenn keine seiner Item-Ids gerade von einer anderen Quelle gezeigt wird und keine seiner Nutzer-Ids dort mit anderem Inhalt. Sonst wartet es, und die Quelle zeigt weiter ihren bisherigen Stand. Ein neueres Dokument derselben Quelle ersetzt das wartende.
4. **Nachrücken.** Immer wenn sich ändert, was eine Quelle zeigt, MUSS der Connector die wartenden Dokumente in der Reihenfolge der Konfiguration erneut prüfen, so lange, bis keines mehr gelten kann. Ein wartendes Dokument gilt dabei, ohne dass seine Quelle neu abgefragt wird.
5. Wer eine Id zeigt, ist Zustand des Connectors. Nach dem ersten Laden kann das Ergebnis einer Kollision darum von der Reihenfolge der Änderungen abhängen.
6. Wartet das Dokument einer Quelle, meldet sie den Fehler `collision` mit der Id und der Quelle, die sie zeigt (`otherSource`). Schlägt danach ein Versuch dieser Quelle fehl, meldet sie dessen Fehler; das Dokument wartet weiter.
7. Jeder Abruf umgeht den HTTP-Cache des Browsers (`cache: "no-store"`); bedingt fragt der Connector nur mit seinen eigenen Validatoren.
8. Eine Antwort 304 bestätigt den Stand, dessen Validatoren die Anfrage gesendet hat. Zeigt die Quelle ihn noch, ist ein wartendes Dokument der Quelle veraltet und entfällt. Zeigt sie ihn nicht mehr, MUSS der Connector ohne Validatoren neu laden. Hat die Anfrage keine Validatoren gesendet, ist eine 304 ein Fehler und verwirft nichts.

## Fehler

Ein Fehler ändert keinen Stand. Er wird im Status der Quelle benannt (`observeSourceStatus()`), mit Art und, wo es sie gibt, Index, Id und Feld:

| Art | Fall |
|---|---|
| `network` | keine Antwort, Abbruch, Zeitüberschreitung; auch ein beliebiger Wurfwert beim Abruf oder Lesen |
| `http` | Status außer 200 und 304; 304 auf eine Anfrage ohne Validatoren |
| `size` | Körper größer als die Grenze, gezählt beim Lesen |
| `parse` | kein JSON, kein UTF-8 |
| `transform` | die Abbildung der App wirft |
| `format` | Umschlag oder `users` verletzen die Regeln |
| `unsupported` | andere Hauptversion |
| `item` | ein Item verletzt die Regeln, oder eine Id steht doppelt im Dokument |
| `collision` | siehe „Ids und Kollisionen“ |

Jeder Versuch endet, was immer dabei geworfen wird; danach gilt er als abgeschlossen. Der Zustand einer Quelle ist `loading` (vor dem ersten Bild, solange ihr erster Versuch nicht gescheitert ist), `ok`, `stale` (sie zeigt einen Stand, und ihr letzter Versuch schlug fehl oder ihr Dokument wartet) oder `failed` (sie zeigt nichts).

## Geladen

1. Ein Observable ist geladen, sobald das erste Bild steht („Ids und Kollisionen“, Punkt 2), mit oder ohne Fehler einzelner Quellen; das gilt auch mit dem Filter `source`.
2. Dass etwas fehlt, sagt der Status der Quelle, nicht `loaded`. Eine Quelle, die nicht antwortet, verzögert das erste Bild bis zu ihrer Zeitüberschreitung.
3. Wird ein Observable mit dem ersten Stand zugleich geladen, MUSS ein Beobachter genau einmal benachrichtigt werden.
4. `observeSourceStatus()` ist von Anfang an geladen: Der Status selbst sagt mit `loading`, dass der erste Versuch noch läuft.
5. Solange jemand eine Abfrage abonniert, liefert dieselbe Abfrage dasselbe Observable, gleich in welcher Reihenfolge ihre Felder stehen. `limit` und `offset` wirken in `observe` und `getItems` gleich, wie `applyPagination` aus `data-interface` sie anwendet.
6. `init()` startet die Abfragen, wartet nicht auf das Netz und lehnt wegen einer Quelle nie ab. Lässt sich die Sichtbarkeit der Seite nicht beobachten, läuft der Takt ohne sie; kein Weg in `init()` lässt einen wartenden Aufruf ohne Ende. `getItems`, `getItem`, `getRelatedItems` und `getUser` warten auf das erste Bild, auch wenn sie vor `init()` gerufen werden; ohne `init()` lädt nichts, und `refresh()` vor `init()` lehnt mit einem Fehler ab. `dispose()` löst wartende Aufrufe.
