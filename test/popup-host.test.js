'use strict';

// Popup je Host (v1.88.6, Wunsch des Users 20.12.2026): „Prüfen" nur auf chess.com/lichess; der Leerzustand („Noch kein
// Repertoire für die Prüfung") erscheint erst nach einem Klick auf „Prüfen"; „Videos sichern" nur auf chessly/chessable,
// anderswo höchstens eine Zeile, solange im Hintergrund etwas läuft.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '..', 'extension');
const lies = (rel) => fs.readFileSync(path.join(EXT, rel), 'utf8');
const SKRIPTE = [...lies('popup.html').matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);

function element(id) {
  const el = {
    id, style: {}, dataset: {}, value: '', checked: false, disabled: false, textContent: '', className: '', href: '', title: '',
    kinder: [], horcher: {},
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(typ, fn) { (el.horcher[typ] = el.horcher[typ] || []).push(fn); },
    querySelector: () => null, querySelectorAll: () => [], setAttribute(k, v) { el[k] = v; },
    replaceChildren(...k) { el.kinder = k; }, appendChild(k) { el.kinder.push(k); return k; }, append(...k) { el.kinder.push(...k); },
    scrollIntoView() {}, select() {}, getAttribute: () => null,
    klick() { for (const fn of el.horcher.click || []) fn({ preventDefault() {} }); },
  };
  return el;
}
const text = (el) => [el.textContent || ''].concat((el.kinder || []).map((k) => (k && typeof k === 'object' ? text(k) : String(k)))).join(' ');

async function popup({ url, storage, markiert, videoState, videoAntwort }) {
  const elemente = {};
  const log = { executeScript: 0, closed: 0, worker: [] };
  const chrome = {
    storage: {
      local: {
        get: (keys, cb) => { const out = {}; for (const k of (Array.isArray(keys) ? keys : [keys])) if (k in storage) out[k] = storage[k]; setImmediate(() => cb(out)); },
        set: (obj, cb) => { Object.assign(storage, obj); if (cb) setImmediate(cb); },
        remove: (k, cb) => { delete storage[k]; if (cb) setImmediate(cb); },
      },
      onChanged: { addListener() {} },
    },
    runtime: {
      lastError: null,
      sendMessage: (msg, cb) => {
        let a;
        if (msg.type === 'rookhub-fetch' && /repertoires\?all=true/.test(msg.url)) a = { ok: true, status: 200, body: [{ id: 1, name: 'Mein Repertoire', useForExtension: false }] };
        else if (msg.type === 'rookhub-fetch' && /repertoires/.test(msg.url)) a = { ok: true, status: 200, body: markiert ? [{ id: 1, name: 'Mein Repertoire', fileCount: 1 }] : [] };
        else if (msg.type === 'rookhub-fetch') a = { ok: true, status: 204, body: null };
        else if (msg.type === 'rc-video' && msg.action === 'available') a = { available: true, reason: 'ok' };
        else if (msg.type === 'rc-video' && msg.action === 'state') a = videoState || { running: false, queue: [], current: null, done: [], errors: [] };
        else if (msg.type === 'rc-video') { log.worker.push(msg); a = videoAntwort ? videoAntwort(msg) : videoState; }
        else if (msg.type === 'rookhub-pair-state') a = { state: 'idle' };
        if (cb) setImmediate(() => cb(a));
      },
      getManifest: () => JSON.parse(lies('manifest.json')),
      getURL: (p) => 'chrome-extension://x/' + p,
    },
    tabs: { query: async () => [{ id: 7, url }], create() {}, sendMessage: (id, m, cb) => { if (cb) setImmediate(() => cb(null)); } },
    scripting: { executeScript: async () => { log.executeScript++; return [{ result: true }]; } },
  };
  const document = {
    getElementById: (id) => (elemente[id] = elemente[id] || element(id)),
    querySelector: () => null, querySelectorAll: () => [], createElement: () => element(),
    documentElement: {}, execCommand() {},
  };
  const ctx = vm.createContext({
    chrome, document, navigator: { languages: ['de'], userAgent: 'Chrome/140', clipboard: { writeText: async () => {} } },
    window: { addEventListener() {}, close() { log.closed++; } }, console, Intl, URL, Date, setInterval: () => 1, clearInterval() {},
    setTimeout: (fn) => setImmediate(fn), clearTimeout() {},
  });
  ctx.self = ctx;
  for (const s of SKRIPTE) vm.runInContext(lies(s), ctx, { filename: s });
  for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r));
  return { el: (id) => elemente[id] || element(id), log, ruhe: async () => { for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r)); } };
}

