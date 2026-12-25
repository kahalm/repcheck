# Chessly

old.chessly.com, chessly.com 2.0 (Abo) und die Nicht-Eröffnungskurse.

Ausgelagert aus `CLAUDE.md` (Regeln, Grenzen und Sicherheit stehen dort). Versionsangaben ohne Zusatz meinen RepCheck.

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
  Kursnamen jedes Mal. Alle 10 Lektionen und bei jedem Abbruch wird gesichert — Sichern und unvollständige Linien
  (`[RepCheckPartial]`) wie in `chesscom-kurse.md` beschrieben.
- **PGN** (Wunsch 19.12.: wie Chessable-Repertoires EINE Partie je Linie): je Blatt des MovesGraph eine Partie, Weg ab der Wurzel
  mit den Kommentaren aller Züge darauf. `[Black]` = Modulname (RookHub liest das Kapitel aus `[Black]`), `[White]` = Lektion
  (· Line n), `[Round]` = Lektion.Linie, `[ChesslyLessonId]`, `[ChesslyLine]`, `[ChesslyLessonType]` (Study/Drill/ModelGame),
  Startstellung ≠ Grundstellung → `[SetUp]`/`[FEN]` (Endspiel-/Mittelspielkurse). Kommentare: Texte des Autors,
  Pfeile/Markierungen als `[%cal]`/`[%csl]` (Threats rot, Opportunities grün), **Drill-Fehlermeldungen** (`ErrorMessages`, der
  Hinweis, wenn der Lernende den Zug nicht findet) als „Hint: …" an genau diesem Zug, `CompletionComments` am Ende der Hauptlinie.
  Knoten, die schon auf dem Weg liegen (Zugumstellungs-Schleifen), werden nicht erneut betreten; unspielbare Züge (chess.js)
  schneiden ihren Ast ab. **Doppelte Linien**: beim Zusammenführen fällt jede Linie weg, die gleich einer früheren oder Teilfolge
  einer anderen ist (Drills wiederholen die Studies); ihre Lektion wandert in `[ChesslyAlsoIn]` der Partie, die sie enthält, damit
  das inkrementelle Holen (`lessonIdsInPgn`) sie nicht erneut abruft. **Nummern** (`nummerieren` in `mergeCoursePgn`): `[Round]`
  ist je Linie fest — Vorhandenes behält sie, eine neu geholte Lektion bekommt ihre alten wieder, Neues eine freie; die Stelle
  im Kurs (Lektion.Linie) steht in `[ChesslyOrder]`; was die Kursstruktur (noch) nicht kennt (Teil-Mitschnitt), folgt dahinter. RookHub erkennt eine Linie an `[ChesslyLessonId]` + `[ChesslyLine]` (bzw.
  `[ChesslyVariationId]`) und ihrem Inhalt und sortiert nach `[ChesslyOrder]`; ohne die Kopfzeile gilt `[Round]`. **Musterpartien** (Modul/Lektion „Model Game(s)"): EINE
  Partie je Lektion mit Nebenlinien als PGN-Varianten (`gameWithVariations`: die Hauptlinie wird zuerst festgelegt; eine
  Nebenlinie, die in sie übergeht, zeigt den Zug dorthin noch und endet dann), `[Black "Model Games"]` — RookHub nimmt solche Kapitel aus Trainingslinien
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
