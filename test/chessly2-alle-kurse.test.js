'use strict';

// „Alle Kurse holen" auf chessly.com über 55 Kurse (v1.81.1, gemeldet 19.12.2026: nach 33 Kursen ließ sich das Popup in
// Firefox nicht mehr öffnen, erst ein Neustart half; danach fing der Lauf wieder bei Kurs 1 an). Die isolierte Welt läuft wie
// im Manifest in einer vm mit gestubbten Chessly- und RookHub-Antworten. Geprüft wird:
//   - nichts vervielfacht sich über die Kurse (Listener, Nachrichten je Kurs), Kursstrukturen werden nach jedem Kurs freigegeben;
//   - Fortsetzen: der Laufstand (RUN_KEY) wächst nach jedem fertigen Kurs, ein neuer Lauf mit resume überspringt die fertigen
//     Kurse ganz (kein /tree, kein RookHub-GET), der angefangene Kurs holt nur fehlende Studies, am Ende ist der Stand weg;
//   - „Neu von vorn" fängt wieder bei Kurs 1 an;
//   - das Popup bietet „Fortsetzen ab Kurs n/55" und „Neu von vorn" an und schickt resume mit.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '..', 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const L2 = require('../extension/lib/chessly2-course.js');
const B = 'https://cag.chessly.com/beta';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const N = 55;
const nr = (i) => String(i).padStart(12, '0');
const KURSE = Array.from({ length: N }, (_, i) => ({ id: 'c0000000-0000-4000-8000-' + nr(i), name: 'Course ' + (i + 1) }));
// Je Kurs zwei Studies; die Züge tragen die Study-Id als Variante, damit jede Study eine eigene Linie ergibt.
const SID = KURSE.map((_, i) => ['5' + String(i).padStart(7, '0') + '-0000-4000-8000-00000000000' + 1, '5' + String(i).padStart(7, '0') + '-0000-4000-8000-00000000000' + 2]);
const kursVon = (url) => KURSE.findIndex((c) => url.includes(c.id));
const studyKurs = (url) => SID.findIndex((ss) => ss.some((s) => url.includes(s)));
const baum = (i) => ({ chapters: [{ id: 'k' + i, name: 'Chapter', index: 0, studies: SID[i].map((id, k) => ({ id, name: 'Study ' + k, index: k, tiles: [{ kind: 'learn' }] })) }] });
const zuege = (sid) => JSON.stringify({ [START]: [{ fen: START, san: sid.endsWith('1') ? 'e4' : 'd4', nextFen: E4, variationId: sid, variationIndex: 1 }] });

