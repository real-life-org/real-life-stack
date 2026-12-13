# JSON-Connector

**Status:** Normativer Entwurf v0.1

Diese Spec legt das Austauschformat `rls-items/1` fest und den Vertrag eines Lese-Connectors, der Dokumente dieses Formats per HTTP liest: wann ein Dokument gilt, was bei gleichen Ids geschieht, was ein Fehler bewirkt und wann eine Abfrage geladen ist. Abfragetakt, Sichtbarkeit der Seite und bedingte Abfrage beschreibt das README des Pakets.

Code-Referenzen:

- `packages/json-connector/src/validate.ts` (Prüfung des Dokuments)
- `packages/json-connector/src/json-connector.ts` (Laden, Kollisionen, Status, Observables)
- `packages/json-connector/src/document.ts` (`RlsItemsDocument`, `JsonSource`, `SourceStatus`)

## Einordnung

Der Connector implementiert den Kern aus [02-data-interface.md](02-data-interface.md), `RelationCapable` und `UserLookup` ([03-capabilities.md](03-capabilities.md)). Er schreibt nicht, kennt keine Gruppen und keine Anmeldung. Die Items aller Quellen eines Connectors bilden einen Space; `item:`-Verweise zwischen den Quellen gelten darum als Verweise im selben Space ([04-items-relations-groups-spaces.md](04-items-relations-groups-spaces.md)).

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
3. Pflichtfelder eines Items: `id`, `type` (nicht leerer String oder nicht leere Liste nicht leerer Strings), `createdAt` (RFC 3339 `date-time`), `createdBy` (nicht leerer String), `data` (Objekt). Bekannte wahlfreie Felder MÜSSEN, wenn vorhanden, ihre Form haben: `@context` nach [06-schema-composition.md](06-schema-composition.md) (Liste von URIs, `base/v1` zuerst), `tags` als nicht leere Strings ([07-tags.md](07-tags.md)), `relations` mit nicht leerem `predicate`, einem `target` in einer der Formen aus 04 und `meta` als Objekt, `schema` als String, `schemaVersion` als Zahl, `updatedAt` und `updatedBy` wie `createdAt` und `createdBy`.
4. Ein Ziel einer Relation, das es (noch) nicht gibt, ist kein Fehler.
5. Unbekannte Felder auf oberster Ebene eines Items oder des Dokuments MÜSSEN innerhalb von Version 1 hingenommen werden; die des Items werden unverändert durchgereicht. Neue Felder kommen in Version 1 nur wahlfrei hinzu. Fachliche Felder einer App gehören nach `data`.
6. Ein Dokument MUSS JSON sein. Eine Abbildung (`transform`) einer App MUSS ebenfalls einen JSON-Wert liefern; ihr Ergebnis wird geprüft wie ein Dokument aus dem Netz.
7. `_source` setzt der Connector auf die Id der Quelle; ein `_source` im Dokument gilt nicht.
8. Nutzerangaben gelten in Version 1 als stabil: Eine Oberfläche DARF einen einmal aufgelösten Namen behalten.

## Geltung

1. Ein Dokument gilt ganz oder gar nicht. Erst nach vollständiger Prüfung wird es der Stand seiner Quelle; bis dahin bleibt der vorige Stand sichtbar.
2. Ein Item, dessen Inhalt gleich geblieben ist, MUSS sein bisheriges Objekt behalten. Ein unverändertes Dokument benachrichtigt niemanden.
3. Nach dem Abbau (`dispose`) ändert sich kein Observable mehr, auch nicht durch eine späte Antwort.

## Ids und Kollisionen

1. Ids der Quellen eines Connectors MÜSSEN eindeutig sein. Item-Ids MÜSSEN über alle Quellen eines Connectors verschieden sein; das zu sichern ist Sache der Erzeuger.
2. Bringt ein Dokument eine Item-Id, die eine andere Quelle in ihrem geltenden Stand hält, oder eine Nutzer-Id mit anderem Inhalt als dort, MUSS es als Ganzes zurückgewiesen werden (Fehler `collision`, mit Id und anderer Quelle). Die Quelle behält ihren letzten Stand.
3. Beim ersten Versuch einer Quelle entscheidet die Reihenfolge der Konfiguration: Kollidiert ihr Dokument nur mit Quellen, die später konfiguriert sind, gilt es, und deren Stand weicht zurück. So zeigt das erste Laden in jeder Ankunftsreihenfolge dasselbe Bild.
4. Ein zurückgewiesenes Dokument wartet. Nach jeder Änderung eines anderen Stands MUSS der Connector die wartenden Dokumente in der Reihenfolge der Konfiguration neu prüfen; fällt der Konflikt weg, gilt es, ohne dass die Quelle neu abgefragt wird. Ein neueres Dokument derselben Quelle ersetzt das wartende.
5. Eine Antwort 304 bestätigt den geltenden Stand der Quelle; ein wartendes Dokument ist dann veraltet und entfällt.

## Fehler

Ein Fehler ändert keinen Stand. Er wird im Status der Quelle benannt (`observeSourceStatus()`), mit Art und, wo es sie gibt, Index, Id und Feld:

| Art | Fall |
|---|---|
| `network` | keine Antwort, Abbruch, Zeitüberschreitung |
| `http` | Status außer 200 und 304; 304 ohne geltenden Stand |
| `size` | Körper größer als die Grenze, gezählt beim Lesen |
| `parse` | kein JSON, kein UTF-8 |
| `transform` | die Abbildung der App wirft |
| `format` | Umschlag oder `users` verletzen die Regeln |
| `unsupported` | andere Hauptversion |
| `item` | ein Item verletzt die Regeln, oder eine Id steht doppelt im Dokument |
| `collision` | siehe „Ids und Kollisionen“ |

Der Zustand einer Quelle ist `loading` (erster Versuch läuft), `ok`, `stale` (es gibt einen Stand, der letzte Versuch schlug fehl) oder `failed` (es gibt keinen Stand).

## Geladen

1. Ein Observable ist geladen, sobald der erste Versuch jeder Quelle, die es betrifft, abgeschlossen ist, mit Erfolg oder Fehler. Mit dem Filter `source` betrifft es nur diese Quelle, sonst alle.
2. Dass etwas fehlt, sagt der Status der Quelle, nicht `loaded`. Eine dauerhaft fehlende Quelle verdeckt die anderen nicht länger als bis zum Ende ihres ersten Versuchs.
3. Wird ein Observable mit dem ersten Stand zugleich geladen, MUSS ein Beobachter genau einmal benachrichtigt werden.
4. `init()` startet die Abfragen und wartet nicht auf das Netz. `getItems`, `getItem`, `getRelatedItems` und `getUser` warten auf den ersten Versuch der betroffenen Quellen.
