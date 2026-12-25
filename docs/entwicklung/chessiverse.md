# chessiverse.com

Kurse von chessiverse.com nach RookHub holen.

Ausgelagert aus `CLAUDE.md` (Regeln, Grenzen und Sicherheit stehen dort). Versionsangaben ohne Zusatz meinen RepCheck.

## chessiverse.com → RookHub-Repertoire (v1.76.0, Extension-only)

Wunsch 19.12.2026: RepCheck soll neben Chessable auch Kurse von chessiverse.com nach RookHub bringen. Mitschnitt und
Endpunkte: `~/claude/chessiverse-mitschnitt/NOTIZEN.md` (nicht im Repo).

- **Welt**: eigener `content_scripts`-Eintrag für `https://chessiverse.com/*` + `www.` (isoliert): `chess.min.js`,
  `lib/i18n.js`, `lib/rookhub-client.js`, `lib/chessiverse-course.js`, `chessiverse-activity.js` (Guard
  `__repcheckChessiverse`). Keine Oberfläche auf der Seite; das Popup (`popup-chessiverse.js`, Abschnitt
  `#chessiverse-import`) pollt `{type:'rc-chessiverse', action:'state'|'fetch'}` und lädt die Welt in alte Tabs über
  `manifestScripts('chessiverse-activity.js')` nach.
- **Kurs-Id** = shortName aus der Adresse (`/courses/waywardcounter/study`). Name und UUID aus der eigenen Kursliste
  (`GET /users/<uid>/courses/explorer-courses`), aber erst beim Klick auf „Kurs holen" (`ensureName` nur aus `fetchCourse`).
  Vorher liest RepCheck weder die Anmeldung der Seite noch die Kursliste, wie es PRIVACY.md sagt; das Popup zeigt bis dahin
  die Kennung aus der Adresse.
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
- **Nie weniger, als schon da ist**: der Import ersetzt den Kurs ganz. Fehlen im Browser Kapitel (`pickChapters` →
  `missing`/`total` aus dem Manifest des gelesenen Stands; `missing: null` = unbekannt, weil das Manifest fehlt oder ein neuerer
  Stand angekündigt ist, und zählt beim Vergleich wie „es fehlt etwas"), kommt der Kurs über den Explorer (nur Züge) oder ohne Musterpartien, liest RepCheck zuerst
  den Stand in RookHub; gingen Kapitel, Kommentare oder Musterpartien verloren (`losesContent`), bricht es mit
  `cvImport.err.fuller` ab und schickt nichts. Beim ersten Holen geht der unvollständige Stand mit Hinweis durch
  (`cvImport.incomplete`; unspielbare Züge: `cvImport.skipped`). Ausweg, wenn der Kurs wirklich kleiner wurde: das Repertoire in
  RookHub löschen und neu holen. Test: `test/chessiverse-welt.test.js`.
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
