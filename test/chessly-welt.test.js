'use strict';

// old.chessly.com (v1.79.0): die isolierte Welt wie im Manifest in einer vm, gestubbte Chessly-Antworten und ein gestubbter
// RookHub-Worker. Prüft die Verdrahtung: Lizenz zuerst (ohne Lizenz kein Lektionsabruf), Kursstruktur aus __NEXT_DATA__,
// inkrementelles „Kurs holen" (nur Fehlendes, mit Pause, nur GET mit Cookie), eine Partie je Linie in RookHub,
// Musterpartien als Kapitel, Abbruch bei unerwarteter Antwort samt Hinweis und Meldung, „Mitschnitt importieren" ohne Abruf.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '..', 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const CID = 'd6181cc7-c887-4c2f-b4f4-523d175c65a0';
const drill = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'chessly', 'lesson-drill-e6b6.json'), 'utf8'));
const L = ['10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000003'];
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const D4 = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';

function kurs() {
  return { ID: CID, Name: 'E6/B6 Defense', GameStage: 'OPENING', Modules: [
    { ID: 'm1', Name: 'Chapter 1', OrderIdx: 0, Lessons: [
      { ID: 'v1', Name: 'Video 1', LessonType: 'VIDEO', OrderIdx: 0 },
      { ID: L[0], Name: 'Study 1', LessonType: 'STUDY', OrderIdx: 1 },
      { ID: L[1], Name: 'Drill 1', LessonType: 'DRILL_AND_PRACTICE', OrderIdx: 2 },
      { ID: 'q1', Name: 'Quiz', LessonType: 'SAN_QUIZ', OrderIdx: 3 }] },
    { ID: 'm2', Name: 'Chapter 11: Model Games', OrderIdx: 1, Lessons: [{ ID: L[2], Name: 'Study: Model Game 1', LessonType: 'STUDY', OrderIdx: 0 }] }] };
}
function lektion(id, san, fen) {
  return JSON.stringify({ Lesson: { ID: id, Name: 'L', LessonType: 'STUDY', Study: { RootNodeID: '0', MovesGraph: {
    0: { SAN: null, AfterMoveFEN: START, ParentNodeID: null, AdjacentNodeIDs: ['a'], Comments: [] },
    a: { SAN: san, AfterMoveFEN: fen, ParentNodeID: '0', AdjacentNodeIDs: [], Comments: [{ Text: 'Kommentar ' + san }] } } } }, Course: kurs() });
}

