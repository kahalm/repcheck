'use strict';

// Ingest in Portionen (v1.59.1): Ein Mitschnitt von ~30 Linien eines kommentierten Kurses (entpackt ~470 KB je
// Linie) ging bisher in EINER Anfrage raus und bekam am Proxy 413 (gemeldet 2026-09-14). splitIngestChapters
// schneidet nach UTF-8-Bytes und verteilt ein zu großes Kapitel auf mehrere Teile mit derselben chapterJson.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { splitIngestChapters, INGEST_BATCH_BYTES } = require('../extension/lib/chessable-crawl.js');
// Seit der Zerlegung Z36 verteilt sich chessable-activity.js auf chessable-activity/*.js: Pruefungen der Art
// „enthaelt X“ laufen gegen die ganze Welt (welt), Bloecke kommen per Anker aus der Datei, in der sie stehen (finde).
const { finde, welt } = require('./helpers/quelle.js');

const bytes = (v) => Buffer.byteLength(JSON.stringify(v));
const linie = (oid, kb, fill = 'x') => JSON.stringify({ game: { id: oid, text: fill.repeat(kb * 1024) } });
const kapitel = (lid, oids, kb) => ({
  chapterJson: JSON.stringify({ list: { id: lid, data: oids.map((o) => ({ id: o })) } }),
  lines: oids.map((o) => linie(o, kb)),
  lineOids: oids.map(String),
});
const alleOids = (batches) => batches.flatMap((b) => b.flatMap((c) => c.lineOids));

test('Deckel liegt deutlich unter dem alten 15-MB-Proxylimit und dem 16-MB-Live-Limit der API', () => {
  assert.ok(INGEST_BATCH_BYTES <= 8 * 1024 * 1024);
});

test('ein kleiner Import bleibt EINE Anfrage mit unveränderten Kapiteln', () => {
  const chapters = [kapitel(1, [11, 12], 2), kapitel(2, [21], 2)];
  const batches = splitIngestChapters(chapters);
  assert.strictEqual(batches.length, 1);
  assert.deepStrictEqual(batches[0].map((c) => c.lineOids), [['11', '12'], ['21']]);
  assert.deepStrictEqual(batches[0].map((c) => c.lines), chapters.map((c) => c.lines));
});

test('Felix-Fall: 30 Linien à 470 KB → mehrere Portionen, jede unter dem Deckel, nichts geht verloren', () => {
  const oids = Array.from({ length: 30 }, (_, i) => 1000 + i);
  const chapters = [kapitel(7, oids.slice(0, 18), 470), kapitel(8, oids.slice(18), 470)];
  const batches = splitIngestChapters(chapters);
  assert.ok(batches.length >= 2, `nur ${batches.length} Portion(en)`);
  for (const b of batches) {
    assert.ok(bytes({ bid: '107621', target: 'repertoire', courseName: 'Attacking Repertoire', chapters: b }) <= INGEST_BATCH_BYTES,
      'eine Portion liegt über dem Deckel');
  }
  assert.deepStrictEqual(alleOids(batches), oids.map(String), 'Reihenfolge oder Linien verändert');
});

test('ein zu großes Kapitel wird geteilt: jeder Teil trägt dieselbe chapterJson, lines und lineOids bleiben gepaart', () => {
  const ch = kapitel(3, Array.from({ length: 12 }, (_, i) => 300 + i), 900);
  const batches = splitIngestChapters([ch], 4 * 1024 * 1024);
  const teile = batches.flat();
  assert.ok(teile.length >= 3);
  for (const t of teile) {
    assert.strictEqual(t.chapterJson, ch.chapterJson);
    assert.strictEqual(t.lines.length, t.lineOids.length);
    t.lines.forEach((l, i) => assert.strictEqual(JSON.parse(l).game.id, Number(t.lineOids[i])));
  }
  assert.deepStrictEqual(teile.flatMap((t) => t.lineOids), ch.lineOids);
});

