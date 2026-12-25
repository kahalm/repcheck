# Verbindung zu RookHub

Setup, Ein-Klick-Verbindung, Token-Lebenszyklus, zwei Adressen der Standard-Instanz.

Ausgelagert aus `CLAUDE.md` (Regeln, Grenzen und Sicherheit stehen dort). Versionsangaben ohne Zusatz meinen RepCheck.

## RookHub-Integration (v1.3.0+, server-seitige Analyse seit v1.6.0)

Die Extension kann das Repertoire wahlweise aus einem **lokalen Ordner** (File System Access API / File Input) ODER aus einer **RookHub-Instanz** laden. Bei RookHub bleibt das Repertoire-PGN seit v1.6.0 auf dem Server — der Client schickt die SAN-Zugliste der aktuellen Partie, der Server liefert ply-weise Annotationen zurueck.

### Setup (Extension, ab v1.55.0)
Popup → **„Einstellungen"** (geht auf JEDEM Tab, auch auf chessable.com oder einem leeren Tab)
→ **„🔗 Mit RookHub verbinden"**. Der Background-Worker öffnet dazu einen RookHub-Tab
(offenen wiederverwendend, sonst unsichtbar im Hintergrund), wartet ggf. auf die Anmeldung und legt
sich den `rkh_`-Token über `POST /api/profile/tokens` selbst an — kein Copy&Paste. Details unter
„Ein-Klick-Verbindung". Rückfall für Selbsthoster/Sonderfälle: „Token von Hand eintragen" im selben
Aufklapper (URL + `rkh_…` aus **Profil → Extension-Tokens**). „Speichern" prüft zuerst und schreibt `rookhubConfig`
erst nach einer erfolgreichen Antwort; bis dahin gilt die bisherige Verbindung weiter, auch wenn das Popup mittendrin zugeht.
Die Prüfung (`checkRookhubConnection`) schickt `probe: true`: nur damit, nur als GET und nur von einer Seite der Erweiterung
lässt der Worker eine noch nicht eingetragene Origin durch (https bzw. localhost bleibt Pflicht). Tests:
`test/popup-connection-save.test.js`, `test/fetch-proxy.test.js`.

**Warum das so wichtig ist**: bis v1.54.x gab es die Eingabe NUR im seiten-injizierten Panel, und
das lebt nur auf chess.com/lichess. Wer die Extension für Chessable installiert hatte, musste erst
chess.com aufrufen, um sie überhaupt verbinden zu können. Die Verbindung darf deshalb nie wieder an
einer Site hängen — `test/rookhub-connect.test.js` hält das fest.

### Ein-Klick-Verbindung (nur Extension, v1.55.0+)
Ablauf in `background.js` (`pairStart` → `pairAttempt`), Zustand in `chrome.storage.local`
(`rookhubPairing`), Bedien-Oberfläche im Popup (`#rookhub-conn`):
1. Popup schickt `{type:'rookhub-pair', url}`; die URL wird normalisiert (Schema ergänzt, Slash weg,
   Klartext-HTTP nur für localhost) und steht nur in `rookhubPairing.url`. `rookhubConfig` bleibt bis zum Erfolg, wie es ist:
   ein abgebrochenes Verbinden mit einer anderen Adresse trennt nichts. Der Ablauf braucht den Proxy nicht (eigene
   Aufrufe des Workers). Läuft er noch, zeigt das Adressfeld beim Öffnen des Popups diese Adresse.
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
(Unabhängig davon ersetzt `sendAuthed` einen Gast mit 401 schon beim Laden, s. `gastprofil-und-import-client.md`.)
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
  Widerruf, ist das Verbinden trotzdem erfolgreich. `pairStart` fasst die gespeicherte Verbindung nicht an.
- **Deckel**: 400 „Maximum of N tokens" → Fehlercode `tooManyTokens` → `popup.conn.errTooMany` (Popup und
  Willkommensseite), mit Verweis auf „Tokens in RookHub verwalten".
- **„Trennen"** (`revokeOwnToken` in popup-connection.js, über `lib/rookhub-client.js`): `DELETE /api/extension/token/self`
  (RookHub widerruft genau den aufrufenden Token), erst danach wird die Config überschrieben (die Egress-Allowlist
  hängt an ihr). 2xx oder 401 → „Nicht verbunden"; 404 (ältere RookHub-Version), Netz- oder Worker-Fehler → nur
  lokal getrennt, `popup.conn.forgetLocalOnly` sagt, dass der Token im Profil gelöscht werden muss.
  **Deploy-Reihenfolge**: RookHub mit dem Endpunkt vor dem Store-Release; gegen eine ältere Instanz bleibt es beim
  lokalen Trennen.
- Test: `test/token-lifecycle.test.js` (Worker als Ganzes in einer vm, „Trennen" mit dem echten Client).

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
