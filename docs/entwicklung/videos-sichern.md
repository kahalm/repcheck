# Videos sichern: Überblick und Versionsgeschichte

Bedienung, Ablauf und Protokoll im Einzelnen: `docs/video-archiv.md`.

Ausgelagert aus `CLAUDE.md` (Regeln, Grenzen und Sicherheit stehen dort). Versionsangaben ohne Zusatz meinen RepCheck.

## Videos sichern (v1.87.0, braucht RookHub ≥ 1.178.0)

Wunsch 20.12.2026: Kursvideos von chessly.com (2.0 + old.chessly.com) und chessable.com über den Browser (Vimeo-HLS) an
RookHub. Ausführlich: `docs/video-archiv.md`. Kurz:

- **Dateien**: Hintergrund `video-archiv.js` (Chrome: `importScripts` in background.js; Firefox: `background.scripts`,
  vor background.js), Leiste `video-archiv-page.js` (eigener `content_scripts`-Eintrag NACH den übrigen Welten von
  chessly/old.chessly/chessable, nutzt deren `RepCheckI18n`/`RepCheckActivity`), Popup `popup-video.js` + `#video-box`,
  reine Helfer `lib/vimeo-hls.js`, `lib/video-pacing.js` (Bremse nach Spielzeit × Tempo, 15 s Vorlauf), `lib/video-queue.js`,
  `lib/video-sources.js`, `lib/video-status.js`. Tests `test/video-archiv.test.js`, `test/video-archiv-page.test.js`.
- **Nur mit Fähigkeit**: Leiste und Popup-Abschnitt nur, wenn `{type:'rc-video', action:'available'}` `true`
  liefert — Token in `rookhubConfig` ODER (seit v1.87.1) Gast derselben Instanz (`rookhubGuest`, Auflösung im Worker wie
  `readImportConfig`, eigene Kopie der Standard-Adresse in video-archiv.js) UND `POST /api/extension/videos/known` mit leerer Liste antwortet
  2xx. 404/405 (RookHub zu alt), 503 `videos_not_configured`, 401 → aus (30 min gemerkt), Netz → aus (2 min), ja → 6 h;
  Speicher `rcVideoAvailable` = `{ who: url|Token-Ende, available, reason, until }`. Die Leiste fragt neu bei Änderung
  von `rookhubConfig`/`rookhubGuest`. Kein Versions-Endpunkt nötig. Weder Token noch Gast → Popup zeigt den Abschnitt auf
  Kursseiten mit Hinweis `video.popup.guest`; der Klick holt über `ensureImportAccess` die Einmal-Zustimmung und legt den Gast an
  (Content-Scripts legen nie einen an). Umzug der Gast-Videos ins Konto macht der Server bei `guest/merge`.
- **Schon auf RookHub → sofort übernehmen** (Wunsch 20.12.: wie bei Repertoires): vor dem Download `GET videos/lookup`;
  `mine` → überspringen, `available` → erstes Teil der Video-Spur laden, SHA-256 → `POST videos/claim` (Metadaten wie beim
  Upload + `proof { firstSegmentSha256, firstSegmentBytes, durationSec }`), sonst/bei jedem Fehler normaler Download. Serverseite
  baut RookHub (Auftrag `~/claude/chessiverse-mitschnitt/AUFTRAG-VIDEO-TEILEN.md`); ohne den Endpunkt 404 → normaler Weg.
- **Kein automatisches Sichern** (seit v1.88.4, Wunsch des Users 20.12.2026; v1.87.0–1.88.1 Opt-in, 1.88.2/1.88.3 Standard an):
  Schalter `rcVideoAuto`, Player-Abo (postMessage) und Auto-Schranke sind entfernt, ein alter gespeicherter Wert wird ignoriert.
  Gesichert wird nur per Klick („Video sichern“/„Kapitelvideo sichern“, „Alle Videos des Kurses sichern“). Grund: die beim
  Anschauen geladenen Teile lassen sich nicht nutzen, die Erweiterung lädt ohnehin selbst.
