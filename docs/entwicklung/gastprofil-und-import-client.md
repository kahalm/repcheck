# Gastprofil, PGN-Download und Import-Client

Gast-Token, Zustimmung, Übernahme ins Konto, Download, Wiederholung bei Ausfällen, Teil-Uploads (`lib/rookhub-client.js`).

Ausgelagert aus `CLAUDE.md` (Regeln, Grenzen und Sicherheit stehen dort). Versionsangaben ohne Zusatz meinen RepCheck.

## Gastprofil + PGN-Download (v1.80.0, braucht RookHub ≥ 1.171.0)

Verbinden ist empfohlen, aber für „Kurs holen"/„Mitschnitt importieren" (alle vier Plattformen) nicht mehr Voraussetzung.

- **Zwei Speicher, zwei Bedeutungen** (seit v1.85.0 „Gäste dürfen alles", braucht RookHub ≥ 1.179.0): `rookhubConfig.token`
  heißt weiterhin „verbunden" — das zählt aber nur noch für die Anzeige (Statuszeile „verbunden", Verbinden-Karte,
  „Erste Schritte", die URL-Brücke zur MAIN-World auf chessable.com). Der Gast-Token liegt GETRENNT in
  `rookhubGuest` = `{url, token, tokenId, username, createdAt}` und wird über `readImportConfig` benutzt: echtes Token,
  sonst der Gast — aber nur, wenn `rookhubGuest.url` dieselbe Origin hat wie das aktuelle Ziel (`rookhubConfig.url`, sonst
  Standard-Adresse). Damit braucht die Egress-Allowlist in background.js KEIN neues Ziel. Nicht in `rookhubConfig` mischen.
  Die Statuszeile „Gast – mit Konto verbinden, um zu behalten/teilen" bleibt (Wunsch des Users).
- **Wer nimmt den Gast** (seit v1.85.0 ALLE Wege zu RookHub): die Import-Clients (`create({ t, chrome, auth: 'import' })`) in
  `chessable-activity.js`, `chessiverse-activity.js`, `chesscom-course-activity.js`, `chessly-activity.js`; in der
  chessable-Welt `readConfig: readImportConfig` für `CI`, `PR`, `RP` und seit v1.85.0 auch `T` (Trainingszeit, Linie
  trainiert), `CX` (Kursart, Remember line) und `CA` (problem-/session-moves, getReview-Linien — mit Gast über den
  angemeldeten Endpunkt statt `/anon`); nur `BN` (Verbinden-Karte) bleibt auf `readConfig`. Auf chess.com/lichess liefert
  `loadRookhubConfig` (content/store.js) ohne Token den Gast (`{url, token, guest: true}`; `lib/rookhub-client.js` lädt dafür
  per Manifest vor `content/store.js`), damit laufen ♟-Prüfung, 💾, Zeilenknopf inkl. `games/known` und `games/{id}/analyze`;
  die Aufrufe gehen über `authed()` → `sendAuthed` (lib). Popup: Status/Repertoire-Liste (`readRookhubConfigFromStorage`
  fällt auf den Gast zurück) und Sharebar (`postShareLine` über `sendAuthed`). Download (`fetchCoursePgn`) wie bisher.
  **401 eines Gasts** außerhalb der Import-Clients: `sendAuthed` verwirft ihn und legt EINMAL neu an — nur mit gemerkter
  Zustimmung (`ensureImportConfig` mit `recreate` prüft `rcGuestConsent`), sonst bleibt der 401.
- **Zustimmung**: nur das Popup fragt — und seit v1.88.0 die Seite `repertoires.html` (Extension-Origin, „Gastprofil anlegen“), beide über
  `askGuestConsent` aus popup-guest-consent.js (`ensureImportAccess` in popup-guest.js → `ensureImportConfig(chrome, { t, ask })`),
  VOR `crawl`/`importCaptured`/`fetch` an das Content-Script. `rcGuestConsent: 'granted'` wird gemerkt, eine Ablehnung
  nicht (nächster Versuch fragt wieder) und bricht mit `guest.err.denied` in `#import-note` ab (die Status-Zeilen der
  Boxen überschreibt der 1,5-s-Poll). Content-Scripts legen NIE von sich aus einen Gast an (ohne `ask` → `notConnected`),
  außer nach 401 eines Gast-Tokens: dann `rookhubGuest` verwerfen, einmal neu anlegen (`recreate`, Zustimmung lag vor)
  und die Anfrage wiederholen (`importRequest`). Ein echter Token wird bei 401 nie gegen einen Gast getauscht.
- **Nur EIN Gast je Instanz**: `POST /api/extension/guest` geht immer über den Worker, der die Anfragen nacheinander abarbeitet
  (`gastNacheinander` in background.js), `rookhubGuest` selbst speichert, bevor er antwortet, und einem zweiten Frager
  (anderer Tab, Popup) den schon angelegten Gast derselben Instanz zurückgibt.
- **Übernahme** (seit RookHub 1.179.0 serverseitig auch Partien, Analysen, geteilte Linien): Worker nach der Ein-Klick-Verbindung (`mergeGuestAfterPair`, eigene fetch-Kopie, Ergebnis in
  `rookhubPairing.guestMerge`), Popup nach „Token von Hand speichern", nach `done` (falls der Worker scheiterte) und bei
  jedem Öffnen mit Verbindung (`tryGuestMerge`). 200 oder 400 `guest_token_invalid` → `rookhubGuest` löschen (nur wenn
  noch derselbe Token liegt); alles andere → behalten. „Trennen" löscht keinen Gast.
- **Kein automatisches Aufräumen, keine Limits** für Gastprofile — ausdrückliche Vorgabe des Users (19.12.2026).
- **403 `guest_account`** → `responseError` meldet `guest.err.account` (Funktion braucht ein echtes Konto). Ab RookHub 1.179.0
  kommt das nicht mehr vor; ältere Server antworten Gästen auf games, share-line, analyze-game usw. so — content/rookhub-api.js
  (`httpError`) und die Sharebar zeigen dann denselben Text.
- **Zu alte RookHub-Instanz** (v1.80.2): ein 404 auf `POST guest`, `guest/merge` oder `course-pgn` OHNE `code: 'not_imported'`
  heißt, der Endpunkt fehlt → `tooOldError` mit `err.rookhubTooOld` („braucht eine neuere RookHub-Version“, übersetzt),
  das Popup zeigt den Schlüssel in `#import-note`. Nur 404 + `not_imported` (RookHub ≥ 1.172.1) ist `download.none`.
- **RookHub startet neu** (v1.83.0, gemeldet 20.12.2026: „Alle Kurse holen" brach bei Kurs 61/73 mit „invalid json" ab, als die API
  wegen eines Deploys ~20 s weg war und der Proxy 502 + HTML lieferte). Import-Clients (`create({ auth: 'import' })`, oder
  `retryTransient: true`) wiederholen 502/503/504, Nicht-JSON bei Status 0/≥ 500 und Netzfehler nach `TRANSIENT_RETRY_MS`
  (2/5/10/20/40 s) und melden jeden Versuch über `onRetry({ seconds, attempt, max, status })` (Chessly 2.0: Status `rookhub.retrying`);
  danach `err.rookhubUnavailable` mit Statuscode. Nicht wiederholt: 200 mit HTML (falsche Adresse → weiter „invalid json", daran hängt
  `popup.conn.errNotRookhub`), 4xx, 500, Zeitüberschreitung. Test: `test/rookhub-client.test.js`.
- **Hintergrund nicht erreichbar** (v1.81.2, gemeldet 19.12.2026 mit 1.81.0 beim Download auf chessiverse, Browser unbekannt): „Could not
  establish connection. Receiving end does not exist." = `runtime.sendMessage` ohne Empfänger (Worker/Event-Page läuft nicht oder startet
  gerade — nach Update, Absturz des Erweiterungsprozesses, Aufwachen). Ursache beim Melder nicht nachgestellt. `sendWithWake` in
  lib/rookhub-client.js (alle Wege des Clients: Gast, Übernahme, Download, Import-Client der Content-Scripts) weckt einmal
  (`getBackgroundPage`, wo vorhanden), wiederholt nach `WAKE_RETRY_MS` (250/750/1500 ms) und wirft danach `err.backgroundUnreachable`
  (`backgroundUnreachable`, übersetzt: Seite neu laden, sonst Add-on aus/an bzw. Browser neu starten); andere Laufzeitfehler werden nicht
  wiederholt. popup.js/popup-share.js übersetzen dieselbe Meldung. Das chessiverse-Popup lädt bei fehlendem Empfänger IM TAB die Welt
  einmal je Popup nach und wiederholt (`cvSend`). Test: `test/empfaenger-fehlt.test.js`.
