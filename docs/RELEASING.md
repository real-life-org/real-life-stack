# Releasing

Wie aus einem Merge auf `master` veröffentlichte Artefakte werden — für **beide**
Ausgänge dieses Repos: die **npm-Pakete** (`@real-life/*`, für externe
Konsumenten) und die **App** (Reference App, für Nutzer auf F-Droid / Play /
Obtainium).

Ein einziger Motor treibt beides: **release-please**. Er sammelt Conventional
Commits, hält *eine* Release-PR offen und erzeugt beim Merge die passenden Tags.
Strukturgleich zu web-of-trust.

---

## Das Gesamtbild

```
Merge auf master
  → release-please pflegt EINE Release-PR (Pakete + App, nach Conventional Commits)
  → du mergst sie:
       ├─ Paket-Tags  toolkit-v* / data-interface-v* / *-connector-v*  → publish.yml (Dispatch) → npm
       └─ App-Tag     app-vX.Y.Z                                        → build-on-tag (Dispatch) → CI
                                                                          baut APK (F-Droid) + AAB (Play)
                                                                          → Server signiert & liefert aus
```

Zwei Ausgänge aus einer PR, npm und App. Die App baut die Workspace-Pakete **aus
dem Quellcode** (`pnpm --filter … build`), nicht aus npm — sie wartet nie auf den
npm-Publish.

**Wichtig — Paket-Änderungen lösen einen App-Release aus.** Die Reference App
hängt via `workspace:*` an `data-interface`, `toolkit` und den Konnektoren; ein
`fix:`/`feat:` nur unter `packages/**` würde für sich genommen nur das Paket
bumpen. Damit die Änderung auch **Play** erreicht (Play hat kein OTA, updated nur
über ein getaggtes AAB), kaskadiert das release-please-Plugin **`node-workspace`**
den Bump auf jeden Dependent — also auf die App. Ergebnis: ein Paket-Fix, der in
die App kompiliert, erzeugt zuverlässig auch einen `app-v*`-Tag → nativen Build →
Play-Auslieferung.

> **Der Vertrag dahinter ist zerbrechlich** — `node-workspace` nimmt nur
> Komponenten mit aufgelöstem `release-type: node` in den Graphen; eine als
> `simple` konfigurierte App fällt still heraus, und ein root-relativer
> `extra-files`-Pfad bumpt die Versionsdatei nie. Beides ist in der CI sonst
> unsichtbar und kracht erst beim Release. Deshalb prüft
> **`scripts/release/test-release-cascade.mjs`** diese Invarianten bei jedem PR
> (Job `release-cascade` in `tests.yml`): Plugin aktiv, App und alle konsumierten
> Pakete sind `node`-Komponenten, `extra-files` zeigt auf die echte Datei,
> Versionen in Manifest / `package.json` / `version.properties` stimmen überein.
> Lokal: `node scripts/release/test-release-cascade.mjs`.

---

## Was wodurch ausgelöst wird

| Ereignis | Läuft |
|---|---|
| **Merge auf `master`** (App-/Paket-Pfade) | `deploy-prototypes.yml` → Web-App + **OTA**; `release-please.yml` → Release-PR |
| **Merge der Release-PR** | Tags entstehen → `publish.yml` (npm) + `build-on-tag` (App) per Dispatch |
| **`<paket>-v*`-Tag** | `publish.yml` (Dispatch aus release-please) → tgz + npm |
| **`app-v*`-Tag** | `build-on-tag` → APK + AAB als CI-Artefakt |
| **Ende des `build`-Jobs** | `repository_dispatch` (`app-release`, mit `run_id`) an `real-life-org/wot-release` → dort wird auf den Abschluss des Laufs gewartet, dann signiert & F-Droid + GitHub-Release ausgeliefert |

> **GITHUB_TOKEN-Tags triggern keine Workflows** (GitHub-Rekursionsschutz).
> Deshalb stößt `release-please.yml` `publish.yml` **und** `build-on-tag`
> ausdrücklich per `workflow_dispatch` an.

---

## Die npm-Pakete

Konfiguriert in `release-please-config.json` — **sieben** publizierbare Pakete:
`data-interface`, `toolkit`, `mock-connector`, `local-connector`, `wot-connector`,
`supabase-connector`, `json-connector`.

1. Conventional Commits unter `packages/<x>/**` bumpen das jeweilige Paket.
2. Merge der Release-PR → Tag `<component>-vX.Y.Z` (z. B. `toolkit-v0.1.1`).
3. `release-please.yml` (Job `trigger-publish`) dispatcht `publish.yml` pro
   released Paket.