const GAST = { rookhubGuest: { url: 'https://rookhub.oberschmid.homes', token: 'rkh_gast', tokenId: 1, username: 'g', createdAt: 1 }, rcGuestConsent: 'granted' };

test('Prüfen nur auf chess.com/lichess; anderswo ausgeblendet', async () => {
  for (const [url, an] of [['https://www.chess.com/game/live/1', true], ['https://lichess.org/abcdefgh', true], ['https://www.chessable.com/course/1/', false],
    ['https://chessly.com/courses', false], ['https://example.org/', false], ['https://chess.com/game/1', false]]) {
    const p = await popup({ url, storage: Object.assign({}, GAST) });
    assert.strictEqual(p.el('run-check').style.display, an ? 'block' : 'none', url);
    assert.strictEqual(p.el('rep-empty').style.display, 'none', url + ': Leerzustand nicht von selbst');
  }
});

test('Leerzustand erst nach dem Klick auf Prüfen (kein Repertoire markiert); Popup bleibt offen, Prüfung läuft trotzdem', async () => {
  const p = await popup({ url: 'https://www.chess.com/game/live/1', storage: Object.assign({}, GAST), markiert: false });
  assert.strictEqual(p.el('rep-empty').style.display, 'none');
  p.el('run-check').klick();
  await p.ruhe();
  assert.strictEqual(p.el('rep-empty').style.display, 'block');
  assert.match(text(p.el('rep-empty')), /Mein Repertoire/);
  assert.ok(p.log.executeScript > 0, 'Prüfung im Tab angestoßen (ein lokales Set greift weiter)');
  assert.strictEqual(p.log.closed, 0, 'Popup bleibt offen');
});

test('Mit markiertem Repertoire: Klick prüft und schließt, kein Leerzustand', async () => {
  const p = await popup({ url: 'https://lichess.org/abcdefgh', storage: Object.assign({}, GAST), markiert: true });
  p.el('run-check').klick();
  await p.ruhe();
  assert.strictEqual(p.el('rep-empty').style.display, 'none');
  assert.strictEqual(p.log.closed, 1);
});

test('Videos sichern: Box nur auf chessly/chessable; anderswo nur eine Zeile, solange etwas läuft', async () => {
  const laeuft = { running: true, queue: [{ source: 'chessly', vimeoId: '2' }], current: { item: { source: 'chessly', vimeoId: '1', title: 'A' }, phase: 'download' }, done: [], errors: [] };
  const fremd = await popup({ url: 'https://example.org/', storage: Object.assign({}, GAST), videoState: laeuft });
  assert.strictEqual(fremd.el('video-box').style.display, 'none');
  assert.strictEqual(fremd.el('vd-mini').style.display, '');
  assert.match(fremd.el('vd-mini').textContent, /2 offen/);
  const leer = await popup({ url: 'https://www.chess.com/home', storage: Object.assign({}, GAST) });
  assert.strictEqual(leer.el('video-box').style.display, 'none');
  assert.strictEqual(leer.el('vd-mini').style.display, 'none');
  const kurs = await popup({ url: 'https://www.chessable.com/course/1/', storage: Object.assign({}, GAST), videoState: laeuft });
  assert.strictEqual(kurs.el('video-box').style.display, 'block');
  assert.strictEqual(kurs.el('vd-mini').style.display, 'none');
});