function welt(opts) {
  const o = opts || {};
  const msgListeners = [], runtimeListeners = [], changed = [];
  const store = Object.assign({ rookhubConfig: { url: 'https://rh.test', token: 'rkh_x' } }, o.store || {});
  const rookhub = [], chessly = [];
  const gespeichert = new Map(o.gespeichert || []);   // Kurs-Id → PGN in RookHub
  const el = () => ({ style: {}, setAttribute() {}, addEventListener() {}, append() {}, replaceChildren() {}, remove() {} });
  const ctx = {
    console, Promise, JSON, Math, Date, Map, Set, Array, Object, String, Number, Error, RegExp, Infinity,
    setTimeout: (fn) => { fn(); return 1; },
    navigator: { languages: ['de'] },
    location: { origin: 'https://chessly.com', pathname: '/home' },
    document: { body: { appendChild() {} }, createElement: el, getElementById: () => null },
    addEventListener: (type, fn) => { if (type === 'message') msgListeners.push(fn); },
    fetch: async (url, init) => {
      chessly.push({ url, init });
      if (o.chessly) { const r = o.chessly(url, chessly.length); if (r) return { status: r.status, text: async () => r.text, headers: { get: () => null } }; }
      let text = '';
      if (url === B + '/users/current/access') text = JSON.stringify({ mode: 'subscription' });
      else if (url === B + '/openings/courses') text = JSON.stringify(KURSE);
      else if (url === B + '/legacy/courses') text = '[]';
      else if (/\/tree$/.test(url)) text = JSON.stringify(baum(kursVon(url)));
      else if (/\/moves$/.test(url)) text = zuege(SID[studyKurs(url)].find((s) => url.includes(s)));
      else if (/\/comments$/.test(url)) text = '{}';
      else return { status: 404, text: async () => '', headers: { get: () => null } };
      return { status: 200, text: async () => text, headers: { get: () => null } };
    },
    chrome: {
      storage: {
        local: {
          get: (keys, cb) => { const out = {}; for (const k of [].concat(keys)) if (k in store) out[k] = JSON.parse(JSON.stringify(store[k])); cb(out); },
          set: (obj) => { Object.assign(store, JSON.parse(JSON.stringify(obj))); },
          remove: (k) => { delete store[k]; },
        },
        onChanged: { addListener: (fn) => changed.push(fn) },
      },
      runtime: {
        id: 'ext', lastError: null,
        getManifest: () => manifest,
        onMessage: { addListener: (fn) => runtimeListeners.push(fn) },
        sendMessage: (msg, cb) => {
          rookhub.push(msg);
          let antwort;
          const cid = (msg.url.match(/courseId=([0-9a-f-]+)/) || [])[1];
          if (msg.method === 'GET') antwort = gespeichert.has(cid) ? { found: true, pgn: gespeichert.get(cid) } : { found: false };
          else if (/course-import$/.test(msg.url)) { const b = JSON.parse(msg.body); gespeichert.set(b.courseId, b.pgn); antwort = { created: true, name: b.courseName }; }
          else antwort = {};
          setImmediate(() => cb({ ok: true, status: 200, body: antwort }));
        },
      },
    },
  };
  ctx.self = ctx; ctx.window = ctx;
  vm.createContext(ctx);
  const eigen = manifest.content_scripts.find((cs) => !cs.world && cs.js.includes('chessly2-activity.js'));
  for (const f of eigen.js) vm.runInContext(fs.readFileSync(path.join(EXT, f), 'utf8'), ctx, { filename: f });
  const send = (action, extra) => { let out; runtimeListeners[0](Object.assign({ type: 'rc-chessly2', action }, extra || {}), {}, (r) => { out = r; }); return out; };
  const fertig = async () => { const bis = Date.now() + 20000; while (send('state').busy && Date.now() < bis) await new Promise((r) => setImmediate(r)); return send('state'); };
  return { ctx, send, fertig, rookhub, chessly, store, gespeichert, zahl: () => ({ msg: msgListeners.length, runtime: runtimeListeners.length, changed: changed.length }) };
}

const trees = (w) => w.chessly.filter((c) => /\/tree$/.test(c.url)).map((c) => kursVon(c.url));
const rhGets = (w) => w.rookhub.filter((m) => m.method === 'GET').length;

test('55 Kurse: nichts vervielfacht sich, je Kurs zwei GET (vor dem Holen, vor dem Senden) und ein POST, Kursstrukturen nicht festgehalten, Stand am Ende weg', async () => {
  const w = welt();
  const vorher = w.zahl();
  w.send('crawlAll');
  const st = await w.fertig();
  assert.strictEqual(st.ok, true, st.status);
  assert.match(st.status, /55 Kurse geprüft: 55 geholt/);
  assert.deepStrictEqual(w.zahl(), vorher, 'keine neuen Listener während des Laufs');
  assert.strictEqual(rhGets(w), 2 * N);
  assert.strictEqual(w.rookhub.filter((m) => m.method === 'POST' && /course-import$/.test(m.url)).length, N);
  // Nachrichten an den Worker bleiben klein: das gesendete PGN je Kurs, nie das aller Kurse.
  const groesste = Math.max(...w.rookhub.map((m) => (m.body || '').length));
  assert.ok(groesste < 3000, 'größte Nachricht ' + groesste);
  assert.strictEqual(w.store[L2.RUN_KEY], undefined);
  // Die Struktur der fertigen Kurse ist freigegeben: ein zweiter Lauf im selben Tab holt /tree erneut, statt 55 Bäume
  // im Speicher zu halten.
  assert.strictEqual(trees(w).length, N);
  w.send('crawlAll');
  const st2 = await w.fertig();
  assert.match(st2.status, /55 schon aktuell/);
  assert.strictEqual(trees(w).length, 2 * N);
  assert.deepStrictEqual(w.zahl(), vorher);
});

