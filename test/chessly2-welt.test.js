'use strict';

// chessly.com (Chessly 2.0, v1.81.0): die isolierte Welt wie im Manifest in einer vm, gestubbte Chessly-Antworten und ein
// gestubbter RookHub-Worker. Prüft die Verdrahtung: Abo zuerst (ohne Abo kein Zuginhalt-Abruf), nur GET mit Cookie, Pause vor
// jedem Abruf außer dem ersten, inkrementell (nur fehlende Studies), eine Partie je Variante in RookHub, „Alle Kurse holen"
// mit Überspringen schon vollständiger Kurse, Backoff bei 429, Abbruch bei unerwarteter Antwort samt Hinweis und Meldung,
// „Mitschnitt importieren" ohne Abruf, Stopp, und das Capture-Skript (nur GET, nur Antworttext).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '..', 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const FX = path.join(__dirname, 'fixtures', 'chessly2');
const MOVES = fs.readFileSync(path.join(FX, 'study-moves.json'), 'utf8');
const COMMENTS = fs.readFileSync(path.join(FX, 'study-comments.json'), 'utf8');
const B = 'https://cag.chessly.com/beta';
const C1 = '87ec53e9-9572-4fe2-8f24-c51d0b9e3983';
const C2 = 'c2c2c2c2-0000-4000-8000-000000000002';
const S = ['5a000000-0000-4000-8000-000000000001', '5a000000-0000-4000-8000-000000000002', '5a000000-0000-4000-8000-000000000003'];
const S2 = '5b000000-0000-4000-8000-000000000001';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
// Nicht-Eröffnungskurse (v1.82.0): echte, gekürzte Antworten.
const LES = JSON.parse(fs.readFileSync(path.join(FX, 'legacy-lessons.json'), 'utf8'));
const LKAT = JSON.parse(fs.readFileSync(path.join(FX, 'legacy-catalog.json'), 'utf8'));
const LISTE = fs.readFileSync(path.join(FX, 'legacy-ch1-lessons.json'), 'utf8');
const LC = 'fd553528-dcac-4f4f-a735-774502af7612';
const LCH = '0cb79bd9-5f1b-45bc-87fb-b294f063f5ca';
const lesById = (id) => Object.values(LES).find((l) => l.id === id);
const kleinMoves = JSON.stringify({ [START]: [{ fen: START, san: 'e4', nextFen: E4, variationId: 'v', variationIndex: 1 }] });

function baum(cid) {
  if (cid === C2) return { chapters: [{ id: 'k', name: 'Only', index: 0, studies: [{ id: S2, name: 'One', index: 0, tiles: [{ kind: 'learn' }] }] }] };
  return { chapters: [
    { id: 'ch1', name: 'Chapter 1: Exchange', index: 0, studies: [
      { id: 'v0000000-0000-4000-8000-000000000000', name: 'Intro', index: 0, tiles: [{ kind: 'video' }] },
      { id: S[0], name: 'Exchange Variation', index: 1, tiles: [{ kind: 'video' }, { kind: 'learn' }] },
      { id: S[1], name: 'Russian System', index: 2, tiles: [{ kind: 'learn' }] }] },
    { id: 'ch2', name: 'Chapter 6: Model Games', index: 1, studies: [{ id: S[2], name: 'Model Game 1', index: 0, tiles: [{ kind: 'learn' }] }] }] };
}

