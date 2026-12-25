'use strict';

// Gemeinsamer RookHub-Client (S1-009, lib/rookhub-client.js). Anlass: der RookHub-Aufruf war 16-mal von Hand gebaut,
// und nur ein Teil der Pfade erkannte 401 als „Token ungültig". Wurde der Token in RookHub widerrufen, stand beim
// Chessable-Import (ingest, ingest/chunk, ingest/live) nur „HTTP 401" da — ohne Hinweis, dass neu verbunden werden muss.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Rookhub = require('../extension/lib/rookhub-client.js');

const ROOT = path.join(__dirname, '..');
const lies = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const t = (k, p) => (p ? k + ' ' + JSON.stringify(p) : k);

// Winziges chrome: rookhubConfig im Storage, der Worker antwortet mit `antwort` (oder setzt lastError).
function fakeChrome({ cfg = { url: 'https://rookhub.example/', token: 'rkh_x' }, antwort, lastError, extra = {} } = {}) {
  const gesendet = [];
  const chrome = {
    storage: { local: { get: (key, cb) => cb(Object.assign({ rookhubConfig: cfg }, extra)) } },
    runtime: {
      id: 'repcheck-test',   // ein lebendes Content-Script hat eine Extension-Id; abgehaengt fehlt sie
      lastError: null,
      sendMessage: (msg, cb) => {
        gesendet.push(msg);
        chrome.runtime.lastError = lastError ? { message: lastError } : null;
        cb(typeof antwort === 'function' ? antwort(msg) : antwort);
        chrome.runtime.lastError = null;
      },
    },
  };
  return { chrome, gesendet };
}

