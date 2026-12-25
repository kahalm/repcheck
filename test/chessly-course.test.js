'use strict';

// old.chessly.com (v1.79.0): reine Helfer aus lib/chessly-course.js — Adressen, Kursstruktur, Lektionsgraph → eine Partie je
// Linie (Kommentare, Hinweise, Pfeile, Startstellung ≠ Grundstellung, Zugumstellungs-Schleifen), Musterpartien als eigenes
// Kapitel, Zusammenführen ohne doppelte Linien, Antwortprüfung und der geschützte Abruf-Lauf mit Chessly-Prüfung.
// Fixtures: echte Antworten vom 19.12.2026, gekürzt (Endgame Masterclass Study, E6/B6 Drill), ohne persönliche Daten.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Ly = require('../extension/lib/chessly-course.js');
const Cc = require('../extension/lib/chesscom-course.js');
const Crawl = require('../extension/lib/chessable-crawl.js');

const FIX = path.join(__dirname, 'fixtures', 'chessly');
const study = JSON.parse(fs.readFileSync(path.join(FIX, 'lesson-study-endgame.json'), 'utf8'));
const drill = JSON.parse(fs.readFileSync(path.join(FIX, 'lesson-drill-e6b6.json'), 'utf8'));
const Chess = (() => {
  const m = { exports: {} };
  new Function('module', 'exports', fs.readFileSync(path.join(__dirname, '..', 'extension', 'chess.min.js'), 'utf8') + ';module.exports={Chess}')(m, m.exports);
  return m.exports.Chess;
})();

const CID = 'f79c9680-3816-490e-aace-85e7bacea964';
const LID = 'b7109042-1e4e-40f9-90c3-c73828339e61';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// Graph aus [id, eltern, san, fenNachher, kinder, kommentar?]
function graph(knoten, extra) {
  const G = {};
  for (const [id, parent, san, fen, kinder, text] of knoten) {
    G[id] = { SAN: san, AfterMoveFEN: fen, ParentNodeID: parent, AdjacentNodeIDs: kinder, Comments: text ? [{ Text: text, Arrows: null, Highlights: null }] : [] };
  }
  return { Lesson: Object.assign({ ID: 'a0000000-0000-4000-8000-00000000000' + (extra && extra.n || 1), Name: 'Study 1: Test', LessonType: 'STUDY',
    Study: { RootNodeID: '0', MovesGraph: G } }, extra && extra.lesson) };
}

// 1.e4 e5 (1...c5 2.Nf3) 2.Nf3 Nc6 (2...Nf6) — dazu eine Kante zurück zur Wurzel (Schleife) und ein unspielbarer Zug.
const F = {
  e4: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
  e5: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
  c5: 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
  nf3: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
  nf3c: 'rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
  nc6: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
  nf6: 'rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
};
function verzweigt() {
  return graph([
    ['0', null, null, START, ['a'], 'Willkommen {Test}'],
    ['a', '0', 'e4', F.e4, ['b', 'c', 'x']],
    ['b', 'a', 'e5', F.e5, ['d']],
    ['c', 'a', 'c5', F.c5, ['g'], 'Sizilianisch'],
    ['x', 'a', 'Qxh7', F.e5, []],               // unspielbar → Ast fällt weg
    ['d', 'b', 'Nf3', F.nf3, ['e', 'f', '0']],   // '0' = Kante zurück zur Wurzel (Schleife)
    ['e', 'd', 'Nc6', F.nc6, []],
    ['f', 'd', 'Nf6', F.nf6, []],
    ['g', 'c', 'Nf3', F.nf3c, []],
  ]);
}

