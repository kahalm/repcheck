// chessable-activity.js-Teil (Zerlegung Z36): die Import-Wege zu RookHub (ingest, ingest/chunk, ingest/live ueber den
// gemeinsamen RookHub-Client), „Mitschnitt importieren", das laufende Live-Anhaengen beim Durchklicken und die
// Popup-Bruecke: Popup ↔ Content-Script per chrome.runtime.onMessage {type:'rc-import', action} — state, setTarget,
// crawl, cancel, importCaptured, refreshProgress (Nachrichtenformat unveraendert).
//
// Zustand: Ziel (importTarget/targetChosenFor), Status, Live-Puffer gehoeren hierher; crawling/crawlStartedAt/
// cancelRequested (Kurs holen) und progressBid/progressStruct/importedOids (Fortschritt) laufen ueber S.
// Seiteneffekt nur in installPopupBruecke().
// Laden: Manifest content_scripts (chessable.com, isolierte Welt), VOR chessable-activity.js → self.RepCheckActivity.bridge
(function () {
  'use strict';

  // Wie chessable-activity.js: laeuft die isolierte Welt in diesem Tab schon (das Popup laedt die Manifest-Liste nach),
  // nichts neu anlegen.
  if (window.__repcheckChessableActivity) return;

  // Aus chessable-activity.js und den anderen Teilen (init).
  let S, t, rookhubRequest, readConfig, cap, currentCourseId, pageCourseId, bestCourseName, capturedChapters, capturedLineCount;
  let markImported, ensureProgress, crawlAndImport;

  const Crawl = self.RepCheckCrawl || null;

  // Live-Anhängen ist immer aktiv (kein Schalter mehr): beim Durchklicken erfasste Linien werden
  // laufend an RookHub angehängt. Es gibt keinen Grund, das abzuschalten — der frühere Opt-in-
  // Toggle (rookhubChessableAutoImport) ist entfernt.
  const autoImport = true;
  let autoImportTimer = null;

  // Für die „Erste Schritte"-Checkliste im Popup: ein erfolgreicher Import hakt „Kurs geholt" ab.
  function markCourseFetched() {
    try { chrome.storage.local.set({ rcCourseFetched: true }); } catch (e) {}
  }

  // ---- Ingest an RookHub (Egress über Background-Worker, CORS-frei; Token bleibt hier) ----
  async function ingest(bid, chapters, target, courseName) {
    return rookhubRequest('/api/extension/chessable/ingest', { bid, target, courseName, chapters });
  }

  // Ein Kapitel-Chunk an den kapitelweisen Ingest (bounded pro Request). RookHub ≥ 0.484.0 importiert jeden
  // Chunk SOFORT; final=true schließt den Import-Eintrag ab (Status, Benachrichtigung).
  // extra: beim finalen Chunk eines vollständig geholten Kurses { courseJson, complete }; bei einem Abbruch
  // { aborted: true } (schließt den Eintrag als abgebrochen, die schon importierten Kapitel bleiben).
  async function ingestChunk(sessionId, bid, target, courseName, chapter, final, extra) {
    const res = await rookhubRequest('/api/extension/chessable/ingest/chunk',
      Object.assign({ sessionId, bid, target, courseName, chapter, final }, extra || {}));
    markImported(bid, chapter ? [chapter] : []);
    return res;
  }

  // V1: nur den passiven Mitschnitt importieren (kein aktives Holen).
  async function importCaptured(target) {
    const bid = cap.bid || currentCourseId();
    const chapters = capturedChapters();
    if (!bid || !chapters.length) { setStatus(t('import.nothingCaptured')); return; }
    try {
      setStatus(t('import.importingCapture'));
      // Erste Portion über /ingest (Import-Eintrag + Benachrichtigung, legt das Ziel bei Bedarf an), den Rest
      // anhängen — ein großer Mitschnitt in EINER Anfrage bekam am Proxy 413.
      const parts = Crawl.splitIngestChapters(chapters);
      const courseName = bestCourseName(bid);
      if (parts.length > 1) setStatus(t('import.importingCapturePart', { part: 1, parts: parts.length }));
      const res = await ingest(bid, parts[0], target, courseName);
      let imported = (res && res.imported) || 0;
      for (let i = 1; i < parts.length; i++) {
        setStatus(t('import.importingCapturePart', { part: i + 1, parts: parts.length }));
        const more = await ingestLive(bid, target, courseName, parts[i]);
        imported += (more && more.imported) || 0;
      }
      markCourseFetched();
      // Alles Mitgeschnittene ist angekommen: das Live-Anhängen hat davon nichts mehr offen und beginnt unbelastet.
      for (const ch of chapters) for (const oid of ch.lineOids || []) sentOids.add(String(oid));
      resetLive();
      if (cap.bid === bid) self.RepCheckActivity.videoCount.saveList(bid, cap.courseText, cap.lists, courseName);
      setStatus(t(target === 'book' ? 'import.doneImportedPuzzles' : 'import.doneImportedLines', { count: imported }));
      ensureProgress(true);
    } catch (err) { setStatus(t('import.error', { error: (err && err.message) || err })); }
  }

  // Live-Append (V1 „beim Durchklicken"): jede NEU erfasste Linie wird kurz gebündelt SOFORT ans
  // Repertoire angehängt (POST .../ingest/live), statt am Ende alles auf einmal zu senden. sentOids
  // verhindert Doppel-Sends in dieser Sitzung; der Server dedupliziert zusätzlich per Zugtext.
  const sentOids = new Set();
  let liveFlushing = false;

  // Fehler beim Live-Anhängen (Einzelheiten: docs/entwicklung/chessable-kurs-holen.md). Drei Fälle:
  //  • 401, 403, nicht verbunden, Erweiterung neu geladen: Halt, bis sich die Verbindung ändert (bei 403 auch Ziel/Kurs).
  //  • 400, 413: RookHub nimmt die Portion nicht an. Sie wird sofort halbiert, bis die schuldige Linie allein steht; nur
  //    die geht nicht erneut raus.
  //  • sonst: neuer Versuch mit wachsender Pause; nach LIVE_MAX_FAILURES Läufen in Folge ohne Erfolg erst mit einer neuen
  //    Linie. Was oft scheitert, geht zuletzt raus und in immer kleineren Portionen, damit es die übrigen nicht aufhält.
  // 502–504 und Netzfehler wiederholt schon der RookHub-Client je Anfrage; hier zählt erst sein Endergebnis.
  const LIVE_DELAY_MS = 1500;
  const LIVE_RETRY_BASE_MS = 5000;
  const LIVE_RETRY_MAX_MS = 15 * 60 * 1000;
  const LIVE_MAX_FAILURES = 10;
  const LIVE_MAX_SPLITS = 30;     // abgelehnte Anfragen (400, 413) je Lauf; der Rest folgt nach der Pause
  const LIVE_STOP_AFTER = 2;      // so viele andere Fehler hintereinander beenden den Lauf
  const LIVE_SPLIT_AFTER = 3;     // ab so vielen Fehlern wird eine Linie in kleineren Portionen geschickt
  const LIVE_SOLO_MAX = 3;        // allein so oft gescheitert, während RookHub anderes annahm → nicht angenommen
  let liveFailures = 0;
  let liveNotBefore = 0;
  let liveHalt = null;            // { bid, status } — angehalten
  let liveSig = null;             // Verbindung, mit der zuletzt etwas scheiterte
  const rejectedOids = new Set(); // von RookHub nicht angenommene Linien
  let rejectedReason = '';
  const strikes = new Map();      // oid → { fails, max: höchstens so viele Linien je Portion, solo }

  function reject(oid, reason) { rejectedOids.add(oid); rejectedReason = reason; strikes.delete(oid); }
  function forgetRejected() { rejectedOids.clear(); rejectedReason = ''; strikes.clear(); }

  // Fehlerstand vergessen und Offenes gleich wieder einplanen.
  function resetLive() {
    clearTimeout(autoImportTimer); autoImportTimer = null;
    liveFailures = 0; liveNotBefore = 0; liveHalt = null;
    forgetRejected();
    if (hasUnsentLine()) scheduleAutoImport();
  }
  async function connectionSig() {
    let c = null;
    try { c = await readConfig(); } catch (e) { /* Speicher nicht lesbar: wie nicht verbunden */ }
    return c && c.token ? c.url + '|' + c.token : '';
  }
  // chrome.storage: Verbindung oder Gastprofil geändert. Dieselbe Verbindung neu gespeichert zählt nicht.
  async function connectionChanged() {
    if (!liveHalt && !liveFailures && !rejectedOids.size) return;
    if ((await connectionSig()) === liveSig) return;
    resetLive();
  }
  // Ein anderes Ziel ist eine neue Eingabe: Abgelehntes darf noch einmal raus, ein 403 gilt nicht mehr.
  function setImportTarget(target) {
    if (target === importTarget) return;
    importTarget = target;
    if (!rejectedOids.size && !strikes.size && !(liveHalt && liveHalt.status === 403)) return;
    forgetRejected();
    if (liveHalt && liveHalt.status === 403) liveHalt = null;
    if (hasUnsentLine()) scheduleAutoImport();
  }
  function liveHalted() {
    if (liveHalt && liveHalt.status === 403 && String(liveHalt.bid) !== String(cap.bid || currentCourseId())) liveHalt = null;
    return !!liveHalt;
  }
  function rejectedNote() {
    return rejectedOids.size ? t('import.liveRejected', { count: rejectedOids.size, error: rejectedReason }) : '';
  }
  function setLiveStatus(txt) { setStatus([txt, rejectedNote()].filter(Boolean).join(' ')); }

  const errorText = (err) => (err && err.message) || String(err);
  function needsUser(err) {
    return !!err && (err.status === 401 || err.status === 403 || err.notConnected || err.consentDenied || err.contextInvalidated);
  }

  // Ein Lauf ist gescheitert (ganz oder teilweise): anhalten oder den nächsten Versuch später ansetzen.
  async function liveFailed(err, bid, sigBefore) {
    const error = errorText(err);
    liveSig = await connectionSig();
    // Wurde die Verbindung während der Anfrage gewechselt, galt die Antwort noch der alten → normaler neuer Versuch.
    if (needsUser(err) && liveSig === sigBefore) {
      liveHalt = { bid, status: err.status || 0 };
      setLiveStatus(t('import.livePaused', { error }));
      return;
    }
    liveFailures++;
    const wait = Math.min(LIVE_RETRY_MAX_MS, LIVE_RETRY_BASE_MS * Math.pow(2, liveFailures - 1));
    liveNotBefore = Date.now() + wait;
    setLiveStatus(liveFailures < LIVE_MAX_FAILURES
      ? t('import.liveRetry', { error, seconds: Math.round(wait / 1000) }) : t('import.liveStopped', { error }));
  }

  function hasUnsentLine() {
    for (const oid of Object.keys(cap.games)) {
      if (sentOids.has(oid) || rejectedOids.has(oid)) continue;
      const lid = cap.oidToLid[oid];
      if (lid && cap.lists[lid]) return true;
    }
    return false;
  }

  function scheduleAutoImport() {
    if (autoImportTimer || liveFlushing || liveHalted()) return;   // nach einem laufenden Versuch plant flushLive selbst
    autoImportTimer = setTimeout(() => { autoImportTimer = null; flushLive(); }, Math.max(LIVE_DELAY_MS, liveNotBefore - Date.now()));
  }

  async function ingestLive(bid, target, courseName, chapters) {
    const res = await rookhubRequest('/api/extension/chessable/ingest/live', { bid, target, courseName, chapters });
    markImported(bid, chapters);
    return res;
  }

  // Anhängen in Portionen (Crawl.splitIngestChapters): eine einzelne Anfrage je Import lief am Proxy in 413, siehe
  // lib/chessable-crawl.js. Liefert die Summe der neu angehängten Linien; scheitert eine Portion, bleiben die davor
  // angehängten stehen (ein erneuter Versuch überspringt sie serverseitig über die oid).
  async function ingestLiveInParts(bid, target, courseName, chapters, onPart) {
    const parts = Crawl.splitIngestChapters(chapters);
    let imported = 0, linked = 0;
    for (let i = 0; i < parts.length; i++) {
      if (onPart) onPart(i + 1, parts.length);
      const res = await ingestLive(bid, target, courseName, parts[i]);
      imported += (res && res.imported) || 0;
      linked += (res && res.linked) || 0;   // RookHub ≥ 0.478.7; ältere liefern das Feld nicht → 0
    }
    return { imported, linked, parts: parts.length };
  }

  // Linien ({ oid, lid, list, game, nr }) → Kapitel für RookHub, in der Reihenfolge des Mitschnitts.
  function liveChapters(items) {
    const byLid = new Map();
    for (const it of items.slice().sort((a, b) => a.nr - b.nr)) {
      if (!byLid.has(it.lid)) byLid.set(it.lid, { chapterJson: it.list, lines: [], lineOids: [] });
      const ch = byLid.get(it.lid);
      ch.lines.push(it.game); ch.lineOids.push(it.oid);
    }
    return [...byLid.values()];
  }

  // Portionen eines Laufs: Unbelastetes zuerst und gemeinsam; mehrfach Gescheitertes danach, höchstens `max` Linien je
  // Portion. Je Portion gilt zusätzlich der Deckel aus Crawl.splitIngestChapters.
  function livePortions(items) {
    const strike = (it) => strikes.get(it.oid) || { fails: 0 };
    const groups = [];
    let last = null;
    for (const it of items.slice().sort((a, b) => strike(a).fails - strike(b).fails)) {
      const max = strike(it).fails >= LIVE_SPLIT_AFTER ? strike(it).max : Infinity;
      if (!last || last.max !== max || last.items.length >= max) groups.push(last = { max, items: [] });
      last.items.push(it);
    }
    const byOid = new Map(items.map(it => [it.oid, it]));
    return groups.flatMap(g => Crawl.splitIngestChapters(liveChapters(g.items)))
      .map(part => part.flatMap(ch => ch.lineOids).map(oid => byOid.get(oid)));
  }

  // Ein Lauf über alle offenen Linien. Liefert { imported, done: angehängte oids, error: Grund, warum etwas offen blieb }.
  async function sendLive(bid, target, courseName, items) {
    const queue = livePortions(items);
    const done = new Set();
    const solo = [];
    let imported = 0, splits = 0, inRow = 0, error = null;
    while (queue.length && importTarget === target) {   // anderes Ziel gewählt: der nächste Lauf nimmt es
      const part = queue.shift();
      try {
        const res = await ingestLive(bid, target, courseName, liveChapters(part));
        imported += (res && res.imported) || 0;
        part.forEach(it => { done.add(it.oid); strikes.delete(it.oid); });
        inRow = 0;
      } catch (err) {
        if (needsUser(err)) { error = err; break; }
        if (err && (err.status === 400 || err.status === 413)) {
          if (importTarget !== target) break;           // die Ablehnung galt dem alten Ziel
          inRow = 0;
          const half = Math.ceil(part.length / 2);
          if (part.length === 1) reject(part[0].oid, errorText(err));
          else queue.unshift(part.slice(0, half), part.slice(half));
          if (++splits >= LIVE_MAX_SPLITS && queue.length) { error = err; break; }
          continue;
        }
        error = err;
        for (const it of part) {
          const s = strikes.get(it.oid) || { fails: 0, max: Infinity, solo: 0 };
          s.fails++;
          if (s.fails >= LIVE_SPLIT_AFTER) s.max = Math.ceil(part.length / 2);
          strikes.set(it.oid, s);
        }
        if (part.length === 1) solo.push({ oid: part[0].oid, reason: errorText(err) });
        if (++inRow >= LIVE_STOP_AFTER) break;
      }
    }
    // Allein gescheitert, obwohl RookHub im selben Lauf anderes annahm: es liegt an der Linie.
    if (done.size) {
      for (const { oid, reason } of solo) {
        const s = strikes.get(oid);
        if (s && ++s.solo >= LIVE_SOLO_MAX) reject(oid, reason);
      }
    }
    return { imported, done, error };
  }

  async function flushLive() {
    if (liveFlushing || !Crawl) return;
    const bid = cap.bid || currentCourseId();
    if (!bid) return;
    // Nur Linien, deren getList (Kapitel-Kontext) schon bekannt ist.
    const items = [];
    for (const oid of Object.keys(cap.games)) {
      if (sentOids.has(oid) || rejectedOids.has(oid)) continue;
      const lid = cap.oidToLid[oid];
      if (!lid || !cap.lists[lid]) continue;
      items.push({ oid, lid, list: cap.lists[lid], game: cap.games[oid], nr: items.length });
    }
    if (!items.length) return;
    liveFlushing = true;
    items.forEach(it => sentOids.add(it.oid));   // optimistisch; was nicht ankommt, wird zurückgenommen
    let res = { imported: 0, done: new Set(), error: null };
    try {
      const sigBefore = await connectionSig();
      const rejectedBefore = rejectedOids.size;
      res = await sendLive(bid, importTarget, bestCourseName(bid), items);
      items.forEach(it => { if (!res.done.has(it.oid)) sentOids.delete(it.oid); });
      if (rejectedOids.size > rejectedBefore) liveSig = sigBefore;
      if (res.done.size) {
        markCourseFetched();
        liveFailures = 0; liveNotBefore = 0;
      }
      if (res.error && items.some(it => !res.done.has(it.oid) && !rejectedOids.has(it.oid))) await liveFailed(res.error, bid, sigBefore);
      else {
        liveFailures = 0; liveNotBefore = 0;
        setLiveStatus(res.done.size ? t('import.liveAppended', { count: res.imported, sent: sentOids.size }) : '');
      }
      if (res.done.size) ensureProgress(true);   // Overlay live nachziehen
    } catch (err) {
      items.forEach(it => { if (!res.done.has(it.oid)) sentOids.delete(it.oid); });
      await liveFailed(err, bid, '');
    } finally {
      liveFlushing = false;
      // Während des Laufs kam Neues, oder etwas ist noch offen (Pause: liveNotBefore).
      if (autoImport && liveFailures < LIVE_MAX_FAILURES && hasUnsentLine()) scheduleAutoImport();
    }
  }

  // ---- Zustand + Popup-Bridge (das UI liegt jetzt im Extension-Popup) ----
  // Das früher eingeblendete On-Page-Panel (links unten) ist entfernt; das Popup fragt den
  // Zustand per chrome.tabs.sendMessage ab und löst Crawl / Mitschnitt-Import / Live-Toggle /
  // Ziel-Umschaltung aus. Die In-Page-Marker (✓/○ an Chessables Linien) bleiben (annotateDom).
  let importTarget = 'repertoire';   // vom Popup gesetzt (repertoire|book)
  // Hat der Nutzer das Ziel fuer diesen Kurs selbst gewaehlt? Dann gewinnt seine Wahl gegen die erkannte Kursart.
  let targetChosenFor = null;

  // Ziel aus Chessables Kursart (getCourse `type`, siehe Crawl.targetForCourseType) — nur solange der Nutzer
  // fuer diesen Kurs nichts anderes gewaehlt hat.
  function suggestedTarget() {
    return S.progressStruct && Crawl ? Crawl.targetForCourseType(S.progressStruct.type) : null;
  }
  // `bid` ausdrücklich: beim ersten Laden ist progressBid noch nicht gesetzt — und „null" gegen „null" verglichen hieß
  // „der Nutzer hat für diesen Kurs gewählt". Ergebnis in 1.70.0: die Erkennung stand im Popup, das Ziel blieb auf
  // Repertoire (gemeldet 07.10.2026 an einem Taktikkurs).
  function applySuggestedTarget(bid) {
    const s = suggestedTarget();
    if (s && (targetChosenFor == null || String(targetChosenFor) !== String(bid))) setImportTarget(s);
  }
  let lastStatus = '';

  // Parameter bewusst `txt`, nicht `t` — `t` ist der Übersetzer-Wrapper (sonst verdeckt).
  function setStatus(txt) { lastStatus = txt || ''; }

  // Kurs-/Kapitel-Fortschritt fürs Popup (null, solange keine Struktur da).
  function progressSummary() {
    if (!Crawl || !S.progressStruct) return null;
    const c = Crawl.progressCounts(S.progressStruct.chapters, S.importedOids);
    if (!c.total) return null;
    return { done: c.done, total: c.total, pct: Math.round((c.done / c.total) * 100), perChapter: c.perChapter };
  }

  function importState() {
    const bid = pageCourseId();   // Startseite: kein Kurs, „Kurs holen" bleibt gesperrt
    return {
      onCourse: !!bid,
      bid: bid || null,
      courseName: bid ? bestCourseName(bid) : null,
      captured: capturedLineCount(),
      autoImport,
      crawling: S.crawling,
      crawlStartedAt: S.crawlStartedAt,
      target: importTarget,
      // Erkannte Kursart (opening/tactics/endgame/strategy) und das Ziel, das daraus folgt — fuers Popup.
      courseType: (S.progressStruct && String(S.progressBid) === String(bid) && S.progressStruct.type) || null,
      suggestedTarget: String(S.progressBid) === String(bid) ? suggestedTarget() : null,
      status: lastStatus,
      progress: progressSummary(),
    };
  }

  function installPopupBruecke() {
    // Popup → Content-Script. `state` antwortet synchron mit dem Momentzustand; die Aktionen
    // stoßen an und der Fortschritt wird über wiederholtes `state`-Polling im Popup sichtbar.
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || msg.type !== 'rc-import') return;
      switch (msg.action) {
        case 'state':
          ensureProgress(false);            // opportunistisch frisch halten
          sendResponse(importState());
          break;
        case 'setTarget':
          if (msg.target === 'book' || msg.target === 'repertoire') { setImportTarget(msg.target); targetChosenFor = pageCourseId(); }
          sendResponse(importState());
          break;
        case 'crawl':
          if (msg.target === 'book' || msg.target === 'repertoire') setImportTarget(msg.target);
          crawlAndImport(importTarget);
          sendResponse({ started: true });
          break;
        case 'cancel':
          if (S.crawling) { S.cancelRequested = true; setStatus(t('import.abortRequested')); }
          sendResponse(importState());
          break;
        case 'importCaptured':
          if (msg.target === 'book' || msg.target === 'repertoire') setImportTarget(msg.target);
          importCaptured(importTarget);
          sendResponse({ started: true });
          break;
        case 'refreshProgress':
          ensureProgress(true, true);
          sendResponse({ ok: true });
          break;
        default:
          sendResponse(null);
      }
    });
  }

  // ─── Export ──────────────────────────────────────────────────────────
  (self.RepCheckActivity = self.RepCheckActivity || {}).bridge = {
    init(deps) {
      ({ S, t, rookhubRequest, readConfig, cap, currentCourseId, pageCourseId, bestCourseName, capturedChapters, capturedLineCount } = deps);
      ({ markImported, ensureProgress, crawlAndImport } = deps);
    },
    autoImport, markCourseFetched, ingest, ingestChunk, importCaptured, hasUnsentLine, scheduleAutoImport,
    ingestLive, ingestLiveInParts, flushLive, connectionChanged, suggestedTarget, applySuggestedTarget, setStatus, progressSummary,
    importState, installPopupBruecke,
  };
})();