test('Nachricht an den Worker: dieselbe Form wie die bisher von Hand gebauten (Charakterisierung)', () => {
  const cfg = { url: 'https://rookhub.example/', token: 'rkh_x' };
  const body = { bid: '1', target: 'repertoire', courseName: 'K', chapters: [] };
  // So stand es bis v1.68.3 in ingest()/ingestChunk()/ingestLive().
  assert.deepStrictEqual(Rookhub.buildMessage(cfg, '/api/extension/chessable/ingest', { body }), {
    type: 'rookhub-fetch',
    url: 'https://rookhub.example/api/extension/chessable/ingest',
    method: 'POST',
    headers: { 'Authorization': 'Bearer rkh_x', 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify(body),
    expect: 'json',
  });
  // GET ohne Rumpf: kein Content-Type, kein body.
  assert.deepStrictEqual(Rookhub.buildMessage({ url: 'https://r.example', token: 't' }, '/api/extension/repertoires'), {
    type: 'rookhub-fetch', url: 'https://r.example/api/extension/repertoires', method: 'GET',
    headers: { 'Authorization': 'Bearer t', 'Accept': 'application/json' }, expect: 'json',
  });
});

test('Fehlerabbildung: 401 heißt immer „Token ungültig", sonst Servertext, Worker-Fehler oder HTTP-Status', () => {
  const e401 = Rookhub.responseError({ ok: false, status: 401, body: null }, t);
  assert.deepStrictEqual([e401.message, e401.status, e401.tokenInvalid], ['err.tokenInvalid', 401, true]);
  assert.strictEqual(Rookhub.responseError({ ok: false, status: 400, body: { message: 'No lines.' } }, t).message, 'No lines.');
  assert.strictEqual(Rookhub.responseError({ ok: false, status: 0, error: 'target origin not allowed' }, t).message, 'target origin not allowed');
  const e500 = Rookhub.responseError({ ok: false, status: 500, body: '<html>' }, t);
  assert.deepStrictEqual([e500.message, e500.tokenInvalid], ['err.http {"status":500}', false]);
  assert.strictEqual(Rookhub.responseError(undefined, t).message, 'err.noBackground');
});

test('request: liest die Config, schickt über den Worker und liefert den Rumpf', async () => {
  const { chrome, gesendet } = fakeChrome({ antwort: { ok: true, status: 200, body: { imported: 3 } } });
  const client = Rookhub.create({ t, chrome });
  assert.deepStrictEqual(await client.request('/api/extension/chessable/ingest/live', { body: { a: 1 } }), { imported: 3 });
  assert.strictEqual(gesendet[0].url, 'https://rookhub.example/api/extension/chessable/ingest/live');
  assert.strictEqual(gesendet[0].headers.Authorization, 'Bearer rkh_x');
});

test('request: ohne Verbindung, bei Laufzeitfehler und bei 401 ein Fehler mit lesbarer Meldung', async () => {
  const ohne = fakeChrome({ cfg: { url: 'https://rookhub.example' } });
  await assert.rejects(Rookhub.create({ t, chrome: ohne.chrome }).request('/x', { body: {} }),
    (e) => e.notConnected === true && e.message === 'err.notConnected');
  assert.strictEqual(ohne.gesendet.length, 0, 'ohne Token darf nichts rausgehen');
  const weg = fakeChrome({ lastError: 'Message port closed.' });
  await assert.rejects(Rookhub.create({ t, chrome: weg.chrome }).request('/x'), /Message port closed/);
  const tot = fakeChrome({ antwort: { ok: false, status: 401, body: null } });
  await assert.rejects(Rookhub.create({ t, chrome: tot.chrome }).request('/x', { body: {} }),
    (e) => e.tokenInvalid === true && e.message === 'err.tokenInvalid');
});

// Die drei Import-Pfade aus chessable-activity.js, gegen den echten Client und ein gestubbtes chrome ausgeführt.
function ladeImportPfade(antwort, live = {}, extra = {}) {
  // Seit der Zerlegung Z36: rookhubRequest in chessable-activity.js, ingest-Wege in chessable-activity/import-bridge.js,
  // markImported in chessable-activity/progress-overlay.js — finde() sucht die Anker in allen Laufzeitdateien.
  const { finde } = require('./helpers/quelle.js');
  const block = finde('  async function rookhubRequest(', '  // ---- Teil-Dateien verdrahten')
    + finde('  async function ingest(bid, chapters, target, courseName)', '  // Ein Kapitel-Chunk an den kapitelweisen Ingest')
    + finde('  async function ingestChunk(', '  // V1: nur den passiven Mitschnitt')
    + finde('  function markImported(bid, chapters) {', '  // ======')
    + finde('  async function ingestLive(', '  // Anhängen in Portionen');
  const { chrome, gesendet } = fakeChrome({ antwort, extra });
  const client = Rookhub.create({ t, chrome });
  const readConfig = () => Rookhub.readConfig(chrome);
  // markImported (Live-Zaehler „Auf RookHub") haengt an ingestChunk/ingestLive: ohne geladene Struktur
  // (progressBid null) tut es nichts.
  const fns = new Function('chrome', 't', 'readConfig', 'Rookhub', 'progressBid', 'importedOids', 'annotateDom', 'self',
    block + '\nreturn { ingest, ingestChunk, ingestLive };')(chrome, t, readConfig, client,
    live.progressBid != null ? live.progressBid : null, live.importedOids || new Set(), live.annotateDom || (() => {}),
    { RepCheckRookhub: Rookhub });
  return { fns, gesendet };
}

test('Chessable-Import: ein widerrufener Token meldet „Token ungültig" statt „HTTP 401" (alle drei Pfade)', async () => {
  const { fns, gesendet } = ladeImportPfade({ ok: false, status: 401, body: null });
  const erwartet = (e) => e.message === 'err.tokenInvalid';
  await assert.rejects(fns.ingest('1', [], 'repertoire', 'K'), erwartet);
  await assert.rejects(fns.ingestChunk('s', '1', 'book', 'K', null, true, { aborted: true }), erwartet);
  await assert.rejects(fns.ingestLive('1', 'repertoire', 'K', []), erwartet);
  assert.deepStrictEqual(gesendet.map((m) => m.url.replace('https://rookhub.example', '')),
    ['/api/extension/chessable/ingest', '/api/extension/chessable/ingest/chunk', '/api/extension/chessable/ingest/live']);
});

test('Chessable-Import: Rumpf und Servertexte unverändert (plus useForExtension seit v1.85.0)', async () => {
  const { fns, gesendet } = ladeImportPfade((msg) => (msg.url.endsWith('/chunk')
    ? { ok: false, status: 400, body: { message: 'No captured lines in session.' } }
    : { ok: true, status: 200, body: { imported: 2 } }));
  assert.deepStrictEqual(await fns.ingest('9', [{ x: 1 }], 'book', 'Kurs'), { imported: 2 });
  assert.deepStrictEqual(JSON.parse(gesendet[0].body), { bid: '9', target: 'book', courseName: 'Kurs', chapters: [{ x: 1 }], useForExtension: true });
  await assert.rejects(fns.ingestChunk('s1', '9', 'book', 'Kurs', null, true, { aborted: true }), /No captured lines in session\./);
  assert.deepStrictEqual(JSON.parse(gesendet[1].body),
    { sessionId: 's1', bid: '9', target: 'book', courseName: 'Kurs', chapter: null, final: true, aborted: true, useForExtension: true });
  assert.deepStrictEqual(await fns.ingestLive('9', 'repertoire', 'Kurs', []), { imported: 2 });
  assert.deepStrictEqual(JSON.parse(gesendet[2].body), { bid: '9', target: 'repertoire', courseName: 'Kurs', chapters: [], useForExtension: true });
});

// Einstellung „Neue Repertoires automatisch für die Prüfung verwenden" aus (v1.85.0): alle drei Wege schicken false.
test('Chessable-Import: rcAutoUseForExtension false → useForExtension false in ingest, jedem Chunk und live', async () => {
  const { fns, gesendet } = ladeImportPfade({ ok: true, status: 200, body: { imported: 1 } }, {}, { rcAutoUseForExtension: false });
  await fns.ingest('9', [], 'repertoire', 'K');
  await fns.ingestChunk('s', '9', 'book', 'K', null, false);
  await fns.ingestChunk('s', '9', 'book', 'K', null, true);
  await fns.ingestLive('9', 'repertoire', 'K', []);
  assert.deepStrictEqual(gesendet.map((m) => JSON.parse(m.body).useForExtension), [false, false, false, false]);
});

test('Auslieferung: die Lib lädt VOR chessable-activity.js, auch beim Nachladen aus dem Popup', () => {
  const manifest = JSON.parse(lies('extension/manifest.json'));
  const chessable = manifest.content_scripts.find((c) => c.js.includes('chessable-activity.js'));
  const js = chessable.js;
  assert.ok(js.includes('lib/rookhub-client.js'), 'Manifest liefert lib/rookhub-client.js nicht aus');
  assert.ok(js.indexOf('lib/rookhub-client.js') < js.indexOf('chessable-activity.js'));
  // Das Popup lädt die Manifest-Liste nach (test/nachlade-listen.test.js), also auch die Lib in dieser Reihenfolge.
  assert.match(require('./helpers/quelle.js').popupWelt(), /files: manifestScripts\('chessable-activity\.js'\)/);   // seit Z39 popup-import.js
});

test('Die Import-Pfade bauen den Aufruf nicht mehr von Hand', () => {
  const src = require('./helpers/quelle.js').welt('chessable-activity.js');   // seit Z36 die ganze Welt
  for (const endpunkt of ['/api/extension/chessable/ingest\'', '/api/extension/chessable/ingest/chunk\'', '/api/extension/chessable/ingest/live\'']) {
    const i = src.indexOf(endpunkt);
    assert.ok(i > 0, 'Endpunkt fehlt: ' + endpunkt);
    const umgebung = src.slice(Math.max(0, i - 300), i + 200);
    assert.doesNotMatch(umgebung, /type: 'rookhub-fetch'|'Bearer ' \+/, 'von Hand gebaut: ' + endpunkt);
    assert.match(umgebung, /rookhubRequest\(/);
  }
});

test('Standard-Instanz: überall dieselbe Adresse wie in der Lib (sonst lehnt der Worker die token-losen Linien ab)', () => {
  const fundstellen = {
    'extension/background.js': /const ROOKHUB_PROD = \['([^']+)'/,
    'extension/video-archiv.js': /const DEFAULT_URL = '([^']+)'/,
    'extension/popup-connection.js': /const ROOKHUB_DEFAULT_URL = '([^']+)'/,
    'extension/welcome.js': /const ROOKHUB_DEFAULT_URL = '([^']+)'/,
    'extension/chessable-activity/capture-harvest.js': /const DEFAULT_ROOKHUB_URL = '([^']+)'/,
  };
  for (const [datei, muster] of Object.entries(fundstellen)) {
    const m = muster.exec(lies(datei));
    assert.ok(m, 'Standard-Adresse nicht gefunden in ' + datei);
    assert.strictEqual(m[1], Rookhub.DEFAULT_URL, datei + ' weicht ab');
  }
  assert.strictEqual(Rookhub.DEFAULT_URL, 'https://rookhub.org');
  // Die frühere Adresse derselben Instanz (v1.91.0) steht in allen drei Listen gleich.
  assert.ok(lies('extension/background.js').includes(`const ROOKHUB_PROD = ['${Rookhub.DEFAULT_URL}', '${Rookhub.LEGACY_URL}'];`));
  assert.ok(lies('extension/video-archiv.js').includes(`const PROD_URLS = [DEFAULT_URL, '${Rookhub.LEGACY_URL}'];`));
});

