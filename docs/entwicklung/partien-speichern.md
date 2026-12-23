# Partien kopieren, speichern und teilen

📋, 💾, Knopf je Zeile der Partien-Übersicht, Kopfdaten, Sharebar.

Ausgelagert aus `CLAUDE.md` (Regeln, Grenzen und Sicherheit stehen dort). Versionsangaben ohne Zusatz meinen RepCheck.

## Eigenheiten (Züge, Teilen-Link, Kopfdaten)

- **chess.com-Züge kommen von chess.com selbst** (v1.65.0, `lib/chesscom-moves.js`) — nicht mehr nur aus der Zugliste im DOM. `GET /callback/{live|daily}/game/{id}` (derselbe Abruf, der schon die Kopfzeilen holt) liefert `game.moveList` als **TCN**: zwei Zeichen je Halbzug, Feldnummer 0–63 über ein festes Alphabet; ein zweites Zeichen > 63 heißt Umwandlung (Figur aus `qnrbkp`, dazu links/geradeaus/rechts). `sansFromTcn` spielt die Züge auf einem chess.js-Brett nach und gibt SAN zurück. **Jeder Fehler ergibt eine LEERE Liste** (ungerade Länge, unbekanntes Zeichen, unspielbarer Zug, Crazyhouse-Einsetzzug) — eine halb gelesene Partie liefe sonst unbemerkt in den Import; dann greift weiter die DOM-Auslese. Anlass: auf `/analysis/game/<id>/review` rendert chess.com **gar keine** Zugliste (Dump 2026-09-24: 0 `.node`-Knoten), und Partie-Speichern tat dort nichts (bis v1.64.1 sogar stumm). Test-Vektor ist eine echte Partie: 94 Zeichen → genau die 47 Züge, die der Analyse-Tab derselben Partie zeigt.
- **„Partie speichern" (💾)** — bei Erfolg wird der öffentliche Teilen-Link `{RookHub-URL}/g/{shareToken}` (aus der Server-Antwort) in die Zwischenablage gelegt (`buildShareLink`); Button quittiert mit 🔗. Egress: `rookhubProxy`.
- **Kopfdaten beim Speichern mit Wiederholung** (v1.73.1, 08.10.2026): `fetchChessComHeaders`/`fetchLichessGame` fragen über `fetchMetaWithRetry` (`lib/repertoire-text.js`) bis zu dreimal im Abstand von 1,5 s, solange Spielernamen fehlen — direkt nach Partieende lieferte chess.com noch nichts, RookHub speicherte „?" gegen „?" (Prod-Partie 63). Kommen trotzdem keine Namen, zeigt 💾 ⚠ mit Hinweis „noch einmal klicken"; RookHub ≥ 0.725.3 trägt fehlende Kopfdaten beim zweiten Speichern nach.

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