function welt(opts) {
  const o = opts || {};
  const msgListeners = [], runtimeListeners = [], store = Object.assign({ rookhubConfig: { url: 'https://rh.test', token: 'rkh_x' } }, o.store || {});
  const rookhub = [], chessly = [], sleeps = [];
  const nd = { buildId: 'b1d', locale: 'en', props: { pageProps: o.ohneKurs ? {} : { course: kurs() } } };
  const el = () => ({ style: {}, setAttribute() {}, addEventListener() {}, append() {}, replaceChildren() {}, remove() {} });
  const ctx = {
    console, Promise, JSON, Math, Date, Map, Set, Array, Object, String, Number, Error, RegExp, Infinity,
    setTimeout: (fn, ms) => { sleeps.push(ms); fn(); return 1; },
    navigator: { languages: ['de'] },
    location: { origin: 'https://old.chessly.com', pathname: '/dashboard/courses/' + CID },
    document: { body: { appendChild() {} }, createElement: el,
      getElementById: (id) => (id === '__NEXT_DATA__' ? { textContent: JSON.stringify(nd) } : null) },
    addEventListener: (type, fn) => { if (type === 'message') msgListeners.push(fn); },
    fetch: async (url, init) => {
      chessly.push({ url, init });
      const r = o.chessly ? o.chessly(url) : null;
      let res = r;
      if (!res) {
        if (/licenses$/.test(url)) res = { status: 200, text: JSON.stringify({ Licenses: [{ CourseID: o.fremderKurs ? 'x' : CID }] }) };
        else if (url.includes('/lessons/' + L[0])) res = { status: 200, text: lektion(L[0], 'e4', E4) };
        else if (url.includes('/lessons/' + L[1])) res = { status: 200, text: JSON.stringify(Object.assign({}, drill, { Lesson: Object.assign({}, drill.Lesson, { ID: L[1] }) })) };
        else if (url.includes('/lessons/' + L[2])) res = { status: 200, text: lektion(L[2], 'd4', D4) };
        else if (url.startsWith('/_next/data/')) res = { status: 200, text: JSON.stringify({ pageProps: { course: kurs() } }) };
        else res = { status: 404, text: '' };
      }
      return { status: res.status, text: async () => res.text, headers: { get: () => null } };
    },
    chrome: {
      storage: {
        local: {
          get: (keys, cb) => { const out = {}; for (const k of [].concat(keys)) if (k in store) out[k] = store[k]; cb(out); },
          set: (obj) => { Object.assign(store, obj); },
          remove: (k) => { delete store[k]; },
        },
        onChanged: { addListener() {} },
      },
      runtime: {
        id: 'ext', lastError: null,
        getManifest: () => manifest,
        onMessage: { addListener: (fn) => runtimeListeners.push(fn) },
        sendMessage: (msg, cb) => {
          rookhub.push(msg);
          const r = o.rookhub ? o.rookhub(msg) : null;
          setImmediate(() => cb(r || { ok: true, status: 200, body: msg.method === 'GET' ? { found: false } : { created: true, name: 'E6/B6 Defense' } }));
        },
      },
    },
  };
  ctx.self = ctx; ctx.window = ctx;
  vm.createContext(ctx);
  const eigen = manifest.content_scripts.find((cs) => !cs.world && cs.js.includes('chessly-activity.js'));
  assert.deepStrictEqual(eigen.matches, ['https://old.chessly.com/*']);
  for (const f of eigen.js) vm.runInContext(fs.readFileSync(path.join(EXT, f), 'utf8'), ctx, { filename: f });
  const send = (action) => { let out; runtimeListeners[0]({ type: 'rc-chessly', action }, {}, (r) => { out = r; }); return out; };
  const post = (url, text) => msgListeners.forEach((fn) => fn({ source: o.fremd ? {} : vm.runInContext('window', ctx), origin: 'https://old.chessly.com', data: { __repcheck: 'chessly-capture', url, body: text } }));
  const fertig = async () => { const bis = Date.now() + 10000; while (send('state').busy && Date.now() < bis) await new Promise((r) => setImmediate(r)); return send('state'); };
  return { ctx, send, post, fertig, rookhub, chessly, sleeps, store };
}

const lessonUrl = (id) => 'https://cag.chessly.com/users/current-user/courses/' + CID + '/lessons/' + id;

