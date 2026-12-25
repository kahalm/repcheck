'use strict';

// chess.com-Kurse (v1.77.0): Adresse, RPC-Erkennung, Anmeldung/Sitzungs-Id der Seite, Kursstruktur, Kommentarbausteine,
// Variante → PGN, Zusammenführen mit dem RookHub-Stand, Prüfung der Antworten und der geschützte Abruf-Lauf.
// Die Formen sind dem Mitschnitt vom 19.12.2026 nachgebaut (~/claude/chessiverse-mitschnitt/CHESSCOM-KURSE.md); die
// Texte sind ausgedacht (der Kursinhalt ist urheberrechtlich geschützt).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
const { Chess } = require('../extension/chess.min.js');
const L = require('../extension/lib/chesscom-course.js');
const Crawl = require('../extension/lib/chessable-crawl.js');

const SLUG = 'stop-suffering-against-1-d4-360906';
const V1 = 'ca7ecdc5-b6e0-447c-8b3c-252a67af295c';
const V2 = '11111111-2222-4333-8444-555555555555';
const V3 = '99999999-8888-4777-8666-555555555555';
const CH = '961e0f02-a760-411e-bce9-cb11573db1f7';

function comment(items) { return JSON.stringify({ data: items }); }

function ply(san, color, moveNumber, extra) {
  return Object.assign({ san, color: color === 'w' ? 'COLOR_WHITE' : 'COLOR_BLACK', moveNumber, position: { fen: 'x', nags: [] }, isLearnable: color === 'b', alternativeMoves: [] }, extra || {});
}

