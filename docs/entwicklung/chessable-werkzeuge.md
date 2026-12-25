# Chessable: Token, FEN-Tools, Zen, Trainingszeit, getReview-Linien

Alles auf chessable.com außer „Kurs holen" (`chessable-kurs-holen.md`) und Videos (`videos-sichern.md`).

Ausgelagert aus `CLAUDE.md` (Regeln, Grenzen und Sicherheit stehen dort). Versionsangaben ohne Zusatz meinen RepCheck.

## Eigenheiten (Knöpfe auf der Trainingsseite)

- **Chessable-FEN-Tools** — `chessable-fen.js` blendet seine Buttons seit v1.14.0 NUR auf der **Trainingsseite** ein (`isTrainingPage()`: `/practice`, seit v1.74.0 auch `/learn` und `/variation`; seit v1.74.1 EINE Regel `isTrainingPage` in `lib/chessable-course-id.js`, die auch der Umstellungs-Hinweis `rcButtonsNotice` in banners.js nutzt, S1-004); bei SPA-Navigation aus dem Practice-Mode raus wird die UI per `removeUi()` wieder entfernt. Seit v1.33.0 ist **jeder Button (Extension) einzeln ein-/ausblendbar** über das Popup (`chessableButtons` in `chrome.storage.local`): chessable-fen.js (MAIN-World, kein chrome.*-Zugriff) bekommt die Einstellung per postMessage-Bridge `chessable-buttons` von chessable-activity.js (isoliert, `chrome.storage.onChanged` → Live-Update) und blendet die Buttons via `applyButtonSettings()` ein/aus. **Seit v1.59.0 ist dort alles standardmäßig aus**: nur ein gespeichertes `true` zeigt ein Element, ein fehlender Schlüssel heißt aus (auch vor dem Eintreffen der Einstellung — kein Aufblitzen). Neben den sechs Buttons hängen auch der ⏳-Pool-Zähler (`pool`) und die Zug-Rückmeldung (`feedback`) an eigenen Schaltern (`buttonEnabled()` in `renderPool`/`renderFeedback`, auch im Zen). Ein neuer Button braucht also Checkbox in `popup.html`, Eintrag in `CB_KEYS` (popup-settings.js) und `btnRefs` — `test/chessable-buttons.test.js` hält die drei gleich.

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
und werden ausgeliefert — nicht mehr gespiegelt (s. CLAUDE.md „Geteilte Module"). Egress wie beim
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
  Nimmt RookHub eine Meldung nicht an, bleibt die Zeit gebucht und der Abstand wächst (2, 4, 8 … höchstens 30 min; `pagehide`
  sendet immer, eine geänderte Verbindung hebt die Pause auf). Mehr als 3600 s gehen danach in mehreren Meldungen raus.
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