4. `publish.yml` macht **zwei** Dinge: tgz-Assets ans GitHub-Release (Tarball-Weg)
   **und** npm via **Trusted Publishing (OIDC)** — kein Token im Repo. `pnpm pack`
   löst `workspace:*` auf die konkrete Version auf, npm-Paket und Asset sind
   byte-identisch.

### ⚠️ Einmalige npm-Einrichtung pro Paket (Henne-Ei)

Trusted Publishing kann **nicht** von Anfang an greifen: npm lässt einen Trusted
Publisher erst konfigurieren, wenn das Paket **schon existiert** — die Einstellung
hängt an der Paketseite. Ein nie publiziertes Paket lässt sich also nicht per OIDC
publizieren. Die Reihenfolge ist deshalb zwingend:

1. **Org/Scope**: Die npm-Org muss zum Scope passen. `@real-life/*` verlangt
   die Org **`real-life`**. (Scopes sind an den Org-Namen gebunden.)
2. **Erst-Publish von Hand**, einmal pro Paket, mit normaler npm-Session:
   ```bash
   npm login                                    # Mitglied der Org real-life
   scripts/release/bootstrap-npm-publish.sh --dry-run
   scripts/release/bootstrap-npm-publish.sh
   ```
   Das Skript überspringt bereits publizierte Pakete, baut in
   Abhängigkeitsreihenfolge und publiziert den `pnpm pack`-Tarball — exakt so, wie
   es `publish.yml` später tut.
3. **Trusted Publisher eintragen**, einmal pro Paket:
   `npmjs.com/package/@real-life/<name>` → *Settings → Trusted publishing* →
   Repository `real-life-org/real-life-stack`, Workflow `publish.yml`.
   (Das Skript gibt am Ende die direkten Links aus.)

Ab dann läuft jeder Publish über die CI, ohne Token im Repo.

**Solange Schritt 2/3 für ein Paket fehlt**, schlägt bei dessen Release nur der
**npm-Step** fehl; der tgz-Asset-Upload ans GitHub-Release gelingt trotzdem. Kein
Datenverlust — aber „kein Teil-Publish" gilt nur **pro Paket**:

- **Je Paket atomar:** `npm publish` landet eine Version ganz oder gar nicht. Ein
  halb publiziertes Paket gibt es nicht.
- **Über mehrere Pakete hinweg nicht:** ein Release kann mittendrin stehen
  bleiben. In der CI bekommt jedes Paket seinen eigenen `publish.yml`-Lauf — die
  einen werden grün, die anderen rot. Der Bootstrap publiziert sequenziell, ein
  Abbruch beim vierten Paket lässt die ersten drei publiziert zurück.
- **Und das bleibt so:** npm-Publishes sind praktisch irreversibel (kein
  Unpublish für eine veröffentlichte Version). Ein misslungener Sammel-Release
  wird nach vorne repariert — fehlende Pakete nachziehen, nicht zurückrollen.

> Diese Schleife gilt für **jedes künftig neu angelegte Paket**, nicht nur für den
> Erstaufbau. Deshalb liegt das Bootstrap-Skript im Repo.

### Neues Paket: `bootstrap-sha` mitziehen

Ein Paket ohne Release-Tag lässt release-please bis zur `bootstrap-sha` in
`release-please-config.json` zurückgehen. Leere Commits (ohne Dateien, etwa
nachgetragene Changelog-Einträge) ordnet release-please **jedem** Paket zu.
Liegt die `bootstrap-sha` vor solchen Commits, landen sie im ersten Changelog
des neuen Pakets.

Darum im PR, der ein Paket in Config und Manifest einträgt, die `bootstrap-sha`
auf den **ältesten** Commit setzen, an dem eines der übrigen Pakete zuletzt
released wurde (`git rev-list -n1 <komponente>-v<version>` für jeden Eintrag im
Manifest, davon der älteste). Nicht später: dort bricht release-please die Suche
ab, und Pakete mit älterem Release verlören Commits aus ihrem Changelog.

Der Manifest-Eintrag gilt als zuletzt veröffentlichte Version. Steht dort
`0.1.0`, schlägt release-please für den ersten Release `0.1.1` vor; der
Vergleichslink auf `…-v0.1.0` zeigt dann auf einen Tag, den es nicht gibt.

---

