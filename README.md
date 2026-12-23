# RepCheck — Opening Repertoire Deviation Checker

Markiert auf chess.com- und lichess.org-Analyse-Seiten, ab welchem Zug deine Partie aus dem hinterlegten Eröffnungsrepertoire heraus läuft. Repertoire kann lokal als `.pgn`-Ordner liegen, gepasted werden — oder live aus einer eigenen [RookHub](https://github.com/kahalm/rookhub)-Instanz gezogen werden.

💬 **Community / Fragen?** Komm in unseren Discord: https://discord.gg/wczc4BJtMf

Zwei Distributions-Pfade:

| Variante | Datei / Verzeichnis | Installation |
|----------|---------------------|--------------|
| **Browser-Extension (MV3)** | `extension/` | Lokal: Chrome `chrome://extensions/` → „Entpackt laden" · Firefox `about:debugging` → „Temporäres Add-on" · Submission: Chrome Web Store / Firefox AMO (siehe unten) |

Beide bieten identische Funktionalität und teilen sich denselben IndexedDB-Layout (`RepertoireCheckerDB`) — User können wechseln, ohne URL/Token erneut zu hinterlegen.

## Features

- **Deviation-Erkennung** auf `chess.com/analysis/game/*`, `chess.com/game/review/*` sowie `lichess.org/analysis` und `lichess.org/<gameId>[/white|/black]`
- **Repertoire-Quellen**:
  - Lokaler Ordner (File System Access API in Chrome/Edge, File-Input-Fallback in Firefox)
  - PGN paste
  - RookHub-Server (Eröffnungs-Repertoires gefiltert, mit Auth-Token)
- **RookHub-Verbindung im Popup** (ab v1.55.0, Extension; seit v1.81.0 optional und zugeklappt): „Einstellungen" → „RookHub-Konto verbinden (optional)" → „🔗 Mit RookHub verbinden" — auf jedem Tab erreichbar, holt sich den Zugriffs-Token über die RookHub-Anmeldung selbst; „Token von Hand eintragen" bleibt als Rückfall. Userscript: Settings-Panel im Repertoire-Banner (⚙-Icon) für URL/Token/Refresh
- **Einführung** (ab v1.59.0, Extension): nach der Installation öffnet sich eine Willkommensseite — was RepCheck wo tut, Chessable-Buttons auswählen; das Popup zeigt „Erste Schritte", bis beides erledigt ist. Wieder erreichbar über „Einstellungen" → „Einführung öffnen". Seit v1.81.0 ist das Verbinden mit RookHub **kein Pflichtschritt** mehr (Kurse gehen auch über das Gastprofil): auf der Willkommensseite steht es zugeklappt als „RookHub-Konto verbinden (optional)" am Ende, das Popup öffnet die Einstellungen ohne Verbindung nicht mehr von selbst, und die Karte „nicht verbunden" auf chessable.com entfällt
- **Cache** in IndexedDB — Re-Open der chess.com-Seite zeigt sofort den letzten Stand, Refresh läuft im Hintergrund
- **Soft-Limit-Warnung** bei > 5 MB Gesamtgröße der Repertoires
- **Chessable-FEN-Tools** (ab v1.9.0): auf `chessable.com` zwei Knöpfe unten rechts — **Copy FEN** (aktuelle Brettstellung in die Zwischenablage) und **Search FEN** (öffnet die Chessable-FEN-Suche der Stellung) — plus Anzeige der zuletzt erspielten **XP**
- **Chessable-Trainingszeit → RookHub** (ab v1.10.0): misst auf `chessable.com` die aktive Trainingszeit (Brett da, Tab aktiv, kürzliche Zug-/Klick-Aktivität) und meldet sie an die konfigurierte RookHub-Instanz — dort zählt sie auf das Tagesziel der Kategorie „Chessable" im Trainingsziele-Tracker. Nur aktiv, wenn RookHub-URL+Token hinterlegt sind
- **chessiverse.com → RookHub-Repertoire** (ab v1.76.0, Extension): auf einer Kursseite von `chessiverse.com` (`/courses/<kurs>/…`) zeigt das Popup „⚡ Kurs nach RookHub holen". Die Erweiterung nimmt das Klartext-PGN, das chessiverse nach dem Öffnen des Kurses im Lesemodus („Study") selbst im Browser ablegt (mit Kommentaren und Varianten), sonst den Zugbaum des chessiverse-Explorers (nur Züge), und legt den Kurs in RookHub als Eröffnungsrepertoire ab; erneutes Holen ersetzt die Kursdatei im selben Repertoire. Braucht RookHub ≥ 1.168.0 (ohne Konto über das Gastprofil). Zu chessiverse wird nichts geschrieben
- **chess.com-Kurse → RookHub-Repertoire** (ab v1.77.0, Extension): auf einer Kursseite von chess.com (`/courses/learn/<kurs>/…`) zeigt das Popup „⚡ Kurs nach RookHub holen" (Rückfrage zum Sperrrisiko mit Kursnamen, Stopp-Knopf, Fortschritt) und, sobald Varianten mitgeschnitten sind, „Mitgeschnittene Varianten importieren" (ohne einen einzigen eigenen Abruf). „Kurs holen" lädt jede im eigenen chess.com-Konto freigeschaltete Variante, die noch nicht in RookHub liegt, mit denselben Schutzregeln wie bei Chessable: zufällige Pause (Einstellung „Kurs holen“), Backoff bei 429/5xx, Abbruch bei jeder unerwarteten Antwort (Hinweis mit Discord-Link, Meldung an RookHub), Cloudflare-Prüfungen werden nie gelöst, unterwegs gesichert. Eine Partie je Variante mit den Kommentaren des Autors; die „Alternativzüge" des Trainers bleiben draußen. Braucht RookHub ≥ 1.169.0.
- **old.chessly.com → RookHub-Repertoire** (ab v1.79.0, Extension): auf einer Kursseite von Chessly 1.0 (`old.chessly.com/dashboard/courses/<kurs>`) zeigt das Popup „⚡ Kurs nach RookHub holen" (Rückfrage zum Sperrrisiko mit Kursnamen, Stopp-Knopf, Fortschritt) und, sobald Lektionen mitgeschnitten sind, „Mitgeschnittene Lektionen importieren" (ohne eigenen Abruf). Geholt werden nur Kurse mit Lizenz (`courses-activity/licenses`), je Study- und Drill-Lektion ein GET bei `cag.chessly.com` mit dem Cookie der Seite — mit denselben Schutzregeln wie bei chess.com/Chessable (Pause, Backoff, Abbruch + Meldung bei unerwarteter Antwort, unterwegs sichern). In RookHub landet **eine Partie je Linie** (Kommentare, Drill-Hinweise als „Hint: …", Pfeile/Markierungen als `[%cal]`/`[%csl]`, Startstellung als `[FEN]`), doppelte Linien (Drills wiederholen die Studies) fallen weg; **Musterpartien** (Kapitel „Model Games") als eigene Partien mit Varianten im Kapitel „Model Games", das RookHub nicht als Repertoire-Linien zählt. Endspiel-/Mittelspielkurse werden als Endspiel- bzw. Mittelspiel-Repertoire angelegt. Videos und Quizze bleiben draußen. Braucht RookHub ≥ 1.170.0.
- **chessly.com (Chessly 2.0, mit Abo) → RookHub-Repertoire** (ab v1.81.0, Extension): auf einer Kursseite von `chessly.com/courses/<kurs>` zeigt das Popup „⚡ Kurs nach RookHub holen", auf jeder chessly.com-Seite zusätzlich „⚡ Alle Kurse nach RookHub holen" (alle Kurse des Abos aus `/openings/courses`, nacheinander), jeweils mit Rückfrage zum Sperrrisiko, Stopp-Knopf und Fortschritt, dazu „Mitgeschnittene Studies importieren" (ohne eigenen Abruf). Vorher prüft RepCheck den Zugang (`/users/current/access`, ohne Abo kein Abruf von Kursinhalt); je Kurs kommt die Struktur aus `/openings/courses/<kurs>/tree`, je fehlender Study Züge (`studies/<id>/moves`, FEN → Kanten je Variante) und Kommentare (`studies/<id>/comments`, FEN nach dem Zug) — nur GET bei `cag.chessly.com/beta` mit dem Cookie der Seite, Pause vor jedem Abruf, Backoff bei 429/5xx, Abbruch + Meldung bei unerwarteter Antwort, unterwegs gesichert, inkrementell (schon vollständige Kurse kosten nur den `/tree`-Abruf). In RookHub landet **eine Partie je Variante** (wie „Variation n" auf der Seite) unter derselben Quelle `chessly` wie old.chessly.com; Markierungen als `[%csl]`, Musterpartien (falls ein Kapitel/eine Study so heißt) als eigenes Kapitel. Keine RookHub-Änderung nötig (RookHub ≥ 1.170.0). Seit v1.81.1 lässt sich ein abgebrochenes „Alle Kurse holen" **fortsetzen**: die Rückfrage bietet „Fortsetzen ab Kurs n/55" (fertige Kurse ohne jeden Abruf übersprungen, der angefangene holt nur fehlende Studies) oder „Neu von vorn" an.
- **chessly.com Nicht-Eröffnungskurse → RookHub-KURS** (ab v1.82.0, Extension, braucht die RookHub-Version mit `course-import`-Ziel `course`): auf `chessly.com/non-opening-courses/<kurs>` (Taktik, Mittelspiel, Endspiel, z. B. „Tactics Masterclass") holt „⚡ Kurs nach RookHub holen" die Kapitel (`/beta/legacy/courses/<kurs>/chapters`), je Kapitel die Lektionsliste und je Study-, Drill- und Quiz-Lektion EINEN Abruf `/beta/legacy/courses/lessons/<id>` (Videos nie) — gleiche Schutzregeln, inkrementell, Fortsetzen. „Alle Kurse holen" nimmt die 18 Nicht-Eröffnungskurse (`/beta/legacy/courses`) dazu. PGN: Study/Drill eine Partie je Linie (eigene Startstellung als `[FEN]`, Drill-Hinweise als „Hint: …"), jedes Quiz eine Partie (Zug des Gegners + Frage, Lösung als Zug, falsche Züge als Varianten bzw. Text-Antworten im Kommentar), Kapitel in `[Black]`. Ziel in RookHub ist ein **Kurs** (`target: "course"`, `kind` tactics/middlegame/endgame/opening), kein Repertoire.
- **Chessable-Token-Auslese** (ab v1.8.0): liest auf `chessable.com` den eigenen API-Token aus dem `localStorage` und bietet ihn lokal zum Kopieren an — für die Nutzung in [piratechess](https://github.com/kahalm/piratechess) (Chessable-Kurs-Export). Der Token verlässt den Browser nicht

## Chessable-FEN-Tools

Auf einer Chessable-Seite mit Trainingsbrett (Practice, Learn, Einzelvariante) können unten rechts diese Knöpfe und Anzeigen erscheinen. In der **Extension** ist seit v1.59.0 standardmäßig keiner davon eingeschaltet — einzeln aktivieren im Popup unter „Einstellungen" → „Chessable-Buttons". Das Userscript hat keine Einstellungen und zeigt sie weiterhin.

- **Copy FEN** (grün) — kopiert die aktuelle Stellung als FEN in die Zwischenablage (z.B. zum Einfügen in lichess.org/analysis oder chess.com/analysis).
- **Search FEN** (blau) — öffnet die Chessable-FEN-Suche für die Stellung in einem neuen Tab (innerhalb des aktuellen Kurses, sonst global).
- **Refresh** (grau) — lädt die Seite neu.
- **Remember line** (lila) — schickt die aktuelle Stellung (FEN) an die konfigurierte RookHub-Instanz und merkt sie dort für später (nur mit hinterlegtem RookHub-URL+Token).
- **XP-Badge** (gelb) — zeigt die zuletzt erspielten Punkte (ignoriert Overstudy/Incorrect/Alternative).

Die FEN wird bevorzugt aus dem internen React-State von Chessable gelesen (korrektes Zugrecht/Rochade/Zugzähler), mit DOM-Fallback. Alles läuft rein lokal; „Search FEN" navigiert nur zu chessable.com.

## Chessable-Token auslesen (für piratechess)

[piratechess](https://github.com/kahalm/piratechess) exportiert gekaufte Chessable-Kurse als PGN und braucht dafür den Chessable-API-Token (ein JWT). RepCheck liest genau diesen Token rein lokal aus und gibt ihn nur auf Knopfdruck in die Zwischenablage, damit man ihn dort einfügen kann:

- **Extension**: Auf `chessable.com` eingeloggt sein → RepCheck-Icon in der Toolbar anklicken → unter „Chessable-Token" auf **„Token kopieren"**. Das Token wird aus `localStorage['chessable.web.production.JWT']` gelesen, in `chrome.storage.local` zwischengespeichert und beim Klick in die Zwischenablage kopiert. Es wird **nicht** angezeigt (zu lang) und **nirgendwohin gesendet**.

## Setup für die Browser-Extension

### Mit RookHub verbinden

**Extension (ab v1.55.0)**: RepCheck-Symbol in der Symbolleiste → **„Einstellungen"** → **„🔗 Mit RookHub verbinden"**.
Das geht auf jedem Tab (auch auf chessable.com). RepCheck öffnet dazu RookHub, wartet — falls nötig — auf
deine Anmeldung und legt den Zugriffs-Token selbst an; er taucht in RookHub unter **Profil →
Extension-Tokens** als „RepCheck (Chrome/Firefox)" auf und ist dort jederzeit widerrufbar.

**Token abgelaufen oder widerrufen (ab v1.89.0)**: das Popup zeigt neben „Token ungültig oder abgelaufen" den Knopf
**„Erneuern"** — er verbindet neu, ohne Umweg über die Einstellungen. Angehaltene Videos laufen danach mit „Fortsetzen" weiter.

**Von Hand (Selbsthoster, Sonderfälle)**:
1. In RookHub einloggen → **Profil → „Extension-Tokens"** → „Token erstellen" (Scope `extension`).
2. Den Raw-Token (`rkh_…`) **einmalig** beim Anlegen kopieren.
3. „Einstellungen" → „Token von Hand eintragen".

### Ohne Konto: Gastprofil (ab v1.80.0)

Verbinden ist **optional** (seit v1.81.0 auch kein Schritt der Einführung mehr). Ohne Verbindung fragt das Popup beim ersten
„⚡ Kurs holen" bzw. „Mitschnitt importieren" (Chessable, chess.com-Kurse, chessiverse, chessly.com, old.chessly.com) **einmal**, ob
der Kursinhalt an den RookHub-Server (Host wird genannt) gehen darf; dafür legt RepCheck dort still ein **anonymes
Gastprofil** an (`POST /api/extension/guest`, braucht RookHub ≥ 1.171.0). Der Gast-Token liegt getrennt von der
Verbindung (`rookhubGuest`) — Partie speichern, Teilen und die Repertoire-Prüfung brauchen weiter ein echtes Konto. Das
Popup zeigt den Zustand als „Gast – mit Konto verbinden, um zu behalten/teilen". Verbindest du später, übernimmt RookHub
alle Gast-Importe in dein Konto (`POST /api/extension/guest/merge`). Kein automatisches Löschen, keine Kontingente.

**„⬇ Als Linien herunterladen" / „⬇ Als Baum herunterladen"** (ab v1.80.1): in jeder Kurs-Box des Popups (Chessable,
chess.com-Kurs, chessiverse, chessly.com, old.chessly.com) laden zwei Knöpfe das PGN des Kurses von RookHub
(`GET /api/extension/course-pgn?format=lines|tree`) und speichern es als Datei — „Linien" = eine Partie je Linie wie in
RookHub gespeichert, „Baum" = alle Linien zu einem Zugbaum je Startstellung zusammengeführt (Musterpartien unverändert
angehängt, Dateiname endet auf `_tree.pgn`). Für Gäste und verbundene Nutzer, ohne zusätzliche Berechtigung (Blob-Link
aus dem Popup).

### Lokale Entwicklung / temporäres Testen

**Chrome / Edge / Brave**:
1. `chrome://extensions/` aufrufen → „Entwicklermodus" aktivieren
2. „Entpackte Erweiterung laden" → `extension/`-Ordner wählen
3. Auf das RepCheck-Symbol in der Symbolleiste klicken → „Einstellungen" → „🔗 Mit RookHub verbinden" (geht auf jedem Tab; die Extension holt sich den Zugriffs-Token über die RookHub-Anmeldung selbst). Alternativ im selben Aufklapper „Token von Hand eintragen".

**Firefox**:
1. `about:debugging#/runtime/this-firefox` → „Temporäres Add-on laden" → `extension/manifest.json` wählen
2. **Achtung**: temporäre Installation wird beim Browser-Neustart entfernt
3. Persistentes Testen: `web-ext run` (siehe unten)

### Mit `web-ext` (empfohlen für Entwicklung)

```bash
npm install -g web-ext
cd extension
web-ext run                       # Firefox mit Auto-Reload
web-ext run --target=chromium     # Chrome mit Auto-Reload
web-ext lint                      # Prüfen für AMO/Store
web-ext build                     # ZIP in extension/web-ext-artifacts/
```

### Icons regenerieren

Die mitgelieferten Placeholder-Icons (weißer „R" auf grünem Quadrat) werden von `generate-icons.py` erzeugt. Python + Pillow nötig:

```bash
pip install pillow
cd extension
python generate-icons.py
```

Für richtige Icons das Script anpassen oder die PNGs durch eigene 16×16 / 48×48 / 128×128-Dateien ersetzen.

## Submission

### Chrome Web Store

1. [Developer-Account](https://chrome.google.com/webstore/devconsole) anlegen — einmalige 5 USD Gebühr
2. `web-ext build` → `extension/web-ext-artifacts/chesscom_repertoire-1.3.0.zip`
3. Upload, Beschreibung, Screenshots (1280×800), Privacy-Policy-URL → `PRIVACY.md` auf GitHub Pages oder ähnlich hosten
4. Submit → Review 1–3 Tage

### Firefox Add-ons (AMO)

1. [Developer Hub](https://addons.mozilla.org/developers/) — kostenlos
2. `web-ext build` oder direkt `web-ext sign --api-key=… --api-secret=…`
3. Upload bei AMO, Privacy Policy URL, Quellcode-Link
4. Review meist <24h

### Edge Add-ons

Chrome-Store-Extensions sind in Edge automatisch installierbar. Eigene Edge-Submission optional.

## Verzeichnis-Struktur

```
repcheck/
├── extension/                    # Browser-Extension (MV3)
│   ├── manifest.json
│   ├── content.js                # Hauptlogik, RookHub-Fetches über Background (Teil-Dateien in content/)
│   ├── content/                  # Teil-Dateien von content.js (Speicher, RookHub-Aufrufe, Metadaten, Stylesheet, Übersicht, Panel, Knöpfe)
│   ├── chessable-token.js        # Content-Script (isoliert) auf chessable.com: liest localStorage-JWT → chrome.storage.local
│   ├── chessable-activity.js     # Content-Script (isoliert) auf chessable.com: misst aktive Trainingszeit → RookHub
│   ├── chessable-activity/       # Teil-Dateien davon (Trainingszeit, Kurs-Kontext, Mitschnitt, Karten, Kurs holen, Fortschritt …)
│   ├── chessable-fen.js          # Content-Script (world: MAIN) auf chessable.com: FEN-Copy/Search + XP-Anzeige
│   ├── chessable-fen/            # Teil-Dateien davon (Zug-Rückmeldung, Pool, Zen, Leiste)
│   ├── chessiverse-activity.js   # Content-Script (isoliert) auf chessiverse.com: „Kurs holen" → RookHub-Repertoire
│   ├── chesscom-course-activity.js # Content-Script (isoliert) auf www.chess.com/courses: „Kurs holen" / Mitschnitt → RookHub-Repertoire
│   ├── chesscom-course-capture.js  # Content-Script (MAIN, document_start): liest die Kurs-RPC-Antworten der Seite mit
│   ├── chessly-activity.js       # Content-Script (isoliert) auf old.chessly.com: „Kurs holen" / Mitschnitt → RookHub-Repertoire
│   ├── chessly-capture.js        # Content-Script (MAIN, document_start): liest Lizenzen, Kursstruktur und Lektionen der Seite mit
│   ├── chessly2-activity.js      # Content-Script (isoliert) auf chessly.com (2.0, Abo): „Kurs holen" / „Alle Kurse holen" / Mitschnitt → RookHub-Repertoire (Nicht-Eröffnungskurse → RookHub-Kurs)
│   ├── chessly2-capture.js       # Content-Script (MAIN, document_start): liest Zugang, Kursliste, Struktur, Züge und Kommentare der Seite mit
│   ├── lib/                      # geteilte, Node-getestete Helfer (siehe CLAUDE.md „Geteilte Module")
│   ├── background.js             # Service-Worker (CORS-freie Fetches)
│   ├── popup.html                # Toolbar-Button-Popup (Status + „Chessable-Token kopieren")
│   ├── popup.js                  # + popup-connection.js, popup-guest.js, popup-settings.js, popup-share.js, popup-import.js, popup-chessiverse.js, popup-chesscom-course.js, popup-chessly.js
│   ├── icons/                    # 16/48/128 PNG
│   ├── generate-icons.py         # Placeholder-Icon-Generator (Pillow)
│   └── web-ext-config.cjs        # web-ext-CLI-Konfig
├── PRIVACY.md                    # Datenschutzerklärung (für Store-Submission)
├── CLAUDE.md                     # Projekt-Regeln + Doku-Wegweiser
├── docs/                         # GitHub Pages; docs/entwicklung/ = Entwickler-Doku je Thema (nicht auf der Website)
└── README.md
```

## RookHub-Endpoints, die genutzt werden

| Methode | Endpoint | Auth | Zweck |
|---------|----------|------|-------|
| GET | `/api/extension/repertoires?kind=opening` | Bearer `rkh_…` (Scope `extension`) | Liste der Eröffnungs-Repertoires {id, name, fileCount, kind, totalSizeBytes} |
| GET | `/api/extension/repertoires/{id}/pgn` | Bearer `rkh_…` (Scope `extension`) | Kombinierter PGN-Text |
| POST | `/api/extension/course-import` | Bearer `rkh_…` (Scope `extension`) | chessiverse-, chess.com- bzw. Chessly-Kurs als PGN → Repertoire `{ source: "chessiverse"|"chesscom"|"chessly", courseId, courseName, kind?, target?, pgn }` (RookHub ≥ 1.168.0, chesscom ≥ 1.169.0, chessly + `kind` ≥ 1.170.0); `target: "course"` (chessly.com Nicht-Eröffnungskurse, RepCheck ≥ 1.82.0) legt einen RookHub-Kurs statt eines Repertoires an |
| GET | `/api/extension/course-import?source=&courseId=` | Bearer `rkh_…` | gespeicherter Stand eines Kurses `{ found, repertoireId, name, pgn, games }` — chess.com bzw. Chessly holen damit nur fehlende Varianten/Lektionen (RookHub ≥ 1.169.0) |
| POST | `/api/extension/course-import/unexpected-response` | Bearer `rkh_…` | unerwartete Antwort beim chess.com- bzw. Chessly-„Kurs holen" melden (Methode, Variante/Lektion, Status, Grund, Ausschnitt) → Log + Admin-Nachricht (RookHub ≥ 1.169.0, Chessly ≥ 1.170.0) |

Server-Seite: [RookHub v0.79.1+](https://github.com/kahalm/rookhub) — `ExtensionController` mit Scope-Guard.

## Lizenz

[MIT](./LICENSE) — frei nutzbar, frei zu modifizieren, frei zu redistributieren, mit Attribution.
