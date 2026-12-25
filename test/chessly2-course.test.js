'use strict';

// chessly.com (Chessly 2.0, v1.81.0): reine Helfer aus extension/lib/chessly2-course.js — Adressen, Kursverzeichnis,
// Kursstruktur, FEN-Kantengraph + FEN-Kommentare → eine Partie je Variante, Verzweigungen, Zugumstellungen, Kommentare,
// unspielbare Züge, Prüfung der Antworten. Die Fixture test/fixtures/chessly2/ ist eine gekürzte Grünfeld-Study im
// mitgeschnittenen Format (FEN → [{ fen, san, nextFen, variationId, variationIndex }], Kommentare FEN → [{ text, arrows,
// highlights }]); sie ist mit chess.js nachgebaut, die Ids sind Platzhalter, keine persönlichen Daten.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const L2 = require('../extension/lib/chessly2-course.js');
const Cc = require('../extension/lib/chesscom-course.js');
const Crawl = require('../extension/lib/chessable-crawl.js');

const ctx = {};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'extension', 'chess.min.js'), 'utf8') + ';this.Chess = Chess;', ctx);
const Chess = ctx.Chess;

const FX = path.join(__dirname, 'fixtures', 'chessly2');
const MOVES = JSON.parse(fs.readFileSync(path.join(FX, 'study-moves.json'), 'utf8'));
const COMMENTS = JSON.parse(fs.readFileSync(path.join(FX, 'study-comments.json'), 'utf8'));
const CID = '87ec53e9-9572-4fe2-8f24-c51d0b9e3983';
const SID = 'aaaaaaaa-0000-4000-8000-000000000001';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const sans = (pgn) => pgn.split('\n\n')[1].replace(/\{[^}]*\}/g, ' ').replace(/\d+\.(\.\.)?/g, ' ').replace(/\*/g, ' ').split(/\s+/).filter(Boolean);
const tag = (pgn, k) => { const m = new RegExp('\\[' + k + ' "([^"]*)"\\]').exec(pgn); return m ? m[1] : null; };

test('Adressen: Kurs-Id aus der Seite, API-Antworten erkannt, nur cag.chessly.com/beta', () => {
  assert.strictEqual(L2.courseFromPath('/courses/' + CID.toUpperCase() + '/chapters/x/studies/y/lines'), CID);
  assert.strictEqual(L2.courseFromPath('/home'), null);
  const b = 'https://cag.chessly.com/beta';
  assert.deepStrictEqual(L2.classifyUrl(b + '/openings/courses/' + CID + '/tree'), { kind: 'tree', courseId: CID });
  assert.deepStrictEqual(L2.classifyUrl(b + '/openings/courses/' + CID), { kind: 'course', courseId: CID });
  assert.deepStrictEqual(L2.classifyUrl(b + '/openings/courses/studies/' + SID + '/moves'), { kind: 'moves', studyId: SID });
  assert.deepStrictEqual(L2.classifyUrl(b + '/openings/courses/studies/' + SID + '/comments?x=1'), { kind: 'comments', studyId: SID });
  assert.deepStrictEqual(L2.classifyUrl(b + '/openings/courses'), { kind: 'catalog' });
  assert.deepStrictEqual(L2.classifyUrl(b + '/users/current/access'), { kind: 'access' });
  // Schreibende/fremde Pfade und die alte API werden nie als Inhalt gelesen.
  assert.strictEqual(L2.classifyUrl(b + '/progress/openings/studies/variations/' + SID + '/drills/completion'), null);
  assert.strictEqual(L2.classifyUrl(b + '/openings/tiles/' + SID + '/claim'), null);
  assert.strictEqual(L2.classifyUrl('https://cag.chessly.com/openings/courses/' + CID + '/tree'), null);
  assert.strictEqual(L2.classifyUrl('https://evil.test/beta/openings/courses'), null);
  assert.strictEqual(L2.movesUrl(SID), b + '/openings/courses/studies/' + SID + '/moves');
  assert.strictEqual(L2.treeUrl(CID), b + '/openings/courses/' + CID + '/tree');
});

