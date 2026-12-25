'use strict';

// chessiverse.com (v1.76.0): Kurs-Id aus der Adresse, Kapitel aus der IndexedDB der Seite, Explorer-Baum → PGN.
// Die Formen der Einträge sind dem Mitschnitt vom 19.12.2026 nachgebaut (Kurs „The Wayward Countergambit",
// shortName waywardcounter, UUID 96dc17bd-…): Schlüssel, courseKeys, packId und manifest wie dort.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { Chess } = require('../extension/chess.min.js');
const L = require('../extension/lib/chessiverse-course.js');

const UUID = '96dc17bd-592f-4274-afa8-b024b48dc039';
const UID = '22WDQk5NLTMmr5No0Jzb46lj9pq1';
const PACK = '0b079fc3a21ad87605869e4648318a8f1586f937879df4887442044ed1f20e2c';
const KEYS = [UUID, 'waywardcounter'];
const KAPITEL1 = '[Event "Wayward Counter: Chapter 1"]\n [Date "2026.01.21"]\n [Result "*"]\n [StudyName "Wayward Counter"]\n { Welcome! } 1. e4 e5 2. Qh5 Nf6 (2... Nc6) *';
const KAPITEL2 = '[Event "Chapter 2"]\n [Result "*"]\n 1. e4 e5 2. Qh5 Nf6 3. Qxe5+ *';

function boot(pack, sourceVersion) {
  return { key: 'bootstrap:reader:1:' + UID + ':' + UUID + ':' + sourceVersion + '.1|abc', courseKeys: KEYS, packId: pack,
    data: { manifest: { courseId: UUID, sourceVersion: String(sourceVersion), packId: pack,
      chapters: [{ id: '0', title: 'Wayward Counter: Chapter 1' }, { id: '1', title: 'Chapter 2' }] } } };
}
const kapitel = (pack, n, text) => ({ key: 'chapter:' + UID + ':' + pack + ':' + n, courseKeys: KEYS, packId: pack, data: text });

test('Kurs-Id aus der Adresse: /courses/<shortName>/…', () => {
  assert.strictEqual(L.courseFromPath('/courses/waywardcounter/study'), 'waywardcounter');
  assert.strictEqual(L.courseFromPath('/courses/waywardcounter/overview'), 'waywardcounter');
  assert.strictEqual(L.courseFromPath('/courses/waywardcounter'), 'waywardcounter');
  assert.strictEqual(L.courseFromPath('/courses'), null);
  assert.strictEqual(L.courseFromPath('/courses/'), null);
  assert.strictEqual(L.courseFromPath('/play/waywardcounter'), null);
  assert.strictEqual(L.courseFromPath('/courses/../x'), null);
  assert.strictEqual(L.courseFromPath(undefined), null);
});

