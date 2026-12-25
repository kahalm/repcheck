'use strict';

// „Token von Hand" → Speichern (popup-connection.js): geprüft wird zuerst, gespeichert erst nach einer erfolgreichen
// Prüfung. Ein Popup endet beim Klick daneben mitten im Ablauf — bis dahin darf an der bisherigen Verbindung nichts geändert
// sein. Getestet wird die ausgelieferte Datei mit Attrappen.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'extension', 'popup-connection.js'), 'utf8');

function ladePopup({ gespeichert, pruefung }) {
  const store = {};
  if (gespeichert !== undefined) store.rookhubConfig = gespeichert;
  const handler = {};
  const el = (id) => ({ id, value: '', textContent: '', disabled: false, href: '', style: {},
    addEventListener: (ev, fn) => { handler[id + ':' + ev] = fn; } });
  const els = {};
  const document = { getElementById: (id) => (els[id] = els[id] || el(id)) };
  const chrome = {
    storage: { local: {
      get: (k, cb) => cb({ [k]: store[k] }),
      set: (o, cb) => { Object.assign(store, JSON.parse(JSON.stringify(o))); cb && cb(); },
      remove: (k, cb) => { delete store[k]; cb && cb(); },
    } },
    runtime: { sendMessage: (m, cb) => cb(null), lastError: null },
  };
  const geprueft = [];
  const stubs = {
    document, chrome,
    t: (k) => k,
    repaintHooks: [],
    checkRookhubConnection: async (cfg) => { geprueft.push({ cfg, gespeichert: store.rookhubConfig }); return pruefung(cfg); },
    refreshStatus: () => {},
    getActiveTab: async () => null,
    showSettings: () => {},
    self: {},
  };
  const namen = Object.keys(stubs);
  new Function(...namen, SRC)(...namen.map((n) => stubs[n]));
  return { store, els, geprueft, speichern: () => handler['conn-save:click']() };
}

const ALT = { url: 'https://rookhub.oberschmid.homes', token: 'rkh_alt', tokenId: 7 };

test('scheitert die Prüfung (401), bleibt die alte Config samt tokenId stehen — auch während der Prüfung', async () => {
  const p = ladePopup({ gespeichert: ALT, pruefung: async () => { throw new Error('err.tokenInvalid'); } });
  p.els['conn-url'].value = 'rookhub.oberschmid.home';   // Tippfehler
  p.els['conn-token'].value = 'rkh_neu';
  await p.speichern();
  assert.deepStrictEqual(p.geprueft, [{ cfg: { url: 'https://rookhub.oberschmid.home', token: 'rkh_neu' }, gespeichert: ALT }]);
  assert.deepStrictEqual(p.store.rookhubConfig, ALT);
  assert.strictEqual(p.els['conn-state'].textContent, 'popup.conn.failed');
});

test('Popup während der Prüfung geschlossen: die bisherige Verbindung bleibt', async () => {
  const p = ladePopup({ gespeichert: ALT, pruefung: () => new Promise(() => {}) });   // Antwort kommt nie
  p.els['conn-url'].value = 'https://haengt.example';
  p.els['conn-token'].value = 'rkh_neu';
  p.speichern();
  await new Promise((r) => setTimeout(r, 5));
  assert.strictEqual(p.geprueft.length, 1, 'Prüfung läuft');
  assert.deepStrictEqual(p.store.rookhubConfig, ALT);
});

test('ohne vorherige Config bleibt nach einem Fehlschlag nichts gespeichert', async () => {
  const p = ladePopup({ pruefung: async () => { throw new Error('invalid json'); } });
  p.els['conn-url'].value = 'https://falsch.example';
  p.els['conn-token'].value = 'rkh_neu';
  await p.speichern();
  assert.ok(!('rookhubConfig' in p.store), 'ungeprüfter Token blieb gespeichert');
  assert.strictEqual(p.els['conn-state'].textContent, 'popup.conn.errNotRookhub');
});

test('Erfolg: die neue Config bleibt, das Token-Feld wird geleert', async () => {
  const p = ladePopup({ gespeichert: ALT, pruefung: async () => [] });
  p.els['conn-url'].value = 'https://rookhub.oberschmid.homes';
  p.els['conn-token'].value = 'rkh_neu';
  await p.speichern();
  assert.deepStrictEqual(p.store.rookhubConfig, { url: 'https://rookhub.oberschmid.homes', token: 'rkh_neu' });
  assert.strictEqual(p.els['conn-token'].value, '');
  assert.strictEqual(p.els['conn-state'].textContent, 'popup.conn.connected');
});
