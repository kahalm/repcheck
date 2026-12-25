'use strict';

// Gastprofil (v1.80.0): RepCheck holt Kurse auch ohne RookHub-Konto. Ohne Verbindung fragt das Popup einmal nach
// (rcGuestConsent), legt dann still per POST /api/extension/guest ein anonymes Gastkonto an und speichert dessen Token
// GETRENNT von rookhubConfig (rookhubGuest). Nur die Import-Wege und der PGN-Download nehmen ihn (readImportConfig).
// Beim Verbinden mit einem echten Konto übernimmt POST /api/extension/guest/merge alles ins Konto.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Rookhub = require('../extension/lib/rookhub-client.js');

const ROOT = path.join(__dirname, '..');
const lies = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const t = (k, p) => (p ? k + ' ' + JSON.stringify(p) : k);

// chrome mit echtem Speicher (get/set/remove) und einem Worker, der mit `antwort(msg)` antwortet.
function fakeChrome(storage, antwort) {
  const gesendet = [];
  const chrome = {
    storage: {
      local: {
        get: (keys, cb) => {
          const liste = keys == null ? Object.keys(storage) : Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const k of liste) if (k in storage) out[k] = JSON.parse(JSON.stringify(storage[k]));
          cb(out);
        },
        set: (obj, cb) => { Object.assign(storage, JSON.parse(JSON.stringify(obj))); if (cb) cb(); },
        remove: (k, cb) => { delete storage[k]; if (cb) cb(); },
      },
    },
    runtime: {
      id: 'repcheck-test', lastError: null,
      sendMessage: (msg, cb) => { gesendet.push(msg); Promise.resolve(antwort(msg)).then((r) => cb(r)); },
    },
  };
  return { chrome, gesendet, storage };
}

const GAST = (n) => ({ ok: true, status: 200, body: { token: 'rkh_gast' + n, tokenId: 40 + n, username: 'gast-0000000' + n, guest: true, expiresAt: '2027-12-19T00:00:00Z' } });

test('Zustimmung abgelehnt: nichts gesendet, nichts gemerkt, Fehler consentDenied', async () => {
  const { chrome, gesendet, storage } = fakeChrome({}, () => { throw new Error('darf nicht senden'); });
  let gefragt = null;
  await assert.rejects(
    Rookhub.ensureImportConfig(chrome, { t, ask: async (host) => { gefragt = host; return false; } }),
    (e) => e.consentDenied === true && /guest\.err\.denied/.test(e.message));
  assert.strictEqual(gefragt, 'rookhub.org', 'Host der Standard-Instanz wird genannt');
  assert.strictEqual(gesendet.length, 0);
  assert.deepStrictEqual(storage, {}, 'Ablehnung wird nicht gespeichert — nächster Versuch fragt wieder');
});

test('Zustimmung erteilt: Gast still angelegt (ohne Authorization), getrennt gespeichert, nur einmal gefragt', async () => {
  let n = 0;
  const { chrome, gesendet, storage } = fakeChrome({ rookhubConfig: { url: 'https://rh.example/' } }, () => GAST(++n));
  let fragen = 0;
  const ask = async () => { fragen++; return true; };
  const cfg = await Rookhub.ensureImportConfig(chrome, { t, ask });
  assert.deepStrictEqual({ url: cfg.url, token: cfg.token, guest: cfg.guest }, { url: 'https://rh.example', token: 'rkh_gast1', guest: true });
  assert.strictEqual(gesendet.length, 1);
  const m = gesendet[0];
  assert.strictEqual(m.url, 'https://rh.example/api/extension/guest');
  assert.strictEqual(m.method, 'POST');
  assert.ok(!('Authorization' in m.headers), 'Anlegen ohne Bearer');
  assert.ok(['Chrome', 'Firefox', 'Edge', 'Browser'].includes(JSON.parse(m.body).client));
  assert.strictEqual(storage.rcGuestConsent, 'granted');
  assert.strictEqual(storage.rookhubGuest.token, 'rkh_gast1');
  assert.strictEqual(storage.rookhubGuest.tokenId, 41);
  assert.strictEqual(storage.rookhubGuest.username, 'gast-00000001');
  assert.deepStrictEqual(storage.rookhubConfig, { url: 'https://rh.example/' }, 'rookhubConfig bleibt ohne Token — „verbunden" ändert sich nicht');
  // Zweiter Import: Gast vorhanden → weder Frage noch Anlegen.
  const nochmal = await Rookhub.ensureImportConfig(chrome, { t, ask });
  assert.strictEqual(nochmal.token, 'rkh_gast1');
  assert.strictEqual(fragen, 1);
  assert.strictEqual(gesendet.length, 1);
});