test('Kursverzeichnis, Zugang, Kursstruktur', () => {
  assert.deepStrictEqual(L2.parseCatalog([{ id: CID.toUpperCase(), name: ' The  Grunfeld Defense ' }, { id: 'kaputt' }, { id: CID }]),
    [{ id: CID, name: 'The Grunfeld Defense' }]);
  assert.strictEqual(L2.parseAccess({ mode: 'subscription', canClaim: false }), true);
  assert.strictEqual(L2.parseAccess({ mode: 'free-tile', canClaim: true }), false);
  assert.strictEqual(L2.parseAccess({}), null);
  const tree = L2.parseTree({ chapters: [
    { id: 'C2', name: 'Chapter 2: Model Games', index: 2, studies: [{ id: 'S3', name: 'Model Game 1', index: 0, tiles: [{ kind: 'learn' }] }] },
    { id: 'C1', name: 'Chapter 1', index: 1, studies: [
      { id: 'S2', name: 'Second', index: 1, tiles: [{ kind: 'video' }, { kind: 'learn' }] },
      { id: 'SV', name: 'Intro video', index: 0, tiles: [{ kind: 'video' }] },
      { id: 'S1', name: 'First', index: 0.5 }] }] });
  assert.deepStrictEqual(tree.studies.map((s) => [s.id, s.chapterName, s.pos, s.fetchable, s.model]), [
    ['sv', 'Chapter 1', null, false, false], ['s1', 'Chapter 1', 1, true, false], ['s2', 'Chapter 1', 2, true, false],
    ['s3', 'Chapter 2: Model Games', 3, true, true]]);
  assert.ok(L2.parseTree([{ id: 'c', name: 'x', studies: [] }]));
  assert.strictEqual(L2.parseTree({ foo: 1 }), null);
});

test('Study → eine Partie je Variante, Kapitel in [Black], Kommentare über die FEN nach dem Zug', () => {
  const r = L2.studyToGames(MOVES, COMMENTS, { studyId: SID, studyName: 'Exchange Variation', chapterName: 'Chapter 1: Intro',
    courseName: 'The Grunfeld Defense', courseId: CID, pos: 3, Chess });
  assert.strictEqual(r.games.length, 4);
  assert.deepStrictEqual(r.games.map((g) => tag(g.pgn, 'White')), ['Exchange Variation · Variation 1', 'Exchange Variation · Variation 2',
    'Exchange Variation · Variation 3', 'Exchange Variation · Variation 4']);
  for (const g of r.games) {
    assert.strictEqual(tag(g.pgn, 'Black'), 'Chapter 1: Intro');
    assert.strictEqual(tag(g.pgn, 'Event'), 'The Grunfeld Defense');
    assert.strictEqual(tag(g.pgn, 'Site'), 'https://chessly.com/courses/' + CID);
    assert.strictEqual(tag(g.pgn, 'ChesslyLessonId'), SID);
    assert.strictEqual(tag(g.pgn, 'FEN'), null);
  }
  assert.deepStrictEqual(r.games.map((g) => tag(g.pgn, 'Round')), ['3.1', '3.2', '3.3', '3.4']);
  assert.deepStrictEqual(sans(r.games[2].pgn), ['d4', 'Nf6', 'c4', 'g6', 'Nc3', 'd5', 'Nf3', 'Bg7', 'Qb3']);
  // Zugumstellung: Variante 4 beginnt mit 1.Nf3 und endet in einer Stellung, die auch Variante 3 kennt — eigene Linie.
  assert.deepStrictEqual(sans(r.games[3].pgn), ['Nf3', 'Nf6', 'c4', 'g6', 'Nc3', 'd5', 'd4']);
  const v1 = r.games[0].pgn;
  assert.match(v1, /3\. Nc3 d5 \{ \[%csl Rc4,Gd5\] The Grunfeld: Black strikes at the centre at once\. \} 4\. cxd5/);
  assert.match(v1, /6\. bxc3 Bg7 \{ The Exchange Variation\. \} \*$/);
  // Derselbe Kommentar hängt an der FEN — in Variante 2 also an derselben Stelle.
  assert.match(r.games[1].pgn, /Bg7 \{ The Exchange Variation\. \} 7\. Nf3 c5 \*$/);
  assert.strictEqual(r.skipped, 0);
});