test('Linien aus dem geteilten Cache (null) kosten fast nichts — 325 davon passen in eine Portion', () => {
  const oids = Array.from({ length: 325 }, (_, i) => 5000 + i);
  const ch = { chapterJson: JSON.stringify({ list: { data: [] } }), lines: oids.map(() => null), lineOids: oids.map(String) };
  const batches = splitIngestChapters([ch]);
  assert.strictEqual(batches.length, 1);
  assert.strictEqual(batches[0][0].lines.length, 325);
});

test('eine einzelne Linie über dem Deckel wandert allein statt verloren zu gehen', () => {
  const chapters = [kapitel(1, [1], 10), kapitel(2, [2], 200), kapitel(3, [3], 10)];
  const batches = splitIngestChapters(chapters, 100 * 1024);
  assert.deepStrictEqual(batches.map((b) => b.flatMap((c) => c.lineOids)), [['1'], ['2'], ['3']]);
});

test('Kapitel ohne passende lineOids werden nie geteilt (der Server würde positionsbasiert falsch zuordnen)', () => {
  const ohne = { chapterJson: '{"list":{}}', lines: [linie(1, 300), linie(2, 300), linie(3, 300)] };
  const batches = splitIngestChapters([ohne, kapitel(9, [91], 300)], 500 * 1024);
  const ganz = batches.flat().find((c) => c === ohne);
  assert.ok(ganz, 'Kapitel ohne lineOids wurde verändert');
  assert.strictEqual(ganz.lines.length, 3);
});

test('gezählt wird in UTF-8-Bytes, nicht in Zeichen (Kommentare mit Umlauten)', () => {
  const oids = Array.from({ length: 10 }, (_, i) => i + 1);
  const ch = { chapterJson: '{}', lines: oids.map((o) => linie(o, 100, 'ä')), lineOids: oids.map(String) };
  for (const b of splitIngestChapters([ch], 1024 * 1024)) {
    assert.ok(bytes({ chapters: b }) <= 1024 * 1024, 'Portion in Bytes über dem Deckel');
  }
});