test('Content-Script ohne Gast und ohne Popup-Frage legt nichts an (notConnected)', async () => {
  const { chrome, gesendet } = fakeChrome({ rcGuestConsent: 'granted' }, () => GAST(1));
  await assert.rejects(Rookhub.ensureImportConfig(chrome, { t }), (e) => e.notConnected === true);
  assert.strictEqual(gesendet.length, 0);
});

test('Gast anlegen scheitert (429): Fehler, kein rookhubGuest', async () => {
  const { chrome, storage } = fakeChrome({}, () => ({ ok: false, status: 429, body: { message: 'Too many requests' } }));
  await assert.rejects(Rookhub.ensureImportConfig(chrome, { t, ask: async () => true }), /Too many requests/);
  assert.ok(!('rookhubGuest' in storage));
});

test('readImportConfig: echtes Token gewinnt, Gast nur für dieselbe Instanz', async () => {
  const gast = { url: 'https://rookhub.oberschmid.homes', token: 'rkh_g', username: 'gast-1' };
  let r = await Rookhub.readImportConfig(fakeChrome({ rookhubGuest: gast }, () => null).chrome);
  assert.deepStrictEqual(r, { url: gast.url, token: 'rkh_g', guest: true, username: 'gast-1' }, 'ohne Config: Standard-Instanz');
  r = await Rookhub.readImportConfig(fakeChrome({ rookhubGuest: gast, rookhubConfig: { url: 'https://rookhub.oberschmid.homes/', token: 'rkh_echt' } }, () => null).chrome);
  assert.deepStrictEqual(r, { url: 'https://rookhub.oberschmid.homes/', token: 'rkh_echt', guest: false });
  r = await Rookhub.readImportConfig(fakeChrome({ rookhubGuest: gast, rookhubConfig: { url: 'https://andere.example' } }, () => null).chrome);
  assert.strictEqual(r, null, 'Gast einer anderen Instanz wird nicht an eine fremde Adresse geschickt');
});

test('Import-Client nimmt den Gast-Token; 401 → Gast verwerfen, EINMAL neu anlegen, Anfrage wiederholen', async () => {
  let n = 1;
  const { chrome, gesendet, storage } = fakeChrome({
    rcGuestConsent: 'granted',
    rookhubGuest: { url: 'https://rookhub.org', token: 'rkh_gast1', tokenId: 41 },
  }, (msg) => {
    if (/\/api\/extension\/guest$/.test(msg.url)) return GAST(++n);
    if (msg.headers.Authorization === 'Bearer rkh_gast1') return { ok: false, status: 401, body: null };
    return { ok: true, status: 200, body: { created: true, name: 'Kurs' } };
  });
  const client = Rookhub.create({ t, chrome, auth: 'import' });
  const body = await client.request('/api/extension/course-import', { method: 'POST', body: { source: 'chessiverse', courseId: 'k', pgn: '1. e4 *' } });
  assert.deepStrictEqual(body, { created: true, name: 'Kurs' });
  assert.deepStrictEqual(gesendet.map((m) => [m.url.replace('https://rookhub.org', ''), m.headers.Authorization || null]), [
    ['/api/extension/course-import', 'Bearer rkh_gast1'],
    ['/api/extension/guest', null],
    ['/api/extension/course-import', 'Bearer rkh_gast2'],
  ]);
  assert.strictEqual(storage.rookhubGuest.token, 'rkh_gast2');
});

test('Zwei Kurs-Tabs merken gleichzeitig, dass der Gast nicht mehr gilt: der Worker legt nur EIN neues Konto an', async () => {
  const storage = { rcGuestConsent: 'granted', rcInstallId: 'x', rookhubGuest: { url: 'https://rookhub.org', token: 'rkh_gast1', tokenId: 41 } };
  const listeners = [];
  const nop = { addListener() {} };
  let n = 1;
  const angelegt = [], kurse = [];
  const speicher = fakeChrome(storage, () => null).chrome.storage;
  const ctx = vm.createContext({ URL, atob, navigator: { userAgent: 'test' }, console, Date, setTimeout, clearTimeout,
    chrome: {
      runtime: { id: 'repcheck-test', lastError: null, onMessage: { addListener: (f) => listeners.push(f) }, onInstalled: nop, getURL: (x) => 'chrome-extension://x/' + x },
      tabs: { onUpdated: nop, onRemoved: nop }, action: { setBadgeText() {}, setBadgeBackgroundColor() {} }, storage: speicher,
    },
    fetch: async (url, init) => {
      const antwort = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
      await new Promise((r) => setTimeout(r, 5));
      if (/\/extension\/guest$/.test(url)) { angelegt.push(url); return antwort(200, GAST(++n).body); }
      if (init.headers.Authorization === 'Bearer rkh_gast1') return antwort(401, null);
      kurse.push(init.headers.Authorization);
      return antwort(200, { created: true });
    } });
  vm.runInContext(lies('extension/background.js'), ctx);
  const seite = () => {
    // Eigener Client je Seite (eigener Modulzustand), derselbe Speicher und derselbe Worker.
    const datei = require.resolve('../extension/lib/rookhub-client.js');
    const alt = require.cache[datei];
    delete require.cache[datei];
    const R = require(datei);
    require.cache[datei] = alt;
    const chrome = { storage: speicher, runtime: { id: 'repcheck-test', lastError: null,
      sendMessage: (msg, cb) => { for (const f of listeners) if (f(msg, { id: 'repcheck-test' }, cb) === true) return; } } };
    return R.create({ t, chrome, auth: 'import' });
  };
  const holen = (c, id) => c.request('/api/extension/course-import', { method: 'POST', body: { source: 'chessly', courseId: id, pgn: '1. e4 *' } });
  await Promise.all([holen(seite(), 'a'), holen(seite(), 'b')]);
  assert.strictEqual(angelegt.length, 1);
  assert.deepStrictEqual(kurse, ['Bearer rkh_gast2', 'Bearer rkh_gast2']);
  assert.strictEqual(storage.rookhubGuest.token, 'rkh_gast2');
});

