'use strict';

// Wiederholungen nach Fehlern auf chessable.com, mit gefälschter Uhr: Live-Anhängen (import-bridge.js), Fortschritts-
// Zähler (progress-overlay.js) und Trainingszeit (activity-tracker.js). Regel: wachsende Pause mit Obergrenze; was sich
// ohne Zutun nicht ändert, hält an, bis Verbindung oder Eingabe wechseln; der Grund steht im Status.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '..', 'extension');
const Crawl = require(path.join(EXT, 'lib/chessable-crawl.js'));
const MIN = 60 * 1000;

const ruhe = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

function umgebung(teil, extra = {}) {
  let jetzt = 1_000_000;
  let nr = 0;
  const timer = new Map();
  const plane = (fn, ms, takt) => { timer.set(++nr, { fn, at: jetzt + (ms || 0), takt }); return nr; };
  class FakeDate extends Date { static now() { return jetzt; } }
  const ctx = {
    console, Promise, Map, Set, Object, Array, JSON, Math, String, Number, RegExp, Error, encodeURIComponent, TextEncoder,
    Date: FakeDate,
    setTimeout: (fn, ms) => plane(fn, ms), clearTimeout: (id) => timer.delete(id),
    setInterval: (fn, ms) => plane(fn, ms, ms), clearInterval: (id) => timer.delete(id),
    ...extra,
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.RepCheckCrawl = Crawl;
  ctx.RepCheckActivity = { videoCount: { saveList() {}, noteCourseText() {}, noteCourse() {}, reset() {} } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(EXT, 'chessable-activity', teil), 'utf8'), ctx, { filename: teil });
  return {
    ctx,
    now: () => jetzt,
    // Uhr vorstellen und dabei jeden fälligen Timer in Reihenfolge ausführen.
    async vor(ms) {
      const ende = jetzt + ms;
      for (;;) {
        const n = [...timer.entries()].filter(([, x]) => x.at <= ende).sort((a, b) => a[1].at - b[1].at)[0];
        if (!n) break;
        const [id, x] = n;
        jetzt = Math.max(jetzt, x.at);
        if (x.takt) x.at += x.takt; else timer.delete(id);
        x.fn();
        await ruhe();
      }
      jetzt = ende;
      await ruhe();
    },
  };
}

function fehler(status, extra) { return Object.assign(new Error('Grund ' + status), { status }, extra); }

function bruecke(antwort) {
  const u = umgebung('import-bridge.js', { chrome: { storage: { local: { set() {} } }, runtime: { onMessage: { addListener: (fn) => { u.popup = fn; } } } } });
  const BR = u.ctx.RepCheckActivity.bridge;
  const cap = { bid: '7', games: {}, lists: {}, oidToLid: {}, courseText: null };
  const s = {
    u, BR, cap, anfragen: [], angenommen: [],
    fehlen: () => Object.keys(cap.games).filter((o) => !s.angenommen.includes(o)),
    cfg: { url: 'https://rookhub.example', token: 'a' },
    antwort,
    linie(oid, lid = '1') {
      cap.lists[lid] = cap.lists[lid] || '{"list":' + lid + '}';
      cap.oidToLid[oid] = lid;
      cap.games[oid] = '{"game":' + oid + '}';
      BR.scheduleAutoImport();
    },
    aktion(msg) { let r; u.popup(Object.assign({ type: 'rc-import' }, msg), {}, (x) => { r = x; }); return r; },
    status: () => BR.importState().status,
    async verbindung(cfg) { s.cfg = cfg; if (BR.connectionChanged) await BR.connectionChanged(); await ruhe(); },
  };
  BR.init({
    S: { importedOids: new Set() }, t: (k, p) => k + (p ? ' ' + JSON.stringify(p) : ''), cap,
    rookhubRequest: async (pfad, body) => {
      s.anfragen.push({ at: u.now(), pfad, target: body.target, oids: Array.from(body.chapters).flatMap((c) => [...(c.lineOids || [])]) });
      const res = await s.antwort(body, s);
      s.angenommen.push(...Array.from(body.chapters).flatMap((c) => [...(c.lineOids || [])]));
      return res;
    },
    readConfig: async () => s.cfg,
    currentCourseId: () => cap.bid, pageCourseId: () => cap.bid, bestCourseName: () => 'Kurs',
    capturedChapters: () => [{ chapterJson: '{}', lines: Object.values(cap.games), lineOids: Object.keys(cap.games) }],
    capturedLineCount: () => 0, markImported() {}, ensureProgress() {}, crawlAndImport() {},
  });
  BR.installPopupBruecke();
  return s;
}

