# Architektur der Erweiterung

Dateibaum, Message-Protokoll und die ausführliche Modultabelle zu `extension/lib/`.

Ausgelagert aus `CLAUDE.md` (Regeln, Grenzen und Sicherheit stehen dort). Versionsangaben ohne Zusatz meinen RepCheck.

## Extension-Architektur (`extension/`)

```
extension/
├── manifest.json       # MV3, host_permissions: https://*/*, content_scripts auf chess.com + lichess.org + chessable.com (chessable hat ZWEI: token=isoliert, fen=world:MAIN); permissions: scripting/activeTab/storage/declarativeNetRequestWithHostAccess (letzteres nur für „Videos sichern")
├── content.js          # Hauptlogik chess.com/lichess: Zustand, Sprache, Zugliste, Prüfung, Popup-Einstiege, Navigation (Verdrahtung der Teil-Dateien)
├── content/            # Teil-Dateien von content.js (Z37): store.js (IndexedDB + rookhubConfig), rookhub-api.js (Worker-Proxy + Endpunkte), game-meta.js (Kopfdaten/Züge von chess.com/lichess), styles.js (Stylesheet), overview.js (Knopf je Partiezeile), local-repertoire.js (lokaler Modus), panel.js (Seiten-Panel), floating.js (♟ 🔎 📋 💾)
├── lib/site-adapters.js # Site-Adapter chess.com/lichess → `self.RepCheckSiteAdapters` (Z37)
├── chessable-token.js    # Content-Script (isoliert) auf chessable.com: liest localStorage-JWT → chrome.storage.local
├── chessable-activity.js # Content-Script (isoliert) auf chessable.com: misst aktive Trainingszeit → POST an RookHub; hält zudem den Browser-Kurs-Import-Zustand (Crawl/Mitschnitt/Live/Fortschritt) + chrome.runtime.onMessage-Bridge (`{type:'rc-import'}`), gesteuert vom Popup (kein On-Page-Panel mehr; ✓/○-Marker an den Linien bleiben)
├── chessable-activity/   # Teil-Dateien (isoliert, Z36): activity-tracker.js (Trainingszeit, Tagesstatistik), course-context.js (Kurs-ID/-Name/-Art, Brücken course-id/remember-line), capture-harvest.js (Mitschnitt, problem-/session-moves, review-lines), banners.js (Karten), chessable-fetch.js (Chessable-Abruf, Pause, Prüfung, Kursstruktur-Cache), crawl-report.js (Meldungen bei Abbruch von Kurs holen: unexpected-response, crawl-error), course-import.js (Kurs holen), import-bridge.js (ingest-Wege, Live-Anhängen, Popup-Brücke rc-import), progress-overlay.js (✓/○, Zähler), video-count.js (Videos je Kurs für die Startseite)
├── chessable-fen.js      # Content-Script (world: "MAIN") auf chessable.com: FEN-Copy/Search-Buttons + XP-Anzeige (Verdrahtung, Kurs-ID/-Name-Brücke, FEN-Suche)
├── chessable-fen/        # Teil-Dateien (MAIN, Z38): fen-feedback.js (Zug-Rückmeldung), fen-pool.js (⏳ + Hochrechnung), zen-extras.js (Next-/Hint-Fernklick, Geometrie der Kommentar-Spalte), zen.js (Vollbild/Zen), fen-toolbar.js (Leiste, Sichtbarkeit, Brücken)
├── lib/fen-extract.js    # FEN-Auslese (React-Fiber > cm-chessboard > chessground), MAIN-World → `self.RepCheckFenExtract` (Z38)
├── lib/chessable-course-id.js # Kurs-ID der Seite (URL > Fiber > Link) + „ist das eine Kursseite?" für beide chessable-Welten → `self.RepCheckCourseId` (S1-012); test/chessable-course-id.test.js
├── lib/chessable-course-names.js # geteilter Kern der Kursnamen-Auflösung (uid-Decode + getHomeData-Parsing + isNavLabel), Node-getestet; wird per Manifest in BEIDEN chessable-Welten geladen (isoliert vor chessable-activity.js, MAIN vor chessable-fen.js) → `self.RepCheckCourseNames`. Keine Inline-Kopien mehr — test/chessable-course-names.test.js hält das fest
├── background.js       # Service-Worker, proxied RookHub-Fetches (CORS-frei); öffnet nach der Installation die Willkommensseite
├── welcome.html / .js  # Willkommensseite (v1.59.0): verbinden, was RepCheck wo tut, Chessable-Buttons ankreuzen
├── popup-settings.js   # Popup: Chessable-Button-Einstellungen + „Erste Schritte" (S1-019, v1.68.13 aus popup.js ausgelagert). Die Popup-Skripte sind klassische Skripte in EINEM globalen Scope, popup.html lädt sie in fester Reihenfolge (Libs → popup.js → popup-connection.js → popup-settings.js → popup-share.js → popup-import.js); ein Skript darf beim Laden nur auf Früheres zugreifen, und kein Rückruf eines früheren Skripts auf ein späteres (ein Storage-Rückruf kann zwischen zwei <script>-Tags feuern). test/popup-laden.test.js lädt sie so in eine vm und prüft auch, dass kein Name doppelt deklariert ist. Seit Z39 auch die Kurs-holen-Pause
├── popup-connection.js # Popup: RookHub-Verbindung (1-Klick-Verbinden, Token von Hand, Trennen mit Widerruf) — Z39
├── popup-guest.js      # Popup: Gastprofil (v1.80.0) — Einmal-Zustimmung, Übernahme ins Konto, Download als Linien/Baum (#import-note)
├── popup-guest-consent.js # Popup + repertoires.html: Einmal-Zustimmung zum Gastprofil (#guest-consent, askGuestConsent) — v1.88.0 aus popup-guest.js gelöst
├── popup-repertoires.js # Popup + repertoires.html (GETEILT): Leerzustand der Prüfung (#rep-empty, Repertoire-Schalter, „Gastprofil anlegen") + Einstellung rcAutoUseForExtension (v1.85.0)
├── repertoires.html / .js # Seite der Erweiterung (v1.88.0): öffnet die Karte „kein Repertoire" über den Worker; repertoires.js = nur Gastgeber der geteilten Popup-Dateien
├── popup-share.js      # Popup: Sharebar (Link zur aktuellen Line) — Z39
├── chessiverse-activity.js # Content-Script (isoliert) auf chessiverse.com: „Kurs holen“ → POST /api/extension/course-import (v1.76.0, siehe `chessiverse.md`)
├── popup-chessiverse.js # Popup: „Kurs nach RookHub holen“ auf chessiverse.com
├── chesscom-course-activity.js # Content-Script (isoliert) auf www.chess.com/courses: „Kurs holen“/Mitschnitt → RookHub (v1.77.0, siehe `chesscom-kurse.md`)
├── chesscom-course-capture.js  # Content-Script (MAIN, document_start): Kurs-RPC-Antworten der Seite mitlesen
├── popup-chesscom-course.js    # Popup: chess.com-Kurs holen, Stopp, Mitschnitt, Hinweis
├── chessly-activity.js  # Content-Script (isoliert) auf old.chessly.com: „Kurs holen“/Mitschnitt → RookHub (v1.79.0, siehe `chessly.md`)
├── chessly-capture.js   # Content-Script (MAIN, document_start): Lizenzen, Kursstruktur, Lektionen der Seite mitlesen (XHR + fetch)
├── chessly2-activity.js # Content-Script (isoliert) auf chessly.com (2.0, Abo): „Kurs holen“/„Alle Kurse holen“/Mitschnitt → RookHub (v1.81.0)
├── chessly2-capture.js  # Content-Script (MAIN, document_start): Zugang, Kursliste, Struktur, Züge, Kommentare der Seite mitlesen
├── popup-chessly.js     # Popup: Chessly-Kurs holen (old.chessly.com und chessly.com), „Alle Kurse holen“ (nur chessly.com), Stopp, Mitschnitt, Hinweis
├── video-archiv.js     # Hintergrund: „Videos sichern“ — Warteschlange, Vimeo-HLS gebremst laden, Upload an RookHub, Referer-Regel, Fähigkeits-Abfrage (v1.87.0)
├── video-archiv-page.js # Content-Script (isoliert) auf chessly/old.chessly/chessable: sucht die Videos auf Zuruf des Popups (keine eigene Leiste mehr), „🎬 ✓“ auf der Chessable-Kursübersicht
├── popup-video.js      # Popup: Abschnitt „Videos sichern“ (nur bei vorhandener Fähigkeit)
├── popup-import.js     # Popup: RookHub-Import auf chessable.com (Kurs holen, Bannrisiko-Box, Mitschnitt, Fortschritt), pollt rc-import — Z39
├── popup.html / .js    # Toolbar-Button: Repertoire-Status (nur RookHub: die IndexedDB des Seiten-Origins ist im Popup leer, der tote Lese-Pfad ist seit v1.68.13 weg) + „Chessable-Token kopieren" + Sharebar + RookHub-Import (Browser) auf chessable.com [Ziel/Crawl/Mitschnitt/Live/Fortschritt, pollt chessable-activity.js per rc-import; Extension-only] + Chessable-Button-Einstellungen [chrome.storage.local `chessableButtons`, pro Button ein-/ausblendbar]. „Einstellungen"-Knopf klappt seit v1.55.0 IMMER die Popup-Einstellungen auf (`#settings-box`): RookHub-Verbindung [1-Klick-Verbinden + Rückfall „Token von Hand"] + Chessable-Buttons + Kurs-holen-Pause [`crawlDelay`, nur nach oben] + auf chess.com/lichess zusätzlich „Ordner / PGN auf der Seite…" → In-Page-Panel (openSettings)
├── icons/              # 16/48/128 PNG
├── generate-icons.py   # Placeholder-Generator (Pillow)
└── web-ext-config.cjs  # web-ext-CLI-Konfig (Firefox/Chromium-Test)
```

**Message-Protokoll** content ↔ background:
```js
chrome.runtime.sendMessage({
  type: 'rookhub-fetch',
  url, headers,
  method?: 'GET'|'POST',  // default GET
  body?: string,          // JSON string fuer POST
  expect: 'json'|'text',
})
  → { ok: bool, status: number, body: any, error?: string }