test('Import-Client: echter Token bleibt echter Token (kein Gast-Wechsel bei 401)', async () => {
  const { chrome, gesendet } = fakeChrome({
    rcGuestConsent: 'granted', rookhubConfig: { url: 'https://rh.example', token: 'rkh_echt' },
  }, () => ({ ok: false, status: 401, body: null }));
  const client = Rookhub.create({ t, chrome, auth: 'import' });
  await assert.rejects(client.request('/api/extension/course-import', { body: {} }), (e) => e.tokenInvalid === true);
  assert.strictEqual(gesendet.length, 1);
  assert.strictEqual(gesendet[0].headers.Authorization, 'Bearer rkh_echt');
});

test('403 guest_account wird als Hinweis „braucht ein Konto" gemeldet', () => {
  const err = Rookhub.responseError({ ok: false, status: 403, body: { code: 'guest_account', error: 'guest_account', message: 'Guest accounts cannot …' } }, t);
  assert.strictEqual(err.message, 'guest.err.account');
  assert.strictEqual(err.guestAccount, true);
});

test('Übernahme: POST guest/merge mit dem ECHTEN Token, 200 → Gast lokal gelöscht', async () => {
  const { chrome, gesendet, storage } = fakeChrome({ rookhubGuest: { url: 'https://rh.example', token: 'rkh_g' } },
    () => ({ ok: true, status: 200, body: { merged: true, guestUsername: 'gast-1', repertoiresMoved: 2, repertoiresMerged: 1, coursesMerged: 0, rowsMoved: 9 } }));
  const res = await Rookhub.mergeGuest(chrome, { url: 'https://rh.example/', token: 'rkh_echt' }, t);
  assert.strictEqual(res.merged, true);
  assert.strictEqual(res.repertoiresMoved, 2);
  assert.strictEqual(gesendet.length, 1);
  assert.strictEqual(gesendet[0].url, 'https://rh.example/api/extension/guest/merge');
  assert.strictEqual(gesendet[0].method, 'POST');
  assert.strictEqual(gesendet[0].headers.Authorization, 'Bearer rkh_echt');
  assert.deepStrictEqual(JSON.parse(gesendet[0].body), { guestToken: 'rkh_g' });
  assert.ok(!('rookhubGuest' in storage));
});

test('Übernahme: 400 guest_token_invalid → verwerfen; Netz-/Serverfehler → behalten; andere Instanz → nichts', async () => {
  let x = fakeChrome({ rookhubGuest: { url: 'https://rh.example', token: 'rkh_g' } }, () => ({ ok: false, status: 400, body: { code: 'guest_token_invalid' } }));
  assert.deepStrictEqual(await Rookhub.mergeGuest(x.chrome, { url: 'https://rh.example', token: 'rkh_echt' }, t), { discarded: true });
  assert.ok(!('rookhubGuest' in x.storage));

  x = fakeChrome({ rookhubGuest: { url: 'https://rh.example', token: 'rkh_g' } }, () => ({ ok: false, error: 'Failed to fetch' }));
  const res = await Rookhub.mergeGuest(x.chrome, { url: 'https://rh.example', token: 'rkh_echt' }, t);
  assert.ok(res.error, 'Fehler gemeldet');
  assert.strictEqual(x.storage.rookhubGuest.token, 'rkh_g', 'Gast bleibt für den nächsten Versuch');

  x = fakeChrome({ rookhubGuest: { url: 'https://rh.example', token: 'rkh_g' } }, () => { throw new Error('darf nicht senden'); });
  assert.strictEqual(await Rookhub.mergeGuest(x.chrome, { url: 'https://andere.example', token: 'rkh_echt' }, t), null);
  assert.strictEqual(await Rookhub.mergeGuest(x.chrome, { url: 'https://rh.example' }, t), null, 'ohne echten Token nichts');
  assert.strictEqual(x.gesendet.length, 0);
});

