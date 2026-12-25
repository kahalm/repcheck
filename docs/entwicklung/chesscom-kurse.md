# chess.com-Kurse

Kurse von www.chess.com/courses nach RookHub holen.

Ausgelagert aus `CLAUDE.md` (Regeln, Grenzen und Sicherheit stehen dort). Versionsangaben ohne Zusatz meinen RepCheck.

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
- **Sichern** (`runCrawl`, auch für beide Chessly-Welten): vor jedem Sichern wird der Stand in RookHub neu gelesen
  (`storedCoursePgn`) und dort hinein zusammengeführt. Ein vorübergehend gescheitertes Zwischensichern (`saveMayRecover`: Netz,
  502/503/504 …) beendet den Lauf nicht, das nächste nimmt alles mit; erst `MAX_SAVE_FAILS` (3) hintereinander oder ein Fehler,
  der bleibt (z. B. Token ungültig), brechen ab. Das letzte Sichern muss klappen.
- **Unvollständige Linien**: bricht eine Zugfolge ab, weil ein Zug nicht spielbar ist, trägt die Partie
  `[RepCheckPartial "<PARSER_VERSION>"]`, und der Schluss-Text nennt ihre Zahl (`import.partial`). Eine vollständige gespeicherte Fassung
  wird nie durch eine unvollständige ersetzt. Wer das Lesen verbessert, erhöht `PARSER_VERSION`: Partien mit kleinerer Nummer
  gelten dann als nicht vorhanden und werden erneut geholt. Gilt ebenso für Chessly.
- **PGN**: eine Partie je Variante, White = Variante (Linienname), Black = Kapitel, Round = Position im Kurs — dieselbe
  Lesart wie Chessable-Repertoires (`RepertoireLineSource.ParseGames`: Kapitel = `[Black]`, Linie = `[White]`); bis v1.77.1
  standen beide vertauscht. Kommentare aus
  `postComment` (V-Blöcke nach Text in runden Klammern, als Freitext — keine PGN-Varianten), NAGs als `$n`. Die
  `alternativeMoves` bleiben bewusst draußen: sie sind keine Empfehlung des Autors und würden Abweichungen als
  „im Repertoire" werten.
- **Offen**: ein Abbruch ohne chess.com-Anteil (RookHub weg, Netz) geht nicht an RookHub (bei Chessable `crawl-error`).
