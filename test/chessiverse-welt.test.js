'use strict';

// chessiverse als Ganzes: die Skripte der Seite aus dem Manifest in einer vm, mit nachgebauter IndexedDB, chessiverse-API und
// RookHub. Vor dem Klick auf „Kurs holen" liest RepCheck weder die Anmeldung der Seite noch ihre Kursliste, und ein nur
// teilweise geladener Kurs ersetzt keinen vollständigeren in RookHub.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '..', 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const SKRIPTE = manifest.content_scripts.find((cs) => cs.js.includes('chessiverse-activity.js')).js;
const UUID = '96dc17bd-592f-4274-afa8-b024b48dc039';
const KEYS = [UUID, 'waywardcounter'];
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -';

const kapitel = (n, zuege, packId = 'p1') => ({ key: 'chapter:u:' + packId + ':' + n, courseKeys: KEYS, packId, data: '[Event "K' + n + '"]\n\n' + zuege + ' *' });
const inhalt = (titel, packId = 'p1', version = '3') => ({ key: 'bootstrap:reader:' + version, courseKeys: KEYS, packId,
  data: { manifest: { courseId: UUID, sourceVersion: version, packId, chapters: titel.map((title, i) => ({ id: String(i), title })) } } });

function welt({ content = [], gespeichert = null, pfad = '/courses/waywardcounter/study', titel = 'Wayward' } = {}) {
  const geoeffnet = [], abrufe = [], rookhub = [], listeners = [];
  const daten = {
    'chessiverse-course-content': { content },
    firebaseLocalStorageDb: { firebaseLocalStorage: [{ fbase_key: 'firebase:authUser:x', value: { uid: 'u', stsTokenManager: { accessToken: 'geheim', expirationTime: Date.now() + 3600000 } } }] },
  };
  const spaeter = (req, name, result) => { req.result = result; setImmediate(() => req[name] && req[name]()); return req; };
  const indexedDB = {
    databases: async () => Object.keys(daten).map((name) => ({ name })),
    open: (name) => {
      geoeffnet.push(name);
      const stores = daten[name] || {};
      return spaeter({}, 'onsuccess', {
        objectStoreNames: { contains: (s) => s in stores }, close() {},
        transaction: () => ({ objectStore: (s) => ({ getAll: () => spaeter({}, 'onsuccess', stores[s]) }) }),
      });
    },
  };
  const explorer = { title: titel, positions: [START], uciMoves: ['e2e4', 'e7e5'], games: [{ id: '0', title: 'Kapitel A', rootFen: START }],
    nodes: [[-1, 0, -1, 0, 0], [0, 0, 0, 0, 0], [1, 0, 1, 0, 0]] };
  const fetch = async (url) => {
    abrufe.push(url);
    const data = /explorer-courses$/.test(url) ? [{ shortName: 'waywardcounter', title: titel, courseId: UUID }] : explorer;
    return { ok: true, status: 200, json: async () => ({ data }) };
  };
  const speicher = { rcLang: 'de', rookhubConfig: { url: 'https://rh.test', token: 'rkh_x' } };
  const chrome = {
    storage: { local: {
      get: (keys, cb) => { const out = {}; for (const k of [].concat(keys)) if (k in speicher) out[k] = speicher[k]; cb(out); },
      set: (o, cb) => { Object.assign(speicher, o); if (cb) cb(); }, remove: (k, cb) => { delete speicher[k]; if (cb) cb(); },
    }, onChanged: { addListener() {} } },
    runtime: { id: 'x', lastError: null, getManifest: () => manifest, onMessage: { addListener: (f) => listeners.push(f) },
      sendMessage: (msg, cb) => {
        rookhub.push(msg);
        const antwort = msg.method === 'GET'
          ? (gespeichert == null ? { found: false } : { found: true, pgn: gespeichert })
          : { created: gespeichert == null, name: 'Wayward' };
        setImmediate(() => cb({ ok: true, status: 200, body: antwort }));
      } },
  };
  const location = { pathname: pfad, origin: 'https://chessiverse.com', href: 'https://chessiverse.com' + pfad };
  const ctx = vm.createContext({ indexedDB, fetch, chrome, location, navigator: { languages: ['de'], userAgent: 'Chrome/140' }, console, URL,
    TextEncoder, crypto, setTimeout, clearTimeout });
  ctx.window = ctx; ctx.self = ctx;
  for (const s of SKRIPTE) vm.runInContext(fs.readFileSync(path.join(EXT, s), 'utf8'), ctx, { filename: s });
  const send = (action) => { let r; for (const f of listeners) f({ type: 'rc-chessiverse', action }, {}, (x) => { r = x; }); return r; };
  const holen = async () => {
    send('fetch');
    for (let i = 0; i < 500 && send('state').busy; i++) await new Promise((r) => setImmediate(r));
    return send('state');
  };
  return { geoeffnet, abrufe, location, send, holen, posts: () => rookhub.filter((m) => m.method === 'POST').map((m) => JSON.parse(m.body)) };
}