test('Kapitel aus der IndexedDB: nur dieser Kurs, Reihenfolge nach Kapitelnummer, Kopfzeilen gerade gezogen', () => {
  const fremd = { key: 'chapter:' + UID + ':ffff:0', courseKeys: ['andere-uuid', 'anderer'], packId: 'ffff', data: '[Event "x"] 1. d4 *' };
  const r = L.pickChapters([kapitel(PACK, 1, KAPITEL2), fremd, boot(PACK, 9), kapitel(PACK, 0, KAPITEL1),
    { key: 'parsed:2:' + UID, courseKeys: KEYS, data: { schema: 2 } }], 'waywardcounter');
  assert.strictEqual(r.chapters.length, 2);
  assert.ok(r.chapters[0].startsWith('[Event "Wayward Counter: Chapter 1"]\n[Date "2026.01.21"]'));
  assert.ok(r.chapters[0].includes('{ Welcome! }'), 'Kommentare bleiben');
  assert.ok(r.chapters[1].startsWith('[Event "Chapter 2"]\n[Result'));
  assert.strictEqual(r.courseUuid, UUID);
  assert.deepStrictEqual(r.titles, ['Wayward Counter: Chapter 1', 'Chapter 2']);
  const pgn = L.joinChapters(r.chapters);
  assert.strictEqual((pgn.match(/^\[Event /gm) || []).length, 2);
  assert.strictEqual(L.pgnHeader(pgn, 'StudyName'), 'Wayward Counter');
});

test('mehrere Stände eines Kurses: der des neuesten Bootstrap-Eintrags gewinnt', () => {
  const alt = 'a'.repeat(64);
  const r = L.pickChapters([kapitel(alt, 0, '[Event "alt"] 1. e4 *'), kapitel(alt, 1, '[Event "alt2"] 1. d4 *'),
    boot(alt, 8), boot(PACK, 9), kapitel(PACK, 0, KAPITEL1)], 'waywardcounter');
  assert.strictEqual(r.chapters.length, 1);
  assert.ok(r.chapters[0].includes('Wayward'));
});

test('unvollständig geladen: fehlende Kapitel werden gezählt, die Titel folgen der Kapitelnummer', () => {
  const b = boot(PACK, 9);
  b.data.manifest.chapters.push({ id: '2', title: 'Chapter 3' });
  const r = L.pickChapters([b, kapitel(PACK, 0, KAPITEL1), kapitel(PACK, 2, KAPITEL2)], 'waywardcounter');
  assert.deepStrictEqual([r.total, r.missing], [3, 1]);
  assert.deepStrictEqual(r.titles, ['Wayward Counter: Chapter 1', 'Chapter 3']);
  const voll = L.pickChapters([b, kapitel(PACK, 0, KAPITEL1), kapitel(PACK, 1, ' '), kapitel(PACK, 2, KAPITEL2)], 'waywardcounter');
  assert.deepStrictEqual([voll.total, voll.missing, voll.chapters.length], [3, 0, 2], 'geladen, aber leer: fehlt nicht');
});

test('Vollständigkeit unbekannt (missing null): Stand ohne Manifest oder ein neuerer angekündigt; sonst zählt das Manifest des gelesenen Stands', () => {
  const ALT = 'a'.repeat(64);
  const zahlen = (...e) => { const r = L.pickChapters(e, 'waywardcounter'); return [r.packId, r.total, r.missing]; };
  assert.deepStrictEqual(zahlen(kapitel(PACK, 0, KAPITEL1)), [PACK, 1, null], 'gar kein Manifest');
  assert.deepStrictEqual(zahlen(boot(PACK, 9), kapitel(ALT, 0, KAPITEL1)), [ALT, 1, null], 'nur das Manifest eines anderen Stands');
  assert.deepStrictEqual(zahlen(boot(PACK, 9), boot(ALT, 8), kapitel(ALT, 0, KAPITEL1)), [ALT, 2, 1], 'eigenes Manifest: eines fehlt');
  assert.deepStrictEqual(zahlen(boot(PACK, 9), boot(ALT, 8), kapitel(ALT, 0, KAPITEL1), kapitel(ALT, 1, KAPITEL2)), [ALT, 2, null], 'ganz geladen, aber veraltet');
  assert.deepStrictEqual(zahlen(boot(PACK, 9), kapitel(PACK, 0, KAPITEL1), kapitel(PACK, 1, KAPITEL2)), [PACK, 2, 0]);
});

test('losesContent: Kapitel, Musterpartien oder Kommentare, die der neue Stand nicht hat', () => {
  const g = (black, zuege) => '[Event "K"]\n[White "x"]\n[Black "' + black + '"]\n\n' + zuege + ' *';
  const pgn = (...gs) => gs.join('\n\n') + '\n';
  const voll = pgn(g('A', '1. e4 { gut }'), g('B', '1. d4'), g('Model Games', '{ Intro } 1. c4'));
  const verliert = (neu, o) => L.losesContent(voll, Object.assign({ pgn: neu, missing: 0, comments: true }, o));
  assert.strictEqual(L.losesContent('', { pgn: '', missing: 2, comments: false }), false, 'noch nichts gespeichert');
  assert.strictEqual(verliert(voll), false);
  assert.strictEqual(verliert(pgn(g('A', '1. e4'), g('Model Games', '1. c4')), { missing: 1 }), true, 'Kapitel fehlt');
  assert.strictEqual(verliert(pgn(g('A', '1. e4'), g('Model Games', '1. c4')), { missing: null }), true, 'vielleicht fehlt eines');
  assert.strictEqual(verliert(pgn(g('Neu', '1. e4'), g('Model Games', '1. c4'))), false, 'vollständig geladen: der Kurs wurde umgebaut');
  assert.strictEqual(verliert(pgn(g('A', '1. e4'), g('B', '1. d4'))), true, 'Musterpartien fehlen');
  assert.strictEqual(verliert(voll, { comments: false }), true, 'Quelle ohne Kommentare');
  assert.strictEqual(L.losesContent(pgn(g('A', '1. e4'), g('Model Games', '{ Intro } 1. c4')), { pgn: voll, missing: 0, comments: false }), false);
});

test('ohne Bootstrap: der Stand mit den meisten Kapiteln', () => {
  const r = L.pickChapters([kapitel('b', 0, '[Event "b"] 1. e4 *'), kapitel(PACK, 0, KAPITEL1), kapitel(PACK, 1, KAPITEL2)], 'waywardcounter');
  assert.strictEqual(r.chapters.length, 2);
  assert.strictEqual(r.courseUuid, UUID, 'UUID aus courseKeys');
});

test('nichts da (Kurs nie im Lesemodus geöffnet, anderer Kurs, leere Kapitel) → null', () => {
  assert.strictEqual(L.pickChapters([], 'waywardcounter'), null);
  assert.strictEqual(L.pickChapters([boot(PACK, 9)], 'waywardcounter'), null);
  assert.strictEqual(L.pickChapters([kapitel(PACK, 0, KAPITEL1)], 'anderer'), null);
  assert.strictEqual(L.pickChapters([kapitel(PACK, 0, '   ')], 'waywardcounter'), null);
  assert.strictEqual(L.pickChapters(null, 'waywardcounter'), null);
});

// Explorer-Antwort wie im Mitschnitt: nodes = [Eltern, Stellung, Zug, ?, Kapitel]; das erste Kind ist die Hauptlinie.
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
function explorer(nodes, uciMoves, games) {
  return { shortName: 'waywardcounter', title: 'The Wayward Countergambit', courseId: UUID, positions: [START.split(' ').slice(0, 4).join(' ')],
    uciMoves, games: games || [{ id: '0', title: 'Wayward Counter: Chapter 1', rootFen: START }], nodes };
}

test('Explorer-Baum → PGN: Hauptlinie, Variante mit Zugnummer, Fortsetzung nach der Variante', () => {
  const data = explorer([
    [-1, 0, -1, -1, 0], [0, 1, 0, 0, 0], [1, 2, 1, 1, 0], [2, 3, 2, 2, 0],
    [3, 4, 3, 3, 0],    // 2... Nf6 (Hauptlinie)
    [3, 5, 4, 4, 0],    // 2... Nc6 (Variante)
    [4, 6, 5, 5, 0],    // 3. Qxe5+
    [5, 7, 6, 6, 0],    // in der Variante: 3. Bc4
  ], ['e2e4', 'e7e5', 'd1h5', 'g8f6', 'b8c6', 'h5e5', 'f1c4']);
  const r = L.explorerToPgn(data, Chess, { site: 'https://chessiverse.com/courses/waywardcounter' });
  assert.strictEqual(r.games, 1);
  assert.strictEqual(r.moves, 7);
  assert.strictEqual(r.skipped, 0);
  assert.strictEqual(r.pgn, '[Event "Wayward Counter: Chapter 1"]\n[Site "https://chessiverse.com/courses/waywardcounter"]\n[Result "*"]\n\n'
    + '1. e4 e5 2. Qh5 Nf6 (2... Nc6 3. Bc4) 3. Qxe5+ *\n');
});

test('Variante auf einem weißen Zug, danach Schwarz mit „…"-Nummer', () => {
  const data = explorer([[-1, 0, -1, -1, 0], [0, 1, 0, 0, 0], [0, 2, 1, 1, 0], [1, 3, 2, 2, 0]], ['e2e4', 'd2d4', 'e7e5']);
  assert.match(L.explorerToPgn(data, Chess).pgn, /\n1\. e4 \(1\. d4\) 1\.\.\. e5 \*\n$/);
});

test('Kapitel mit eigener Startstellung (Schwarz am Zug) bekommt SetUp/FEN und „1..."', () => {
  const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const data = explorer([[-1, 0, -1, -1, 0], [0, 1, 0, 0, 0]], ['e7e5'], [{ id: '0', title: 'Kapitel', rootFen: fen }]);
  const pgn = L.explorerToPgn(data, Chess).pgn;
  assert.ok(pgn.includes('[SetUp "1"]\n[FEN "' + fen + '"]'));
  assert.match(pgn, /\n1\.\.\. e5 \*\n$/);
});

test('FEN ohne Zugzähler (wie positions[]) wird ergänzt', () => {
  assert.strictEqual(L.fullFen('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -'), START);
  assert.strictEqual(L.fullFen(''), START);
});

test('Rochade als König-auf-Turm (e1h1) wird gespielt', () => {
  const fen = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
  const data = explorer([[-1, 0, -1, -1, 0], [0, 1, 0, 0, 0], [1, 2, 1, 1, 0]], ['e1h1', 'e8c8'], [{ title: 'R', rootFen: fen }]);
  assert.match(L.explorerToPgn(data, Chess).pgn, /1\. O-O O-O-O \*/);
});

test('ein unspielbarer Zug beendet nur seinen Zweig und wird gezählt', () => {
  const data = explorer([[-1, 0, -1, -1, 0], [0, 1, 0, 0, 0], [1, 2, 1, 1, 0], [2, 3, 2, 2, 0], [1, 4, 3, 3, 0]],
    ['e2e4', 'e7e5', 'a1a8', 'c7c5']);
  const r = L.explorerToPgn(data, Chess);
  assert.strictEqual(r.skipped, 1);
  assert.match(r.pgn, /1\. e4 e5 \(1\.\.\. c5\) \*/);
});

test('mehrere Kapitel = mehrere Partien, Anführungszeichen im Titel maskiert', () => {
  const data = explorer([[-1, 0, -1, -1, 0], [0, 1, 0, 0, 0], [-1, 0, -1, -1, 1], [2, 1, 1, 1, 1]], ['e2e4', 'd2d4'],
    [{ title: 'Eins', rootFen: START }, { title: 'Der "Zwei"', rootFen: START }]);
  const r = L.explorerToPgn(data, Chess);
  assert.strictEqual(r.games, 2);
  assert.ok(r.pgn.includes('[Event "Der \\"Zwei\\""]'));
  assert.strictEqual(L.pgnHeader(r.pgn.split('\n\n[')[1] ? '[' + r.pgn.split('\n\n[')[1] : '', 'Event'), 'Der "Zwei"');
});

test('leere oder kaputte Antwort → leeres PGN', () => {
  assert.strictEqual(L.explorerToPgn(null, Chess).pgn, '');
  assert.strictEqual(L.explorerToPgn({ nodes: [] }, Chess).pgn, '');
  assert.strictEqual(L.explorerToPgn(explorer([[-1, 0, -1, -1, 0]], []), undefined).pgn, '');
});

test('Manifest: chessiverse-Welt lädt chess.js, i18n, RookHub-Client und die Lib VOR dem Content-Script', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extension', 'manifest.json'), 'utf8'));
  const e = manifest.content_scripts.find((cs) => cs.js.includes('chessiverse-activity.js'));
  assert.ok(e, 'kein Eintrag für chessiverse-activity.js');
  assert.ok(!e.world || e.world === 'ISOLATED', 'isolierte Welt (chrome.runtime für RookHub)');
  assert.deepStrictEqual(e.matches.slice().sort(), ['https://chessiverse.com/*', 'https://www.chessiverse.com/*']);
  const i = (f) => e.js.indexOf(f);
  for (const f of ['chess.min.js', 'lib/i18n.js', 'lib/rookhub-client.js', 'lib/chessiverse-course.js']) {
    assert.ok(i(f) >= 0 && i(f) < i('chessiverse-activity.js'), f);
  }
});