- **v1.88.3**: (1) Chessable-Abschnitte ohne echte Zeitmarken (alle `videoStart` gleich, z. B. 0) gehen OHNE `startSec`
  hinaus (RookHub ≥ 1.18x zeigt sie ohne Zeit, älteres RookHub wie bisher 0:00); fehlendes `endSec` = Start des nächsten
  Abschnitts. (2) Von Hand erneut gesichert, aber schon im eigenen Konto (`known` bzw. lookup `mine`) → `POST videos/claim`
  OHNE Nachweis mit den Metadaten; RookHub frischt damit Titel/Abschnitte des eigenen Videos auf. (3) Leiste: Ergebnis des
  letzten Klicks („Letzter Klick: …“, `video.queued`) getrennt vom Live-Stand („Warteschlange jetzt: N“). (4) Lauf-Ende
  verliert kein gleichzeitig eingereihtes Video mehr (`again`, frisch gelesener Stand); `state` weckt einen liegengebliebenen Lauf.
- **v1.88.4**: Chessable-Kursübersicht markiert Kapitel, deren Video schon im Konto liegt, mit „🎬 ✓“ (`.rc-video-saved` in
  `.progressVisuals` der `a.levelBox`, Tooltip `video.savedBadge`): `GET /api/extension/videos/course?source=&courseId=`
  (RookHub ≥ 1.185.0, älter → nichts) über den Hintergrund (`action: 'course'`), je Kurs höchstens jede Minute bzw. nach
  einem fertigen Video. Chessly-Lektionslisten noch nicht (DOM der Listen nicht vermessen).
- **v1.88.5 (Popup-Umbau, Entwurf des Users 20.12.2026)**: die schwebende Leiste auf den Kursseiten ist entfallen,
  `video-archiv-page.js` sucht nur noch auf Zuruf des Popups (`rc-video-page` info/saveOne/saveAll) und markiert die
  Chessable-Kursübersicht. Popup: Karte fürs laufende Video (Balken, „11 % · 176 MB · 1080p“, Restzeit, Pause/Abbrechen),
  Live-Zeile „Warteschlange: N · gesichert: M“, „Meine Videos ↗“ (`/my-videos`, nur mit Konto). Neue Worker-Aktion
  `pause` (behält laufendes Video samt Upload-Kennung, `stopReason: 'paused'`, weiter mit `resume`).
  Pause und Abbrechen wirken sofort, auch während einer Anfrage oder einer Wartezeit: jede Anfrage des Laufs geht über `abruf`
  (AbortController), `halteAn` bricht die laufenden ab (Fehlercode `cancelled`, keine Wiederholung). „Fortsetzen", bevor der Lauf
  steht, nimmt das Anhalten zurück. Ohne Antwort endet jede Anfrage nach `FETCH_TIMEOUT_MS` (5 min; Meldung, Aufräumen und
  Fähigkeits-Abfrage 30 s), danach höchstens ein zweiter Versuch.
  Sonst im Popup: ⚙ oben rechts, Chessable-Token nur noch als „Chessable-Token ✓“ in der Statuszeile (Kopieren in den
  Einstellungen), Prüfen als großer Knopf, Repertoires eingeklappt (`rcRepOpen`, „K doppelt“, gleiche Titel inkl.
  „Titel (2)“ als „×n“, Link zur RookHub-Repertoire-Seite, nichts wird gelöscht), Import-Ziel als Segment-Umschalter,
  Erster Start ohne Konto/Gast: Karte „Loslegen – ohne Konto“ (`#start-card`, Gast-Zustimmung über `ensureImportAccess`),
  Gast: blaue Zeile „Gastprofil · ohne Konto“ + „Konto verbinden“, Hinweis `.guest-note` in den Import-Boxen.