test('Live-Anhängen: nach Fehlern wachsende Pause, begrenzte Zahl von Versuchen, Grund im Status', async () => {
  const s = bruecke(() => { throw fehler(500); });
  s.linie('11');
  await s.u.vor(6 * 60 * MIN);
  const abstaende = s.anfragen.slice(1).map((a, i) => a.at - s.anfragen[i].at);
  assert.ok(s.anfragen.length >= 3 && s.anfragen.length <= 12, s.anfragen.length + ' Versuche in 6 h');
  assert.ok(abstaende.every((a, i) => i === 0 || a >= abstaende[i - 1]), 'Abstände wachsen: ' + abstaende);
  assert.ok(abstaende[0] >= 5000 && abstaende.at(-1) >= 10 * MIN, 'Abstände: ' + abstaende);
  assert.match(s.status(), /Grund 500/);
});

test('Live-Anhängen: neue Linien verkürzen die Pause nicht, auch nicht während eines laufenden Versuchs', async () => {
  let los;
  const s = bruecke(() => new Promise((_, nein) => { los = () => nein(fehler(500)); }));
  s.linie('11');
  await s.u.vor(1500);
  assert.strictEqual(s.anfragen.length, 1);
  s.linie('12');           // kommt an, während die Anfrage läuft
  los(); await ruhe();
  s.linie('13');           // kommt in der Pause an
  await s.u.vor(4900);
  assert.strictEqual(s.anfragen.length, 1, 'die Pause gilt für alle');
  await s.u.vor(200);
  assert.deepStrictEqual(s.anfragen[1].oids, ['11', '12', '13']);
});

test('Live-Anhängen: nach einem Erfolg beginnt die Pause wieder klein', async () => {
  let kaputt = true;
  const s = bruecke(() => { if (kaputt) throw fehler(500); return { imported: 1 }; });
  s.linie('11');
  await s.u.vor(1500 + 5000 + 10000 - 1);
  kaputt = false;
  await s.u.vor(1);
  assert.strictEqual(s.anfragen.length, 3);
  assert.match(s.status(), /liveAppended/);
  kaputt = true;
  s.linie('12');
  await s.u.vor(1500 + 5000);
  assert.strictEqual(s.anfragen.length, 5);
});

for (const [name, err] of [
  ['401', () => fehler(401)],
  ['403', () => fehler(403)],
  ['nicht verbunden', () => fehler(undefined, { notConnected: true })],
]) {
  test(`Live-Anhängen: ${name} hält an, eine geänderte Verbindung setzt fort`, async () => {
    const s = bruecke((_, x) => { if (x.cfg.token !== 'b') throw err(); return { imported: 1 }; });
    s.linie('11');
    await s.u.vor(60 * MIN);
    assert.strictEqual(s.anfragen.length, 1);
    s.linie('12');
    await s.u.vor(60 * MIN);
    assert.strictEqual(s.anfragen.length, 1, 'eine neue Linie ändert daran nichts');
    assert.match(s.status(), /livePaused.*Grund/);
    await s.verbindung({ url: 'https://rookhub.example', token: 'a' });
    await s.u.vor(MIN);
    assert.strictEqual(s.anfragen.length, 1, 'gleiche Verbindung neu gespeichert: nichts senden');
    await s.verbindung({ url: 'https://rookhub.example', token: 'b' });
    await s.u.vor(MIN);
    assert.strictEqual(s.anfragen.length, 2);
    assert.deepStrictEqual(s.anfragen[1].oids, ['11', '12']);
    assert.match(s.status(), /liveAppended/);
  });
}