test('Videos: Pausier-Schutz deutlich (roter Kasten, Anbieter + Status), Fortsetzen bis Retry-After gesperrt; (i) hinter der Restzeit', async () => {
  const cur = { item: { source: 'chessable', vimeoId: '1', title: 'A' }, phase: 'download', totalSec: 600, loadedSec: 60, etaSec: 540, bytesSent: 1048576, height: 1080 };
  const gesperrt = { running: false, stopReason: 'provider_blocked', block: { host: 'vod-adaptive-ak.vimeocdn.com', status: 429, reason: 'http', at: Date.now(), resumeAfter: Date.now() + 3600000 },
    queue: [], current: cur, done: [], errors: [] };
  const p = await popup({ url: 'https://www.chessable.com/course/1/', storage: Object.assign({}, GAST), videoState: gesperrt });
  assert.strictEqual(p.el('vd-extra').className, 'ci-alert');
  assert.match(p.el('vd-extra').textContent, /Pausiert: Vimeo hat unerwartet geantwortet \(429\)\. Zum Schutz deines Kontos wurde angehalten/);
  assert.match(p.el('vd-extra').textContent, /Fortsetzen ab/);
  assert.strictEqual(p.el('vd-resume').disabled, true);
  const lauf = await popup({ url: 'https://www.chessable.com/course/1/', storage: Object.assign({}, GAST), videoState: { running: true, queue: [], current: cur, done: [], errors: [] } });
  assert.match(lauf.el('vd-eta').textContent, /noch ~9 min/);
  assert.strictEqual(lauf.el('vd-info').style.display, '');
  assert.match(lauf.el('vd-info').title, /im eingestellten Tempo abgerufen, höchstens so schnell wie beim Anschauen mit 2x/);
  assert.strictEqual(lauf.el('vd-info')['aria-label'], lauf.el('vd-info').title);
  assert.ok(!/video\.note/.test(lies('popup.html')), 'alte Fußzeile entfernt');
  assert.match(lies('popup.html'), /id="vd-info"[^>]*tabindex="0"/);
});

test('Fehlgeschlagene erneut: scheitert es, steht der Grund im Popup, bis es klappt', async () => {
  const st = { running: false, queue: [], current: null, done: [], errors: [{ item: { source: 'chessly', vimeoId: '9', lessonTitle: 'Kaputt' }, vimeoId: '9', error: 'HTTP 502' }] };
  let antwort = { error: 'RookHub: token invalid (401)' };
  const p = await popup({ url: 'https://chessly.com/courses/x', storage: Object.assign({ rcVdQueueOpen: true }, GAST), videoState: st, videoAntwort: () => antwort });
  const einzeln = () => p.el('vd-queue').kinder.find((z) => z.className === 'vd-q err').kinder.find((k) => k.textContent === 'erneut');
  p.el('vd-retry').klick();
  await p.ruhe();
  assert.match(p.el('vd-extra').textContent, /Fehlgeschlagen: RookHub: token invalid \(401\)/);
  antwort = { added: 1 };
  einzeln().klick();
  await p.ruhe();
  assert.doesNotMatch(p.el('vd-extra').textContent, /token invalid/);
  antwort = null;   // Hintergrund antwortet nicht
  einzeln().klick();
  await p.ruhe();
  assert.match(p.el('vd-extra').textContent, /Hintergrund der Erweiterung nicht erreichbar/);
});