function training(id, plies, extra) {
  return JSON.stringify({ lesson: { variation: Object.assign({ id: id.toUpperCase(), name: 'QGA 3.e4 e5', slug: 'qga-3-e4-e5', chapterId: CH, startingPosition: { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' } }, extra || {}), plies }, trainingId: 't1' });
}

const SESSION = {
  learningSessionId: '0f6a3c1e-0000-4000-8000-000000000000',
  learningSession: {
    moveTrainers: [{ id: 'C0FFEE00-0000-4000-8000-000000000000', name: 'Stop Suffering Against 1.d4', slug: SLUG, chapters: [{ id: CH, name: 'Queen’s Gambit' }], authors: [{ name: 'A. Author' }] }],
    lessonsHeaders: [
      { id: V1, name: 'QGA 3.e4 e5', chapterId: CH, type: 'COURSE_VARIATION_TYPE_LESSON', accessType: 'VARIATION_ACCESS_TYPE_FULL_ACCESS', moveCount: 22, slug: 'a' },
      { id: 'aaaaaaaa-0000-4000-8000-000000000000', name: 'Intro', type: 'COURSE_VARIATION_TYPE_INFORMATIONAL', accessType: 'VARIATION_ACCESS_TYPE_FULL_ACCESS' },
      { id: V2, name: 'QGA 3.e3', chapterId: CH, type: 'COURSE_VARIATION_TYPE_LESSON', accessType: 'VARIATION_ACCESS_TYPE_FULL_ACCESS', moveCount: 10 },
      { id: V3, name: 'QGA 3.Nf3', chapterId: CH, type: 'COURSE_VARIATION_TYPE_LESSON', accessType: 'VARIATION_ACCESS_TYPE_PREVIEWABLE', moveCount: 12 },
    ],
  },
};

test('Kurs und Variante aus der Adresse', () => {
  assert.deepStrictEqual(L.courseFromPath('/courses/learn/' + SLUG + '/variations/queen-s-gambit-accepted-3-e4-e5-4-dxe5'),
    { courseSlug: SLUG, variationSlug: 'queen-s-gambit-accepted-3-e4-e5-4-dxe5' });
  assert.deepStrictEqual(L.courseFromPath('/courses/learn/' + SLUG), { courseSlug: SLUG, variationSlug: null });
  assert.deepStrictEqual(L.courseFromPath('/courses/learn/ABC/'), { courseSlug: 'abc', variationSlug: null });
  for (const p of ['/courses', '/courses/', '/courses/explore', '/game/live/1', '/courses/learn/', '/courses/learn/..%2f', '']) {
    assert.strictEqual(L.courseFromPath(p), null, p);
  }
});

test('RPC-Erkennung: nur die beiden Kurs-Methoden', () => {
  const base = 'https://www.chess.com' + L.RPC_PATH;
  assert.strictEqual(L.classifyRpc(base + 'GetCourseLearningSession'), 'session');
  assert.strictEqual(L.classifyRpc(base + 'GetCourseTrainingForLearning?x=1'), 'training');
  assert.strictEqual(L.classifyRpc(base + 'ClaimPreview'), null);
  assert.strictEqual(L.classifyRpc('https://www.chess.com/callback/live/game/1'), null);
  // Spiegel in RookHub (ExtensionController.ExternalUnexpectedEndpoints) — nur gemeinsam ändern.
  assert.deepStrictEqual([...L.RPC_METHODS], ['GetCourseLearningSession', 'GetCourseTrainingForLearning']);
});

test('Kurs-JWT: fehlend oder (fast) abgelaufen → null', () => {
  const now = 1_000_000;
  assert.strictEqual(L.readAccessToken('abc.def.ghi', String(now + 3600_000), now), 'abc.def.ghi');
  assert.strictEqual(L.readAccessToken('abc', String(now + 10_000), now), null);
  assert.strictEqual(L.readAccessToken('abc', String(now - 1), now), null);
  assert.strictEqual(L.readAccessToken('abc', null, now), 'abc');
  assert.strictEqual(L.readAccessToken('', String(now + 3600_000), now), null);
  assert.strictEqual(L.readAccessToken(null, null, now), null);
});

test('learningSessionId wie die Seite: SHA-1 über "<kurs>:<anker>" in UUID-Form, Anker höchstens 4 h alt', async () => {
  const now = Date.UTC(2026, 11, 19, 10, 0, 0);
  const stored = JSON.stringify({ anchor: 1766138400000, lastSeenAt: now - 60_000 });
  const id = await L.learningSessionIdFor(SLUG, stored, webcrypto.subtle, now);
  // Gegenrechnung von Hand: Version 4, Variante 10xx.
  const h = Buffer.from(await webcrypto.subtle.digest('SHA-1', Buffer.from(SLUG + ':1766138400000'))).toString('hex');
  const b6 = ((parseInt(h.slice(12, 14), 16) & 15) | 64).toString(16).padStart(2, '0');
  const b8 = ((parseInt(h.slice(16, 18), 16) & 63) | 128).toString(16).padStart(2, '0');
  const erwartet = h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + b6 + h.slice(14, 16) + '-' + b8 + h.slice(18, 20) + '-' + h.slice(20, 32);
  assert.strictEqual(id, erwartet);
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.strictEqual(await L.learningSessionIdFor(SLUG, JSON.stringify({ anchor: 1, lastSeenAt: now - 4 * 3600_000 }), webcrypto.subtle, now), null);
  assert.strictEqual(await L.learningSessionIdFor(SLUG, null, webcrypto.subtle, now), null);
  assert.strictEqual(await L.learningSessionIdFor(SLUG, '{kaputt', webcrypto.subtle, now), null);
  assert.deepStrictEqual(L.sessionRequest(SLUG, id), { contextType: 'moveTrainer', contextId: '', courseSlug: SLUG, learningSessionId: id });
});

test('Kursstruktur: Name, Kapitel, Varianten; holbar nur voll freigeschaltet und kein Info-Text', () => {
  const p = L.parseSession(JSON.stringify(SESSION));
  assert.strictEqual(p.course.name, 'Stop Suffering Against 1.d4');
  assert.strictEqual(p.course.slug, SLUG);
  assert.deepStrictEqual(p.course.chapters, [{ id: CH, name: 'Queen’s Gambit' }]);
  assert.deepStrictEqual(p.variations.map((v) => [v.id.slice(0, 8), v.fetchable]),
    [['ca7ecdc5', true], ['aaaaaaaa', false], ['11111111', true], ['99999999', false]]);
  assert.strictEqual(L.parseSession('{}'), null);
  assert.strictEqual(L.parseSession('kein json'), null);
});

test('Kommentarbausteine: Text, Züge im Text, HTML, SAN-Marker, Block in Klammern', () => {
  assert.strictEqual(L.commentText(comment([{ key: 'C', state: '', val: 'A <span class="italic">classical</span> reply &amp; more.' }])),
    'A classical reply & more.');
  assert.strictEqual(L.commentText(comment([
    { key: 'C', state: 'V', val: 'Strike with ...@@SANStart@@e5@@SANEnd@@!' },
    { key: 'V', state: '', line: false, val: [{ key: 'M', val: '4.Nf3' }, { key: 'C', val: 'exd4' }, { key: 'S', val: '5.Qxd4' }] },
  ])), 'Strike with ...e5! (4.Nf3 exd4 5.Qxd4)');
  // Ein Block allein ist der Text selbst, keine Klammer.
  assert.strictEqual(L.commentText(comment([{ key: 'V', val: [{ key: 'C', val: 'Only a block' }] }])), 'Only a block');
  // Geschweifte Klammern sind in PGN-Kommentaren verboten.
  assert.strictEqual(L.commentText(comment([{ key: 'C', val: 'a {b} c' }])), 'a (b) c');
  assert.strictEqual(L.commentText(''), '');
});

test('Variante → PGN: Kopf mit Kurs/Kapitel/Id, Züge mit NAGs und Kommentaren, alternativeMoves bleiben draußen', () => {
  const text = training(V1, [
    ply('d4', 'w', 1, { postComment: comment([{ key: 'C', val: 'Main move.' }]) }),
    ply('d5', 'b', 1, { alternativeMoves: [{ san: 'Nf6', fen: 'x' }] }),
    ply('c4', 'w', 2),
    ply('dxc4', 'b', 2, { position: { fen: 'x', nags: [{ type: 'x', nagId: 1 }] }, postComment: comment([{ key: 'C', val: 'Accepted.' }]) }),
    ply('e4', 'w', 3),
  ]);
  const g = L.trainingToGame(text, { courseName: 'Stop Suffering', courseSlug: SLUG, chapterName: 'Queen’s Gambit', round: 1, Chess });
  assert.strictEqual(g.variationId, V1);
  assert.strictEqual(g.moves, 5);
  assert.strictEqual(g.skipped, 0);
  assert.strictEqual(g.pgn, [
    '[Event "Stop Suffering"]',
    '[Site "https://www.chess.com/courses/learn/' + SLUG + '/variations/qga-3-e4-e5"]',
    '[Date "????.??.??"]',
    '[Round "1"]',
    '[White "QGA 3.e4 e5"]', // Linie (wie Chessable: RookHub liest [White] als Linienname)
    '[Black "Queen’s Gambit"]', // Kapitel
    '[Result "*"]',
    '[ChesscomVariationId "' + V1 + '"]',
    '[ChesscomChapterId "' + CH + '"]',
    '',
    '1. d4 { Main move. } 1... d5 2. c4 dxc4 $1 { Accepted. } 3. e4 *',
  ].join('\n'));
  assert.doesNotMatch(g.pgn, /Nf6/);
  // Das Ergebnis liest chess.js wieder ein.
  const board = new Chess();
  assert.ok(board.load_pgn ? board.load_pgn(g.pgn) : board.loadPgn(g.pgn));
});

test('Variante → PGN: unspielbarer Zug beendet die Variante; eigene Startstellung bekommt SetUp/FEN', () => {
  const kaputt = L.trainingToGame(training(V1, [ply('d4', 'w', 1), ply('Ke7', 'b', 1), ply('c4', 'w', 2)]), { Chess });
  assert.strictEqual(kaputt.moves, 1);
  assert.strictEqual(kaputt.skipped, 2);
  const fen = 'rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq -';
  const eigen = L.trainingToGame(training(V1, [ply('c4', 'w', 2)], { startingPosition: { fen } }), { Chess });
  assert.match(eigen.pgn, /\[SetUp "1"\]\n\[FEN "rnbqkbnr\/ppp1pppp\/8\/3p4\/3P4\/8\/PPP1PPPP\/RNBQKBNR w KQkq - 0 1"\]/);
  assert.match(eigen.pgn, /\n\n2\. c4 \*$/);
  assert.strictEqual(L.trainingToGame('{}', { Chess }), null);
});

test('Zusammenführen: vorhandene Varianten bleiben, neue Fassung ersetzt, Reihenfolge des Kurses; Ids für den Skip', () => {
  const g = (id, zug) => '[Event "K"]\n[ChesscomVariationId "' + id + '"]\n\n1. ' + zug + ' *';
  const alt = g(V2, 'e4') + '\n\n' + g(V1, 'd4') + '\n';
  assert.deepStrictEqual([...L.variationIdsInPgn(alt)].sort(), [V1, V2].sort());
  const m = L.mergeCoursePgn(alt, [{ variationId: V3, pgn: g(V3, 'Nf3') }, { variationId: V2.toUpperCase(), pgn: g(V2, 'c4') }], [V1, V2, V3]);
  assert.strictEqual(m.games, 3);
  assert.strictEqual(m.pgn, g(V1, 'd4') + '\n\n' + g(V2, 'c4') + '\n\n' + g(V3, 'Nf3') + '\n');
  assert.deepStrictEqual(L.mergeCoursePgn('', [], []), { pgn: '', games: 0 });
});

test('Antwortprüfung: ok, Anmeldung, Cloudflare-Prüfseite, Sperre, Fehler, Form', () => {
  const ok = training(V1, [ply('d4', 'w', 1)]);
  assert.strictEqual(L.checkRpcResponse('training', ok, 200, Crawl), null);
  assert.strictEqual(L.checkRpcResponse('session', JSON.stringify(SESSION), 200, Crawl), null);
  assert.strictEqual(L.checkRpcResponse('training', '{"code":"unauthenticated","message":"no"}', 401, Crawl).reason, 'auth');
  const cf = L.checkRpcResponse('training', '<!DOCTYPE html><title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/x"></script>', 403, Crawl);
  assert.strictEqual(cf.reason, 'challenge');
  assert.strictEqual(cf.banned, true);
  assert.strictEqual(L.checkRpcResponse('training', '', 403, Crawl, 'challenge').reason, 'challenge');
  const gesperrt = L.checkRpcResponse('training', '{"code":"permission_denied","message":"User is banned"}', 403, Crawl);
  assert.strictEqual(gesperrt.reason, 'http');
  assert.strictEqual(gesperrt.banned, true);
  assert.strictEqual(gesperrt.code, 'permission_denied');
  const fehler = L.checkRpcResponse('training', '{"code":"internal","msg":"User not found"}', 200, Crawl);
  assert.strictEqual(fehler.reason, 'error');
  assert.strictEqual(fehler.message, 'User not found');
  assert.strictEqual(L.checkRpcResponse('training', '{}', 200, Crawl).reason, 'shape');
  assert.strictEqual(L.checkRpcResponse('training', 'nope', 200, Crawl).reason, 'json');
  // E-Mail- und IP-Adressen verlassen den Browser nicht.
  const ip = L.checkRpcResponse('training', 'blocked for 203.0.113.7 (me@example.com)', 403, Crawl);
  assert.doesNotMatch(ip.snippet, /203\.0\.113\.7|me@example\.com/);
});

// ---- Der Abruf-Lauf mit gestubbten Antworten ----

function variations(n, extra) {
  return Array.from({ length: n }, (_, i) => Object.assign({ id: 'v' + i, fetchable: true }, extra && extra(i)));
}

function lauf(over) {
  const log = [];
  const deps = Object.assign({
    variations: variations(3), Crawl, random: () => 0, backoffBaseMs: 3000,
    pauseMs: () => 2700,
    sleep: async (ms) => { log.push(['sleep', ms]); },
    fetchTraining: async (v) => { log.push(['fetch', v.id]); return { status: 200, text: training(V1, [ply('d4', 'w', 1)]) }; },
    toGame: (text, v) => ({ variationId: v.id, pgn: 'p' + v.id }),
    save: async (games) => { log.push(['save', games.map((g) => g.variationId).join(',')]); },
  }, over || {});
  return { log, run: () => L.runCrawl(deps) };
}

test('Lauf: Pause zwischen den Abrufen (nicht davor), Skip, gesperrte Varianten nicht holen, Schluss-Sicherung', async () => {
  const vs = variations(4, (i) => (i === 3 ? { fetchable: false } : {}));
  const { log, run } = lauf({ variations: vs, skipIds: new Set(['v1']) });
  const r = await run();
  assert.deepStrictEqual(log, [['fetch', 'v0'], ['sleep', 2700], ['fetch', 'v2'], ['save', 'v0,v2']]);
  assert.deepStrictEqual([r.fetched, r.total, r.stopped, r.unexpected, r.auth], [2, 2, false, null, false]);
});

test('Lauf: keine Pause vor einer Variante aus dem Mitschnitt (pauseMs 0)', async () => {
  const { log, run } = lauf({ pauseMs: (v) => (v.id === 'v1' ? 0 : 2700) });
  await run();
  assert.deepStrictEqual(log.filter((x) => x[0] === 'sleep'), [['sleep', 2700]]);
});

test('Lauf: 429/5xx mit Retry-After bzw. Backoff 6/12/24/30 s, danach geht es weiter', async () => {
  let n = 0;
  const throttles = [];
  const { log, run } = lauf({
    variations: variations(1),
    fetchTraining: async () => {
      n++;
      if (n === 1) return { status: 429, text: '', retryAfter: '7' };
      if (n < 5) return { status: 503, text: 'busy' };
      return { status: 200, text: training(V1, [ply('d4', 'w', 1)]) };
    },
    onThrottle: (x) => throttles.push(x),
  });
  const r = await run();
  assert.strictEqual(r.fetched, 1);
  assert.deepStrictEqual(log.filter((x) => x[0] === 'sleep').map((x) => x[1]), [7000, 12000, 24000, 30000]);
  assert.deepStrictEqual(throttles.map((x) => [x.status, x.attempt, x.max]), [[429, 1, 4], [503, 2, 4], [503, 3, 4], [503, 4, 4]]);
});

test('Lauf: dauerhaft 5xx nach allen Versuchen = unerwartete Antwort, Geholtes wird gesichert', async () => {
  let n = 0;
  const { log, run } = lauf({
    fetchTraining: async (v) => { n++; return v.id === 'v0' ? { status: 200, text: training(V1, [ply('d4', 'w', 1)]) } : { status: 502, text: '<html>bad gateway</html>' }; },
  });
  const r = await run();
  assert.strictEqual(r.unexpected.reason, 'http');
  assert.strictEqual(r.unexpected.status, 502);
  assert.strictEqual(r.unexpected.endpoint, 'GetCourseTrainingForLearning');
  assert.strictEqual(r.unexpected.variationId, 'v1');
  assert.strictEqual(n, 1 + L.MAX_ATTEMPTS);
  assert.deepStrictEqual(log[log.length - 1], ['save', 'v0']);
});

test('Lauf: Cloudflare-Prüfseite → sofort Abbruch ohne Wiederholung, nie lösen', async () => {
  let n = 0;
  const { run } = lauf({ fetchTraining: async () => { n++; return { status: 503, text: '<title>Just a moment...</title>', cfMitigated: 'challenge' }; } });
  const r = await run();
  assert.strictEqual(n, 1);
  assert.strictEqual(r.unexpected.reason, 'challenge');
  assert.strictEqual(r.unexpected.banned, true);
});

test('Lauf: 401 = Anmeldung abgelaufen, kein Alarm', async () => {
  const { run } = lauf({ fetchTraining: async () => ({ status: 401, text: '' }) });
  const r = await run();
  assert.strictEqual(r.auth, true);
  assert.strictEqual(r.unexpected, null);
});

test('Lauf: Stopp nach dem laufenden Abruf, Geholtes wird gesichert', async () => {
  let stop = false;
  const { log, run } = lauf({ variations: variations(5), onProgress: ({ done }) => { if (done === 2) stop = true; }, shouldStop: () => stop });
  const r = await run();
  assert.strictEqual(r.stopped, true);
  assert.strictEqual(r.fetched, 2);
  assert.deepStrictEqual(log.filter((x) => x[0] === 'fetch').map((x) => x[1]), ['v0', 'v1']);
  assert.deepStrictEqual(log[log.length - 1], ['save', 'v0,v1']);
});

test('Lauf: unterwegs sichern alle N Varianten (kumuliert)', async () => {
  const { log, run } = lauf({ variations: variations(5), saveEvery: 2 });
  await run();
  assert.deepStrictEqual(log.filter((x) => x[0] === 'save').map((x) => x[1]), ['v0,v1', 'v0,v1,v2,v3', 'v0,v1,v2,v3,v4']);
});

test('Lauf: Netzfehler endet mit error, Geholtes wird trotzdem gesichert', async () => {
  const { log, run } = lauf({ fetchTraining: async (v) => { if (v.id === 'v1') throw new Error('Failed to fetch'); return { status: 200, text: training(V1, [ply('d4', 'w', 1)]) }; } });
  const r = await run();
  assert.match(String(r.error), /Failed to fetch/);
  assert.deepStrictEqual(log[log.length - 1], ['save', 'v0']);
});

// ---- Verdrahtung ----

const EXT = path.join(__dirname, '..', 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));

test('Manifest: Kurs-Welt (isoliert) mit Libs vor dem Content-Script, Mitschnitt in der MAIN-World ab document_start', () => {
  const iso = manifest.content_scripts.find((cs) => cs.js.includes('chesscom-course-activity.js'));
  assert.ok(iso && !iso.world);
  assert.deepStrictEqual(iso.matches, ['https://www.chess.com/courses/*']);
  const i = (f) => iso.js.indexOf(f);
  for (const f of ['lib/chessable-crawl.js', 'lib/rookhub-client.js', 'lib/chesscom-course.js']) assert.ok(i(f) >= 0 && i(f) < i('chesscom-course-activity.js'), f);
  // chess.js und i18n kommen aus dem www.chess.com-Eintrag davor; i18n zweimal zu laden würfe (Top-Level-const).
  assert.ok(!iso.js.includes('lib/i18n.js') && !iso.js.includes('chess.min.js'));
  const erster = manifest.content_scripts.findIndex((cs) => cs.matches.includes('https://www.chess.com/*'));
  assert.ok(erster >= 0 && erster < manifest.content_scripts.indexOf(iso));
  for (const f of ['chess.min.js', 'lib/i18n.js']) assert.ok(manifest.content_scripts[erster].js.includes(f), f);
  const main = manifest.content_scripts.find((cs) => cs.js.includes('chesscom-course-capture.js'));
  assert.deepStrictEqual(main, { matches: ['https://www.chess.com/courses/*'], js: ['chesscom-course-capture.js'], run_at: 'document_start', world: 'MAIN' });
});

test('Mitschnitt reicht nur Antworttext und Adresse weiter — keine Header, kein Token, kein eigener Abruf', () => {
  const src = fs.readFileSync(path.join(EXT, 'chesscom-course-capture.js'), 'utf8');
  assert.doesNotMatch(src, /localStorage|headers|Authorization|document\.cookie/i);
  assert.match(src, /postMessage\(\{ __repcheck: 'chesscom-course-capture', url: String\(url\), body: text \}, location\.origin\)/);
  assert.strictEqual((src.match(/orig\.apply\(/g) || []).length, 1);
});

test('Content-Script: schreibt nichts in den Speicher der Seite, POST nur an die Kurs-RPCs, prüft die Bridge', () => {
  const src = fs.readFileSync(path.join(EXT, 'chesscom-course-activity.js'), 'utf8');
  assert.doesNotMatch(src, /localStorage\.(setItem|removeItem|clear)|sessionStorage|indexedDB/);
  assert.match(src, /e\.source !== window \|\| e\.origin !== location\.origin/);
  // Der einzige Abruf bei chess.com ist rpc(): same-origin, Pfad der Kurs-RPCs.
  assert.strictEqual((src.match(/pageFetch\(/g) || []).length, 1);
  assert.match(src, /pageFetch\(location\.origin \+ Lib\.RPC_PATH \+ method,/);
  // Aufgerufen werden nur die beiden lesenden Methoden — nie ClaimPreview o. Ä.
  const methoden = [...src.matchAll(/rpc\('([A-Za-z]+)'/g)].map((m) => m[1]).sort();
  assert.deepStrictEqual([...new Set(methoden)], ['GetCourseLearningSession', 'GetCourseTrainingForLearning']);
});

// ---- Zwischenspeichern, das ausfällt ----

function sicherLauf(fehler, n = 45) {
  const gesendet = [];
  const { log, run } = lauf({ variations: variations(n), pauseMs: () => 0, save: async (games) => {
    gesendet.push(games.length);
    const f = fehler(gesendet.length);
    if (f) throw f;
  } });
  return run().then((r) => ({ r, gesendet, geholt: log.filter((x) => x[0] === 'fetch').length }));
}
const mitStatus = (status, extra) => Object.assign(new Error('x' + status), { status }, extra);

test('Lauf: fällt ein Zwischenspeichern aus, geht er weiter und das Ungesicherte beim nächsten Mal mit', async () => {
  const { r, gesendet, geholt } = await sicherLauf((i) => (i <= 2 ? mitStatus(i === 1 ? 503 : 0) : null));
  assert.deepStrictEqual([r.error, geholt], [null, 45]);
  assert.deepStrictEqual(gesendet, [10, 20, 30, 40, 45]);
});

test('Lauf: scheitert erst die letzte Zwischensicherung, werden am Ende doch alle gesendet', async () => {
  const { r, gesendet } = await sicherLauf((i) => (i === 2 ? mitStatus(504) : null), 20);
  assert.strictEqual(r.error, null);
  assert.deepStrictEqual(gesendet, [10, 20, 20]);
});

test('Lauf: drei Ausfälle in Folge beenden ihn, am Ende ein letzter Versuch', async () => {
  const { r, gesendet, geholt } = await sicherLauf((i) => (i <= 3 ? mitStatus(503) : null));
  assert.strictEqual(r.error.status, 503);
  assert.strictEqual(geholt, 30);
  assert.deepStrictEqual(gesendet, [10, 20, 30, 30]);
});

test('Lauf: ein bleibender Fehler (Token ungültig, abgelehnt, zu groß) beendet ihn sofort, ohne es noch einmal zu versuchen', async () => {
  for (const e of [mitStatus(401, { tokenInvalid: true }), mitStatus(400), mitStatus(413, { courseTooLarge: true }), mitStatus(0, { notConnected: true })]) {
    const { r, gesendet, geholt } = await sicherLauf(() => e);
    assert.strictEqual(r.error, e);
    assert.deepStrictEqual([geholt, gesendet], [10, [10]]);
  }
});

// ---- Unvollständig gelesene Varianten ----

test('unlesbarer Zug: die Partie trägt [RepCheckPartial], der Lauf zählt sie; dieselbe Fassung des Lesers holt sie nicht noch einmal', async () => {
  const g = L.trainingToGame(training(V1, [ply('d4', 'w', 1), ply('Qxh7', 'b', 1), ply('c4', 'w', 2)]), { Chess });
  assert.deepStrictEqual([g.moves, g.skipped], [1, 2]);
  assert.match(g.pgn, /^\[RepCheckPartial "\d+"\]$/m);
  assert.strictEqual(L.partialVersionOf(g.pgn), L.PARSER_VERSION);
  assert.strictEqual(L.partialVersionOf(L.trainingToGame(training(V1, [ply('d4', 'w', 1)]), { Chess }).pgn), null);
  assert.ok(L.variationIdsInPgn(g.pgn).has(g.variationId), 'gilt als geholt');
  assert.strictEqual(L.variationIdsInPgn(g.pgn.replace(/(RepCheckPartial ")\d+/, '$1' + (L.PARSER_VERSION - 1))).size, 0, 'ältere Fassung: neu holen');
  const { run } = lauf({ toGame: (text, v) => ({ variationId: v.id, pgn: 'p', skipped: v.id === 'v1' ? 3 : 0 }) });
  assert.strictEqual((await run()).partial, 1);
});

test('Zusammenführen: eine unvollständige Fassung ersetzt keine vollständige, eine vollständige jede', () => {
  const pgn = (zuege, kopf) => '[Event "K"]\n[ChesscomVariationId "a"]\n' + (kopf || '') + '\n' + zuege + ' *';
  const halb = pgn('1. d4', '[RepCheckPartial "1"]\n'), ganz = pgn('1. d4 d5');
  const m = (alt, neu) => L.mergeCoursePgn(alt, [{ variationId: 'a', pgn: neu }], ['a']).pgn.trim();
  assert.strictEqual(m(ganz, halb), ganz);
  assert.strictEqual(m(halb, ganz), ganz);
  assert.strictEqual(m('', halb), halb);
});