function welt(opts) {
  const o = opts || {};
  const msgListeners = [], runtimeListeners = [], store = Object.assign({ rookhubConfig: { url: 'https://rh.test', token: 'rkh_x' } }, o.store || {});
  const rookhub = [], chessly = [], sleeps = [];
  const el = () => ({ style: {}, setAttribute() {}, addEventListener() {}, append() {}, replaceChildren() {}, remove() {} });
  const ctx = {
    console, Promise, JSON, Math, Date, Map, Set, Array, Object, String, Number, Error, RegExp, Infinity,
    setTimeout: (fn, ms) => { sleeps.push(ms); fn(); return 1; },
    navigator: { languages: ['de'] },
    location: { origin: 'https://chessly.com', pathname: o.pfad != null ? o.pfad : '/courses/' + C1 + '/chapters/ch1/studies/' + S[0] + '/lines' },
    document: { body: { appendChild() {} }, createElement: el, getElementById: () => null },
    addEventListener: (type, fn) => { if (type === 'message') msgListeners.push(fn); },
    fetch: async (url, init) => {
      chessly.push({ url, init });
      let res = o.chessly ? o.chessly(url, chessly.length) : null;
      if (!res) {
        if (url === B + '/users/current/access') res = { status: 200, text: JSON.stringify({ mode: o.ohneAbo ? 'free-tile' : 'subscription', canClaim: !!o.ohneAbo }) };
        else if (url === B + '/openings/courses') res = { status: 200, text: JSON.stringify([{ id: C1, name: 'The Grunfeld Defense' }, { id: C2, name: 'Second Course' }]) };
        else if (url === B + '/legacy/courses') res = { status: 200, text: JSON.stringify(o.legacyKatalog || []) };
        else if (url === B + '/legacy/courses/' + LC) res = { status: 200, text: JSON.stringify(LKAT[0]) };
        else if (url === B + '/legacy/courses/' + LC + '/chapters') res = { status: 200, text: JSON.stringify([{ id: LCH, name: 'Chapter 1: Forks and Double Attacks' }]) };
        else if (url === B + '/legacy/courses/chapters/' + LCH + '/lessons') res = { status: 200, text: LISTE };
        else if (url.startsWith(B + '/legacy/courses/lessons/') && lesById(url.slice(-36))) res = { status: 200, text: JSON.stringify(lesById(url.slice(-36))) };
        else if (url === B + '/openings/courses/' + C1) res = { status: 200, text: JSON.stringify({ id: C1, name: 'The Grunfeld Defense' }) };
        else if (/\/tree$/.test(url)) res = { status: 200, text: JSON.stringify(baum(url.includes(C2) ? C2 : C1)) };
        else if (/\/moves$/.test(url)) res = { status: 200, text: url.includes(S2) ? kleinMoves : MOVES };
        else if (/\/comments$/.test(url)) res = { status: 200, text: url.includes(S2) ? '{}' : COMMENTS };
        else res = { status: 404, text: '' };
      }
      return { status: res.status, text: async () => res.text, headers: { get: (h) => (h === 'retry-after' ? res.retryAfter || null : null) } };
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
          setImmediate(() => cb(r || { ok: true, status: 200, body: msg.method === 'GET' ? { found: false } : { created: true, name: 'The Grunfeld Defense' } }));
        },
      },
    },
  };
  ctx.self = ctx; ctx.window = ctx;
  vm.createContext(ctx);
  const eigen = manifest.content_scripts.find((cs) => !cs.world && cs.js.includes('chessly2-activity.js'));
  assert.deepStrictEqual(eigen.matches, ['https://chessly.com/*', 'https://www.chessly.com/*']);
  for (const f of eigen.js) vm.runInContext(fs.readFileSync(path.join(EXT, f), 'utf8'), ctx, { filename: f });
  const send = (action) => { let out; runtimeListeners[0]({ type: 'rc-chessly2', action }, {}, (r) => { out = r; }); return out; };
  const post = (url, text) => msgListeners.forEach((fn) => fn({ source: o.fremd ? {} : vm.runInContext('window', ctx), origin: 'https://chessly.com', data: { __repcheck: 'chessly2-capture', url, body: text } }));
  const fertig = async () => { const bis = Date.now() + 10000; while (send('state').busy && Date.now() < bis) await new Promise((r) => setImmediate(r)); return send('state'); };
  return { ctx, send, post, fertig, rookhub, chessly, sleeps, store };
}

const pausen = (w) => w.sleeps.filter((ms) => ms >= 2500 && ms <= 3500).length;
const posts = (w) => w.rookhub.filter((m) => m.method === 'POST' && /course-import$/.test(m.url)).map((m) => JSON.parse(m.body));

