'use strict';

// „Erneuern" neben „RookHub: Token ungültig oder abgelaufen." (v1.89.0): Knopf nur bei 401 eines echten Kontos, derselbe
// Verbinden-Ablauf wie in den Einstellungen (rookhub-pair), Abbruch/Fehler lassen alles stehen, kein automatischer Versuch.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '..', 'extension');
const lies = (rel) => fs.readFileSync(path.join(EXT, rel), 'utf8');
const SKRIPTE = [...lies('popup.html').matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
const RH = 'https://rookhub.example';
const MELDUNG = 'RookHub: Token ungültig oder abgelaufen.';

function element(id) {
  const el = {
    id, style: {}, dataset: {}, value: '', checked: false, disabled: false, textContent: '', className: '', href: '', title: '',
    kinder: [], horcher: {}, classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(typ, fn) { (el.horcher[typ] = el.horcher[typ] || []).push(fn); },
    querySelector: () => null, querySelectorAll: () => [], setAttribute(k, v) { el[k] = v; },
    replaceChildren(...k) { el.kinder = k; }, appendChild(k) { el.kinder.push(k); return k; }, append(...k) { el.kinder.push(...k); },
    scrollIntoView() {}, select() {}, getAttribute: () => null,
    klick() { for (const fn of el.horcher.click || []) fn({ preventDefault() {} }); },
  };
  return el;
}

// repertoires(token) → Worker-Antwort (oder Promise); pair = Antworten auf rookhub-pair / rookhub-pair-state der Reihe nach.
async function popup({ storage, repertoires, pair = [], pairState = { state: 'idle' }, url = 'https://www.chessable.com/course/1/' }) {
  const elemente = {}, gesendet = [], takte = [];
  let stand = pairState;
  const antwort = async (msg) => {
    if (msg.type === 'rookhub-fetch' && /\/repertoires/.test(msg.url)) return repertoires(String(msg.headers.Authorization).replace('Bearer ', ''));
    if (msg.type === 'rookhub-fetch' && /\/extension\/guest$/.test(msg.url)) return { ok: false, status: 503, body: null };
    if (msg.type === 'rookhub-fetch') return { ok: true, status: 204, body: null };
    if (msg.type === 'rc-video' && msg.action === 'available') return { available: true, reason: 'ok' };
    if (msg.type === 'rc-video') return { running: false, queue: [], current: null, done: [], errors: [] };
    if (msg.type === 'rookhub-pair' || msg.type === 'rookhub-pair-state') {
      if ((msg.type === 'rookhub-pair' || msg.poll) && pair.length) stand = pair.shift();
      if (stand.state === 'done' && stand.cfg) storage.rookhubConfig = stand.cfg;
      return stand;
    }
    return undefined;
  };
  const chrome = {
    storage: {
      local: {
        get: (keys, cb) => { const out = {}; for (const k of (Array.isArray(keys) ? keys : [keys])) if (k in storage) out[k] = JSON.parse(JSON.stringify(storage[k])); setImmediate(() => cb(out)); },
        set: (obj, cb) => { Object.assign(storage, obj); if (cb) setImmediate(cb); },
        remove: (k, cb) => { delete storage[k]; if (cb) setImmediate(cb); },
      },
      onChanged: { addListener() {} },
    },
    runtime: {
      lastError: null, getManifest: () => JSON.parse(lies('manifest.json')), getURL: (p) => 'chrome-extension://x/' + p,
      sendMessage: (msg, cb) => { gesendet.push(msg); antwort(msg).then((a) => { if (cb) setImmediate(() => cb(a)); }); },
    },
    tabs: { query: async () => [{ id: 7, url }], create() {}, sendMessage: (id, m, cb) => { if (cb) setImmediate(() => cb(null)); } },
    scripting: { executeScript: async () => [{ result: true }] },
  };
  const document = {
    getElementById: (id) => (elemente[id] = elemente[id] || element(id)),
    querySelector: () => null, querySelectorAll: () => [], createElement: () => element(), documentElement: {}, execCommand() {},
  };
  const ctx = vm.createContext({
    chrome, document, navigator: { languages: ['de'], userAgent: 'Chrome/140', clipboard: { writeText: async () => {} } },
    window: { addEventListener() {}, close() {} }, console, Intl, URL, Date,
    setInterval: (fn, ms) => { takte.push({ fn, ms }); return takte.length; }, clearInterval: (id) => { if (takte[id - 1]) takte[id - 1].aus = true; },
    setTimeout: (fn) => setImmediate(fn), clearTimeout() {},
  });
  ctx.self = ctx;
  for (const s of SKRIPTE) vm.runInContext(lies(s), ctx, { filename: s });
  const ruhe = async () => { for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r)); };
  await ruhe();
  const el = (id) => elemente[id] || element(id);
  return {
    el, gesendet, ruhe, storage,
    knopf: () => el('status-side').kinder.find((k) => k.id === 'renew-token') || null,
    text: () => el('status-text').textContent,
    poll: async () => { for (const x of takte.filter((y) => y.ms === 900 && !y.aus)) x.fn(); await ruhe(); },
    pairs: () => gesendet.filter((m) => m.type === 'rookhub-pair'),
  };
}