// Der Worker übernimmt den Gast direkt nach der Ein-Klick-Verbindung (eigene Kopie, ruft per fetch).
function ladeWorkerMerge(storage, fetchAntwort) {
  const src = lies('extension/background.js');
  const von = src.indexOf('async function mergeGuestAfterPair(');
  const bis = src.indexOf('async function pairSet(', von);
  assert.ok(von > 0 && bis > von, 'Anker in background.js');
  const aufrufe = [];
  const fn = new Function('storeGet', 'storeRemove', 'sameInstance', 'rookhubFetch', 'GUEST_KEY',
    src.slice(von, bis) + '\nreturn mergeGuestAfterPair;')(
    async (k) => storage[k], async (k) => { delete storage[k]; },
    (a, b) => { try { return new URL(a).origin === new URL(b).origin; } catch (e) { return false; } },
    async (url, init) => { aufrufe.push({ url, init }); return fetchAntwort(); }, 'rookhubGuest');
  return { fn, aufrufe };
}
const resp = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (body == null ? '' : JSON.stringify(body)) });

test('Worker: Übernahme nach Ein-Klick-Verbindung — 200 löscht, 400 guest_token_invalid löscht, 503 behält', async () => {
  let storage = { rookhubGuest: { url: 'https://rh.example', token: 'rkh_g' } };
  let w = ladeWorkerMerge(storage, () => resp(200, { merged: true, repertoiresMoved: 1 }));
  const r = await w.fn('https://rh.example', 'rkh_neu');
  assert.strictEqual(r.merged, true);
  assert.strictEqual(w.aufrufe[0].url, 'https://rh.example/api/extension/guest/merge');
  assert.strictEqual(w.aufrufe[0].init.headers.Authorization, 'Bearer rkh_neu');
  assert.strictEqual(w.aufrufe[0].init.credentials, 'omit');
  assert.deepStrictEqual(JSON.parse(w.aufrufe[0].init.body), { guestToken: 'rkh_g' });
  assert.ok(!('rookhubGuest' in storage));

  storage = { rookhubGuest: { url: 'https://rh.example', token: 'rkh_g' } };
  w = ladeWorkerMerge(storage, () => resp(400, { code: 'guest_token_invalid' }));
  assert.deepStrictEqual(await w.fn('https://rh.example', 'rkh_neu'), { discarded: true });
  assert.ok(!('rookhubGuest' in storage));

  storage = { rookhubGuest: { url: 'https://rh.example', token: 'rkh_g' } };
  w = ladeWorkerMerge(storage, () => resp(503, null));
  assert.ok((await w.fn('https://rh.example', 'rkh_neu')).error);
  assert.ok(storage.rookhubGuest, 'Gast bleibt bei Serverfehler');

  storage = { rookhubGuest: { url: 'https://andere.example', token: 'rkh_g' } };
  w = ladeWorkerMerge(storage, () => resp(200, {}));
  assert.strictEqual(await w.fn('https://rh.example', 'rkh_neu'), null);
  assert.strictEqual(w.aufrufe.length, 0);
});

test('background.js ruft die Übernahme nach dem Speichern des neuen Tokens und meldet sie im Pairing-Zustand', () => {
  const src = lies('extension/background.js');
  const speichern = src.indexOf('await storeSet({ rookhubConfig: { url: st.url, token: neu.token, tokenId: neu.id } });');
  const merge = src.indexOf('await mergeGuestAfterPair(st.url, neu.token)');
  assert.ok(speichern > 0 && merge > speichern, 'erst speichern, dann übernehmen');
  assert.match(src, /pairSet\(\{ state: 'done', error: null, guestMerge \}\)/);
});