// „Auf RookHub: 80/741" zaehlt waehrend des Holens mit (gemeldet 07.10.2026: der Zaehler stand, darunter liefen die
// Linien). Was RookHub angenommen hat, gilt sofort als importiert — fuer den angezeigten Kurs, und nur fuer ihn.
test('Live-Zaehler: angenommene Linien gelten sofort als importiert (Chunk und Live)', async () => {
  const importedOids = new Set(['1']);
  let markiert = 0;
  const { fns } = ladeImportPfade({ ok: true, status: 200, body: { imported: 2 } },
    { progressBid: '55720', importedOids, annotateDom: () => { markiert++; } });

  await fns.ingestChunk('s', '55720', 'book', 'Kurs', { chapterJson: '{}', lines: ['a', null], lineOids: ['1', '2'] }, false);
  assert.deepStrictEqual([...importedOids].sort(), ['1', '2']);
  await fns.ingestLive('55720', 'repertoire', 'Kurs', [{ chapterJson: '{}', lines: ['x'], lineOids: ['3'] }, { lineOids: [4] }]);
  assert.deepStrictEqual([...importedOids].sort(), ['1', '2', '3', '4']);
  assert.strictEqual(markiert, 2, 'die Marker an der Seite werden je neuer Lieferung nachgezogen');

  await fns.ingestChunk('s', '55720', 'book', 'Kurs', null, true);   // Abschluss-Chunk ohne Kapitel
  assert.strictEqual(markiert, 2, 'nichts Neues → nichts neu zeichnen');
});