test('Adressen: Kurs-Id, API-/Next-Data-Erkennung, Abruf-Adressen', () => {
  assert.strictEqual(Ly.courseFromPath('/dashboard/courses/' + CID.toUpperCase()), CID);
  assert.strictEqual(Ly.courseFromPath('/dashboard/courses/' + CID + '/lessons/' + LID), CID);
  assert.strictEqual(Ly.courseFromPath('/dashboard'), null);
  assert.deepStrictEqual(Ly.classifyUrl(Ly.lessonUrl(CID, LID)), { kind: 'lesson', courseId: CID, lessonId: LID });
  assert.deepStrictEqual(Ly.classifyUrl(Ly.licensesUrl()), { kind: 'licenses' });
  assert.deepStrictEqual(Ly.classifyUrl('/_next/data/b1d/en/dashboard/courses/' + CID + '.json?courseId=' + CID), { kind: 'course', courseId: CID });
  assert.strictEqual(Ly.classifyUrl('https://cag.chessly.com/users/current-user/courses-activity/progress'), null);
  assert.strictEqual(Ly.classifyUrl('https://cag.chessly.com/beta/openings/courses/' + CID), null);
  assert.strictEqual(Ly.classifyUrl('https://evil.test/users/current-user/courses/' + CID + '/lessons/' + LID), null);
  assert.strictEqual(Ly.courseDataUrl('b1d', 'en', CID), '/_next/data/b1d/en/dashboard/courses/' + CID + '.json?courseId=' + CID);
  assert.strictEqual(Ly.courseDataUrl('b1d', undefined, CID), '/_next/data/b1d/dashboard/courses/' + CID + '.json?courseId=' + CID);
  assert.strictEqual(Ly.courseDataUrl('../x', 'en', CID), null);
  assert.strictEqual(Ly.lessonUrl(CID, LID), 'https://cag.chessly.com/users/current-user/courses/' + CID + '/lessons/' + LID);
});

test('Lizenzen und Kursstruktur: Reihenfolge, nur Study/Drill, Musterpartien, Art', () => {
  assert.deepStrictEqual([...Ly.parseLicenses({ Licenses: [{ CourseID: CID.toUpperCase() }, {}] })], [CID]);
  assert.strictEqual(Ly.parseLicenses({ foo: 1 }), null);
  const c = Ly.parseCourse({ pageProps: { course: { ID: 'C1', Name: ' E6/B6  Defense ', GameStage: 'OPENING', Modules: [
    { ID: 'M2', Name: 'Chapter 11: Model Games', OrderIdx: 1, Lessons: [{ ID: 'L4', Name: 'Study: Model Game 1', LessonType: 'STUDY', OrderIdx: 0 }] },
    { ID: 'M1', Name: 'Chapter 1', OrderIdx: 0, Lessons: [
      { ID: 'L3', Name: 'Quiz', LessonType: 'SAN_QUIZ', OrderIdx: 2 },
      { ID: 'L2', Name: 'Drill 1', LessonType: 'DRILL_AND_PRACTICE', OrderIdx: 1 },
      { ID: 'L1', Name: 'Study 1', LessonType: 'STUDY', OrderIdx: 0 },
      { ID: 'L0', Name: 'Video', LessonType: 'VIDEO', OrderIdx: 3 }] }] } } });
  assert.strictEqual(c.name, 'E6/B6 Defense');
  assert.strictEqual(c.kind, 'opening');
  assert.deepStrictEqual(c.lessons.map((l) => [l.id, l.fetchable, l.pos, l.model]),
    [['l1', true, 1, false], ['l2', true, 2, false], ['l3', false, null, false], ['l0', false, null, false], ['l4', true, 3, true]]);
  // Lektions-Antwort trägt den Kurs mit; Endspielkurs → Art endgame.
  const aus = Ly.parseCourse(study);
  assert.strictEqual(aus.id, CID);
  assert.strictEqual(aus.kind, 'endgame');
  assert.strictEqual(Ly.kindOf('MIDDLEGAME', ''), 'middlegame');
});