## Die App

### Version & versionCode

`apps/reference/android/version.properties` führt **nur** den Semver-Namen:

```properties
# x-release-please-start-version
VERSION_NAME=0.2.2
# x-release-please-end
```

Der Android-`versionCode` wird **deterministisch abgeleitet** (`build.gradle` +
`build-android.sh`, dieselbe Formel):

```
versionCode = major * 10000 + minor * 100 + patch
0.2.2 → 202   0.2.3 → 203   0.3.0 → 300   1.0.0 → 10000
```

Monoton, solange minor/patch < 100. release-please muss so nur den **Namen**
führen. Einmaliger, unkritischer Sprung 4 → 203 beim nächsten Release.

### Zwei Kanäle, zwei Web-Builds

`build-on-tag` baut **zwei** Bundles (siehe `scripts/release/build-android.sh`):

| Artefakt | Web-Build | OTA | signiert mit |
|---|---|---|---|
| **APK** (F-Droid + Obtainium) | `VITE_UPDATE_CHANNEL=android-foss` | **an** | F-Droid-Key |
| **AAB** (Play) | `VITE_UPDATE_CHANNEL=__local__` | **aus** | Play-Upload-Key |

Ein **OTA-Sentinel** erzwingt die Trennung. Google verbietet Self-Updates
außerhalb seines Mechanismus. RLS schaltet OTA über den Kanal `__local__` ab
(`live-update.ts`: `LiveUpdate.reset()` + return); der Minifier faltet den String
weg, daher prüft der Sentinel nur `android-foss`.

### Konsequenz

- **F-Droid-Nutzer** bekommen Web-Änderungen bei **jedem Merge** per OTA
  (`deploy-prototypes.yml`, Kanal `android-foss`).
- **Play-Nutzer** bekommen **kein** OTA — sie updaten nur über einen neuen
  AAB-Upload, also über ein getaggtes Release.

### Signieren & Ausliefern (Server, `wot-release`)

`build-on-tag` produziert **unsignierte** Artefakte. Signiert wird auf dem Server,
weil der F-Droid-Schlüssel nicht rotierbar ist und die Maschine nicht verlassen
darf.

**Das läuft seit v2 automatisch.** Am Ende des `build`-Jobs schickt
`build-on-tag` ein `repository_dispatch` (`event_type: app-release`, Payload
`{app: "rls", tag: "app-vX.Y.Z", run_id: <dieser Lauf>}`) an
`real-life-org/wot-release`. Dort nimmt ein self-hosted Runner auf dem Server das
Event an und startet denselben `signer`-Container wie der Handgriff. Ergebnis:
signiertes APK im F-Droid-Repo und am GitHub-Release (für Obtainium) — ohne
SSH-Sitzung.

**Warum `run_id` mitgeht:** Der Dispatch verlässt den Job, während der Workflow
noch läuft — ein hochgeladenes Artefakt ist kein grüner Workflow. Der Signer
verlangt aber einen abgeschlossenen, erfolgreichen Lauf und hat keinen Retry.
Also wartet der Signierjob drüben zuerst auf genau diesen Lauf
(`gh run watch --exit-status`, Timeout 30 min) und signiert erst danach. Roter
Build oder Timeout → kein Signieren.

**Warum das Event und nicht ein Runner hier:** Ein self-hosted Runner führt
Workflow-Code auf der Maschine mit dem Schlüssel aus. An diesem **öffentlichen**
Repo könnte ein Fork-PR das ausnutzen. Also hängt der Runner am **privaten**
`wot-release`; dieses Repo schickt nur ein Datenpaket, das dort gegen eine
Whitelist geprüft wird.

**Voraussetzung — Repo-Secret `WOT_RELEASE_DISPATCH_TOKEN`:** fine-grained PAT,
Owner `real-life-org`, nur Repo `wot-release`, **Contents: read and write**
(`repository_dispatch` verlangt `contents:write`). Fehlt das Secret,
**überspringt** sich der Schritt mit einer Notiz — der Build bleibt grün und der
Handgriff bleibt der Weg.

**Play bleibt Handgriff.** Der Dispatch-Pfad liefert ausschließlich F-Droid +
GitHub-Release. Der Play-Track ist eine menschliche Entscheidung (Googles
Gatekeeping, internal/beta/production), also läuft `play-publish` nie
automatisch.

**Fallback (Handstart).** Nach einem Abbruch oder wenn der Runner steht — von
überall, kein SSH nötig:

