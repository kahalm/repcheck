'use strict';

// chess.com-Kurse (v1.77.0): die isolierte Welt wie im Manifest in einer vm — mit chess.js und i18n aus dem
// www.chess.com-Eintrag davor —, gestubbte chess.com-Antworten und ein gestubbter RookHub-Worker. Prüft die Verdrahtung:
// Mitschnitt über die Bridge, inkrementelles „Kurs holen" (nur Fehlendes, mit Pause), Sicherung nach RookHub, Abbruch bei
// unerwarteter Antwort samt Hinweis und Meldung, „Mitschnitt importieren" ohne Abruf bei chess.com.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const EXT = path.join(__dirname, '..', 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const SLUG = 'kurs-123';
const CH = 'c0000000-0000-4000-8000-000000000000';
const ids = ['a1111111-0000-4000-8000-000000000000', 'b2222222-0000-4000-8000-000000000000', 'c3333333-0000-4000-8000-000000000000'];

function sessionText() {
  return JSON.stringify({
    learningSessionId: 'f0000000-0000-4000-8000-000000000000',
    learningSession: {
      moveTrainers: [{ id: 'd0000000-0000-4000-8000-000000000000', name: 'Mein Kurs', slug: SLUG, chapters: [{ id: CH, name: 'Kapitel 1' }] }],
      lessonsHeaders: ids.map((id, i) => ({ id, name: 'Variante ' + (i + 1), chapterId: CH, type: 'COURSE_VARIATION_TYPE_LESSON', accessType: 'VARIATION_ACCESS_TYPE_FULL_ACCESS' })),
    },
  });
}
function trainingText(id, sans) {
  return JSON.stringify({ lesson: { variation: { id, name: 'V', chapterId: CH, startingPosition: { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' } },
    plies: sans.map((san, i) => ({ san, color: i % 2 ? 'COLOR_BLACK' : 'COLOR_WHITE', moveNumber: Math.floor(i / 2) + 1, position: { nags: [] } })) } });
}

function welt(opts) {
  const o = opts || {};
  const msgListeners = [], runtimeListeners = [], store = Object.assign({ rookhubConfig: { url: 'https://rh.test', token: 'rkh_x' } }, o.store || {});
  const rookhub = [], chesscom = [], sleeps = [];
  const ls = new Map([
    ['CoursesAuthenticationAccessToken', 'jwt.der.seite'],
    ['CoursesAuthenticationAccessTokenExpiryDate', String(Date.now() + 3600_000)],
    ['COURSES_SESSION', JSON.stringify({ anchor: 123, lastSeenAt: Date.now() })],
  ]);
  const body = { children: [], appendChild(n) { this.children.push(n); } };
  const el = () => ({ style: {}, setAttribute() {}, addEventListener() {}, append() {}, replaceChildren() {}, remove() {} });
  const ctx = {
    console, Promise, JSON, Math, Date, Map, Set, Array, Object, String, Number, Error, RegExp, Uint8Array, TextEncoder, Infinity,
    unescape, encodeURIComponent,
    setTimeout: (fn, ms) => { sleeps.push(ms); fn(); return 1; },
    navigator: { languages: ['de'] },
    location: { origin: 'https://www.chess.com', pathname: '/courses/learn/' + SLUG + '/variations/v1' },
    localStorage: { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem() { throw new Error('darf nicht schreiben'); } },
    crypto: webcrypto,
    document: { body, createElement: el, getElementById: () => null },
    addEventListener: (type, fn) => { if (type === 'message') msgListeners.push(fn); },
    fetch: async (url, init) => {
      chesscom.push({ url, init });
      const method = url.split('/').pop();
      const req = JSON.parse(init.body);
      const r = o.chesscom ? o.chesscom(method, req) : null;
      const res = r || (method === 'GetCourseLearningSession' ? { status: 200, text: sessionText() } : { status: 200, text: trainingText(req.variationId, ['e4', 'e5']) });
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
          setImmediate(() => cb(r || { ok: true, status: 200, body: msg.method === 'GET' ? { found: false } : { created: true, name: 'Mein Kurs' } }));
        },
      },
    },
  };
  ctx.self = ctx; ctx.window = ctx;
  vm.createContext(ctx);
  const erster = manifest.content_scripts.find((cs) => cs.matches.includes('https://www.chess.com/*'));
  const eigen = manifest.content_scripts.find((cs) => cs.js.includes('chesscom-course-activity.js'));
  for (const f of ['chess.min.js', 'lib/i18n.js']) { assert.ok(erster.js.includes(f)); vm.runInContext(fs.readFileSync(path.join(EXT, f), 'utf8'), ctx, { filename: f }); }
  for (const f of eigen.js) vm.runInContext(fs.readFileSync(path.join(EXT, f), 'utf8'), ctx, { filename: f });
  const send = (action) => { let out; runtimeListeners[0]({ type: 'rc-chesscom-course', action }, {}, (r) => { out = r; }); return out; };
  const post = (method, text) => msgListeners.forEach((fn) => fn({ source: o.fremd ? {} : vm.runInContext('window', ctx), origin: 'https://www.chess.com', data: { __repcheck: 'chesscom-course-capture', url: 'https://www.chess.com/service/courses/rpc/chesscom.courses.v1.CoursesTrainingService/' + method, body: text } }));
  // Zeit- statt Takt-Budget: auf einem langsamen CI-Runner reichten 200 setImmediate-Takte nicht (19.12.2026, rot bei f8a5f04).
  const fertig = async () => { const bis = Date.now() + 10000; while (send('state').busy && Date.now() < bis) await new Promise((r) => setImmediate(r)); return send('state'); };
  return { ctx, send, post, fertig, rookhub, chesscom, sleeps, store };
}

