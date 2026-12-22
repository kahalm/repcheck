# Project Rules

## Auslieferung

Dieses Repo liefert **eine** Variante: die **Browser-Extension (Manifest V3)** im Verzeichnis
`extension/` — Chrome Web Store + Firefox AMO. RookHub-Aufrufe laufen über den
Background-Service-Worker (`background.js`), nicht über direktes `fetch()`.

**Das Tampermonkey-Userscript ist am 2026-09-20 entfallen** (`repcheck.user.js`, zuletzt v1.61.0).
Es war eine zweite, von Hand gepflegte Fassung derselben Logik: 4978 Zeilen, davon 1182 generiert
(Shared-Regionen) — also rund **3800 Zeilen Doppelpflege**, um ganze **17 Egress-Aufrufe** zu
isolieren (`chrome.runtime.sendMessage` statt `fetch`). Der Preis dafür waren zehn dauerhafte
Rückstände, drei davon nicht kosmetisch: keine `lineOids` (der Parser ordnete Linien
positionsbasiert zu), kein Byte-Splitting beim Buch-Crawl (der 48-MB-Fehler vom 2026-09-20 blieb
dort offen und war ohne `lineOids` auch nicht sicher zu beheben) und keine Prüfung unerwarteter
Chessable-Antworten (v1.60.0) — der Userscript crawlte also in eine Chessable-Sperre hinein,
statt zu stoppen.

**Folgen für bestehende Installationen:** `@updateURL`/`@downloadURL` zeigten auf die
`master`-Raw-URL. Mit dem Entfernen der Datei bekommt Tampermonkey dort einen 404; installierte
Kopien laufen unverändert mit 1.61.0 weiter und erhalten nie wieder ein Update. Ein
Abschieds-Hinweis wurde bewusst NICHT mehr ausgeliefert (er hätte vor dem Entfernen erscheinen
müssen). Umkehrbar ist das: Datei zurück auf `master` → Updates laufen wieder.

