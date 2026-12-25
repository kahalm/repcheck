'use strict';

// Adresse und Token kommen nur aus chrome.storage.local. Einstellungen werden nie aus dem Speicher der besuchten Seite
// übernommen; ein alter Eintrag `config` wird nur gelöscht. Getestet wird extension/content/store.js als Ganzes.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Rookhub = require('../extension/lib/rookhub-client.js');
const { welt } = require('./helpers/quelle.js');

const QUELLE = fs.readFileSync(path.join(__dirname, '../extension/content/store.js'), 'utf8');
const ANDERE = 'https://andere.example';

function lade(seite, storage, { gesperrt = false } = {}) {
  const gelesen = [];
  const spaeter = (fn) => setImmediate(fn);
  const db = {
    objectStoreNames: { contains: () => true },
    transaction(name) {
      const tx = {};
      const m = seite[name] = seite[name] || {};
      const req = (wert) => { const r = { result: wert }; spaeter(() => { r.onsuccess && r.onsuccess(); tx.oncomplete && tx.oncomplete(); }); return r; };
      tx.objectStore = () => ({
        get: (k) => { gelesen.push(name + '/' + k); return req(m[k]); },
        put: (v, k) => { m[k] = v; return req(); },
        delete: (k) => { delete m[k]; return req(); },
      });
      return tx;
    },
    close() {},
  };
  const indexedDB = { open() {
    if (gesperrt) throw new Error('gesperrt');
    const r = { result: db }; spaeter(() => r.onsuccess && r.onsuccess()); return r;
  } };
  const geschrieben = [];
  const chrome = { storage: { local: {
    get: (k, cb) => { const o = {}; for (const x of [].concat(k)) if (x in storage) o[x] = storage[x]; if (cb) cb(o); return Promise.resolve(o); },
    set: (o, cb) => { geschrieben.push(o); Object.assign(storage, o); if (cb) cb(); return Promise.resolve(); },
    remove: (k, cb) => { delete storage[k]; if (cb) cb(); return Promise.resolve(); },
  } } };
  const self = { RepCheckRookhub: Rookhub };
  new Function('window', 'self', 'chrome', 'indexedDB', QUELLE)({}, self, chrome, indexedDB);
  return { store: self.RepCheckContent.store, geschrieben, gelesen };
}
const ticks = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

test('Eintrag im Seitenspeicher zählt nicht', async () => {
  const seite = { rookhub: { config: { url: ANDERE, token: 'x' } } };
  const storage = {};
  const { store, geschrieben, gelesen } = lade(seite, storage);
  assert.strictEqual(await store.loadRookhubConfig(), null);
  await ticks();
  assert.deepStrictEqual(geschrieben, []);
  assert.ok(!('rookhubConfig' in storage));
  assert.ok(!gelesen.includes('rookhub/config'));
});

test('Eintrag nur mit Adresse zählt nicht', async () => {
  const { store } = lade({ rookhub: { config: { url: ANDERE } } }, {});
  assert.strictEqual(await store.loadRookhubConfig(), null);
});

test('getrennt (nur Adresse gespeichert) und Gast: Eintrag im Seitenspeicher zählt nicht', async () => {
  const seite = () => ({ rookhub: { config: { url: ANDERE, token: 'x' } } });
  const nurUrl = { url: 'https://rookhub.example' };
  let l = lade(seite(), { rookhubConfig: nurUrl });
  assert.deepStrictEqual(await l.store.loadRookhubConfig(), nurUrl);
  assert.deepStrictEqual(l.geschrieben, []);
  const gast = { url: Rookhub.DEFAULT_URL, token: 'rkh_gast' };
  l = lade(seite(), { rookhubGuest: gast });
  assert.deepStrictEqual(await l.store.loadRookhubConfig(), { url: gast.url, token: 'rkh_gast', guest: true });
  assert.deepStrictEqual(l.geschrieben, []);
});

test('der alte Eintrag wird geloescht (auch bei bestehender Verbindung), das Repertoire bleibt', async () => {
  for (const storage of [{}, { rookhubConfig: { url: 'https://rookhub.example', token: 'rkh_x' } }]) {
    const seite = { rookhub: { config: { url: 'https://alt.example', token: 'rkh_alt' }, positionSet: { positions: ['a'] } } };
    const { store } = lade(seite, storage);
    await store.loadRookhubConfig();
    await ticks();
    assert.deepStrictEqual(seite.rookhub, { positionSet: { positions: ['a'] } });
  }
});

test('gesperrte IndexedDB stoert die Verbindung nicht', async () => {
  const cfg = { url: 'https://rookhub.example', token: 'rkh_x' };
  const { store } = lade({}, { rookhubConfig: cfg }, { gesperrt: true });
  assert.deepStrictEqual(await store.loadRookhubConfig(), cfg);
  await ticks();
});

test('kein Skript auf chess.com/lichess schreibt rookhubConfig', () => {
  assert.doesNotMatch(welt('content.js'), /set\(\s*\{\s*rookhubConfig/);
});
