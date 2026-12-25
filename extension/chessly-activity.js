// Content-Script (ISOLIERTE Welt) auf old.chessly.com: gekaufte Kurse von Chessly 1.0 nach RookHub (v1.79.0). Keine eigene
// Leiste auf der Seite; das Popup (popup-chessly.js) fragt den Zustand per
// {type:'rc-chessly', action:'state'|'crawl'|'stop'|'importCaptured'} ab.
//
// Zwei Wege:
//   - „Mitschnitt importieren": die Lektionen, die die Seite beim Durchklicken selbst geladen hat (chessly-capture.js in
//     der MAIN-World reicht die Antworten herüber) — kein einziger zusätzlicher Abruf bei Chessly.
//   - „Kurs holen": jede Study- und Drill-Lektion eines Kurses MIT LIZENZ über GET …/lessons/<id>, mit denselben
//     Schutzregeln wie bei Chessable/chess.com (lib/chesscom-course.js runCrawl): zufällige Pause (crawlDelay), Backoff
//     bei 429/5xx, Abbruch bei jeder unerwarteten Antwort samt Meldung an RookHub und Hinweis (rcChesslyCrawlAlert), nur
//     fehlende Lektionen (der Stand in RookHub wird vorher gelesen), unterwegs sichern, Stopp-Knopf.
// Angemeldet wird nur mit dem Session-Cookie der Seite (credentials: 'include'), Ziel nur cag.chessly.com bzw. die Seite
// selbst (Next-Data). NUR GET: nie progress, progress-reset, migrate-courses, Gutscheine oder Bot-Partien; kein Klick auf
// der Seite (auch nicht auf das Cookie-Banner).
(function () {
  'use strict';

  if (window.__repcheckChessly) return;
  window.__repcheckChessly = true;

  const Ly = self.RepCheckChessly;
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

  // auth 'import' (v1.80.0): ohne Verbindung an das Gastprofil (rookhubGuest), sonst wie bisher mit dem echten Token.
  const Rookhub = self.RepCheckRookhub ? self.RepCheckRookhub.create({ t, chrome: typeof chrome !== 'undefined' ? chrome : undefined, auth: 'import' }) : null;

  // Pause zwischen zwei Abrufen: dieselbe Einstellung wie bei Chessable (nur nach oben verstellbar), live nachgeführt.
  let crawlDelay = Crawl ? Crawl.normalizeCrawlDelay(null) : { minMs: 2500, maxMs: 3500 };
  try {
    chrome.storage.local.get('crawlDelay', (r) => { if (Crawl) crawlDelay = Crawl.normalizeCrawlDelay(r && r.crawlDelay); });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === 'local' && ch.crawlDelay && Crawl) crawlDelay = Crawl.normalizeCrawlDelay(ch.crawlDelay.newValue);
    });
  } catch (e) { /* Standard */ }
  function pauseMs() { return Crawl ? Crawl.pickCrawlDelayMs(crawlDelay) : 2500 + Math.floor(Math.random() * 1001); }

  const S = {
    busy: false, stop: false, status: '', ok: null, progress: '',
    licenses: null,         // Set der Kurs-Ids mit Lizenz (mitgeschnitten oder eigener Abruf)
    courses: new Map(), videos: new Map(),     // Kurs-Id → parseCourse
    captured: new Map(),    // Lektions-Id → { courseId, text } (aus dem Mitschnitt)
  };

  function currentCourseId() { return Ly ? Ly.courseFromPath(location.pathname) : null; }

  function merkeKurs(c) { if (c && c.id) S.courses.set(c.id, c); }

  // Video-Angaben derselben Kurs-Antwort (1.92.0, lib/video-sources.js): „Kurs holen" schickt sie über den Hintergrund an
  // RookHub (videos/course-list) — kein zusätzlicher Abruf bei Chessly, nicht abgewartet, Fehler egal.
  function merkeVideos(roh) {
    const k = self.RepCheckVideoSources && self.RepCheckVideoSources.oldChesslyVideos(roh);
    if (k) S.videos.set(k.courseId, k);
  }
  function sendeVideos(cid) {
    const k = S.videos.get(cid);
    if (!k || !k.chapters.length) return;
    const items = k.items.map((i) => { const o = Object.assign({}, i); delete o.source; delete o.courseId; delete o.courseTitle; return o; });
    try {
      chrome.runtime.sendMessage({ type: 'rc-video', action: 'courseListSave', list: { source: 'chessly', courseId: cid, courseTitle: k.courseTitle, chapters: k.chapters, items } },
        () => { void chrome.runtime.lastError; });
    } catch (e) { /* nur Beiwerk */ }
  }

  // ---- Mitschnitt aus der MAIN-World ----
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const d = e.data;
    if (!d || d.__repcheck !== 'chessly-capture' || typeof d.body !== 'string' || !Ly || !Cc) return;
    const art = Ly.classifyUrl(d.url);
    if (!art) return;
    if (art.kind === 'licenses') {
      const l = Ly.parseLicenses(d.body);
      if (l) S.licenses = l;
    } else if (art.kind === 'course') {
      const c = Ly.parseCourse(d.body);
      if (c && c.id === art.courseId) { merkeKurs(c); merkeVideos(d.body); }
    } else if (art.kind === 'lesson') {
      if (Ly.checkResponse('lesson', d.body, 200, Cc, Crawl)) return;
      const c = Ly.parseCourse(d.body);
      if (c && c.id === art.courseId) merkeKurs(c);
      S.captured.delete(art.lessonId);
      S.captured.set(art.lessonId, { courseId: art.courseId, text: d.body });
      while (S.captured.size > MAX_CAPTURED) S.captured.delete(S.captured.keys().next().value);
    }
  });

  // ---- Abrufe bei Chessly (nur GET, nur mit dem Cookie der Seite) ----
  // Firefox: content.fetch läuft als die Seite (Cookies, CORS der Seite); Chrome: fetch des Content-Scripts ebenso.
  const pageFetch = (typeof content !== 'undefined' && content && typeof content.fetch === 'function') ? content.fetch.bind(content) : fetch;

  async function holen(url) {
    const res = await pageFetch(url, { method: 'GET', credentials: 'include', headers: { accept: 'application/json' } });
    let text = '';
    try { text = await res.text(); } catch (e) { text = ''; }
    return { status: res.status, text, retryAfter: res.headers.get('retry-after'), cfMitigated: res.headers.get('cf-mitigated') };
  }

  function nextData() {
    try {
      const el = document.getElementById('__NEXT_DATA__');
      return el ? JSON.parse(el.textContent) : null;
    } catch (e) { return null; }
  }

  async function ladeLizenzen() {
    if (S.licenses) return { licenses: S.licenses };
    const r = await holen(Ly.licensesUrl());
    const bad = Ly.checkResponse('licenses', r.text, r.status, Cc, Crawl, r.cfMitigated);
    if (bad) {
      if (bad.reason === 'auth') return { error: t('clImport.err.login') };
      return { unexpected: Object.assign({ endpoint: Ly.ENDPOINTS.licenses, variationId: null }, bad) };
    }
    S.licenses = Ly.parseLicenses(r.text);
    return { licenses: S.licenses };
  }

  // Kursstruktur: mitgeschnitten, aus __NEXT_DATA__ der Kursseite, sonst EIN Abruf der Next-Data (same-origin).
  async function ladeKurs(cid) {
    if (S.courses.has(cid)) return { course: S.courses.get(cid) };
    const nd = nextData();
    const ausSeite = nd ? Ly.parseCourse(nd) : null;
    if (ausSeite && ausSeite.id === cid) { merkeKurs(ausSeite); merkeVideos(nd); return { course: ausSeite }; }
    const url = nd ? Ly.courseDataUrl(nd.buildId, nd.locale, cid) : null;
    if (!url) return { error: t('clImport.err.course') };
    const r = await holen(url);
    const bad = Ly.checkResponse('course', r.text, r.status, Cc, Crawl, r.cfMitigated);
    if (bad) {
      if (bad.reason === 'auth') return { error: t('clImport.err.login') };
      return { unexpected: Object.assign({ endpoint: Ly.ENDPOINTS.course, variationId: null }, bad) };
    }
    const c = Ly.parseCourse(r.text);
    if (!c || c.id !== cid) return { error: t('clImport.err.course') };
    merkeKurs(c); merkeVideos(r.text);
    return { course: c };
  }

  // ---- RookHub ----
  function gespeichertesPgn(cid, bekannt) { return Rookhub.storedCoursePgn('chessly', cid, bekannt); }

  function kursName(cid, course) { return (course && course.name) || cid; }

  function zuPartien(text, lesson, course, cid) {
    return Ly.lessonToGames(text, {
      courseName: kursName(cid, course), courseId: cid, moduleName: lesson.moduleName, pos: lesson.pos, model: lesson.model,
      Chess: typeof Chess !== 'undefined' ? Chess : undefined,
    });
  }

  // Liefert { result, pgn }: die Antwort von RookHub und den gesendeten Stand.
  async function nachRookhub(cid, course, basePgn, fresh) {
    const order = course.lessons.filter((l) => l.fetchable).map((l) => l.id);
    const merged = Ly.mergeCoursePgn(basePgn, fresh.map((f) => ({ lessonId: f.lessonId, games: f.games })), order);
    const body = { source: 'chessly', courseId: cid, courseName: kursName(cid, course), kind: course.kind, pgn: merged.pgn };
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
      if (h.saved) absatz(t('clImport.alert.saved', { count: h.saved }));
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
          source: 'chessly', courseId: cid, courseName: name ? String(name).slice(0, 300) : null,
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

  function fertigText(r, name, lessons) {
    const p = { name: (r && r.name) || name, count: lessons };
    if (r && r.created) return t('clImport.doneCreated', p);
    if (r && r.unchanged) return t('clImport.doneUnchanged', p);
    return t('clImport.doneUpdated', p);
  }

  // ---- Kurs holen ----
  async function chesslyHolen() {
    const cid = currentCourseId();
    if (!cid || S.busy || !Ly || !Cc) return;
    S.busy = true; S.stop = false; S.ok = null; S.progress = ''; S.status = t('clImport.reading');
    let name = cid;
    try {
      if (!Rookhub) throw new Error(t('err.libMissing'));
      const lz = await ladeLizenzen();
      if (lz.error) throw Object.assign(new Error(lz.error), { shown: true });
      if (lz.unexpected) { await chesslyMelden(cid, name, lz.unexpected, 0); return; }
      if (!lz.licenses.has(cid)) throw Object.assign(new Error(t('clImport.err.noLicense')), { shown: true });
      let basePgn = await gespeichertesPgn(cid);
      const geladen = await ladeKurs(cid);
      if (geladen.error) throw Object.assign(new Error(geladen.error), { shown: true });
      if (geladen.unexpected) { await chesslyMelden(cid, name, geladen.unexpected, 0); return; }
      const course = geladen.course;
      name = kursName(cid, course);
      sendeVideos(cid);
      const skip = Ly.lessonIdsInPgn(basePgn);
      const lessons = course.lessons.filter((l) => l.fetchable);
      const todo = lessons.filter((l) => !skip.has(l.id));
      if (!todo.length) {
        S.ok = true;
        S.status = skip.size ? t('clImport.nothingNew', { count: lessons.length }) : t('clImport.err.noLessons');
        return;
      }
      let gesichert = null, savedCount = 0;
      const res = await Cc.runCrawl({
        variations: lessons, skipIds: skip, Crawl,
        endpoint: Ly.ENDPOINTS.lesson,
        check: (r) => Ly.checkResponse('lesson', r.text, r.status, Cc, Crawl, r.cfMitigated),
        pauseMs: (l) => (S.captured.has(l.id) ? 0 : pauseMs()),
        fetchTraining: (l) => {
          // Aus dem Mitschnitt: kein Abruf und keine Pause davor.
          const cap = S.captured.get(l.id);
          if (cap && cap.courseId === cid) return Promise.resolve({ status: 200, text: cap.text });
          return holen(Ly.lessonUrl(cid, l.id));
        },
        toGame: (text, l) => zuPartien(text, l, course, cid),
        shouldStop: () => S.stop,
        onProgress: ({ done, total }) => { S.progress = t('clImport.progress', { done, total }); S.status = ''; },
        onThrottle: ({ status, ms, attempt, max }) => { S.status = t('clImport.throttled', { status, seconds: Math.round(ms / 1000), attempt, max }); },
        save: async (games) => {
          S.status = t('ccImport.saving');
          basePgn = await gespeichertesPgn(cid, basePgn);   // was inzwischen ein anderer Tab gespeichert hat, bleibt erhalten
          const g = await nachRookhub(cid, course, basePgn, games);
          gesichert = g.result; basePgn = g.pgn;
          savedCount = games.length;
        },
      });
      if (res.unexpected) { await chesslyMelden(cid, name, res.unexpected, savedCount); return; }
      if (res.error) throw res.error;
      if (res.auth) { S.ok = false; S.status = t('clImport.err.login') + (savedCount ? ' ' + t('clImport.alert.saved', { count: savedCount }) : ''); return; }
      if (res.stopped) { S.ok = true; S.status = t('clImport.stopped', { count: savedCount }) + unvollstaendigText(res.partial); return; }
      S.ok = true;
      S.status = fertigText(gesichert, name, savedCount) + unvollstaendigText(res.partial);
      if (savedCount) try { chrome.storage.local.set({ rcCourseFetched: true }); } catch (e) { /* nur Einführung */ }
    } catch (e) {
      S.ok = false;
      S.status = e && e.shown ? e.message : t('ccImport.err.failed', { error: (e && e.message) || String(e) });
    } finally {
      S.busy = false; S.stop = false;
    }
  }

  // ---- Mitschnitt importieren (kein Abruf bei Chessly) ----
  async function chesslyMitschnitt() {
    const cid = currentCourseId();
    if (!cid || S.busy || !Ly || !Cc) return;
    const course = S.courses.get(cid);
    if (!course) { S.ok = false; S.status = t('clImport.err.course'); return; }
    S.busy = true; S.ok = null; S.progress = ''; S.status = t('ccImport.saving');
    const name = kursName(cid, course);
    try {
      if (!Rookhub) throw new Error(t('err.libMissing'));
      const fresh = [];
      for (const [lid, cap] of S.captured) {
        if (cap.courseId !== cid) continue;
        const l = course.lessons.find((x) => x.id === lid && x.fetchable);
        if (!l) continue;
        const g = zuPartien(cap.text, l, course, cid);
        if (g && g.games.length) fresh.push(g);
      }
      if (!fresh.length) throw Object.assign(new Error(t('clImport.err.noCaptured')), { shown: true });
      const basePgn = await gespeichertesPgn(cid);
      const r = (await nachRookhub(cid, course, basePgn, fresh)).result;
      S.ok = true;
      S.status = fertigText(r, name, fresh.length) + unvollstaendigText(fresh.filter(Cc.isPartial).length);
      try { chrome.storage.local.set({ rcCourseFetched: true }); } catch (e) { /* nur Einführung */ }
    } catch (e) {
      S.ok = false;
      S.status = e && e.shown ? e.message : t('ccImport.err.failed', { error: (e && e.message) || String(e) });
    } finally {
      S.busy = false;
    }
  }

  function mitgeschnitten(cid) {
    let n = 0;
    for (const cap of S.captured.values()) if (cap.courseId === cid) n++;
    return n;
  }

  function chesslyZustand() {
    const cid = currentCourseId();
    const course = cid ? S.courses.get(cid) || null : null;
    const ls = course ? course.lessons.filter((l) => l.fetchable) : null;
    return {
      onCourse: !!cid, courseId: cid,
      courseName: course ? course.name : null,
      lessons: ls ? ls.length : null,
      models: ls ? ls.filter((l) => l.model).length : null,
      licensed: cid && S.licenses ? S.licenses.has(cid) : null,
      captured: cid ? mitgeschnitten(cid) : 0,
      busy: S.busy, stopping: S.busy && S.stop, status: S.status, ok: S.ok, progress: S.progress,
    };
  }

  // Kursstruktur schon beim Laden aus der Seite übernehmen (kein Abruf).
  try { const nd = nextData(); const c = nd && Ly ? Ly.parseCourse(nd) : null; if (c) merkeKurs(c); } catch (e) { /* egal */ }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'rc-chessly') return false;
    if (msg.action === 'crawl') { chesslyHolen(); sendResponse(chesslyZustand()); return false; }
    if (msg.action === 'stop') { if (S.busy) { S.stop = true; S.status = t('clImport.stopping'); } sendResponse(chesslyZustand()); return false; }
    if (msg.action === 'importCaptured') { chesslyMitschnitt(); sendResponse(chesslyZustand()); return false; }
    if (msg.action === 'state') { sendResponse(chesslyZustand()); return false; }
    return false;
  });
})();