```bash
gh workflow run sign-on-dispatch.yml -R real-life-org/wot-release \
  -f app=rls -f tag=app-vX.Y.Z
gh workflow run sign-on-dispatch.yml -R real-life-org/wot-release \
  -f app=rls -f tag=app-vX.Y.Z -f play=true    # zusätzlich Play internal
```

Und weiterhin direkt auf dem Server:

```bash
cd ~/wot-release
docker compose run --rm signer       rls app-vX.Y.Z   # F-Droid + GitHub-Release (Obtainium)
docker compose run --rm play-publish rls app-vX.Y.Z   # Play internal
```

Beide prüfen die **Provenienz** vor dem Signieren (kanonischer build-on-tag-Lauf,
Tag-Commit, exakter Hash, OTA-Zustand) und brechen ab, statt einen schlechten
Stand auszuliefern. Ein zweiter Lauf zum selben Tag ist deshalb gefahrlos.
Details im `wot-release`-README.

---

## Warum release-please einen eigenen Token braucht

GitHub startet **keine Workflows** für Ereignisse, die mit dem `GITHUB_TOKEN`
ausgelöst werden. Für die Release-PR heißt das zweierlei:

* Die **Tests** entstehen zwar, bleiben aber auf `action_required` stehen und
  müssen von Hand freigegeben werden.
* **`pr-title`** entsteht gar nicht erst. Als Pflicht-Check des Rulesets
  blockiert der fehlende Status den Merge dauerhaft — die PR zeigt
  „Expected — Waiting for status to be reported", und freigeben lässt sich ein
  Lauf nicht, den es nie gab.

Der Handgriff dagegen ist, den PR-Titel einmal zu ändern und sofort
zurückzusetzen: das Ereignis stammt dann von einem Menschen und startet die
Workflows. Beide Zwischenstände müssen gültige Conventional-Titel sein.

Dauerhaft gelöst wird es über das Repo-Secret **`RELEASE_PLEASE_TOKEN`** — ein
fein granulierter Token auf *dieses* Repo mit **Contents: read+write**,
**Issues: read+write** und **Pull requests: read+write**. Fehlt das Secret,
läuft alles weiter wie bisher, inklusive Handgriff.

*Issues* ist nicht überflüssig, obwohl der Workflow keine Issues anlegt:
release-please führt Labels auf der Release-PR (`autorelease: pending` →
`tagged`), und Labels hängen in der GitHub-API am Issues-Bereich. Die Action
nennt alle drei Rechte in ihrer eigenen Dokumentation.

**Die Dispatch-Kette bleibt trotzdem.** Bei `publish.yml` ist sie kein
Workaround, sondern Voraussetzung: nur als Top-Level-Workflow nennt das
OIDC-Token `publish.yml`, worauf npm den Trusted Publisher prüft. Wer sie
gegen einen `on: release`-Trigger tauscht, bricht das npm-Publish.

---

## Ein Release schneiden

1. **Arbeiten mit Conventional Commits** (`feat:`, `fix:`, `feat!:`). Der Pfad
   bestimmt die Komponente: `apps/reference/**` → App, `packages/toolkit/**` →
   toolkit, usw.
2. release-please hält eine **Release-PR** offen (Versionen + Changelogs).
3. **Release-PR mergen** → Tags entstehen → npm-Publish (Pakete) + `build-on-tag`
   (App).
4. Für die App: **CI abwarten** (`android-app-vX.Y.Z`), dann **auf dem Server
   signieren & ausliefern** (siehe oben).

---

## Rollback

- **OTA (Web-Layer, F-Droid):** `deploy-prototypes.yml` per `workflow_dispatch`
  mit `rollback_tag: ota-<sha>`.
- **Native App:** kein Downgrade (versionCode nur steigend) → Fix vorwärts,
  Patch-Release.
- **npm:** `npm deprecate` / neue Patch-Version. Kein Unpublish.

## App-Symbol

Ein Symbol überall: `apps/reference/public/favicon.svg` ist die Quelle für die
Web-App, die Site (prepare.mjs kopiert es) und die nativen Startsymbole.
Ändert sich das SVG, erzeugt `node scripts/icons/android.mjs` (braucht
`rsvg-convert`) die Android-Ressourcen (adaptiv: Vordergrund je Dichte plus
Hintergrundfarbe; Legacy eckig und rund) und das iOS-Symbol neu; die PNGs sind
eingecheckt, das Skript ist die Herleitung.