test('Zusammenführen: Teil-Linien fallen weg, Study-Id bleibt für das inkrementelle Holen', () => {
  const r = L2.studyToGames(MOVES, COMMENTS, { studyId: SID, studyName: 'S', chapterName: 'C', courseName: 'K', courseId: CID, pos: 1, Chess });
  const m = L2.mergeCoursePgn('', [{ lessonId: SID, games: r.games }], [SID]);
  // Variante 1 steckt ganz in Variante 2 → 3 Partien.
  assert.strictEqual(m.games, 3);
  assert.deepStrictEqual([...L2.lessonIdsInPgn(m.pgn)], [SID]);
});

test('ohne variationId: je Blatt eine Partie; Kanten gleicher Züge zusammengefasst, kleinster Index zuerst', () => {
  const D4 = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';
  const moves = {
    [START]: [{ fen: START, san: 'd4', nextFen: D4 }, { fen: START, san: 'd4', nextFen: D4 }],
    [D4]: [{ fen: D4, san: 'd5', nextFen: 'rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2', variationIndex: 2 },
      { fen: D4, san: 'Nf6', nextFen: 'rnbqkb1r/pppppppp/5n2/8/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 1 2', variationIndex: 1 }],
  };
  const r = L2.studyToGames(moves, {}, { studyId: SID, studyName: 'S', Chess });
  assert.deepStrictEqual(r.games.map((g) => sans(g.pgn)), [['d4', 'Nf6'], ['d4', 'd5']]);
});

test('unspielbarer Zug schneidet die Linie ab; Startstellung ≠ Grundstellung → [SetUp]/[FEN]; Schleife endet', () => {
  const S = '8/8/8/4k3/8/8/4P3/4K3 w - - 0 1';
  const A = '8/8/8/4k3/8/4P3/8/4K3 b - - 0 1';
  const moves = {
    [S]: [{ fen: S, san: 'e3', nextFen: A, variationId: 'x', variationIndex: 1 }],
    [A]: [{ fen: A, san: 'Qh1', nextFen: '7q/8/8/4k3/8/4P3/8/4K3 w - - 1 2', variationId: 'x', variationIndex: 1 }],
  };
  const r = L2.studyToGames(moves, { [A]: [{ text: 'Pawn {up}', arrows: ['e2e3', { from: 'e5', to: 'e4', color: 'red' }], highlights: null }] },
    { studyId: SID, studyName: 'Endgame', Chess });
  assert.strictEqual(r.games.length, 1);
  assert.strictEqual(tag(r.games[0].pgn, 'FEN'), S);
  assert.strictEqual(tag(r.games[0].pgn, 'SetUp'), '1');
  assert.match(r.games[0].pgn, /1\. e3 \{ \[%cal Re5e4,Ge2e3\] Pawn \(up\) \} \*$/);
  assert.strictEqual(r.skipped, 1);
  // Kreis über die Startstellung ohne Prüfung durch chess.js: endet trotzdem.
  const loop = { [START]: [{ fen: START, san: 'Nf3', nextFen: 'n', variationId: 'y' }], n: [{ fen: 'n', san: 'Ng1', nextFen: START, variationId: 'y' }] };
  assert.ok(L2.studyToGames(loop, {}, { studyId: SID }).games.length <= 1);
});