test('Live-Zaehler: ein anderer Kurs und ein gescheitertes Paket aendern nichts', async () => {
  const importedOids = new Set();
  const fremd = ladeImportPfade({ ok: true, status: 200, body: {} }, { progressBid: '1', importedOids });
  await fremd.fns.ingestLive('2', 'repertoire', 'K', [{ lineOids: ['9'] }]);
  assert.strictEqual(importedOids.size, 0);
  const kaputt = ladeImportPfade({ ok: false, status: 500, body: null }, { progressBid: '1', importedOids });
  await assert.rejects(kaputt.fns.ingestLive('1', 'repertoire', 'K', [{ lineOids: ['9'] }]));
  assert.strictEqual(importedOids.size, 0, 'nur was RookHub angenommen hat, zaehlt');
});

// Gemeldet 07.10.2026: „Error: Not connected to RookHub" mitten in „Kurs holen" — die Verbindung war in Ordnung, die
// Erweiterung wurde waehrend des Laufs aktualisiert, und das abgehaengte Content-Script konnte den Speicher nicht mehr
// lesen. Das ist eine andere Meldung mit einem anderen Ausweg (Seite neu laden).
test('request: abgehaengtes Content-Script (Erweiterung neu geladen) meldet das, nicht „nicht verbunden"', async () => {
  const ab = fakeChrome();
  delete ab.chrome.runtime.id;
  ab.chrome.storage.local.get = () => { throw new Error('Extension context invalidated.'); };
  await assert.rejects(Rookhub.create({ t, chrome: ab.chrome }).request('/x', { body: {} }),
    (e) => e.contextInvalidated === true && e.message === 'err.extensionReloaded' && !e.notConnected);
  assert.strictEqual(ab.gesendet.length, 0);

  // Erst beim Senden abgehaengt: der Worker antwortet mit lastError „context invalidated".
  const spaet = fakeChrome({ lastError: 'Extension context invalidated.' });
  await assert.rejects(Rookhub.create({ t, chrome: spaet.chrome }).request('/x', { body: {} }),
    (e) => e.contextInvalidated === true && e.message === 'err.extensionReloaded');

  // Wirklich ohne Token bleibt es „nicht verbunden".
  const ohne = fakeChrome({ cfg: { url: 'https://rookhub.example' } });
  await assert.rejects(Rookhub.create({ t, chrome: ohne.chrome }).request('/x', { body: {} }), (e) => e.notConnected === true);
});

