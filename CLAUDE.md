# Project Rules

## Auslieferung

Dieses Repo liefert **eine** Variante: die **Browser-Extension (Manifest V3)** im Verzeichnis
`extension/` — Chrome Web Store + Firefox AMO. RookHub-Aufrufe laufen über den
Background-Service-Worker (`background.js`), nicht über direktes `fetch()`.

Installierte Kopien des früheren Tampermonkey-Userscripts (entfallen 2026-09-20) laufen unverändert mit 1.61.0 weiter und
bekommen kein Update mehr.

**IndexedDB-Layout** (DB `RepertoireCheckerDB`, Stores `handles` + `rookhub`) bleibt unverändert.
Die **Verbindung** (Adresse und Token) liegt nicht in der IndexedDB, sondern extension-privat in `chrome.storage.local`
(s. „Sicherheit").

## Versioning
- Bei jeder Änderung in `extension/` muss die `version` in `extension/manifest.json` erhöht werden.
- Das ist das EINZIGE Versionsfeld.
- SemVer: patch für Bugfixes, minor für neue Features, major für Breaking Changes.

## Geteilte Module (`extension/lib/`)

Die reinen Helfer leben in EINER Quelle unter `extension/lib/` und sind Node-getestet
(`npm test`). Sie werden geteilt, weil die Extension in ZWEI Welten läuft — isoliert
(`chessable-activity.js`, `content.js`) und MAIN (`chessable-fen.js`) —, die getrennte globale
Scopes haben, und weil dieselben Funktionen in den Unit-Tests laufen sollen.

Kurzfassung; Funktionen, Versionen und Tests je Lib stehen in `docs/entwicklung/architektur.md`.

| Datei | Global | Rolle |
|---|---|---|
| `lib/repertoire-text.js` | `self.RepCheckLib` | PGN-/Zug-Parser, FEN-Normalisierung, Partie-Ids und Kopfdaten von chess.com/lichess |
| `lib/i18n.js` | `self.RepCheckI18n` | Sprachtabelle (siehe „Oberflächensprache") |
| `lib/chessable-course-names.js` | `self.RepCheckCourseNames` | Kursnamen/Nav-Label/uid-Decode — `rc`-Präfixe, weil Top-Level-Deklarationen in der MAIN-World im `window` der Seite landen |
| `lib/chessable-course-id.js` | `self.RepCheckCourseId` | Kurs-ID der Seite, Kursseite?, Trainingsseite? (beide chessable-Welten) |
| `lib/chesscom-moves.js` | `RepCheckChessCom` | chess.coms TCN-Zugliste → SAN |
| `lib/chessable-crawl.js` | `RepCheckCrawl` | Crawl-/Ingest-Helfer, Prüfung der Chessable-Antworten |
| `lib/chessable-feedback.js` | — | Zuordnung der Rückmeldungs-Icons |
| `lib/rookhub-client.js` | `self.RepCheckRookhub` | gemeinsamer RookHub-Client: Standard-Adresse, Config, Gast, Fehlertexte, Teil-Uploads, Download |
| `lib/site-adapters.js` | `self.RepCheckSiteAdapters` | Site-Adapter chess.com/lichess |
| `lib/fen-extract.js` | `self.RepCheckFenExtract` | FEN der angezeigten Chessable-Stellung (nur MAIN-World) |
| `lib/chessiverse-course.js` | `self.RepCheckChessiverse` | chessiverse.com → PGN |
| `lib/chesscom-course.js` | `self.RepCheckChesscomCourse` | chess.com-Kurse → PGN, `runCrawl` (geschützter Abruf-Lauf, auch für Chessly) |
| `lib/chessly-course.js` | `self.RepCheckChessly` | old.chessly.com → PGN |
| `lib/chessly2-course.js` | `self.RepCheckChessly2` | chessly.com 2.0 und Nicht-Eröffnungskurse → PGN (nach `lib/chessly-course.js` laden) |
| `lib/vimeo-hls.js`, `lib/video-*.js` | — | Helfer für „Videos sichern" |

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
(isoliert), `chessable-fen/*.js` (MAIN). Wo in dieser Datei oder in `docs/entwicklung/` „in `chessable-activity.js`" usw. steht, ist die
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

**Workflow bei einer Logik-Änderung:** nur die Lib ändern → `npm test`; es wird nichts generiert.

## Grenzen und Verbote (bei jeder Arbeit)

Kurzfassung; Begründung und Einzelheiten in der jeweils genannten Datei unter `docs/entwicklung/`.

- **chessiverse** (`chessiverse.md`): den verschleierten `content`-Endpunkt NICHT entschlüsseln; nur GET (höchstens drei je Klick), nie
  `positions/lookup`/`nodes` (schreibt Fortschritt); die IndexedDBs der Seite nur lesen.
- **chess.com-Kurse** (`chesscom-kurse.md`): nur freigeschaltete Varianten (`…FULL_ACCESS`), nie „Vorschau beanspruchen" (schreibender
  Aufruf), nie in den Speicher der Seite schreiben, eine Cloudflare-Prüfseite nie lösen.
- **Chessly** (`chessly.md`): nur GET, NIE schreibende Aufrufe (`progress`, `tiles/<id>/claim`, Gutscheine …), kein Klick auf der Seite (auch
  nicht Cookie-Banner), kein Cookie lesen; ohne Lizenz bzw. Abo kein Inhaltsabruf.
- **Chessable** (`chessable-kurs-holen.md`, `chessable-werkzeuge.md`): die Pause zwischen Abrufen ist nur nach oben einstellbar (Minimum
  2,5–3,5 s); eine unerwartete Antwort stoppt „Kurs holen"; geholt wird nur auf einer Kursseite. Der Chessable-Token wird nicht verschickt
  (nur Anfragen an chessable.com selbst). Die ANTWORT von `saveProgressAndReturnNewProgressInfo` nicht anfassen (Konto-Daten).
  Token-loses Senden der getReview-Linien NUR nach ausdrücklicher Zustimmung — Zustimmungspflicht und Offenlegung nicht entfernen.
- **Bannrisiko-Box** bei chess.com-Kursen und Chessly JEDES Mal, mit Kursnamen (kein „nicht mehr zeigen").
- **Videos** (`videos-sichern.md`): kein automatisches Sichern; Obergrenze `MAX_SPEED` nicht anheben, kein freies Feld; für Video-Liste und
  Zähler nie zusätzlich beim Anbieter abrufen.
- **Gastprofil** (`gastprofil-und-import-client.md`): Content-Scripts legen NIE von sich aus einen Gast an, nur Popup und `repertoires.html` nach
  Zustimmung (Ausnahme: Ersatz nach 401 eines Gast-Tokens); kein automatisches Aufräumen, keine Limits; `rookhubGuest` nicht in `rookhubConfig` mischen.
- **Verbindung** (`rookhub-verbindung.md`): darf nie an einer Site hängen; neue direkte Aufrufe an RookHub im Worker über `rookhubFetch`, nicht `fetch`.
- **Neue Permission** (z. B. `downloads`) nur bewusst: sie löst in den Stores ein erneutes Review aus; PRIVACY und Store-Texte nachziehen.
- **Mit RookHub gespiegelt, nur gemeinsam ändern**: Wortliste `looksBanned` und die Endpunkt-Listen für `unexpected-response`.

## Doku-Wegweiser

Beschreibungen je Funktion samt Versionsgeschichte liegen in `docs/entwicklung/`. **Vor einer Änderung am Thema die Datei lesen, danach dort
nachtragen** — nicht hier; in diese Datei nur, was man bei jeder Arbeit wissen muss. In Klammern die Abschnittsnamen, auf die
Code-Kommentare mit „CLAUDE.md „…"" verweisen. `docs/` ist die Quelle von GitHub Pages: `entwicklung/` ist in `docs/_config.yml`
ausgenommen, andere neue Dateien in `docs/` werden veröffentlicht.

| Datei in `docs/entwicklung/` | Lesen, bevor du … |
|---|---|
| `architektur.md` | Dateien anlegst, verschiebst oder suchst, Manifest/Welten oder das Message-Protokoll `rookhub-fetch` änderst, eine Lib erweiterst („Extension-Architektur") |
| `repertoire-pruefung.md` | an ♟-Prüfung, Markierung, Leerzustand, `repertoires.html`, `rcAutoUseForExtension`, lokalem Modus oder einer neuen Plattform arbeitest („Site-Adapter", „IndexedDB-Layout", „Leerzustand der Prüfung") |
| `partien-speichern.md` | 📋/💾, Partie-Ids, Kopfdaten, TCN-Züge, die Knöpfe in Partienlisten oder die Sharebar änderst („Partie kopieren / speichern", „Partien-Übersicht", „Sharebar") |
| `rookhub-verbindung.md` | Verbinden, Erneuern, Trennen, Tokens oder die Standard-Adressen anfasst („RookHub-Integration", „Ein-Klick-Verbindung", „Token-Lebenszyklus", „Verbinden optional") |
| `gastprofil-und-import-client.md` | `lib/rookhub-client.js`, Gastprofil, Download, Wiederholungen oder Teil-Uploads änderst („Gastprofil", „Große Kurse in Teilen") |
| `chessable-kurs-holen.md` | „Kurs holen", Mitschnitt, Live-Anhängen, Fehlerkarten oder die Fortschritts-Zähler auf chessable.com änderst („Eigenheiten" (Kurs holen)) |
| `chessable-werkzeuge.md` | Token-Auslese, FEN-Knöpfe, Zen, Remember line, Trainingszeit, getReview-Linien oder Sitzungszüge änderst („Zen auf dem Handy", „Chessable-FEN-Tools") |
| `chessiverse.md` | den Import von chessiverse.com änderst |
| `chesscom-kurse.md` | den Import von chess.com-Kursen oder `runCrawl` änderst |
| `chessly.md` | den Import von old.chessly.com oder chessly.com (auch Nicht-Eröffnungskurse, Quizze) änderst |
| `videos-sichern.md` | an „Videos sichern" arbeitest (enthält die Store-Checkliste); Ablauf im Einzelnen in `docs/video-archiv.md` |
| `einfuehrung-abschied.md` | Willkommensseite, „Erste Schritte", Update-Hinweise, `rcInstallId` oder die Abschiedsseite änderst |
| `veroeffentlichung.md` | taggst, an `.github/workflows/` arbeitest, web-ext aktualisierst oder ein Store-Job rot ist |

## Oberflächensprache (v1.42.0+)

Popup und In-Page-Panel sprechen **en/de/hr**. Einzige Quelle ist `extension/lib/i18n.js`
(`RC_MESSAGES[lang][key]`), von Hand gepflegt.

- **Sprachwahl**: `chrome.storage.local['rcLang']`.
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

## Lokales Testen

- **Chrome**: `chrome://extensions/` → „Entwicklermodus" → „Entpackt laden" → `extension/`
- **Firefox**: `about:debugging#/runtime/this-firefox` → „Temporäres Add-on" → `extension/manifest.json`
- **Empfohlen**: `web-ext run` (Auto-Reload). Voraussetzung: `npm ci` im Repo-Wurzelverzeichnis (web-ext in der Version aus `package-lock.json`, dieselbe wie in der CI; Aufruf aus `extension/` als `../node_modules/.bin/web-ext`) oder `npm install -g web-ext`.

## Sicherheit (v1.19.1+ — nicht zurückbauen)

Security-Review-Härtungen. Beim Ändern der betroffenen Stellen bitte bewusst beibehalten:

- **RookHub-Token NIE ins seiten-lesbare IndexedDB.** Content-Scripts teilen die IndexedDB des Page-Origins (chess.com/lichess) → dort abgelegte Secrets sind für Host-/XSS-Skripte lesbar. Der Token liegt daher extension-privat in `chrome.storage.local` (Key `rookhubConfig`); `loadRookhubConfig()` liest Adresse und Token nur dort. Einstellungen werden nie aus dem Speicher der besuchten Seite übernommen; ein alter Eintrag `rookhub/config` wird nur gelöscht (`forgetPageConfig`, `test/seitenspeicher-config.test.js`). Nicht wieder einbauen. Aus der IndexedDB der Seite kommen nur Repertoire-Daten für den lokalen Vergleich (Ordner-Handle, Stellungen). Content-Scripts schreiben `rookhubConfig` nicht (`saveRookhubConfig()` ist mit v1.68.2 entfallen).
- **MAIN↔isoliert postMessage-Bridge** (`chessable-fen.js` ↔ `chessable-activity.js`): Empfänger prüfen `e.source === window` **UND** `e.origin === location.origin`. Rest-Risiko (same-origin Page-Skript könnte Bridge-Messages fälschen) ist bewusst akzeptiert — der Token bleibt aus dem Page-Kontext heraus, Impact wäre nur Daten-Injection, kein Token-Diebstahl. Ein Handshake-Nonce hilft hier nicht robust (MAIN-World ist page-beobachtbar).
- **Background-Egress** (`background.js`): nur `type:'rookhub-fetch'` von `sender.id === chrome.runtime.id`, Ziel-Origin MUSS = `rookhubConfig.url`-Origin (oder die Standard-Instanz; ein Gastprofil öffnet kein weiteres Ziel, s. „Gastprofil"; einzige Ausnahme: `probe: true` prüft beim „Token von Hand speichern" eine noch nicht eingetragene Adresse — nur GET und nur von einer Seite der Erweiterung, nie aus einem Content-Script), **HTTPS-only** (http nur für `localhost`/`127.0.0.1`), `credentials:'omit'`. Kein offener Proxy.
- **Ein-Klick-Verbindung** (`background.js` `pairAttempt`): das RookHub-JWT wird nur nach ausdrücklichem Nutzer-Klick, nur aus einem Tab mit passender Ziel-Origin gelesen, nie gespeichert und nur für den `POST /api/profile/tokens` und den Widerruf des Vorgänger-Tokens derselben Instanz verwendet. Persistiert werden ausschliesslich der zurueckgegebene `rkh_`-Token und seine Id — extension-privat wie bisher. Der Token wird im Popup (Extension-Origin) eingegeben, nicht mehr im Seiten-DOM.
- **Seiten-Panel ohne URL-/Token-Felder** (v1.68.2): das In-Page-Panel (chess.com/lichess, „Ordner / PGN auf der Seite…") hängt im DOM der Seite. Bis v1.68.1 hatte es noch URL, Token und „Verbinden": ein Seiten-Skript konnte dort eine eigene Adresse eintragen und den Knopf klicken — bei leerem Token-Feld nahm der Handler den gespeicherten `rkh_`-Token, schrieb `rookhubConfig` um (damit folgte auch die Egress-Allowlist) und schickte den Token per Bearer an die fremde Adresse. Das Panel behält nur Ordner, PGN, Sprache und „Aktualisieren" (liest die gespeicherte Config, nie das DOM). `test/rookhub-token-panel.test.js` hält das fest — URL/Token/Verbinden nicht zurück ins Panel holen.
- **Manifest `host_permissions`**: `https://*/*` + `http://localhost|127.0.0.1` (kein `http://*/*` — verhindert Klartext-Token-Egress + reduziert Store-Review-Reibung).
- **Packaging**: `web-ext-config.cjs` `ignoreFiles` hält Dev-/CI-Skripte (`*.mjs` CWS-OAuth-Helfer, `*.ps1`) und `web-ext-artifacts/**` aus dem ausgelieferten Paket.

## Submission

- **Chrome Web Store**: 5 USD Lifetime-Fee, `web-ext build` → ZIP upload, Privacy-Policy-URL (`PRIVACY.md` auf GitHub Pages hosten), Screenshots 1280×800. Review 1–3 Tage.
- **Firefox AMO**: kostenlos, `web-ext sign` für AMO-Signatur + Listing. Review meist <24h.
- **Datenschutzerklärung**: Quelle ist `PRIVACY.md`; `docs/privacy.md` (GitHub Pages, die im Store verlinkte URL) ist derselbe Inhalt mit Jekyll-Kopf. `test/privacy-policy.test.js` hält beide gleich und prüft gegen den Code: jedes Manifest-Recht, die `host_permissions` wortgleich, jeder RookHub-Endpunkt aus dem Code (und keiner, den es nicht mehr gibt) und die voreingestellte Instanz auch im Store-Text (`STORE-LISTING.md`). Neuer Endpunkt oder neues Recht → Erklärung nachziehen, beide Dateien. Den Store-Text in den Dashboards von Hand nachführen.
- **Tag = Einreichung**: ein Tag `v*.*.*` reicht über `release.yml` bei AMO und im Chrome Web Store ein; er muss `v` + `version` aus dem Manifest
  sein, und `npm test` muss grün sein. Im Chrome Web Store ist nur EINE Version gleichzeitig im Review. Ein roter Store-Job wird mit „Re-run failed
  jobs" nachgereicht. Ablauf: `docs/entwicklung/veroeffentlichung.md`.