test('Kurs holen: Lizenz prüfen, nur fehlende Study/Drill-Lektionen, nur GET mit Cookie, eine Partie je Linie', async () => {
  const vorhanden = '[Event "E6/B6 Defense"]\n[White "Study 1"]\n[Black "Chapter 1"]\n[ChesslyLessonId "' + L[0] + '"]\n[ChesslyLine "1"]\n\n1. e4 *\n';
  const w = welt({ rookhub: (m) => (m.method === 'GET' ? { ok: true, status: 200, body: { found: true, pgn: vorhanden } } : null) });
  const st0 = w.send('state');
  assert.deepStrictEqual([st0.onCourse, st0.courseName, st0.lessons, st0.models], [true, 'E6/B6 Defense', 3, 1]);
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  // Lizenzen zuerst, dann nur Drill 1 und die Musterpartie (Study 1 liegt schon in RookHub, Video/Quiz nie).
  assert.deepStrictEqual(w.chessly.map((c) => c.url), ['https://cag.chessly.com/users/current-user/courses-activity/licenses', lessonUrl(L[1]), lessonUrl(L[2])]);
  for (const c of w.chessly) { assert.strictEqual(c.init.method, 'GET'); assert.strictEqual(c.init.credentials, 'include'); assert.ok(!c.init.body); }
  const pausen = w.sleeps.filter((ms) => ms >= 2500);
  assert.strictEqual(pausen.length, 1);
  const get = w.rookhub.find((m) => m.method === 'GET');
  assert.strictEqual(get.url, 'https://rh.test/api/extension/course-import?source=chessly&courseId=' + CID);
  const posts = w.rookhub.filter((m) => m.method === 'POST');
  assert.strictEqual(posts.length, 1);
  const b = JSON.parse(posts[0].body);
  assert.deepStrictEqual([b.source, b.courseId, b.courseName, b.kind], ['chessly', CID, 'E6/B6 Defense', 'opening']);
  // Die Study-Linie 1.e4 steckt in der Drill-Linie → fällt weg, ihre Lektion steht in ChesslyAlsoIn.
  assert.deepStrictEqual([...b.pgn.matchAll(/ChesslyLessonId "([^"]+)"/g)].map((m) => m[1]), [L[1], L[2]]);
  assert.match(b.pgn, new RegExp('ChesslyAlsoIn "' + L[0] + '"'));
  assert.match(b.pgn, /\[Black "Model Games"\]/);
  assert.match(b.pgn, /\[Black "Chapter 1"\]/);
  assert.strictEqual(w.store.rcCourseFetched, true);
});

test('ohne Lizenz für den Kurs: keine Lektion wird abgerufen', async () => {
  const w = welt({ fremderKurs: true });
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, false);
  assert.strictEqual(st.licensed, false);
  assert.deepStrictEqual(w.chessly.map((c) => c.url), ['https://cag.chessly.com/users/current-user/courses-activity/licenses']);
  assert.ok(!w.rookhub.some((m) => m.method === 'POST'));
});

test('Kursstruktur ohne __NEXT_DATA__-Kurs: EIN Abruf der Next-Data; abgelaufene Anmeldung: kein Alarm', async () => {
  const w = welt({ ohneKurs: true });
  w.send('crawl');
  assert.strictEqual((await w.fertig()).ok, true);
  assert.strictEqual(w.chessly[1].url, '/_next/data/b1d/en/dashboard/courses/' + CID + '.json?courseId=' + CID);
  const aus = welt({ chessly: (u) => (/licenses$/.test(u) ? { status: 401, text: '' } : null) });
  aus.send('crawl');
  const st = await aus.fertig();
  assert.match(st.status, /angemeldet/);
  assert.strictEqual(aus.store.rcChesslyCrawlAlert, undefined);
});

test('Mitschnitt spart den Abruf; unerwartete Antwort → Hinweis, Meldung, Geholtes gesichert', async () => {
  const w = welt({ chessly: (u) => (u.includes(L[2]) ? { status: 200, text: '{"error":"Your account has been banned"}' } : null) });
  w.post('https://cag.chessly.com/users/current-user/courses-activity/licenses', JSON.stringify({ Licenses: [{ CourseID: CID }] }));
  w.post(lessonUrl(L[0]), lektion(L[0], 'e4', E4));
  assert.strictEqual(w.send('state').captured, 1);
  assert.strictEqual(w.send('state').licensed, true);
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, false);
  // Lizenz und Study 1 kamen aus dem Mitschnitt: abgerufen wurden nur Drill 1 und die Musterpartie.
  assert.deepStrictEqual(w.chessly.map((c) => c.url), [lessonUrl(L[1]), lessonUrl(L[2])]);
  const alarm = w.store.rcChesslyCrawlAlert;
  assert.ok(alarm && alarm.banned);
  assert.strictEqual(alarm.saved, 2);
  const mb = JSON.parse(w.rookhub.find((m) => /unexpected-response$/.test(m.url)).body);
  assert.deepStrictEqual([mb.source, mb.courseId, mb.endpoint, mb.variationId, mb.reason], ['chessly', CID, 'ChesslyLesson', L[2], 'error']);
  const gesichert = JSON.parse(w.rookhub.find((m) => /course-import$/.test(m.url) && m.method === 'POST').body);
  assert.match(gesichert.pgn, new RegExp('ChesslyLessonId "' + L[1] + '"'));
});

