# Einführung und Abschiedsseite

Willkommensseite, „Erste Schritte", Hinweis für Updater, Installations-Kennung, `setUninstallURL`.

Ausgelagert aus `CLAUDE.md` (Regeln, Grenzen und Sicherheit stehen dort). Versionsangaben ohne Zusatz meinen RepCheck.

## Einführung für neue Nutzer (v1.59.0, Extension-only)

- **Willkommensseite** `welcome.html` + `welcome.js` (in der Extension, kein Netzabruf): `background.js` öffnet sie bei `runtime.onInstalled` mit `reason: 'install'` genau einmal; danach erreichbar über Popup → „Einstellungen" → „Einführung öffnen" (auch aus der Checkliste). Bis v1.80.x drei Schritte (seit v1.81.0 nur noch 2 und 3, Verbinden optional am Ende — s. `rookhub-verbindung.md` „Verbinden optional"), jeder mit Aktion: (1) verbinden — dieselbe Ein-Klick-Verbindung (`rookhub-pair`) wie im Popup, Zustand live über `storage.onChanged`; (2) was RepCheck wo tut — chess.com/lichess (Prüfung, 💾 und Knopf je Partiezeile, Kopfdaten auf lichess-Übertragungen), chessable.com, chess.com-Kurse (Kurs holen + Mitschnitt), chessiverse.com (Kurs holen), RookHub; seit v1.77.1 mit den Kursquellen von v1.76.0/v1.77.0; (3) Chessable-Buttons ankreuzen — derselbe Speicher `chessableButtons`. `#usage`/`#buttons` springen direkt zum Abschnitt.
- **„Erste Schritte" im Popup**: nur bei `rcOnboarding === 'active'` (setzt der Install-Handler — Bestandsnutzer sehen sie nie) und bis alles erledigt oder weggeklickt ist (`'dismissed'`). Erledigt = Token in `rookhubConfig` · `rcCourseFetched` (setzt `chessable-activity.js` nach jedem erfolgreichen Import: Kurs holen, Mitschnitt, Live) · `chessableButtons` je gespeichert.
- **Hinweis für Updater**: `onInstalled` mit `reason: 'update'` und `previousVersion` < 1.59.0 setzt `rcButtonsNotice: 'pending'` → Hinweis im Popup UND einmal als Banner auf der Trainingsseite (`isTrainingPage`: `/practice`, `/learn`, `/variation` — genau dort fehlen die Buttons; bis 1.74.0 nur `/practice`). „OK", „Buttons auswählen" oder jede gespeicherte Button-Auswahl setzen `'done'`. Content-Scripts öffnen die Willkommensseite über `{type:'rc-open-welcome'}` am Worker (Absender-Prüfung wie beim Fetch-Proxy).
- Die Entscheidungen sind rein und getestet (`versionLess`/`onboardingPlan` in background.js, `onboardingState` in popup-settings.js → `test/onboarding.test.js`); die Button-Schlüssel stehen in popup-settings.js UND welcome.js, der Test hält sie gleich und prüft, dass jeder benutzte Text-Schlüssel existiert.
- **Bis v1.80.x — seit v1.81.0 entfallen**: **Ohne RookHub-Verbindung** (kein Token in `rookhubConfig`) zeigte `chessable-activity.js` bei JEDEM Laden einer chessable.com-Seite die Karte „RepCheck ist noch nicht mit RookHub verbunden" — ohne Token kann die Extension dort fast nichts. „Später" gilt nur für diese Seite, „Jetzt verbinden" öffnet die Willkommensseite bei `#connect`; ein Verbinden in einem anderen Tab räumt die Karte live weg. Solange sie gilt, wartet der Update-Hinweis. Alle Karten (Verbinden, Zustimmung zu getReview, Update-Hinweis) stapeln sich in EINEM Halter `#repcheck-banners` unten links (`bannerHost`/`bannerCard`) statt einzeln fixiert übereinander zu liegen.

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