test('Download: GET course-pgn mit Text-Antwort; 404 und „nichts verbunden" → none', async () => {
  const { chrome, gesendet } = fakeChrome({ rookhubConfig: { url: 'https://rh.example', token: 'rkh_echt' } },
    () => ({ ok: true, status: 200, body: '[Event "K"]\n\n1. e4 *\n' }));
  const r = await Rookhub.fetchCoursePgn(chrome, 'chessable', '12345', t);
  assert.strictEqual(r.pgn, '[Event "K"]\n\n1. e4 *\n');
  assert.strictEqual(gesendet[0].url, 'https://rh.example/api/extension/course-pgn?source=chessable&courseId=12345&format=lines', 'ohne Angabe: lines');
  assert.strictEqual(gesendet[0].method, 'GET');
  assert.strictEqual(gesendet[0].expect, 'text');
  assert.match(gesendet[0].headers.Accept, /text\/plain/);

  const leer = fakeChrome({ rookhubGuest: { url: 'https://rookhub.oberschmid.homes', token: 'rkh_g' } },
    () => ({ ok: false, status: 404, body: '{"found":false,"code":"not_imported","message":"Not imported"}' }));
  assert.deepStrictEqual(await Rookhub.fetchCoursePgn(leer.chrome, 'chesscom', 'my-course', t), { none: true });
  assert.strictEqual(leer.gesendet[0].headers.Authorization, 'Bearer rkh_g', 'Gäste laden auch herunter');

  // Baum: format=tree in der Adresse, Antwort ebenso Text.
  const baum = fakeChrome({ rookhubConfig: { url: 'https://rh.example', token: 'rkh_echt' } },
    () => ({ ok: true, status: 200, body: '[Event "K"]\n\n1. e4 (1. d4 d5) e5 *\n' }));
  assert.strictEqual((await Rookhub.fetchCoursePgn(baum.chrome, 'chessiverse', 'wayward', t, 'tree')).pgn, '[Event "K"]\n\n1. e4 (1. d4 d5) e5 *\n');
  assert.strictEqual(baum.gesendet[0].url, 'https://rh.example/api/extension/course-pgn?source=chessiverse&courseId=wayward&format=tree');
  await Rookhub.fetchCoursePgn(baum.chrome, 'chessiverse', 'wayward', t, 'lines');
  await Rookhub.fetchCoursePgn(baum.chrome, 'chessiverse', 'wayward', t, 'quatsch');
  assert.deepStrictEqual(baum.gesendet.slice(1).map((m) => m.url.split('&format=')[1]), ['lines', 'lines'], 'unbekanntes Format → lines');

  const nichts = fakeChrome({}, () => { throw new Error('darf nicht senden'); });
  assert.deepStrictEqual(await Rookhub.fetchCoursePgn(nichts.chrome, 'chessly', 'c', t), { none: true });

  const kaputt = fakeChrome({ rookhubConfig: { url: 'https://rh.example', token: 'rkh_echt' } },
    () => ({ ok: false, status: 400, body: '{"message":"invalid source"}' }));
  await assert.rejects(Rookhub.fetchCoursePgn(kaputt.chrome, 'x', 'y', t), /invalid source/);
});

test('Download: Dateiname aus Kursname, sonst Quelle-Id; Blob + <a download>, Blob-URL später freigegeben', () => {
  assert.strictEqual(Rookhub.pgnFileName('chessable', '12', 'Lifetime Repertoires: 1.e4 / Part 2?'), 'Lifetime Repertoires 1.e4 Part 2.pgn');
  assert.strictEqual(Rookhub.pgnFileName('chesscom', 'my-course', ''), 'chesscom-my-course.pgn');
  assert.strictEqual(Rookhub.pgnFileName('chessly', 'a/b', null), 'chessly-a_b.pgn');
  assert.strictEqual(Rookhub.pgnFileName('chessable', '12', 'Kurs', 'tree'), 'Kurs_tree.pgn');
  assert.strictEqual(Rookhub.pgnFileName('chesscom', 'my-course', '', 'tree'), 'chesscom-my-course_tree.pgn');
  assert.strictEqual(Rookhub.pgnFileName('chessable', '12', 'Kurs', 'lines'), 'Kurs.pgn');
  assert.ok(Rookhub.pgnFileName('x', '1', 'A'.repeat(300)).length <= 124);

  const ereignisse = [];
  let spaeter = null;
  const a = { style: {}, click: () => ereignisse.push(['click', a.href, a.download]), remove: () => ereignisse.push(['remove']) };
  const env = {
    Blob: function (teile, opts) { this.teile = teile; this.type = opts.type; ereignisse.push(['blob', teile.join(''), opts.type]); },
    URL: { createObjectURL: () => 'blob:x/1', revokeObjectURL: (u) => ereignisse.push(['revoke', u]) },
    document: { createElement: (tag) => { ereignisse.push(['create', tag]); return a; }, body: { appendChild: () => ereignisse.push(['append']) } },
    setTimeout: (fn, ms) => { spaeter = { fn, ms }; },
  };
  Rookhub.saveTextFile(env, '1. e4 *', 'Kurs.pgn');
  assert.deepStrictEqual(ereignisse, [
    ['blob', '1. e4 *', 'application/x-chess-pgn'], ['create', 'a'], ['append'], ['click', 'blob:x/1', 'Kurs.pgn'], ['remove'],
  ]);
  assert.strictEqual(spaeter.ms, 60000);
  spaeter.fn();
  assert.deepStrictEqual(ereignisse.at(-1), ['revoke', 'blob:x/1']);
});

