# Veröffentlichung in den Stores

CI-Jobs, Firefox AMO, Chrome Web Store, Nachreichen.

Ausgelagert aus `CLAUDE.md` (Regeln, Grenzen und Sicherheit stehen dort). Versionsangaben ohne Zusatz meinen RepCheck.

### Veroeffentlichungs-Workflow (Stand 2026-06-11)

**Vor jeder neuen Version**: `version` in `extension/manifest.json` erhoehen (siehe CLAUDE.md „Versioning").

**Test-Gate (seit 2026-09-29)**: `build.yml` lässt auf jedem Push/PR `npm test` laufen. In `release.yml` hängt alles an einem Job `test`, der `npm test` ausführt und abbricht, wenn der Tag nicht `v` + `version` aus `extension/manifest.json` ist. Ein Handstart (workflow_dispatch) baut genau den eingegebenen Tag (`refs/tags/<tag>`), nicht den Branch, auf dem er gestartet wurde. Nur `test` löst den Tag auf und gibt den geprüften Commit aus (`outputs.sha`); `build` und `amo` checken genau diesen Commit aus (`needs.test.outputs.sha`) und brechen ab, wenn der Checkout davon abweicht. Ein während des Laufs neu gesetzter Tag (`git tag -f`) kann so keinen ungeprüften Commit in die Stores bringen. Das GitHub-Release hängt am Tag (`tag_name`: beim Handstart die Eingabe, sonst `github.ref_name`). `test/ci-workflows.test.js` hält das fest.

**Jobs und Store-Fehler (S1-011)**: `test` → `build` (ZIP als Artefakt `extension-zip`, 90 Tage, keine Secrets) → drei unabhängige Jobs: `github-release` (einziger mit `contents: write`), `amo` (`web-ext sign` aus demselben geprüften Commit) und `cws` (lädt genau die ZIP aus `build` hoch). Jeder Store-Fehler — AMO-Einreichung, CWS-OAuth, -Upload oder -Publish — macht seinen Job und damit den Lauf **rot** (`::error::` + `exit 1`, GitHub schickt die Fehler-Mail); das GitHub-Release hängt nicht an den Store-Jobs und bleibt stehen. Nur fehlende Secrets überspringen still. Bis v1.68.13 endeten Store-Fehler in `|| echo ::warning::` bzw. `exit 0`: der Lauf war grün, auch wenn CWS die Version wegen einer noch laufenden Prüfung abgelehnt hatte, und niemand reichte nach (Chrome-Stand musste von Hand geprüft werden). **Nachreichen**: im Actions-Lauf „Re-run failed jobs" — nimmt denselben geprüften Commit und dieselbe ZIP. Kein `continue-on-error` (das machte den Lauf wieder grün). `test/ci-workflows.test.js` hält das fest.

**Lieferkette (S1-010)**: web-ext ist devDependency mit exakter Version in `package.json` + `package-lock.json`; beide Workflows holen es mit `npm ci --ignore-scripts` und rufen `../node_modules/.bin/web-ext` auf — nie mehr `npx web-ext@latest` (lief bis dahin mit den AMO-Secrets und dem Schreib-Token jeweils die neueste Version samt frisch aufgelöster Abhängigkeiten). Ein web-ext-Update ist ein bewusster Commit (`npm install --save-dev --save-exact web-ext@<version>`). Alle Actions sind auf Commit-SHAs gepinnt (Kommentar = Tag), jedes `actions/checkout` hat `persist-credentials: false`, beide Workflows haben oben `permissions: contents: read` (Schreibrecht nur für das GitHub-Release), die AMO-Keys gehen als `WEB_EXT_API_KEY`/`WEB_EXT_API_SECRET` per env an `web-ext sign`, nicht als Argument. `test/ci-workflows.test.js` hält auch das fest.

**Bekannte Lücken**: `audit.yml` prüft `package-lock.json` jeden Montag, bei jeder Änderung daran (Push auf master, PR) und auf Handstart mit `npm audit --package-lock-only --audit-level=critical`, ohne etwas zu installieren. Ein Fund macht nur diesen Lauf rot; Build und Release hängen nicht daran. Betroffen ist allein das Werkzeug (web-ext), die Erweiterung liefert keine npm-Pakete aus.

**Firefox AMO — das Add-on ist LISTED (öffentliche addons.mozilla.org-Seite,
NICHT self-hosted).**
- Die CI (`.github/workflows/release.yml`, getriggert von Tag `v*.*.*`) reicht
  die neue Version seit 2026-06-11 mit `--channel=listed --approval-timeout=0`
  direkt beim Listing ein (Review). **Ein `git tag v1.8.0 && git push origin
  v1.8.0` genuegt also** — Voraussetzung: Secrets `AMO_API_KEY` +
  `AMO_API_SECRET` sind gesetzt, sonst ueberspringt die CI die Einreichung.
- `listed` automatisiert nur den Upload; das Review (meist <24h) bleibt. Es
  entsteht KEINE herunterladbare `.xpi` am GitHub-Release (Distribution laeuft
  ueber addons.mozilla.org). Das Listing selbst muss einmalig im Dev Hub
  existieren (Metadaten/Screenshots). Minifizierter Code (`chess.min.js`) kann
  eine Source-Upload-Nachfrage ausloesen.
- Manueller Fallback, falls die CI-Einreichung scheitert: im
  [AMO Developer Hub](https://addons.mozilla.org/developers/) → Add-on →
  „Upload New Version" das ZIP (`cd extension && npx web-ext build`) hochladen.

**Chrome Web Store — nur EINE Version gleichzeitig im Review.** Solange ein
Upload „Pending review" ist, kann NICHT parallel eine neue Version eingereicht
werden. Entweder warten bis das Review durch ist und dann das neue ZIP
hochladen, oder im Developer Dashboard die Pending-Submission canceln, Paket
ersetzen und neu einreichen (setzt die Review-Uhr zurueck). Permission-/Host-
Aenderungen (z. B. v1.8.0: `storage` + chessable.com) loesen ohnehin ein
erneutes, ggf. gruendlicheres Review aus.

CWS-Upload ist seit 2026-06-18 ebenfalls per CI automatisiert: derselbe
`release.yml`-Tag-Trigger laedt die ZIP per Chrome-Web-Store-Publish-API hoch
und reicht sie ein, **sofern** die Secrets `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`,
`CWS_REFRESH_TOKEN`, `CWS_APP_ID` gesetzt sind (sonst Skip). Den `refresh_token`
einmalig lokal erzeugen mit `node extension/get-cws-refresh-token.mjs <id> <secret>`
(OAuth-Client Typ „Desktop app", Redirect `http://localhost:8976`, Chrome Web
Store API im Google-Cloud-Projekt aktiviert). Wegen der „nur EINE Version im
Review"-Regel scheitert der Job `cws` (rot), wenn schon eine haengt — der
GitHub-Release laeuft trotzdem durch. Nach dem Review „Re-run failed jobs" im
Lauf; manueller Fallback (ZIP vom GitHub-Release im Developer Dashboard
hochladen) bleibt moeglich.