// Gemeldet 07.10.2026: jeder Buch-Teil scheiterte, während die direkten chrome.runtime-Aufrufe derselben Datei
// durchgingen. In Firefox-Content-Scripts ist `self` das Fenster der Seite, `self.chrome` fehlt — der Client fand keine
// API und meldete „Erweiterung neu geladen". Das Content-Script gibt `chrome` jetzt mit; ohne API-Objekt ist es nie ein Neuladen.
test('Client: chrome wird ausdrücklich mitgegeben, und „kein API-Objekt" ist kein „neu geladen"', () => {
  const src = lies('extension/chessable-activity.js');
  // Seit v1.80.0 mit `auth: 'import'` (Gastprofil) — `chrome` bleibt ausdrücklich mitgegeben.
  assert.match(src, /self\.RepCheckRookhub\.create\(\{ t, chrome: typeof chrome !== 'undefined' \? chrome : undefined, auth: 'import' \}\)/);
  assert.strictEqual(Rookhub.contextInvalidated(undefined), false);
  assert.strictEqual(Rookhub.contextInvalidated({ runtime: {} }), true, 'abgehängt: API da, aber ohne id');
  assert.strictEqual(Rookhub.contextInvalidated({ runtime: { id: 'x' } }), false);
});

// RookHub startet neu (v1.83.0, gemeldet 20.12.2026): „Alle Kurse holen" brach bei Kurs 61/73 mit „invalid json" ab, als der
// Proxy während eines Deploys 502 + HTML lieferte. Import-Clients wiederholen 502/503/504 und Nicht-JSON-Fehlerseiten.
test('Import-Client: 502/HTML wird mit Pause wiederholt und meldet jeden Versuch', async () => {
  const alt = Rookhub.TRANSIENT_RETRY_MS.slice();
  Rookhub.TRANSIENT_RETRY_MS.fill(0);
  try {
    let n = 0;
    const antworten = [
      { ok: false, status: 502, error: 'invalid json' },
      { ok: false, status: 503, body: null },
      { ok: true, status: 200, body: { saved: 3 } },
    ];
    const { chrome, gesendet } = fakeChrome({ antwort: () => antworten[n++] });
    const versuche = [];
    const c = Rookhub.create({ t, chrome, auth: 'import', onRetry: (i) => versuche.push(i) });
    const body = await c.request('/api/extension/course-import', { body: { pgn: 'x' } });
    assert.deepStrictEqual(body, { saved: 3 });
    assert.strictEqual(gesendet.length, 3);
    assert.deepStrictEqual(versuche.map((v) => [v.attempt, v.status, v.max]), [[1, 502, 5], [2, 503, 5]]);
  } finally { alt.forEach((v, i) => { Rookhub.TRANSIENT_RETRY_MS[i] = v; }); }
});