test('Popup: jede Kurs-Box hat ZWEI Download-Knöpfe (Linien + Baum), popup-guest.js nach popup-connection.js, keine Permission downloads', () => {
  const html = lies('extension/popup.html');
  for (const p of ['ci', 'cv', 'cc', 'cl']) {
    assert.ok(html.includes('id="' + p + '-dl-lines"') && html.includes('data-i18n="download.lines"'), p + ' lines');
    assert.ok(html.includes('id="' + p + '-dl-tree"') && html.includes('data-i18n="download.tree"'), p + ' tree');
    assert.ok(!html.includes('id="' + p + '-download"'), p + ': alter Einzelknopf weg');
  }
  assert.ok(!/<select[^>]*dl/.test(html), 'kein Auswahlmenü');
  const quellen = { 'popup-import.js': 'chessable', 'popup-chessiverse.js': 'chessiverse', 'popup-chesscom-course.js': 'chesscom', 'popup-chessly.js': 'chessly' };
  for (const [f, q] of Object.entries(quellen)) {
    const src = lies('extension/' + f);
    assert.match(src, /_DL_LINES, 'lines'\], \[\w+_DL_TREE, 'tree'\]/, f);
    assert.ok(src.includes("downloadCoursePgn('" + q + "'"), f + ' Quelle');
  }
  assert.ok(html.indexOf('popup-connection.js') < html.indexOf('popup-guest.js'));
  assert.ok(html.indexOf('popup-guest.js') < html.indexOf('popup-import.js'));
  const manifest = JSON.parse(lies('extension/manifest.json'));
  assert.ok(!(manifest.permissions || []).includes('downloads'), 'Download läuft über Blob + <a download>');
});

test('Popup: jede Import-Aktion fragt vorher ensureImportAccess (Zustimmung/Gast) und bricht bei Ablehnung ab', () => {
  const faelle = [
    ['extension/popup-import.js', ['async function startCiCrawl', "CI_IMPORTCAP.addEventListener('click'"]],
    ['extension/popup-chessiverse.js', ["CV_FETCH.addEventListener('click'"]],
    ['extension/popup-chesscom-course.js', ['async function ccStartCrawl', "CC_IMPORTCAP.addEventListener('click'"]],
    ['extension/popup-chessly.js', ['async function clStartCrawl', "CL_IMPORTCAP.addEventListener('click'"]],
  ];
  for (const [datei, anker] of faelle) {
    const src = lies(datei);
    for (const a of anker) {
      const i = src.indexOf(a);
      assert.ok(i >= 0, datei + ': ' + a);
      const rumpf = src.slice(i, i + 700);
      const g = rumpf.indexOf('if (!(await ensureImportAccess())) return;');
      const s = rumpf.search(/Send\('(crawl|importCaptured|fetch)'/);
      assert.ok(g > 0, datei + ': ' + a + ' fragt nicht');
      assert.ok(s < 0 || g < s, datei + ': ' + a + ' fragt erst nach dem Start');
    }
  }
});

test('Content-Scripts benutzen Import-Client und Gast-Fallback, nur die Verbinden-Karte bleibt an rookhubConfig', () => {
  for (const f of ['chessable-activity.js', 'chessiverse-activity.js', 'chesscom-course-activity.js', 'chessly-activity.js']) {
    assert.match(lies('extension/' + f), /create\(\{ t, chrome: [^}]*auth: 'import' \}\)/, f);
  }
  const ca = lies('extension/chessable-activity.js');
  // Seit v1.85.0 (Gäste dürfen alles) auch Trainingszeit (T), Kurs-Kontext/Linien merken (CX) und Mitschnitt-Wege (CA);
  // nur die Verbinden-Karte (BN) hängt weiter an „verbunden" = echtes Konto.
  for (const teil of ['RP', 'CI', 'PR', 'T', 'CX', 'CA']) assert.match(ca, new RegExp(teil + '\\.init\\(\\{[^}]*readConfig: readImportConfig'), teil);
  for (const teil of ['BN']) assert.doesNotMatch(ca, new RegExp(teil + '\\.init\\(\\{[^}]*readConfig: readImportConfig'), teil);
});