test('Musterpartie: EINE Partie mit Nebenlinien als Varianten im Kapitel „Model Games"', () => {
  const r = L2.studyToGames(MOVES, COMMENTS, { studyId: SID, studyName: 'Model Game 1', chapterName: 'Model Games', model: true, Chess });
  assert.strictEqual(r.games.length, 1);
  const pgn = r.games[0].pgn;
  assert.strictEqual(tag(pgn, 'Black'), 'Model Games');
  assert.strictEqual(tag(pgn, 'ChesslyLessonType'), 'ModelGame');
  assert.match(pgn, /^1\. d4 \(1\. Nf3/m);
  assert.match(pgn, /4\. cxd5 .*\(4\. Nf3/);
});

// Kantenkarte aus Zugfolgen: jede Folge ist ein Ast ab der Grundstellung, der erste ist die Hauptlinie.
function karte(...folgen) {
  const moves = {};
  folgen.forEach((folge, ix) => {
    const b = new Chess();
    for (const san of folge) {
      const fen = b.fen();
      b.move(san);
      const kanten = (moves[fen] = moves[fen] || []);
      if (!kanten.some((k) => k.san === san)) kanten.push({ fen, san, nextFen: b.fen(), variationIndex: ix + 1 });
    }
  });
  return moves;
}

test('Musterpartie: eine Nebenlinie, die durch Zugumstellung in die Partie mündet, schneidet die Hauptpartie nicht ab', () => {
  const pgn = (moves) => L2.studyToGames(moves, {}, { studyId: SID, studyName: 'Model Game 1', model: true, Chess }).games[0].pgn.split('\n\n')[1];
  assert.strictEqual(pgn(karte(['Nf3', 'Nf6', 'Nc3', 'd5', 'd4', 'e6'], ['Nc3', 'Nf6', 'Nf3'])),
    '1. Nf3 (1. Nc3 Nf6 2. Nf3) 1... Nf6 2. Nc3 d5 3. d4 e6 *');
  assert.strictEqual(pgn(karte(['d4', 'Nf6', 'c4', 'e6', 'Nc3'], ['d4', 'e6', 'c4', 'Nf6'])),
    '1. d4 Nf6 (1... e6 2. c4 Nf6) 2. c4 e6 3. Nc3 *');
  // Ohne Zugumstellung unverändert.
  assert.strictEqual(pgn(karte(['e4', 'e5', 'Nf3'], ['e4', 'c5', 'Nf3'])), '1. e4 e5 (1... c5 2. Nf3) 2. Nf3 *');
});

test('Prüfung der Antworten: Form, Anmeldung, Prüfseite, Fehlertext', () => {
  const chk = (kind, text, status) => L2.checkResponse(kind, typeof text === 'string' ? text : JSON.stringify(text), status, Cc, Crawl);
  assert.strictEqual(chk('moves', MOVES, 200), null);
  assert.strictEqual(chk('moves', {}, 200), null);
  assert.strictEqual(chk('comments', COMMENTS, 200), null);
  assert.strictEqual(chk('catalog', [{ id: CID, name: 'x' }], 200), null);
  assert.strictEqual(chk('tree', { chapters: [] }, 200), null);
  assert.strictEqual(chk('access', { mode: 'subscription' }, 200), null);
  assert.strictEqual(chk('study', { moves: MOVES, comments: COMMENTS }, 200), null);
  assert.strictEqual(chk('moves', '', 401).reason, 'auth');
  assert.strictEqual(chk('moves', { a: 1 }, 200).reason, 'shape');
  assert.strictEqual(chk('moves', { message: 'Forbidden resource' }, 403).reason, 'http');
  assert.strictEqual(chk('tree', '<html>Just a moment...</html>', 403).reason, 'challenge');
  const e = chk('comments', { message: 'Your account has been banned' }, 200);
  assert.deepStrictEqual([e.reason, e.banned], ['error', true]);
  // Endpunkt-Namen: dieselben wie bei old.chessly (RookHub: ExtensionController.ExternalUnexpectedEndpoints).
  const erlaubt = new Set(['ChesslyLicenses', 'ChesslyCourse', 'ChesslyLesson']);
  for (const v of Object.values(L2.ENDPOINTS)) assert.ok(erlaubt.has(v), v);
});

test('unvollständig gelesene Study: [RepCheckPartial] an ihren Partien, auch an Musterpartien; vollständige bleiben ohne', () => {
  const kaputt = JSON.parse(JSON.stringify(MOVES));
  const letzte = Object.keys(kaputt).pop();
  for (const e of kaputt[letzte]) e.san = 'Qa9';
  for (const model of [false, true]) {
    const o = { studyId: SID, studyName: 'S', model, Chess };
    assert.ok(L2.studyToGames(kaputt, COMMENTS, o).games.every((g) => /RepCheckPartial/.test(g.pgn)), 'model ' + model);
    assert.ok(L2.studyToGames(MOVES, COMMENTS, o).games.every((g) => !/RepCheckPartial/.test(g.pgn)));
  }
});