test('Import-Client: endgültig nicht erreichbar → verständliche Meldung mit Statuscode statt „invalid json"', async () => {
  const alt = Rookhub.TRANSIENT_RETRY_MS.slice();
  Rookhub.TRANSIENT_RETRY_MS.fill(0);
  try {
    const { chrome, gesendet } = fakeChrome({ antwort: { ok: false, status: 502, error: 'invalid json' } });
    const c = Rookhub.create({ t, chrome, auth: 'import' });
    await assert.rejects(c.request('/api/extension/course-import', { body: {} }), (e) => {
      assert.strictEqual(e.message, 'err.rookhubUnavailable {"status":502}');
      assert.strictEqual(e.status, 502);
      assert.strictEqual(e.rookhubUnavailable, true);
      return true;
    });
    assert.strictEqual(gesendet.length, 1 + Rookhub.TRANSIENT_RETRY_MS.length);
  } finally { alt.forEach((v, i) => { Rookhub.TRANSIENT_RETRY_MS[i] = v; }); }
});

test('Nicht vorübergehend: 200 mit HTML (falsche Adresse), 400, 500 und Clients ohne Import-Weg werden nicht wiederholt', async () => {
  assert.strictEqual(Rookhub.isTransient({ ok: false, status: 200, error: 'invalid json' }), false);
  assert.strictEqual(Rookhub.isTransient({ ok: false, status: 400, body: { message: 'x' } }), false);
  assert.strictEqual(Rookhub.isTransient({ ok: false, status: 500, body: null }), false);
  assert.strictEqual(Rookhub.isTransient({ ok: false, error: 'timeout after 300 s' }), false);
  assert.strictEqual(Rookhub.isTransient({ ok: false, error: 'Failed to fetch' }), true);
  assert.strictEqual(Rookhub.isTransient({ ok: false, status: 504 }), true);
  assert.strictEqual(Rookhub.responseError({ ok: false, status: 200, error: 'invalid json' }, t).message, 'invalid json');
  const { chrome, gesendet } = fakeChrome({ antwort: { ok: false, status: 502, error: 'invalid json' } });
  await assert.rejects(Rookhub.create({ t, chrome }).request('/api/extension/repertoires'));
  assert.strictEqual(gesendet.length, 1);
});

test('storedCoursePgn: gleicher Hash → kein PGN über die Leitung; anderer Stand, ältere Instanz und „noch nichts"', async () => {
  const pgn = '1. e4 *\n', neu = '1. d4 *\n';
  const gefragt = [];
  const client = (antwort) => {
    gefragt.length = 0;
    return Rookhub.create({ t: (k) => k, auth: 'import', chrome: { storage: { local: { get: (k, cb) => cb({ rookhubConfig: { url: 'https://rh.test', token: 'rkh_x' } }), set: (o, cb) => cb && cb() } },
      runtime: { id: 'x', lastError: null, sendMessage: (m, cb) => {
        gefragt.push(m.url.replace('https://rh.test/api/extension/course-import?source=chessly&courseId=', ''));
        cb({ ok: true, status: 200, body: antwort(/meta=true/.test(m.url)) });
      } } } });
  };
  const hash = await Rookhub.sha256Hex(pgn);
  assert.strictEqual(await client(() => ({ found: true, hash })).storedCoursePgn('chessly', 'a b', pgn), pgn);
  assert.deepStrictEqual(gefragt, ['a%20b&meta=true']);
  assert.strictEqual(await client((meta) => (meta ? { found: true, hash: 'anders' } : { found: true, pgn: neu })).storedCoursePgn('chessly', 'k', pgn), neu);
  assert.deepStrictEqual(gefragt, ['k&meta=true', 'k']);
  assert.strictEqual(await client(() => ({ found: true, pgn: neu })).storedCoursePgn('chessly', 'k', pgn), neu);
  assert.deepStrictEqual(gefragt, ['k&meta=true'], 'ältere Instanz: PGN kommt gleich mit');
  assert.strictEqual(await client(() => ({ found: false })).storedCoursePgn('chessly', 'k'), '');
  assert.deepStrictEqual(gefragt, ['k']);
});