test('Abbruch bei Kurs 34 → Fortsetzen überspringt 33 Kurse ohne Abruf, Kurs 34 holt nur die fehlende Study', async () => {
  // Erster Lauf: in Kurs 34 (Index 33) liefert die zweite Study eine unerwartete Antwort → Abbruch nach dem Sichern der ersten.
  const w1 = welt({ chessly: (url) => (url.endsWith(SID[33][1] + '/moves') ? { status: 200, text: '{"message":"Your account has been banned"}' } : null) });
  w1.send('crawlAll');
  const st1 = await w1.fertig();
  assert.strictEqual(st1.ok, false);
  const lauf = w1.store[L2.RUN_KEY];  assert.strictEqual(lauf.total, N);
  assert.deepStrictEqual(lauf.done, KURSE.slice(0, 33).map((c) => c.id));
  assert.deepStrictEqual(L2.resumeInfo(lauf, Date.now()), { next: 34, done: 33, total: N, at: lauf.updatedAt });

  // Zweiter Lauf (Tab neu geladen, Firefox neu gestartet): derselbe Speicher, RookHub kennt die Kurse 1–33 und Kurs 34 halb.
  const w2 = welt({ store: { [L2.RUN_KEY]: lauf }, gespeichert: w1.gespeichert });
  w2.send('crawlAll', { resume: true });
  const st2 = await w2.fertig();
  assert.strictEqual(st2.ok, true, st2.status);
  assert.deepStrictEqual(trees(w2), Array.from({ length: N - 33 }, (_, i) => i + 33), 'nur ab Kurs 34 ein /tree');
  assert.strictEqual(rhGets(w2), 2 * (N - 33), 'kein RookHub-GET für die 33 fertigen Kurse');
  const studyAbrufe = w2.chessly.filter((c) => /\/moves$/.test(c.url)).map((c) => c.url);
  assert.ok(!studyAbrufe.some((u) => u.includes(SID[33][0])), 'die schon gesicherte Study von Kurs 34 nicht erneut');
  assert.ok(studyAbrufe.some((u) => u.includes(SID[33][1])));
  assert.match(st2.status, /55 Kurse geprüft \(33 schon im früheren Lauf fertig\)/);
  assert.strictEqual(w2.store[L2.RUN_KEY], undefined, 'vollständiger Lauf löscht den Stand');
});

test('Neu von vorn: ignoriert den alten Stand und beginnt bei Kurs 1', async () => {
  const alt = { startedAt: Date.now() - 1000, updatedAt: Date.now() - 500, total: N, done: KURSE.slice(0, 10).map((c) => c.id) };
  const w = welt({ store: { [L2.RUN_KEY]: alt } });
  w.send('crawlAll', { resume: false });
  await w.fertig();
  assert.strictEqual(trees(w)[0], 0);
  assert.strictEqual(trees(w).length, N);
});

test('Stopp hält den Stand der fertigen Kurse', async () => {
  let w;
  w = welt({ chessly: (url) => { if (url.endsWith(SID[5][0] + '/moves')) w.send('stop'); return null; } });
  w.send('crawlAll');
  await w.fertig();
  assert.strictEqual(w.store[L2.RUN_KEY].done.length, 5);
});