test('Live-Anhängen: wechselt die Verbindung während der Anfrage, folgt ein weiterer Versuch', async () => {
  const s = bruecke((_, x) => {
    if (x.anfragen.length === 1) { x.cfg = { url: 'https://rookhub.example', token: 'b' }; throw fehler(401); }
    return { imported: 1 };
  });
  s.linie('11');
  await s.u.vor(MIN);
  assert.strictEqual(s.anfragen.length, 2);
});

test('Live-Anhängen: ein ständig wechselndes, immer abgelehntes Token bleibt bei wenigen Versuchen', async () => {
  const s = bruecke((_, x) => { x.cfg = { url: 'https://rookhub.example', token: 'g' + x.anfragen.length }; throw fehler(401); });
  s.linie('11');
  for (let i = 0; i < 50; i++) { await s.verbindung(s.cfg); await s.u.vor(MIN); }
  assert.ok(s.anfragen.length <= 12, s.anfragen.length + ' Versuche');
});

test('Live-Anhängen: 403 — ein anderes Ziel ist eine neue Eingabe', async () => {
  const s = bruecke((b) => { if (b.target === 'repertoire') throw fehler(403); return { imported: 1 }; });
  s.linie('11');
  await s.u.vor(MIN);
  assert.strictEqual(s.anfragen.length, 1);
  s.aktion({ action: 'setTarget', target: 'repertoire' });
  await s.u.vor(MIN);
  assert.strictEqual(s.anfragen.length, 1, 'gleiches Ziel: nichts Neues');
  s.aktion({ action: 'setTarget', target: 'book' });
  await s.u.vor(MIN);
  assert.deepStrictEqual(s.anfragen.map((a) => a.target), ['repertoire', 'book']);
});

for (const status of [400, 413]) {
  test(`Live-Anhängen: ${status} — abgelehnte Linien gehen nicht erneut raus, neue schon`, async () => {
    const s = bruecke((b) => {
      if (b.chapters.some((c) => c.lineOids.includes('11'))) throw fehler(status);
      return { imported: 1 };
    });
    s.linie('11');
    await s.u.vor(60 * MIN);
    assert.strictEqual(s.anfragen.length, 1);
    assert.match(s.status(), new RegExp('liveRejected.*Grund ' + status));
    s.linie('12');
    await s.u.vor(60 * MIN);
    assert.deepStrictEqual(s.anfragen.map((a) => a.oids), [['11'], ['12']]);
    assert.match(s.status(), /liveAppended.*liveRejected/, 'der Grund bleibt neben dem Erfolg stehen');
  });
}

test('Live-Anhängen: eine abgelehnte Portion hält die übrigen nicht auf, angenommene gehen nicht doppelt raus', async () => {
  const s = bruecke((b) => { if (b.chapters.some((c) => c.lineOids.includes('12'))) throw fehler(400); return { imported: 1 }; });
  const gross = 'x'.repeat(5 * 1024 * 1024);   // je Linie eine eigene Portion (8 MB)
  for (const oid of ['11', '12', '13']) { s.linie(oid); s.cap.games[oid] = gross; }
  await s.u.vor(60 * MIN);
  assert.deepStrictEqual(s.anfragen.map((a) => a.oids), [['11'], ['12'], ['13']]);
});