**IndexedDB-Layout** (DB `RepertoireCheckerDB`, Stores `handles` + `rookhub`) bleibt unverändert.
Der **Token** liegt seit v1.19.1 nicht im (seiten-lesbaren) IndexedDB, sondern extension-privat in
`chrome.storage.local` (bewusster Sicherheits-Tradeoff, s. „Sicherheit").

## Versioning
- Bei jeder Änderung in `extension/` muss die `version` in `extension/manifest.json` erhöht werden.
- Das ist seit dem Wegfall des Userscripts (2026-09-20) das EINZIGE Versionsfeld; die frühere
  Paritätsregel zwischen zwei Feldern entfällt.
- SemVer: patch für Bugfixes, minor für neue Features, major für Breaking Changes.

## Geteilte Module (`extension/lib/`)

Die reinen Helfer leben in EINER Quelle unter `extension/lib/` und sind Node-getestet
(`npm test`). Sie werden geteilt, weil die Extension in ZWEI Welten läuft — isoliert
(`chessable-activity.js`, `content.js`) und MAIN (`chessable-fen.js`) —, die getrennte globale
Scopes haben, und weil dieselben Funktionen in den Unit-Tests laufen sollen.

| Datei | Global | Inhalt |
|---|---|---|
| `lib/repertoire-text.js` | `self.RepCheckLib` | `tokenizePgn`, `isMoveToken`, `parseMoveTokens`, `parsePgnText`, `normalizedFen`, `chessComPlayedAt`, `chessableSearchUrl`, `lichessGameId`, `chessComGameId`, `fetchMetaWithRetry`, `lichessChapterRef`, `parsePgnGame` |
| `lib/i18n.js` | `self.RepCheckI18n` | Sprachtabelle (siehe „Oberflächensprache") |
| `lib/chessable-course-names.js` | `self.RepCheckCourseNames` | Kursnamen/Nav-Label/uid-Decode — `rc`-Präfixe, weil Top-Level-Deklarationen in der MAIN-World im `window` der Seite landen |
| `lib/chessable-course-id.js` | `self.RepCheckCourseId` | Kurs-ID der Seite (v1.68.14, S1-012): `resolveCourseId({ pathname, fiberId, links })` in der Reihenfolge URL > React-Fiber > erster Kurs-Link, liefert `{ id, source }`; `isOnCourse(pathname, source)` (Kursseite laut `COURSE_PAGE_RE` oder ID aus URL/Fiber); in BEIDEN chessable-Welten geladen (IIFE, nur dieser eine Name im `window` der Seite) |
| `lib/chesscom-moves.js` | `RepCheckChessCom` | chess.coms TCN-Zugliste → SAN (`decodeTcn`, `sansFromTcn`) — zweite Zugquelle beim Partie-Speichern |
| `lib/chessable-crawl.js` | `RepCheckCrawl` | Crawl-/Ingest-Helfer (`splitIngestChapters`, `checkChessableResponse`, `looksBanned`, …) |
| `lib/chessable-feedback.js` | — | Zuordnung der Rückmeldungs-Icons |
| `lib/rookhub-client.js` | `self.RepCheckRookhub` | Seit v1.85.0 auch `sendAuthed` (Token ODER Gast, Gast-401 → einmal neu anlegen), `fetchRepertoires`, `setUseForExtension`, `isNoRepertoire`, `readAutoUseForExtension`/`withUseForExtension`; geladen auch in der chess.com/lichess-Welt (vor content/store.js). Seit v1.80.0 auch das Gastprofil: `readImportConfig`, `ensureImportConfig`, `createGuest`, `mergeGuest`, `fetchCoursePgn`, `pgnFileName`, `saveTextFile`, `create({ auth: 'import' })` (siehe „Gastprofil"). Gemeinsamer RookHub-Client (v1.68.4): Standard-Adresse, `readConfig`, `buildMessage` (Bearer/JSON), `responseError` (401 → `err.tokenInvalid`, sonst Servertext/HTTP-Status), `create({ t }).request(path, { body })`. Bisher laufen die Import-Pfade von `chessable-activity.js` (`ingest`, `ingest/chunk`, `ingest/live`) und „Trennen" im Popup (`token/self`) darüber; die übrigen Aufrufer (Best-effort-Pfade, `rookhubProxy` in content.js, popup.js) ziehen mit der Zerlegung nach. Die Standard-Adresse steht zusätzlich in background.js/popup-connection.js/welcome.js/chessable-activity/capture-harvest.js — `test/rookhub-client.test.js` hält alle gleich |
| `lib/site-adapters.js` | `self.RepCheckSiteAdapters` | Site-Adapter chess.com/lichess (`ADAPTERS`, `chessComMoveList`, `LICHESS_FIGURINES`), nur vor `content.js` geladen (Z37); siehe „Site-Adapter" |
| `lib/fen-extract.js` | `self.RepCheckFenExtract` | FEN der angezeigten Chessable-Stellung (React-Fiber > cm-chessboard > chessground), nur in der MAIN-World vor `chessable-fen.js` (Z38); Golden `test/chessable-fen-extract.test.js` |
| `lib/chessiverse-course.js` | `self.RepCheckChessiverse` | chessiverse.com (v1.76.0): `courseFromPath` (shortName aus `/courses/<kurs>/…`), `pickChapters` (Kapitel-PGNs eines Kurses aus den Einträgen der Seiten-IndexedDB `chessiverse-course-content`, neuester Stand nach `manifest.sourceVersion`), `explorerToPgn` (Zugbaum des Explorer-Endpunkts → PGN mit Varianten, chess.js hereingereicht), `pgnHeader`, seit v1.78.0 `parsePgnTree`/`chaptersToLines` (Variantenbaum → eine Partie je Linie) und `decodeSerialized`/`pickModelGames`/`modelGamesToPgn` (Musterpartien); Test `test/chessiverse-course.test.js` |
| `lib/chessly-course.js` | `self.RepCheckChessly` | old.chessly.com (v1.79.0): `courseFromPath`, `classifyUrl` (Lektion/Lizenzen/Next-Data), `parseLicenses`, `parseCourse` (Study/Drill = fetchable, Musterpartien, Art aus GameStage), `lessonToGames` (MovesGraph → eine Partie je Linie bzw. Musterpartie mit Varianten), `mergeCoursePgn`/`lessonIdsInPgn` (ohne doppelte Linien, `ChesslyAlsoIn`), `checkResponse` (über `checkRpcResponse` von chesscom-course.js); Tests `test/chessly-course.test.js`, `test/chessly-welt.test.js` |
| `lib/chessly2-course.js` | `self.RepCheckChessly2` | chessly.com 2.0 (v1.81.0): `courseFromPath`, `classifyUrl` (access/catalog/course/tree/moves/comments, nur `cag.chessly.com/beta`), `parseAccess`/`parseCatalog`/`parseCourseMeta`/`parseTree`, `studyToGames` (FEN-Kantengraph + FEN-Kommentare → eine Partie je Variante, Musterpartie mit Varianten), `checkResponse`; seit v1.82.0 die Nicht-Eröffnungskurse (`courseRefFromPath`, `classifyLegacyUrl`, `parseLegacy*`, `legacyTree`, `checkLegacyResponse`, `legacyLessonToGames` inkl. Quizze, `legacyKindOf`); Zusammenführen/`lessonIdsInPgn`/Kommentar-Markierungen aus `lib/chessly-course.js` (muss davor geladen sein); Tests `test/chessly2-course.test.js`, `test/chessly2-welt.test.js` |
| `lib/chesscom-course.js` | `self.RepCheckChesscomCourse` | chess.com-Kurse (v1.77.0): `courseFromPath`, `classifyRpc`, `readAccessToken`, `learningSessionIdFor` (Sitzungs-Id wie die Seite), `parseSession`, `commentText` (Kommentarbausteine C/M/S/V), `trainingToGame` (Variante → PGN), `mergeCoursePgn`/`variationIdsInPgn`, `checkRpcResponse`, `runCrawl` (geschützter Abruf-Lauf); Test `test/chesscom-course.test.js` |

Eine Lib wird als eigenes Content-Script VOR ihren Konsumenten geladen (Manifest
`content_scripts`) — das ist die EINZIGE Stelle, an der sie eingetragen wird. Das Popup lädt in
Tabs, die vor Installation oder Update offen waren, per `executeScript` genau die Manifest-Liste
nach (`manifestScripts(consumer)` liest `chrome.runtime.getManifest().content_scripts`, nur die
isolierte Welt; seit v1.68.12 — Firefox liefert die Manifest-Pfade absolut als `moz-extension://…`,
`manifestScripts` vergleicht und liefert sie relativ, seit v1.68.15). Bis dahin standen die
Nachlade-Listen dreimal von Hand im Popup und
waren gedriftet (fehlende `lib/chesscom-moves.js`, `lib/i18n.js`, `lib/chessable-feedback.js`,
`chessable-token.js`). `test/nachlade-listen.test.js` hält Popup und Manifest gleich;
`test/chessable-course-names.test.js` prüft Manifest-Auslieferung und Lib-Nutzung und schlägt bei
einer wiederauferstandenen Inline-Kopie fehl.

### Teil-Dateien der Content-Scripts und des Popups (Zerlegung Z36–Z39, 10/2026)

`chessable-activity.js`, `content.js` und `chessable-fen.js` sind seit der Zerlegung nur noch die **Verdrahtung**
ihrer Welt; die Logik liegt in Teil-Dateien daneben: `chessable-activity/*.js` (isoliert), `content/*.js`
(isoliert), `chessable-fen/*.js` (MAIN). Wo in dieser Datei „in `chessable-activity.js`" usw. steht, ist die
ganze Welt gemeint (Konsument + seine Teil-Dateien). Regeln:

- **Laden**: im SELBEN `content_scripts`-Eintrag wie der Konsument, VOR ihm (nach den Libs). Das Popup lädt die
  isolierten Welten über `manifestScripts` mit — kein zweiter Eintrag nötig. `test/teil-dateien.test.js` prüft
  Manifest-Reihenfolge und Guard.
- **Guard**: jede Teil-Datei beginnt mit demselben Guard wie ihr Konsument (`__repcheckChessableActivity`,
  `__rdc_loaded`, `__repcheckChessableFen`) — lädt das Popup die Liste in einen laufenden Tab nach, legt keine
  Teil-Datei etwas neu an.
- **Keine Seiteneffekte beim Laden**: eine Teil-Datei legt nur Funktionen unter `self.RepCheckActivity.<teil>` bzw.
  `self.RepCheckContent.<teil>` / `self.RepCheckFen.<teil>` ab. Listener, Takte und Erst-Aufrufe stehen in
  `install*()`-Funktionen; der Konsument ruft sie in der Reihenfolge auf, die vorher im Code stand.
- **Abhängigkeiten per `init(deps)`**: was eine Teil-Datei von anderen braucht, setzt der Konsument vor allem anderen
  (die Funktionsrümpfe benutzen dieselben Namen wie vorher). In der MAIN-World löscht `chessable-fen.js`
  `self.RepCheckFen` danach wieder (jeder globale Name ist dort für die Seite sichtbar).
- **Geteilter Zustand nur über `S`**: liest oder schreibt eine Teil-Datei einen Wert, der einer anderen gehört, dann
  über das Objekt `S` — nie über eine Kopie. In der chessable-Welt hängt der Besitzer Getter/Setter in seinem `init` an
  `S` (z. B. `crawling` gehört `course-import.js`), in `content.js` definiert `content.js` selbst die Getter/Setter
  für seinen Zustand. Ein neuer geteilter Wert = ein neues Feld an `S`, beim Besitzer.
- **Popup**: klassische Skripte in EINEM Scope (`popup.js`, `popup-connection.js`, `popup-guest-consent.js`, `popup-guest.js`, `popup-repertoires.js`, `popup-settings.js`,
  `popup-share.js`, `popup-import.js`); spätere Skripte hängen ihre Neubeschriftung in `repaintHooks` ein, weil ein
  Sprachwechsel-Rückruf aus `popup.js` vor ihnen feuern kann.
- **Tests**: `test/welten-laden.test.js` lädt jede Welt wie das Manifest in eine vm und vergleicht alle Wirkungen
  (Listener, Takte, Storage, Nachrichten, Klicks) mit einem Golden aus dem Stand vor der Zerlegung
  (`test/fixtures/welten/`); `test/popup-golden.test.js` dasselbe fürs Popup. Anker-Tests schneiden Funktionen über
  `test/helpers/quelle.js` (`finde` sucht den Anker in allen Laufzeitdateien, `welt`/`popupWelt` liefern die ganze
  Welt) — ein Umzug zwischen Teil-Dateien braucht dann keine Teständerung.

**Workflow bei einer Logik-Änderung:** nur die Lib ändern → `npm test`. Der frühere Build-Schritt
(`build/assemble.mjs`, Sentinel-Regionen, `npm run build:userscript`) ist mit dem Userscript
entfallen — es gibt nichts mehr zu generieren.

**Eigenheiten einzelner Funktionen:**

- **⚙-Status/Settings-Banner** — das ⚙ ist entfernt; Einstellungen laufen über das Popup („Einstellungen" → `openSettings` → `togglePanel`), das Prüf-Ergebnis bleibt über `highlightDeviation` direkt in der Zugliste markiert. **Scheitert die ♟-Prüfung** (keine Züge, RookHub-Fehler inkl. 401 ohne lokales Set, weder Token/Gast noch lokales Repertoire), zeigt der ♟-Knopf ✗ und den übersetzten Grund im `title`, nach 3 s wieder ♟ (`flagCheckFailed`, v1.68.8 — wie 💾). Bis v1.68.7 liefen diese Fälle in `showBanner`, das seit v1.14.0 ein No-op war: der Klick endete stumm. `showBanner` ist entfernt. **Ausnahme seit v1.85.0**: antwortet RookHub mit dem Leerzustand (kein markiertes Repertoire, s. „Leerzustand der Prüfung"), gibt es statt des ✗ die bleibende Karte `#repcheck-norep-card` (ein lokales Set geht weiter vor). Test: `test/check-feedback.test.js`.
- **Chessable-FEN-Tools** — `chessable-fen.js` blendet seine Buttons seit v1.14.0 NUR auf der **Trainingsseite** ein (`isTrainingPage()`: `/practice`, seit v1.74.0 auch `/learn` und `/variation`; seit v1.74.1 EINE Regel `isTrainingPage` in `lib/chessable-course-id.js`, die auch der Umstellungs-Hinweis `rcButtonsNotice` in banners.js nutzt, S1-004); bei SPA-Navigation aus dem Practice-Mode raus wird die UI per `removeUi()` wieder entfernt. Seit v1.33.0 ist **jeder Button (Extension) einzeln ein-/ausblendbar** über das Popup (`chessableButtons` in `chrome.storage.local`): chessable-fen.js (MAIN-World, kein chrome.*-Zugriff) bekommt die Einstellung per postMessage-Bridge `chessable-buttons` von chessable-activity.js (isoliert, `chrome.storage.onChanged` → Live-Update) und blendet die Buttons via `applyButtonSettings()` ein/aus. **Seit v1.59.0 ist dort alles standardmäßig aus**: nur ein gespeichertes `true` zeigt ein Element, ein fehlender Schlüssel heißt aus (auch vor dem Eintreffen der Einstellung — kein Aufblitzen). Neben den sechs Buttons hängen auch der ⏳-Pool-Zähler (`pool`) und die Zug-Rückmeldung (`feedback`) an eigenen Schaltern (`buttonEnabled()` in `renderPool`/`renderFeedback`, auch im Zen). Ein neuer Button braucht also Checkbox in `popup.html`, Eintrag in `CB_KEYS` (popup-settings.js) und `btnRefs` — `test/chessable-buttons.test.js` hält die drei gleich.
- **Button-Styling** — seit v1.14.0 KEINE site-spezifischen Farben mehr; chess.com nutzt dasselbe dezente Dark/Light-Styling wie Lichess (die `[data-site="chesscom"]`-CSS-Overrides sind raus).
- **chess.com-Züge kommen von chess.com selbst** (v1.65.0, `lib/chesscom-moves.js`) — nicht mehr nur aus der Zugliste im DOM. `GET /callback/{live|daily}/game/{id}` (derselbe Abruf, der schon die Kopfzeilen holt) liefert `game.moveList` als **TCN**: zwei Zeichen je Halbzug, Feldnummer 0–63 über ein festes Alphabet; ein zweites Zeichen > 63 heißt Umwandlung (Figur aus `qnrbkp`, dazu links/geradeaus/rechts). `sansFromTcn` spielt die Züge auf einem chess.js-Brett nach und gibt SAN zurück. **Jeder Fehler ergibt eine LEERE Liste** (ungerade Länge, unbekanntes Zeichen, unspielbarer Zug, Crazyhouse-Einsetzzug) — eine halb gelesene Partie liefe sonst unbemerkt in den Import; dann greift weiter die DOM-Auslese. Anlass: auf `/analysis/game/<id>/review` rendert chess.com **gar keine** Zugliste (Dump 2026-09-24: 0 `.node`-Knoten), und Partie-Speichern tat dort nichts (bis v1.64.1 sogar stumm). Test-Vektor ist eine echte Partie: 94 Zeichen → genau die 47 Züge, die der Analyse-Tab derselben Partie zeigt.
- **„Partie speichern" (💾)** — bei Erfolg wird der öffentliche Teilen-Link `{RookHub-URL}/g/{shareToken}` (aus der Server-Antwort) in die Zwischenablage gelegt (`buildShareLink`); Button quittiert mit 🔗. Egress: `rookhubProxy`.
- **RookHub-Import (Browser) auf chessable.com** — seit v1.30.0 lebt die Import-UI (Ziel Repertoire/Buch, „⚡ Kurs holen", Mitschnitt importieren, „live anhängen", Fortschritt) im **Extension-Popup**, NICHT mehr als On-Page-Panel. Das Popup pollt/steuert `chessable-activity.js` (isolierte Welt) per `chrome.runtime.onMessage` `{type:'rc-import', action}` (`state`/`setTarget`/`crawl`/`importCaptured`/`setLive`/`refreshProgress`). Die In-Page-Marker (✓/○ an den Linien) + die ganze Import-/Crawl-/Live-Logik bleiben im Content-Script.
- **Kurs-holen-Pause** (v1.56.0) — zwischen zwei Chessable-Abrufen (`getList`, `getGame`) wartet der Crawl eine **zufällige** Zeit, Standard 2,5–3,5 s. **Extension**: im Popup unter „Einstellungen" einstellbar (`chrome.storage.local` `crawlDelay` = `{minMs,maxMs}`), aber **nur nach oben** — `normalizeCrawlDelay` in `lib/chessable-crawl.js` (von Popup UND `chessable-activity.js` genutzt) hebt alles unter 2,5 bzw. 3,5 s an, erzwingt max ≥ min und deckelt bei 120 s; `chessable-activity.js` führt den Wert per `storage.onChanged` live nach, auch in einen laufenden Crawl. Gewartet wird nur nach einem ECHTEN Abruf — aus dem Mitschnitt stammende Kapitel kosten keine Pause mehr (vorher 3 s auch ohne Request). Das Backoff bei 429/5xx bleibt auf Basis 3 s (`CRAWL_BACKOFF_BASE_MS`: 6/12/24/30 s).
- **Geteilter Linien-Cache beim Kurs holen** (v1.57.0, **Extension-only**) — nach der Kapitel-Phase fragt `crawlAndImport` per `POST /api/extension/chessable/cached-lines` (Batches à 5000), welche der noch zu holenden oids schon im geteilten piratechess-Rohdaten-Cache liegen. Für diese kein `getGame` und keine Pause: die Linie geht als `null` mit ihrer oid in den Ingest, piratechess setzt den Inhalt serverseitig ein (der Inhalt erreicht den Browser nie). Jeder Ingest (`crawlAndImport`, `flushLive`, `buildIngestChapters`) schickt je Kapitel **`lineOids` parallel zu `lines`** — ohne sie las der Parser positionsbasiert, und ein Teil der Linien eines Kapitels (inkrementell/live/Mitschnitt) landete unter der oid und dem Namen der ersten Einträge, galt also nie als importiert. Der finale Buch-Chunk trägt `courseJson` (echte getCourse-Antwort) + `complete: true` → piratechess cacht den Kurs als Ganzes, sofern lückenlos. Umgekehrt landen per Browser geholte Linien im Cache (nie überschreibend). Abwärtskompatibel: alte RookHub-Version → `cached-lines` 404 → nichts gecacht → alles selbst holen, keine `null`-Linien.
- **Import in Portionen** (v1.59.1, **Extension-only**) — „Mitschnitt importieren", „⚡ Kurs holen" (inkrementell) und „live anhängen" schicken nicht mehr alles in EINER Anfrage: `splitIngestChapters` (lib/chessable-crawl.js) schneidet nach UTF-8-Bytes auf ≤ 8 MB je Anfrage und verteilt ein zu großes Kapitel auf Teile mit derselben `chapterJson` (nur mit `lineOids`, sonst bleibt es ganz). Anlass: Felix bekam am 2026-09-14 viermal 413 — RookHubs Frontend-nginx deckelte `/api/` auf 15 MB, und Linien kommentierter Kurse wiegen entpackt ~0,5 MB. Beim Mitschnitt geht die erste Portion über `/ingest` (Import-Eintrag, Benachrichtigung), der Rest über `/ingest/live`. Der Buch-Crawl (`ingest/chunk`) blieb dabei zunächst ungeteilt (ein Kapitel je Anfrage) — das fiel am 2026-09-20 auf die Füße, s. v1.61.0. Seit 1.59.2 zählt „Kurs holen" die Kapitellisten sichtbar mit (`import.fetchingChapters`, vorher stand bei 36 Kapiteln mit Pause zwei Minuten „Kursstruktur") und nennt in der Abschlussmeldung auch verknüpfte Alt-Linien (`linked` aus `ingest/live`, RookHub ≥ 0.478.7; `import.linkedNote`) — ein Abruf, der 641 Linien ihre oid nachtrug, las sich sonst als „0 neue Linien angehängt".
- **Unerwartete Chessable-Antwort stoppt „Kurs holen"** (v1.60.0, **Extension-only**) — `crawlAndImport` holt getCourse/getList/getGame über `chessableGetChecked`, das jede Antwort mit `checkChessableResponse` (lib/chessable-crawl.js) prüft. Abbruch bei: kein 2xx (nach den 429/5xx-Wiederholungen; `chessableGet` hängt dafür `chessableStatus`/`chessableBody` an den Fehler), kein JSON, `{"error":…}` statt Daten, JSON ohne `course.data`/`list.data`/`game` (auch `{}`). 401 bleibt der bekannte Fehler (Anmeldung abgelaufen). Dahinter kann eine Anti-Crawling-Maßnahme stecken, deshalb: (1) die bis dahin geholten, geprüften Linien werden beim Repertoire noch angehängt — sonst müsste ein erneuter Lauf sie wieder bei Chessable holen (beim Buch nicht, das braucht den ganzen Kurs am Stück); (2) Karte auf der Seite und Hinweis im Popup (`rcCrawlAlert` in `chrome.storage.local`) mit Discord-Link und der Bitte, VOR einem erneuten Versuch dem Entwickler Bescheid zu geben — das Popup fragt vor dem nächsten „Kurs holen" nach und löscht den Hinweis erst nach der Bestätigung; (3) Meldung an RookHub (`POST /api/extension/chessable/unexpected-response`, RookHub ≥ 0.478.8) mit Endpunkt, lid/oid, Status, Grund, Fehlermeldung und einem Ausschnitt ≤ 1000 Zeichen, aus dem `scrubSnippet` E-Mail- und IP-Adressen entfernt (eine Cloudflare-Sperrseite nennt die IP). Sieht die Antwort nach einer Sperre aus (`looksBanned`: Fehlermeldung bzw. Nicht-JSON-Text mit banned/suspended/blocked/deleted — dieselbe Wortliste wie RookHubs `ChessableResponseAlertService.LooksBanned`, nur gemeinsam ändern), schreibt RookHub den Admins (höchstens einmal je Nutzer in 24 h), und die Karte sagt das. Anlass: zu 31 Linien kam am 30.06.2026 nur `{"error":{"message":"User is banned or deleted"}}`, und die lagen monatelang als „gecacht" im Linien-Cache. Passive Wege (Mitschnitt, ✓/○-Fortschritt, Startseiten-Zähler) prüfen bewusst nicht — sie holen nicht aktiv.
- **„Kurs nicht im Konto" ist kein Alarm** (v1.65.1) — antwortet Chessable mit `{"error":{"code":"BOOK_NOT_OWNED","data":{"name":…}}}` (getCourse, HTTP 400: das eingeloggte Konto besitzt den Kurs nicht), zweigt `chessableGetChecked` VOR dem Alarm-Pfad ab: `checkChessableResponse` liefert dafür `code` + `courseName`, `showNotOwned` zeigt eine Karte „Kurs nicht in deinem Chessable-Konto" mit Prüfhinweisen (richtiges Konto eingeloggt? unter „My Courses"? mehrteilige Kurse = je Teil eine eigene Seite), der Status sagt dasselbe. Kein `rcCrawlAlert`, kein Discord-Aufruf, keine Meldung an RookHub. Alte Hinweise aus v1.64.x mit diesem Code räumt das Popup still weg (`isNotOwnedAlert`), sonst fragte es vor dem nächsten Holen weiter nach dem Entwickler. Anlass: 24.09.2026 acht Versuche in sechs Minuten an „Lifetime Repertoires: King's Indian Defense - Part 1" (bid 77656), jeder mit der Bitte, dem Entwickler Bescheid zu geben; am 22.09. derselbe Code bei „Blohberger's Nimzo-Ragozin – Part 1".
- **Kopfdaten beim Speichern mit Wiederholung** (v1.73.1, 08.10.2026): `fetchChessComHeaders`/`fetchLichessGame` fragen über `fetchMetaWithRetry` (`lib/repertoire-text.js`) bis zu dreimal im Abstand von 1,5 s, solange Spielernamen fehlen — direkt nach Partieende lieferte chess.com noch nichts, RookHub speicherte „?" gegen „?" (Prod-Partie 63). Kommen trotzdem keine Namen, zeigt 💾 ⚠ mit Hinweis „noch einmal klicken"; RookHub ≥ 0.725.3 trägt fehlende Kopfdaten beim zweiten Speichern nach.
- **Kursstruktur-Cache `RepCheckCrawlCache`** (v1.72.0, **Extension-only**, `chessable-activity/chessable-fetch.js`) — getCourse und jede getList-Antwort von „Kurs holen" liegen 24 h in der IndexedDB `RepCheckCrawlCache` (Store `responses`, Schlüssel `<bid>:course` / `<bid>:<lid>`, Wert `{ text, at }`) — Content-Script, also im Speicher von **chessable.com**, nicht der Erweiterung (überlebt eine Deinstallation; steht so in PRIVACY.md). Ein zweiter Versuch nach Abbruch holt die Struktur nicht erneut. Seit 1.74.1: beim ersten Zugriff je Seitenaufruf (also beim nächsten „Kurs holen“) werden abgelaufene Einträge gelöscht (S1-003, vorher blieben sie für immer), und `harvestFromList` erntet nHard nur aus frisch geholten oder mitgeschnittenen Listen, nie aus dem Cache (S1-002: ein alter Wert setzte sonst den neueren aus dem Training bei RookHub zurück). Tests: `test/crawl-cache.test.js`, `test/ingest-batches.test.js`.
- **Jeder Abbruch geht an RookHub** (v1.73.0, RookHub ≥ 0.696.0, gewünscht 07.10.2026) — bricht „Kurs holen" mit einem Fehler ab, der KEINE unerwartete Chessable-Antwort ist (eigener Weg, `handleUnexpected`) und kein Stopp/„Kurs nicht im Konto"/fehlendes Chessable-Login (seit v1.75.2: `err.notLoggedIn` aus `chessableGet`, der Nutzer bekommt den Hinweis einzuloggen und neu zu laden; ein 401 wird weiter gemeldet), schickt `reportCrawlError` Kurs, Ziel, Phase (`lauf.phase`: structure/chapters/lines/sending), Fehlertext, geholte/gesendete Linien, Version und grob den Browser an `POST /api/extension/chessable/crawl-error` — RookHub loggt (`ChessableCrawlError`) und schreibt den Admins (1× je Nutzer+Kurs in 1 h). Bewusst über `chrome.runtime.sendMessage` direkt, NICHT über den RookHub-Client: am 07.10. war dessen Ausfall in Firefox genau der Fehler, der nie ankam. Ist die Erweiterung wirklich abgehängt (neu geladen), geht auch der Bericht nicht raus. Seit RookHub 0.695.1 bekommen die Admins außerdem JEDE unerwartete Antwort gemeldet, nicht nur Sperren; die Karte zeigt dann „Admins benachrichtigt" (1.72.1).
- **Buch-Kapitel in Teilen, „Erweiterung neu geladen"** (v1.69.1/v1.70.0, gemeldet 07.10.2026) — (1) Beim Ziel Kurs/Buch ging ein Kapitel erst raus, wenn es ganz geholt war; ein Abbruch mitten im vierten Kapitel eines Taktikkurses verwarf alles davon. Jetzt schickt `sendBookPart` spätestens nach `BOOK_PART_EVERY_MS` (60 s) das noch nicht Gesendete als Teil (`chapterKey` = lid, Byte-Teilung wie bisher, RookHub ≥ 0.495.0 hält die Kapitelnummer und schiebt die Liniennummer weiter); bei Stopp oder Chessable-Fehler liefert `rescueBookPart` den Rest noch ab, danach schließt der Abbruch-Chunk. Ein Abbruch kostet höchstens die letzte Minute. (2) `readConfig` schluckt Ausnahmen; nach einem Update/Neuladen der Erweiterung mitten im Lauf ist das Content-Script abgehängt (`chrome.runtime.id` fehlt, „Extension context invalidated") und daraus wurde „Nicht mit RookHub verbunden". Der Client meldet das jetzt als `err.extensionReloaded` (Seite neu laden).
- **Ziel aus der Kursart + Live-Zähler** (v1.69.0, gemeldet 07.10.2026) — (1) `getCourse` nennt die Kursart in `course.type` (an 80 gecachten Kursen gemessen: `opening` 52, `tactics` 13, `endgame` 10, `strategy` 5; `isRepertoire` war bei allen `false` und sagt nichts). `Crawl.targetForCourseType` macht daraus Repertoire (Eröffnung) bzw. Kurs/Buch (Rest), `applySuggestedTarget` setzt das Ziel, sobald die Struktur geladen ist — aber nur, solange der Nutzer für diesen Kurs nicht selbst umgeschaltet hat (`targetChosenFor`). Das Popup folgt dem Zustand, bis der Nutzer die Radios anfasst (`ciTargetTouched`), und nennt die Erkennung darunter (`import.targetDetected`). (2) „Auf RookHub: 80/741" zählt beim Holen mit: `ingestChunk`/`ingestLive` tragen die angenommenen `lineOids` sofort in `importedOids` ein (`markImported`, nur für den angezeigten Kurs). Vorher kam die Menge nur beim Seitenaufruf bzw. alle 60 s neu, und der Zähler stand, während darunter die Linien liefen. Beim Repertoire springt er in den Schritten der Zwischen-Anhänge (≥ 60 s bzw. Kapitelgrenze) — gezählt wird, was wirklich bei RookHub liegt.
- **Kursname: Kachel-Badges kappen, Linie fragen, Buch-Abbruch abschließen** (v1.60.2) — (1) Chessables Kurskachel ist EIN Link, dessen `textContent` Titel und Fortschrittsbadges zusammenklebt („Short & Sweet0%Priority0/15variations✓ 0/15" hieß am 19.09. ein Repertoire). `rcCleanCourseTitle` (lib/chessable-course-names.js) kappt am ersten Badge (`\d%`, Priority/Priorität, `N/M variations|Varianten|lines|Linien`, `✓ N[/M]`); alle drei `currentCourseName()` (chessable-activity.js, chessable-fen.js) bevorzugen ein Überschriften-Element im Link und laufen den Text hindurch. (2) Vor dem Seitentext kommt `game.name` aus einer mitgeschnittenen/geholten Linie (`parseCourseNameFromGame` in lib/chessable-crawl.js) — Chessables eigene Angabe, auch für Kurse, die nicht im Konto liegen und deshalb in der Kursliste per Token fehlen. RookHub ≥ 0.484.1 liest denselben Wert serverseitig aus den Linien und stellt ihn vor den gesendeten Namen. (3) Buch-Ziel: nach dem ersten gesendeten Kapitel ist am Server ein Import-Eintrag offen (`bookOpen`); erreicht der Lauf den finalen Chunk nicht (Stopp, Fehler, unerwartete Antwort), schickt das `finally` `ingestChunk(…, true, { aborted: true })` — der Eintrag schließt mit Zählern, die importierten Kapitel bleiben, Status `import.abortedPartial`. Vorher blieb er am Server bis zum Aufräumen (30 min) auf „läuft".
- **Buch-Crawl teilt große Kapitel** (v1.61.0, **Extension-only**) — der Buch-Zweig von `crawlAndImport` schickt ein Kapitel nicht mehr als EINE Anfrage, sondern durch dasselbe `splitIngestChapters` wie Mitschnitt/Repertoire (≤ 8 MB je Anfrage). Anlass: Kapitel 30 („London System – Mainline", 87 Linien) eines Lifetime-Repertoires riss am 2026-09-20 das 48-MB-Limit von `ingest/chunk`; Kestrel lehnt anhand `Content-Length` ab, und RookHubs Fehler-Handler machte daraus ein nacktes **HTTP 500** — der Lauf starb dort, alles ab diesem Kapitel fehlte (Felix: 1290 von 1881 Linien). Die Teile tragen denselben `chapterKey` (die lid) und bleiben serverseitig EIN Kapitel: RookHub ≥ 0.495.0 hält die Kapitelnummer und schiebt nur die LINIENnummer weiter — der Parser wirft die Einträge ohne Inhalt aus `list.data` und begänne sonst je Teil wieder bei `.002`, also genau auf den Linien des Vorgängers (LineId = `Datei:Round`). Alt-Client ohne `chapterKey` → jeder Chunk ist wie bisher ein eigenes Kapitel.
- **Eine Import-Schiene: auch das BUCH holt inkrementell** (v1.63.0) — `crawlAndImport` überspringt jetzt für BEIDE Ziele die Linien, deren oid schon auf RookHub liegt. Der frühere Schalter `incremental = target !== 'book'` bündelte zwei verschiedene Fragen; er ist in `skipKnown` (was wird geholt) und `viaSession` (wie wird es geschickt) zerlegt. Das Buch war ausgenommen, weil seine LineId an der Round-Nummer hängt und ein Skip die Nummerierung verschiebt — seit RookHub **0.496.0** ist die Chessable-oid die Identität einer Linie und die Nummer nur ein Etikett, seit **0.497.1** sucht der Import bei einer Kollision den nächsten freien Platz. Jeder Chunk trägt deshalb `partial`, sobald etwas übersprungen wurde: daran erkennt der Server, dass eine Nummern-Kollision NICHTS über die Identität aussagt (ohne das Signal deutet er dieselbe Kollision umgekehrt — als dieselbe Linie mit geändertem Inhalt, was bei einem vollständigen Re-Import richtig ist). Der finale Chunk meldet `complete: !partial` — nach einem Teil-Import hat der Lauf die übersprungenen Linien gar nicht geholt, piratechess dürfte den Kurs also nicht als Ganzes cachen. **Braucht RookHub ≥ 0.497.1** (kein Fallback eingebaut: Server und Extension gehören demselben Betreiber). Was der Umbau NICHT ändert: der Transportweg. Das Buch streamt weiter über die Chunk-Sitzung (`ingest/chunk` — daran hängen Import-Eintrag, Benachrichtigung und Watchdog), das Repertoire hängt über `ingest/live` an; das ist ein Unterschied im Lebenszyklus, keine doppelte Logik. Nutzen: ein halb importierter Kurs kostet beim erneuten Holen nur noch die fehlenden Linien statt aller (gemeldeter Fall: 591 statt 1881).
- **Repertoire sichert unterwegs** (v1.68.3) — „Kurs holen" mit Ziel Repertoire schickt nicht mehr alles erst am Ende: an einer Kapitelgrenze gehen die bis dahin geholten Linien über `ingest/live` raus, sobald seit dem letzten Anhängen ≥ 60 s vergangen sind (`REPERTOIRE_APPEND_EVERY_MS`), und JEDER Abbruch — Stopp, unerwartete Antwort, Chessable-401, Netzfehler — hängt den Rest samt den schon geholten Linien des angefangenen Kapitels noch an; der Status nennt die Zahl (`import.unexpected.saved`). Vorher sicherte nur die unerwartete Antwort die Teilmenge: ein Stopp oder 401 nach 1200 von 1881 Linien (gut eine Stunde Pause) verwarf alles, ein geschlossener Tab ebenso, und der nächste Lauf holte sie wieder bei Chessable. Die Zeitschranke hält die Zahl der `ingest/live`-Aufrufe (jeder ein Read-Modify-Write auf die ganze PGN) klein, wenn Kapitel aus Mitschnitt oder Cache ohne Pause durchlaufen. Neu Angehängtes wird erst nach Erfolg aus dem Puffer genommen; schon Angehängtes überspringt der Server über die oid. Der Zwischen-Anhang ist best effort (v1.68.6): scheitert er (502 beim Neustart oder Deploy von RookHub), bleibt der Puffer liegen, und die nächste Kapitelgrenze nach Ablauf der Schranke oder der Schluss-Anhang versucht es erneut; erst `REPERTOIRE_APPEND_MAX_FAILS` (2) Fehlschläge hintereinander brechen den Lauf ab, Token ungültig oder keine Verbindung sofort, damit bei kaputtem RookHub nicht noch eine Stunde bei Chessable geholt wird. Der Schluss-Anhang wird einmal wiederholt (nach `REPERTOIRE_APPEND_RETRY_MS`), bevor der Status „Fehler" meldet. Das Buch bleibt, wie es war (Chunk-Sitzung, `aborted` im `finally`). Test: `test/ingest-batches.test.js` führt `crawlAndImport` mit gestubbten Abrufen aus.
- **„Kurs holen" nur auf einer Kursseite** (v1.68.14, S1-012) — die Kurs-ID kommt in beiden Welten aus `lib/chessable-course-id.js` (URL > Fiber > Link). Bis v1.68.13 hatte jede Datei ihre eigene Fassung: `chessable-activity.js` fiel ohne Kurs in URL und Bridge auf den ERSTEN `a[href*="/course/"]` zurück, `chessable-fen.js` nahm den Link sogar vor dem Fiber. Auf der Startseite (Kurskarten verlinken `/course/{bid}`) meldete `importState` damit `onCourse: true` für die erste Karte, das Popup schaltete „Kurs holen" frei, und nach der Bannrisiko-Bestätigung (ohne Kursnamen) lief ein Crawl für einen Kurs, den niemand gewählt hatte. Jetzt: `pageCourseId()` liefert nur auf einer Kursseite eine ID (`isOnCourse`: Pfad `/course|practice|learn/{n}` oder ID aus URL/Fiber) — `importState` (onCourse/bid/courseName) und `crawlAndImport` (sonst `err.noCourse`, nichts geholt) nutzen sie; `currentCourseId()` mit Link-Rückfall und Sticky bleibt für die Trainingszeit-Zuordnung. Die Bridge `course-id` trägt dafür `courseIdSource`; als Fiber zählt in der isolierten Welt nur eine Bridge-ID mit `courseIdSource: 'fiber'` (eine alte `chessable-fen.js` ohne Quelle nicht). Die Bannrisiko-Box nennt den Kurs (`import.warn.course`/`import.warn.courseId`). Test: `test/chessable-course-id.test.js`.
- **Fortschritts-Zähler auf Kursübersicht und Startseite** (v1.58.0, **Extension-only**) — zweiter Anlauf nach dem Revert von v1.52.0, diesmal mit Ankern aus echten Inspector-Dumps (volles `pageHtml`, 13.09.): Kursübersicht `#chapterBoxes a.levelBox[href=/course/{bid}/{lid}]` → Badge `✓ done/total` in `.progressVisuals` neben Chessables eigenem Zähler, Kurs-Summe an `h1.courseUI-bookChapter`; Startseite `#mainBooksList .bookHome[data-bid]` → Badge in `.bookDetails` (NIE über Links — dieselben Kurs-Links stehen auch in Dropdown-Menüs). Zähler = Schnittmenge aus `/chessable/progress`-oids und der Kursstruktur (getCourse `includeVariations`), nicht der rohe oid-Count (das war der 413-bei-365-Fehler). Kursstruktur wird je bid in `chrome.storage.local` `courseStructures` gemerkt (7 Tage, max. 80 Kurse, `pruneStructures`); Kurs-/Kapitelseiten legen sie beim Laden ab, die Startseite holt fehlende mit Pause (`crawlPauseMs`, max. 25 je Besuch) und zeigt den Linien-Stand nur für Kurse, die auf RookHub liegen; seit v1.90.0 steht dahinter die Videozahl („🎬 1/5“, s. „Videos sichern“). `ensureProgress` läuft nur noch auf `/course|practice|learn/{bid}` — vorher löste die Startseite ein getCourse für den erstbesten Kurs-Link aus.


## chessiverse.com → RookHub-Repertoire (v1.76.0, Extension-only)

Wunsch 19.12.2026: RepCheck soll neben Chessable auch Kurse von chessiverse.com nach RookHub bringen. Mitschnitt und
Endpunkte: `~/claude/chessiverse-mitschnitt/NOTIZEN.md` (nicht im Repo).

- **Welt**: eigener `content_scripts`-Eintrag für `https://chessiverse.com/*` + `www.` (isoliert): `chess.min.js`,
  `lib/i18n.js`, `lib/rookhub-client.js`, `lib/chessiverse-course.js`, `chessiverse-activity.js` (Guard
  `__repcheckChessiverse`). Keine Oberfläche auf der Seite; das Popup (`popup-chessiverse.js`, Abschnitt
  `#chessiverse-import`) pollt `{type:'rc-chessiverse', action:'state'|'fetch'}` und lädt die Welt in alte Tabs über
  `manifestScripts('chessiverse-activity.js')` nach.
- **Kurs-Id** = shortName aus der Adresse (`/courses/waywardcounter/study`). Name und UUID aus der eigenen Kursliste
  (`GET /users/<uid>/courses/explorer-courses`, einmal je Seite und Kurs).
- **Quelle 1 — Klartext-PGN aus der IndexedDB `chessiverse-course-content`** (Store `content`): die Seite entschlüsselt
  den Kurs selbst und legt je Kapitel `chapter:<uid>:<packId>:<n>` das ganze PGN mit Kommentaren ab; `courseKeys` =
  [UUID, shortName], der neueste `bootstrap:reader:…` nennt die gültige `packId`. Gibt es erst, wenn der Kurs einmal im
  Lesemodus („Study") offen war.
- **Quelle 2 — Explorer-Endpunkt** `GET /users/<uid>/courses/<UUID>/explorer?library=main` (Bearer = Firebase-ID-Token
  aus der IndexedDB `firebaseLocalStorageDb`, Eintrag `firebase:authUser:…` → `value.stsTokenManager.accessToken`):
  `nodes[]` = [Eltern, Stellung, Zug, ?, Kapitel], Eltern immer vor den Kindern, erstes Kind = Hauptlinie. Nur Züge.
  Abgelaufenes Token (`expirationTime`) → „anmelden und neu laden" (die Seite erneuert es selbst).
- **Grenzen**: den verschleierten `content`-Endpunkt NICHT entschlüsseln; zu chessiverse nur GET (höchstens drei je
  Klick), nie `positions/lookup`/`nodes` (schreibt Fortschritt); die IndexedDBs der Seite nur lesen — fehlt eine,
  bricht `onupgradeneeded` das Anlegen ab (vorher `indexedDB.databases()`). `test/chessiverse-course.test.js` hält das fest.
- **RookHub**: `POST /api/extension/course-import` `{ source: 'chessiverse', courseId, courseName, pgn }` (RookHub
  ≥ 1.168.0, `ExternalCourseImportService`): erstes Holen legt ein Eröffnungsrepertoire an (`UseForExtension` aus wie bei
  Chessable-Importen), weitere ersetzen die Datei `chessiverse-<kurs>.pgn`, gleicher Inhalt = `unchanged`. Kein Ziel
  „Kurs/Buch" — chessiverse-Kurse sind Repertoires. Erfolg setzt `rcCourseFetched` (Einführung).
- **Eine Partie je Linie** (v1.78.0, Vorgabe des Users): chessiverse liefert je Kapitel EINE Partie mit allen Varianten
  (Wayward: 197 Linien, 1611 Knoten). RookHub zählt Partien als Linien — der erste Import lag dort als EINE Linie
  (Prod-Repertoire 355, 19.12.2026). `chaptersToLines` zerlegt den Baum in seine Wege Wurzel → Blatt, in Chessable-Form:
  `[White]` = Linienname (die Abzweigungen von der Hauptlinie, z. B. „3. Qf3 4. d3“, Hauptlinie „Main line“),
  `[Black]` = Kapitel, `[Round]` = „Kapitel.Linie“, `[Event]` = Kurs; Kommentare, Zugzeichen (`??` → `$4`) und
  NAGs bleiben an ihren Zügen, der Einleitungstext steht vor der ersten Linie. Gleiche Züge an derselben Stelle werden
  ein Knoten, gleiche Linien über Kapitel hinweg einmal; Zugumstellungen sind getrennte Linien (Baum, keine Schleifen).
  Mit chess.js geprüft: ein unspielbarer Zug fällt mit seinem Zweig heraus. Gilt für beide Quellen (IndexedDB und
  Explorer). Test gegen den echten Zugbaum: `test/fixtures/chessiverse/wayward-explorer.pgn` → 197 Linien.
- **Sparsame Form für große Kurse** (v1.93.1, gemeldet 12/2026: Kurs mit rund 2 MB PGN → 15 Teile, RookHub 400 „exceeds the maximum
  of 32 MB"): jede Linie wiederholt die Kommentare ihrer gemeinsamen Anfangszüge, der Text wächst auf ein Vielfaches. Würde die
  Ausgabe größer als `MAX_FULL_BYTES` (8 MB UTF-8, Option `maxFullBytes`), bricht `chaptersToLines` ab und schreibt neu: jeder
  Kommentar nur in der ERSTEN Linie durch seinen Zug, Züge/NAGs/Linien/Kopfzeilen unverändert (`sparse: true`). Kommentare, die nur an
  übersprungenen doppelten Linien hängen, wandern an die gleiche ausgegebene Linie (`rescueComments`). Unter der Schwelle byte-gleich
  wie vorher — nicht ändern, sonst gelten alle importierten Kurse als geändert.
- **Musterpartien** (v1.78.0, Wunsch des Users): die Seite legt ihre geparsten Musterpartien in derselben IndexedDB ab
  (`parsed:2:<uid>:<UUID>:…:model`, `data.serialized` = Objektgraph `{ root, entries: [{ kind: array|object|map,
  values }] }`, Werte `{ref}`/`{undefined:true}`; je Partie `headerData` (echte Lichess-Kopfzeilen), `rootComments`,
  `courseTree`). Sie kommen als eigenes Kapitel „Model Games“ (Name wie der Reiter der Seite, sprachunabhängig, damit
  ein erneutes Holen in anderer Sprache nicht „geändert“ meldet) hinter die Linien: `[White]` = „Model Game n: Weiß –
  Schwarz“, echte Spieler/Elo als `ModelWhite`/`ModelBlack`/`…Elo`, `Site`/`Date`/`Result` der Partie, Einleitung mit
  Spielern, Elo, Ergebnis und Link. Sie zählen in RookHub wie jede Linie (RookHub kennt keine Linie „nicht prüfen“
  außer `[RookHubHidden]`, und das blendet sie ganz aus). Über den Explorer-Rückweg gibt es keine Musterpartien.
- **Offen**: Stellungsprüfung über `POST positions/lookup` (in welchem eigenen chessiverse-Kurs steht diese Stellung?) ist
  bewusst nicht gebaut — der Aufruf ist ein POST an chessiverse.

## chess.com-Kurse → RookHub-Repertoire (v1.77.0, Extension-only)

Wunsch 19.12.2026 („chess.com und chessable sind gleiche Firma — was bei einem geht, wird beim zweiten auch gehen", mit
Massenholen). Mitschnitt und Endpunkte: `~/claude/chessiverse-mitschnitt/CHESSCOM-KURSE.md` (nicht im Repo).

- **Welten**: (1) MAIN, `document_start`, `https://www.chess.com/courses/*`: `chesscom-course-capture.js` hängt sich vor
  die Seite in `window.fetch` und reicht NUR den Antworttext von `GetCourseLearningSession`/`GetCourseTrainingForLearning`
  per postMessage weiter (keine Header, kein Token). (2) isoliert, gleiche Adressen: `lib/chessable-crawl.js`,
  `lib/rookhub-client.js`, `lib/chesscom-course.js`, `chesscom-course-activity.js` (Guard `__repcheckChesscomCourse`).
  **chess.min.js und lib/i18n.js stehen NICHT in diesem Eintrag** — der `www.chess.com/*`-Eintrag davor lädt sie in
  dieselbe isolierte Welt, und i18n zweimal wirft (Top-Level-`const`). Das Popup lädt in alten Tabs deshalb erst diese
  beiden (nur wenn sie fehlen), dann `manifestScripts('chesscom-course-activity.js')`.
- **Abruf** (Connect-RPC `POST /service/courses/rpc/chesscom.courses.v1.CoursesTrainingService/<Methode>`, same-origin, Cookies
  + `Authorization: Bearer` aus localStorage `CoursesAuthenticationAccessToken` — ohne JWT antwortet chess.com 500
  „User not found"). Die `learningSessionId` bildet die Seite selbst aus `COURSES_SESSION` (SHA-1 über
  `<kurs>:<anker>`, Anker 4 h gültig); RepCheck rechnet sie nach und schreibt nie in den Speicher der Seite.
- **Nur freigeschaltete Varianten**: `accessType` muss `…FULL_ACCESS` sein, `…INFORMATIONAL` bleibt draußen. Für
  „Vorschau"-Varianten ruft die Seite vor dem Training ein „Vorschau beanspruchen" auf — ein schreibender Aufruf, den
  RepCheck NICHT macht. Was die Seite selbst geladen hat (Mitschnitt), zählt trotzdem.
- **Schutz wie bei Chessable** (`runCrawl`): Pause aus `crawlDelay` (live), 429/5xx mit Retry-After bzw. Backoff
  6/12/24/30 s, jede Antwort durch `checkRpcResponse` (auth → „neu laden", kein Alarm; challenge = Cloudflare-Prüfseite,
  wird nie gelöst; http/json/error/shape). Unerwartet → `rcChesscomCrawlAlert` + Karte mit Discord-Link + `POST
  /api/extension/course-import/unexpected-response` (RookHub ≥ 1.169.0, Endpunkt-Liste wortgleich in
  `ExtensionController.ExternalUnexpectedEndpoints` und `RPC_METHODS`). Bannrisiko-Box mit Kursnamen JEDES Mal (kein
  „nicht mehr zeigen"), nach einem Alarm mit Rückfrage. Inkrementell: `GET /api/extension/course-import` liefert den
  gespeicherten Stand, `[ChesscomVariationId]` je Partie ist die Identität; alle 10 Varianten und bei jedem Abbruch wird
  gesichert (`POST course-import` mit dem zusammengeführten PGN, Datei `chesscom-<kurs>.pgn`).
- **PGN**: eine Partie je Variante, White = Variante (Linienname), Black = Kapitel, Round = Position im Kurs — dieselbe
  Lesart wie Chessable-Repertoires (`RepertoireLineSource.ParseGames`: Kapitel = `[Black]`, Linie = `[White]`); bis v1.77.1
  standen beide vertauscht. Kommentare aus
  `postComment` (V-Blöcke nach Text in runden Klammern, als Freitext — keine PGN-Varianten), NAGs als `$n`. Die
  `alternativeMoves` bleiben bewusst draußen: sie sind keine Empfehlung des Autors und würden Abweichungen als
  „im Repertoire" werten.
- **Offen**: ein Abbruch ohne chess.com-Anteil (RookHub weg, Netz) geht nicht an RookHub (bei Chessable `crawl-error`).

## old.chessly.com → RookHub-Repertoire (v1.79.0, Extension-only)

Wunsch 19.12.2026: gekaufte Kurse von Chessly 1.0 (old.chessly.com) wie chess.com-Kurse holen. Mitschnitt und Endpunkte:
`~/claude/chessiverse-mitschnitt/CHESSLY.md`, Abschnitt „old.chessly.com" (nicht im Repo). Die neue chessly.com (API `/beta`, Abo)
hat seit v1.81.0 eine eigene Welt — Abschnitt „chessly.com (Chessly 2.0)" unten.

- **Welten**: (1) MAIN, `document_start`, `https://old.chessly.com/*`: `chessly-capture.js` beobachtet XMLHttpRequest (die Seite
  ruft die API per axios) und fetch (Next-Data) und reicht NUR den Antworttext von GET-Lektion, Lizenzen und Kurs-Next-Data per
  postMessage weiter. (2) isoliert: `chess.min.js`, `lib/i18n.js`, `lib/chessable-crawl.js`, `lib/rookhub-client.js`,
  `lib/chesscom-course.js` (runCrawl, checkRpcResponse), `lib/chessly-course.js`, `chessly-activity.js` (Guard `__repcheckChessly`).
  Popup `popup-chessly.js` (`#chessly-import`), Nachrichten `{type:'rc-chessly', action}`.
- **Abruf**: `https://cag.chessly.com` (ohne `/beta`), nur GET mit `credentials: 'include'` (HttpOnly-Session-Cookie der Seite —
  RepCheck liest kein Cookie). Reihenfolge: Lizenzen (`/users/current-user/courses-activity/licenses`; ohne Lizenz für den
  Kurs kein einziger Lektionsabruf) → Kursstruktur (Mitschnitt, `__NEXT_DATA__` der Kursseite oder EIN Abruf
  `/_next/data/<buildId>/<locale>/dashboard/courses/<kurs>.json`) → je fehlender Study-/Drill-Lektion
  `/users/current-user/courses/<kurs>/lessons/<lektion>`. NIE schreibende Aufrufe (progress, progress-reset, migrate-courses,
  Gutscheine, Bot-Partien, user-reported-issues), kein Klick auf der Seite (auch nicht Cookie-Banner). Videos und Quizze
  (SAN/MOVE/VANILLA/SPOTTER_QUIZ) bleiben draußen.
- **Schutz**: `runCrawl` aus chesscom-course.js mit `check` = `checkResponse('lesson')` und `endpoint` `ChesslyLesson`
  (Pause aus `crawlDelay`, 429/5xx-Backoff, Abbruch bei unerwarteter Antwort). Unerwartet → `rcChesslyCrawlAlert`, Karte,
  `POST /api/extension/course-import/unexpected-response` mit `source: 'chessly'`, Endpunkt `ChesslyLicenses`/`ChesslyCourse`/
  `ChesslyLesson` (Spiegel: `ExtensionController.ExternalUnexpectedEndpoints` und `ENDPOINTS` in der Lib). Bannrisiko-Box mit
  Kursnamen jedes Mal. Alle 10 Lektionen und bei jedem Abbruch wird gesichert.
- **PGN** (Wunsch 19.12.: wie Chessable-Repertoires EINE Partie je Linie): je Blatt des MovesGraph eine Partie, Weg ab der Wurzel
  mit den Kommentaren aller Züge darauf. `[Black]` = Modulname (RookHub liest das Kapitel aus `[Black]`), `[White]` = Lektion
  (· Line n), `[Round]` = Lektion.Linie, `[ChesslyLessonId]`, `[ChesslyLine]`, `[ChesslyLessonType]` (Study/Drill/ModelGame),
  Startstellung ≠ Grundstellung → `[SetUp]`/`[FEN]` (Endspiel-/Mittelspielkurse). Kommentare: Texte des Autors,
  Pfeile/Markierungen als `[%cal]`/`[%csl]` (Threats rot, Opportunities grün), **Drill-Fehlermeldungen** (`ErrorMessages`, der
  Hinweis, wenn der Lernende den Zug nicht findet) als „Hint: …" an genau diesem Zug, `CompletionComments` am Ende der Hauptlinie.
  Knoten, die schon auf dem Weg liegen (Zugumstellungs-Schleifen), werden nicht erneut betreten; unspielbare Züge (chess.js)
  schneiden ihren Ast ab. **Doppelte Linien**: beim Zusammenführen fällt jede Linie weg, die gleich einer früheren oder Teilfolge
  einer anderen ist (Drills wiederholen die Studies); ihre Lektion wandert in `[ChesslyAlsoIn]` der Partie, die sie enthält, damit
  das inkrementelle Holen (`lessonIdsInPgn`) sie nicht erneut abruft. **Musterpartien** (Modul/Lektion „Model Game(s)"): EINE
  Partie je Lektion mit Nebenlinien als PGN-Varianten, `[Black "Model Games"]` — RookHub nimmt solche Kapitel aus Trainingslinien
  und Abweichungen heraus (`TrainingLinesService.IsGamesOrExercisesChapter`).
- **RookHub**: `course-import` mit `source: 'chessly'`, `courseId` = Kurs-UUID, `kind` aus GameStage/Kursname
  (opening/middlegame/endgame, nur beim Anlegen) — RookHub ≥ 1.170.0. Datei `chessly-<kurs>.pgn`.
- **Rechte**: keine neuen host_permissions (`https://*/*` deckt cag.chessly.com), neue `content_scripts.matches`
  `https://old.chessly.com/*` (isoliert + MAIN) — im Store-Dashboard bei der Begründung der Content-Scripts nennen.
- **Offen**: Lektionen ohne eine einzige Linie werden bei jedem „Kurs holen" erneut abgerufen (kommt praktisch nicht vor);
  ändert Chessly eine Study, verschwinden mit ihren alten Linien auch die per `ChesslyAlsoIn` vermerkten Drills und werden beim
  nächsten Lauf neu geholt.

## chessly.com (Chessly 2.0, mit Abo) → RookHub-Repertoire (v1.81.0, Extension-only)

Wunsch 19.12.2026 (User hat ein Abo, 55 Kurse). Mitschnitt und Endpunkte: `~/claude/chessiverse-mitschnitt/CHESSLY.md`, Abschnitt
„chessly.com (Chessly 2.0) mit Abo" (nicht im Repo).

- **Welten**: (1) MAIN, `document_start`, `https://chessly.com/*` + `www.`: `chessly2-capture.js` beobachtet fetch UND XMLHttpRequest
  (welche die Seite nimmt, ist nicht gesehen) und reicht nur den Antworttext von GET `cag.chessly.com/beta/…` access, `openings/courses`,
  `openings/courses/<kurs>`, `…/<kurs>/tree`, `studies/<id>/moves`, `studies/<id>/comments` weiter. (2) isoliert: `chess.min.js`, `lib/i18n.js`,
  `lib/chessable-crawl.js`, `lib/rookhub-client.js`, `lib/chesscom-course.js`, `lib/chessly-course.js`, `lib/chessly2-course.js`,
  `chessly2-activity.js` (Guard `__repcheckChessly2`). Nachrichten `{type:'rc-chessly2', action:'state'|'crawl'|'crawlAll'|'stop'|'importCaptured'}`.
  Popup: dieselbe Box wie old.chessly (`popup-chessly.js`, `#chessly-import`), auf chessly.com mit `clType = 'rc-chessly2'` und dem Knopf
  `#cl-crawlall`; Rückfrage bei „Alle" nennt die Kurszahl (`catalogCount`, falls mitgeschnitten).
- **Ablauf**: Zugang (`/users/current/access`, `mode !== 'subscription'` → `clImport2.err.noSub`, kein Inhaltsabruf, kein Alarm) →
  RookHub-Stand (`GET course-import`) → `/tree` (Studies nach Kapitel-/Study-`index`; Studies nur mit Video-Kacheln werden nie abgerufen) →
  Name (Verzeichnis/Mitschnitt, sonst `/openings/courses/<kurs>`) → je fehlender Study moves + comments über `runCrawl` (ein „Item" = Study,
  `fetchTraining` holt beide Teile; nach 429 wird nur der fehlende Teil neu geholt). **Pause vor JEDEM echten Abruf außer dem ersten**
  (`holen()`, `S.abrufe`), `runCrawl` selbst pausiert nicht (`pauseMs: () => 0`). „Alle Kurse": Verzeichnis `/openings/courses`, dann
  dasselbe je Kurs; ein vollständiger Kurs kostet nur `/tree`. Stopp greift nach der laufenden Study bzw. vor dem nächsten Kurs.
- **Endpunkt-Namen** für `unexpected-response`: dieselben wie old.chessly (`ChesslyLicenses` = Zugang/Verzeichnis, `ChesslyCourse` = Struktur/Kurs,
  `ChesslyLesson` = Study, `variationId` = Study-UUID) — bewusst KEINE RookHub-Änderung. Folge: der Admin-Link in der Meldung zeigt auf
  `old.chessly.com/dashboard/courses/<kurs>` (`ChessableResponseAlertService`), obwohl der Kurs auf chessly.com liegt.
- **PGN**: eine Partie je `variationId` (Kanten mit dieser Id ab ihrer Startstellung; Stellung auf dem Weg nicht zweimal), `[White]` = Study ·
  Variation n, `[Black]` = Kapitel, `[ChesslyLessonId]` = Study-Id (damit greifen `mergeCoursePgn`/`lessonIdsInPgn` aus lib/chessly-course.js
  unverändert), `[ChesslyLine]`, `[ChesslyVariationId]`, `[Site]` = `https://chessly.com/courses/<kurs>`. Kommentare über `comments[nextFen]`
  (exakt, sonst erste vier FEN-Felder), Highlights → `[%csl]` (threats R, opportunities G); `arrows` war im Mitschnitt immer `null` —
  angenommen sind Feldpaare als Text oder `{from,to,color}`. Ohne variationIds: je Blatt eine Partie. Kreis zurück zur Startstellung → erster
  Schlüssel gilt als Start. Musterpartien (Kapitel/Study „Model Game(s)") EINE Partie mit Varianten.
- **Nie**: `/progress/…`, `tiles/<id>/claim`, Klicks auf der Seite (auch Cookie-Banner). Alarm-Schlüssel `rcChesslyCrawlAlert` wie old.chessly.
- **Rechte**: keine neuen host_permissions; neue `content_scripts.matches` `https://chessly.com/*`, `https://www.chessly.com/*` (isoliert + MAIN).
- **Fortsetzen + Speicher** (v1.81.1, gemeldet 19.12.2026: Firefox, nach 33 von 55 Kursen ließ sich das Popup nicht mehr öffnen —
  auch nicht nach Schließen des Tabs, erst ein Firefox-Neustart half; danach begann „Alle Kurse" wieder bei Kurs 1). Ursache nicht
  nachgestellt; Verdacht: der gemeinsame Erweiterungsprozess (Hintergrundskript + Popup) hing oder war abgestürzt. Gehärtet:
  (1) `background.js` bricht jede weitergereichte RookHub-Anfrage nach `FETCH_TIMEOUT_MS` (5 min) ab und meldet `timeout after 300 s`,
  statt die Antwort ewig offen zu halten; (2) das Popup schickt nie zwei `state`-Abfragen gleichzeitig (`clTickBusy`), `clSend` gibt nach
  10 s auf; (3) `alleHolen` gibt nach jedem Kurs Kursstruktur und Mitschnitt frei (`kursFreigeben`, außer dem Kurs der offenen Seite),
  `einenKurs` die Teiltexte jeder Study. **Fortsetzen**: nach jedem fertigen Kurs (geholt/aktuell/leer) steht seine Id in
  `chrome.storage.local` `rcChessly2AllRun` = `{ startedAt, updatedAt, total, done: [ids] }` (lib: `RUN_KEY`, `resumeInfo`, `startRun`,
  `markRunDone`; 14 Tage gültig); ein vollständiger Lauf löscht ihn, Stopp/Abbruch/geschlossener Tab lassen ihn stehen. Die Rückfrage im
  Popup (lädt dafür `lib/chessly2-course.js`) bietet dann „Fortsetzen ab Kurs n/N" (`crawlAll` mit `resume: true`: fertige Kurse ganz ohne
  Abruf, auch ohne RookHub-GET) und „Neu von vorn" (`resume: false`). Der angefangene Kurs holt nur fehlende Studies (gesichert wird alle 10
  Studies und bei jedem Abbruch; bei geschlossenem Tab gehen höchstens die letzten ≤ 9 verloren). Test: `test/chessly2-alle-kurse.test.js`.
- **Offen**: Testdaten nachgebaut (Chrome-Abgleich am 19.12. nicht möglich, Erweiterung nicht verbunden) — Format von `/tree` (Objekt mit
  `chapters` oder Array) und Verzeichnis (Array oder `{courses}`) werden beide angenommen. Studies ohne eine einzige Linie werden bei jedem Lauf
  erneut abgerufen.

## chessly.com Nicht-Eröffnungskurse → RookHub-KURS (v1.82.0, Extension-only)

Wunsch 19.12.2026 („Tactics Masterclass" u. a.; Ziel KURS, nicht Repertoire). Mitschnitt: `~/claude/chessiverse-mitschnitt/CHESSLY.md`,
Abschnitt „chessly.com non-opening-courses" (Chrome mit Abo, 19.12.). Echte Antworten gekürzt in `test/fixtures/chessly2/legacy-*.json`.

- **API**: `cag.chessly.com/beta/legacy/…` — die alten Chessly-1.0-Kurse in camelCase: `/legacy/courses` (Verzeichnis, 18 Kurse, `tags`
  Middlegame/Endgame/Beginners/Coming soon), `/legacy/courses/<kurs>`, `…/<kurs>/chapters`, `/legacy/courses/chapters/<kapitel>/lessons`
  (`type` VIDEO, STUDY, DRILL_AND_PRACTICE, VANILLA_/MOVE_/SAN_/SPOTTER_QUIZ), `/legacy/courses/lessons/<id>` (`study`|`drill`|`quiz`).
  Seiten-Pfad `/non-opening-courses/<kurs>[/chapters/<k>/lessons/<l>]` → `courseRefFromPath` liefert `{ id, legacy: true }`.
- **Welt**: derselbe Code wie Chessly 2.0 (`chessly2-activity.js`, `chessly2-capture.js` liest die legacy-Antworten mit), Zweig über
  `istLegacy(cid)` (`S.legacy` aus Pfad/Verzeichnis/Mitschnitt). Struktur = Kapitel + Lektionsliste je Kapitel (`legacyTree`, gleiche Form wie
  `parseTree`), Inhalt = EIN Abruf je Study/Drill/Quiz (`runCrawl`, `check` = `checkLegacyResponse('legacyLesson')`), Videos nie.
  Endpunkt-Namen für `unexpected-response`: `LEGACY_ENDPOINTS` → dieselben drei Chessly-Namen (keine RookHub-Änderung).
  „Alle Kurse holen" = Eröffnungsverzeichnis + `/legacy/courses` (`catalogCount` = Summe), Fortsetzen wie gehabt.
- **PGN**: Study/Drill werden in die PascalCase-Form von old.chessly umgesetzt (`grossGraph`) und laufen durch `lessonToGames` (eine Partie je
  Linie, `Hint: …`, `CompletionComments`, `[%cal]`/`[%csl]`), `[Site]` = `https://chessly.com/non-opening-courses/<kurs>`. Quiz = EINE Partie
  (`quizToGame`): `[FEN]` = `positionFen`, erster Zug `contextMove` mit der Frage; MOVE/SAN_QUIZ: Lösung als Zug mit Rückmeldung, falsche Züge
  als Varianten „Wrong: …", `*` als „Other moves: …"; VANILLA/SPOTTER_QUIZ: „Answer: …"/„Wrong: …" im Kommentar. `[ChesslyLessonType "Quiz"]`,
  `[ChesslyQuizType]`. `mergeCoursePgn` (lib/chessly-course.js) lässt Quizze wie Musterpartien unangetastet (keine Teilfolgen-Dublette).
- **RookHub**: `POST course-import` mit `target: 'course'` und `kind` aus `legacyKindOf` (Endgame-Tag/Name → endgame, tactic/checkmate → tactics,
  opening → opening, sonst middlegame) — RookHub legt einen KURS an bzw. aktualisiert ihn; `GET course-import`/`course-pgn` wie gehabt.
  Eröffnungskurse bleiben Repertoire (kein `target`).
- Tests: `test/chessly2-nonopening.test.js` (Lib gegen echte Antworten), `test/chessly2-welt.test.js` (Kurs holen, inkrementell, Mitschnitt,
  Alle Kurse).
- **Zugfolge + Quiz-Auswahl** (v1.83.0, braucht RookHub ≥ 1.176.0; gemeldet 20.12.2026: Kurs „immer einen Zug zu früh", Quizze ohne
  Antwortwahl). Chessly spielt bei Drills/Quizzen den Gegnerzug (`contextMove` bzw. erster Drill-Zug, `withFirstAutoMove`) selbst; der
  Lernende spielt die andere Seite. Deshalb: `[SolverColor "white|black"]` (Drill: `studentColor`, Quiz: Seite am Zug nach dem
  contextMove) → RookHub spielt den ersten Zug vor (StartPly 0). Studies sind auf Chessly reines Durchklicken → `{[%info]}` am Anfang
  (RookHub: Info-Linie). SAN_/VANILLA_QUIZ → `[RookHubQuiz "<Base64 von UTF-8-JSON>"]` `{v:1, kind:'choice', question, shapes, options:
  [{text, correct, feedback, shapes, move?}]}` (Pfeile/Markierungen als `{o,d,b}`, Threats rot, Opportunities grün; SAN-Antwort mit UCI-Zug),
  SPOTTER_QUIZ → `kind:'squares'` mit `squares`/`feedbackCorrect`/`feedbackWrong`; MOVE_QUIZ bleibt Zugaufgabe (mit SolverColor).
  Base64 selbst gebaut (`base64Utf8`; in der vm-Welt gibt es weder btoa noch Buffer). Alle Partien tragen `[ChesslyFormat "2"]`:
  `legacyLessonIdsInPgn` zählt nur Lektionen in diesem Format als vorhanden — ein erneutes „Kurs holen" holt alte Lektionen also neu, und
  RookHub aktualisiert die Linien gleicher LineId in-place (Fortschritt bleibt). `mergeCoursePgn` vergleicht Format-2-Partien nur innerhalb
  derselben Lektionsart (ein Drill ist keine Dublette einer Study mehr — er wird anders gespielt).
- **Fortschritt „Lektion n/N"** (v1.83.0): bei Nicht-Eröffnungskursen zählt der Lauf alle Lektionen (Studies, Drills, Quizze; „Tactics
  Masterclass" 447), Anzeige `clImport2.progressLessons` statt „Study n/N".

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
- **Ältere RookHub**: `pgn` ist in Teilen leer → 400 „…valid PGN“ auf Teil 0 → `err.rookhubTooOld`, kein Bruchstück gespeichert.
- **413** wird in `responseError` immer zu `err.courseTooLarge` (auch die HTML-413, die vorher „invalid json“ hieß).
- **Wachhalten**: `background.js` ruft während einer laufenden weitergereichten Anfrage alle `KEEPALIVE_MS` (20 s)
  `runtime.getPlatformInfo` auf (best effort gegen das 30-s-Schlafen; Wirkung in Firefox nicht nachgemessen — die kleinen Teile
  sind die eigentliche Abhilfe).
- Test: `test/kurs-in-teilen.test.js`.

## Zwei Adressen der Standard-Instanz (v1.91.0, Wunsch 21.12.2026)

Vorgabe ist `https://rookhub.org`; `https://rookhub.oberschmid.homes` führt auf DIESELBE Instanz (gleiche Datenbank, gleiche Tokens).
- **Nichts wird umgeschrieben**: eine gespeicherte alte Adresse samt Token, Gast und Video-Warteschlange bleibt, wie sie ist.
  `sameInstance` (lib/rookhub-client.js, background.js; Liste auch in video-archiv.js) behandelt genau diese zwei Origins als eine
  Instanz (Gast, Übernahme, Token-Widerruf). Andere Adressen zählen weiter nur bei gleichem Origin.
- **Rückfall** (`rookhubFetch` in background.js, auch für video-archiv.js über `self.RepCheckRookhubFetch`): ist eine der beiden nicht
  erreichbar (Netz, DNS, Zertifikat; hängende Verbindung nach 10 s geprüft), geht die Anfrage an die andere, 10 min lang direkt. Nie bei
  HTTP-Antworten, nie bei selbst eingetragenen Instanzen; schreibende Anfragen nur, wenn die Adresse wirklich tot ist (Probe
  `GET /api/menu` ohne Token). Neue direkte Aufrufe an RookHub im Worker über `rookhubFetch`, nicht `fetch`.
- **Verbinden** (`pickPairUrl`): offener Tab der gewünschten, sonst der anderen Adresse; ist die gewünschte tot, die lebende. Das JWT
  kommt weiter nur aus einem Tab genau der Adresse, über die verbunden wird.
- Keine Manifest-Änderung außer der Version (`https://*/*` deckt rookhub.org), also keine neue Rechteabfrage.
- Test: `test/zwei-adressen.test.js`.

## Verbinden optional (v1.81.0, Wunsch 19.12.2026)

Die RookHub-Verbindung ist kein Pflichtschritt mehr: Willkommensseite = (1) was RepCheck wo tut, (2) Chessable-Buttons; Verbinden steht
zugeklappt am Ende (`#connect` → `<details id="connect-details">`, `#connect` im Hash klappt auf). Popup: „Erste Schritte" ohne
Verbinden (`onboardingState` kennt nur course/buttons), Einstellungen öffnen sich ohne Verbindung NICHT mehr selbst, die Verbindung liegt in
`<details id="conn-details">` „RookHub-Konto verbinden (optional)" (läuft eine Verbindung, klappt sie auf). chessable.com: `installVerbindenKarte`
zeigt die Karte „nicht verbunden" nicht mehr (Code von `maybeShowConnectPrompt` bleibt), der Buttons-Hinweis wartet nicht mehr auf eine
Verbindung. Die Statuszeile „Gast – mit Konto verbinden, um zu behalten/teilen" bleibt (vom User so gewünscht). Test: `test/onboarding.test.js`.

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

## Abschiedsseite + anonyme Installations-Kennung (v1.86.0, braucht RookHub ≥ 1.179.0)

Wunsch 20.12.2026: wissen, warum neue Nutzer nach wenigen Minuten gehen.
- `rcInstallId` (chrome.storage.local): zufällige UUID v4 (`crypto.randomUUID`, sonst getRandomValues), angelegt im Worker bei
  jedem Start/Install/Update, falls sie fehlt; Lib `ensureInstallId` erzeugt sie ebenso. KEIN Token, keine Konto-Id.
- **Abschiedsseite**: `updateUninstallUrl()` in background.js → `chrome.runtime.setUninstallURL(byeUrl(...))` =
  `<Origin von rookhubConfig.url, sonst https://rookhub.org>/repcheck/bye?v=<manifest>&b=<chrome|firefox|edge|other>&l=<en|de|hr>&i=<installId>`.
  Sprache: `rcLang`, sonst erste passende `navigator.languages`, sonst en. Nur HTTPS (bzw. localhost) als Basis; > 1023 Zeichen →
  Standard-Instanz. Neu gesetzt beim Worker-Start, nach onInstalled und bei `storage.onChanged` von `rookhubConfig`/`rcLang`.
- **Zuordnung**: `installId` im Rumpf von `POST guest` (Lib `createGuest`); `POST /api/extension/install {installId, version, browser}`
  mit Token oder Gast — im Worker nach der Ein-Klick-Verbindung (`reportInstallAfterPair`, eigenes fetch mit dem neuen Token),
  im Popup nach „Token speichern" (popup-connection.js) und beim Öffnen mit Token/Gast (popup-repertoires.js) über
  Lib `reportInstallOnce`. Merker `rcInstallReported` = `<origin>|id<tokenId>|<version>` (ohne Token-Id: `h`+16 Hex des
  SHA-256 des Tokens — nie der Token); Erfolg und 404 (ältere RookHub) werden gemerkt, sonstige Fehler beim nächsten Öffnen erneut.
- background.js trägt eine Kopie von `newInstallId`/`ensureInstallId`/`browserKey` (Worker lädt die Lib nicht);
  `test/abschied.test.js` prüft Gleichheit der Schlüssel und der Browser-Erkennung.
- Store-Dashboards: anonyme Kennung + Abschiedsseite in den Datenschutzangaben (CWS) bzw. bei AMO nennen.
- Tests: `test/abschied.test.js` (Kennung stabil, URL, Sprache, keine Token-Daten, Längengrenze, Reaktion auf Speicheränderungen,
  installId im Gast-Rumpf, install einmal je Token+Version), `test/token-lifecycle.test.js` (install nach dem Verbinden).

## Leerzustand der Prüfung + „Gäste dürfen alles" + Einstellung (v1.85.0, braucht RookHub ≥ 1.179.0)

Anlass 20.12.2026: 27 externe Konten hatten RepCheck verbunden, nur 5 ein Repertoire mit `UseForExtension`. Neue Nutzer
verbanden, die Prüfung fand nichts (✗ für 3 s), nach ~5 min waren sie weg.

- **Einstellung** `rcAutoUseForExtension` (Popup → Einstellungen → „Repertoire-Prüfung", Checkbox `#auto-use-ext`,
  popup-repertoires.js). Fehlender Schlüssel = true, nur ein gespeichertes `false` schaltet ab
  (`readAutoUseForExtension`). Jeder Kurs-Import schickt den Wert beim SENDEN gelesen als `useForExtension` mit:
  `client.courseImport` (alle vier Kurs-Welten, bei Teil-Uploads in JEDEM Teil — `withUseForExtension` vor dem Zerlegen) und
  `rookhubRequest` in chessable-activity.js (ingest, ingest/chunk je Chunk, ingest/live). Der Server markiert nur ein dabei NEU
  angelegtes Eröffnungs-Repertoire; ältere ignorieren das Feld.
- **Gäste dürfen alles**: s. „Gastprofil" („Zwei Speicher", „Wer nimmt den Gast"). Sichtbarkeit von 💾 und Zeilenknopf folgt
  „Token ODER Gast" (über `loadRookhubConfig`). Kein Content-Script legt einen Gast an (`test/leerzustand.test.js` prüft
  das am Quelltext); angelegt wird nur im Popup über die Einmal-Zustimmung.
- **Leerzustand erkennen**: `isNoRepertoire(analysis)` = `code === 'no_repertoire'` (RookHub ≥ 1.179.0, HTTP 200) oder
  `repertoireFileCount === 0` (ältere). Im Popup: `GET repertoires?kind=opening` leer.
- **Popup** (`#rep-empty`, popup-repertoires.js; Zustand über `setRepEmpty`/`repStateHooks` aus popup.js, weil popup.js früher
  lädt): „Noch kein Repertoire für die Prüfung" + Wege (Kurs holen mit Links zu Chessable, chess.com/courses, chessiverse,
  Chessly; PGN in RookHub `/repertoire` nur mit Konto, sonst Hinweis; lokal Ordner/PGN) + Liste `GET repertoires?all=true&kind=opening`
  mit Schalter je Repertoire (`setUseForExtension` → `PUT repertoires/{id}/use-for-extension`, 404 ohne Text =
  `err.rookhubTooOld`); nach dem Einschalten lädt `refreshStatus` neu. Weder Token noch Gast: Knopf „Gastprofil anlegen" →
  `ensureImportConfig` mit `ask: askGuestConsent(host, 'profile')` (Texte `guest.consentProfile.*`).
- **Seite** (chess.com/lichess): `runCheck` zeigt im Leerzustand ohne lokales Set `showNoRepertoireCard()` (floating.js) — kleine
  bleibende, schließbare Karte über den Knöpfen (Styles in content/styles.js, hell/dunkel wie die Knöpfe). Ihr Knopf schickt
  `{type:'rc-open-repertoires'}` (seit v1.88.0; bis v1.87.x `rc-open-popup` mit `chrome.action.openPopup()` und Rückfall auf die
  Willkommensseite in Firefox/älterem Chrome — vom User so nicht gewollt, entfernt). Kein Netz/Token-Fehler/sonstiges bleibt beim
  ✗-Tooltip. Bewusst KEINE Schalter in der Karte (Seiten-DOM: Seiten-Skripte könnten sie bedienen).
- **Seite `repertoires.html`** (v1.88.0, Vorgabe des Users 20.12.2026): der Worker öffnet sie auf `rc-open-repertoires` in ALLEN
  Browsern gleich per `tabs.create` (Extension-Origin; Absender-Prüfung wie beim Fetch-Proxy); ein offener Tab der Seite wird
  wiederverwendet (`tabs.query({url: <Seite>*})`, Rückfall: alle Tabs nach der eigenen Adresse; dann `tabs.update` active +
  `windows.update` focused). Inhalt = der Leerzustand des Popups, **Code geteilt**: `popup-repertoires.js` (Wege, Liste
  `?all=true` mit Schalter, „Gastprofil anlegen", Einstellung `#auto-use-ext`) und `popup-guest-consent.js` (Einmal-Zustimmung,
  aus popup-guest.js herausgelöst) laufen in Popup UND Seite. `repertoires.js` ist nur Gastgeber: `t`, `repaintHooks`,
  `repEmptyState`/`repStateHooks`, `refreshStatus` (setzt den Leerzustand IMMER — die Liste bleibt nach dem Umschalten stehen,
  Kopf `emptyRep.titleActive`), `refreshConnState` (leer), `readRookhubConfigFromStorage` (= `readImportConfig`, als const, weil
  Anker-Tests den Funktionsnamen in popup.js eindeutig suchen), `openRepConnect` (Willkommensseite `#connect`; im Popup klappt es
  die Verbinden-Einstellungen auf), Sprache, Statuszeile; Neuladen bei `rookhubConfig`/`rookhubGuest`-Änderung und wenn der Tab
  wieder sichtbar wird (`reloadRepList`). Kein Client-Cache hält den Leerzustand: der Server verwirft den Positions-Cache beim PUT,
  `runCheck` setzt nach `no_repertoire` `lastGameMovesKey` zurück — die nächste Prüfung fragt neu, die Karte verschwindet bei
  Erfolg (`hideNoRepertoireCard`). Paket: web-ext nimmt alles unter `extension/` außer `ignoreFiles`; eine Extension-Seite braucht
  keinen Manifest-Eintrag (nicht in `web_accessible_resources` — nur der Worker öffnet sie).
- Tests: `test/leerzustand.test.js` (Einstellung, useForExtension in allen Wegen, Gast-Fallback, Leerzustand Popup + Karte,
  PUT, Worker; seit v1.88.0: kein `openPopup`, Worker öffnet/reuse't den Tab, Seite rendert den Leerzustand, Schalter → PUT,
  Gast nur mit Zustimmung, geteilte Dateien statt Kopie, Paket), `test/check-feedback.test.js` (nach Leerzustand fragt die nächste
  Prüfung neu), `test/rookhub-client.test.js`; Goldens welten/popup neu geschrieben.

## Videos sichern (v1.87.0, braucht RookHub ≥ 1.178.0)

Wunsch 20.12.2026: Kursvideos von chessly.com (2.0 + old.chessly.com) und chessable.com über den Browser (Vimeo-HLS) an
RookHub. Ausführlich: `docs/video-archiv.md`. Kurz:

- **Dateien**: Hintergrund `video-archiv.js` (Chrome: `importScripts` in background.js; Firefox: `background.scripts`,
  vor background.js), Leiste `video-archiv-page.js` (eigener `content_scripts`-Eintrag NACH den übrigen Welten von
  chessly/old.chessly/chessable, nutzt deren `RepCheckI18n`/`RepCheckActivity`), Popup `popup-video.js` + `#video-box`,
  reine Helfer `lib/vimeo-hls.js`, `lib/video-pacing.js` (Bremse nach Spielzeit × Tempo, 15 s Vorlauf), `lib/video-queue.js`,
  `lib/video-sources.js`, `lib/video-status.js`. Tests `test/video-archiv.test.js`, `test/video-archiv-page.test.js`.
- **Nur mit Fähigkeit**: Leiste und Popup-Abschnitt nur, wenn `{type:'rc-video', action:'available'}` `true`
  liefert — Token in `rookhubConfig` ODER (seit v1.87.1) Gast derselben Instanz (`rookhubGuest`, Auflösung im Worker wie
  `readImportConfig`, eigene Kopie der Standard-Adresse in video-archiv.js) UND `POST /api/extension/videos/known` mit leerer Liste antwortet
  2xx. 404/405 (RookHub zu alt), 503 `videos_not_configured`, 401 → aus (30 min gemerkt), Netz → aus (2 min), ja → 6 h;
  Speicher `rcVideoAvailable` = `{ who: url|Token-Ende, available, reason, until }`. Die Leiste fragt neu bei Änderung
  von `rookhubConfig`/`rookhubGuest`. Kein Versions-Endpunkt nötig. Weder Token noch Gast → Popup zeigt den Abschnitt auf
  Kursseiten mit Hinweis `video.popup.guest`; der Klick holt über `ensureImportAccess` die Einmal-Zustimmung und legt den Gast an
  (Content-Scripts legen nie einen an). Umzug der Gast-Videos ins Konto macht der Server bei `guest/merge`.
- **Schon auf RookHub → sofort übernehmen** (Wunsch 20.12.: wie bei Repertoires): vor dem Download `GET videos/lookup`;
  `mine` → überspringen, `available` → erstes Teil der Video-Spur laden, SHA-256 → `POST videos/claim` (Metadaten wie beim
  Upload + `proof { firstSegmentSha256, firstSegmentBytes, durationSec }`), sonst/bei jedem Fehler normaler Download. Serverseite
  baut RookHub (Auftrag `~/claude/chessiverse-mitschnitt/AUFTRAG-VIDEO-TEILEN.md`); ohne den Endpunkt 404 → normaler Weg.
- **Kein automatisches Sichern** (seit v1.88.4, Wunsch des Users 20.12.2026; v1.87.0–1.88.1 Opt-in, 1.88.2/1.88.3 Standard an):
  Schalter `rcVideoAuto`, Player-Abo (postMessage) und Auto-Schranke sind entfernt, ein alter gespeicherter Wert wird ignoriert.
  Gesichert wird nur per Klick („Video sichern“/„Kapitelvideo sichern“, „Alle Videos des Kurses sichern“). Grund: die beim
  Anschauen geladenen Teile lassen sich nicht nutzen, die Erweiterung lädt ohnehin selbst.
- **v1.88.3**: (1) Chessable-Abschnitte ohne echte Zeitmarken (alle `videoStart` gleich, z. B. 0) gehen OHNE `startSec`
  hinaus (RookHub ≥ 1.18x zeigt sie ohne Zeit, älteres RookHub wie bisher 0:00); fehlendes `endSec` = Start des nächsten
  Abschnitts. (2) Von Hand erneut gesichert, aber schon im eigenen Konto (`known` bzw. lookup `mine`) → `POST videos/claim`
  OHNE Nachweis mit den Metadaten; RookHub frischt damit Titel/Abschnitte des eigenen Videos auf. (3) Leiste: Ergebnis des
  letzten Klicks („Letzter Klick: …“, `video.queued`) getrennt vom Live-Stand („Warteschlange jetzt: N“). (4) Lauf-Ende
  verliert kein gleichzeitig eingereihtes Video mehr (`again`, frisch gelesener Stand); `state` weckt einen liegengebliebenen Lauf.
- **v1.88.4**: Chessable-Kursübersicht markiert Kapitel, deren Video schon im Konto liegt, mit „🎬 ✓“ (`.rc-video-saved` in
  `.progressVisuals` der `a.levelBox`, Tooltip `video.savedBadge`): `GET /api/extension/videos/course?source=&courseId=`
  (RookHub ≥ 1.185.0, älter → nichts) über den Hintergrund (`action: 'course'`), je Kurs höchstens jede Minute bzw. nach
  einem fertigen Video. Chessly-Lektionslisten noch nicht (DOM der Listen nicht vermessen).
- **v1.88.5 (Popup-Umbau, Entwurf des Users 20.12.2026)**: die schwebende Leiste auf den Kursseiten ist entfallen,
  `video-archiv-page.js` sucht nur noch auf Zuruf des Popups (`rc-video-page` info/saveOne/saveAll) und markiert die
  Chessable-Kursübersicht. Popup: Karte fürs laufende Video (Balken, „11 % · 176 MB · 1080p“, Restzeit, Pause/Abbrechen),
  Live-Zeile „Warteschlange: N · gesichert: M“, „Meine Videos ↗“ (`/my-videos`, nur mit Konto). Neue Worker-Aktion
  `pause` (behält laufendes Video samt Upload-Kennung, `stopReason: 'paused'`, weiter mit `resume`).
  Sonst im Popup: ⚙ oben rechts, Chessable-Token nur noch als „Chessable-Token ✓“ in der Statuszeile (Kopieren in den
  Einstellungen), Prüfen als großer Knopf, Repertoires eingeklappt (`rcRepOpen`, „K doppelt“, gleiche Titel inkl.
  „Titel (2)“ als „×n“, Link zur RookHub-Repertoire-Seite, nichts wird gelöscht), Import-Ziel als Segment-Umschalter,
  Erster Start ohne Konto/Gast: Karte „Loslegen – ohne Konto“ (`#start-card`, Gast-Zustimmung über `ensureImportAccess`),
  Gast: blaue Zeile „Gastprofil · ohne Konto“ + „Konto verbinden“, Hinweis `.guest-note` in den Import-Boxen.
- **v1.90.0**: Kurskacheln der Chessable-**Startseite** zeigen hinter dem Linien-Stand die Videos: „✓ 60/60 · 🎬 1/5“
  (`chessable-activity/video-count.js`, gezeichnet in `progress-overlay.js` `paintHomeCard`). Gesichert = EINE Anfrage je
  Startseiten-Besuch, `GET /api/extension/videos/courses?source=chessable` (RookHub ≥ 1.188.0; älter → 404 → nur Linien-Stand).
  Gesamtzahl: Chessable nennt sie je Kurs nicht (nur `getList` je Kapitel verrät das Kapitelvideo). Darum NIE eigens abrufen,
  sondern je Kapitel merken, was ohnehin vorbeikommt (Mitschnitt, Kurs holen, „Ganzer Kurs“; `courseVideos` in
  `chrome.storage.local`); bekannt ist sie erst, wenn alle Kapitel gesehen wurden. Unbekannt → „🎬 1“, 0 gesichert + unbekannt
  bzw. bekannt 0 Videos → nichts, bekannt + 0 gesichert → „🎬 0/5“. Kurse ohne Linien auf RookHub zeigen nur die Videozahl.
- **v1.92.0 Video-Liste je Kurs** (braucht RookHub ≥ 1.190.0, älter → 404 → alles wie vorher; Einzelheiten in `docs/video-archiv.md`):
  „Kurs holen“/Mitschnitt schicken die dabei gesehenen Video-Angaben über den Hintergrund (`courseListSave` → `PUT videos/course-list`),
  „Ganzer Kurs“ liest sie (`courseListGet`) und fragt den Anbieter nur nach dem, was fehlt. **Für die Liste nie zusätzlich beim Anbieter
  abrufen.** Chessables `getCourse` nennt je Kapitel `videoProviderId` und `vTotal` (Dauer, auf Minuten aufgerundet: nur Anzeige — für den Upload
  zählt Vimeos Angabe). „Kurs neu einlesen“ (`readAgain`) übergeht die Liste. Nummern hängen am Zugang des Kontos (Kurs 19145:
  erst Kurzfassungen, später andere Nummern) → `looksLikeClip` löst EIN getCourse zum Nachsehen aus. Vimeo 404/410 an der Config →
  Fehlercode `video_gone`: kein „erneut“, kein Wiedereinreihen außer nach „Kurs neu einlesen“; der Pausier-Schutz zählt ihn weiter mit.
- **v1.93.0 Tempo** (Wunsch 21.12.2026): Auswahl 0,5x–2x im Popup, Vorgabe 1x. Obergrenze NUR in `MAX_SPEED` (lib/video-pacing.js),
  jeder Lesezugriff über `normalizeSpeed` — nicht anheben, kein freies Feld. 429 → zurück auf 1x mit Hinweis (`speedReset`).
- **Rechte**: neu `declarativeNetRequestWithHostAccess` (Sitzungsregel Id 9417 nur für `tabIds: [-1]` und
  vimeo.com/vimeocdn.com/akamaized.net, setzt Referer/Origin der Kursseite, nach dem Lauf entfernt). Keine neuen
  `host_permissions` (`https://*/*` deckt Vimeo), keine neuen `content_scripts.matches`.
- **Store-Checkliste bei diesem Feature** (bei jeder Änderung daran durchgehen): PRIVACY.md + docs/privacy.md (Abschnitt
  „Videos sichern", Speicher-Zeile, Rechte-Liste, „Weitere Server … außer Vimeo"), STORE-LISTING.md (Feature-Zeile und
  „Permission justifications" — die Texte im CWS-Dashboard unter „Privacy practices" von Hand einsetzen, bei AMO in die
  Review-Notizen), `test/privacy-policy.test.js` grün. Das neue Recht löst in Chrome beim Update KEINE Warnung aus
  (`…WithHostAccess` hat keinen eigenen Warntext), aber ein gründlicheres Review.

## Einführung für neue Nutzer (v1.59.0, Extension-only)

- **Willkommensseite** `welcome.html` + `welcome.js` (in der Extension, kein Netzabruf): `background.js` öffnet sie bei `runtime.onInstalled` mit `reason: 'install'` genau einmal; danach erreichbar über Popup → „Einstellungen" → „Einführung öffnen" (auch aus der Checkliste). Bis v1.80.x drei Schritte (seit v1.81.0 nur noch 2 und 3, Verbinden optional am Ende — s. „Verbinden optional"), jeder mit Aktion: (1) verbinden — dieselbe Ein-Klick-Verbindung (`rookhub-pair`) wie im Popup, Zustand live über `storage.onChanged`; (2) was RepCheck wo tut — chess.com/lichess (Prüfung, 💾 und Knopf je Partiezeile, Kopfdaten auf lichess-Übertragungen), chessable.com, chess.com-Kurse (Kurs holen + Mitschnitt), chessiverse.com (Kurs holen), RookHub; seit v1.77.1 mit den Kursquellen von v1.76.0/v1.77.0; (3) Chessable-Buttons ankreuzen — derselbe Speicher `chessableButtons`. `#usage`/`#buttons` springen direkt zum Abschnitt.
- **„Erste Schritte" im Popup**: nur bei `rcOnboarding === 'active'` (setzt der Install-Handler — Bestandsnutzer sehen sie nie) und bis alles erledigt oder weggeklickt ist (`'dismissed'`). Erledigt = Token in `rookhubConfig` · `rcCourseFetched` (setzt `chessable-activity.js` nach jedem erfolgreichen Import: Kurs holen, Mitschnitt, Live) · `chessableButtons` je gespeichert.
- **Hinweis für Updater**: `onInstalled` mit `reason: 'update'` und `previousVersion` < 1.59.0 setzt `rcButtonsNotice: 'pending'` → Hinweis im Popup UND einmal als Banner auf der Trainingsseite (`isTrainingPage`: `/practice`, `/learn`, `/variation` — genau dort fehlen die Buttons; bis 1.74.0 nur `/practice`). „OK", „Buttons auswählen" oder jede gespeicherte Button-Auswahl setzen `'done'`. Content-Scripts öffnen die Willkommensseite über `{type:'rc-open-welcome'}` am Worker (Absender-Prüfung wie beim Fetch-Proxy).
- Die Entscheidungen sind rein und getestet (`versionLess`/`onboardingPlan` in background.js, `onboardingState` in popup-settings.js → `test/onboarding.test.js`); die Button-Schlüssel stehen in popup-settings.js UND welcome.js, der Test hält sie gleich und prüft, dass jeder benutzte Text-Schlüssel existiert.
- **Bis v1.80.x — seit v1.81.0 entfallen**: **Ohne RookHub-Verbindung** (kein Token in `rookhubConfig`) zeigte `chessable-activity.js` bei JEDEM Laden einer chessable.com-Seite die Karte „RepCheck ist noch nicht mit RookHub verbunden" — ohne Token kann die Extension dort fast nichts. „Später" gilt nur für diese Seite, „Jetzt verbinden" öffnet die Willkommensseite bei `#connect`; ein Verbinden in einem anderen Tab räumt die Karte live weg. Solange sie gilt, wartet der Update-Hinweis. Alle Karten (Verbinden, Zustimmung zu getReview, Update-Hinweis) stapeln sich in EINEM Halter `#repcheck-banners` unten links (`bannerHost`/`bannerCard`) statt einzeln fixiert übereinander zu liegen.

## Oberflächensprache (v1.42.0+)

Popup und In-Page-Panel sprechen **en/de/hr**. Einzige Quelle ist `extension/lib/i18n.js`
(`RC_MESSAGES[lang][key]`) — einquellig, seit dem Wegfall des Userscripts gibt es nichts mehr
zu generieren (die dortige Region war **generiert
und wird nicht von Hand editiert**.

- **Sprachwahl**: `chrome.storage.local['rcLang']` (Extension) bzw. `GM_setValue('rcLang')`
  Fehlt der Wert, entscheidet `navigator.languages`; Fallback ist `en`. Schalter
  sitzt im Popup UND im In-Page-Panel (dort ist das Panel die
  einzige Einstellungsfläche).
- **Warum nicht `chrome.i18n`/`_locales`**: das folgt der Browser-Sprache und ist zur Laufzeit
  nicht umschaltbar; RookHub hat aber eine Nutzer-Sprachwahl, und die soll hier genauso gehen.
  Dazu existiert `chrome.i18n` weder in der MAIN-World (`chessable-fen.js`, dort ist `chrome` das
  Objekt der SEITE). Eine Tabelle lässt sich in beide Welten laden, eine
  API nicht. `_locales` bleibt für die drei Manifest-Felder sinnvoll (siehe TODO).
- **Plural** über `Intl.PluralRules`: Einträge sind `{ one, few, other }`. Kroatisch braucht die
  `few`-Form (1 linija / 2–4 linije / 5+ linija) — das Ternary-Muster des Bestands
  (`'Datei' + (n===1?'':'en')`) fällt dort auseinander. Ein Test erzwingt die `few`-Form.
- **Platzhalter** sind benannt (`{count}`, `{error}`, …), nie konkateniert. Bedingte Teilsätze
  bekommen einen EIGENEN Schlüssel (`import.doneAppended` vs. `…Skipped`), weil der Zusatz nicht
  in jeder Sprache am Satzende steht.
- **Neuer Text?** Schlüssel in `lib/i18n.js` in ALLEN drei Sprachen anlegen → `npm test`
  (prüft Schlüssel-, Platzhalter- und Plural-Parität).
- **Noch nicht umgestellt**: die On-Page-Knopfleiste auf chessable.com (`chessable-fen.js`) —
  siehe TODO.md.

## Site-Adapter (v1.5.0+)

`extension/lib/site-adapters.js` (bis v1.73.1 in `content.js`) hat ein `ADAPTERS`-Objekt mit einem Eintrag pro unterstützter Plattform (`chesscom`, `lichess`). Jeder Adapter exportiert:
- `test(host)` — entscheidet, ob er für `location.hostname` zuständig ist
- `isReviewPage()` — Site-spezifischer URL/DOM-Check für die Analyse-Seite
- `getMoveListEl()` — liefert das Container-Element der Zugliste
- `getMoveNodes(root)` — alle Hauptlinien-Knoten (Lichess nutzt `:scope > move`, um Varianten auszublenden)
- `extractSan(node)` — extrahiert SAN aus einem Knoten; bei Lichess inkl. Mapping `♔♕♖♗♘ → KQRBN` für Figurinen-Notation
- `findBannerContainer()` — wohin das Repertoire-Banner injiziert wird

Neue Plattform hinzufügen = neuen Adapter-Eintrag in `lib/site-adapters.js`. Restlogik bleibt unverändert.

## RookHub-Integration (v1.3.0+, server-seitige Analyse seit v1.6.0)

Die Extension kann das Repertoire wahlweise aus einem **lokalen Ordner** (File System Access API / File Input) ODER aus einer **RookHub-Instanz** laden. Bei RookHub bleibt das Repertoire-PGN seit v1.6.0 auf dem Server — der Client schickt die SAN-Zugliste der aktuellen Partie, der Server liefert ply-weise Annotationen zurueck.

### Setup (Extension, ab v1.55.0)
Popup → **„Einstellungen"** (geht auf JEDEM Tab, auch auf chessable.com oder einem leeren Tab)
→ **„🔗 Mit RookHub verbinden"**. Der Background-Worker öffnet dazu einen RookHub-Tab
(offenen wiederverwendend, sonst unsichtbar im Hintergrund), wartet ggf. auf die Anmeldung und legt
sich den `rkh_`-Token über `POST /api/profile/tokens` selbst an — kein Copy&Paste. Details unter
„Ein-Klick-Verbindung". Rückfall für Selbsthoster/Sonderfälle: „Token von Hand eintragen" im selben
Aufklapper (URL + `rkh_…` aus **Profil → Extension-Tokens**). „Speichern" schreibt URL + Token vor der Prüfung (die
Egress-Allowlist des Workers hängt an der eingetragenen Origin) und stellt bei einem Fehlschlag den vorherigen
`rookhubConfig` wieder her bzw. entfernt ihn (v1.74.1, S1-009; vorher zeigte das Popup danach „Verbunden"). Test:
`test/popup-connection-save.test.js`.

**Warum das so wichtig ist**: bis v1.54.x gab es die Eingabe NUR im seiten-injizierten Panel, und
das lebt nur auf chess.com/lichess. Wer die Extension für Chessable installiert hatte, musste erst
chess.com aufrufen, um sie überhaupt verbinden zu können. Die Verbindung darf deshalb nie wieder an
einer Site hängen — `test/rookhub-connect.test.js` hält das fest.

### Ein-Klick-Verbindung (nur Extension, v1.55.0+)
Ablauf in `background.js` (`pairStart` → `pairAttempt`), Zustand in `chrome.storage.local`
(`rookhubPairing`), Bedien-Oberfläche im Popup (`#rookhub-conn`):
1. Popup schickt `{type:'rookhub-pair', url}`; die URL wird normalisiert (Schema ergänzt, Slash weg,
   Klartext-HTTP nur für localhost) und **vor** dem ersten Fetch als `rookhubConfig.url` abgelegt —
   daran hängt die Egress-Allowlist des Proxys.
2. Offener RookHub-Tab wird wiederverwendet, sonst einer mit `active:false` geöffnet.
3. Pro Anlauf: Tab-URL gegen die Ziel-Origin prüfen → `chrome.scripting.executeScript` liest
   `localStorage['rookhub_user'].token` (das Anmelde-JWT der RookHub-SPA) → `POST /api/profile/tokens`
   (`{name:'RepCheck (<Browser>)', scope:'extension', expiresInDays: 365}`) → `rookhubConfig = {url, token, tokenId}`
   → Vorgänger-Token derselben Instanz mit dem JWT widerrufen (`revokeOldToken`, s. „Token-Lebenszyklus").
4. Kein/abgelaufenes JWT → Zustand `waitingLogin`, Tab kommt nach vorn; nach der Anmeldung weckt
   `tabs.onUpdated` den nächsten Anlauf. Das **Popup ist dann längst zu** — deshalb liegt der Ablauf
   im Worker und nicht im Popup, und deshalb steht der Zustand im Storage und nicht im Speicher.
5. Erfolg: Badge „✓", selbst geöffneter Hintergrund-Tab wird geschlossen. **Reihenfolge beachten:**
   erst `state:'done'` schreiben, dann den Tab schließen — sonst meldet `tabs.onRemoved` den eigenen
   Tab-Schluss als „abgebrochen" und überschreibt den Erfolg (genau dieser Bug war da).
6. `pairBusy` verhindert, dass Popup-Poll und `tabs.onUpdated` gleichzeitig je einen Token anlegen.

Das JWT wird **nicht** gespeichert — es dient allein dem POST und dem Widerruf des Vorgängers; persistiert
werden nur der `rkh_`-Token und seine Id (extension-privat). Gelesen wird es nur nach ausdrücklichem Klick und
nur aus einem Tab, dessen Origin zur eingetragenen RookHub-Adresse passt.

**„Erneuern" bei ungültigem Token** (v1.89.0, Wunsch des Users 21.12.2026): antwortet RookHub auf die Repertoire-Liste des
Popups mit 401 und ist ein echtes Konto eingetragen, steht neben „RookHub: Token ungültig oder abgelaufen." der Knopf
`#renew-token` (popup.js `paintStatusSide`, Zustand `tokenInvalid`). Klick → `renewToken` (popup-connection.js) →
`startPair`, also DERSELBE Ablauf wie `#conn-pair`, nur mit der gespeicherten statt der eingetippten Adresse; Stand und Grund
eines Fehlschlags stehen darunter (`#renew-state`, `renewNote`), auch beim nächsten Öffnen (10 min), weil das Popup während der
Anmeldung zugeht. Nach `done` laden Status, Videos (`vdInit`) und Teilen-Link neu. Nie automatisch, keine Schleife; nicht bei
Netzfehler, 403, 5xx. Bis zum Erfolg bleibt der alte `rookhubConfig` stehen.
**Gast**: kein „Erneuern" — ein Gast hat keine Anmeldung, über die ein Token neu entstehen könnte; es bleibt „Konto verbinden".
(Unabhängig davon ersetzt `sendAuthed` einen Gast mit 401 schon beim Laden, s. „Gastprofil".)
Test: `test/token-erneuern.test.js`.

### Token-Lebenszyklus (v1.68.11)
Bis v1.68.10 legte jedes Verbinden einen neuen, **nie ablaufenden** Token an und ließ den alten gültig;
„Trennen" löschte nur lokal. RookHub deckelt bei 20 Tokens je Konto, danach zeigte das Popup die englische
Servermeldung roh.
- **Ablauf**: Tokens gelten 365 Tage (`PAT_EXPIRES_DAYS`); danach 401 → „Token ungültig" → neu verbinden.
- **Erneut verbinden**: `pairAttemptOnce` speichert ERST den neuen Token samt Id und widerruft DANN den alten
  derselben Instanz per `DELETE /api/profile/tokens/{id}` mit dem Anmelde-JWT (ein Extension-Token selbst darf
  `/api/profile` nicht, Scope-Zaun). Reihenfolge: stirbt der Worker dazwischen, bleibt höchstens ein verwaister
  Token übrig, nie ein widerrufener in der Config. Ohne gespeicherte Id (verbunden vor v1.68.11) sucht
  `revokeOldToken` ihn über das Präfix (`rkh_` + 8 Zeichen) in `GET /api/profile/tokens` — nur bei genau einem
  Treffer mit Namen „RepCheck (…)", damit kein von Hand eingetragener Token fällt. Best effort: scheitert der
  Widerruf, ist das Verbinden trotzdem erfolgreich. `pairStart` behält Token UND Id derselben Instanz bis zum Erfolg.
- **Deckel**: 400 „Maximum of N tokens" → Fehlercode `tooManyTokens` → `popup.conn.errTooMany` (Popup und
  Willkommensseite), mit Verweis auf „Tokens in RookHub verwalten".
- **„Trennen"** (`revokeOwnToken` in popup-connection.js, über `lib/rookhub-client.js`): `DELETE /api/extension/token/self`
  (RookHub widerruft genau den aufrufenden Token), erst danach wird die Config überschrieben (die Egress-Allowlist
  hängt an ihr). 2xx oder 401 → „Nicht verbunden"; 404 (ältere RookHub-Version), Netz- oder Worker-Fehler → nur
  lokal getrennt, `popup.conn.forgetLocalOnly` sagt, dass der Token im Profil gelöscht werden muss.
  **Deploy-Reihenfolge**: RookHub mit dem Endpunkt vor dem Store-Release; gegen eine ältere Instanz bleibt es beim
  lokalen Trennen.
- Test: `test/token-lifecycle.test.js` (Worker als Ganzes in einer vm, „Trennen" mit dem echten Client).

### Verhalten
- **Pro Review-Page** ein `POST /api/extension/analyze-game` mit `{ moves, kind, refresh, source?, white?, black? }`. Antwort: `{ deviation, gaps, inRepertoire, fenBeforeDeviation, repertoireFileCount, illegalMoveAt, code?, reason? }`. Der Move-Cache (`lastGameMovesKey`) verhindert Redundanz-Requests, wenn sich die Zugliste nicht aendert.
- **Gespielte Farbe** (v1.94.0, braucht eine RookHub mit der Lösung zu kahalm/rookhub#2): die Prüfung schickt Plattform und beide Spielernamen mit
  (`getGamePlayers` in `content/game-meta.js`), RookHub vergleicht sie mit den Plattform-Namen im Profil und prüft nur Repertoires dieser Farbe.
  Nur bei echter Partie-Adresse (`externalId`) und nur mit Konto, nicht mit Gastprofil (es hat keine Plattform-Namen). Antwortet die Plattform nicht
  binnen 3 s, läuft die Prüfung ohne Namen — dann und auf älteren RookHub zählen alle Repertoires wie bisher. `code: 'no_repertoire_for_color'`
  (nichts verglichen) → ✗ mit `check.noRepertoireForColor`, kein Rückfall aufs lokale Set. Tests: `test/spielfarbe.test.js`, `test/check-feedback.test.js`.
- **Grund der Abweichung** (v1.95.0, braucht eine RookHub mit der Lösung zu kahalm/rookhub#4): `reason` sagt, warum die Partie bei `deviation` das
  Repertoire verlässt. `repertoire_end` und `opponent_deviation` markiert `highlightDeviation` neutral (`NEUTRAL_CLASS`) mit Hinweis im `title` des
  Zuges, alles andere (`own_deviation`, `null`, ältere RookHub, lokales Set) wie bisher als Abweichung. Test: `test/abweichungsgrund.test.js`.
- **„Aktualisieren"** im Panel sendet `refresh: true` und invalidiert damit den serverseitigen Positions-Set-Cache.
- **Auth**: jeder Request schickt `Authorization: Bearer rkh_…`. Bei 401 wird der Fehler im Status-Text des Panels gezeigt bzw. bei der ♟-Prüfung als ✗ mit Grund am Knopf; der Token bleibt gespeichert (User muss ihn aktiv im Popup neu eintragen bzw. neu verbinden).
- **Offline-Fallback**: schlaegt der Server-Call fehl und ein lokales Position-Set aus einer frueheren Session liegt im IDB-Cache (`positionSet`-Key), wird darauf zurueckgegriffen. Ansonsten Fehler-Banner.
- **Lokaler Modus**: ohne RookHub-Config funktioniert der lokale Folder-/PGN-Mechanismus genauso wie vor 1.3.0 — Position-Set wird vollstaendig im Browser gebaut, persistiert im IDB-Store `rookhub/positionSet`.

### Endpoints (Server-Seite)
- `POST /api/extension/analyze-game` → Body `{ moves: string[], kind?: "Opening"|…, refresh?: bool, source?, white?, black? }` → Response wie oben. Max. 600 plies.
- `GET /api/extension/repertoires?kind=opening` → `[{ id, name, fileCount, kind, totalSizeBytes, chessableCourseId, useForExtension }]` — nur die für die Prüfung markierten (Popup-Status, Kursart auf chessable.com); mit `all=true` (RookHub ≥ 1.179.0) alle eigenen (Leerzustand im Popup)
- `PUT /api/extension/repertoires/{id}/use-for-extension` `{ useForExtension }` → `{ id, useForExtension }` (RookHub ≥ 1.179.0, 404 = nicht eigenes Repertoire); Server verwirft den Positions-Cache
- `analyze-game` antwortet ab RookHub 1.179.0 mit `code: 'no_repertoire'` (HTTP 200), wenn nichts markiert ist
- `GET /api/extension/repertoires/{id}/pgn` → `text/plain` kombiniertes PGN *(seit 1.6.0 vom Client ungenutzt)*
- Alle akzeptieren JWT und API-Token; API-Token muss `scope=extension` haben.

### Server-Cache (RookHub, `RepertoireAnalyzeService`)
- Per User+Kind, Schluessel `ext:posset:{userId}:{kind}` im `IMemoryCache`.
- TTL: 15 min absolute / 5 min sliding.
- Invalidierung aus `RepertoireService` bei: `UploadFileAsync`, `DeleteFileAsync`, `DeleteAsync`, sowie `UpdateAsync` wenn sich `Kind` aendert.

### IndexedDB-Layout
- DB `RepertoireCheckerDB`, version 2
- Store `handles` (v1) — File System Access API directory handle
- Store `rookhub` (v2):
  - Key `config` → `{ url: string }` (seit v1.19.1 OHNE Token — der liegt extension-privat in `chrome.storage.local`/GM-Storage, nicht im seiten-lesbaren IDB)
  - Key `cache` → `{ pgnTexts: string[], savedAt: number, count: number }`

## Partie kopieren / speichern → RookHub (Copy v1.12.0, Save-Payload v1.13.0)

Auf chess.com/lichess-Review-/Analyse-Seiten blendet RepCheck zwei Buttons in den Floating-Wrap:
- **📋 `#repcheck-copy-pgn`** (`copyGamePgn` → `buildGamePgn`): kopiert die aktuelle Partie als PGN
  in die Zwischenablage (immer sichtbar im Review-Modus).
- **💾 `#repcheck-save-game`** (`syncSaveButton`): **nur mit Token oder (seit v1.85.0) Gastprofil** — schickt die
  Partie an `POST /api/extension/games`; sie erscheint im RookHub-Bereich **„Partien"** (`/games`).

**Wann sie erscheinen (v1.64.0)**: nicht mehr nur bei den Pfaden `/analysis/game/` bzw.
`/game/review/`, sondern auf JEDER chess.com-Seite, die BEIDES hat — (a) einen Link auf
`/analysis/game/…` (so sieht der „Partieanalyse"-Knopf aus; erkannt am ZIEL, nicht an der
übersetzten Beschriftung) und (b) eine Zugliste mit `.node`-Zügen. Ohne (b) stünden sie auch in der
Partien-Liste, wo jede Zeile auf die Analyse verlinkt. Gemeldet am 23.09.2026 für `/game/<id>`:
Zugliste und Analyse-Knopf sind da, aber keine Pfad-Regel traf. Die Zugliste heißt dort
`wc-simple-move-list` und trägt die Klasse `move-list`, der bestehende Selektor passt also
(`chessComMoveList()`). Weil der Knopf erst mit dem Partieende entsteht und sich dabei weder
`<title>` noch Adresse ändern (die beiden Beobachter in `watchNavigation` feuern nicht), bewertet
ein Takt von `REVIEW_POLL_MS` (2 s) neu — zwei `querySelector`, und jede Injektion prüft ihre id.

**Save-Payload (v1.13.0+)**: `{ source, moves[], externalId?, white?, black?, result?, sourceUrl? }`
— die per Site-Adapter (`getGameMoves`) extrahierte SAN-Hauptlinie + Best-Effort-Metadaten
(`getGameMeta`: `externalId` aus URL, `result` aus dem Ergebnis-Token der Zugliste, `white`/`black`
aus `og:title`/`document.title`). Der **Server** baut daraus das PGN und dedupliziert über
(User, Source, ExternalId). **lichess-Id nur aus echten Partie-Adressen** (v1.68.7, `lichessGameId` in
`lib/repertoire-text.js`): `/<id8>` bzw. `/<id8><spieler4>`, optional `/white|/black` — auf dem
Analysebrett, `/broadcast/…`, `/study/…` und achtstelligen Seiten wie `/training` bleibt sie `null`, jede
Speicherung dort ist eine eigene Partie. Bis v1.68.6 las eine Regex ohne Ende-Anker die ersten acht Zeichen
jedes Pfads („analysis", „broadcas"), und alle dort gespeicherten Partien fielen serverseitig auf EINEN
Datensatz (spätere überschrieben frühere hinter deren Teilen-Link). Test: `test/lichess-game-id.test.js`. **chess.com-Id ebenso** (v1.74.1, S1-007,
`chessComGameId`): nur `/game/(live|daily)/<n>`, `/analysis/game/(live|daily)/<n>` und `/game/<n>` (live), optional mit
Sprach-Vorsilbe davor und Anhang wie `/review` dahinter; die Art für den Callback (`/callback/live|daily/game/<n>`) kommt
aus dem Pfad. Sonst `null` und KEIN Callback-Abruf — bis v1.74.0 fiel die Erkennung auf jede 6+-stellige Zahl im Pfad
zurück und holte Züge/Namen einer fremden Live-Partie derselben Nummer. Test: `test/chesscom-game-id.test.js`.

**lichess-Übertragung und -Studie: Kopfdaten aus dem Kapitel-PGN** (v1.75.0, gemeldet 15.11.2026: eine laufende
Bundesliga-Partie kam ohne Namen und Elo an). Auf `/broadcast/…` und `/study/…` gibt es keine Partie-Id, also keinen
Export-Abruf, und der `og:title` nennt Turnier und Runde, keine Spieler. `lichessChapterRef(pathname)`
(`lib/repertoire-text.js`) erkennt `/broadcast/<turnier>/<runde>/<rundenId8>/<kapitelId8>` und
`/study/<studienId8>/<kapitelId8>`; `fetchLichessChapter` holt dazu same-origin
`/api/study/<id>/<kapitel>.pgn?clocks=false&comments=false&variations=false` und `parsePgnGame` liest Kopfzeilen und
Hauptlinie (auch aus der vollen Fassung mit `{ [%eval …] [%clk …] }`, Textkommentaren, Varianten und Zugzeichen wie
`Nd6?!`). Übernommen: Weiß/Schwarz („?" = unbekannt → null), Elo, Ergebnis (`*` → null, dann gilt die Zugliste der
Seite), Bedenkzeit, Datum (`Date`; die Uhrzeit aus `UTCTime` nur, wenn `UTCDate` derselbe Tag ist — `UTCDate` ist der
Anlegetag des Kapitels, in einer Studie über eine alte Partie also nicht der Spieltag) und die Züge.
- **Nur die Adresse entscheidet, welches Kapitel.** lichess führt das gezeigte Kapitel per `history.replaceState`
  nach (`updateAddressBar` in lilas `studyCtrl.ts`/`relayCtrl.ts`); ohne Kapitel-Id im Pfad (Runden- oder
  Turnierseite, `/study/<id>`) wird nichts geholt — die Kapitel-Id im eingebetteten Seiten-JSON ist der Stand beim
  Laden und zählt nicht.
- **Laufende Partie**: die PGN-Züge schlagen die DOM-Auslese nur, wenn sie mindestens so lang sind (`getGameMoves`
  kommt dafür per `init` in `game-meta.js`); ist die Seite einen Zug weiter als die Schnittstelle, bleibt
  `meta.moves` leer und 💾 nimmt wie bisher die DOM-Züge.
- **`externalId` bleibt null** (N8-001): jede Speicherung dort ist eine eigene Partie, auch dieselbe Live-Partie
  zweimal. Titel, Mannschaft, FIDE-Id, Turnier und Runde stehen im PGN, RookHubs `SaveGameInputDto` hat dafür keine
  Felder — nicht übernommen.
- Wiederholung (`fetchMetaWithRetry`) nur bei Übertragungen; ein Studienkapitel ohne Spieler ist der Normalfall.
- Tests: `test/lichess-chapter.test.js` (Regel, Parser gegen das echte Kapitel-PGN `test/fixtures/lichess/broadcast-kapitel.pgn`,
  Abruf und Verdrahtung in `getGameMeta`).

(Bis v1.12.0 schickte der Button stattdessen ein client-seitig gebautes
`{ pgn, sourceUrl }` — auf das reichere Format umgestellt, ohne den 📋-Copy-Pfad zu ändern.)

- **Egress**: `rookhubProxy()`
  zum Background-Worker (CORS-frei). Beide Pfade identisch außer diesem Fetch (wie `rookhubAnalyzeGame`).
- **Privacy**: liest nur Zugliste + Seitentitel/URL lokal; sendet ausschließlich an die konfigurierte RookHub-Instanz.

### Partien-Übersicht: je Zeile ein Knopf (v1.66.0 chess.com, v1.67.0 lichess)

In der Partienliste (`/member/<name>/games`, Profilseite) trägt jede Zeile einen eigenen Knopf
„an RookHub schicken“ — und wo die Partie schon liegt, ein ✓ mit Link auf `{RookHub-URL}/games/{id}`
(rechnet die Analyse noch, ein ⏳ mit demselben Link). Gewünscht am 24.09.2026; die gesendete Partie
wird **gleich zur Analyse eingereiht** (`analyze: true` im Save-Payload, RookHub ≥ 0.524.0 — ältere
Versionen ignorieren das Feld, die Partie ist trotzdem gespeichert).

Vier Dinge, die dabei nicht kippen dürfen:
- **Der Knopf hängt in der vorhandenen Aktionen-Zelle** (`.game-history-games-actions`, dort stehen
  schon Herz und Auswahlkästchen). Die Zeile ist ein Grid mit `subgrid`-Spalten (Schnappschuss
  24.09.2026): ein zusätzliches Kind IM FLUSS würde das Raster verschieben. Die kompakte Variante
  der Profilseite hat die Zelle nicht — dort hängt er absolut positioniert oben rechts in der Zeile
  (die ist `position: relative`, das Raster bleibt unberührt).
- **Der Host ist positioniert** (`.rc-ov { position: relative; z-index: 3 }`) und der Klick stoppt
  `preventDefault` + `stopPropagation`: die Zeile ist selbst ein `role="button"` und trägt darüber
  einen absolut positionierten, deckenden Link — ein statisches Element darunter bekommt gar keinen
  Klick, und ohne das Stoppen navigiert er weg, statt zu schicken.
- **Nur Zahlen-Ids** (`/game/(live|daily)/(\d+)`): im Schnappschuss standen zwischen den Partielinks
  auch `/cheating`, `/partners` und `/chesscom`. Die Unterscheidung live/daily entscheidet den
  Callback-Pfad, aus dem Züge (TCN) und Kopfdaten kommen (`fetchChessComHeaders`).
- **Ein sparsamer Takt** (`OVERVIEW_SWEEP_MS`, 2,5 s) fasst nachgeladene Zeilen: chess.com blättert
  ohne Änderung an `<title>` oder Adresse. Ein Durchgang ohne Partiezeilen kostet einen
  `querySelectorAll` und bricht sofort ab; welche Partien RookHub kennt, wird je Id genau EINMAL
  erfragt (`POST /api/extension/games/known`, ≤ 300 Ids je Anfrage, Rest im nächsten Durchgang) und
  gemerkt. Die Abfrage ist best-effort — eine ältere RookHub-Version kennt den Endpunkt nicht (404),
  dann stehen eben überall Knöpfe statt Häkchen. **Keine Auskunft ist nicht „keine davon"** (v1.68.9):
  bei Netzfehler, 401, 5xx oder kaputter Antwort liefert `rookhubKnownGames` `null`, der Durchgang merkt
  sich nichts (keine Zeile bekommt ↗, eine laufende Analyse behält ⏳) und fragt erneut — frühestens nach
  5 s, bei jedem weiteren Fehlschlag doppelt so spät, höchstens alle 2 min (`OVERVIEW_RETRY_BASE_MS`/
  `…_MAX_MS`). Bis v1.68.8 war auch das `[]`, und ein kurzer 502 ließ jede Zeile bis zum Neuladen als
  „nicht bei RookHub" stehen. Test: `test/uebersicht-knopf.test.js`.

**lichess** (v1.67.0, `/@/<name>/all` und Profil): dieselbe Mechanik, zwei Unterschiede — die Zeile ist
`article.game-row` mit deckendem `a.game-row__overlay`, dessen Ziel `/<id8><spieler4>` lautet (die Partie-Id sind
die ersten ACHT Zeichen, dieselben, die `getGameMeta` aus der Adresse liest), und es gibt dort **keine**
Aktionen-Zelle: der Knopf hängt absolut oben rechts in der Zeile (`position: relative`, 239 px hoch).
Die Partie kommt aus der Export-API (`fetchLichessGame` — Züge, Spieler, Wertungen, Ergebnis, Datum und
Bedenkzeit in EINEM Abruf, kein TCN-Umweg). Was je Plattform verschieden ist, steht in `OVERVIEW_SITES`
(Quelle, Zeilen-Sammler, Kopfdaten-Abruf, Original-Link); der Durchgang selbst ist derselbe.

**Vorgeschichte des lichess-Teils**: der erste Dump fand dort nur die Kopfzeilen-Navigation — `/training`,
`/practice`, `/streamer`, `/analysis` sind ebenfalls achtstellig und passten auf das Partie-Muster des
Debug-Skripts, die echten Zeilen auf keines. Gelöst mit `zeilenGruppen` im Debug-Skript (v0.12.0), das Zeilen
über wiederholte Geschwister findet statt über Links.

**✓ plus Analyse-Stand** (v1.68.0, gemeldet 24.09.2026: „da fehlt noch das Icon für RookHub -> analyze“):
neben dem Haken steht der Stand der RookHub-Analyse — fertig 📈 (Link auf die Partie, Genauigkeit ♔/♚ im
Tooltip), läuft ⏳ (mit Fortschritt), nie gerechnet oder gescheitert ein 📈-KNOPF, der sie über
`POST /api/extension/games/{id}/analyze` anstößt (RookHub ≥ 0.528.0 — das API-Token erreicht `/api/games` nicht,
`PatScopeFenceMiddleware`). Eine Absage (`no-engine`, `too-many-open`) steht als Text am Knopf, statt eine Sanduhr
vorzutäuschen. Laufende Analysen fragt der Durchgang alle 30 s nach (`OVERVIEW_RUNNING_RECHECK_MS`), sonst stünde
die Sanduhr bis zum nächsten Seitenaufruf. Vorher war „liegt bei RookHub“ nicht von „ist dort analysiert“ zu
unterscheiden, und eine über 💾 gespeicherte Partie ließ sich aus der Übersicht nicht rechnen lassen.

**Die Bedenkzeit reist mit** (v1.66.1): `timeControl` im Save-Payload, aus chess.coms `pgnHeaders.TimeControl`
bzw. dem `[TimeControl]` des lichess-Exports — RookHub ≥ 0.526.0 zeigt daraus „3 + 2" in der Partienliste,
ältere ignorieren das Feld.

Getestet in `test/uebersicht-knopf.test.js`: der Uebersichts-Block wird aus `content/overview.js`
ausgeschnitten und gegen ein winziges DOM ausgeführt (Zeilen finden, Zeichnen, Nachladen, Deckel 300,
Schicken samt `analyze:true`, Fehlerpfade, und dass der Durchgang ohne Token bzw. auf lichess ruht).

## Sharebar: Link zur aktuellen Line (v1.25.0+, **Extension-only**)

Das **Popup** zeigt oben eine „Sharebar" mit einem öffentlichen Nur-Ansehen-Link
(`{RookHub-URL}/l/{token}`) zur aktuell auf chess.com/lichess gespielten Zugfolge —
kein Button-Umweg, direkt beim Öffnen des Popups sichtbar/kopierbar.
- **Ablauf** (`popup-share.js` `initShareBar`): nur bei konfigurierter RookHub-Instanz + chess.com/lichess-Tab.
  `getCurrentLineFromTab` lazy-injiziert content.js (`ensureContentLoaded`) und ruft die neue
  API-Methode `window.__rdc_loaded.getCurrentLine()` (→ `{ moves, title }` aus `getGameMoves()`),
  dann `POST /api/extension/share-line { moves, title }` über den Background-Worker → `{ shareToken }`.
- **Dedup**: serverseitig über die **Zugfolge** (nicht den variablen Seitentitel) → derselbe Spielstand
  liefert denselben Link (`SharedLineService.CreateStandaloneAsync`, RookHub).
- `getCurrentLine`
  lebt in `content.js`.
- **Privacy/Egress**: wie „Partie speichern" — nur Zugliste + Seitentitel lokal gelesen, Egress via
  Background-Worker an die konfigurierte RookHub-Instanz.

## Chessable-Token-Auslese (v1.8.0+)

Unabhaengig von der Repertoire-Pruefung kann die Extension auf **chessable.com**
den eigenen API-Token auslesen, damit ihn das externe Tool
**[piratechess](https://github.com/kahalm/piratechess)** (Chessable-Kurs-Export
nach PGN) nutzen kann. Der Token wird **nicht** verschickt — er landet nur lokal
und wird per Copy-Button im Popup in die Zwischenablage gegeben.

- **Quelle**: `localStorage['chessable.web.production.JWT']` im Page-Origin.
  Content-Scripts teilen sich die localStorage der Seite → direkter Lesezugriff,
  keine fetch/XHR-Interception noetig. `extractJwt` deckt Rohwert, JSON-String
  und `{token|jwt|accessToken|access_token}`-Objekt ab.
- **Extension**: `chessable-token.js` (isoliertes Content-Script, matcht
  `*.chessable.com`) liest den Key bei Load, Tab-Fokus, `visibilitychange` und
  `storage`-Events und schreibt `{ token, capturedAt, origin }` nach
  `chrome.storage.local` Key `chessableToken`. Das Popup liest denselben Key
  (origin-uebergreifend, daher NICHT IndexedDB) und aktiviert „Token kopieren".
  Braucht die `storage`-Permission im Manifest.
- **Eigene Abrufe** (Kursnamen, Fortschritt, „Kurs holen") nehmen seit v1.75.2 nicht die Kopie, sondern
  `self.RepCheckChessableToken.readToken()` (chessable-token.js): localStorage live, ohne Token dort = ausgeloggt
  (auch mit alter Kopie), Kopie nur bei nicht lesbarem localStorage. Ein 401 löscht die Kopie; fehlt sie für einen
  schon abgelegten Token, gilt er als entwertet und wird bis zu einem neuen Token oder Neuladen nicht mehr benutzt.
- **Privacy**: rein lokal (localStorage → clipboard / chrome.storage.local),
  kein Netzwerk-Egress, kein Logging des Tokens.

## Chessable-FEN-Tools (v1.9.0+)

Auf chessable.com blendet RepCheck unten rechts Knoepfe ein — **Copy FEN**
(aktuelle Brettstellung in die Zwischenablage), **Search FEN** (oeffnet die
Chessable-FEN-Suche, kursintern `/course/<id>/fen/…` mit Fallback global),
**Refresh** (`location.reload()`) und **Remember line** (FEN an RookHub merken,
s. u.). Die **XP-Anzeige** der zuletzt erspielten Punkte ist seit **v1.14.3
vorerst deaktiviert** (Badge nicht gerendert, `initPointsTracker`/
`attachNextVariationListener` nicht aufgerufen — Code bleibt für späteres
Re-Aktivieren erhalten; gilt für `chessable-fen.js`).
Ursprung:
[chessable-extension](https://github.com/kahalm/chessable-extension) (v0.9.4),
erweitert.

**Remember line (v1.11.0+):** schickt die aktuelle FEN + Kontext (Kurs-ID,
**Kursname**, Seiten-URL) an `POST /api/extension/remember-line` der RookHub-Instanz → dort in
`RememberedPositions` gespeichert (Verwendungszweck offen). **Kursname über den Bearer
(v1.19.0+):** statt der unzuverlässigen DOM-/React-Fiber-Heuristik wird der echte Kurstitel
über den erfassten Chessable-Bearer aufgelöst — `chessable-course-name`-Resolver (in
`chessable-activity.js`, isolierte Welt) decodiert die `uid` aus dem
Chessable-JWT (`readToken()`) und ruft **same-origin** Chessables `getHomeData` ab
(`homeData.booksList[]` → `bid→Name`-Karte, in `chrome.storage.local`/GM-Storage gecacht, TTL 6 h).
Same-origin auf chessable.com → keine CORS-/Cloudflare-Hürde, der Bearer verlässt den Browser
nicht (Anfrage geht an chessable.com). Fehlt der Name (kein Token/Miss), löst ihn der Server aus
dem beim User hinterlegten Bearer auf. Die reinen Bausteine (uid-Decode, Map-Parsing, Nav-Label-Filter)
stehen einmalig in `extension/lib/chessable-course-names.js` (Node-Test `test/chessable-course-names.test.js`)
und werden ausgeliefert — nicht mehr gespiegelt (s. „Shared Core"). Egress wie beim
Activity-Tracking: **Extension** = chessable-fen.js (MAIN-World) postet per
`window.postMessage` zur isolierten chessable-activity.js, die mit RookHub-Config
+ Background-Worker sendet (Token bleibt aus dem Page-Kontext);

- **FEN-Quelle**: bevorzugt die an den Brett-DOM-Knoten haengenden **React-Fiber-
  Props** (`fen`/`interactiveFen`) — nur so kommen Zugrecht/Rochade/Halbzug/
  Vollzug korrekt mit. Fallback: cm-chessboard-DOM (`[data-square]`/`[data-piece]`),
  Legacy-Fallback chessground (`piece`-Transforms). Bei DOM-Fallback sind die
  Metadatenfelder Best-Effort.
- **XP-Tracker**: MutationObserver auf `[data-testid="moveNotification"]`; bei Text
  „XP" wird `span.current-points` ausgelesen. Overstudied/Incorrect/Alternative
  werden ignoriert; Reset bei „Next variation"-Klick.
- **Extension**: `chessable-fen.js` laeuft als **`world: "MAIN"`**-Content-Script
  (siehe manifest) — zwingend, weil React-Fiber-Expandos in der isolierten Welt
  NICHT lesbar sind. Braucht KEINE chrome.*-APIs (Clipboard via
  `navigator.clipboard`, execCommand-Fallback), laeuft daher neben dem isolierten
  `chessable-token.js`.
- **Privacy**: liest nur Seiten-DOM/React-State lokal; FEN geht in die
  Zwischenablage. „Search FEN" oeffnet einen chessable.com-Tab (reine Navigation,
  keine Datenweitergabe an Dritte). Kein zusaetzlicher Netzwerk-Egress.

## Chessable-Trainingszeit → RookHub (v1.10.0+)

RepCheck misst auf chessable.com die **aktive** Trainingszeit und meldet sie an die
RookHub-Instanz des Users (`POST /api/extension/training-activity`), wo sie in die
eigene Kategorie **„Chessable"** des Trainingsziele-Trackers fließt.

- **„Aktiv"** = ALLE: Brett vorhanden (cm-chessboard `[data-square]`) + Tab sichtbar
  & fokussiert + hartes Signal in den letzten 60 s (Brett-Mutation = Zug, Klick/Taste
  aufs Brett, oder gewertete `moveNotification`). Reines Offenlassen zählt NICHT.
  Sliding-Idle-Timer (5-s-Takt), Flush alle 60 s (ab ≥10 s) + bei
  `visibilitychange→hidden`/`pagehide`. Häppchen serverseitig auf 3600 s gedeckelt.
- **RookHub-Config-Sharing** ⚠️: die IndexedDB auf chess.com/lichess-Origin ist auf
  chessable.com NICHT lesbar (origin-scoped). Die Config liegt deshalb in
  **`chrome.storage.local`** (Extension, Key `rookhubConfig`), geschrieben von Popup und
  Worker. Das Activity-Script liest
  sie von dort; ohne Config wird nichts gemessen/gesendet.
- **Extension**: `chessable-activity.js` läuft in der **isolierten** Welt (braucht
  `chrome.storage` + `chrome.runtime`); Egress CORS-frei über den Background-Worker
  (`rookhub-fetch`, POST). NICHT MAIN-World (anders als chessable-fen.js).
- **Privacy**: misst nur lokal aus Seiten-DOM; sendet ausschließlich an die vom User
  konfigurierte RookHub-Instanz (Dauer in Sekunden + Zuganzahl, kein Seiteninhalt).

## Chessable getReview-Linien → RookHub (v1.50.0+; token-los + Default v1.51.0)

Beim Training schneidet die Extension die rohe **getReview**-Antwort der gerade trainierten Linie
mit (MAIN-World `chessable-capture.js` → isolierte `chessable-activity.js`; fetch/XHR im
Page-Kontext) und schickt sie an RookHub (`POST /api/extension/chessable/review-lines`), wo sie als
Lücken-Füller neben getGame landet (siehe RookHub-CLAUDE.md). Klassifikation in `lib/chessable-crawl.js`
(`classifyChessableApi` → `{kind:'review',bid,oid}`), Puffer/Flush in `chessable-activity/capture-harvest.js`
(`queueReviewLine`/`flushReviewLines`, Session-Dedupe, Batch, best-effort).

**Token-los + Default-Ziel (v1.51.0):** Hat der User KEINEN RookHub-Token hinterlegt, gehen die
Linien an den **anonymen** Endpoint `…/review-lines/anon` — identifiziert über die **Chessable-uid**
(`rcDecodeChessableUid` aus dem Chessable-JWT), NICHT über ein Konto. Ziel ist die konfigurierte URL,
sonst der eingebaute Default `https://rookhub.org` (auch in `background.js` als erlaubtes
Egress-Origin). Der **erste** token-lose Versand ist EINMALIG zustimmungspflichtig: `showReviewConsentPrompt`
blendet ein In-Page-Banner ein (i18n `review.consent.*`), speichert `rcReviewConsent` = `granted`/`denied`
(chrome.storage.local bzw. GM). Bis zur Zustimmung wird nur gepuffert; „Nicht senden" schaltet es dauerhaft
ab. RookHub claimt die anonym gesammelten Linien, sobald der User seinen Chessable-Bearer verknüpft (uid-Match).
- **Privacy/Store**: der Default sendet an den Autor-Server — offengelegt in `PRIVACY.md`/`docs/privacy.md`,
  und NUR nach ausdrücklicher Zustimmung. Beim Ändern nicht die Zustimmungspflicht/Offenlegung entfernen.

**Sitzungszüge → RookHub (v1.54.0):** Neben getReview wird auch der REQUEST von Chessables eigenem
Session-Report (`POST /api/v1/saveProgressAndReturnNewProgressInfo`) mitgeschnitten — er trägt je Halbzug
das SITZUNGS-Ergebnis (`wrong[]` = falsch gespielte Züge, `overstudied`, `alternativeSkipped`, `level`,
`points`). Die ANTWORT dieses Endpoints wird bewusst NICHT angefasst (enthält Konto-Daten: E-Mail,
Zahlungs-Reste). Capture: `RELEVANT_REQ` in `chessable-capture.js` (fetch `args[1].body`/Request-clone,
XHR `send`-Argument) → Bridge mit `req:true` → `harvestFromSaveProgress` in `chessable-activity/capture-harvest.js`
(parst `{uid, data}`, `data` ist ein JSON-STRING mit `{moves:[…]}`), gruppiert je (bid|oid) und sendet
Batches an `POST /api/extension/chessable/session-moves` (RookHub: append-only Roh-Log
`ChessableSessionMoves`, Auswertung offen). **NUR mit RookHub-Token** (wie problem-moves) — der Anon-Pfad
bekommt KEINE Sitzungsdaten; entsprechend in PRIVACY.md/docs/privacy.md offengelegt.
hand-gespiegelt in `initChessableBrowserImport` (direkter `fetch`).

**Zen auf dem Handy (v1.54.1):** Das Zen-Brett liegt per `position:fixed` + z-index ÜBER dem Backdrop — das
trägt nur, wenn kein Vorfahr einen Stacking-Context/Containing-Block aufmacht (transform/filter/contain/
container-type/will-change/positioniertes z-index/opacity<1). Chessables mobiles Layout tut das (Desktop-Kette bis
`#root` nicht, Snapshot 08.08.) → schwarzer Bildschirm, nur unsere Buttons. `zenLiftAncestors(node)` neutralisiert
solche Vorfahren von Brett UND Panel für die Zen-Dauer (Inline-!important, `zenRestoreAncestors` beim Verlassen);
kein DOM-Umbau. Zweite Handy-Falle: das rechts angedockte Panel (≥280 px + 24) liess auf 390 px Breite ein ~80-px-
Brett übrig → `zenNarrow()` (innerWidth<720 oder hochkant) dockt das Panel UNTEN an (`zenPanelPlace`, 34 vh,
vertikale Reserve `zenReservedBottom`), kein Auto-Öffnen, Brett-Minimum 160 px.

**Cached-Count-Overlays (v1.52.0):** `annotateDom` heftet neben den ✓/○-Linien-Markern jetzt auch
Zähl-Badges: auf `/course/{bid}` pro Kapitel `done/total` (Anker `a[href*="/course/{bid}/{lid}"]`, lid exakt
aus dem Pfadsegment) + eine Kurs-Gesamtsumme am ersten `h1`; auf der Startseite je Kurs-Karte „🔖 N"
gecachte Linien (`annotateHomeCourses`, 1 Progress-Call je Kurs, session-gecacht, gedeckelt HOME_MAX_COURSES=40).
Nur mit RookHub-Token (Zähler kommen aus `GET /chessable/progress?bid=`). i18n `progress.cachedCount*`.
`ensureProgress` läuft nur noch auf `/course|practice/\d+` (Startseite → `annotateHomeCourses`).

**Chessable-Hint-Button (v1.52.0):** `clickChessableHint` klickt primär `[data-testid="squareHintButton"]`
(Chessables Hint ist ein Icon-DIV mit Glocke, KEIN `<button>` → die alte Text-über-`button`-Suche fand ihn
nie). Fallback bleibt die Textsuche, jetzt inkl. `div[data-testid]`. `chessable-fen.js`.

**Chessable-Next-Button (v1.53.4):** `clickChessableNext` klickt primär `[data-testid="nextLessonButton"]`.
Chessables Next trägt ZWEI Label-Spans („Next variation" `not-in-mobile` + „Next" `not-in-desktop`) →
`textContent` ist „Next variationNext" und die exakte Textsuche griff nie („Kein „Next" da" im Zen).
Fallback bleibt die Textsuche; der Line-Reset-Listener (`NEXT_LABEL_RE`) erkennt die testid ebenfalls.
`chessable-fen.js`.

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
├── chessiverse-activity.js # Content-Script (isoliert) auf chessiverse.com: „Kurs holen“ → POST /api/extension/course-import (v1.76.0, siehe Abschnitt „chessiverse.com“)
├── popup-chessiverse.js # Popup: „Kurs nach RookHub holen“ auf chessiverse.com
├── chesscom-course-activity.js # Content-Script (isoliert) auf www.chess.com/courses: „Kurs holen“/Mitschnitt → RookHub (v1.77.0, Abschnitt „chess.com-Kurse“)
├── chesscom-course-capture.js  # Content-Script (MAIN, document_start): Kurs-RPC-Antworten der Seite mitlesen
├── popup-chesscom-course.js    # Popup: chess.com-Kurs holen, Stopp, Mitschnitt, Hinweis
├── chessly-activity.js  # Content-Script (isoliert) auf old.chessly.com: „Kurs holen“/Mitschnitt → RookHub (v1.79.0, Abschnitt „old.chessly.com“)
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

## Lokales Testen

- **Chrome**: `chrome://extensions/` → „Entwicklermodus" → „Entpackt laden" → `extension/`
- **Firefox**: `about:debugging#/runtime/this-firefox` → „Temporäres Add-on" → `extension/manifest.json`
- **Empfohlen**: `web-ext run` (Auto-Reload). Voraussetzung: `npm ci` im Repo-Wurzelverzeichnis (web-ext in der Version aus `package-lock.json`, dieselbe wie in der CI; Aufruf aus `extension/` als `../node_modules/.bin/web-ext`) oder `npm install -g web-ext`.

## Sicherheit (v1.19.1+ — nicht zurückbauen)

Security-Review-Härtungen. Beim Ändern der betroffenen Stellen bitte bewusst beibehalten:

- **RookHub-Token NIE ins seiten-lesbare IndexedDB.** Content-Scripts teilen die IndexedDB des Page-Origins (chess.com/lichess) → dort abgelegte Secrets sind für Host-/XSS-Skripte lesbar. Der Token liegt daher extension-privat in `chrome.storage.local` (Key `rookhubConfig`); im IDB-Store `rookhub/config` steht **nur die URL**. `loadRookhubConfig()` liest den Token aus dem privaten Store (mit einmaliger Legacy-Migration aus altem IDB-Token). Content-Scripts schreiben `rookhubConfig` nicht (`saveRookhubConfig()` ist mit v1.68.2 entfallen).
- **MAIN↔isoliert postMessage-Bridge** (`chessable-fen.js` ↔ `chessable-activity.js`): Empfänger prüfen `e.source === window` **UND** `e.origin === location.origin`. Rest-Risiko (same-origin Page-Skript könnte Bridge-Messages fälschen) ist bewusst akzeptiert — der Token bleibt aus dem Page-Kontext heraus, Impact wäre nur Daten-Injection, kein Token-Diebstahl. Ein Handshake-Nonce hilft hier nicht robust (MAIN-World ist page-beobachtbar).
- **Background-Egress** (`background.js`): nur `type:'rookhub-fetch'` von `sender.id === chrome.runtime.id`, Ziel-Origin MUSS = `rookhubConfig.url`-Origin (oder die Standard-Instanz; ein Gastprofil öffnet kein weiteres Ziel, s. „Gastprofil"), **HTTPS-only** (http nur für `localhost`/`127.0.0.1`), `credentials:'omit'`. Kein offener Proxy.
- **Ein-Klick-Verbindung** (`background.js` `pairAttempt`): das RookHub-JWT wird nur nach ausdrücklichem Nutzer-Klick, nur aus einem Tab mit passender Ziel-Origin gelesen, nie gespeichert und nur für den `POST /api/profile/tokens` und den Widerruf des Vorgänger-Tokens derselben Instanz verwendet. Persistiert werden ausschliesslich der zurueckgegebene `rkh_`-Token und seine Id — extension-privat wie bisher. Der Token wird im Popup (Extension-Origin) eingegeben, nicht mehr im Seiten-DOM.
- **Seiten-Panel ohne URL-/Token-Felder** (v1.68.2): das In-Page-Panel (chess.com/lichess, „Ordner / PGN auf der Seite…") hängt im DOM der Seite. Bis v1.68.1 hatte es noch URL, Token und „Verbinden": ein Seiten-Skript konnte dort eine eigene Adresse eintragen und den Knopf klicken — bei leerem Token-Feld nahm der Handler den gespeicherten `rkh_`-Token, schrieb `rookhubConfig` um (damit folgte auch die Egress-Allowlist) und schickte den Token per Bearer an die fremde Adresse. Das Panel behält nur Ordner, PGN, Sprache und „Aktualisieren" (liest die gespeicherte Config, nie das DOM). `test/rookhub-token-panel.test.js` hält das fest — URL/Token/Verbinden nicht zurück ins Panel holen.
- **Manifest `host_permissions`**: `https://*/*` + `http://localhost|127.0.0.1` (kein `http://*/*` — verhindert Klartext-Token-Egress + reduziert Store-Review-Reibung).
- **Packaging**: `web-ext-config.cjs` `ignoreFiles` hält Dev-/CI-Skripte (`*.mjs` CWS-OAuth-Helfer, `*.ps1`) und `web-ext-artifacts/**` aus dem ausgelieferten Paket.

## Submission

- **Chrome Web Store**: 5 USD Lifetime-Fee, `web-ext build` → ZIP upload, Privacy-Policy-URL (`PRIVACY.md` auf GitHub Pages hosten), Screenshots 1280×800. Review 1–3 Tage.
- **Firefox AMO**: kostenlos, `web-ext sign` für AMO-Signatur + Listing. Review meist <24h.
- **Datenschutzerklärung**: Quelle ist `PRIVACY.md`; `docs/privacy.md` (GitHub Pages, die im Store verlinkte URL) ist derselbe Inhalt mit Jekyll-Kopf. `test/privacy-policy.test.js` hält beide gleich und prüft gegen den Code: jedes Manifest-Recht, die `host_permissions` wortgleich, jeder RookHub-Endpunkt aus dem Code (und keiner, den es nicht mehr gibt) und die voreingestellte Instanz auch im Store-Text (`STORE-LISTING.md`). Neuer Endpunkt oder neues Recht → Erklärung nachziehen, beide Dateien. Den Store-Text in den Dashboards von Hand nachführen.

### Veroeffentlichungs-Workflow (Stand 2026-06-11)

**Vor jeder neuen Version**: `version` in `manifest.json` UND `@version` im
erhoehen (siehe „Versioning" oben).

**Test-Gate (seit 2026-09-29)**: `build.yml` lässt auf jedem Push/PR `npm test` laufen. In `release.yml` hängt alles an einem Job `test`, der `npm test` ausführt und abbricht, wenn der Tag nicht `v` + `version` aus `extension/manifest.json` ist. Ein Handstart (workflow_dispatch) baut genau den eingegebenen Tag (`refs/tags/<tag>`), nicht den Branch, auf dem er gestartet wurde. Nur `test` löst den Tag auf und gibt den geprüften Commit aus (`outputs.sha`); `build` und `amo` checken genau diesen Commit aus (`needs.test.outputs.sha`) und brechen ab, wenn der Checkout davon abweicht. Ein während des Laufs neu gesetzter Tag (`git tag -f`) kann so keinen ungeprüften Commit in die Stores bringen. Das GitHub-Release hängt am Tag (`tag_name`: beim Handstart die Eingabe, sonst `github.ref_name`). `test/ci-workflows.test.js` hält das fest.

**Jobs und Store-Fehler (S1-011)**: `test` → `build` (ZIP als Artefakt `extension-zip`, 90 Tage, keine Secrets) → drei unabhängige Jobs: `github-release` (einziger mit `contents: write`), `amo` (`web-ext sign` aus demselben geprüften Commit) und `cws` (lädt genau die ZIP aus `build` hoch). Jeder Store-Fehler — AMO-Einreichung, CWS-OAuth, -Upload oder -Publish — macht seinen Job und damit den Lauf **rot** (`::error::` + `exit 1`, GitHub schickt die Fehler-Mail); das GitHub-Release hängt nicht an den Store-Jobs und bleibt stehen. Nur fehlende Secrets überspringen still. Bis v1.68.13 endeten Store-Fehler in `|| echo ::warning::` bzw. `exit 0`: der Lauf war grün, auch wenn CWS die Version wegen einer noch laufenden Prüfung abgelehnt hatte, und niemand reichte nach (Chrome-Stand musste von Hand geprüft werden). **Nachreichen**: im Actions-Lauf „Re-run failed jobs" — nimmt denselben geprüften Commit und dieselbe ZIP. Kein `continue-on-error` (das machte den Lauf wieder grün). `test/ci-workflows.test.js` hält das fest.

**Lieferkette (S1-010)**: web-ext ist devDependency mit exakter Version in `package.json` + `package-lock.json`; beide Workflows holen es mit `npm ci --ignore-scripts` und rufen `../node_modules/.bin/web-ext` auf — nie mehr `npx web-ext@latest` (lief bis dahin mit den AMO-Secrets und dem Schreib-Token jeweils die neueste Version samt frisch aufgelöster Abhängigkeiten). Ein web-ext-Update ist ein bewusster Commit (`npm install --save-dev --save-exact web-ext@<version>`). Alle Actions sind auf Commit-SHAs gepinnt (Kommentar = Tag), jedes `actions/checkout` hat `persist-credentials: false`, beide Workflows haben oben `permissions: contents: read` (Schreibrecht nur für das GitHub-Release), die AMO-Keys gehen als `WEB_EXT_API_KEY`/`WEB_EXT_API_SECRET` per env an `web-ext sign`, nicht als Argument. `test/ci-workflows.test.js` hält auch das fest.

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