test('Popup geöffnet: ohne Klick weder Anmeldung noch Kursliste der Seite; das Popup zeigt die Kennung', async () => {
  const w = welt({ content: [kapitel(0, '1. e4')] });
  const st = w.send('state');
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  w.send('state');
  assert.deepStrictEqual([w.geoeffnet, w.abrufe], [[], []]);
  assert.deepStrictEqual([st.onCourse, st.courseId, st.courseName], [true, 'waywardcounter', null]);
});

test('Kurs holen: liest dann den Namen (höchstens drei Abrufe); auf einem anderen Kurs gilt er nicht mehr', async () => {
  const w = welt({ content: [inhalt(['Kapitel A']), kapitel(0, '1. e4 { gut }')] });
  const st = await w.holen();
  assert.strictEqual(st.ok, true, st.status);
  assert.strictEqual(st.courseName, 'Wayward');
  assert.strictEqual(w.posts()[0].courseName, 'Wayward');
  assert.ok(w.abrufe.length <= 3);
  await w.holen();
  assert.strictEqual(w.abrufe.length, 1, 'der bekannte Name wird nicht noch einmal geholt');
  w.location.pathname = '/courses/anderer/study';
  assert.strictEqual(w.send('state').courseName, null);
  assert.strictEqual(w.abrufe.length, 1);
});

const partie = (black, zuege) => '[Event "Wayward"]\n[Black "' + black + '"]\n\n' + zuege + ' *';

test('nur ein Teil der Kapitel geladen: ein vollständigerer Stand in RookHub bleibt, ohne einen solchen wird mit Hinweis importiert', async () => {
  const content = [inhalt(['Kapitel A', 'Kapitel B', 'Kapitel C']), kapitel(0, '1. e4'), kapitel(2, '1. c4')];
  let w = welt({ content, gespeichert: [partie('Kapitel A', '1. e4'), partie('Kapitel B', '1. d4'), partie('Kapitel C', '1. c4')].join('\n\n') });
  let st = await w.holen();
  assert.deepStrictEqual([st.ok, w.posts().length], [false, 0]);
  assert.match(st.status, /schon vollständiger/);
  w = welt({ content });
  st = await w.holen();
  assert.strictEqual(st.ok, true, st.status);
  assert.match(st.status, /nur 2 von 3 Kapiteln/);
  assert.match(w.posts()[0].pgn, /\[Black "Kapitel C"\]\n(?:\[.*\]\n)*\n1\. c4/, 'Titel nach Kapitelnummer');
});

test('ohne passendes Manifest ist unbekannt, ob der Kurs ganz geladen ist: ein vollständigerer Stand in RookHub bleibt', async () => {
  const titel = ['Kapitel A', 'Kapitel B', 'Kapitel C'];
  const voll = [partie('Kapitel A', '1. e4'), partie('Kapitel B', '1. d4'), partie('Kapitel C', '1. c4')].join('\n\n');
  const faelle = {
    'kein Manifest': [kapitel(0, '1. e4')],
    'neuerer Stand angekündigt, vom alten nur ein Kapitel geladen': [inhalt(titel, 'p2', '4'), inhalt(titel), kapitel(0, '1. e4')],
    'neuerer Stand angekündigt, der alte ganz geladen': [inhalt(titel, 'p2', '4'), inhalt(titel.slice(0, 2)), kapitel(0, '1. e4'), kapitel(1, '1. d4')],
  };
  for (const [name, content] of Object.entries(faelle)) {
    const w = welt({ content, gespeichert: voll });
    const st = await w.holen();
    assert.deepStrictEqual([st.ok, w.posts().length], [false, 0], name);
    assert.match(st.status, /schon vollständiger/, name);
    const neu = welt({ content });
    assert.strictEqual((await neu.holen()).ok, true, name + ': erstes Holen geht durch');
    assert.strictEqual(neu.posts().length, 1);
  }
  // Fehlt in RookHub nichts, was der Browser nicht hat, wird auch ohne Manifest ersetzt.
  const w = welt({ content: [kapitel(0, '1. e4 e5')], gespeichert: partie('K0', '1. e4') });
  const st = await w.holen();
  assert.deepStrictEqual([st.ok, w.posts().length], [true, 1], st.status);
});

test('nur der Zugbaum ohne Kommentare da: ein Stand mit Kommentaren bleibt, einer ohne wird ersetzt', async () => {
  let w = welt({ gespeichert: partie('Kapitel A', '1. e4 { gut } e5') });
  let st = await w.holen();
  assert.deepStrictEqual([st.ok, w.posts().length], [false, 0]);
  assert.match(st.status, /schon vollständiger/);
  w = welt({ gespeichert: partie('Kapitel A', '1. e4') });
  st = await w.holen();
  assert.strictEqual(st.ok, true, st.status);
  assert.strictEqual(w.posts().length, 1);
});

test('unspielbare Züge im Kurs: die Meldung nennt, wie viele fehlen', async () => {
  const w = welt({ content: [inhalt(['Kapitel A']), kapitel(0, '1. e4 e5 2. Ke4 Nc6')] });
  assert.match((await w.holen()).status, /2 Züge konnten nicht gelesen werden/);
});