for (const status of [400, 413]) {
  test(`Live-Anhängen: ${status} — in einer gemeinsamen Portion bleibt nur die schuldige Linie zurück`, async () => {
    const s = bruecke((b) => { if (b.chapters.some((c) => c.lineOids.includes('57'))) throw fehler(status); return { imported: b.chapters.length }; });
    for (let i = 1; i <= 100; i++) s.linie(String(i), String(1 + (i % 3)));
    await s.u.vor(60 * MIN);
    assert.strictEqual(s.anfragen[0].oids.length, 100, 'erst alles in einer Portion');
    assert.deepStrictEqual(s.fehlen(), ['57']);
    assert.ok(s.anfragen.length <= 15, s.anfragen.length + ' Anfragen');
    assert.strictEqual(s.anfragen.at(-1).at, s.anfragen[0].at, 'ohne Wartezeit');
    assert.match(s.status(), /liveAppended.*"sent":99.*liveRejected \{"count":1/);
  });
}

test('Live-Anhängen: lehnt RookHub alles ab, bleibt es bei begrenzt vielen Anfragen mit Pausen dazwischen', async () => {
  const s = bruecke(() => { throw fehler(400); });
  for (let i = 1; i <= 1000; i++) s.linie(String(i));
  await s.u.vor(1500);
  assert.ok(s.anfragen.length <= 30, s.anfragen.length + ' Anfragen im ersten Lauf');
  await s.u.vor(12 * 60 * MIN);
  assert.ok(s.anfragen.length <= 300, s.anfragen.length + ' Anfragen in 12 h');
  assert.match(s.status(), /liveStopped.*Grund 400.*liveRejected/);
});

test('Live-Anhängen: mehrere abgelehnte Linien halten die übrigen nicht auf', async () => {
  const schlecht = ['3', '40', '41', '77', '120', '199'];
  const s = bruecke((b) => { if (b.chapters.some((c) => c.lineOids.some((o) => schlecht.includes(o)))) throw fehler(400); return { imported: 1 }; });
  for (let i = 1; i <= 200; i++) s.linie(String(i));
  await s.u.vor(5 * MIN);
  assert.deepStrictEqual(s.fehlen(), schlecht);
});

for (const status of [500, 502]) {
  test(`Live-Anhängen: dauerhaft ${status} wegen einer Linie — die übrigen und alle neuen kommen an`, async () => {
    const s = bruecke((b) => { if (b.chapters.some((c) => c.lineOids.includes('12'))) throw fehler(status); return { imported: 1 }; });
    for (const oid of ['11', '12', '13']) s.linie(oid);
    await s.u.vor(5 * MIN);
    assert.deepStrictEqual(s.fehlen(), ['12']);
    for (let i = 20; i < 32; i++) { s.linie(String(i)); await s.u.vor(20 * MIN); }
    assert.deepStrictEqual(s.fehlen(), ['12']);
    assert.match(s.status(), new RegExp('liveRejected.*Grund ' + status));
    const n = s.anfragen.filter((a) => a.oids.includes('12')).length;
    assert.ok(n <= 25, n + ' Versuche mit der schuldigen Linie');
    s.linie('40');
    await s.u.vor(60 * MIN);
    assert.strictEqual(s.anfragen.filter((a) => a.oids.includes('12')).length, n, 'danach bleibt sie liegen');
    const doppelt = s.angenommen.filter((o, i) => s.angenommen.indexOf(o) !== i);
    assert.deepStrictEqual(doppelt, [], 'nichts Angenommenes geht doppelt raus');
  });
}

test('Live-Anhängen: nach einem langen Ausfall kommt alles an, keine Linie gilt als abgelehnt', async () => {
  let kaputt = true;
  const s = bruecke(() => { if (kaputt) throw fehler(503); return { imported: 1 }; });
  for (let i = 1; i <= 50; i++) s.linie(String(i));
  await s.u.vor(6 * 60 * MIN);
  assert.ok(s.anfragen.length <= 20, s.anfragen.length + ' Anfragen im Ausfall');
  assert.match(s.status(), /liveStopped/);
  kaputt = false;
  s.linie('51');
  await s.u.vor(20 * MIN);
  assert.deepStrictEqual(s.fehlen(), []);
  assert.doesNotMatch(s.status(), /liveRejected/);
});

test('Live-Anhängen: wechselt das Ziel während der Anfrage, gilt eine Ablehnung nicht fürs neue', async () => {
  const s = bruecke((b, x) => {
    if (b.target === 'repertoire') { x.aktion({ action: 'setTarget', target: 'book' }); throw fehler(400); }
    return { imported: 1 };
  });
  s.linie('11'); s.linie('12');
  await s.u.vor(MIN);
  assert.deepStrictEqual(s.anfragen.map((a) => [a.target, a.oids]), [['repertoire', ['11', '12']], ['book', ['11', '12']]]);
  assert.match(s.status(), /liveAppended/);
});

test('„Mitschnitt importieren" hebt den Halt auf und schickt nichts doppelt', async () => {
  let kaputt = true;
  const s = bruecke(() => { if (kaputt) throw fehler(401); return { imported: 1 }; });
  s.linie('11');
  await s.u.vor(MIN);
  kaputt = false;
  s.aktion({ action: 'importCaptured' });
  await s.u.vor(MIN);
  assert.deepStrictEqual(s.anfragen.map((a) => a.pfad.split('/').pop()), ['live', 'ingest']);
  s.linie('12');
  await s.u.vor(MIN);
  assert.deepStrictEqual(s.anfragen.at(-1).oids, ['12']);
});

// ─── Fortschritts-Zähler ───────────────────────────────────────────────
function fortschritt({ kurs, stand }) {
  const u = umgebung('progress-overlay.js', {
    location: { pathname: '/course/7/', origin: 'https://www.chessable.com' },
    document: { querySelector: () => null, querySelectorAll: () => [] },
    chrome: { runtime: { sendMessage: (m, cb) => { z.rookhub++; cb(stand()); } }, storage: { local: { get: (k, cb) => cb({}), set() {} } } },
    RepCheckCourseId: { COURSE_PAGE_RE: /^\/course\// },
  });
  const z = { u, chessable: 0, rookhub: 0, PR: null, S: {} };
  // Die Lib wird beim Laden gelesen — die Datei kennt sie über self.
  z.PR = u.ctx.RepCheckActivity.progress;
  z.PR.init({
    S: z.S, t: (k) => k, readConfig: async () => ({ url: 'https://rookhub.example', token: 'a' }), now: u.now,
    cap: { bid: null, courseText: null }, currentCourseId: () => '7',
    chessableGet: async () => { z.chessable++; return kurs(); }, sleep: async () => {}, crawlPauseMs: () => 0, applySuggestedTarget() {},
  });
  z.takte = async (minuten) => { for (let i = 0; i < minuten * 12; i++) { await z.PR.ensureProgress(false); await u.vor(5000); } };
  return z;
}
const KURS = JSON.stringify({ course: { data: [{ id: 1, title: 'K', variations: [{ id: 11 }] }] } });

test('Fortschritt: scheitert getCourse, fragt der Takt mit wachsender Pause nach', async () => {
  const z = fortschritt({ kurs: () => { throw new Error('403'); }, stand: () => ({ ok: true, body: { oids: [] } }) });
  await z.takte(120);
  assert.ok(z.chessable >= 3 && z.chessable <= 9, z.chessable + ' getCourse-Abrufe in 2 h');
  const vorher = z.chessable;
  await z.PR.ensureProgress(true);
  assert.strictEqual(z.chessable, vorher, 'auch ein Anstoß aus dem Live-Anhängen wartet');
  z.PR.resetPause();
  await z.PR.ensureProgress(true);
  assert.strictEqual(z.chessable, vorher + 1, 'Verbindungswechsel oder Popup: sofort');
});

test('Fortschritt: antwortet RookHub nicht, wächst die Pause; danach wieder alle 60 s', async () => {
  let ok = false;
  const z = fortschritt({ kurs: () => KURS, stand: () => (ok ? { ok: true, body: { oids: [] } } : { ok: false, status: 401 }) });
  await z.takte(120);
  assert.ok(z.rookhub >= 3 && z.rookhub <= 9, z.rookhub + ' Abfragen in 2 h');
  ok = true;
  z.PR.resetPause();
  z.rookhub = 0;
  await z.takte(10);
  assert.ok(z.rookhub >= 9 && z.rookhub <= 11, z.rookhub + ' Abfragen in 10 min');
});

// ─── Trainingszeit ─────────────────────────────────────────────────────
function trainingszeit() {
  const doc = {};
  const gesendet = [];
  const z = { doc, gesendet, ok: false };
  const u = umgebung('activity-tracker.js', {
    document: {
      visibilityState: 'visible', hasFocus: () => true, querySelector: (q) => (q === '[data-square]' ? { closest: () => null, parentElement: null } : null),
      querySelectorAll: () => [], addEventListener: (typ, fn) => { (doc[typ] = doc[typ] || []).push(fn); },
    },
    addEventListener: (typ, fn) => { (doc['w.' + typ] = doc['w.' + typ] || []).push(fn); },
    chrome: {
      runtime: { sendMessage: (m, cb) => { gesendet.push({ at: u.now(), sek: JSON.parse(m.body).secondsActive, ok: z.ok }); cb({ ok: z.ok, status: z.ok ? 200 : 401 }); } },
      storage: { local: { get: (k, cb) => cb({}), set() {} } },
    },
  });
  const T = u.ctx.RepCheckActivity.tracker;
  T.init({
    S: {}, readConfig: async () => ({ url: 'https://rookhub.example', token: 'a' }), currentCourseId: () => '7', bestCourseName: () => 'K',
    lookupCourseKind() {}, flushProblemMoves() {}, flushReviewLines() {}, flushSessionMoves() {},
  });
  T.startTakt();
  z.T = T;
  z.sichtbar = (v) => { u.ctx.document.visibilityState = v; };
  z.trainiere = async (minuten) => { for (let i = 0; i < minuten * 2; i++) { T.bump(); await u.vor(30000); } };
  z.angekommen = () => gesendet.filter((g) => g.ok).reduce((n, g) => n + g.sek, 0);
  return z;
}

test('Trainingszeit: abgelehnte Meldungen mit wachsender Pause, die Zeit geht nicht verloren', async () => {
  const z = trainingszeit();
  const { T, gesendet, trainiere } = z;
  await trainiere(50);
  assert.ok(gesendet.length >= 3 && gesendet.length <= 7, gesendet.length + ' Meldungen in 50 min');
  z.ok = true;
  T.resetPause();
  await trainiere(2);
  assert.ok(gesendet.at(-1).sek < 120 && gesendet.at(-2).sek > 45 * 60, 'die ganze Zeit kommt an: ' + JSON.stringify(gesendet.slice(-2)));
  const n = gesendet.length;
  await trainiere(5);
  assert.ok(gesendet.length - n >= 4, 'danach wieder im Minutentakt');
});

for (const ausfall of [70, 90, 200]) {
  test(`Trainingszeit: ${ausfall} min Ausfall — alles kommt an, höchstens 3600 s je Meldung`, async () => {
    const z = trainingszeit();
    await z.trainiere(ausfall);
    z.ok = true;
    await z.trainiere(40);
    const offen = (ausfall + 40) * 60 - z.angekommen();
    assert.ok(offen >= 0 && offen <= 90, offen + ' s fehlen');
    assert.ok(z.gesendet.every((g) => g.sek <= 3600), 'höchstens 3600 s je Meldung');
  });
}

test('Trainingszeit: „hidden" und pagehide zusammen melden dieselbe Zeit nur einmal', async () => {
  const z = trainingszeit();
  z.ok = true;
  await z.trainiere(0.5);
  z.doc.visibilitychange.forEach((fn) => { z.sichtbar('hidden'); fn(); });
  z.doc['w.pagehide'].forEach((fn) => fn());
  await ruhe();
  assert.deepStrictEqual(z.gesendet.map((g) => g.sek), [30]);
});

test('Fortschritt: fällt RookHub aus, bleibt der zuletzt gelesene Stand des Kurses stehen', async () => {
  let ok = true;
  const z = fortschritt({ kurs: () => KURS, stand: () => (ok ? { ok: true, body: { oids: ['11'] } } : { ok: false, status: 503 }) });
  await z.PR.ensureProgress(true);
  assert.deepStrictEqual([...z.S.importedOids], ['11']);
  ok = false;
  await z.PR.ensureProgress(true);
  assert.deepStrictEqual([...z.S.importedOids], ['11']);
});