test('Kurs holen: Abo prüfen, Struktur, je fehlender Study moves + comments, nur GET mit Cookie, Pause vor jedem Abruf', async () => {
  const vorhanden = '[Event "The Grunfeld Defense"]\n[White "Exchange"]\n[Black "Chapter 1: Exchange"]\n[ChesslyLessonId "' + S[0] + '"]\n[ChesslyLine "1"]\n\n1. d4 Nf6 2. c4 g6 3. Nc3 d5 4. cxd5 Nxd5 5. e4 Nxc3 6. bxc3 Bg7 7. Nf3 c5 *\n';
  const w = welt({ rookhub: (m) => (m.method === 'GET' ? { ok: true, status: 200, body: { found: true, pgn: vorhanden } } : null) });
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  // Study 1 liegt schon in RookHub; das Video ohne Lernkachel wird nie abgerufen.
  assert.deepStrictEqual(w.chessly.map((c) => c.url), [
    B + '/users/current/access', B + '/openings/courses/' + C1 + '/tree', B + '/openings/courses/' + C1,
    B + '/openings/courses/studies/' + S[1] + '/moves', B + '/openings/courses/studies/' + S[1] + '/comments',
    B + '/openings/courses/studies/' + S[2] + '/moves', B + '/openings/courses/studies/' + S[2] + '/comments']);
  for (const c of w.chessly) { assert.strictEqual(c.init.method, 'GET'); assert.strictEqual(c.init.credentials, 'include'); assert.ok(!c.init.body); }
  assert.strictEqual(pausen(w), w.chessly.length - 1);
  assert.strictEqual(w.rookhub.find((m) => m.method === 'GET').url, 'https://rh.test/api/extension/course-import?source=chessly&courseId=' + C1);
  const p = posts(w);
  assert.strictEqual(p.length, 1);
  assert.deepStrictEqual([p[0].source, p[0].courseId, p[0].courseName, p[0].kind], ['chessly', C1, 'The Grunfeld Defense', 'opening']);
  const ids = [...p[0].pgn.matchAll(/ChesslyLessonId "([^"]+)"/g)].map((m) => m[1]);
  assert.ok(ids.includes(S[0]) && ids.includes(S[1]) && ids.includes(S[2]));
  assert.match(p[0].pgn, /\[Black "Model Games"\]/);
  assert.match(p[0].pgn, /\[White "Russian System · Variation 3"\]/);
  assert.match(p[0].pgn, /\[Site "https:\/\/chessly\.com\/courses\//);
  assert.strictEqual(w.store.rcCourseFetched, true);
  assert.match(st.status, /aktualisiert|angelegt/);
  // v1.92.0: welche Study ein Video hat, geht einmal an RookHub — ohne einen Abruf mehr (Liste der Adressen oben).
  const listen = w.rookhub.filter((m) => m.type === 'rc-video');
  assert.deepStrictEqual(listen.map((m) => [m.action, m.list.source, m.list.courseId]), [['courseListSave', 'chessly', C1]]);
  assert.ok(listen[0].list.items.length > 0 && listen[0].list.items.every((i) => i.lessonId && !i.vimeoId));
});

test('ohne Abo: kein Abruf von Kursinhalt, Hinweis statt Alarm', async () => {
  const w = welt({ ohneAbo: true });
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, false);
  assert.strictEqual(st.subscribed, false);
  assert.match(st.status, /Abo/);
  assert.deepStrictEqual(w.chessly.map((c) => c.url), [B + '/users/current/access']);
  assert.strictEqual(w.store.rcChesslyCrawlAlert, undefined);
});

test('Alle Kurse holen: Verzeichnis, jeder Kurs nacheinander, schon vollständige Kurse nur mit /tree', async () => {
  const fertigC2 = '[Event "Second Course"]\n[ChesslyLessonId "' + S2 + '"]\n\n1. e4 *\n';
  const w = welt({ pfad: '/home', rookhub: (m) => (m.method === 'GET' && m.url.includes(C2) ? { ok: true, status: 200, body: { found: true, pgn: fertigC2 } } : null) });
  assert.strictEqual(w.send('state').onCourse, false);
  w.send('crawlAll');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  const urls = w.chessly.map((c) => c.url);
  assert.deepStrictEqual(urls.slice(0, 4), [B + '/users/current/access', B + '/openings/courses', B + '/legacy/courses', B + '/openings/courses/' + C1 + '/tree']);
  // Kurs 2 liegt vollständig vor: nur /tree, keine Study.
  assert.ok(urls.includes(B + '/openings/courses/' + C2 + '/tree'));
  assert.ok(!urls.some((u) => u.includes(S2)));
  assert.strictEqual(urls.filter((u) => /\/moves$/.test(u)).length, 3);
  assert.strictEqual(pausen(w), urls.length - 1);
  assert.deepStrictEqual(posts(w).map((p) => p.courseId), [C1]);
  assert.match(st.status, /2 Kurse geprüft: 1 geholt oder ergänzt, 1 schon aktuell/);
});

test('429 → Backoff und neuer Versuch; unerwartete Antwort → Abbruch, Hinweis, Meldung, Geholtes gesichert', async () => {
  let n429 = 0;
  const w = welt({ chessly: (u) => {
    if (u.endsWith(S[1] + '/comments') && n429++ === 0) return { status: 429, text: '' };
    if (u.endsWith(S[2] + '/moves')) return { status: 200, text: '{"message":"Your account has been banned"}' };
    return null;
  } });
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, false);
  assert.ok(w.sleeps.some((ms) => ms >= 6000), 'Backoff');
  // Nach dem 429 nur die comments erneut, nicht noch einmal die moves.
  assert.strictEqual(w.chessly.filter((c) => c.url.endsWith(S[1] + '/moves')).length, 1);
  assert.strictEqual(w.chessly.filter((c) => c.url.endsWith(S[1] + '/comments')).length, 2);
  const alarm = w.store.rcChesslyCrawlAlert;
  assert.ok(alarm && alarm.banned);
  assert.strictEqual(alarm.saved, 2);
  const mb = JSON.parse(w.rookhub.find((m) => /unexpected-response$/.test(m.url)).body);
  assert.deepStrictEqual([mb.source, mb.courseId, mb.endpoint, mb.variationId, mb.reason], ['chessly', C1, 'ChesslyLesson', S[2], 'error']);
  const gesichert = posts(w)[0];
  // Study 2 hat hier dieselben Linien wie Study 1 → sie steht als ChesslyAlsoIn drin (zählt fürs inkrementelle Holen).
  assert.match(gesichert.pgn, new RegExp('Chessly(LessonId|AlsoIn) "' + S[1] + '"'));
  assert.ok(!w.chessly.some((c) => /progress|claim/.test(c.url)));
});