- **Download** (seit v1.80.1 ZWEI Knöpfe je Kurs-Box, gleichzeitig sichtbar, kein Auswahlmenü: `#xx-dl-lines` „Als Linien
  herunterladen" und `#xx-dl-tree` „Als Baum herunterladen"): `GET /api/extension/course-pgn?source=&courseId=&format=lines|tree`
  (bei Chessable die bid; ohne `format` liefert der Server lines; `tree` = alle Linien zu einem Zugbaum je Startstellung,
  Musterpartien unverändert angehängt — baut der Server) über den Worker mit `expect: 'text'`; 404 mit `not_imported` → `download.none`,
  400 bei ungültigem format. Dateiname bildet `pgnFileName` selbst (der Worker reicht keine Header durch), beim Baum mit
  `_tree` vor `.pgn`. Gespeichert per Blob + `<a download>`
  aus dem Popup (`saveTextFile`, Blob-URL wird erst nach 60 s freigegeben). **Bewusst ohne Permission `downloads`**: eine
  neue Permission löst in beiden Stores ein erneutes Review und in Chrome eine Rückfrage beim Update aus; `<a download>`
  mit Blob-URL funktioniert im Extension-Popup (Extension-Origin, gleiche Herkunft wie die Blob-URL). Sollte Firefox das
  im Popup nachweislich verschlucken (z. B. mit „Speicherort immer fragen", wenn das Popup beim Dialog zugeht), wäre der
  Ausweg `chrome.downloads.download({ url: blobUrl, filename })` mit Permission `downloads` — dann PRIVACY nachziehen.
- Tests: `test/gastprofil.test.js`.

## Große Kurse in Teilen (v1.84.0, braucht RookHub ≥ 1.177.0)

Gemeldet 19.12.2026 (externer Nutzer, Firefox, bezahlter chessiverse-Kurs): Status „reading → sending → invalid json“. Im
NPM-Log: `POST course-import` → 413 (Rumpf > 15 MB, HTML-Seite des Frontend-nginx → „invalid json“) und mehrfach 400 ohne
Upstream genau 30 s nach Beginn des Uploads (Abriss beim Hochladen; Verdacht: Firefox legt die Event-Page nach 30 s ohne
Ereignis schlafen, die Leitung schaffte ~0,5 MB/s).

- **`courseImport(body, { onProgress })`** am Import-Client (`lib/rookhub-client.js`), von allen vier Kurs-Welten benutzt
  (chessiverse, chess.com-Kurse, old.chessly, chessly 2.0). Passt die Anfrage (als UTF-8-JSON) in `COURSE_PART_BYTES` (3 MB),
  ändert sich nichts. Sonst: (1) `GET course-import?…&meta=true` — gleicher `hash` (SHA-256 über das PGN, `crypto.subtle`) und
  gleiches Ziel → nichts senden, `unchanged`; (2) `splitCoursePgn` schneidet an `[Event `-Grenzen in Stücke, die mit Hülle
  unter 3 MB bleiben (eine Riesenpartie hart, nie mitten in einem Ersatzzeichenpaar), `join('')` = PGN; (3) Teile nacheinander
  als `{ …, pgn: '', uploadId, part, parts, pgnPart }`, Status `import.sendingPart`. Ein abgerissener Teil (Port zu, Timeout,
  Netz) wird nach `PART_RETRY_MS` wiederholt — der Server überschreibt bzw. liefert das gemerkte Ergebnis. Höchstens 64 Teile.
- **`storedCoursePgn(source, courseId, known)`**: Stand eines Kurses in RookHub als PGN. Mit `known` (zuletzt gelesener oder
  gesendeter Text) fragt es erst `meta=true` und lädt nur bei anderem `hash` neu. Die Kurs-Welten lesen damit vor jedem
  Sichern den aktuellen Stand und führen in ihn zusammen — `course-import` ersetzt den Kurs ganz, und ein zweiter Tab oder ein
  anderer Rechner kann inzwischen mehr geholt haben.
- **Ältere RookHub**: `pgn` ist in Teilen leer → 400 „…valid PGN“ auf Teil 0 → `err.rookhubTooOld`, kein Bruchstück gespeichert.
- **413** wird in `responseError` immer zu `err.courseTooLarge` (auch die HTML-413, die vorher „invalid json“ hieß).
- **Wachhalten**: `background.js` ruft während einer laufenden weitergereichten Anfrage alle `KEEPALIVE_MS` (20 s)
  `runtime.getPlatformInfo` auf (best effort gegen das 30-s-Schlafen; Wirkung in Firefox nicht nachgemessen — die kleinen Teile
  sind die eigentliche Abhilfe).
- Test: `test/kurs-in-teilen.test.js`.