test('Study (Endspiel, echte Antwort): Startstellung als [FEN], Kommentare, Pfeile/Markierungen, Zugnummern', () => {
  const r = Ly.lessonToGames(study, { courseName: 'Endgame Masterclass', courseId: CID, moduleName: 'Chapter 2: Knight Endgames', pos: 3, Chess });
  assert.strictEqual(r.kind, 'study');
  assert.strictEqual(r.games.length, 1);
  assert.strictEqual(r.skipped, 0);
  const pgn = r.games[0].pgn;
  assert.match(pgn, /\[SetUp "1"\]\n\[FEN "4Rk2\/8\/3n2p1\/5p2\/6N1\/5K1P\/5PP1\/8 b - - 1 1"\]/);
  assert.match(pgn, /\[White "Study 1: Drawing is Easy in Knight Endgames"\]\n\[Black "Chapter 2: Knight Endgames"\]/);
  assert.match(pgn, /\[ChesslyLessonId "b7109042-1e4e-40f9-90c3-c73828339e61"\]\n\[ChesslyLine "1"\]/);
  assert.match(pgn, /\[Round "3\.1"\]/);
  assert.match(pgn, /\n\n\{ \[%csl Rf8\] Welcome to Chapter 2/);
  assert.match(pgn, / 1\.\.\. Kxe8 \{ /);
  assert.match(pgn, /2\. Ne5 \{ \[%csl Rg6\] \[%cal Ge5g6\] Nepo played the best move/);
  assert.match(pgn, /\[%cal Ge7f6\]/);
  assert.ok(pgn.endsWith('Kf6 { But Ding can just go back because he\'s close enough to everything. } *'), pgn.slice(-120));
  // Ein gültiges PGN für chess.js.
  const b = new Chess();
  assert.ok(b.load_pgn(pgn, { sloppy: true }), 'chess.js liest das PGN nicht');
  assert.strictEqual(b.history().length, 21);
});

test('Drill (echte Antwort): Hinweise als „Hint:", Abschlusskommentar am Ende, Grundstellung ohne [FEN]', () => {
  const r = Ly.lessonToGames(drill, { courseName: 'E6/B6 Defense', courseId: 'd6181cc7-c887-4c2f-b4f4-523d175c65a0', moduleName: "Chapter 1: White's Main Setup", pos: 2, Chess });
  assert.strictEqual(r.kind, 'drill');
  assert.strictEqual(r.games.length, 1);
  const pgn = r.games[0].pgn;
  assert.doesNotMatch(pgn, /\[FEN /);
  assert.match(pgn, /\[ChesslyLessonType "Drill"\]/);
  assert.match(pgn, /1\. e4 \{ White's popular central pawn push\. \} 1\.\.\. e6 \{ Hint: Fight for central light squares\. \} 2\. d4/);
  assert.match(pgn, /5\.\.\. d6 \{ Hint: Challenge the recently moved pawn\. Our bishops are at their optimal place\. The pin/);
});

test('Verzweigter Graph: eine Partie je Linie, Kommentare auf dem Weg, Schleife und unspielbarer Zug abgefangen', () => {
  const r = Ly.lessonToGames(verzweigt(), { courseName: 'K', moduleName: 'Kapitel 1', pos: 5, Chess });
  assert.deepStrictEqual(r.games.map((g) => g.key.split('|')[1]), ['e4 e5 Nf3 Nc6', 'e4 e5 Nf3 Nf6', 'e4 c5 Nf3']);
  assert.strictEqual(r.skipped, 1);
  assert.deepStrictEqual(r.games.map((g) => /\[White "([^"]+)"\]/.exec(g.pgn)[1]), ['Study 1: Test · Line 1', 'Study 1: Test · Line 2', 'Study 1: Test · Line 3']);
  assert.deepStrictEqual(r.games.map((g) => /\[Round "([^"]+)"\]/.exec(g.pgn)[1]), ['5.1', '5.2', '5.3']);
  const drei = r.games[2].pgn;
  assert.match(drei, /\{ Willkommen \(Test\) \} 1\. e4 c5 \{ Sizilianisch \} 2\. Nf3 \*$/);
  assert.doesNotMatch(r.games[0].pgn, /Sizilianisch|\(1/);
  // Ohne chess.js zählt auch der unspielbare Zug als Linie — mit Prüfung nicht.
  assert.strictEqual(Ly.lessonToGames(verzweigt(), {}).games.length, 4);
});

test('Musterpartie: EINE Partie mit Varianten im Kapitel „Model Games"', () => {
  const r = Ly.lessonToGames(verzweigt(), { courseName: 'K', moduleName: 'Chapter 11: Model Games', pos: 9, model: true, Chess });
  assert.strictEqual(r.kind, 'model');
  assert.strictEqual(r.games.length, 1);
  const pgn = r.games[0].pgn;
  assert.match(pgn, /\[Black "Model Games"\]/);
  assert.match(pgn, /\[ChesslyLessonType "ModelGame"\]/);
  assert.match(pgn, /1\. e4 e5 \(1\.\.\. c5 \{ Sizilianisch \} 2\. Nf3\) 2\. Nf3 Nc6 \(2\.\.\. Nf6\) \*$/);
  const b = new Chess();
  assert.ok(b.load_pgn(pgn, { sloppy: true }));
});

test('Zusammenführen: neue Lektion ersetzt alte, Drill-Duplikate fallen weg (ChesslyAlsoIn), Musterpartien bleiben', () => {
  const s = Ly.lessonToGames(verzweigt(), { moduleName: 'K1', pos: 1, Chess });
  const drillG = graph([
    ['0', null, null, START, ['a']], ['a', '0', 'e4', F.e4, ['b']], ['b', 'a', 'e5', F.e5, ['d']], ['d', 'b', 'Nf3', F.nf3, []],
  ], { n: 2, lesson: { Name: 'Drill 1', LessonType: 'DRILL_AND_PRACTICE' } });
  drillG.Lesson.DrillAndPractice = drillG.Lesson.Study; delete drillG.Lesson.Study;
  const d = Ly.lessonToGames(drillG, { moduleName: 'K1', pos: 2 });
  const m = Ly.lessonToGames(verzweigt(), { moduleName: 'Model Games', pos: 3, model: true, Chess });
  m.lessonId = 'a0000000-0000-4000-8000-000000000003';
  m.games[0].pgn = m.games[0].pgn.replace(/ChesslyLessonId "[^"]+"/, 'ChesslyLessonId "' + m.lessonId + '"');
  const order = [s.lessonId, d.lessonId, m.lessonId];
  const r = Ly.mergeCoursePgn('', [m, d, s], order);
  // Drill-Linie 1.e4 e5 2.Nf3 steckt in der Study-Linie → weg, die Lektion steht in ChesslyAlsoIn.
  assert.strictEqual(r.dropped, 1);
  assert.strictEqual(r.games, 4);
  const games = Ly.splitGames(r.pgn);
  assert.match(games[0], /\[ChesslyLessonId "a0000000-0000-4000-8000-000000000001"\]\n\[ChesslyAlsoIn "a0000000-0000-4000-8000-000000000002"\]/);
  assert.match(games[3], /Model Games/);
  assert.deepStrictEqual([...Ly.lessonIdsInPgn(r.pgn)].sort(), order.slice().sort());
  // Erneut mit unverändertem Inhalt → gleiches PGN. Wird die Study neu geholt (jetzt nur 1.e4), verschwinden ihre alten
  // Linien samt der darin vermerkten Drill-Lektion — die gilt dann als fehlend und wird beim nächsten „Kurs holen" geholt.
  assert.strictEqual(Ly.mergeCoursePgn(r.pgn, [], order).pgn, r.pgn);
  const kurz = graph([['0', null, null, START, ['a']], ['a', '0', 'e4', F.e4, []]]);
  const s2 = Ly.lessonToGames(kurz, { moduleName: 'K1', pos: 1 });
  const r2 = Ly.mergeCoursePgn(r.pgn, [s2], order);
  const g2 = Ly.splitGames(r2.pgn);
  assert.deepStrictEqual(g2.map((g) => /ChesslyLessonId "([^"]+)"/.exec(g)[1].slice(-1)), ['1', '3']);
  assert.strictEqual(Ly.lineKeyOf(g2[0]).split('|')[1], 'e4');
  assert.ok(!Ly.lessonIdsInPgn(r2.pgn).has(d.lessonId));
  // Kommt der Drill dann wieder, steckt die kurze Study-Linie in ihm.
  const r3 = Ly.mergeCoursePgn(r2.pgn, [d], order);
  const g3 = Ly.splitGames(r3.pgn);
  assert.ok(g3[0].includes('[ChesslyLessonId "a0000000-0000-4000-8000-000000000002"]\n[ChesslyAlsoIn "a0000000-0000-4000-8000-000000000001"]'), g3[0]);
  assert.strictEqual(Ly.lessonIdsInPgn(r3.pgn).size, 3);
});

// Runden und Reihenfolge im zusammengeführten Stand: [Lektion (letzte Ziffer), Round, ChesslyOrder].
const nummern = (pgn) => Ly.splitGames(pgn).map((g) => ['ChesslyLessonId', 'Round', 'ChesslyOrder'].map((k) => {
  const m = new RegExp('\\[' + k + ' "([^"]*)"\\]').exec(g); return m ? m[1] : null;
}));
const partie = (id, runde, linie, zuege) => ({ pgn: '[Event "K"]\n[Round "' + runde + '"]\n[White "L ' + id + '"]\n[ChesslyLessonId "' + id + '"]\n[ChesslyLine "' + linie + '"]\n\n' + zuege + ' *' });

test('Zusammenführen: eine eingefügte Lektion behält die Runden der anderen, die Reihenfolge steht in ChesslyOrder', () => {
  const alt = Ly.mergeCoursePgn('', [{ lessonId: 'a', games: [partie('a', '1.1', 1, '1. e4'), partie('a', '1.2', 2, '1. d4')] }, { lessonId: 'b', games: [partie('b', '2.1', 1, '1. c4')] }], ['a', 'b']);
  assert.deepStrictEqual(nummern(alt.pgn), [['a', '1.1', '1.1'], ['a', '1.2', '1.2'], ['b', '2.1', '2.1']]);
  const neu = Ly.mergeCoursePgn(alt.pgn, [{ lessonId: 'n', games: [partie('n', '2.1', 1, '1. Nf3'), partie('n', '2.2', 2, '1. b3')] }], ['a', 'n', 'b']);
  assert.deepStrictEqual(nummern(neu.pgn), [['a', '1.1', '1.1'], ['a', '1.2', '1.2'], ['n', '3.1', '2.1'], ['n', '3.2', '2.2'], ['b', '2.1', '3.1']]);
  assert.strictEqual(Ly.mergeCoursePgn(neu.pgn, [], ['a', 'n', 'b']).pgn, neu.pgn);
});

test('Zusammenführen: neu geholte Lektion bekommt ihre alten Runden wieder, doppelte Runden im alten Stand werden eindeutig', () => {
  const stand = [partie('a', '1.1', 1, '1. e4'), partie('n', '2.1', 1, '1. Nf3'), partie('b', '2.1', 1, '1. c4')].map((g) => g.pgn).join('\n\n');
  const r = Ly.mergeCoursePgn(stand, [{ lessonId: 'a', games: [partie('a', '4.1', 1, '1. e4 e5')] }], ['a', 'n', 'b']);
  assert.deepStrictEqual(nummern(r.pgn), [['a', '1.1', '1.1'], ['n', '2.1', '2.1'], ['b', '3.1', '3.1']]);
  // Die Lektion hat eine Linie weniger: deren Nummer bekommt keine andere Linie.
  const w = Ly.mergeCoursePgn(stand, [{ lessonId: 'n', games: [] }, { lessonId: 'z', games: [partie('z', '2.1', 1, '1. b3')] }], ['a', 'z', 'b']);
  assert.deepStrictEqual(nummern(w.pgn), [['a', '1.1', '1.1'], ['z', '3.1', '2.1'], ['b', '2.1', '3.1']]);
  // Musterpartie/Quiz: eine Nummer ohne Linie; Unbekanntes steht hinter dem Bekannten.
  const q = Ly.mergeCoursePgn(stand, [{ lessonId: 'q', games: [{ pgn: '[Event "K"]\n[Round "1"]\n[ChesslyLessonId "q"]\n[ChesslyLessonType "Quiz"]\n\n1. e4 *' }] }], ['q', 'a', 'n']);
  assert.deepStrictEqual(nummern(q.pgn), [['q', '1', '1'], ['a', '1.1', '2.1'], ['n', '2.1', '3.1'], ['b', '3.1', '4.1']]);
});

test('Zusammenführen: erst nur ein späteres Kapitel mitgeschnitten, dann der ganze Kurs — jede Linie mit eigener Runde', () => {
  const quiz = (id, runde, zuege) => ({ pgn: '[Event "K"]\n[Round "' + runde + '"]\n[White "' + id + '"]\n[ChesslyLessonId "' + id + '"]\n[ChesslyLessonType "Quiz"]\n\n' + zuege + ' *' });
  const teil = Ly.mergeCoursePgn('', [{ lessonId: 'c', games: [quiz('c', '1', '1. c4')] }], ['c', 'd']);
  const voll = Ly.mergeCoursePgn(teil.pgn, [{ lessonId: 'a', games: [quiz('a', '1', '1. e4')] }, { lessonId: 'd', games: [quiz('d', '4', '1. d4')] }], ['a', 'b', 'c', 'd']);
  assert.deepStrictEqual(nummern(voll.pgn), [['a', '2', '1'], ['c', '1', '3'], ['d', '4', '4']]);
  // Danach wieder nur ein Teil bekannt: nichts fehlt, das Unbekannte steht dahinter, keine Runde ändert sich.
  const spaeter = Ly.mergeCoursePgn(voll.pgn, [{ lessonId: 'd', games: [quiz('d', '2', '1. d4 d5')] }], ['c', 'd']);
  assert.deepStrictEqual(nummern(spaeter.pgn), [['c', '1', '1'], ['d', '4', '2'], ['a', '2', '3']]);
});

test('Antwortprüfung: Form, Anmeldung, Sperrseite', () => {
  const ok = JSON.stringify(drill);
  assert.strictEqual(Ly.checkResponse('lesson', ok, 200, Cc, Crawl), null);
  assert.strictEqual(Ly.checkResponse('licenses', '{"Licenses":[]}', 200, Cc, Crawl), null);
  assert.strictEqual(Ly.checkResponse('course', JSON.stringify({ pageProps: { course: { ID: 'x', Modules: [] } } }), 200, Cc, Crawl), null);
  assert.strictEqual(Ly.checkResponse('lesson', '', 401, Cc, Crawl).reason, 'auth');
  assert.strictEqual(Ly.checkResponse('lesson', '{"message":"no license"}', 403, Cc, Crawl).reason, 'http');
  assert.strictEqual(Ly.checkResponse('lesson', '{"Lesson":{"ID":"x","Study":null}}', 200, Cc, Crawl).reason, 'shape');
  assert.strictEqual(Ly.checkResponse('lesson', '<html>Just a moment...</html>', 403, Cc, Crawl).reason, 'challenge');
  assert.strictEqual(Ly.checkResponse('lesson', '{"error":"Your account has been banned"}', 200, Cc, Crawl).banned, true);
});

test('Abruf-Lauf mit Chessly-Prüfung: Backoff bei 429, Abbruch bei unerwarteter Antwort, Endpunkt ChesslyLesson', async () => {
  const lessons = [{ id: 'l1', fetchable: true }, { id: 'l2', fetchable: true }, { id: 'l3', fetchable: true }];
  const antworten = { l1: [{ status: 429, text: '' }, { status: 200, text: JSON.stringify(drill) }], l2: [{ status: 200, text: '<html>nope</html>' }] };
  const sleeps = [], saved = [];
  const res = await Cc.runCrawl({
    variations: lessons, skipIds: new Set(['l3']), Crawl, endpoint: Ly.ENDPOINTS.lesson,
    check: (r) => Ly.checkResponse('lesson', r.text, r.status, Cc, Crawl, r.cfMitigated),
    fetchTraining: async (l) => antworten[l.id].shift(),
    toGame: (text) => Ly.lessonToGames(text, {}),
    pauseMs: () => 2600, sleep: async (ms) => { sleeps.push(ms); }, random: () => 0,
    save: async (g) => { saved.push(g.length); },
  });
  assert.strictEqual(res.total, 2);
  assert.strictEqual(res.fetched, 1);
  assert.deepStrictEqual(sleeps, [6000, 2600]);
  assert.strictEqual(res.unexpected.endpoint, 'ChesslyLesson');
  assert.strictEqual(res.unexpected.variationId, 'l2');
  assert.strictEqual(res.unexpected.reason, 'json');
  assert.deepStrictEqual(saved, [1]);
});

test('Musterpartie: eine Nebenlinie, die in einen Knoten der Hauptpartie mündet, schneidet sie nicht ab', () => {
  // 1.Nf3 Nf6 2.Nc3 d5; die Nebenlinie 1.Nc3 Nf6 hängt am selben Knoten „nach 2.Nc3" (der Graph kennt je Knoten einen Zug).
  const b = new Chess();
  const fen = ['Nf3', 'Nf6', 'Nc3', 'd5'].map((s) => { b.move(s); return b.fen(); });
  const n = new Chess();
  const neben = ['Nc3', 'Nf6'].map((s) => { n.move(s); return n.fen(); });
  const g = graph([
    ['0', null, null, START, ['a', 'x']],
    ['a', '0', 'Nf3', fen[0], ['b']], ['b', 'a', 'Nf6', fen[1], ['c']], ['c', 'b', 'Nc3', fen[2], ['d']], ['d', 'c', 'd5', fen[3], []],
    ['x', '0', 'Nc3', neben[0], ['y']], ['y', 'x', 'Nf6', neben[1], ['c']],
  ]);
  const pgn = Ly.lessonToGames(g, { model: true }).games[0].pgn;
  assert.match(pgn, /\n\n1\. Nf3 \(1\. Nc3 Nf6 2\. Nc3\) 1\.\.\. Nf6 2\. Nc3 d5 \*$/);
});

test('unvollständig gelesene Lektion: alle ihre Partien tragen [RepCheckPartial], sie ersetzt keine vollständige und wird nicht erneut geholt', () => {
  const halb = Ly.lessonToGames(verzweigt(), { courseName: 'K', pos: 1, Chess });
  assert.ok(halb.skipped > 0 && halb.games.length > 1);
  assert.ok(halb.games.every((g) => /^\[RepCheckPartial "\d+"\]$/m.test(g.pgn)));
  assert.doesNotMatch(Ly.lessonToGames(study, { Chess }).games[0].pgn, /RepCheckPartial/);
  const id = halb.lessonId;
  const gespeichert = halb.games.map((g) => g.pgn).join('\n\n');
  assert.ok(Ly.lessonIdsInPgn(gespeichert).has(id));
  assert.ok(!Ly.lessonIdsInPgn(gespeichert.replace(/(RepCheckPartial ")\d+/g, '$10')).has(id), 'ältere Fassung des Lesers: neu holen');
  const ganz = gespeichert.replace(/\[RepCheckPartial "\d+"\]\n/g, '');
  assert.doesNotMatch(Ly.mergeCoursePgn(ganz, [halb], [id]).pgn, /RepCheckPartial/);
  assert.match(Ly.mergeCoursePgn(gespeichert, [halb], [id]).pgn, /RepCheckPartial/);
  // Anderes Format (Nicht-Eröffnungskurse): das neue gilt auch unvollständig.
  assert.match(Ly.mergeCoursePgn(ganz.replace(/\[ChesslyLine/g, '[ChesslyFormat "1"]\n[ChesslyLine'), [halb], [id]).pgn, /RepCheckPartial/);
});