test('Mitschnitt: spart Abrufe; „Mitschnitt importieren" ruft Chessly gar nicht; fremde Bridge-Nachrichten zählen nicht', async () => {
  const fremd = welt({ fremd: true });
  fremd.post(B + '/openings/courses/' + C1 + '/tree', JSON.stringify(baum(C1)));
  assert.strictEqual(fremd.send('state').lessons, null);
  const w = welt();
  w.post(B + '/users/current/access', JSON.stringify({ mode: 'subscription' }));
  w.post(B + '/openings/courses/' + C1, JSON.stringify({ id: C1, name: 'The Grunfeld Defense' }));
  w.post(B + '/openings/courses/' + C1 + '/tree', JSON.stringify(baum(C1)));
  w.post(B + '/openings/courses/studies/' + S[0] + '/moves', MOVES);
  w.post(B + '/openings/courses/studies/' + S[0] + '/comments', COMMENTS);
  w.post(B + '/openings/courses/studies/' + S[1] + '/moves', MOVES);   // comments fehlen noch → zählt nicht
  w.post(B + '/progress/openings/studies/' + S[1] + '/variations', '{}');
  const st0 = w.send('state');
  assert.deepStrictEqual([st0.courseName, st0.lessons, st0.models, st0.captured, st0.subscribed], ['The Grunfeld Defense', 3, 1, 1, true]);
  w.send('importCaptured');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  assert.strictEqual(w.chessly.length, 0);
  assert.deepStrictEqual([...new Set([...posts(w)[0].pgn.matchAll(/ChesslyLessonId "([^"]+)"/g)].map((m) => m[1]))], [S[0]]);
  // „Kurs holen" danach: Zugang, Struktur, Name und Study 1 aus dem Mitschnitt; S[1] braucht nur noch die comments.
  w.send('crawl');
  await w.fertig();
  assert.deepStrictEqual(w.chessly.map((c) => c.url), [B + '/openings/courses/studies/' + S[1] + '/comments',
    B + '/openings/courses/studies/' + S[2] + '/moves', B + '/openings/courses/studies/' + S[2] + '/comments']);
});

test('Stopp während „Alle Kurse holen" hält nach der laufenden Study an', async () => {
  let w;
  w = welt({ pfad: '/home', chessly: (u) => { if (u.endsWith(S[1] + '/moves')) w.send('stop'); return null; } });
  w.send('crawlAll');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true);
  assert.match(st.status, /Gestoppt/);
  assert.ok(!w.chessly.some((c) => c.url.includes(C2)));
  assert.ok(!w.chessly.some((c) => c.url.includes(S[2])));
});

test('Capture-Skript (MAIN): nur GET-Antworten der API-Adressen, nur Antworttext, nichts verändert', async () => {
  const posted = [];
  const listeners = [];
  function FakeXHR() { this.status = 200; this.responseType = ''; this.responseText = ''; }
  FakeXHR.prototype.open = function (m, u) { this.m = m; this.u = u; };
  FakeXHR.prototype.send = function () { for (const fn of listeners.splice(0)) fn(); };
  FakeXHR.prototype.addEventListener = function (t, fn) { if (t === 'load') listeners.push(fn); };
  const fetched = [];
  const ctx = { URL, location: { href: 'https://chessly.com/courses/' + C1, origin: 'https://chessly.com' },
    XMLHttpRequest: FakeXHR, fetch: async (u, init) => { fetched.push([u, init]); return { ok: true, clone: () => ({ text: async () => '{"m":1}' }) }; },
    postMessage: (d) => posted.push(d) };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(EXT, 'chessly2-capture.js'), 'utf8'), ctx);
  await ctx.fetch(B + '/openings/courses/studies/' + S[0] + '/moves', { credentials: 'include' });
  await ctx.fetch(B + '/progress/openings/videos/' + S[0], { method: 'POST', body: '{}' });
  await ctx.fetch(B + '/openings/courses/' + C1 + '/tree');
  await new Promise((r) => setImmediate(r));
  const x = new FakeXHR();
  x.responseText = '{"mode":"subscription"}';
  ctx.XMLHttpRequest.prototype.open.call(x, 'GET', B + '/users/current/access');
  ctx.XMLHttpRequest.prototype.send.call(x);
  const y = new FakeXHR();
  ctx.XMLHttpRequest.prototype.open.call(y, 'GET', B + '/users/current/streaks');
  ctx.XMLHttpRequest.prototype.send.call(y);
  assert.deepStrictEqual(posted.map((p) => [p.__repcheck, p.url, p.body]), [
    ['chessly2-capture', B + '/openings/courses/studies/' + S[0] + '/moves', '{"m":1}'],
    ['chessly2-capture', B + '/openings/courses/' + C1 + '/tree', '{"m":1}'],
    ['chessly2-capture', B + '/users/current/access', '{"mode":"subscription"}']]);
  // Die Seite bekommt ihre Aufrufe unverändert durchgereicht (auch den POST).
  assert.deepStrictEqual(fetched.map((f) => f[0]), [B + '/openings/courses/studies/' + S[0] + '/moves', B + '/progress/openings/videos/' + S[0], B + '/openings/courses/' + C1 + '/tree']);
  const cap = manifest.content_scripts.find((cs) => cs.js.includes('chessly2-capture.js'));
  assert.deepStrictEqual([cap.world, cap.run_at, cap.matches], ['MAIN', 'document_start', ['https://chessly.com/*', 'https://www.chessly.com/*']]);
});