test('Kurs holen: Sitzung selbst lesen, nur Fehlendes holen, Pause dazwischen, in RookHub zusammenführen', async () => {
  const vorhanden = '[Event "Mein Kurs"]\n[ChesscomVariationId "' + ids[0] + '"]\n\n1. d4 *\n';
  const w = welt({ rookhub: (m) => (m.method === 'GET' ? { ok: true, status: 200, body: { found: true, pgn: vorhanden } } : null) });
  assert.strictEqual(w.send('state').onCourse, true);
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  const methoden = w.chesscom.map((c) => c.url.split('/').pop());
  assert.deepStrictEqual(methoden, ['GetCourseLearningSession', 'GetCourseTrainingForLearning', 'GetCourseTrainingForLearning']);
  assert.deepStrictEqual(w.chesscom.slice(1).map((c) => JSON.parse(c.init.body).variationId), [ids[1], ids[2]]);
  const h = w.chesscom[1].init.headers;
  assert.strictEqual(h.Authorization, 'Bearer jwt.der.seite');
  assert.strictEqual(h['connect-protocol-version'], '1');
  assert.strictEqual(w.chesscom[1].init.credentials, 'include');
  // Eine Pause zwischen den beiden Varianten-Abrufen, im eingestellten Rahmen (Standard 2,5–3,5 s).
  const pausen = w.sleeps.filter((ms) => ms >= 2500);
  assert.strictEqual(pausen.length, 1);
  assert.ok(pausen[0] <= 3500);
  const get = w.rookhub.find((m) => m.method === 'GET');
  assert.strictEqual(get.url, 'https://rh.test/api/extension/course-import?source=chesscom&courseId=' + SLUG);
  const posts = w.rookhub.filter((m) => m.method === 'POST');
  assert.strictEqual(posts.length, 1);
  const b = JSON.parse(posts[0].body);
  assert.strictEqual(b.source, 'chesscom');
  assert.strictEqual(b.courseId, SLUG);
  assert.strictEqual(b.courseName, 'Mein Kurs');
  assert.deepStrictEqual([...b.pgn.matchAll(/ChesscomVariationId "([^"]+)"/g)].map((m) => m[1]), ids);
  assert.match(b.pgn, /\[Black "Kapitel 1"\]/); // Kapitel in [Black] wie bei Chessable (seit 1.78.0)
  assert.strictEqual(w.store.rcCourseFetched, true);
});

test('Kurs holen: Mitschnitt spart den Abruf; unerwartete Antwort → Hinweis, Meldung, Geholtes gesichert', async () => {
  const w = welt({ chesscom: (method, req) => (req.variationId === ids[2] ? { status: 200, text: '{"code":"internal","msg":"User is banned"}' } : null) });
  w.post('GetCourseLearningSession', sessionText());
  w.post('GetCourseTrainingForLearning', trainingText(ids[0], ['d4', 'd5']));
  assert.strictEqual(w.send('state').courseName, 'Mein Kurs');
  assert.strictEqual(w.send('state').captured, 1);
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, false);
  // Sitzung und Variante 1 kamen aus dem Mitschnitt: abgerufen wurden nur Variante 2 und 3.
  assert.deepStrictEqual(w.chesscom.map((c) => JSON.parse(c.init.body).variationId), [ids[1], ids[2]]);
  const alarm = w.store.rcChesscomCrawlAlert;
  assert.ok(alarm && alarm.banned);
  assert.strictEqual(alarm.saved, 2);
  const meldung = w.rookhub.find((m) => /unexpected-response$/.test(m.url));
  const mb = JSON.parse(meldung.body);
  assert.deepStrictEqual([mb.source, mb.courseId, mb.endpoint, mb.variationId, mb.reason], ['chesscom', SLUG, 'GetCourseTrainingForLearning', ids[2], 'error']);
  const gesichert = JSON.parse(w.rookhub.find((m) => /course-import$/.test(m.url) && m.method === 'POST').body);
  assert.deepStrictEqual([...gesichert.pgn.matchAll(/ChesscomVariationId "([^"]+)"/g)].map((m) => m[1]), [ids[0], ids[1]]);
});

test('Mitschnitt importieren: kein Abruf bei chess.com; fremde Bridge-Nachrichten zählen nicht', async () => {
  // Eine Nachricht, die nicht vom eigenen Fenster kommt, zählt nicht.
  const fremd = welt({ fremd: true });
  fremd.post('GetCourseLearningSession', sessionText());
  fremd.post('GetCourseTrainingForLearning', trainingText(ids[1], ['e4']));
  assert.strictEqual(fremd.send('state').captured, 0);
  assert.strictEqual(fremd.send('state').courseName, null);
  const w = welt();
  w.post('GetCourseLearningSession', sessionText());
  w.post('GetCourseTrainingForLearning', trainingText(ids[1], ['e4']));
  w.send('importCaptured');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  assert.strictEqual(w.chesscom.length, 0);
  const b = JSON.parse(w.rookhub.find((m) => m.method === 'POST').body);
  assert.deepStrictEqual([...b.pgn.matchAll(/ChesscomVariationId "([^"]+)"/g)].map((m) => m[1]), [ids[1]]);
});

test('ohne Kurs-JWT der Seite: kein Abruf, Hinweis „neu laden"', async () => {
  const w = welt();
  w.ctx.localStorage.getItem = () => null;
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, false);
  assert.strictEqual(w.chesscom.length, 0);
  assert.match(st.status, /neu laden/);
});

test('anderer Tab: was RookHub zwischen Lesen und Senden dazubekommt, bleibt beim Senden erhalten', async () => {
  const partie = (id, z) => '[Event "Mein Kurs"]\n[ChesscomVariationId "' + id + '"]\n\n' + z + ' *';
  let stand = partie(ids[0], '1. d4') + '\n';
  const w = welt({
    rookhub: (m) => {
      if (m.method === 'GET') return { ok: true, status: 200, body: { found: true, pgn: stand } };
      stand = JSON.parse(m.body).pgn;
      return null;
    },
    // Während dieser Tab Variante 3 holt, sichert ein anderer Variante 2 (mit anderem Inhalt) und eine vierte.
    chesscom: (method, req) => { if (req.variationId === ids[2]) stand += '\n' + partie('d4444444-0000-4000-8000-000000000000', '1. c4') + '\n'; return null; },
  });
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  assert.deepStrictEqual([...stand.matchAll(/ChesscomVariationId "([^"]{8})/g)].map((m) => m[1]), ['a1111111', 'b2222222', 'c3333333', 'd4444444']);
});

test('unlesbarer Zug: die Meldung am Ende nennt den unvollständigen Teil', async () => {
  const w = welt({ chesscom: (method, req) => (req.variationId === ids[1] ? { status: 200, text: trainingText(ids[1], ['e4', 'Qh9']) } : null) });
  w.send('crawl');
  assert.match((await w.fertig()).status, /konnte nicht jeden Zug lesen: 1 Teil des Kurses ist in RookHub unvollständig/);
});