test('Mitschnitt importieren: kein Abruf bei Chessly; fremde Bridge-Nachrichten zählen nicht', async () => {
  const fremd = welt({ fremd: true });
  fremd.post(lessonUrl(L[0]), lektion(L[0], 'e4', E4));
  assert.strictEqual(fremd.send('state').captured, 0);
  const w = welt();
  w.post(lessonUrl(L[2]), lektion(L[2], 'd4', D4));
  w.post('https://cag.chessly.com/users/current-user/courses/' + CID + '/lessons/' + L[0] + '/progress', lektion(L[0], 'e4', E4));
  assert.strictEqual(w.send('state').captured, 1);
  w.send('importCaptured');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  assert.strictEqual(w.chessly.length, 0);
  const b = JSON.parse(w.rookhub.find((m) => m.method === 'POST').body);
  assert.deepStrictEqual([...b.pgn.matchAll(/ChesslyLessonId "([^"]+)"/g)].map((m) => m[1]), [L[2]]);
  assert.match(b.pgn, /\[Black "Model Games"\]/);
});

test('Capture-Skript (MAIN): nur GET-Antworten der drei Adressen, nur Antworttext, nichts verändert', () => {
  const posted = [];
  const listeners = [];
  function FakeXHR() { this.status = 200; this.responseType = ''; this.responseText = ''; }
  FakeXHR.prototype.open = function (m, u) { this.m = m; this.u = u; };
  FakeXHR.prototype.send = function () { for (const fn of listeners.splice(0)) fn(); };
  FakeXHR.prototype.addEventListener = function (t, fn) { if (t === 'load') listeners.push(fn); };
  const ctx = { URL, location: { href: 'https://old.chessly.com/dashboard/courses/' + CID, origin: 'https://old.chessly.com' },
    XMLHttpRequest: FakeXHR, fetch: async () => ({ ok: true, clone: () => ({ text: async () => '{}' }) }),
    postMessage: (d) => posted.push(d) };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(EXT, 'chessly-capture.js'), 'utf8'), ctx);
  const x = new FakeXHR();
  x.responseText = '{"Lesson":1}';
  ctx.XMLHttpRequest.prototype.open.call(x, 'GET', lessonUrl(L[0]));
  ctx.XMLHttpRequest.prototype.send.call(x);
  const y = new FakeXHR();
  ctx.XMLHttpRequest.prototype.open.call(y, 'POST', 'https://cag.chessly.com/users/current-user/courses-activity/' + CID + '/progress/lessons/' + L[0]);
  ctx.XMLHttpRequest.prototype.send.call(y);
  assert.deepStrictEqual(posted.map((p) => [p.__repcheck, p.url, p.body]), [['chessly-capture', lessonUrl(L[0]), '{"Lesson":1}']]);
  const cap = manifest.content_scripts.find((cs) => cs.js.includes('chessly-capture.js'));
  assert.deepStrictEqual([cap.world, cap.run_at, cap.matches], ['MAIN', 'document_start', ['https://old.chessly.com/*']]);
});

test('anderer Tab: was RookHub zwischen Lesen und Senden dazubekommt, bleibt beim Senden erhalten', async () => {
  const fremd = '40000000-0000-4000-8000-000000000004';
  let stand = '';
  const w = welt({
    rookhub: (m) => {
      if (m.method === 'GET') return { ok: true, status: 200, body: stand ? { found: true, pgn: stand } : { found: false } };
      if (/course-import$/.test(m.url)) stand = JSON.parse(m.body).pgn;
      return null;
    },
    chessly: (url) => { if (url === lessonUrl(L[2])) stand = '[Event "E6/B6 Defense"]\n[ChesslyLessonId "' + fremd + '"]\n[ChesslyLine "1"]\n\n1. b3 *\n'; return null; },
  });
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  for (const id of [fremd, L[1], L[2]]) assert.ok(stand.includes(id), id);
});