- **v1.90.0**: Kurskacheln der Chessable-**Startseite** zeigen hinter dem Linien-Stand die Videos: „✓ 60/60 · 🎬 1/5“
  (`chessable-activity/video-count.js`, gezeichnet in `progress-overlay.js` `paintHomeCard`). Gesichert = EINE Anfrage je
  Startseiten-Besuch, `GET /api/extension/videos/courses?source=chessable` (RookHub ≥ 1.188.0; älter → 404 → nur Linien-Stand).
  Gesamtzahl: Chessable nennt sie je Kurs nicht (nur `getList` je Kapitel verrät das Kapitelvideo). Darum NIE eigens abrufen,
  sondern je Kapitel merken, was ohnehin vorbeikommt (Mitschnitt, Kurs holen, „Ganzer Kurs“; `courseVideos` in
  `chrome.storage.local`); bekannt ist sie erst, wenn alle Kapitel gesehen wurden. Unbekannt → „🎬 1“, 0 gesichert + unbekannt
  bzw. bekannt 0 Videos → nichts, bekannt + 0 gesichert → „🎬 0/5“. Kurse ohne Linien auf RookHub zeigen nur die Videozahl.
- **v1.92.0 Video-Liste je Kurs** (braucht RookHub ≥ 1.190.0, älter → 404 → alles wie vorher; Einzelheiten in `docs/video-archiv.md`):
  „Kurs holen“/Mitschnitt schicken die dabei gesehenen Video-Angaben über den Hintergrund (`courseListSave` → `PUT videos/course-list`),
  „Ganzer Kurs“ liest sie (`courseListGet`) und fragt den Anbieter nur nach dem, was fehlt. **Für die Liste nie zusätzlich beim Anbieter
  abrufen.** Chessables `getCourse` nennt je Kapitel `videoProviderId` und `vTotal` (Dauer, auf Minuten aufgerundet: nur Anzeige — für den Upload
  zählt Vimeos Angabe). „Kurs neu einlesen“ (`readAgain`) übergeht die Liste. Nummern hängen am Zugang des Kontos (Kurs 19145:
  erst Kurzfassungen, später andere Nummern) → `looksLikeClip` löst EIN getCourse zum Nachsehen aus. Vimeo 404/410 an der Config →
  Fehlercode `video_gone`: kein „erneut“, kein Wiedereinreihen außer nach „Kurs neu einlesen“; der Pausier-Schutz zählt ihn weiter mit.
- **Fehlgeschlagene erneut** (`retry`/`retryOne`): die Einträge bleiben samt Upload-Stand (`resume`) in der Fehlerliste, bis
  `enqueue` sie eingereiht hat; entfernt wird dort auch, was RookHub schon kennt oder was schon wartet. Scheitert das Einreihen
  (RookHub nicht erreichbar, Token ungültig), steht der Grund im Popup (`vdErneut`). Auch ein von der Seite neu eingereihtes
  Video nimmt den Stand seines Fehlgeschlagenen mit.
- **v1.93.0 Tempo** (Wunsch 21.12.2026): Auswahl 0,5x–2x im Popup, Vorgabe 1x. Obergrenze NUR in `MAX_SPEED` (lib/video-pacing.js),
  jeder Lesezugriff über `normalizeSpeed` — nicht anheben, kein freies Feld. 429 → zurück auf 1x mit Hinweis (`speedReset`).
- **Rechte**: neu `declarativeNetRequestWithHostAccess` (Sitzungsregel Id 9417 nur für `tabIds: [-1]` und
  vimeo.com/vimeocdn.com/akamaized.net, setzt Referer/Origin der Kursseite, nach dem Lauf entfernt). Keine neuen
  `host_permissions` (`https://*/*` deckt Vimeo), keine neuen `content_scripts.matches`.
- **Store-Checkliste bei diesem Feature** (bei jeder Änderung daran durchgehen): PRIVACY.md + docs/privacy.md (Abschnitt
  „Videos sichern", Speicher-Zeile, Rechte-Liste, „Weitere Server … außer Vimeo"), STORE-LISTING.md (Feature-Zeile und
  „Permission justifications" — die Texte im CWS-Dashboard unter „Privacy practices" von Hand einsetzen, bei AMO in die
  Review-Notizen), `test/privacy-policy.test.js` grün. Das neue Recht löst in Chrome beim Update KEINE Warnung aus
  (`…WithHostAccess` hat keinen eigenen Warntext), aber ein gründlicheres Review.
