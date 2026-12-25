# Repertoire-Prüfung auf chess.com und lichess

♟-Prüfung, Leerzustand, Seite `repertoires.html`, Site-Adapter, Endpunkte und IndexedDB.

Ausgelagert aus `CLAUDE.md` (Regeln, Grenzen und Sicherheit stehen dort). Versionsangaben ohne Zusatz meinen RepCheck.

## Eigenheiten (Prüfung und Knöpfe)

- **⚙-Status/Settings-Banner** — das ⚙ ist entfernt; Einstellungen laufen über das Popup („Einstellungen" → `openSettings` → `togglePanel`), das Prüf-Ergebnis bleibt über `highlightDeviation` direkt in der Zugliste markiert. **Scheitert die ♟-Prüfung** (keine Züge, RookHub-Fehler inkl. 401 ohne lokales Set, weder Token/Gast noch lokales Repertoire), zeigt der ♟-Knopf ✗ und den übersetzten Grund im `title`, nach 3 s wieder ♟ (`flagCheckFailed`, v1.68.8 — wie 💾). Bis v1.68.7 liefen diese Fälle in `showBanner`, das seit v1.14.0 ein No-op war: der Klick endete stumm. `showBanner` ist entfernt. **Ausnahme seit v1.85.0**: antwortet RookHub mit dem Leerzustand (kein markiertes Repertoire, s. „Leerzustand der Prüfung"), gibt es statt des ✗ die bleibende Karte `#repcheck-norep-card` (ein lokales Set geht weiter vor). Test: `test/check-feedback.test.js`.
- **Button-Styling** — seit v1.14.0 KEINE site-spezifischen Farben mehr; chess.com nutzt dasselbe dezente Dark/Light-Styling wie Lichess (die `[data-site="chesscom"]`-CSS-Overrides sind raus).

## Site-Adapter (v1.5.0+)

`extension/lib/site-adapters.js` (bis v1.73.1 in `content.js`) hat ein `ADAPTERS`-Objekt mit einem Eintrag pro unterstützter Plattform (`chesscom`, `lichess`). Jeder Adapter exportiert:
- `test(host)` — entscheidet, ob er für `location.hostname` zuständig ist
- `isReviewPage()` — Site-spezifischer URL/DOM-Check für die Analyse-Seite
- `getMoveListEl()` — liefert das Container-Element der Zugliste
- `getMoveNodes(root)` — alle Hauptlinien-Knoten (Lichess nutzt `:scope > move`, um Varianten auszublenden)
- `extractSan(node)` — extrahiert SAN aus einem Knoten; bei Lichess inkl. Mapping `♔♕♖♗♘ → KQRBN` für Figurinen-Notation
- `findBannerContainer()` — wohin das Repertoire-Banner injiziert wird

Neue Plattform hinzufügen = neuen Adapter-Eintrag in `lib/site-adapters.js`. Restlogik bleibt unverändert.

## Prüfung über RookHub

### Verhalten
- **Pro Review-Page** ein `POST /api/extension/analyze-game` mit `{ moves, kind, refresh, source?, white?, black? }`. Antwort: `{ deviation, gaps, inRepertoire, fenBeforeDeviation, repertoireFileCount, illegalMoveAt, code?, reason? }`. Der Move-Cache (`lastGameMovesKey`) verhindert Redundanz-Requests, wenn sich die Zugliste nicht aendert. Wechselt die Seite waehrend der Pruefung die Partie (`stillSameGame`: die geprueften Zuege sind nicht mehr der Anfang der Zugliste), wird das Ergebnis verworfen — keine Markierung, kein ✗, keine Karte.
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
  - Key `config` → entfallen; ein alter Eintrag wird nur gelöscht (`forgetPageConfig` in `content/store.js`). Adresse und Token
    kommen nur aus `chrome.storage.local` (`rookhubConfig`)
  - Key `cache` → `{ pgnTexts: string[], savedAt: number, count: number }`

## Leerzustand der Prüfung + „Gäste dürfen alles" + Einstellung (v1.85.0, braucht RookHub ≥ 1.179.0)

Anlass 20.12.2026: 27 externe Konten hatten RepCheck verbunden, nur 5 ein Repertoire mit `UseForExtension`. Neue Nutzer
verbanden, die Prüfung fand nichts (✗ für 3 s), nach ~5 min waren sie weg.

- **Einstellung** `rcAutoUseForExtension` (Popup → Einstellungen → „Repertoire-Prüfung", Checkbox `#auto-use-ext`,
  popup-repertoires.js). Fehlender Schlüssel = true, nur ein gespeichertes `false` schaltet ab
  (`readAutoUseForExtension`). Jeder Kurs-Import schickt den Wert beim SENDEN gelesen als `useForExtension` mit:
  `client.courseImport` (alle vier Kurs-Welten, bei Teil-Uploads in JEDEM Teil — `withUseForExtension` vor dem Zerlegen) und
  `rookhubRequest` in chessable-activity.js (ingest, ingest/chunk je Chunk, ingest/live). Der Server markiert nur ein dabei NEU
  angelegtes Eröffnungs-Repertoire; ältere ignorieren das Feld.
- **Gäste dürfen alles**: s. `gastprofil-und-import-client.md` („Zwei Speicher", „Wer nimmt den Gast"). Sichtbarkeit von 💾 und Zeilenknopf folgt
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