// popup-guest.js in einer vm: Zustimmungs-Box zeigen, „Abbrechen"/„Erlauben" klicken.
function popupGuest(storage, antwort) {
  const vm = require('node:vm');
  const { chrome, gesendet } = fakeChrome(storage, antwort);
  const els = new Map();
  const el = (id) => {
    if (!els.has(id)) {
      const e = { id, style: {}, kinder: [], textContent: '', className: '', listeners: {},
        replaceChildren(...k) { e.kinder = k; }, append(...k) { e.kinder.push(...k); }, scrollIntoView() {},
        addEventListener(typ, fn) { e.listeners[typ] = fn; } };
      els.set(id, e);
    }
    return els.get(id);
  };
  const document = { getElementById: el, createElement: (tag) => { const e = el('neu' + Math.random()); e.tagName = tag; return e; } };
  const aufrufe = [];
  const ctx = vm.createContext({
    chrome, document, console, URL, Blob: class {}, setTimeout, Promise, JSON, Object, Array, String, Error,
    t: (k, p) => (p ? k + ' ' + JSON.stringify(p) : k),
    repaintHooks: [], refreshStatus: () => aufrufe.push('refreshStatus'), refreshConnState: () => aufrufe.push('refreshConnState'),
    readRawRookhubConfig: async () => storage.rookhubConfig || null,
  });
  ctx.self = ctx;
  ctx.RepCheckRookhub = Rookhub;
  // Seit v1.88.0 steht die Zustimmungs-Box in popup-guest-consent.js (geteilt mit repertoires.html), geladen davor.
  vm.runInContext(lies('extension/popup-guest-consent.js'), ctx);
  vm.runInContext(lies('extension/popup-guest.js'), ctx);
  const knoepfe = () => {
    const zeile = el('guest-consent').kinder.at(-1);
    return { nein: zeile.kinder[0], ja: zeile.kinder[1] };
  };
  return { ctx, el, gesendet, aufrufe, knoepfe };
}
const ticks = () => new Promise((r) => setTimeout(r, 5));

test('Popup: Zustimmungs-Box nennt den Host; „Abbrechen" → kein Import, Hinweis in #import-note', async () => {
  const storage = {};
  const p = popupGuest(storage, () => { throw new Error('darf nicht senden'); });
  const lauf = p.ctx.ensureImportAccess();
  await ticks();
  const box = p.el('guest-consent');
  assert.strictEqual(box.style.display, 'block');
  assert.ok(box.kinder.some((k) => /guest\.consent\.body .*rookhub\.org/.test(k.textContent)));
  p.knoepfe().nein.listeners.click();
  assert.strictEqual(await lauf, false);
  assert.strictEqual(box.style.display, 'none');
  assert.strictEqual(p.el('import-note').textContent, 'guest.err.denied');
  assert.strictEqual(p.gesendet.length, 0);
  assert.ok(!('rcGuestConsent' in storage));
});

test('Popup: „Erlauben" → Gast angelegt, Status neu gezeichnet; zweiter Import fragt nicht mehr', async () => {
  const storage = {};
  const p = popupGuest(storage, () => GAST(7));
  const lauf = p.ctx.ensureImportAccess();
  await ticks();
  p.knoepfe().ja.listeners.click();
  assert.strictEqual(await lauf, true);
  assert.strictEqual(storage.rookhubGuest.token, 'rkh_gast7');
  assert.deepStrictEqual(p.aufrufe, ['refreshStatus', 'refreshConnState']);
  assert.strictEqual(await p.ctx.ensureImportAccess(), true);
  assert.strictEqual(p.gesendet.length, 1);
});

test('Popup: beim Öffnen mit echtem Konto wird ein übrig gebliebener Gast übernommen und gemeldet', async () => {
  const storage = { rookhubConfig: { url: 'https://rh.example', token: 'rkh_echt' }, rookhubGuest: { url: 'https://rh.example', token: 'rkh_g' } };
  const p = popupGuest(storage, () => ({ ok: true, status: 200, body: { merged: true } }));
  await ticks();
  assert.strictEqual(p.gesendet[0].url, 'https://rh.example/api/extension/guest/merge');
  assert.ok(!('rookhubGuest' in storage));
  assert.strictEqual(p.el('import-note').textContent, 'guest.merged');
});

test('Popup: downloadCoursePgn holt das gewünschte Format und speichert unter passendem Namen', async () => {
  const storage = { rookhubConfig: { url: 'https://rh.example', token: 'rkh_echt' } };
  const p = popupGuest(storage, (msg) => (/guest\/merge/.test(msg.url) ? null : { ok: true, status: 200, body: '1. e4 *' }));
  await ticks();
  const gespeichert = [];
  p.ctx.RepCheckRookhub = Object.assign({}, Rookhub, { saveTextFile: (env, text, name) => gespeichert.push([text, name]) });
  await p.ctx.downloadCoursePgn('chessly', 'c1', 'Mein Kurs', null, 'tree');
  await p.ctx.downloadCoursePgn('chessly', 'c1', 'Mein Kurs', null, 'lines');
  assert.deepStrictEqual(p.gesendet.map((m) => m.url.split('format=')[1]), ['tree', 'lines']);
  assert.deepStrictEqual(gespeichert, [['1. e4 *', 'Mein Kurs_tree.pgn'], ['1. e4 *', 'Mein Kurs.pgn']]);
  assert.strictEqual(p.el('import-note').textContent, 'download.saved {"name":"Mein Kurs.pgn"}');
});