const KONTO = () => ({ rookhubConfig: { url: RH, token: 'rkh_alt', tokenId: 7 }, rcVideoArchiv: { queue: [{ vimeoId: '1' }] }, crawlDelay: { minMs: 5000, maxMs: 9000 } });
const nurNeu = (tok) => (tok === 'rkh_neu' ? { ok: true, status: 200, body: [{ id: 1, name: 'Weiss' }] } : { ok: false, status: 401, body: null });

test('401 beim Konto: Knopf steht neben der Meldung, nichts startet von selbst', async () => {
  const p = await popup({ storage: KONTO(), repertoires: nurNeu });
  assert.strictEqual(p.text(), MELDUNG);
  assert.strictEqual(p.knopf().textContent, 'Erneuern');
  assert.strictEqual(p.knopf().disabled, false);
  assert.strictEqual(p.el('renew-state').style.display, 'none');
  assert.strictEqual(p.pairs().length, 0);
});

test('kein Knopf bei Netzfehler, 403, 5xx, gültigem Token und ohne Verbindung', async () => {
  for (const a of [{ ok: false, status: 0, error: 'Failed to fetch' }, { ok: false, status: 403, body: null }, { ok: false, status: 500, body: null },
    { ok: false, status: 502, error: 'invalid json' }, { ok: true, status: 200, body: [] }, undefined]) {
    const p = await popup({ storage: KONTO(), repertoires: () => a });
    assert.strictEqual(p.knopf(), null, JSON.stringify(a));
  }
  assert.strictEqual((await popup({ storage: {}, repertoires: nurNeu })).knopf(), null, 'ohne Verbindung');
});

test('Klick: vorhandener Ablauf mit der gespeicherten Adresse; Erfolg lädt Status und Videos neu, Meldung und Knopf weg', async () => {
  const p = await popup({ storage: KONTO(), repertoires: nurNeu,
    pair: [{ state: 'waitingLogin' }, { state: 'done', cfg: { url: RH, token: 'rkh_neu', tokenId: 8 }, guestMerge: null }] });
  p.el('conn-url').value = 'https://halb-getippt';
  const videosVorher = p.gesendet.filter((m) => m.action === 'available').length;
  p.knopf().klick();
  p.knopf().klick();   // Doppelklick → trotzdem nur ein Vorgang
  await p.ruhe();
  assert.deepStrictEqual(p.pairs().map((m) => m.url), [RH]);
  assert.strictEqual(p.knopf().disabled, true);
  assert.strictEqual(p.el('conn-pair').disabled, true, 'auch der Knopf in den Einstellungen wartet');
  assert.match(p.el('renew-state').textContent, /bei RookHub anmelden/);
  assert.notStrictEqual(p.el('settings-box').style.display, 'block', 'ohne Umweg über die Einstellungen');
  await p.poll();
  assert.strictEqual(p.knopf(), null);
  assert.strictEqual(p.el('renew-state').style.display, 'none');
  assert.strictEqual(p.text(), 'RookHub verbunden · 1 Repertoire');
  assert.strictEqual(p.el('conn-pair').disabled, false);
  assert.ok(p.gesendet.filter((m) => m.action === 'available').length > videosVorher, 'Videos neu geprüft');
  assert.deepStrictEqual(p.storage.rcVideoArchiv, { queue: [{ vimeoId: '1' }] });
  assert.deepStrictEqual(p.storage.crawlDelay, { minMs: 5000, maxMs: 9000 });
});

test('Abbruch, Zeitablauf und Fehler: Meldung und Knopf bleiben, Grund steht darunter, Einstellungen unverändert', async () => {
  for (const [st, grund] of [[{ state: 'cancelled' }, /RookHub-Tab wurde geschlossen/], [{ state: 'timeout' }, /zu lange gedauert/],
    [{ state: 'error', error: 'auth' }, /Nicht bei RookHub angemeldet/], [{ state: 'error', error: 'HTTP 500' }, /HTTP 500/]]) {
    const storage = KONTO();
    const p = await popup({ storage, repertoires: nurNeu, pair: [{ state: 'waiting' }, st] });
    p.knopf().klick();
    await p.ruhe();
    await p.poll();
    assert.strictEqual(p.text(), MELDUNG);
    assert.strictEqual(p.knopf().disabled, false);
    assert.match(p.el('renew-state').textContent, grund);
    assert.deepStrictEqual(storage.rookhubConfig, { url: RH, token: 'rkh_alt', tokenId: 7 });
    await p.poll();
    assert.strictEqual(p.pairs().length, 1, 'keine Wiederholschleife');
  }
});

