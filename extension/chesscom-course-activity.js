// Content-Script (ISOLIERTE Welt) auf www.chess.com/courses/*: chess.com-Kurse nach RookHub (v1.77.0). Keine eigene
// Leiste auf der Seite; das Popup (popup-chesscom-course.js) fragt den Zustand per
// {type:'rc-chesscom-course', action:'state'|'crawl'|'stop'|'importCaptured'} ab.
//
// Zwei Wege:
//   - „Mitschnitt importieren": die Varianten, die die Seite beim Durchklicken selbst geladen hat (chesscom-course-
//     capture.js in der MAIN-World reicht die Antworten herüber) — kein einziger zusätzlicher Abruf bei chess.com.
//   - „Kurs holen": jede freigeschaltete Variante des Kurses über GetCourseTrainingForLearning, mit denselben
//     Schutzregeln wie bei Chessable (lib/chesscom-course.js runCrawl): zufällige Pause (crawlDelay), Backoff bei
//     429/5xx, Abbruch bei jeder unerwarteten Antwort samt Meldung an RookHub und Hinweis (rcChesscomCrawlAlert), nur
//     fehlende Varianten (der Stand in RookHub wird vorher gelesen), unterwegs sichern, Stopp-Knopf. Eine Cloudflare-
//     Prüfseite wird nie gelöst: Abbruch und Meldung.
// Angemeldet wird mit dem, was die Seite selbst benutzt (Cookies + das Kurs-JWT aus ihrem localStorage); beides geht nur
// an www.chess.com. Nur gelesen: localStorage COURSES_SESSION (Sitzungsanker) — RepCheck schreibt dort nichts.
// chess.min.js und lib/i18n.js kommen aus dem ersten www.chess.com-Eintrag des Manifests (gemeinsame isolierte Welt;
// i18n zweimal zu laden wirft wegen seiner Top-Level-const).
(function () {
  'use strict';

  if (window.__repcheckChesscomCourse) return;
  window.__repcheckChesscomCourse = true;

  const Lib = self.RepCheckChesscomCourse;
  const Crawl = self.RepCheckCrawl;
  const ALERT_KEY = 'rcChesscomCrawlAlert';
  const ALERT_ID = 'repcheck-chesscom-crawl-alert';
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

  // Zustand für das Popup; status ist fertiger Text.
  const S = {
    busy: false, stop: false, status: '', ok: null, progress: '',
    session: null,          // parseSession der Seite (mitgeschnitten) oder eigener Abruf
    captured: new Map(),    // variationId → Antworttext GetCourseTrainingForLearning (aus dem Mitschnitt)
  };

  function currentCourse() { return Lib ? Lib.courseFromPath(location.pathname) : null; }
  function sessionFor(slug) { return S.session && S.session.course && S.session.course.slug === slug ? S.session : null; }

  // ---- Mitschnitt aus der MAIN-World ----
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin) return;
    const d = e.data;
    if (!d || d.__repcheck !== 'chesscom-course-capture' || typeof d.body !== 'string' || !Lib) return;
    const kind = Lib.classifyRpc(d.url);
    if (kind === 'session') {
      const p = Lib.parseSession(d.body);
      if (p && p.course && p.course.slug) S.session = p;
    } else if (kind === 'training') {
      if (Lib.checkRpcResponse('training', d.body, 200, Crawl)) return;
      let id = null;
      try { id = String(JSON.parse(d.body).lesson.variation.id).toLowerCase(); } catch (err) { return; }
      S.captured.delete(id);
      S.captured.set(id, d.body);
      while (S.captured.size > MAX_CAPTURED) S.captured.delete(S.captured.keys().next().value);
    }
  });

  // ---- Abrufe bei chess.com (nur same-origin, mit der Anmeldung der Seite) ----
  function readToken() {
    try { return Lib.readAccessToken(localStorage.getItem(Lib.TOKEN_KEY), localStorage.getItem(Lib.TOKEN_EXPIRY_KEY)); }
    catch (e) { return null; }
  }

  // Firefox: content.fetch läuft als die Seite (Cookies der Seite); Chrome: fetch des Content-Scripts ist same-origin.
  const pageFetch = (typeof content !== 'undefined' && content && typeof content.fetch === 'function') ? content.fetch.bind(content) : fetch;

  async function rpc(method, body) {
    const token = readToken();
    if (!token) return { status: 401, text: '', retryAfter: null, cfMitigated: null };
    const res = await pageFetch(location.origin + Lib.RPC_PATH + method, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'content-type': 'application/json',
        'connect-protocol-version': '1',
        'x-courses-surface': 'courses',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify(body),
    });
    let text = '';
    try { text = await res.text(); } catch (e) { text = ''; }
    return { status: res.status, text, retryAfter: res.headers.get('retry-after'), cfMitigated: res.headers.get('cf-mitigated') };
  }

  // Kursstruktur: mitgeschnitten, sonst EIN eigener GetCourseLearningSession mit der Sitzungs-Id, die die Seite selbst bildet.
  async function loadSession(slug) {
    const known = sessionFor(slug);
    if (known && known.learningSessionId) return { session: known };
    let stored = null;
    try { stored = localStorage.getItem(Lib.SESSION_KEY); } catch (e) { stored = null; }
    const lsid = await Lib.learningSessionIdFor(slug, stored, crypto && crypto.subtle);
    if (!lsid) return { error: t('ccImport.err.session') };
    const r = await rpc('GetCourseLearningSession', Lib.sessionRequest(slug, lsid, known && known.course ? known.course.id : ''));
    const bad = Lib.checkRpcResponse('session', r.text, r.status, Crawl, r.cfMitigated);
    if (bad) {
      if (bad.reason === 'auth') return { error: t('ccImport.err.login') };
      return { unexpected: Object.assign({ endpoint: 'GetCourseLearningSession', variationId: null }, bad) };
    }
    const p = Lib.parseSession(r.text);
    if (!p.learningSessionId) p.learningSessionId = lsid;
    if (!p.course.slug) p.course.slug = slug;
    S.session = p;
    return { session: p };
  }

  // ---- RookHub ----
  function storedPgn(slug, known) { return Rookhub.storedCoursePgn('chesscom', slug, known); }

  function courseName(slug, session) {
    return (session && session.course && session.course.name) || slug;
  }

  function toGame(text, v, session, slug) {
    const kapitel = session && v.chapterId ? session.course.chapters.find((c) => c.id === v.chapterId) : null;
    const idx = session ? session.variations.findIndex((x) => x.id === v.id) : -1;
    return Lib.trainingToGame(text, {
      courseName: courseName(slug, session), courseSlug: slug, chapterName: kapitel ? kapitel.name : '',
      round: idx >= 0 ? idx + 1 : null, Chess: typeof Chess !== 'undefined' ? Chess : undefined,
    });
  }

  // Liefert { result, pgn }: die Antwort von RookHub und den gesendeten Stand.
  async function sendToRookhub(slug, name, basePgn, games, order) {
    const merged = Lib.mergeCoursePgn(basePgn, games.map((g) => ({ variationId: g.variationId, pgn: g.pgn })), order);
    const body = { source: 'chesscom', courseId: slug, courseName: name, pgn: merged.pgn };
    const result = await Rookhub.courseImport(body, { onProgress: ({ part, parts }) => { S.status = t('import.sendingPart', { part, parts }); } });
    return { result, pgn: merged.pgn };
  }

  // ---- Unerwartete Antwort: Hinweis, Karte, Meldung ----
  function alertDetail(u) {
    const was = u.message || (u.reason === 'json' ? 'no JSON' : u.reason === 'shape' ? 'unexpected format' : u.reason === 'challenge' ? 'Cloudflare challenge' : '');
    return u.endpoint + (u.variationId ? ' ' + u.variationId.slice(0, 8) : '') + (u.status !== 200 ? ' · HTTP ' + u.status : '') + (was ? ' · ' + was : '');
  }

  function showAlertCard(h) {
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
      const b = document.createElement('b'); b.textContent = t('ccImport.alert.title'); teile.push(b);
      const absatz = (text) => { const d = document.createElement('div'); d.style.marginTop = '4px'; d.textContent = text; teile.push(d); };
      absatz(t('ccImport.alert.body'));
      if (h.banned) absatz(t('ccImport.alert.banned') + (h.adminNotified ? ' ' + t('import.unexpected.adminsNotified') : ''));
      if (h.saved) absatz(t('ccImport.alert.saved', { count: h.saved }));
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

  async function warnAndReport(slug, name, u, saved) {
    const hinweis = {
      at: Date.now(), courseId: slug, courseName: name || null, detail: alertDetail(u),
      banned: !!u.banned, message: u.message || null, saved: saved || 0, adminNotified: false,
    };
    const merken = () => { try { chrome.storage.local.set({ [ALERT_KEY]: hinweis }); } catch (e) { /* egal */ } };
    S.ok = false;
    S.status = t('ccImport.unexpected.status', { detail: hinweis.detail });
    merken();
    showAlertCard(hinweis);
    let version = null;
    try { version = chrome.runtime.getManifest().version; } catch (e) { /* ohne */ }
    try {
      const res = await Rookhub.request('/api/extension/course-import/unexpected-response', {
        method: 'POST',
        body: {
          source: 'chesscom', courseId: slug, courseName: name ? String(name).slice(0, 300) : null,
          endpoint: u.endpoint, variationId: u.variationId || null, status: u.status, reason: u.reason,
          message: u.message, snippet: u.snippet, extensionVersion: version,
        },
      });
      if (res) {
        hinweis.banned = hinweis.banned || !!res.banned;
        hinweis.adminNotified = !!res.adminNotified;
        merken();
        if (document.getElementById(ALERT_ID)) showAlertCard(hinweis);
      }
    } catch (e) { /* Meldung best effort */ }
  }

  function partialText(count) { return count ? ' ' + t('import.partial', { count }) : ''; }

  function doneText(r, name, count) {
    const p = { name: (r && r.name) || name, count };
    if (r && r.created) return t('ccImport.doneCreated', p);
    if (r && r.unchanged) return t('ccImport.doneUnchanged', p);
    return t('ccImport.doneUpdated', p);
  }

  // ---- Kurs holen ----
  async function crawlCourse() {
    const cur = currentCourse();
    if (!cur || S.busy || !Lib) return;
    S.busy = true; S.stop = false; S.ok = null; S.progress = ''; S.status = t('ccImport.session');
    const slug = cur.courseSlug;
    let name = slug;
    try {
      if (!Rookhub) throw new Error(t('err.libMissing'));
      if (!readToken()) throw Object.assign(new Error(t('ccImport.err.login')), { shown: true });
      let basePgn = await storedPgn(slug);
      const geladen = await loadSession(slug);
      if (geladen.error) throw Object.assign(new Error(geladen.error), { shown: true });
      if (geladen.unexpected) { await warnAndReport(slug, name, geladen.unexpected, 0); return; }
      const session = geladen.session;
      name = courseName(slug, session);
      const order = session.variations.map((v) => v.id);
      const skip = Lib.variationIdsInPgn(basePgn);
      // Mitgeschnittene Varianten zählen auch, wenn sie nicht voll freigeschaltet sind: die Seite hat sie selbst geladen.
      const variations = session.variations.map((v) => (S.captured.has(v.id) ? Object.assign({}, v, { fetchable: true }) : v));
      const locked = variations.filter((v) => !v.fetchable && v.type !== 'COURSE_VARIATION_TYPE_INFORMATIONAL' && !skip.has(v.id)).length;
      const todo = variations.filter((v) => v.fetchable && !skip.has(v.id));
      if (!todo.length) {
        S.ok = true;
        S.status = (skip.size ? t('ccImport.nothingNew', { count: skip.size }) : t('ccImport.err.noVariations'))
          + (locked ? ' ' + t('ccImport.locked', { count: locked }) : '');
        return;
      }
      let gesichert = null, savedCount = 0;
      const res = await Lib.runCrawl({
        variations, skipIds: skip, Crawl,
        pauseMs: (v) => (S.captured.has(v.id) ? 0 : pauseMs()),
        fetchTraining: (v) => {
          // Aus dem Mitschnitt: kein Abruf und keine Pause davor.
          const cap = S.captured.get(v.id);
          if (cap) return Promise.resolve({ status: 200, text: cap });
          return rpc('GetCourseTrainingForLearning', { variationId: v.id, learningSessionId: session.learningSessionId });
        },
        toGame: (text, v) => toGame(text, v, session, slug),
        shouldStop: () => S.stop,
        onProgress: ({ done, total }) => { S.progress = t('ccImport.progress', { done, total }); S.status = ''; },
        onThrottle: ({ status, ms, attempt, max }) => { S.status = t('ccImport.throttled', { status, seconds: Math.round(ms / 1000), attempt, max }); },
        save: async (games) => {
          S.status = t('ccImport.saving');
          basePgn = await storedPgn(slug, basePgn);   // was inzwischen ein anderer Tab gespeichert hat, bleibt erhalten
          const g = await sendToRookhub(slug, name, basePgn, games, order);
          gesichert = g.result; basePgn = g.pgn;
          savedCount = games.length;
        },
      });
      if (res.unexpected) { await warnAndReport(slug, name, res.unexpected, savedCount); return; }
      if (res.error) throw res.error;
      const extra = (locked ? ' ' + t('ccImport.locked', { count: locked }) : '') + partialText(res.partial);
      if (res.auth) { S.ok = false; S.status = t('ccImport.err.login') + (savedCount ? ' ' + t('ccImport.alert.saved', { count: savedCount }) : ''); return; }
      if (res.stopped) { S.ok = true; S.status = t('ccImport.stopped', { count: savedCount }) + partialText(res.partial); return; }
      S.ok = true;
      S.status = doneText(gesichert, name, savedCount) + extra;
      if (savedCount) try { chrome.storage.local.set({ rcCourseFetched: true }); } catch (e) { /* nur Einführung */ }
    } catch (e) {
      S.ok = false;
      S.status = e && e.shown ? e.message : t('ccImport.err.failed', { error: (e && e.message) || String(e) });
    } finally {
      S.busy = false; S.stop = false;
    }
  }

  // ---- Mitschnitt importieren (kein Abruf bei chess.com) ----
  async function importCaptured() {
    const cur = currentCourse();
    if (!cur || S.busy || !Lib) return;
    const slug = cur.courseSlug;
    const session = sessionFor(slug);
    if (!session) { S.ok = false; S.status = t('ccImport.err.session'); return; }
    const texte = [...S.captured.values()];
    S.busy = true; S.ok = null; S.progress = ''; S.status = t('ccImport.saving');
    const name = courseName(slug, session);
    try {
      if (!Rookhub) throw new Error(t('err.libMissing'));
      const games = [];
      for (const text of texte) {
        const id = (() => { try { return String(JSON.parse(text).lesson.variation.id).toLowerCase(); } catch (e) { return null; } })();
        // Nur Varianten dieses Kurses (nach einem Wechsel zwischen Kursen liegen auch fremde im Mitschnitt).
        const v = session.variations.find((x) => x.id === id);
        if (!v) continue;
        const g = toGame(text, v, session, slug);
        if (g && g.moves) games.push(g);
      }
      if (!games.length) throw Object.assign(new Error(t('ccImport.err.noCaptured')), { shown: true });
      const basePgn = await storedPgn(slug);
      const order = session.variations.map((v) => v.id);
      const r = (await sendToRookhub(slug, name, basePgn, games, order)).result;
      S.ok = true;
      S.status = doneText(r, name, games.length) + partialText(games.filter(Lib.isPartial).length);
      try { chrome.storage.local.set({ rcCourseFetched: true }); } catch (e) { /* nur Einführung */ }
    } catch (e) {
      S.ok = false;
      S.status = e && e.shown ? e.message : t('ccImport.err.failed', { error: (e && e.message) || String(e) });
    } finally {
      S.busy = false;
    }
  }

  function capturedForCourse(slug) {
    const session = sessionFor(slug);
    if (!session) return 0;
    const ids = new Set(session.variations.map((v) => v.id));
    let n = 0;
    for (const id of S.captured.keys()) if (ids.has(id)) n++;
    return n;
  }

  function state() {
    const cur = currentCourse();
    const session = cur ? sessionFor(cur.courseSlug) : null;
    return {
      onCourse: !!cur, courseId: cur ? cur.courseSlug : null,
      courseName: session ? session.course.name : null,
      variations: session ? session.variations.length : null,
      fetchable: session ? session.variations.filter((v) => v.fetchable).length : null,
      captured: cur ? capturedForCourse(cur.courseSlug) : 0,
      loggedIn: !!readToken(),
      busy: S.busy, stopping: S.busy && S.stop, status: S.status, ok: S.ok, progress: S.progress,
    };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'rc-chesscom-course') return false;
    if (msg.action === 'crawl') { crawlCourse(); sendResponse(state()); return false; }
    if (msg.action === 'stop') { if (S.busy) { S.stop = true; S.status = t('ccImport.stopping'); } sendResponse(state()); return false; }
    if (msg.action === 'importCaptured') { importCaptured(); sendResponse(state()); return false; }
    if (msg.action === 'state') { sendResponse(state()); return false; }
    return false;
  });
})();