// ---- Nicht-Eröffnungskurse (/non-opening-courses, v1.82.0) ----

test('Nicht-Eröffnungskurs holen: Kapitel, Lektionslisten, je Study/Drill/Quiz EIN Abruf (Videos nie), Ziel KURS', async () => {
  const w = welt({ pfad: '/non-opening-courses/' + LC + '/chapters/' + LCH + '/lessons/' + LES.STUDY.id });
  assert.strictEqual(w.send('state').legacy, true);
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  assert.deepStrictEqual(w.chessly.map((c) => c.url), [
    B + '/users/current/access', B + '/legacy/courses/' + LC + '/chapters', B + '/legacy/courses/chapters/' + LCH + '/lessons',
    B + '/legacy/courses/' + LC,
    B + '/legacy/courses/lessons/' + LES.STUDY.id, B + '/legacy/courses/lessons/' + LES.DRILL_AND_PRACTICE.id,
    B + '/legacy/courses/lessons/' + LES.VANILLA_QUIZ.id, B + '/legacy/courses/lessons/' + LES.MOVE_QUIZ.id]);
  for (const c of w.chessly) { assert.strictEqual(c.init.method, 'GET'); assert.strictEqual(c.init.credentials, 'include'); }
  assert.strictEqual(pausen(w), w.chessly.length - 1);
  assert.strictEqual(w.rookhub.find((m) => m.method === 'GET').url, 'https://rh.test/api/extension/course-import?source=chessly&courseId=' + LC);
  const p = posts(w);
  assert.strictEqual(p.length, 1);
  assert.deepStrictEqual([p[0].source, p[0].courseId, p[0].courseName, p[0].kind, p[0].target], ['chessly', LC, 'Tactics Masterclass', 'tactics', 'course']);
  assert.strictEqual((p[0].pgn.match(/\[ChesslyLessonType "Study"\]/g) || []).length, 4);
  assert.strictEqual((p[0].pgn.match(/\[ChesslyLessonType "Quiz"\]/g) || []).length, 2);
  assert.match(p[0].pgn, /\[ChesslyLessonType "Drill"\]/);
  assert.match(p[0].pgn, /\[Site "https:\/\/chessly\.com\/non-opening-courses\//);
  assert.match(st.status, /Kurs „.*“ in RookHub angelegt \(4 Lektionen\)/);
  assert.strictEqual(st.lessons, 4);
});

test('Nicht-Eröffnungskurs inkrementell: schon in RookHub liegende Lektionen werden nicht geholt', async () => {
  const vorhanden = '[Event "Tactics Masterclass"]\n[ChesslyLessonId "' + LES.STUDY.id + '"]\n[ChesslyLessonType "Study"]\n[ChesslyFormat "2"]\n\n1. e4 *\n\n'
    + '[Event "Tactics Masterclass"]\n[ChesslyLessonId "' + LES.VANILLA_QUIZ.id + '"]\n[ChesslyLessonType "Quiz"]\n[ChesslyFormat "2"]\n\n*\n';
  const w = welt({ pfad: '/non-opening-courses/' + LC, rookhub: (m) => (m.method === 'GET' ? { ok: true, status: 200, body: { found: true, pgn: vorhanden } } : null) });
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  const lektionen = w.chessly.map((c) => c.url).filter((u) => u.includes('/legacy/courses/lessons/'));
  assert.deepStrictEqual(lektionen, [B + '/legacy/courses/lessons/' + LES.DRILL_AND_PRACTICE.id, B + '/legacy/courses/lessons/' + LES.MOVE_QUIZ.id]);
  const p = posts(w)[0];
  assert.strictEqual(p.target, 'course');
  for (const id of [LES.STUDY.id, LES.VANILLA_QUIZ.id, LES.DRILL_AND_PRACTICE.id, LES.MOVE_QUIZ.id]) assert.ok(p.pgn.includes(id), id);
});

test('Nicht-Eröffnungskurs: Lektionen im alten Format (vor 1.83.0) werden neu geholt', async () => {
  const alt = '[Event "Tactics Masterclass"]\n[ChesslyLessonId "' + LES.STUDY.id + '"]\n[ChesslyLessonType "Study"]\n\n1. e4 *\n\n'
    + '[Event "Tactics Masterclass"]\n[ChesslyLessonId "' + LES.VANILLA_QUIZ.id + '"]\n[ChesslyLessonType "Quiz"]\n[ChesslyFormat "2"]\n\n*\n';
  const w = welt({ pfad: '/non-opening-courses/' + LC, rookhub: (m) => (m.method === 'GET' ? { ok: true, status: 200, body: { found: true, pgn: alt } } : null) });
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  const lektionen = w.chessly.map((c) => c.url).filter((u) => u.includes('/legacy/courses/lessons/'));
  assert.ok(lektionen.includes(B + '/legacy/courses/lessons/' + LES.STUDY.id), 'alte Study neu geholt');
  assert.ok(!lektionen.includes(B + '/legacy/courses/lessons/' + LES.VANILLA_QUIZ.id), 'aktuelles Quiz nicht');
  const p = posts(w)[0];
  assert.match(p.pgn, /\[ChesslyFormat "2"\]/);
  assert.doesNotMatch(p.pgn, /\n1\. e4 \*/);   // die alte Study-Partie ist ersetzt
});

test('Nicht-Eröffnungskurs: Mitschnitt importieren ohne einen einzigen Abruf', async () => {
  const w = welt({ pfad: '/non-opening-courses/' + LC });
  w.post(B + '/legacy/courses/' + LC, JSON.stringify(LKAT[0]));
  w.post(B + '/legacy/courses/' + LC + '/chapters', JSON.stringify([{ id: LCH, name: 'Chapter 1: Forks and Double Attacks' }]));
  w.post(B + '/legacy/courses/chapters/' + LCH + '/lessons', LISTE);
  w.post(B + '/legacy/courses/lessons/' + LES.STUDY.id, JSON.stringify(LES.STUDY));
  w.post(B + '/legacy/courses/lessons/' + LES.MOVE_QUIZ.id, JSON.stringify(LES.MOVE_QUIZ));
  w.post(B + '/legacy/courses/lessons/' + LES.MOVE_QUIZ.id + 'x', '{}');   // fremde Adresse: nichts
  const vor = w.send('state');
  assert.strictEqual(vor.captured, 2);
  assert.strictEqual(vor.courseName, 'Tactics Masterclass');
  w.send('importCaptured');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  assert.strictEqual(w.chessly.length, 0);
  const p = posts(w)[0];
  assert.deepStrictEqual([p.target, p.kind], ['course', 'tactics']);
  assert.match(p.pgn, /\[ChesslyQuizType "MOVE_QUIZ"\]/);
});

test('Alle Kurse holen nimmt die Nicht-Eröffnungskurse dazu (als Kurs, Eröffnungskurse weiter als Repertoire)', async () => {
  const w = welt({ pfad: '/home', legacyKatalog: [LKAT[0]] });
  w.send('crawlAll');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  assert.strictEqual(st.catalogCount, 3);
  const p = posts(w);
  assert.deepStrictEqual(p.map((x) => [x.courseId, x.target || null]), [[C1, null], [C2, null], [LC, 'course']]);
  assert.match(st.status, /3 Kurse geprüft: 3 geholt/);
});

test('anderer Tab: was RookHub zwischen Lesen und Senden dazubekommt, bleibt beim Senden erhalten', async () => {
  const fremd = '5a000000-0000-4000-8000-000000000009';
  let stand = '';
  const w = welt({
    rookhub: (m) => {
      if (m.method === 'GET') return { ok: true, status: 200, body: stand ? { found: true, pgn: stand } : { found: false } };
      if (/course-import$/.test(m.url)) stand = JSON.parse(m.body).pgn;
      return null;
    },
    chessly: (url) => { if (url.endsWith(S[2] + '/comments')) stand = '[Event "The Grunfeld Defense"]\n[ChesslyLessonId "' + fremd + '"]\n[ChesslyLine "1"]\n\n1. b3 *\n'; return null; },
  });
  w.send('crawl');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  for (const id of [fremd, S[0], S[2]]) assert.ok(stand.includes(id), id);
});

test('„Alle Kurse holen": eine unerwartete Antwort vor dem ersten Kurs geht mit einer gültigen Kurs-Kennung an RookHub', async () => {
  for (const pfad of ['/users/current/access', '/openings/courses']) {
    const w = welt({ pfad: '/home', chessly: (u) => (u === B + pfad ? { status: 403, text: '{"message":"Forbidden"}' } : null) });
    w.send('crawlAll');
    assert.strictEqual((await w.fertig()).ok, false);
    const mb = JSON.parse(w.rookhub.find((m) => /unexpected-response$/.test(m.url)).body);
    assert.strictEqual(typeof mb.courseId, 'string');
    assert.match(mb.courseId, /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/);   // Muster aus RookHub (ExternalCourseImportService)
    assert.strictEqual(mb.courseName, null);
    assert.strictEqual(w.store.rcChesslyCrawlAlert.courseId, null);
  }
});
