// Content-Script (ISOLIERTE Welt) auf chessly.com (Chessly 2.0, mit Abo, v1.81.0): Kurse nach RookHub — derselbe Weg wie
// old.chessly.com (chessly-activity.js), dieselbe RookHub-Quelle 'chessly'. Keine eigene Leiste auf der Seite; das Popup
// (popup-chessly.js) fragt den Zustand per {type:'rc-chessly2', action:'state'|'crawl'|'crawlAll'|'stop'|'importCaptured'} ab
// ('crawlAll' mit resume: true setzt einen abgebrochenen Lauf fort, v1.81.1).
//
// Drei Wege:
//   - „Mitschnitt importieren": die Studies, die die Seite beim Durchklicken selbst geladen hat (chessly2-capture.js in der
//     MAIN-World reicht moves/comments/tree herüber) — kein einziger zusätzlicher Abruf bei Chessly.
//   - „Kurs holen": Zugang (Abo?) → Kursstruktur (/tree) → je fehlender Study moves + comments, mit denselben Schutzregeln wie
//     bei Chessable/chess.com/old.chessly (runCrawl aus lib/chesscom-course.js): zufällige Pause vor JEDEM Abruf (crawlDelay),
//     Backoff 6/12/24/30 s bei 429/5xx, Abbruch bei jeder unerwarteten Antwort samt Meldung an RookHub und Hinweis
//     (rcChesslyCrawlAlert), nur fehlende Studies (der Stand in RookHub wird vorher gelesen), unterwegs sichern, Stopp-Knopf.
//   - „Alle Kurse holen": dasselbe nacheinander für jeden Kurs des Kursverzeichnisses (/openings/courses); Kurse, die schon
//     vollständig in RookHub liegen, kosten nur den /tree-Abruf.
// Nicht-Eröffnungskurse (/non-opening-courses/<kurs>, v1.82.0): eigene API /beta/legacy/… — Struktur = Kapitel + Lektionsliste
// je Kapitel, Inhalt je Study/Drill/Quiz-Lektion EIN Abruf /legacy/courses/lessons/<id> (Videos nie). Sie landen in RookHub als
// KURS (course-import mit target 'course'), nicht als Repertoire; „Alle Kurse holen" nimmt das Verzeichnis /legacy/courses dazu.
// Angemeldet wird nur mit dem Session-Cookie der Seite (credentials: 'include'), Ziel nur cag.chessly.com/beta. NUR GET: nie
// /progress/… (Drill-/Video-/Review-Fortschritt), nie tiles/<id>/claim; kein Klick auf der Seite (auch nicht aufs Cookie-Banner).
(function () {
  'use strict';

  if (window.__repcheckChessly2) return;
  window.__repcheckChessly2 = true;

  const L2 = self.RepCheckChessly2;
  const Cc = self.RepCheckChesscomCourse;
  const Crawl = self.RepCheckCrawl;
  const ALERT_KEY = 'rcChesslyCrawlAlert';
  const ALERT_ID = 'repcheck-chessly-crawl-alert';
  const DISCORD_URL = 'https://discord.gg/wczc4BJtMf';
  const MAX_CAPTURED = 1000;

  let rcLang = 'en';
  function t(key, params) {
    const i18n = self.RepCheckI18n;
    if (!i18n || typeof i18n.translate !== 'function') return key;
    return i18n.translate(rcLang, key, params);
  }
  try {
    chrome.storage.local.get(['rcLang'], (r) => {
      const i18n = self.RepCheckI18n;
      rcLang = (i18n && typeof i18n.resolveLang === 'function') ? i18n.resolveLang(r && r.rcLang, navigator.languages) : 'en';
    });
  } catch (e) { /* bleibt en */ }

  const Rookhub = self.RepCheckRookhub ? self.RepCheckRookhub.create({
    t, chrome: typeof chrome !== 'undefined' ? chrome : undefined, auth: 'import',
    // RookHub startet neu (Deploy): Lauf wartet und sagt das, statt mit „invalid json" abzubrechen (v1.83.0).
    onRetry: ({ seconds, attempt, max, status }) => { try { S.status = t('rookhub.retrying', { seconds, attempt, max, status: status || '–' }); } catch (e) { /* Anzeige */ } },
  }) : null;

  // Pause zwischen zwei Abrufen: dieselbe Einstellung wie bei Chessable (nur nach oben verstellbar), live nachgeführt.
  let crawlDelay = Crawl ? Crawl.normalizeCrawlDelay(null) : { minMs: 2500, maxMs: 3500 };
  try {
    chrome.storage.local.get('crawlDelay', (r) => { if (Crawl) crawlDelay = Crawl.normalizeCrawlDelay(r && r.crawlDelay); });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === 'local' && ch.crawlDelay && Crawl) crawlDelay = Crawl.normalizeCrawlDelay(ch.crawlDelay.newValue);
    });
  } catch (e) { /* Standard */ }
  function pauseMs() { return Crawl ? Crawl.pickCrawlDelayMs(crawlDelay) : 2500 + Math.floor(Math.random() * 1001); }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const S = {
    busy: false, stop: false, status: '', ok: null, progress: '', mode: null,
    subscribed: null,       // Abo laut /users/current/access (mitgeschnitten oder eigener Abruf)
    catalog: null,          // [{ id, name }] aus dem Kursverzeichnis
    lcatalog: null,         // [{ id, name, tags, legacy }] aus dem Verzeichnis der Nicht-Eröffnungskurse (v1.82.0)
    legacy: new Set(),      // Kurs-Ids der Nicht-Eröffnungskurse
    tags: new Map(),        // Kurs-Id → Tags (Nicht-Eröffnungskurse: Middlegame/Endgame/…)
    lChapters: new Map(),   // Kurs-Id → [{ id, name, order }] (Nicht-Eröffnungskurse)
    lLessons: new Map(),    // Kapitel-Id → [{ id, name, type }]
    names: new Map(),       // Kurs-Id → Name
    trees: new Map(),       // Kurs-Id → parseTree
    captured: new Map(),    // Study-Id → { moves?, comments? } (Texte aus dem Mitschnitt)
    abrufe: 0,              // echte Abrufe bei Chessly im laufenden Lauf (vor jedem außer dem ersten: Pause)
  };

  function currentRef() { return L2 ? L2.courseRefFromPath(location.pathname) : null; }
  function currentCourseId() { const r = currentRef(); return r ? r.id : null; }
  function istLegacy(cid) { return S.legacy.has(cid); }
  { const r = currentRef(); if (r && r.legacy) S.legacy.add(r.id); }

  function merkeKatalog(list) {
    if (!list) return;
    S.catalog = list;
    for (const c of list) if (c.name) S.names.set(c.id, c.name);
  }

  function merkeLegacyKatalog(list) {
    if (!list) return;
    S.lcatalog = list;
    for (const c of list) { S.legacy.add(c.id); S.tags.set(c.id, c.tags || []); if (c.name) S.names.set(c.id, c.name); }
  }

  // Kursstruktur eines Nicht-Eröffnungskurses aus Kapiteln + Lektionslisten (mitgeschnitten oder geholt).
  function legacyBaumAusStand(cid) {
    const chs = S.lChapters.get(cid);
    if (!chs) return null;
    const tr = L2.legacyTree(chs, S.lLessons);
    if (tr.complete) S.trees.set(cid, tr);
    return tr;
  }

  function capturedLesson(id) {
    const c = S.captured.get(id);
    return c && c.lesson != null ? c.lesson : null;
  }

  function capturedStudy(id) {
    const c = S.captured.get(id);
    return c && c.moves != null && c.comments != null ? c : null;
  }

  // ---- Mitschnitt aus der MAIN-World ----
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const d = e.data;
    if (!d || d.__repcheck !== 'chessly2-capture' || typeof d.body !== 'string' || !L2 || !Cc) return;
    const la = L2.classifyLegacyUrl(d.url);
    if (la) { legacyMitschnitt(la, d.body); return; }
    const art = L2.classifyUrl(d.url);
    if (!art) return;
    if (L2.checkResponse(art.kind, d.body, 200, Cc, Crawl)) return;
    if (art.kind === 'access') S.subscribed = L2.parseAccess(d.body);
    else if (art.kind === 'catalog') merkeKatalog(L2.parseCatalog(d.body));
    else if (art.kind === 'course') { const m = L2.parseCourseMeta(d.body); if (m && m.name) S.names.set(m.id, m.name); }
    else if (art.kind === 'tree') { const tr = L2.parseTree(d.body); if (tr) S.trees.set(art.courseId, tr); }
    else if (art.kind === 'moves' || art.kind === 'comments') {
      const alt = S.captured.get(art.studyId) || {};
      S.captured.delete(art.studyId);
      S.captured.set(art.studyId, Object.assign(alt, { [art.kind]: d.body }));
      while (S.captured.size > MAX_CAPTURED) S.captured.delete(S.captured.keys().next().value);
    }
  });

  function legacyMitschnitt(art, body) {
    if (L2.checkLegacyResponse(art.kind, body, 200, Cc, Crawl)) return;
    if (art.kind === 'legacyCatalog') merkeLegacyKatalog(L2.parseLegacyCatalog(body));
    else if (art.kind === 'legacyCourse') {
      const m = L2.parseLegacyCourse(body);
      if (m) { S.legacy.add(m.id); S.tags.set(m.id, m.tags); if (m.name) S.names.set(m.id, m.name); }
    } else if (art.kind === 'legacyChapters') { S.legacy.add(art.courseId); S.lChapters.set(art.courseId, L2.parseLegacyChapters(body)); }
    else if (art.kind === 'legacyLessons') S.lLessons.set(art.chapterId, L2.parseLegacyLessons(body));
    else if (art.kind === 'legacyLesson') {
      S.captured.delete(art.lessonId);
      S.captured.set(art.lessonId, { lesson: body });
      while (S.captured.size > MAX_CAPTURED) S.captured.delete(S.captured.keys().next().value);
    }
  }

  // ---- Abrufe bei Chessly (nur GET, nur mit dem Cookie der Seite, vor jedem außer dem ersten eine Pause) ----
  const pageFetch = (typeof content !== 'undefined' && content && typeof content.fetch === 'function') ? content.fetch.bind(content) : fetch;

  async function holen(url) {
    if (S.abrufe++ > 0) await sleep(pauseMs());
    const res = await pageFetch(url, { method: 'GET', credentials: 'include', headers: { accept: 'application/json' } });
    let text = '';
    try { text = await res.text(); } catch (e) { text = ''; }
    return { status: res.status, text, retryAfter: res.headers.get('retry-after'), cfMitigated: res.headers.get('cf-mitigated') };
  }

  // Ein einzelner Strukturabruf (Zugang, Verzeichnis, Kurs, /tree) mit Backoff bei 429/5xx und Prüfung.
  async function holenGeprueft(kind, url) {
    let r = null;
    for (let attempt = 1; attempt <= Cc.MAX_ATTEMPTS; attempt++) {
      if (S.stop) return { stopped: true };
      r = await holen(url);
      if (!Cc.RETRYABLE.includes(Number(r.status)) || attempt === Cc.MAX_ATTEMPTS || Cc.looksLikeChallenge(r.text, r.cfMitigated)) break;
      const ra = Cc.retryAfterMs(r.retryAfter);
      const wait = (ra != null ? ra : Math.min(30000, 3000 * Math.pow(2, attempt))) + Math.floor(Math.random() * 400);
      S.status = t('clImport.throttled', { status: r.status, seconds: Math.round(wait / 1000), attempt, max: Cc.MAX_ATTEMPTS - 1 });
      await sleep(wait);
    }
    const legacy = /^legacy/.test(kind);
    const bad = legacy ? L2.checkLegacyResponse(kind, r.text, r.status, Cc, Crawl, r.cfMitigated)
      : L2.checkResponse(kind, r.text, r.status, Cc, Crawl, r.cfMitigated);
    if (bad) {
      if (bad.reason === 'auth') return { auth: true };
      return { unexpected: Object.assign({ endpoint: (legacy ? L2.LEGACY_ENDPOINTS : L2.ENDPOINTS)[kind], variationId: null }, bad) };
    }
    return { text: r.text };
  }

  async function ladeZugang() {
    if (S.subscribed != null) return {};
    const r = await holenGeprueft('access', L2.accessUrl());
    if (r.text) S.subscribed = L2.parseAccess(r.text);
    return r;
  }

  async function ladeKatalog() {
    if (S.catalog) return {};
    const r = await holenGeprueft('catalog', L2.catalogUrl());
    if (r.text) merkeKatalog(L2.parseCatalog(r.text));
    return r;
  }

  async function ladeLegacyKatalog() {
    if (S.lcatalog) return {};
    const r = await holenGeprueft('legacyCatalog', L2.legacyCatalogUrl());
    if (r.text) merkeLegacyKatalog(L2.parseLegacyCatalog(r.text));
    return r;
  }

  // Struktur eines Nicht-Eröffnungskurses: Kapitel, dann die Lektionsliste jedes Kapitels (Mitgeschnittenes wird nicht neu geholt).
  async function ladeLegacyBaum(cid) {
    if (!S.lChapters.get(cid)) {
      const r = await holenGeprueft('legacyChapters', L2.legacyChaptersUrl(cid));
      if (!r.text) return r;
      S.lChapters.set(cid, L2.parseLegacyChapters(r.text));
    }
    for (const ch of S.lChapters.get(cid)) {
      if (S.lLessons.get(ch.id)) continue;
      S.status = t('clImport2.readingChapters', { done: S.lChapters.get(cid).indexOf(ch) + 1, total: S.lChapters.get(cid).length });
      const r = await holenGeprueft('legacyLessons', L2.legacyLessonsUrl(ch.id));
      if (!r.text) return r;
      S.lLessons.set(ch.id, L2.parseLegacyLessons(r.text));
    }
    legacyBaumAusStand(cid);
    return {};
  }

  async function ladeBaum(cid) {
    const r = await holenGeprueft('tree', L2.treeUrl(cid));
    if (r.text) S.trees.set(cid, L2.parseTree(r.text));
    return r;
  }

  async function ladeName(cid) {
    if (istLegacy(cid)) {
      if (S.names.has(cid) && S.tags.has(cid)) return {};
      const r = await holenGeprueft('legacyCourse', L2.legacyCourseUrl(cid));
      if (r.text) { const m = L2.parseLegacyCourse(r.text); if (m) { S.tags.set(cid, m.tags); if (m.name) S.names.set(cid, m.name); } }
      return r;
    }
    if (S.names.has(cid)) return {};
    const r = await holenGeprueft('course', L2.courseUrl(cid));
    if (r.text) { const m = L2.parseCourseMeta(r.text); if (m && m.name) S.names.set(cid, m.name); }
    return r;
  }

  // ---- RookHub ----
  function gespeichertesPgn(cid, bekannt) { return Rookhub.storedCoursePgn('chessly', cid, bekannt); }

  function kursName(cid) { return S.names.get(cid) || cid; }

  function zuPartien(text, study, cid) {
    if (istLegacy(cid)) {
      const res = L2.legacyLessonToGames(text, {
        courseName: kursName(cid), courseId: cid, chapterName: study.chapterName, pos: study.pos, model: study.model,
        Chess: typeof Chess !== 'undefined' ? Chess : undefined,
      });
      return res && res.games.length ? res : null;
    }
    let j = null;
    try { j = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { j = null; }
    if (!j) return null;
    const res = L2.studyToGames(j.moves, j.comments, {
      studyId: study.id, studyName: study.name, chapterName: study.chapterName, courseName: kursName(cid), courseId: cid,
      pos: study.pos, model: study.model, Chess: typeof Chess !== 'undefined' ? Chess : undefined,
    });
    return res && res.games.length ? res : null;
  }

  // Liefert { result, pgn }: die Antwort von RookHub und den gesendeten Stand.
  async function nachRookhub(cid, tree, basePgn, fresh) {
    const order = tree.studies.filter((s) => s.fetchable).map((s) => s.id);
    const merged = L2.mergeCoursePgn(basePgn, fresh.map((f) => ({ lessonId: f.lessonId, games: f.games })), order);
    // Nicht-Eröffnungskurse als KURS (RookHub legt einen Kurs an bzw. aktualisiert ihn), Eröffnungskurse wie bisher als Repertoire.
    const body = istLegacy(cid)
      ? { source: 'chessly', courseId: cid, courseName: kursName(cid), kind: L2.legacyKindOf(kursName(cid), S.tags.get(cid)), target: 'course', pgn: merged.pgn }
      : { source: 'chessly', courseId: cid, courseName: kursName(cid), kind: L2.kindOf(kursName(cid)), pgn: merged.pgn };
    const result = await Rookhub.courseImport(body, { onProgress: ({ part, parts }) => { S.status = t('import.sendingPart', { part, parts }); } });
    return { result, pgn: merged.pgn };
  }

  // ---- Unerwartete Antwort: Hinweis, Karte, Meldung ----
  function chesslyDetail(u) {
    const was = u.message || (u.reason === 'json' ? 'no JSON' : u.reason === 'shape' ? 'unexpected format' : u.reason === 'challenge' ? 'security check' : '');
    return u.endpoint + (u.variationId ? ' ' + u.variationId.slice(0, 8) : '') + (u.status !== 200 ? ' · HTTP ' + u.status : '') + (was ? ' · ' + was : '');
  }

  function chesslyKarte(h) {
    try {
      let card = document.getElementById(ALERT_ID);
      if (!card) {
        card = document.createElement('div');
        card.id = ALERT_ID;
        card.setAttribute('role', 'alert');
        card.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483646;max-width:360px;padding:10px 12px;'
          + 'background:#fff8e1;color:#5d4200;border-left:4px solid #e0a800;border-radius:6px;font:13px/1.4 system-ui,sans-serif;'
          + 'box-shadow:0 2px 10px rgba(0,0,0,.3);';
        document.body.appendChild(card);
      }
      const teile = [];
      const b = document.createElement('b'); b.textContent = t('clImport.alert.title'); teile.push(b);
      const absatz = (text) => { const d = document.createElement('div'); d.style.marginTop = '4px'; d.textContent = text; teile.push(d); };
      absatz(t('clImport.alert.body'));
      if (h.banned) absatz(t('clImport.alert.banned') + (h.adminNotified ? ' ' + t('import.unexpected.adminsNotified') : ''));
      if (h.saved) absatz(t('clImport2.alert.saved', { count: h.saved }));
      absatz(h.detail);
      const zeile = document.createElement('div');
      zeile.style.cssText = 'display:flex;gap:12px;justify-content:flex-end;margin-top:6px;';
      const a = document.createElement('a'); a.href = DISCORD_URL; a.target = '_blank'; a.rel = 'noopener'; a.textContent = t('import.unexpected.discord');
      const x = document.createElement('button'); x.type = 'button'; x.textContent = t('import.unexpected.dismiss');
      x.addEventListener('click', () => card.remove());
      zeile.append(a, x); teile.push(zeile);
      card.replaceChildren(...teile);
    } catch (e) { /* ohne Karte bleibt der Popup-Hinweis */ }
  }

  // Zugang und Verzeichnis gehören zu keinem Kurs; RookHub nimmt die Meldung nur mit einer Kurs-Kennung an.
  const OHNE_KURS = 'catalog';

  async function chesslyMelden(cid, name, u, saved) {
    const hinweis = {
      at: Date.now(), courseId: cid, courseName: name || null, detail: chesslyDetail(u),
      banned: !!u.banned, message: u.message || null, saved: saved || 0, adminNotified: false,
    };
    const merken = () => { try { chrome.storage.local.set({ [ALERT_KEY]: hinweis }); } catch (e) { /* egal */ } };
    S.ok = false;
    S.status = t('clImport.unexpected.status', { detail: hinweis.detail });
    merken();
    chesslyKarte(hinweis);
    let version = null;
    try { version = chrome.runtime.getManifest().version; } catch (e) { /* ohne */ }
    try {
      const res = await Rookhub.request('/api/extension/course-import/unexpected-response', {
        method: 'POST',
        body: {
          source: 'chessly', courseId: cid || OHNE_KURS, courseName: name ? String(name).slice(0, 300) : null,
          endpoint: u.endpoint, variationId: u.variationId || null, status: u.status, reason: u.reason,
          message: u.message, snippet: u.snippet, extensionVersion: version,
        },
      });
      if (res) {
        hinweis.banned = hinweis.banned || !!res.banned;
        hinweis.adminNotified = !!res.adminNotified;
        merken();
        if (document.getElementById(ALERT_ID)) chesslyKarte(hinweis);
      }
    } catch (e) { /* Meldung best effort */ }
  }

  function unvollstaendigText(count) { return count ? ' ' + t('import.partial', { count }) : ''; }

  function fertigText(r, name, n, legacy) {
    const p = { name: (r && r.name) || name, count: n };
    if (legacy && r && r.created) return t('clImport2.doneCourseCreated', p);
    if (legacy && r && !r.unchanged) return t('clImport2.doneCourseUpdated', p);
    if (r && r.created) return t('clImport2.doneCreated', p);
    if (r && r.unchanged) return t('clImport.doneUnchanged', p);
    return t('clImport2.doneUpdated', p);
  }

  // Video-Angaben des Kurses aus der schon gelesenen Struktur an RookHub (1.92.0, videos/course-list): welche Lektion ein Video
  // hat. Die Vimeo-Nummer nennt Chessly erst je Video (ein Abruf) — die holt „Ganzer Kurs" bei Bedarf; hier nur, was der
  // Mitschnitt schon kennt. Kein zusätzlicher Abruf, nicht abgewartet, Fehler egal.
  function sendeVideos(cid, tree) {
    try {
      const V = self.RepCheckVideoSources;
      const list = V && V.chesslyList(cid, S.names.get(cid), tree, (id) => { const l = capturedLesson(id); return l != null ? V.chesslyVideo(l) : null; });
      if (list) chrome.runtime.sendMessage({ type: 'rc-video', action: 'courseListSave', list }, () => { void chrome.runtime.lastError; });
    } catch (e) { /* nur Beiwerk */ }
  }

  // Ergebnis: { done, saved, result, upToDate, empty } | { unexpected, saved } | { auth } | { stopped, saved } | { error }
  async function einenKurs(cid, vorspann) {
    let basePgn = await gespeichertesPgn(cid);
    const legacy = istLegacy(cid);
    let tree = S.trees.get(cid);
    if (!tree) {
      const b = legacy ? await ladeLegacyBaum(cid) : await ladeBaum(cid);
      if (b.stopped) return { stopped: true, saved: 0 };
      if (b.auth || b.unexpected) return b;
      tree = S.trees.get(cid);
    }
    if (!S.names.has(cid) || (legacy && !S.tags.has(cid))) {
      const n = await ladeName(cid);
      if (n.stopped) return { stopped: true, saved: 0 };
      if (n.auth || n.unexpected) return n;
    }
    sendeVideos(cid, tree);
    // Nicht-Eröffnungskurse: Lektionen im alten Format (vor v1.83.0) gelten als nicht geholt → neu holen (Zugfolge, Quiz).
    const skip = legacy ? L2.legacyLessonIdsInPgn(basePgn) : L2.lessonIdsInPgn(basePgn);
    const studies = tree.studies.filter((s) => s.fetchable);
    const todo = studies.filter((s) => !skip.has(s.id));
    if (!studies.length) return { done: true, empty: true, saved: 0 };
    if (!todo.length) return { done: true, upToDate: true, saved: 0, total: studies.length };
    let gesichert = null, savedCount = 0;
    const texte = new Map();
    const teil = async (s, part, url) => {
      const key = s.id + '|' + part;
      if (texte.has(key)) return null;
      const cap = S.captured.get(s.id);   // auch eine halb mitgeschnittene Study spart ihren Teil
      if (cap && cap[part] != null) { texte.set(key, cap[part]); return null; }
      const r = await holen(url);
      if (L2.checkResponse(part, r.text, r.status, Cc, Crawl, r.cfMitigated)) return Object.assign(r, { part });
      texte.set(key, r.text);
      return null;
    };
    const res = await Cc.runCrawl({
      variations: studies, skipIds: skip, Crawl,
      endpoint: L2.ENDPOINTS.study,
      check: (r) => (r.part === 'legacyLesson'
        ? L2.checkLegacyResponse('legacyLesson', r.text, r.status, Cc, Crawl, r.cfMitigated)
        : L2.checkResponse(r.part || 'study', r.text, r.status, Cc, Crawl, r.cfMitigated)),
      pauseMs: () => 0,   // die Pause steckt in holen() — vor jedem echten Abruf, auch zwischen moves und comments
      fetchTraining: async (s) => {
        if (legacy) {
          // Nicht-Eröffnungskurs: EIN Abruf je Lektion (oder der Mitschnitt der Seite).
          const cap = capturedLesson(s.id);
          if (cap != null) return { status: 200, text: cap, part: 'legacyLesson' };
          const r = await holen(L2.legacyLessonUrl(s.id));
          return Object.assign(r, { part: 'legacyLesson' });
        }
        const a = await teil(s, 'moves', L2.movesUrl(s.id));
        if (a) return a;
        const b = await teil(s, 'comments', L2.commentsUrl(s.id));
        if (b) return b;
        const text = '{"moves":' + texte.get(s.id + '|moves') + ',"comments":' + texte.get(s.id + '|comments') + '}';
        // Die Einzelteile werden nicht mehr gebraucht (v1.81.1: nichts über die Study hinaus festhalten).
        texte.delete(s.id + '|moves'); texte.delete(s.id + '|comments');
        return { status: 200, text, part: 'study' };
      },
      toGame: (text, s) => zuPartien(text, s, cid),
      shouldStop: () => S.stop,
      // Nicht-Eröffnungskurse zählen Lektionen (Study, Drill, Quiz), nicht Studies (v1.83.0).
      onProgress: ({ done, total }) => { S.progress = (vorspann || '') + t(legacy ? 'clImport2.progressLessons' : 'clImport2.progress', { done, total }); S.status = ''; },
      onThrottle: ({ status, ms, attempt, max }) => { S.status = t('clImport.throttled', { status, seconds: Math.round(ms / 1000), attempt, max }); },
      save: async (games) => {
        S.status = t('ccImport.saving');
        basePgn = await gespeichertesPgn(cid, basePgn);   // was inzwischen ein anderer Tab gespeichert hat, bleibt erhalten
        const g = await nachRookhub(cid, tree, basePgn, games);
        gesichert = g.result; basePgn = g.pgn;
        savedCount = games.length;
      },
    });
    if (res.unexpected) return { unexpected: res.unexpected, saved: savedCount };
    if (res.error) return { error: res.error, saved: savedCount };
    if (res.auth) return { auth: true, saved: savedCount };
    if (res.stopped) return { stopped: true, saved: savedCount, partial: res.partial };
    return { done: true, saved: savedCount, partial: res.partial, result: gesichert, total: studies.length };
  }

  async function zugangPruefen() {
    const z = await ladeZugang();
    if (z.auth) throw Object.assign(new Error(t('clImport2.err.login')), { shown: true });
    if (z.unexpected) return z;
    if (S.subscribed === false) throw Object.assign(new Error(t('clImport2.err.noSub')), { shown: true });
    return {};
  }

  function abschluss(r, cid) {
    if (r.unexpected) return chesslyMelden(cid, kursName(cid), r.unexpected, r.saved);
    if (r.error) throw r.error;
    if (r.auth) { S.ok = false; S.status = t('clImport2.err.login') + (r.saved ? ' ' + t('clImport2.alert.saved', { count: r.saved }) : ''); return null; }
    return null;
  }

  // ---- Kurs holen ----
  async function kursHolen() {
    const cid = currentCourseId();
    if (!cid || S.busy || !L2 || !Cc) return;
    S.busy = true; S.stop = false; S.ok = null; S.progress = ''; S.mode = 'course'; S.abrufe = 0; S.status = t('clImport2.reading');
    try {
      if (!Rookhub) throw new Error(t('err.libMissing'));
      const z = await zugangPruefen();
      if (z.unexpected) { await chesslyMelden(cid, kursName(cid), z.unexpected, 0); return; }
      const r = await einenKurs(cid, '');
      if (r.unexpected || r.error || r.auth) { await abschluss(r, cid); return; }
      if (r.stopped) { S.ok = true; S.status = t('clImport2.stopped', { count: r.saved }) + unvollstaendigText(r.partial); return; }
      S.ok = true;
      if (r.empty) S.status = t('clImport2.err.noStudies');
      else if (r.upToDate) S.status = t('clImport2.nothingNew', { count: r.total });
      else S.status = fertigText(r.result, kursName(cid), r.saved, istLegacy(cid)) + unvollstaendigText(r.partial);
      if (r.saved) try { chrome.storage.local.set({ rcCourseFetched: true }); } catch (e) { /* nur Einführung */ }
    } catch (e) {
      S.ok = false;
      S.status = e && e.shown ? e.message : t('ccImport.err.failed', { error: (e && e.message) || String(e) });
    } finally {
      S.busy = false; S.stop = false;
    }
  }

  // ---- Alle Kurse holen ----
  // Laufstand für „Fortsetzen" (v1.81.1, lib: RUN_KEY/startRun/markRunDone). Best effort: ohne Speicher läuft alles wie vorher.
  function laufLesen() {
    return new Promise((resolve) => {
      try { chrome.storage.local.get(L2.RUN_KEY, (r) => resolve((r && r[L2.RUN_KEY]) || null)); } catch (e) { resolve(null); }
    });
  }
  // Schreiben ohne Warten: der Lauf hängt nie am Speicher (ein Kurs dauert ohnehin länger als ein set).
  function laufSchreiben(lauf) {
    try { chrome.storage.local.set({ [L2.RUN_KEY]: JSON.parse(JSON.stringify(lauf)) }); } catch (e) { /* best effort */ }
  }
  function laufLoeschen() {
    try { chrome.storage.local.remove(L2.RUN_KEY); } catch (e) { /* best effort */ }
  }

  // Speicher nach jedem Kurs freigeben (v1.81.1): die Kursstruktur eines fertigen Kurses wird nicht mehr gebraucht (außer für
  // den Kurs, auf dessen Seite der Tab steht — die zeigt das Popup an), der Mitschnitt seiner Studies ebenso.
  function kursFreigeben(cid, tree) {
    if (cid === currentCourseId()) return;
    S.trees.delete(cid);
    if (tree) for (const s of tree.studies) S.captured.delete(s.id);
    const chs = S.lChapters.get(cid);
    if (chs) { for (const ch of chs) S.lLessons.delete(ch.id); S.lChapters.delete(cid); }
  }

  async function alleHolen(opts) {
    if (S.busy || !L2 || !Cc) return;
    S.busy = true; S.stop = false; S.ok = null; S.progress = ''; S.mode = 'all'; S.abrufe = 0; S.status = t('clImport2.reading');
    const z = { neu: 0, aktuell: 0, leer: 0, studies: 0, uebersprungen: 0, unvollstaendig: 0 };
    const resume = !!(opts && opts.resume);
    try {
      if (!Rookhub) throw new Error(t('err.libMissing'));
      const zg = await zugangPruefen();
      if (zg.unexpected) { await chesslyMelden(null, null, zg.unexpected, 0); return; }
      for (const lade of [ladeKatalog, ladeLegacyKatalog]) {
        const k = await lade();
        if (k.stopped) { S.ok = true; S.status = t('clImport2.allStopped', { done: 0, total: 0, count: 0 }); return; }
        if (k.auth) throw Object.assign(new Error(t('clImport2.err.login')), { shown: true });
        if (k.unexpected) { await chesslyMelden(null, null, k.unexpected, 0); return; }
      }
      // Eröffnungskurse, dann die Nicht-Eröffnungskurse (v1.82.0).
      const kurse = (S.catalog || []).concat(S.lcatalog || []);
      if (!kurse.length) throw Object.assign(new Error(t('clImport2.err.noCatalog')), { shown: true });
      const lauf = L2.startRun(await laufLesen(), resume);
      lauf.total = kurse.length;
      laufSchreiben(lauf);
      const fertig = new Set(lauf.done);
      for (let i = 0; i < kurse.length; i++) {
        const c = kurse[i];
        // Im abgebrochenen Lauf schon fertig: weder /tree noch RookHub-Abruf.
        if (fertig.has(String(c.id).toLowerCase())) { z.uebersprungen++; continue; }
        if (S.stop) { S.ok = true; S.status = t('clImport2.allStopped', { done: i, total: kurse.length, count: z.studies }) + unvollstaendigText(z.unvollstaendig); return; }
        const vorspann = t('clImport2.allCourse', { done: i + 1, total: kurse.length, name: c.name || c.id }) + ' · ';
        S.progress = vorspann.replace(/ · $/, '');
        const r = await einenKurs(c.id, vorspann);
        z.studies += r.saved || 0;
        z.unvollstaendig += r.partial || 0;
        if (r.unexpected || r.error || r.auth) { await abschluss(r, c.id); return; }
        if (r.stopped) { S.ok = true; S.status = t('clImport2.allStopped', { done: i, total: kurse.length, count: z.studies }) + unvollstaendigText(z.unvollstaendig); return; }
        if (r.empty) z.leer++;
        else if (r.upToDate) z.aktuell++;
        else z.neu++;
        laufSchreiben(L2.markRunDone(lauf, c.id));
        kursFreigeben(c.id, S.trees.get(c.id));
      }
      laufLoeschen();
      S.ok = true;
      S.progress = '';
      S.status = (z.uebersprungen
        ? t('clImport2.allDoneResumed', { total: kurse.length, skipped: z.uebersprungen, updated: z.neu, current: z.aktuell, count: z.studies })
        : t('clImport2.allDone', { total: kurse.length, updated: z.neu, current: z.aktuell, count: z.studies })) + unvollstaendigText(z.unvollstaendig);
      if (z.studies) try { chrome.storage.local.set({ rcCourseFetched: true }); } catch (e) { /* nur Einführung */ }
    } catch (e) {
      S.ok = false;
      S.status = e && e.shown ? e.message : t('ccImport.err.failed', { error: (e && e.message) || String(e) });
    } finally {
      S.busy = false; S.stop = false;
    }
  }

  // ---- Mitschnitt importieren (kein Abruf bei Chessly) ----
  async function mitschnittImport() {
    const cid = currentCourseId();
    if (!cid || S.busy || !L2 || !Cc) return;
    const legacy = istLegacy(cid);
    const tree = S.trees.get(cid) || (legacy ? legacyBaumAusStand(cid) : null);
    if (!tree) { S.ok = false; S.status = t('clImport.err.course'); return; }
    S.busy = true; S.ok = null; S.progress = ''; S.mode = 'course'; S.status = t('ccImport.saving');
    try {
      if (!Rookhub) throw new Error(t('err.libMissing'));
      const fresh = [];
      for (const s of tree.studies) {
        if (!s.fetchable) continue;
        let g = null;
        if (legacy) {
          const cap = capturedLesson(s.id);
          if (cap == null) continue;
          g = zuPartien(cap, s, cid);
        } else {
          const cap = capturedStudy(s.id);
          if (!cap) continue;
          g = zuPartien('{"moves":' + cap.moves + ',"comments":' + cap.comments + '}', s, cid);
        }
        if (g) fresh.push(g);
      }
      if (!fresh.length) throw Object.assign(new Error(t('clImport2.err.noCaptured')), { shown: true });
      const basePgn = await gespeichertesPgn(cid);
      const r = (await nachRookhub(cid, tree, basePgn, fresh)).result;
      S.ok = true;
      S.status = fertigText(r, kursName(cid), fresh.length, legacy) + unvollstaendigText(fresh.filter(Cc.isPartial).length);
      try { chrome.storage.local.set({ rcCourseFetched: true }); } catch (e) { /* nur Einführung */ }
    } catch (e) {
      S.ok = false;
      S.status = e && e.shown ? e.message : t('ccImport.err.failed', { error: (e && e.message) || String(e) });
    } finally {
      S.busy = false;
    }
  }

  function mitgeschnitten(cid) {
    const legacy = istLegacy(cid);
    const tree = S.trees.get(cid) || (legacy ? legacyBaumAusStand(cid) : null);
    if (!tree) return 0;
    return tree.studies.filter((s) => s.fetchable && (legacy ? capturedLesson(s.id) != null : capturedStudy(s.id))).length;
  }

  function zustand() {
    const cid = currentCourseId();
    const tree = cid ? S.trees.get(cid) || null : null;
    const ss = tree ? tree.studies.filter((s) => s.fetchable) : null;
    return {
      site: 'chessly2', onCourse: !!cid, courseId: cid, legacy: !!(cid && istLegacy(cid)),
      courseName: cid ? S.names.get(cid) || null : null,
      lessons: ss ? ss.length : null,
      models: ss ? ss.filter((s) => s.model).length : null,
      subscribed: S.subscribed,
      catalogCount: S.catalog || S.lcatalog ? (S.catalog ? S.catalog.length : 0) + (S.lcatalog ? S.lcatalog.length : 0) : null,
      captured: cid ? mitgeschnitten(cid) : 0,
      busy: S.busy, stopping: S.busy && S.stop, mode: S.mode, status: S.status, ok: S.ok, progress: S.progress,
    };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'rc-chessly2') return false;
    if (msg.action === 'crawl') { kursHolen(); sendResponse(zustand()); return false; }
    if (msg.action === 'crawlAll') { alleHolen({ resume: !!msg.resume }); sendResponse(zustand()); return false; }
    if (msg.action === 'stop') { if (S.busy) { S.stop = true; S.status = t('clImport2.stopping'); } sendResponse(zustand()); return false; }
    if (msg.action === 'importCaptured') { mitschnittImport(); sendResponse(zustand()); return false; }
    if (msg.action === 'state') { sendResponse(zustand()); return false; }
    return false;
  });
})();
