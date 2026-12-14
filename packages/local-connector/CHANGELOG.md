# Changelog

## [0.3.4](https://github.com/real-life-org/real-life-stack/compare/local-connector-v0.3.3...local-connector-v0.3.4) (2026-12-14)


### Bug Fixes

* order related items newest first before limit/offset; reactions follow one rule ([#666](https://github.com/real-life-org/real-life-stack/issues/666)) ([755975c](https://github.com/real-life-org/real-life-stack/commit/755975c38110dc0fb8062d33ce9df1bd90aae8da))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @real-life/data-interface bumped to 0.4.2

## [0.3.3](https://github.com/real-life-org/real-life-stack/compare/local-connector-v0.3.2...local-connector-v0.3.3) (2026-11-22)


### Features

* **toolkit:** Composer und seine Widgets zweisprachig ([#645](https://github.com/real-life-org/real-life-stack/issues/645)) ([a06193a](https://github.com/real-life-org/real-life-stack/commit/a06193a21753b745a43187ed846a10faae2464af))

## [0.3.2](https://github.com/real-life-org/real-life-stack/compare/local-connector-v0.3.1...local-connector-v0.3.2) (2026-11-07)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @real-life/data-interface bumped to 0.4.1

## [0.3.1](https://github.com/real-life-org/real-life-stack/compare/local-connector-v0.3.0...local-connector-v0.3.1) (2026-10-01)


### Bug Fixes

* **local-connector:** Group-Id per randomUUID, Space-Liste nur atomar im Store ([#575](https://github.com/real-life-org/real-life-stack/issues/575)) ([#577](https://github.com/real-life-org/real-life-stack/issues/577)) ([0a24b0c](https://github.com/real-life-org/real-life-stack/commit/0a24b0c34cbad9ac999c43e5874ddc7bd161a79b))

## [0.3.0](https://github.com/real-life-org/real-life-stack/compare/local-connector-v0.2.1...local-connector-v0.3.0) (2026-09-28)


### ⚠ BREAKING CHANGES

* **toolkit:** SelfActionFollowUps hat die Form { field, complete, release }; SelfActionFollowUp und FOLLOW_UP_WHEN entfallen (seit #528, nicht released).

### Features

* item-authorial im Schreibweg der Connectoren (WoT, Local, Mock) ([#496](https://github.com/real-life-org/real-life-stack/issues/496)) ([cb3a60b](https://github.com/real-life-org/real-life-stack/commit/cb3a60bbb65e79d2df53657503f36b393aacf37d))
* **local-connector:** eine Identität je Browser-Tab zum Testen von Mehrpersonen-Geschichten ([#524](https://github.com/real-life-org/real-life-stack/issues/524)) ([6249845](https://github.com/real-life-org/real-life-stack/commit/62498455b6300c7e0e7bcf11556da67270733317))
* Space des Formulars und GroupScopeCapable in allen Connectoren (S3b A) ([#536](https://github.com/real-life-org/real-life-stack/issues/536)) ([b4d7eb7](https://github.com/real-life-org/real-life-stack/commit/b4d7eb79475abacb4f25fd018567619e151623bd))
* **toolkit:** Fassungen-Liste nach dem Claude Design, Resonanz im Demo-Space ([#537](https://github.com/real-life-org/real-life-stack/issues/537)) ([b2bd4f7](https://github.com/real-life-org/real-life-stack/commit/b2bd4f7269fd245e01161d7c9bed83518209a2cd))
* **toolkit:** Menschen-Zeile mit Qualifier und Selbstaktionen (S2) ([#518](https://github.com/real-life-org/real-life-stack/issues/518)) ([30daafe](https://github.com/real-life-org/real-life-stack/commit/30daafe008daa9ea7bf7387bdde9b3c444b5e68d))
* **toolkit:** Verknüpfungen, Item-Verweis, Rückwärts-Listen und Folgeaktionen der Aufgabe (S3) ([#528](https://github.com/real-life-org/real-life-stack/issues/528)) ([ee5efb3](https://github.com/real-life-org/real-life-stack/commit/ee5efb3f8dc47ee69539468e9d11bd8aa11f47d5))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @real-life-stack/data-interface bumped to 0.4.0

## [0.2.1](https://github.com/real-life-org/real-life-stack/compare/local-connector-v0.2.0...local-connector-v0.2.1) (2026-09-24)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @real-life-stack/data-interface bumped to 0.3.1

## [0.2.0](https://github.com/real-life-org/real-life-stack/compare/local-connector-v0.1.6...local-connector-v0.2.0) (2026-09-23)


### ⚠ BREAKING CHANGES

* **toolkit:** Der Modul-Host — B0 komplett (Schritte 1–5b + Codex-Fixes #415–#417) ([#414](https://github.com/real-life-org/real-life-stack/issues/414))

### Features

* **toolkit:** Der Modul-Host — B0 komplett (Schritte 1–5b + Codex-Fixes [#415](https://github.com/real-life-org/real-life-stack/issues/415)–[#417](https://github.com/real-life-org/real-life-stack/issues/417)) ([#414](https://github.com/real-life-org/real-life-stack/issues/414)) ([97baf68](https://github.com/real-life-org/real-life-stack/commit/97baf683b212a784246711022b393d9002234be6))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @real-life-stack/data-interface bumped to 0.3.0

## [0.1.6](https://github.com/real-life-org/real-life-stack/compare/local-connector-v0.1.5...local-connector-v0.1.6) (2026-09-16)


### Bug Fixes

* ein Feld für das Space-Bild — data.image ([#382](https://github.com/real-life-org/real-life-stack/issues/382)) ([750397a](https://github.com/real-life-org/real-life-stack/commit/750397ae8be2a6d8c59741b3e57dd0566ca7f17e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @real-life-stack/data-interface bumped to 0.2.1

## [0.1.5](https://github.com/real-life-org/real-life-stack/compare/local-connector-v0.1.4...local-connector-v0.1.5) (2026-09-13)


### Bug Fixes

* **packages:** veröffentlichte exports ohne die development-Bedingung ([#358](https://github.com/real-life-org/real-life-stack/issues/358)) ([dc0e062](https://github.com/real-life-org/real-life-stack/commit/dc0e06210842c5f87c267036745cb5373f290912))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @real-life-stack/data-interface bumped to 0.2.0

## [0.1.4](https://github.com/real-life-org/real-life-stack/compare/local-connector-v0.1.3...local-connector-v0.1.4) (2026-09-08)


### Bug Fixes

* **release:** npm-Publish und Android-Build reparieren ([#299](https://github.com/real-life-org/real-life-stack/issues/299)) ([84eda7f](https://github.com/real-life-org/real-life-stack/commit/84eda7fce41f27f9cf36365955876ca9ee3bd5c9))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @real-life-stack/data-interface bumped to 0.1.4

## [0.1.3](https://github.com/real-life-org/real-life-stack/compare/local-connector-v0.1.2...local-connector-v0.1.3) (2026-09-08)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @real-life-stack/data-interface bumped to 0.1.3

## [0.1.2](https://github.com/real-life-org/real-life-stack/compare/local-connector-v0.1.1...local-connector-v0.1.2) (2026-08-17)


### Features

* Space-Mitglieder dürfen Inhalte bearbeiten, Bearbeitung wird sichtbar ([#263](https://github.com/real-life-org/real-life-stack/issues/263)) ([bdd7ac9](https://github.com/real-life-org/real-life-stack/commit/bdd7ac987dbdcec0d6fff7794bea681e9593b92d))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @real-life-stack/data-interface bumped to 0.1.2

## [0.1.1](https://github.com/real-life-org/real-life-stack/compare/local-connector-v0.1.0...local-connector-v0.1.1) (2026-08-06)


### Features

* Generischer AuthScreen — E-Mail-Login/-Registrierung + anonymer Schnellstart ([#240](https://github.com/real-life-org/real-life-stack/issues/240)) ([9181b38](https://github.com/real-life-org/real-life-stack/commit/9181b38c5310a3269b10b857c6933914f251dd48))
* Graph als Space-Modul + sortierbare Modul-Reihenfolge ([#229](https://github.com/real-life-org/real-life-stack/issues/229)) ([684e757](https://github.com/real-life-org/real-life-stack/commit/684e757889465dd9ea7ab76f481ff37068bf13e7))
* Markdown-Rendering und Kommentar-Hinweis in der ItemPreview ([#252](https://github.com/real-life-org/real-life-stack/issues/252)) ([a1f246c](https://github.com/real-life-org/real-life-stack/commit/a1f246c5113182ea16a5cf0d9b5995ce59c26125))
* Nativer Supabase-Connector (Weg B) — PostgREST + Realtime, authoritative Claims ([#238](https://github.com/real-life-org/real-life-stack/issues/238)) ([ebf6756](https://github.com/real-life-org/real-life-stack/commit/ebf675605a3d48701ab9f518e64319f84f3ee0eb))
* Parametrisierte DataInterface-Contract-Suite über alle Connectoren ([#214](https://github.com/real-life-org/real-life-stack/issues/214)) ([#221](https://github.com/real-life-org/real-life-stack/issues/221)) ([82b0de4](https://github.com/real-life-org/real-life-stack/commit/82b0de40cc4e019b2ac618bb839cfcc4caf176ca))
* Resonanz-Modul — Aussagen mit Grün/Gelb/Rot-Stimmen ([#201](https://github.com/real-life-org/real-life-stack/issues/201)) ([5fcf62d](https://github.com/real-life-org/real-life-stack/commit/5fcf62da91988db1a32ef50e11f96d7cfca82bbe))
* SignedClaims-Connector-Wiring — signed WoT, authoritative Local/Mock, fail-closed Aggregation ([#209](https://github.com/real-life-org/real-life-stack/issues/209), PR 2/2) ([#235](https://github.com/real-life-org/real-life-stack/issues/235)) ([90a3545](https://github.com/real-life-org/real-life-stack/commit/90a3545b342410a883e4bd54c57fc338aba2640a))
* Supabase ProfileCapable — Profil befuellen + Avatar (WoT-Paritaet) ([#242](https://github.com/real-life-org/real-life-stack/issues/242)) ([a9d733c](https://github.com/real-life-org/real-life-stack/commit/a9d733c400774eeb0f333aaa97903f7fab1fb381))
* Supabase-Kontakte — Anfrage, Bestaetigung und Profil-Link ([#251](https://github.com/real-life-org/real-life-stack/issues/251)) ([b522781](https://github.com/real-life-org/real-life-stack/commit/b522781df46e36013895c70acf9b401a772aa68f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @real-life-stack/data-interface bumped to 0.1.1