test('Neuer Token wird auch abgelehnt: Meldung und Knopf wieder da, kein zweiter Vorgang von selbst', async () => {
  const p = await popup({ storage: KONTO(), repertoires: () => ({ ok: false, status: 401, body: null }),
    pair: [{ state: 'done', cfg: { url: RH, token: 'rkh_neu', tokenId: 8 } }] });
  p.knopf().klick();
  await p.ruhe();
  assert.strictEqual(p.text(), MELDUNG);
  assert.strictEqual(p.knopf().disabled, false);
  assert.strictEqual(p.pairs().length, 1);
});

test('Popup war während der Anmeldung zu: beim nächsten Öffnen steht der Grund da; ein alter Abbruch nicht mehr', async () => {
  const frisch = await popup({ storage: KONTO(), repertoires: nurNeu, pairState: { state: 'cancelled', updatedAt: Date.now() } });
  assert.match(frisch.el('renew-state').textContent, /RookHub-Tab wurde geschlossen/);
  assert.strictEqual(frisch.el('conn-state').textContent, 'Verbunden', 'Einstellungen zeigen weiter den Zustand');
  const alt = await popup({ storage: KONTO(), repertoires: nurNeu, pairState: { state: 'cancelled', updatedAt: Date.now() - 3600000 } });
  assert.strictEqual(alt.el('renew-state').style.display, 'none');
  const gueltig = await popup({ storage: { rookhubConfig: { url: RH, token: 'rkh_neu' } }, repertoires: nurNeu, pairState: { state: 'cancelled', updatedAt: Date.now() } });
  assert.strictEqual(gueltig.el('renew-state').style.display, 'none', 'mit gültigem Token kein alter Grund');
});

test('verspätete 401 des alten Tokens überschreibt den neuen Stand nicht', async () => {
  let loslassen;
  const spaet = new Promise((r) => { loslassen = r; });
  const p = await popup({ storage: KONTO(), pairState: { state: 'waiting' },
    repertoires: (tok) => (tok === 'rkh_alt' ? spaet.then(() => ({ ok: false, status: 401, body: null })) : nurNeu(tok)),
    pair: [{ state: 'done', cfg: { url: RH, token: 'rkh_neu', tokenId: 8 } }] });
  await p.poll();
  assert.strictEqual(p.text(), 'RookHub verbunden · 1 Repertoire');
  loslassen();
  await p.ruhe();
  assert.strictEqual(p.text(), 'RookHub verbunden · 1 Repertoire');
  assert.strictEqual(p.knopf(), null);
});

test('Gast mit ungültigem Token: kein „Erneuern", sondern „Konto verbinden"', async () => {
  const p = await popup({ repertoires: () => ({ ok: false, status: 401, body: null }),
    storage: { rookhubConfig: { url: RH }, rookhubGuest: { url: RH, token: 'rkh_gast', tokenId: 1, username: 'g', createdAt: 1 }, rcGuestConsent: 'granted' } });
  assert.strictEqual(p.text(), MELDUNG);
  assert.strictEqual(p.knopf(), null);
  assert.strictEqual(p.el('status-side').kinder[0].textContent, 'Konto verbinden');
  assert.strictEqual(p.pairs().length, 0);
});

test('laufendes Verbinden mit einer anderen Adresse: das Adressfeld zeigt sie, gespeichert bleibt die bisherige', async () => {
  const p = await popup({ storage: KONTO(), repertoires: nurNeu, pairState: { state: 'waitingLogin', url: 'https://neu.example' } });
  assert.strictEqual(p.el('conn-url').value, 'https://neu.example');
  assert.strictEqual(p.storage.rookhubConfig.url, RH);
});

test('„Token von Hand": geprüft wird die eingetippte Adresse, als Prüfung gekennzeichnet, vor dem Speichern', async () => {
  let beimPruefen = null;
  const p = await popup({ storage: KONTO(), repertoires: (tok) => {
    if (tok === 'rkh_neu' && !beimPruefen) beimPruefen = JSON.parse(JSON.stringify(p.storage.rookhubConfig));
    return nurNeu(tok);
  } });
  p.el('conn-url').value = 'https://neu.example';
  p.el('conn-token').value = 'rkh_neu';
  p.el('conn-save').klick();
  await p.ruhe();
  const m = p.gesendet.find((x) => x.type === 'rookhub-fetch' && x.url.startsWith('https://neu.example/'));
  assert.strictEqual(m.probe, true);
  assert.deepStrictEqual(beimPruefen, KONTO().rookhubConfig);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(p.storage.rookhubConfig)), { url: 'https://neu.example', token: 'rkh_neu' });
});