test('Warteschlange ausklappbar (v1.88.8): Gesamtzeit, Liste mit ✕/↑, Fehlgeschlagene mit „erneut", Zustand gemerkt', async () => {
  const q = [
    { source: 'chessly', vimeoId: '2', courseTitle: 'Kurs', chapterTitle: 'Kapitel 1', lessonTitle: 'Lektion A', durationSec: 3600 },
    { source: 'chessable', vimeoId: '3', courseTitle: 'Kurs B', chapterTitle: 'Kapitel 2', title: 'Kapitel 2' },
    { source: 'chessly', vimeoId: '4', lessonTitle: 'Lektion C', durationSec: 600 },
  ];
  const st = { running: true, queue: q, current: { item: { source: 'chessly', vimeoId: '1', title: 'A' }, phase: 'download', etaSec: 1200, totalSec: 1800, loadedSec: 600 }, done: [{}],
    errors: [{ item: { source: 'chessly', vimeoId: '9', lessonTitle: 'Kaputt' }, vimeoId: '9', error: 'HTTP 404' }] };
  const storage = Object.assign({}, GAST);
  const p = await popup({ url: 'https://chessly.com/courses/x', storage, videoState: st });
  const live = p.el('vd-live');
  assert.match(live.textContent, /^▸ Warteschlange: 3 · ca\. 1 h 30 min \+ 1 ohne Angabe · gesichert: 1$/);
  assert.strictEqual(p.el('vd-queue').style.display, 'none');
  live.klick();
  await p.ruhe();
  assert.strictEqual(storage.rcVdQueueOpen, true);
  assert.match(live.textContent, /^▾ /);
  const liste = p.el('vd-queue');
  assert.strictEqual(liste.style.display, 'block');
  const zeilen = liste.kinder.filter((z) => z.className === 'vd-q');
  assert.strictEqual(zeilen.length, 3);
  assert.strictEqual(zeilen[0].kinder[0].textContent, 'Kurs · Kapitel 1 · Lektion A');
  assert.match(zeilen[0].kinder[1].textContent, /Chessly · 1:00 h/);
  assert.strictEqual(zeilen[0].kinder.filter((k) => k.textContent === '↑').length, 0, 'erster Eintrag ohne ↑');
  zeilen[1].kinder.find((k) => k.textContent === '↑').klick();
  zeilen[2].kinder.find((k) => k.textContent === '✕').klick();
  await p.ruhe();
  assert.deepStrictEqual(p.log.worker.filter((m) => m.action !== 'available').map((m) => [m.action, m.key]), [['moveFirst', 'chessable:3'], ['remove', 'chessly:4']]);
  const err = liste.kinder.find((z) => z.className === 'vd-q err');
  err.kinder.find((k) => k.textContent === 'erneut').klick();
  await p.ruhe();
  assert.ok(p.log.worker.some((m) => m.action === 'retryOne' && m.key === 'chessly:9'));
  const I18n = require('../extension/lib/i18n.js');
  assert.match(lies('popup.html'), /id="vd-cancelall"[^>]*data-i18n="video.clearQueue"/);
  assert.match(lies('popup.html'), /id="vd-clear"[^>]*data-i18n="video.clearDone"/);
  assert.strictEqual(I18n.rcTranslate('de', 'video.clearQueue'), 'Warteschlange leeren');
  assert.strictEqual(I18n.rcTranslate('de', 'video.clearDone'), 'Erledigte-Liste leeren');
  p.el('vd-cancelall').klick();
  await p.ruhe();
  assert.ok(p.log.worker.some((m) => m.action === 'clearQueue'), 'Warteschlange leeren bricht das laufende Video nicht ab');
  assert.ok(!p.log.worker.some((m) => m.action === 'cancelAll'));
});

test('Videos: Tempo-Auswahl (v1.93.0) — feste Stufen bis 2×, Gesamtzeit im Tempo, Wahl an den Hintergrund, Hinweis nach 429', async () => {
  const q = [{ source: 'chessly', vimeoId: '2', title: 'B', durationSec: 7200 }];
  const auf = (extra) => popup({ url: 'https://www.chessable.com/course/1/', storage: Object.assign({}, GAST), videoState: Object.assign({ running: true, queue: q, current: null, done: [], errors: [] }, extra) });
  const p = await auf({ speed: 2 });
  assert.deepStrictEqual(Array.from(p.el('vd-speed').kinder, (o) => o.value), ['0.5', '0.75', '1', '1.25', '1.5', '2']);
  assert.strictEqual(p.el('vd-speed').value, '2');
  assert.match(p.el('vd-live').textContent, /ca\. 1 h 0 min/);
  p.el('vd-speed').value = '0.5';
  for (const fn of p.el('vd-speed').horcher.change) fn();
  await p.ruhe();
  assert.deepStrictEqual(p.log.worker.filter((m) => m.action === 'setSpeed').map((m) => m.speed), [0.5]);
  assert.match((await auf({ speed: 0.5 })).el('vd-live').textContent, /ca\. 4 h 0 min/);
  const zuviel = await auf({ speed: 16 });
  assert.strictEqual(zuviel.el('vd-speed').value, '2');
  assert.match(zuviel.el('vd-live').textContent, /ca\. 1 h 0 min/);
  const reset = await auf({ speed: 1, speedReset: 1 });
  assert.match(reset.el('vd-extra').textContent, /drosselt \(429\): Tempo auf 1x zurückgesetzt/);
});