test('Worker: eine hängende RookHub-Anfrage endet nach FETCH_TIMEOUT_MS mit einem Fehler statt nie', async () => {
  const listeners = [];
  const uhren = [];
  let abgebrochen = false;
  const nop = { addListener() {} };
  const ctx = vm.createContext({
    URL, atob, console, Date, navigator: { userAgent: 'test' },
    AbortController,
    setTimeout: (fn, ms) => { uhren.push({ fn, ms }); return uhren.length; },
    clearTimeout() {},
    fetch: (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => { abgebrochen = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
    }),
    chrome: {
      runtime: { id: 'ext', onMessage: { addListener: (fn) => listeners.push(fn) }, onInstalled: nop, getURL: (p) => p },
      tabs: { onUpdated: nop, onRemoved: nop },
      action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
      storage: { local: { get: (k, cb) => cb({ rookhubConfig: { url: 'https://rh.test', token: 'rkh_x' } }), set() {} } },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(EXT, 'background.js'), 'utf8'), ctx, { filename: 'background.js' });
  const antwort = new Promise((resolve) => {
    for (const fn of listeners) fn({ type: 'rookhub-fetch', url: 'https://rh.test/api/x', method: 'GET', expect: 'json' }, { id: 'ext' }, resolve);
  });
  await new Promise((r) => setImmediate(r));
  const uhr = uhren.find((u) => u.ms === 5 * 60 * 1000);
  assert.ok(uhr, 'Zeitlimit gesetzt');
  uhr.fn();
  const r = await antwort;
  assert.ok(abgebrochen);
  assert.deepStrictEqual([r.ok, r.error], [false, 'timeout after 300 s']);
});

test('resumeInfo: nur ein angefangener, nicht zu alter Lauf lohnt das Fortsetzen', () => {
  const jetzt = Date.UTC(2026, 11, 19, 22);
  const ids = KURSE.map((c) => c.id);
  const lauf = (done, alter) => ({ startedAt: jetzt - alter - 1000, updatedAt: jetzt - alter, total: N, done: ids.slice(0, done) });
  assert.deepStrictEqual(L2.resumeInfo(lauf(33, 60000), jetzt), { next: 34, done: 33, total: N, at: jetzt - 60000 });
  assert.strictEqual(L2.resumeInfo(lauf(0, 0), jetzt), null, 'nichts fertig');
  assert.strictEqual(L2.resumeInfo(lauf(N, 0), jetzt), null, 'alles fertig');
  assert.strictEqual(L2.resumeInfo(lauf(10, L2.RUN_MAX_AGE_MS + 1), jetzt), null, 'zu alt');
  assert.strictEqual(L2.resumeInfo(null, jetzt), null);
  assert.strictEqual(L2.resumeInfo({ done: 'x', total: 5 }, jetzt), null);
  // Doppelte und fremde Einträge zählen nicht.
  assert.strictEqual(L2.resumeInfo(Object.assign(lauf(3, 0), { done: [ids[0], ids[0], 'kaputt', ids[1]] }), jetzt).done, 2);
  const neu = L2.startRun(lauf(33, 0), false, jetzt);
  assert.deepStrictEqual(neu.done, []);
  assert.strictEqual(L2.startRun(lauf(33, 0), true, jetzt).done.length, 33);
  assert.deepStrictEqual(L2.markRunDone(L2.markRunDone(neu, ids[0].toUpperCase(), jetzt), ids[0], jetzt).done, [ids[0]]);
});

test('Popup: „Fortsetzen ab Kurs 34/55" und „Neu von vorn" schicken resume mit; ohne Stand die gewohnte Rückfrage', async () => {
  const lauf = { startedAt: Date.now() - 2000, updatedAt: Date.now() - 1000, total: N, done: KURSE.slice(0, 33).map((c) => c.id) };
  async function popup(store) {
    const els = new Map();
    const el = (id) => {
      if (!els.has(id)) {
        const e = { id, style: {}, textContent: '', disabled: false, children: [], listeners: {},
          addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
          replaceChildren(...k) { this.children = k; }, append(...k) { this.children.push(...k); },
          click() { for (const fn of this.listeners.click || []) fn(); } };
        els.set(id, e);
      }
      return els.get(id);
    };
    const gesendet = [];
    const i18n = require('../extension/lib/i18n.js');
    const ctx = {
      console, Promise, JSON, Math, Date, Map, Set, Array, Object, String, Number, Error, RegExp,
      setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
      document: { getElementById: el, createElement: () => el('neu' + Math.random()) },
      window: { addEventListener() {} },
      repaintHooks: [], rcLang: 'de', DISCORD_URL: 'x',
      t: (k, p) => i18n.rcTranslate('de', k, p),
      getActiveTab: async () => ({ id: 7, url: 'https://chessly.com/home' }),
      ensureImportAccess: async () => true, manifestScripts: () => [], downloadCoursePgn() {},
      chrome: {
        runtime: { lastError: null },
        storage: { local: { get: (k, cb) => cb({ [k]: store[k] }), remove() {} }, onChanged: { addListener() {} } },
        tabs: { sendMessage: (id, msg, cb) => { gesendet.push(msg); cb({ site: 'chessly2', onCourse: false, catalogCount: N }); } },
        scripting: { executeScript: async () => {} },
      },
    };
    ctx.self = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(EXT, 'lib/chessly2-course.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.join(EXT, 'popup-chessly.js'), 'utf8'), ctx);
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    el('cl-crawlall').click();
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    const zeile = el('cl-warn').children.find((k) => k.className === 'ci-alert-row');
    return { gesendet, warn: el('cl-warn'), knoepfe: zeile ? zeile.children : [] };
  }
  const mit = await popup({ [L2.RUN_KEY]: lauf });
  assert.deepStrictEqual(mit.knoepfe.map((k) => k.textContent), ['Fortsetzen ab Kurs 34/55', 'Neu von vorn', 'Abbrechen']);
  assert.ok(mit.warn.children.some((k) => /nach 33 von 55 Kursen/.test(k.textContent)));
  mit.knoepfe[0].click();
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(mit.gesendet.filter((m) => m.action === 'crawlAll').map((m) => m.resume), [true]);
  const neu = await popup({ [L2.RUN_KEY]: lauf });
  neu.knoepfe[1].click();
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(neu.gesendet.filter((m) => m.action === 'crawlAll').map((m) => m.resume), [false]);
  const ohne = await popup({});
  assert.strictEqual(ohne.knoepfe.length, 2);
  assert.ok(!ohne.knoepfe.some((k) => /Fortsetzen/.test(k.textContent)));
});