test('das Content-Script legt in den Datenbanken der Seite nichts an und schreibt nicht zu chessiverse', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'extension', 'chessiverse-activity.js'), 'utf8');
  assert.match(src, /onupgradeneeded = \(\) => \{ try \{ req\.transaction\.abort\(\)/, 'Anlegen wird abgebrochen');
  assert.doesNotMatch(src, /'readwrite'/);
  assert.doesNotMatch(src, /method:\s*'(POST|PUT|DELETE|PATCH)'[^\n]*chessiverse/i);
  // Der einzige Abruf bei chessiverse ist apiGet (fetch ohne Methode = GET); der verschleierte content-Endpunkt bleibt unberührt.
  assert.strictEqual((src.match(/\bfetch\(/g) || []).length, 1);
  assert.doesNotMatch(src, /\/content\?/);
});

// ---- v1.78.0: Kapitel → einzelne Linien, Musterpartien ----
// Anlass: der Import vom 19.12.2026 lag in RookHub als EINE Linie (Prod-Repertoire „The Wayward Countergambit", 1 Linie,
// 1588 Stellungen) — chessiverse liefert je Kapitel eine Partie mit allen Varianten, RookHub zählt Partien als Linien.

test('Kapitel mit Varianten → eine Partie je Linie in Chessable-Form (White = Linie, Black = Kapitel)', () => {
  const pgn = '[Event "Kap"]\n[Annotator "jt"]\n\n{ Intro } 1. e4 e5 2. Qh5 Nf6 { Falle } 3. Qxe5+ (3. Qf3 { selten } 3... d5 4. exd5?? $14) 3... Be7 *';
  const r = L.chaptersToLines(pgn, { Chess, courseName: 'The Wayward Countergambit', site: 'https://chessiverse.com/courses/waywardcounter', titles: ['Wayward Counter: Chapter 1'] });
  assert.strictEqual(r.lines, 2);
  assert.strictEqual(r.chapters, 1);
  assert.strictEqual(r.pgn, [
    '[Event "The Wayward Countergambit"]', '[Site "https://chessiverse.com/courses/waywardcounter"]', '[Round "1.1"]',
    '[White "Main line"]', '[Black "Wayward Counter: Chapter 1"]', '[Result "*"]', '[Annotator "jt"]', '',
    '{ Intro } 1. e4 e5 2. Qh5 Nf6 { Falle } 3. Qxe5+ Be7 *', '',
    '[Event "The Wayward Countergambit"]', '[Site "https://chessiverse.com/courses/waywardcounter"]', '[Round "1.2"]',
    '[White "3. Qf3"]', '[Black "Wayward Counter: Chapter 1"]', '[Result "*"]', '[Annotator "jt"]', '',
    '1. e4 e5 2. Qh5 Nf6 { Falle } 3. Qf3 { selten } 3... d5 4. exd5 $4 $14 *', '',
  ].join('\n'));
  // jede Linie ist ein ladbares PGN ohne Varianten
  for (const g of r.pgn.trim().split(/\n\n(?=\[Event)/)) {
    assert.doesNotMatch(g, /\(/);
    const b = new Chess();
    assert.ok(b.load_pgn ? b.load_pgn(g) : b.loadPgn(g), g);
  }
});

test('gleiche Züge an derselben Stelle ergeben keine doppelte Linie; Kommentare beider Stellen bleiben', () => {
  const pgn = '[Event "K"]\n\n1. e4 { A } e5 (1... e5 { B } 2. Nf3) (1... c5) 2. Nf3 *';
  const r = L.chaptersToLines(pgn, { Chess });
  assert.strictEqual(r.lines, 2, 'e4 e5 Nf3 und e4 c5');
  assert.match(r.pgn, /1\. e4 \{ A \} 1\.\.\. e5 \{ B \} 2\. Nf3 \*/);
  assert.match(r.pgn, /\[White "1\.\.\. c5"\][\s\S]*1\. e4 \{ A \} 1\.\.\. c5 \*/);
});

test('Zugumstellung: dieselbe Stellung über zwei Zugfolgen = zwei Linien, keine Schleife', () => {
  const r = L.chaptersToLines('[Event "K"]\n\n1. e4 e5 2. Nf3 Nc6 (2... d6 3. d4) 3. d4 (3. Nc3 d6 4. d4) *', { Chess });
  assert.strictEqual(r.lines, 3);
  assert.deepStrictEqual(r.pgn.match(/\[White "[^"]*"\]/g), ['[White "Main line"]', '[White "3. Nc3"]', '[White "2... d6"]']);
});

test('doppelte Linien über Kapitel hinweg nur einmal; Kapitel ohne Züge bleibt als Einleitung', () => {
  const r = L.chaptersToLines('[Event "Eins"]\n\n1. d4 d5 *\n\n[Event "Zwei"]\n\n1. d4 d5 (1... Nf6) *\n\n[Event "Drei"]\n\n{ Nur Text } *', { Chess });
  assert.strictEqual(r.lines, 3);
  assert.match(r.pgn, /\[Round "2\.1"\]\n\[White "1\.\.\. Nf6"\]\n\[Black "Zwei"\]/);
  assert.match(r.pgn, /\[Black "Drei"\][\s\S]*\{ Nur Text \} \*/);
});

test('unspielbarer Zug fällt mit seinem Zweig heraus; eigene Startstellung bleibt als SetUp/FEN', () => {
  const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const r = L.chaptersToLines('[Event "K"]\n[SetUp "1"]\n[FEN "' + fen + '"]\n\n1... e5 (1... Ke3 2. d4) 2.Nf3 *', { Chess });
  assert.strictEqual(r.lines, 1);
  assert.strictEqual(r.skipped, 2);
  assert.ok(r.pgn.includes('[SetUp "1"]\n[FEN "' + fen + '"]'));
  assert.match(r.pgn, /\n1\.\.\. e5 2\. Nf3 \*\n$/);
});

test('echter Kurs (Zugbaum aus dem Explorer-Mitschnitt): 197 Linien wie im Manifest (lineCount), alle legal, Namen eindeutig', () => {
  const pgn = fs.readFileSync(path.join(__dirname, 'fixtures', 'chessiverse', 'wayward-explorer.pgn'), 'utf8');
  const r = L.chaptersToLines(pgn, { Chess, courseName: 'The Wayward Countergambit', titles: ['Wayward Counter: Chapter 1'] });
  assert.strictEqual(r.lines, 197);
  assert.strictEqual(r.skipped, 0);
  const games = L.parsePgnTree(r.pgn);
  assert.strictEqual(games.length, 197);
  assert.strictEqual(new Set(games.map((g) => g.headers.White)).size, 197);
  const folgen = new Set();
  for (const g of games) {
    assert.strictEqual(g.headers.Black, 'Wayward Counter: Chapter 1');
    const b = new Chess();
    const zuege = [];
    for (let n = g.root; n.children.length;) { assert.strictEqual(n.children.length, 1, 'keine Varianten mehr'); n = n.children[0]; assert.ok(b.move(n.san), n.san); zuege.push(n.san); }
    folgen.add(zuege.join(' '));
  }
  assert.strictEqual(folgen.size, 197, 'keine doppelte Linie');
  // jede Linie endet an einem Blatt des Ausgangsbaums: keine ist Anfang einer anderen
  const liste = [...folgen];
  assert.ok(!liste.some((a) => liste.some((b) => b !== a && b.startsWith(a + ' '))));
});

// ---- Große, dicht kommentierte Kurse: sparsame Form ----
// Anlass (12/2026): ein Kurs mit rund 2 MB PGN lag nach dem Zerlegen über RookHubs Grenze von 32 MB, weil jede Linie die
// Kommentare aller gemeinsamen Anfangszüge wiederholt.

// Kommentierter Variantenbaum aus legalen Zügen: `stamm` gemeinsame Halbzüge, danach verzweigt sich jeder Zug `breite`-fach.
// Jeder Kommentar ist eindeutig (K<n>) und mit Umlauten gefüllt.
function kommentierterBaum({ stamm, tiefe, breite, zeichen }) {
  const b = new Chess();
  const kommentare = [];
  const komm = () => { const c = ('K' + kommentare.length + ' Erklärung – ').padEnd(zeichen, 'wörter und '); kommentare.push(c.trim()); return '{ ' + c + ' }'; };
  const nr = () => { const f = b.fen().split(' '); return f[5] + (f[1] === 'w' ? '. ' : '... '); };
  const zuege = (n) => { const m = b.moves().filter((x) => !/[#=]/.test(x)); return m.filter((_, i) => i % Math.max(1, Math.floor(m.length / n)) === 0).slice(0, n); };
  const ab = (ply) => {
    if (ply === stamm + tiefe) return '';
    const kandidaten = zuege(ply < stamm ? 1 : breite);
    const kopf = nr();
    const teile = kandidaten.map((san, i) => {
      const text = kopf + san + (i ? ' $2 ' : ' $1 ') + komm();
      b.move(san);
      const rest = ab(ply + 1);
      b.undo();
      return { text, rest };
    });
    return teile[0].text + teile.slice(1).map((x) => ' (' + (x.text + ' ' + x.rest).trim() + ')').join('') + ' ' + teile[0].rest;
  };
  return { pgn: '[Event "Groß"]\n\n{ Einleitung } ' + ab(0) + ' *\n', kommentare };
}
const ohneKommentare = (pgn) => pgn.replace(/\{[^}]*\}/g, ' ').replace(/\d+\.\.\./g, ' ').replace(/[ \t]+/g, ' ').replace(/\n /g, '\n');
const bytes = (x) => Buffer.byteLength(x, 'utf8');
const zuegeVon = (pgn) => L.parsePgnTree(pgn).map((g) => { const z = []; for (let n = g.root; n.children.length;) { n = n.children[0]; z.push(n.san + n.nags.join(',')); } return z.join(' '); });

test('sparsame Form: jeder Kommentar genau einmal, Züge/NAGs/Linien/Kopfzeilen wie in der vollen Form, wieder einlesbar', () => {
  const { pgn, kommentare } = kommentierterBaum({ stamm: 6, tiefe: 4, breite: 3, zeichen: 120 });
  const voll = L.chaptersToLines(pgn, { Chess, maxFullBytes: Infinity });
  const spar = L.chaptersToLines(pgn, { Chess, maxFullBytes: 0 });
  assert.strictEqual(voll.sparse, false);
  assert.strictEqual(spar.sparse, true);
  assert.strictEqual(voll.lines, 81);
  assert.strictEqual(spar.lines, voll.lines);
  assert.strictEqual(spar.skipped, 0);
  for (const c of ['Einleitung', ...kommentare]) assert.strictEqual(spar.pgn.split('{ ' + c + ' }').length - 1, 1, c.slice(0, 20));
  assert.strictEqual(ohneKommentare(spar.pgn), ohneKommentare(voll.pgn));
  assert.deepStrictEqual(zuegeVon(spar.pgn), zuegeVon(voll.pgn));
  for (const g of spar.pgn.trim().split(/\n\n(?=\[Event)/)) {
    const b = new Chess();
    assert.ok(b.load_pgn(g), g.slice(0, 200));
    assert.strictEqual(b.history().length, 10);
  }
});

test('sparsame Form: nach einem weggelassenen Kommentar keine „1..."-Nummer, nach einem ausgegebenen schon', () => {
  const r = L.chaptersToLines('[Event "K"]\n\n1. e4 { A } e5 $1 { B } 2. Nf3 ({ vor } 2. Nc3 { C } 2... Nf6) 2... Nc6 *', { Chess, maxFullBytes: 0 });
  const zug = r.pgn.split('\n').filter((z) => /^1\./.test(z));
  assert.deepStrictEqual(zug, ['1. e4 { A } 1... e5 $1 { B } 2. Nf3 Nc6 *', '1. e4 e5 $1 { vor } 2. Nc3 { C } 2... Nf6 *']);
});

test('sparsame Form: Kommentare übersprungener (doppelter) Linien und Kapitel gehen nicht verloren', () => {
  const pgn = '[Event "Eins"]\n\n{ I1 } 1. d4 { A } d5 { B } *\n\n[Event "Zwei"]\n\n{ I2 } 1. d4 { C } d5 { D } (1... Nf6 { E }) *'
    + '\n\n[Event "Drei"]\n\n{ I3 } 1. d4 d5 { F } *';
  const voll = L.chaptersToLines(pgn, { Chess });
  const spar = L.chaptersToLines(pgn, { Chess, maxFullBytes: 0 });
  assert.strictEqual(voll.lines, 2);
  assert.strictEqual(spar.lines, 2);
  for (const c of ['I1', 'I2', 'I3', 'A', 'B', 'C', 'D', 'E', 'F']) assert.strictEqual(spar.pgn.split('{ ' + c + ' }').length - 1, 1, c);
  assert.match(spar.pgn, /\{ I1 \} \{ I3 \} 1\. d4 \{ A \} 1\.\.\. d5 \{ B \} \{ D \} \{ F \} \*/);
  assert.deepStrictEqual(zuegeVon(spar.pgn), zuegeVon(voll.pgn));
});

test('Schwelle: genau erreicht = unverändert, ein Byte darüber = sparsam (UTF-8, nicht Zeichen)', () => {
  const pgn = '[Event "K"]\n\n1. e4 { Größe – 😀 } e5 (1... c5) (1... e6) *';
  const voll = L.chaptersToLines(pgn, { Chess, maxFullBytes: Infinity }).pgn;
  assert.ok(bytes(voll) > voll.length);
  const genau = L.chaptersToLines(pgn, { Chess, maxFullBytes: bytes(voll) });
  assert.strictEqual(genau.sparse, false);
  assert.strictEqual(genau.pgn, voll);
  assert.strictEqual(L.chaptersToLines(pgn, { Chess, maxFullBytes: bytes(voll) - 1 }).sparse, true);
  assert.strictEqual(L.MAX_FULL_BYTES, 8 * 1024 * 1024);
});

test('Kurs mit rund 2 MB: volle Form über 32 MB, mit der Standard-Schwelle nahe der Ausgangsgröße', () => {
  const { pgn, kommentare } = kommentierterBaum({ stamm: 24, tiefe: 6, breite: 3, zeichen: 1700 });
  const spar = L.chaptersToLines(pgn, { Chess });
  assert.ok(bytes(pgn) > 1.8e6 && bytes(pgn) < 2.3e6, 'Ausgang ' + bytes(pgn));
  assert.strictEqual(spar.sparse, true);
  assert.strictEqual(spar.lines, 729);
  assert.ok(bytes(spar.pgn) < 1.5 * bytes(pgn), 'sparsam ' + bytes(spar.pgn));
  assert.ok(kommentare.every((c) => spar.pgn.includes(c)));
  const voll = L.chaptersToLines(pgn, { Chess, maxFullBytes: Infinity });
  assert.ok(bytes(voll.pgn) > 32 * 1024 * 1024, 'voll ' + bytes(voll.pgn));
});

// Objektgraph wie im Eintrag parsed:2:…:model der Seite (Mitschnitt 19.12.2026, Musterpartie 3 von „The Wayward Countergambit").
function serialisiere(wert) {
  const entries = [];
  const seen = new Map();
  const ref = (v) => {
    if (v === undefined) return { undefined: true };
    if (v === null || typeof v !== 'object') return v;
    if (seen.has(v)) return { ref: seen.get(v) };
    const i = entries.length;
    seen.set(v, i);
    if (v instanceof Map) { entries.push({ kind: 'map', values: [] }); entries[i].values = [...v].map(([k, x]) => [k, ref(x)]); }
    else if (Array.isArray(v)) { entries.push({ kind: 'array', values: [] }); entries[i].values = v.map(ref); }
    else { entries.push({ kind: 'object', values: [] }); entries[i].values = Object.entries(v).map(([k, x]) => [k, ref(x)]); }
    return { ref: i };
  };
  const root = ref(wert);
  return JSON.stringify({ root, entries });
}
function musterpartie(id, kopf, ucis, sans, kommentare) {
  const tree = { children: [] };
  let cur = tree;
  sans.forEach((san, i) => {
    const n = { data: { san, startingComments: [], comments: (kommentare || {})[i], uci: ucis[i], fen: 'x', uid: i, type: ['main'], ply: i + 1, depth: 0, folded: false, variationStart: false, parents: [] }, children: [] };
    cur.children.push(n); cur = n;
  });
  return { headerData: new Map(Object.entries(kopf)), rootComments: ['***MODEL GAME ' + id + '***'], rootFen: START, fens: [], courseTree: tree, courseQueue: [], uidToNode: {}, gameReferences: undefined, commentIdentity: { rootFen: START, gameKey: 'x' }, legacyModelId: String(id) };
}
const MP3_KOPF = { Event: 'rated rapid game', Site: 'https://lichess.org/OBJbX7uR', Date: '2021.11.13', Round: '-', White: 'Jelek', Black: 'Awesome41214008', Result: '0-1', GameId: 'OBJbX7uR', WhiteElo: '2127', BlackElo: '2276', Variant: 'Standard', TimeControl: '600+0', ECO: 'C20', Opening: "King's Pawn Game: Wayward Queen Attack, Kiddie Countergambit", Termination: 'Normal' };
const MP3_SAN = ['e4', 'e5', 'Qh5', 'Nf6', 'Qxe5+', 'Be7', 'Bc4', 'O-O', 'd3', 'Re8', 'Qg3', 'd5', 'exd5', 'Bd6+'];
const MP3_UCI = ['e2e4', 'e7e5', 'd1h5', 'g8f6', 'h5e5', 'f8e7', 'f1c4', 'e8g8', 'd2d3', 'f8e8', 'e5g3', 'd7d5', 'e4d5', 'e7d6'];
const modelEintrag = (pack, games) => ({ key: 'parsed:2:' + UID + ':' + UUID + ':aa:bb:model', courseKeys: KEYS, packId: pack, data: { schema: 1, checksum: 'c', serialized: serialisiere(games) } });

test('Objektgraph der Seite wird gelesen (array/object/map, Verweise, undefined, Zyklen)', () => {
  const a = { name: 'a' }; a.selbst = a;
  const v = L.decodeSerialized(serialisiere([a, new Map([['k', 1]]), undefined, 'x']));
  assert.strictEqual(v[0].name, 'a');
  assert.strictEqual(v[0].selbst, v[0]);
  assert.deepStrictEqual(v[1], { k: 1 });
  assert.strictEqual(v[2], undefined);
  assert.strictEqual(L.decodeSerialized('kein json'), null);
  assert.strictEqual(L.decodeSerialized({ root: { ref: 0 } }), null);
});

test('Musterpartien → eigenes Kapitel „Model Games", echte Spieler/Elo/Ergebnis als Kopfzeilen und Einleitung', () => {
  const mp = musterpartie(3, MP3_KOPF, MP3_UCI, MP3_SAN, { 13: ['Weiß gibt auf.'] });
  const models = L.pickModelGames([kapitel(PACK, 0, KAPITEL1), boot(PACK, 9), modelEintrag(PACK, [mp])], 'waywardcounter', PACK);
  assert.strictEqual(models.length, 1);
  assert.strictEqual(models[0].headers.White, 'Jelek');
  assert.deepStrictEqual(models[0].comments, [], 'die Überschrift ***MODEL GAME 3*** fällt weg');
  const r = L.modelGamesToPgn(models, { Chess, courseName: 'The Wayward Countergambit', round: 2 });
  assert.strictEqual(r.games, 1);
  assert.strictEqual(r.skipped, 0);
  assert.strictEqual(r.pgn, [
    '[Event "The Wayward Countergambit"]', '[Site "https://lichess.org/OBJbX7uR"]', '[Date "2021.11.13"]', '[Round "2.1"]',
    '[White "Model Game 3: Jelek – Awesome41214008"]', '[Black "Model Games"]', '[Result "0-1"]',
    '[ModelWhite "Jelek"]', '[ModelBlack "Awesome41214008"]', '[ModelWhiteElo "2127"]', '[ModelBlackElo "2276"]',
    '[ECO "C20"]', '[Opening "King\'s Pawn Game: Wayward Queen Attack, Kiddie Countergambit"]', '[TimeControl "600+0"]', '',
    '{ Jelek (2127) – Awesome41214008 (2276), 0-1 · rated rapid game, 2021.11.13 · https://lichess.org/OBJbX7uR } '
      + '1. e4 e5 2. Qh5 Nf6 3. Qxe5+ Be7 4. Bc4 O-O 5. d3 Re8 6. Qg3 d5 7. exd5 Bd6+ { Weiß gibt auf. } 0-1', '',
  ].join('\n'));
});

test('Musterpartien: fremder Kurs, fehlender Eintrag oder kaputter Graph → keine; Varianten bleiben in der Partie', () => {
  const mp = musterpartie(1, { White: 'A', Black: 'B', Result: '*' }, ['e2e4', 'e7e5'], ['e4', 'e5']);
  mp.courseTree.children[0].children.push({ data: { san: 'c5', comments: ['Sizilianisch'] }, children: [] });
  assert.deepStrictEqual(L.pickModelGames([modelEintrag(PACK, [mp])], 'anderer', PACK), []);
  assert.deepStrictEqual(L.pickModelGames([kapitel(PACK, 0, KAPITEL1)], 'waywardcounter', PACK), []);
  assert.deepStrictEqual(L.pickModelGames([{ key: 'parsed:2:x:model', courseKeys: KEYS, data: { serialized: '{' } }], 'waywardcounter'), []);
  const r = L.modelGamesToPgn(L.pickModelGames([modelEintrag('alt', [mp])], 'waywardcounter', PACK), { Chess });
  assert.match(r.pgn, /1\. e4 e5 \(1\.\.\. c5 \{ Sizilianisch \}\) \*\n$/);
});

test('Content-Script: Linien statt Kapitel, Musterpartien dahinter, Meldung nennt Linien', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'extension', 'chessiverse-activity.js'), 'utf8');
  assert.match(src, /Lib\.chaptersToLines\(kapitelPgn/);
  assert.match(src, /Lib\.modelGamesToPgn\(Lib\.pickModelGames\(entries, shortName, pack\)/);
  assert.match(src, /count: lines\.lines/);
  const i18n = require('../extension/lib/i18n.js');
  const T = i18n.rcTranslate;
  assert.match(T('de', 'cvImport.doneCreated', { name: 'X', count: 197, source: 'mit Kommentaren' }), /197 Linien/);
  assert.match(T('de', 'cvImport.models', { count: 3 }), /3 Musterpartien/);
});