test('i18n: Gast-Zustand im Popup (de) wie gewünscht', () => {
  const I = require('../extension/lib/i18n.js');
  assert.strictEqual(I.rcTranslate('de', 'popup.guest.status'), 'Gastprofil · ohne Konto');
  assert.strictEqual(I.rcTranslate('de', 'download.none'), 'Noch nichts importiert – erst Kurs holen.');
  assert.strictEqual(I.rcTranslate('en', 'download.lines'), '⬇ As lines');
  assert.strictEqual(I.rcTranslate('en', 'download.tree'), '⬇ As tree');
  assert.strictEqual(I.rcTranslate('de', 'download.lines'), '⬇ Als Linien');
  assert.strictEqual(I.rcTranslate('de', 'download.tree'), '⬇ Als Baum');
  assert.strictEqual(I.rcTranslate('hr', 'download.lines'), '⬇ Kao linije');
  assert.strictEqual(I.rcTranslate('hr', 'download.tree'), '⬇ Kao stablo');
});

test('404 ohne code not_imported (RookHub zu alt): Download, Gast anlegen und Übernahme melden err.rookhubTooOld', async () => {
  const tDe = (k, p) => require('../extension/lib/i18n.js').rcTranslate('de', k, p);
  for (const body of ['', '<html>Not Found</html>', '{"found":false}', null]) {
    const alt = fakeChrome({ rookhubConfig: { url: 'https://rh.example', token: 'rkh_echt' } }, () => ({ ok: false, status: 404, body }));
    await assert.rejects(Rookhub.fetchCoursePgn(alt.chrome, 'chessable', '1', tDe, 'tree'),
      (e) => e.rookhubTooOld === true && e.message === 'Diese Funktion braucht eine neuere RookHub-Version.');
  }
  const gastSpeicher = {};
  const gast = fakeChrome(gastSpeicher, () => ({ ok: false, status: 404, body: null }));
  await assert.rejects(Rookhub.createGuest(gast.chrome, 'https://rh.example', tDe),
    (e) => e.rookhubTooOld === true && e.message === 'Diese Funktion braucht eine neuere RookHub-Version.');
  assert.ok(!('rookhubGuest' in gastSpeicher));
  const merge = fakeChrome({ rookhubConfig: { url: 'https://rh.example', token: 'rkh_echt' },
    rookhubGuest: { url: 'https://rh.example', token: 'rkh_g' } }, () => ({ ok: false, status: 404, body: null }));
  const r = await Rookhub.mergeGuest(merge.chrome, { url: 'https://rh.example', token: 'rkh_echt' }, tDe);
  assert.strictEqual(r.rookhubTooOld, true);
  assert.strictEqual(r.error, 'Diese Funktion braucht eine neuere RookHub-Version.');
});

test('Popup: 404 beim Gast anlegen bzw. Download → Hinweis err.rookhubTooOld über die i18n des Popups (nicht „HTTP 404")', async () => {
  const storage = { rcGuestConsent: 'granted' };
  const p = popupGuest(storage, () => ({ ok: false, status: 404, body: null }));
  assert.strictEqual(await p.ctx.ensureImportAccess(), false);
  assert.strictEqual(p.el('import-note').textContent, 'err.rookhubTooOld');
  assert.ok(!('rookhubGuest' in storage));

  const s2 = { rookhubConfig: { url: 'https://rh.example', token: 'rkh_echt' } };
  const d = popupGuest(s2, (msg) => (/guest\/merge/.test(msg.url) ? null : { ok: false, status: 404, body: '' }));
  await d.ctx.downloadCoursePgn('chessiverse', 'wayward', 'Wayward', null, 'lines');
  assert.strictEqual(d.el('import-note').textContent, 'err.rookhubTooOld');

  const s3 = { rookhubConfig: { url: 'https://rh.example', token: 'rkh_echt' } };
  const n = popupGuest(s3, (msg) => (/guest\/merge/.test(msg.url) ? null
    : { ok: false, status: 404, body: '{"found":false,"code":"not_imported","message":"x"}' }));
  await n.ctx.downloadCoursePgn('chessiverse', 'wayward', 'Wayward', null, 'lines');
  assert.strictEqual(n.el('import-note').textContent, 'download.none');
});

test('i18n: err.rookhubTooOld in de/en/hr', () => {
  const I = require('../extension/lib/i18n.js');
  assert.strictEqual(I.rcTranslate('de', 'err.rookhubTooOld'), 'Diese Funktion braucht eine neuere RookHub-Version.');
  assert.strictEqual(I.rcTranslate('en', 'err.rookhubTooOld'), 'This feature needs a newer RookHub version.');
  assert.notStrictEqual(I.rcTranslate('hr', 'err.rookhubTooOld'), 'err.rookhubTooOld');
});