```

Der Background-Worker hat `host_permissions: ["https://*/*"]` und ist nicht an Page-CORS gebunden — funktioniert deshalb mit jeder RookHub-Instanz, unabhängig von deren CORS-Konfig.

## Module in `extension/lib/` im Einzelnen

| Datei | Global | Inhalt |
|---|---|---|
| `lib/repertoire-text.js` | `self.RepCheckLib` | `tokenizePgn`, `isMoveToken`, `parseMoveTokens`, `parsePgnText`, `normalizedFen`, `chessComPlayedAt`, `chessableSearchUrl`, `lichessGameId`, `chessComGameId`, `fetchMetaWithRetry`, `lichessChapterRef`, `parsePgnGame` |
| `lib/i18n.js` | `self.RepCheckI18n` | Sprachtabelle (siehe CLAUDE.md „Oberflächensprache") |
| `lib/chessable-course-names.js` | `self.RepCheckCourseNames` | Kursnamen/Nav-Label/uid-Decode — `rc`-Präfixe, weil Top-Level-Deklarationen in der MAIN-World im `window` der Seite landen |
| `lib/chessable-course-id.js` | `self.RepCheckCourseId` | Kurs-ID der Seite (v1.68.14, S1-012): `resolveCourseId({ pathname, fiberId, links })` in der Reihenfolge URL > React-Fiber > erster Kurs-Link, liefert `{ id, source }`; `isOnCourse(pathname, source)` (Kursseite laut `COURSE_PAGE_RE` oder ID aus URL/Fiber); in BEIDEN chessable-Welten geladen (IIFE, nur dieser eine Name im `window` der Seite) |
| `lib/chesscom-moves.js` | `RepCheckChessCom` | chess.coms TCN-Zugliste → SAN (`decodeTcn`, `sansFromTcn`) — zweite Zugquelle beim Partie-Speichern |
| `lib/chessable-crawl.js` | `RepCheckCrawl` | Crawl-/Ingest-Helfer (`splitIngestChapters`, `checkChessableResponse`, `looksBanned`, …) |
| `lib/chessable-feedback.js` | — | Zuordnung der Rückmeldungs-Icons |
| `lib/rookhub-client.js` | `self.RepCheckRookhub` | Seit v1.85.0 auch `sendAuthed` (Token ODER Gast, Gast-401 → einmal neu anlegen), `fetchRepertoires`, `setUseForExtension`, `isNoRepertoire`, `readAutoUseForExtension`/`withUseForExtension`; geladen auch in der chess.com/lichess-Welt (vor content/store.js). Seit v1.80.0 auch das Gastprofil: `readImportConfig`, `ensureImportConfig`, `createGuest`, `mergeGuest`, `fetchCoursePgn`, `pgnFileName`, `saveTextFile`, `create({ auth: 'import' })` (siehe `gastprofil-und-import-client.md`). Gemeinsamer RookHub-Client (v1.68.4): Standard-Adresse, `readConfig`, `buildMessage` (Bearer/JSON), `responseError` (401 → `err.tokenInvalid`, sonst Servertext/HTTP-Status), `create({ t }).request(path, { body })`. Bisher laufen die Import-Pfade von `chessable-activity.js` (`ingest`, `ingest/chunk`, `ingest/live`) und „Trennen" im Popup (`token/self`) darüber; die übrigen Aufrufer (Best-effort-Pfade, `rookhubProxy` in content.js, popup.js) ziehen mit der Zerlegung nach. Die Standard-Adresse steht zusätzlich in background.js/popup-connection.js/welcome.js/chessable-activity/capture-harvest.js — `test/rookhub-client.test.js` hält alle gleich |
| `lib/site-adapters.js` | `self.RepCheckSiteAdapters` | Site-Adapter chess.com/lichess (`ADAPTERS`, `chessComMoveList`, `LICHESS_FIGURINES`), nur vor `content.js` geladen (Z37); siehe `repertoire-pruefung.md` „Site-Adapter" |
| `lib/fen-extract.js` | `self.RepCheckFenExtract` | FEN der angezeigten Chessable-Stellung (React-Fiber > cm-chessboard > chessground), nur in der MAIN-World vor `chessable-fen.js` (Z38); Golden `test/chessable-fen-extract.test.js` |
| `lib/chessiverse-course.js` | `self.RepCheckChessiverse` | chessiverse.com (v1.76.0): `courseFromPath` (shortName aus `/courses/<kurs>/…`), `pickChapters` (Kapitel-PGNs eines Kurses aus den Einträgen der Seiten-IndexedDB `chessiverse-course-content`, neuester Stand nach `manifest.sourceVersion`), `explorerToPgn` (Zugbaum des Explorer-Endpunkts → PGN mit Varianten, chess.js hereingereicht), `pgnHeader`, seit v1.78.0 `parsePgnTree`/`chaptersToLines` (Variantenbaum → eine Partie je Linie) und `decodeSerialized`/`pickModelGames`/`modelGamesToPgn` (Musterpartien); Test `test/chessiverse-course.test.js` |
| `lib/chessly-course.js` | `self.RepCheckChessly` | old.chessly.com (v1.79.0): `courseFromPath`, `classifyUrl` (Lektion/Lizenzen/Next-Data), `parseLicenses`, `parseCourse` (Study/Drill = fetchable, Musterpartien, Art aus GameStage), `lessonToGames` (MovesGraph → eine Partie je Linie bzw. Musterpartie mit Varianten), `mergeCoursePgn`/`lessonIdsInPgn` (ohne doppelte Linien, `ChesslyAlsoIn`), `checkResponse` (über `checkRpcResponse` von chesscom-course.js); Tests `test/chessly-course.test.js`, `test/chessly-welt.test.js` |
| `lib/chessly2-course.js` | `self.RepCheckChessly2` | chessly.com 2.0 (v1.81.0): `courseFromPath`, `classifyUrl` (access/catalog/course/tree/moves/comments, nur `cag.chessly.com/beta`), `parseAccess`/`parseCatalog`/`parseCourseMeta`/`parseTree`, `studyToGames` (FEN-Kantengraph + FEN-Kommentare → eine Partie je Variante, Musterpartie mit Varianten), `checkResponse`; seit v1.82.0 die Nicht-Eröffnungskurse (`courseRefFromPath`, `classifyLegacyUrl`, `parseLegacy*`, `legacyTree`, `checkLegacyResponse`, `legacyLessonToGames` inkl. Quizze, `legacyKindOf`); Zusammenführen/`lessonIdsInPgn`/Kommentar-Markierungen aus `lib/chessly-course.js` (muss davor geladen sein); Tests `test/chessly2-course.test.js`, `test/chessly2-welt.test.js` |
| `lib/chesscom-course.js` | `self.RepCheckChesscomCourse` | chess.com-Kurse (v1.77.0): `courseFromPath`, `classifyRpc`, `readAccessToken`, `learningSessionIdFor` (Sitzungs-Id wie die Seite), `parseSession`, `commentText` (Kommentarbausteine C/M/S/V), `trainingToGame` (Variante → PGN), `mergeCoursePgn`/`variationIdsInPgn`, `checkRpcResponse`, `runCrawl` (geschützter Abruf-Lauf); Test `test/chesscom-course.test.js` |