test('Extension: Mitschnitt, „Kurs holen" und Live-Anhängen schicken über die Portionierung', () => {
  const src = welt('chessable-activity.js');
  assert.match(src, /const parts = Crawl\.splitIngestChapters\(chapters\);\s+const courseName = bestCourseName\(bid\);/);
  assert.match(src, /await ingestLiveInParts\(bid, target, bestCourseName\(bid\), batch, onPart\)/);
  assert.match(src, /groups\.flatMap\(g => Crawl\.splitIngestChapters\(liveChapters\(g\.items\)\)\)/);
  assert.doesNotMatch(src, /await ingest\(bid, chapters, target/, 'Mitschnitt geht noch in einer Anfrage raus');
  assert.doesNotMatch(src, /await ingestLive\(bid, target, courseName, newChapters\)/, '„Kurs holen" geht noch in einer Anfrage raus');
});

// ─── v1.59.2: Rückmeldung beim „Kurs holen" ─────────────────────────────

function ladeIngestLiveInParts(antworten) {
  const block = finde('  async function ingestLiveInParts(', '  // Linien ({ oid, lid, list, game, nr })');
  const aufrufe = [];
  const Crawl = { splitIngestChapters: (ch) => ch.map((c) => [c]) };   // je Kapitel eine Portion
  const ingestLive = async (bid, target, name, part) => { aufrufe.push(part); return antworten[aufrufe.length - 1]; };
  const fn = new Function('Crawl', 'ingestLive', block + '\nreturn ingestLiveInParts;')(Crawl, ingestLive);
  return { fn, aufrufe };
}

test('ingestLiveInParts zählt neu angehängte UND verknüpfte Linien über alle Portionen', async () => {
  // Kurs 207313 am 2026-09-15: drei Portionen, 0 angehängt, 641 Alt-Linien bekamen ihre oid — die Meldung sagte „0".
  const { fn, aufrufe } = ladeIngestLiveInParts([{ imported: 0, linked: 200 }, { imported: 1, linked: 241 }, { imported: 0, linked: 200 }]);
  const res = await fn('207313', 'repertoire', 'Kurs', [{}, {}, {}]);
  assert.strictEqual(aufrufe.length, 3);
  assert.deepStrictEqual(res, { imported: 1, linked: 641, parts: 3 });
});

test('ingestLiveInParts: ältere RookHub-Versionen ohne linked-Feld zählen als 0', async () => {
  const { fn } = ladeIngestLiveInParts([{ imported: 2 }, null]);
  assert.deepStrictEqual(await fn('1', 'repertoire', 'K', [{}, {}]), { imported: 2, linked: 0, parts: 2 });
});

test('„Kurs holen" zählt die Kapitellisten mit und nennt verknüpfte Linien in der Abschlussmeldung', () => {
  const src = welt('chessable-activity.js');
  assert.match(src, /setStatus\(t\('import\.fetchingChapters', \{ done: li \+ 1, total: lids\.length \}\)\)/);
  assert.match(src, /res\.linked \? fertig \+ ' ' \+ t\('import\.linkedNote', \{ count: res\.linked \}\) : fertig/);
});

// ─── S1-006: „Kurs holen" (Repertoire) verwirft bei einem Abbruch nichts mehr ─────────────────
// Bis v1.68.2 sammelte das Repertoire-Ziel alle Linien und schickte sie erst am Ende; nur eine unerwartete
// Chessable-Antwort sicherte die Teilmenge. Stopp, Chessable-401 oder ein Netzfehler nach 1200 von 1881 Linien
// (~1 h Pause) verwarfen alles, ein geschlossener Tab ebenso — der nächste Lauf holte alles erneut bei Chessable.

// Kurs 4711: Kapitel 1 mit den Linien 11–13, Kapitel 2 mit 21–22.
const KURS = { 1: ['11', '12', '13'], 2: ['21', '22'] };

// beimAnhaengen(nr, oids) läuft vor jedem ingestLiveInParts-Aufruf (nr ab 1); wirft es, scheitert dieser Anhang.
function ladeCrawl({ target = 'repertoire', everyMs = 60000, bookEveryMs = 60000, beiKurs, beiGame, kurs = KURS, beimAnhaengen, beimChunk, bekannt, cache = new Map() } = {}) {
  const crawlBlock = finde('  async function crawlAndImport(', '  // ─── Export');
  const log = { ablauf: [], status: [], angehaengt: [], unerwartet: [], chunks: 0, anhaengen: 0, teile: [], abrufe: [], berichte: [], geerntet: [], videoListen: [] };
  let api;
  const deps = {
    Crawl: require('../extension/lib/chessable-crawl.js'),
    t: (k, p) => (p ? k + ' ' + JSON.stringify(p) : k),
    pageCourseId: () => '4711',
    newSessionId: () => 'sitzung',
    requireImportedOids: bekannt || (async () => []),
    setStatus: (s) => log.status.push(s),
    cap: { bid: null, courseText: null, lists: {}, games: {}, oidToLid: {} },
    chessableGetChecked: async (p) => {
      log.abrufe.push(p.split('?')[0]);
      if (p.startsWith('getCourse') && beiKurs) beiKurs();
      if (p.startsWith('getCourse')) return JSON.stringify({ course: { data: Object.keys(kurs).map((id) => ({ id: Number(id) })) } });
      if (p.startsWith('getList')) {
        const lid = /lid=(\d+)/.exec(p)[1];
        return JSON.stringify({ list: { id: Number(lid), data: kurs[lid].map((o) => ({ id: Number(o) })) } });
      }
      const oid = /oid=(\d+)/.exec(p)[1];
      log.ablauf.push('hole ' + oid);
      if (beiGame) beiGame(oid, api);
      return JSON.stringify({ game: { id: Number(oid) } });
    },
    harvestFromList: (bid, listText) => { log.geerntet.push(JSON.parse(listText).list.id); },
    harvestFromGame: () => {},
    sleep: async () => {},
    crawlPauseMs: () => 0,
    bestCourseName: () => 'Kurs 4711',
    ensureProgress: () => {},
    fetchSharedCachedOids: async () => new Set(),
    ingestChunk: async (sid, bid, tgt, name, chapter, final, extra) => {
      log.chunks++;
      if (beimChunk) beimChunk(log.chunks, chapter, extra);
      log.teile.push(chapter ? { oids: chapter.lineOids.slice(), key: extra && extra.chapterKey }
        : { final: true, aborted: !!(extra && extra.aborted) });
      if (chapter) log.ablauf.push('teil ' + chapter.lineOids.join(','));
      return { imported: 0, chapters: 0 };
    },
    ingestLiveInParts: async (bid, tgt, name, chapters) => {
      const oids = chapters.flatMap((c) => c.lineOids);
      chapters.forEach((c) => assert.strictEqual(c.lines.length, c.lineOids.length, 'lines/lineOids nicht gepaart'));
      const nr = ++log.anhaengen;
      try {
        if (beimAnhaengen) beimAnhaengen(nr, oids);
      } catch (e) {
        log.ablauf.push('scheitert ' + oids.join(','));
        throw e;
      }
      log.ablauf.push('anhängen ' + oids.join(','));
      log.angehaengt.push(...oids);
      return { imported: oids.length, linked: 0, parts: 1 };
    },
    markCourseFetched: () => {},
    handleUnexpected: async (bid, u, saved) => { log.unerwartet.push({ u, saved }); },
    reportCrawlError: (bid, tgt, lauf, message) => { log.berichte.push({ bid, tgt, phase: lauf.phase, fetched: lauf.fetched, sent: lauf.sent, message }); },
    showNotOwned: () => 'nicht im Konto',
    REPERTOIRE_APPEND_EVERY_MS: everyMs,
    BOOK_PART_EVERY_MS: bookEveryMs,
    listCacheGet: async (k) => (cache.has(k) ? cache.get(k) : null),
    listCachePut: async (k, v) => { cache.set(k, v); },
    REPERTOIRE_APPEND_MAX_FAILS: 2,
    REPERTOIRE_APPEND_RETRY_MS: 0,
    self: { RepCheckActivity: { videoCount: { saveList: (bid, courseText, lists, title) => { log.videoListen.push({ bid, kapitel: Object.keys(lists), title, courseText }); } } } },
  };
  const namen = Object.keys(deps);
  const rumpf = 'let crawling = false, crawlStartedAt = null, cancelRequested = false;\n' + crawlBlock
    + '\nreturn { crawlAndImport, cancel: () => { cancelRequested = true; } };';
  api = new Function(...namen, rumpf)(...namen.map((n) => deps[n]));
  return { crawl: () => api.crawlAndImport(target), log };
}

test('S1-006: Stopp mitten im Kapitel — die schon geholten Linien werden noch angehängt', async () => {
  const { crawl, log } = ladeCrawl({ beiGame: (oid, api) => { if (oid === '12') api.cancel(); } });
  await crawl();
  assert.deepStrictEqual(log.angehaengt, ['11', '12'], 'geholte Linien wurden beim Stopp verworfen');
  assert.ok(!log.ablauf.includes('hole 13'), 'nach dem Stopp weiter geholt');
  const zuletzt = log.status[log.status.length - 1];
  assert.match(zuletzt, /^import\.aborted/);
  assert.match(zuletzt, /import\.unexpected\.saved \{"count":2\}/, 'Status nennt die gesicherten Linien nicht');
});

test('S1-006: Chessable-401 (kein „unerwartet") — Teilmenge gesichert, Meldung nennt die Zahl', async () => {
  const { crawl, log } = ladeCrawl({
    beiGame: (oid) => { if (oid === '22') throw new Error('Chessable HTTP 401'); },
  });
  await crawl();
  assert.deepStrictEqual(log.angehaengt, ['11', '12', '13', '21'], 'bis zum 401 geholte Linien verworfen');
  assert.strictEqual(log.unerwartet.length, 0);
  const zuletzt = log.status[log.status.length - 1];
  assert.match(zuletzt, /^import\.error .*Chessable HTTP 401/);
  assert.match(zuletzt, /import\.unexpected\.saved \{"count":4\}/);
});

// Seit v1.70.1 auch MITTEN im Kapitel (gemeldet 07.10.2026: ein großes Kapitel lieferte eine Viertelstunde lang nichts).
// Mit Frist 0 heißt das: nach jeder Linie.
test('Repertoire: nach Ablauf der Frist wird zwischendurch angehängt, auch mitten im Kapitel', async () => {
  const { crawl, log } = ladeCrawl({ everyMs: 0 });
  await crawl();
  assert.deepStrictEqual(log.ablauf, ['hole 11', 'anhängen 11', 'hole 12', 'anhängen 12', 'hole 13', 'anhängen 13',
    'hole 21', 'anhängen 21', 'hole 22', 'anhängen 22']);
  // Die Abschlussmeldung zählt über alle Zwischen-Anhänge.
  assert.match(log.status[log.status.length - 1], /^import\.doneAppended \{"count":5\}/);
});

test('S1-006: ohne abgelaufene Schranke bleibt es EIN Anhängen am Ende', async () => {
  const { crawl, log } = ladeCrawl({ everyMs: 60 * 60 * 1000 });
  await crawl();
  assert.deepStrictEqual(log.ablauf.filter((a) => a.startsWith('anhängen')), ['anhängen 11,12,13,21,22']);
});

test('S1-006: unerwartete Antwort — die Karte zählt Zwischen-Anhang und Rest zusammen', async () => {
  const { crawl, log } = ladeCrawl({
    everyMs: 0,
    beiGame: (oid) => {
      if (oid !== '22') return;
      const e = new Error('unerwartet');
      e.unexpected = { endpoint: 'getGame', oid };
      throw e;
    },
  });
  await crawl();
  assert.deepStrictEqual(log.angehaengt, ['11', '12', '13', '21']);
  assert.deepStrictEqual(log.unerwartet.map((u) => u.saved), [4]);
});

// Buch-Ziel (v1.70.0): ein Stopp schickt die schon geholten Linien des laufenden Kapitels noch als Teil — über
// ingest/chunk mit dem chapterKey des Kapitels, nie über ingest/live —, danach schließt der Abbruch-Chunk die Sitzung.
test('Buch: ein Stopp liefert das schon Geholte des Kapitels noch ab und schließt die Sitzung', async () => {
  const { crawl, log } = ladeCrawl({ target: 'book', beiGame: (oid, api) => { if (oid === '12') api.cancel(); } });
  await crawl();
  assert.deepStrictEqual(log.angehaengt, [], 'das Buch hängt nie über ingest/live an');
  assert.deepStrictEqual(log.teile, [{ oids: ['11', '12'], key: '1' }, { final: true, aborted: true }]);
  assert.ok(!log.ablauf.includes('hole 13'), 'nach dem Stopp weiter geholt');
});

// Anlass 07.10.2026: ein Abbruch mitten im vierten Kapitel eines Taktikkurses verwarf alles schon Geholte davon.
test('Buch: ein Kapitel geht nach Ablauf der Frist in Teilen raus — alle mit demselben chapterKey', async () => {
  const { crawl, log } = ladeCrawl({ target: 'book', bookEveryMs: 0 });
  await crawl();
  const kapitel = log.teile.filter((x) => !x.final);
  assert.deepStrictEqual(kapitel.map((x) => x.oids.join(',')), ['11', '12', '13', '21', '22', '31'].slice(0, kapitel.length));
  assert.ok(kapitel.length >= 3, 'je Linie ein Teil, weil die Frist 0 ist');
  assert.deepStrictEqual([...new Set(kapitel.filter((x) => x.oids[0].startsWith('1')).map((x) => x.key))], ['1']);
  assert.ok(log.teile[log.teile.length - 1].final && !log.teile[log.teile.length - 1].aborted, 'Abschluss-Chunk fehlt');
  const alle = kapitel.flatMap((x) => x.oids);
  assert.strictEqual(new Set(alle).size, alle.length, 'eine Linie wurde doppelt geschickt');
});

test('Buch: ein Chessable-Fehler mitten im Kapitel — das schon Geholte geht noch raus, dann der Fehler', async () => {
  const { crawl, log } = ladeCrawl({ target: 'book', beiGame: (oid) => { if (oid === '13') throw new Error('Chessable HTTP 401'); } });
  await crawl();
  assert.deepStrictEqual(log.teile[0], { oids: ['11', '12'], key: '1' });
  assert.match(log.status.join(' | '), /Chessable HTTP 401/);
});

// Nacharbeit S1-006: der Zwischen-Anhang an der Kapitelgrenze stand ohne try/catch — ein einziger 502 beim Neustart
// von RookHub brach den ganzen Chessable-Lauf nach Kapitel 1 ab (Kapitel 2 und 3 wurden nie geholt).
const KURS3 = { 1: ['11', '12', '13'], 2: ['21', '22'], 3: ['31'] };
const http502 = () => Object.assign(new Error('HTTP 502'), { status: 502 });

test('S1-006: ein scheiternder Zwischen-Anhang bricht den Lauf nicht ab — der nächste Anhang holt ihn nach', async () => {
  const { crawl, log } = ladeCrawl({
    everyMs: 0, kurs: KURS3,
    beimAnhaengen: (nr) => { if (nr === 1) throw http502(); },
  });
  await crawl();
  assert.deepStrictEqual(log.ablauf, [
    'hole 11', 'scheitert 11',
    'hole 12', 'anhängen 11,12',
    'hole 13', 'anhängen 13',
    'hole 21', 'anhängen 21', 'hole 22', 'anhängen 22',
    'hole 31', 'anhängen 31',
  ]);
  assert.deepStrictEqual(log.angehaengt, ['11', '12', '13', '21', '22', '31'], 'nicht jede Linie genau einmal angehängt');
  assert.ok(!log.status.some((s) => s.startsWith('import.error')), 'Status meldet einen Fehler');
  assert.match(log.status[log.status.length - 1], /^import\.doneAppended \{"count":6\}/);
});

test('S1-006: nur Fehlschläge HINTEREINANDER zählen — ein gelungener Anhang setzt den Zähler zurück', async () => {
  const { crawl, log } = ladeCrawl({
    everyMs: 0, kurs: { 1: ['11'], 2: ['21'], 3: ['31'], 4: ['41'] },
    beimAnhaengen: (nr) => { if (nr === 1 || nr === 3) throw http502(); },
  });
  await crawl();
  assert.deepStrictEqual(log.angehaengt, ['11', '21', '31', '41']);
  assert.match(log.status[log.status.length - 1], /^import\.doneAppended \{"count":4\}/);
});

test('S1-006: RookHub dauerhaft kaputt — nach 2 Fehlschlägen hintereinander wird nicht weiter bei Chessable geholt', async () => {
  const { crawl, log } = ladeCrawl({ everyMs: 0, kurs: KURS3, beimAnhaengen: () => { throw http502(); } });
  await crawl();
  assert.ok(!log.ablauf.includes('hole 31'), 'trotz kaputtem RookHub weiter geholt');
  assert.deepStrictEqual(log.angehaengt, []);
  assert.match(log.status[log.status.length - 1], /^import\.error .*HTTP 502/);
});

test('S1-006: Token ungültig beim Zwischen-Anhang — sofort abbrechen, nicht weiter holen', async () => {
  const { crawl, log } = ladeCrawl({
    everyMs: 0, kurs: KURS3,
    beimAnhaengen: () => { throw Object.assign(new Error('err.tokenInvalid'), { status: 401, tokenInvalid: true }); },
  });
  await crawl();
  assert.ok(!log.ablauf.includes('hole 21'), 'nach „Token ungültig" weiter bei Chessable geholt');
  assert.match(log.status[log.status.length - 1], /^import\.error .*err\.tokenInvalid/);
});

test('S1-006: scheitert der Schluss-Anhang einmal, gelingt die Wiederholung — Status „fertig", nicht „Fehler"', async () => {
  const { crawl, log } = ladeCrawl({
    everyMs: 60 * 60 * 1000,
    beimAnhaengen: (nr) => { if (nr === 1) throw http502(); },
  });
  await crawl();
  assert.deepStrictEqual(log.angehaengt, ['11', '12', '13', '21', '22']);
  assert.ok(!log.status.some((s) => s.startsWith('import.error')), 'Status meldet einen Fehler, obwohl alles gespeichert ist');
  assert.match(log.status[log.status.length - 1], /^import\.doneAppended \{"count":5\}/);
});

// Gewünscht 07.10.2026: ein zweiter Versuch soll die Kapitellisten nicht wieder bei Chessable holen.
test('Kursstruktur-Cache: der zweite Lauf holt getCourse und getList nicht noch einmal — nur die Linien', async () => {
  const cache = new Map();
  const erster = ladeCrawl({ cache });
  await erster.crawl();
  assert.deepStrictEqual(erster.log.abrufe.filter((a) => a !== 'getGame'), ['getCourse', 'getList', 'getList']);
  assert.ok(cache.has('4711:course') && cache.has('4711:1') && cache.has('4711:2'));

  const zweiter = ladeCrawl({ cache });
  await zweiter.crawl();
  assert.deepStrictEqual(zweiter.log.abrufe.filter((a) => a !== 'getGame'), [], 'Struktur kam erneut von Chessable');
  assert.ok(zweiter.log.abrufe.includes('getGame'), 'die Linien selbst werden weiter geholt');
});

// S1-002: eine Liste aus dem Cache ist bis zu 24 h alt — ihr nHard darf einen inzwischen über den Mitschnitt gemeldeten
// neueren Wert bei RookHub nicht zurücksetzen. Frisch geholte und mitgeschnittene Listen werden weiter geerntet.
test('Kursstruktur-Cache: nHard wird nur aus frisch geholten Listen geerntet, nicht aus dem Cache', async () => {
  const cache = new Map();
  const erster = ladeCrawl({ cache });
  await erster.crawl();
  assert.deepStrictEqual(erster.log.geerntet, [1, 2], 'frisch geholte Listen müssen geerntet werden');

  const zweiter = ladeCrawl({ cache });
  await zweiter.crawl();
  assert.deepStrictEqual(zweiter.log.geerntet, [], 'alter nHard aus dem Cache ging an RookHub');
});

// Gewünscht 07.10.2026: jeder sonstige Abbruch geht an RookHub (Log + Admin-Nachricht) — Stopp und unerwartete Antwort
// haben ihren eigenen Weg und erzeugen keinen zweiten Bericht.
test('Abbruch-Bericht: ein Chessable-401 wird mit Phase und Zählern gemeldet', async () => {
  const { crawl, log } = ladeCrawl({ target: 'book', beiGame: (oid) => { if (oid === '13') throw new Error('Chessable HTTP 401'); } });
  await crawl();
  assert.strictEqual(log.berichte.length, 1);
  const b = log.berichte[0];
  assert.deepStrictEqual([b.bid, b.tgt, b.phase, b.message], ['4711', 'book', 'lines', 'Chessable HTTP 401']);
  assert.strictEqual(b.fetched, 2, 'zwei Linien waren geholt');
  assert.strictEqual(b.sent, 2, 'die Rettung hat sie noch abgeliefert');
});

test('Abbruch-Bericht: ein scheiternder Versand meldet Phase „sending"', async () => {
  const { crawl, log } = ladeCrawl({ target: 'book', bookEveryMs: 0, beimChunk: (nr) => { if (nr === 2) throw new Error('RepCheck was updated or reloaded'); } });
  await crawl();
  assert.strictEqual(log.berichte.length, 1);
  assert.strictEqual(log.berichte[0].phase, 'sending');
  assert.match(log.berichte[0].message, /updated or reloaded/);
});

test('Abbruch-Bericht: Stopp und unerwartete Antwort erzeugen keinen zusätzlichen Bericht', async () => {
  const stopp = ladeCrawl({ target: 'book', beiGame: (oid, api) => { if (oid === '12') api.cancel(); } });
  await stopp.crawl();
  assert.deepStrictEqual(stopp.log.berichte, []);
  const unerwartet = ladeCrawl({ beiGame: (oid) => {
    if (oid !== '12') return;
    const e = new Error('unerwartet'); e.unexpected = { endpoint: 'getGame', oid }; throw e;
  } });
  await unerwartet.crawl();
  assert.deepStrictEqual(unerwartet.log.berichte, []);
  assert.strictEqual(unerwartet.log.unerwartet.length, 1);
});

// Anlass 17.12.2026: „No Chessable token" eines nicht eingeloggten Nutzers ging als Admin-Nachricht an RookHub.
for (const target of ['repertoire', 'book']) {
  test(`Kurs holen (${target}) ohne Chessable-Login: Hinweis an den Nutzer, keine Meldung`, async () => {
    const { crawl, log } = ladeCrawl({ target, beiKurs: () => { throw Object.assign(new Error('bitte einloggen'), { notLoggedIn: true }); } });
    await crawl();
    assert.strictEqual(log.status[log.status.length - 1], 'bitte einloggen');
    assert.deepStrictEqual(log.berichte, []);
    assert.deepStrictEqual(log.unerwartet, []);
  });
}

test('Kurs holen: andere Fehler in derselben Phase (auch HTTP 401) werden weiter gemeldet', async () => {
  for (const text of ['Chessable HTTP 401', 'No Chessable token']) {   // erkannt wird das Feld, nicht der Text
    const { crawl, log } = ladeCrawl({ beiKurs: () => { throw new Error(text); } });
    await crawl();
    assert.strictEqual(log.berichte.length, 1);
    assert.strictEqual(log.berichte[0].phase, 'structure');
    assert.strictEqual(log.berichte[0].message, text);
  }
});

test('v1.92.0: Kurs holen gibt die Video-Angaben aus denselben Antworten weiter — keine zusätzlichen Abrufe', async () => {
  const { crawl, log } = ladeCrawl();
  await crawl();
  assert.strictEqual(log.videoListen.length, 1);
  assert.deepStrictEqual([log.videoListen[0].bid, log.videoListen[0].kapitel, log.videoListen[0].title], ['4711', ['1', '2'], 'Kurs 4711']);
  assert.deepStrictEqual(log.abrufe.filter((a) => a !== 'getGame'), ['getCourse', 'getList', 'getList']);
});

// ─── Schon importierte Linien: ohne Antwort von RookHub kein Abruf bei Chessable ─────────────────

test('„Kurs holen": weiß RookHub gerade nicht, was es schon hat, wird bei Chessable nichts geholt', async () => {
  const { crawl, log } = ladeCrawl({ bekannt: async () => { throw new Error('RookHub nicht erreichbar'); } });
  await crawl();
  assert.deepStrictEqual(log.abrufe, []);
  assert.match(log.status.at(-1), /RookHub nicht erreichbar/);
  assert.deepStrictEqual(log.berichte.map((b) => [b.phase, b.fetched]), [['start', 0]]);
  const teil = ladeCrawl({ bekannt: async () => [11, '12', '13', '21'] });   // Zahl oder Text
  await teil.crawl();
  assert.deepStrictEqual(teil.log.angehaengt, ['22']);
});

test('schon importierte Linien: Neustart von RookHub wird überbrückt, 404 (ältere Instanz) heißt keine, alles andere ist ein Fehler', async () => {
  const R = require('../extension/lib/rookhub-client.js');
  const pausen = R.TRANSIENT_RETRY_MS.splice(0, R.TRANSIENT_RETRY_MS.length, 0, 0);
  try {
    const frage = (antworten) => {
      const chrome = { storage: { local: { get: (k, cb) => cb({ rookhubConfig: { url: 'https://rh.test', token: 'rkh_x' } }) } },
        runtime: { id: 'x', lastError: null, sendMessage: (m, cb) => cb(antworten.length > 1 ? antworten.shift() : antworten[0]) } };
      return new Function('Rookhub', 't', finde('  async function requireImportedOids(', '  // ---- Teil-Dateien verdrahten') + '\nreturn requireImportedOids;')(
        R.create({ t: (k) => k, chrome, auth: 'import' }), (k) => k)('7');
    };
    const da = { ok: true, status: 200, body: { oids: ['1'] } };
    const weg = { ok: false, status: 503, error: 'invalid json' };
    assert.deepStrictEqual(await frage([weg, da]), ['1']);
    assert.deepStrictEqual(await frage([{ ok: false, status: 404, body: null }]), []);
    await assert.rejects(frage([weg]), (e) => e.status === 503);
    await assert.rejects(frage([{ ok: false, status: 401, body: null }]), (e) => e.tokenInvalid === true);
  } finally { R.TRANSIENT_RETRY_MS.splice(0, R.TRANSIENT_RETRY_MS.length, ...pausen); }
});
