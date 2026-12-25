// chessiverse.com: Kurs-Id aus der Adresse, Klartext-PGN aus dem Website-Speicher, Zugbaum des Explorer-Endpunkts → PGN.
// Reine Helfer (Node-getestet, test/chessiverse-course.test.js); das Content-Script chessiverse-activity.js liest die
// Daten und schickt das PGN an RookHub (POST /api/extension/course-import).
//
// Woher die Daten kommen (Mitschnitt 19.12.2026):
// - Die Seite entschlüsselt den Kursinhalt selbst und legt ihn in der IndexedDB `chessiverse-course-content`
//   (Store `content`, keyPath `key`) ab: `chapter:<uid>:<packId>:<n>` trägt in `data` das VOLLSTÄNDIGE PGN eines
//   Kapitels mit Kommentaren und Varianten, `bootstrap:reader:…` in `data.manifest` die Kapitelliste und die
//   `packId` des aktuellen Stands; jeder Eintrag nennt in `courseKeys` [UUID, shortName] seines Kurses. Befüllt wird
//   sie erst, wenn der Nutzer den Kurs einmal im Lesemodus („Study") geöffnet hat.
// - Sonst: GET /users/<uid>/courses/<UUID>/explorer?library=main liefert den Zugbaum im Klartext — `positions[]`
//   (FEN ohne Zugzähler), `uciMoves[]`, `nodes[]` = [Elternknoten, Stellung, Zug, ?, Kapitel] (Eltern stehen immer
//   VOR ihren Kindern, das erste Kind ist die Hauptlinie), `games[]` = Kapitel mit `title` und `rootFen`. Ohne
//   Kommentare.
// - Den verschleierten `content`-Endpunkt entschlüsselt RepCheck bewusst NICHT.

(function (root) {
  'use strict';

  const COURSE_PATH_RE = /^\/courses\/([A-Za-z0-9][A-Za-z0-9_-]{0,99})(?:\/|$)/;
  const MODEL_CHAPTER = 'Model Games';   // Kapitel der Musterpartien, wie der Reiter der Seite
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  /** shortName des Kurses aus dem Pfad (`/courses/waywardcounter/study` → `waywardcounter`), sonst null. */
  function courseFromPath(pathname) {
    const m = COURSE_PATH_RE.exec(String(pathname || ''));
    return m ? m[1] : null;
  }

  function chapterIndex(key) {
    const m = /:(\d+)$/.exec(String(key || ''));
    return m ? Number(m[1]) : 0;
  }

  // Versionsangabe des Bootstrap-Eintrags (manifest.sourceVersion, z. B. "9") — der neueste Stand gewinnt.
  function bootstrapRank(e) {
    const m = (e && e.data && e.data.manifest) || {};
    const v = Number(m.sourceVersion);
    return Number.isFinite(v) ? v : -1;
  }

  /**
   * Kapitel eines Kurses aus den Einträgen der IndexedDB `chessiverse-course-content`. Liefert
   * `{ chapters: string[], courseUuid, titles: string[], total, missing }` in Kapitel-Reihenfolge oder null, wenn nichts da
   * ist. `titles` steht neben `chapters` (Zuordnung über die Kapitelnummer im Schlüssel); `total` = Kapitel laut Manifest
   * dieses Stands, `missing` = wie viele davon der Browser (noch) nicht geladen hat. `missing: null` = unbekannt: der Stand hat
   * kein Manifest, oder es gibt schon einen neueren.
   * Gehören mehrere Stände (packId) zum Kurs, zählt der des neuesten Bootstrap-Eintrags; ohne Bootstrap der Stand mit
   * den meisten Kapiteln.
   */
  function pickChapters(entries, shortName) {
    if (!Array.isArray(entries) || !shortName) return null;
    const ofCourse = entries.filter((e) => e && typeof e.key === 'string'
      && Array.isArray(e.courseKeys) && e.courseKeys.includes(shortName));
    const chapters = ofCourse.filter((e) => e.key.startsWith('chapter:') && typeof e.data === 'string' && e.data.trim());
    if (!chapters.length) return null;
    const boots = ofCourse.filter((e) => e.key.startsWith('bootstrap:') && e.data && e.data.manifest)
      .sort((a, b) => bootstrapRank(b) - bootstrapRank(a));
    const packOf = (e) => e.packId || String(e.key).split(':')[2] || '';
    const bootPack = (b) => b.data.manifest.packId || b.packId || null;
    const neuester = boots.length ? bootPack(boots[0]) : null;
    let pack = neuester;
    if (!pack || !chapters.some((e) => packOf(e) === pack)) {
      const count = new Map();
      for (const e of chapters) count.set(packOf(e), (count.get(packOf(e)) || 0) + 1);
      pack = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
    }
    const own = chapters.filter((e) => packOf(e) === pack).sort((a, b) => chapterIndex(a.key) - chapterIndex(b.key));
    // Titel und Kapitelzahl aus dem Manifest des gewählten Stands; fehlt es, die Titel aus dem neuesten.
    const eigenes = boots.find((b) => bootPack(b) === pack) || null;
    const boot = eigenes || boots[0] || null;
    const uuid = (boot && boot.data.manifest.courseId)
      || (own[0].courseKeys || []).find((k) => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(k)) || null;
    const liste = boot && Array.isArray(boot.data.manifest.chapters) ? boot.data.manifest.chapters : [];
    const titleOf = (n) => (liste.find((c) => c && c.id != null && String(c.id) === String(n)) || liste[n] || {}).title || '';
    // Ein geladenes, aber leeres Kapitel fehlt nicht.
    const geladen = new Set(ofCourse.filter((e) => e.key.startsWith('chapter:') && typeof e.data === 'string' && packOf(e) === pack).map((e) => chapterIndex(e.key)));
    const soll = eigenes && liste.length ? liste.length : null;
    const fehlt = soll == null ? null : Math.max(0, soll - geladen.size);
    return {
      chapters: own.map((e) => normalizeChapterPgn(e.data)), courseUuid: uuid, titles: own.map((e) => titleOf(chapterIndex(e.key))), packId: pack,
      total: Math.max(soll || 0, geladen.size), missing: fehlt === 0 && pack !== neuester ? null : fehlt,
    };
  }

  /**
   * Ginge beim Ersetzen von `stored` (PGN in RookHub) durch `next` ({ pgn, missing, comments }) etwas verloren, das nur fehlt,
   * weil der Browser den Kurs nicht ganz geladen hat? Kapitel, außer der Kurs ist sicher ganz geladen (`missing: 0`); die Musterpartien; die
   * Kommentare, wenn die Quelle keine liefert (`comments: false`).
   */
  function losesContent(stored, next) {
    const partien = (pgn) => String(pgn || '').replace(/\r\n?/g, '\n').split(/\n\s*\n(?=\[Event\s)/).filter((g) => g.trim())
      .map((g) => ({ kapitel: pgnHeader(g, 'Black'), zuege: g.replace(/^\s*\[[^\n]*\]\s*$/gm, '') }));
    const vorher = partien(stored);
    const kapitel = (liste) => new Set(liste.map((g) => g.kapitel).filter(Boolean));
    const alt = kapitel(vorher), neu = kapitel(partien(next.pgn));
    if (alt.has(MODEL_CHAPTER) && !neu.has(MODEL_CHAPTER)) return true;
    if (next.missing !== 0 && [...alt].some((k) => !neu.has(k))) return true;
    return next.comments === false && vorher.some((g) => g.kapitel !== MODEL_CHAPTER && g.zuege.includes('{'));
  }

  /** Kopfzeilen der Seite tragen ein Leerzeichen vorn (` [Date "…"]`) — fürs PGN gerade ziehen. */
  function normalizeChapterPgn(text) {
    return String(text || '').replace(/\r\n?/g, '\n').replace(/^[ \t]+(\[[A-Za-z][A-Za-z0-9_]*\s+")/gm, '$1').trim();
  }

  /** Kapitel zu einer PGN-Datei (eine Partie je Kapitel). */
  function joinChapters(chapters) {
    return chapters.map((c) => String(c).trim()).filter(Boolean).join('\n\n') + '\n';
  }

  function headerValue(v) { return String(v == null ? '' : v).replace(/[\\"]/g, (c) => '\\' + c).replace(/[\r\n]+/g, ' '); }

  /** Wert einer Kopfzeile aus einem PGN-Text (erste Partie), sonst ''. */
  function pgnHeader(pgn, name) {
    const m = new RegExp('^\\s*\\[' + name + '\\s+"((?:[^"\\\\]|\\\\.)*)"\\]', 'm').exec(String(pgn || ''));
    return m ? m[1].replace(/\\(.)/g, '$1') : '';
  }

  function fullFen(fen) {
    const f = String(fen || '').trim();
    if (!f) return START_FEN;
    const teile = f.split(/\s+/);
    while (teile.length < 4) teile.push('-');
    if (teile.length === 4) teile.push('0', '1');
    else if (teile.length === 5) teile.push('1');
    return teile.slice(0, 6).join(' ');
  }

  // Ein UCI-Zug auf dem Brett; Rochade als König-auf-Turm (e1h1) wird zur üblichen Form (e1g1).
  function playUci(board, uci) {
    const m = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(String(uci || ''));
    if (!m) return null;
    const versuch = (from, to) => { try { return board.move({ from, to, promotion: m[3] || 'q' }); } catch (e) { return null; } };
    let zug = versuch(m[1], m[2]);
    if (!zug && m[1][0] === 'e' && (m[2][0] === 'h' || m[2][0] === 'a') && m[1][1] === m[2][1]) {
      zug = versuch(m[1], (m[2][0] === 'h' ? 'g' : 'c') + m[1][1]);
    }
    return zug;
  }

  /**
   * Explorer-Antwort (`data` des Endpunkts) → PGN, eine Partie je Kapitel, Varianten in Klammern. chess.js wird
   * hereingereicht (Content-Script: globales `Chess`, Test: das Modul). Ein Zug, der nicht spielbar ist, beendet nur
   * seinen Zweig (`skipped` zählt die Knoten, die dadurch fehlen). Liefert `{ pgn, games, moves, skipped }`.
   */
  function explorerToPgn(data, ChessCtor, opts) {
    const o = opts || {};
    const nodes = (data && Array.isArray(data.nodes)) ? data.nodes : [];
    const uci = (data && Array.isArray(data.uciMoves)) ? data.uciMoves : [];
    const games = (data && Array.isArray(data.games)) ? data.games : [];
    if (typeof ChessCtor !== 'function' || !nodes.length) return { pgn: '', games: 0, moves: 0, skipped: 0 };
    const kinder = nodes.map(() => []);
    const wurzeln = [];
    nodes.forEach((n, i) => {
      const p = Array.isArray(n) ? n[0] : -1;
      if (p >= 0 && p < i) kinder[p].push(i); else wurzeln.push(i);
    });
    let moves = 0, skipped = 0;
    const zaehle = (i) => { let n = 1; for (const k of kinder[i]) n += zaehle(k); return n; };

    // Text der Züge ab den Kindern von `knoten` auf `board` (Stellung von `knoten`).
    function linie(board, knoten, ersterZug) {
      const out = [];
      let aktuell = knoten, brett = board, nummerZeigen = ersterZug;
      for (;;) {
        const ks = kinder[aktuell];
        if (!ks.length) break;
        const fenVorher = brett.fen();
        const nummer = Number(fenVorher.split(' ')[5]) || 1;
        const weiss = fenVorher.split(' ')[1] === 'w';
        const haupt = ks[0];
        const zug = playUci(brett, uci[nodes[haupt][2]]);
        if (!zug) { skipped += zaehle(haupt); for (const k of ks.slice(1)) skipped += zaehle(k); break; }
        moves++;
        out.push((weiss ? nummer + '. ' : (nummerZeigen ? nummer + '... ' : '')) + zug.san);
        nummerZeigen = false;
        for (const neben of ks.slice(1)) {
          const b2 = new ChessCtor(fenVorher);
          const z2 = playUci(b2, uci[nodes[neben][2]]);
          if (!z2) { skipped += zaehle(neben); continue; }
          moves++;
          const rest = linie(b2, neben, false);
          out.push('(' + (weiss ? nummer + '. ' : nummer + '... ') + z2.san + (rest ? ' ' + rest : '') + ')');
          nummerZeigen = true;
        }
        aktuell = haupt;
      }
      return out.join(' ');
    }

    const teile = [];
    for (const w of wurzeln) {
      const gi = Array.isArray(nodes[w]) ? nodes[w][4] : 0;
      const g = games[gi] || {};
      const fen = fullFen(g.rootFen || (data.positions || [])[nodes[w][1]]);
      let board;
      try { board = new ChessCtor(fen); } catch (e) { board = null; }
      if (!board) { skipped += zaehle(w); continue; }
      const kopf = [
        ['Event', g.title || o.courseName || 'Chapter ' + (gi + 1)],
        ['Site', o.site || ''],
        ['Result', '*'],
        ['Annotator', o.annotator || ''],
      ].filter(([, v]) => v);
      if (fen !== START_FEN) kopf.push(['SetUp', '1'], ['FEN', fen]);
      const zuege = linie(board, w, fen.split(' ')[1] === 'b');
      teile.push(kopf.map(([k, v]) => '[' + k + ' "' + headerValue(v) + '"]').join('\n') + '\n\n' + (zuege ? zuege + ' ' : '') + '*');
    }
    return { pgn: teile.length ? teile.join('\n\n') + '\n' : '', games: teile.length, moves, skipped };
  }


  // ---- Kapitel-PGN → einzelne Linien (v1.78.0) ----
  //
  // chessiverse liefert je Kapitel EINE Partie mit allen Varianten in Klammern (Wayward: 1 Kapitel, 197 Linien). RookHub
  // zählt und zeigt bei Repertoires aber Partien als Linien (Chessable-Form: eine Partie je Linie, [White] = Linienname,
  // [Black] = Kapitel) — der Import vom 19.12.2026 stand dort als EINE Linie. Deshalb wird der Variantenbaum hier in seine
  // Linien zerlegt: jede Linie ist der Weg von der Wurzel zu einem Blatt, mit den Kommentaren und Zugzeichen ihrer Züge.
  // Gleiche Züge an derselben Stelle werden zu EINEM Knoten zusammengelegt (keine doppelten Linien); ein Baum kennt keine
  // Zugumstellungs-Schleifen, eine Stellung, die über zwei Zugfolgen erreicht wird, steht in beiden Linien.

  const GLYPH_NAG = { '!': 1, '?': 2, '!!': 3, '??': 4, '!?': 5, '?!': 6 };
  const RESULT_RE = /^(1-0|0-1|1\/2-1\/2|\*)$/;
  const TOKEN_RE = /\{[^}]*\}?|;[^\n]*|\[\s*([A-Za-z0-9_]+)\s+"((?:[^"\\]|\\.)*)"\s*\]|\(|\)|\$\d+|[^\s(){}[\];]+/g;

  function sanKey(san) { return String(san).replace(/[+#]/g, ''); }

  function cleanComment(c) {
    return String(c || '').replace(/\r\n?/g, '\n').replace(/[{}]/g, '').replace(/[ \t]+\n/g, '\n').trim();
  }

  function pushUnique(list, items) {
    for (const c of items || []) { const t = cleanComment(c); if (t && !list.includes(t)) list.push(t); }
  }

  function newNode(san, parent) { return { san, nags: [], pre: [], post: [], children: [], parent }; }

  // Kind mit diesem Zug anlegen oder — steht derselbe Zug schon da — den vorhandenen Knoten nehmen.
  function childFor(parent, san) {
    const key = sanKey(san);
    let n = parent.children.find((c) => sanKey(c.san) === key);
    if (!n) { n = newNode(san, parent); parent.children.push(n); }
    return n;
  }

  /**
   * PGN-Text → Partien als Zugbäume: [{ headers: {Tag: Wert}, intro: [Kommentar], root: Knoten, result }]. Ein Knoten ist
   * { san, nags: [Zahl], pre: [Kommentar vor dem Zug], post: [Kommentar nach dem Zug], children: [Hauptzug, Varianten…] }.
   * Zugzeichen am Zug (`exd5??`) werden zu NAGs, Zugnummern auch ohne Leerzeichen (`1.e4`) verstanden.
   */
  function parsePgnTree(text) {
    const games = [];
    let g = null, cur = null, fresh = true, pending = [], stack = [];
    const start = () => {
      g = { headers: {}, intro: [], root: newNode(null, null), result: '*', moves: 0, ended: false };
      games.push(g); cur = g.root; fresh = true; pending = []; stack = [];
    };
    const src = String(text || '').replace(/\r\n?/g, '\n');
    TOKEN_RE.lastIndex = 0;
    let m;
    while ((m = TOKEN_RE.exec(src))) {
      const tok = m[0];
      if (m[1]) { // Kopfzeile: beginnt eine neue Partie, wenn die laufende schon Züge hat oder beendet ist
        if (!g || g.moves || g.ended) start();
        g.headers[m[1]] = m[2].replace(/\\(.)/g, '$1');
        continue;
      }
      if (!g) start();
      if (tok[0] === '{') {
        const c = tok.slice(1, tok.endsWith('}') ? -1 : undefined);
        if (cur === g.root && !stack.length) pushUnique(g.intro, [c]);
        else if (fresh) pending.push(c);
        else pushUnique(cur.post, [c]);
        continue;
      }
      if (tok[0] === ';') continue;
      if (tok === '(') {
        if (cur.parent) { stack.push({ cur, fresh }); cur = cur.parent; fresh = true; pending = []; }
        else stack.push(null); // Klammer ohne Zug davor: nur mitzählen
        continue;
      }
      if (tok === ')') {
        const f = stack.pop();
        if (f) { cur = f.cur; fresh = false; pending = []; }
        continue;
      }
      if (tok[0] === '$') { if (cur.parent) { const n = Number(tok.slice(1)); if (!cur.nags.includes(n)) cur.nags.push(n); } continue; }
      if (RESULT_RE.test(tok)) { if (!stack.length) { g.result = tok; g.ended = true; } continue; }
      let san = tok.replace(/^\d+\.+/, '');
      if (!san || /^\.+$/.test(san) || /^\d+$/.test(san)) continue;
      let nag = null;
      const gm = /^(.*?)([!?]{1,2})$/.exec(san);
      if (gm && gm[1]) { san = gm[1]; nag = GLYPH_NAG[gm[2]] || null; }
      if (!/^[A-Za-z]/.test(san)) continue;
      if (g.ended) start();
      cur = childFor(cur, san);
      g.moves++;
      if (nag && !cur.nags.includes(nag)) cur.nags.push(nag);
      if (pending.length) { pushUnique(cur.pre, pending); pending = []; }
      fresh = false;
    }
    return games;
  }

  function validFen(ChessCtor, fen) {
    try {
      const b = new ChessCtor(fen);
      if (typeof b.validate_fen === 'function' && !b.validate_fen(fen).valid) return null;
      return b;
    } catch (e) { return null; }
  }

  function tryMove(board, san) {
    try { return board.move(san, { sloppy: true }) || null; } catch (e) { return null; }
  }

  // Züge mit chess.js prüfen und in die übliche Schreibweise bringen; ein unspielbarer Zug fällt mit seinem Teilbaum
  // heraus (`skipped` zählt die Knoten). Ohne chess.js bleibt der Baum, wie er ist.
  function checkTree(root, board) {
    let skipped = 0;
    const count = (n) => n.children.reduce((s, c) => s + count(c), 1);
    (function walk(node) {
      const keep = [];
      for (const c of node.children) {
        const mv = tryMove(board, c.san);
        if (!mv) { skipped += count(c); continue; }
        c.san = mv.san;
        walk(c);
        board.undo();
        keep.push(c);
      }
      node.children = keep;
    })(root);
    return skipped;
  }

  function numberOf(fen) {
    const p = String(fen || START_FEN).split(/\s+/);
    return { white: p[1] !== 'b', nr: Number(p[5]) || 1 };
  }

  function nagText(nags) { return nags.filter((n) => Number.isInteger(n) && n > 0 && n < 256).map((n) => ' $' + n).join(''); }
  function commentText(list) { return list.map((c) => '{ ' + c + ' }').join(' '); }

  // Zugtext einer Folge von Knoten ab der Stellung `fen`. `shown` (Set, sparsame Form): Kommentare schon ausgegebener Knoten
  // entfallen, die übrigen Knoten des Wegs werden eingetragen; ohne `shown` stehen alle Kommentare da.
  function pathText(path, fen, shown) {
    let { white, nr } = numberOf(fen);
    const out = [];
    let nummer = true;
    for (const n of path) {
      const mitText = !shown || !shown.has(n);
      if (shown) shown.add(n);
      if (mitText && n.pre.length) { out.push(commentText(n.pre)); nummer = true; }
      out.push((white ? nr + '. ' : (nummer ? nr + '... ' : '')) + n.san + nagText(n.nags));
      nummer = false;
      if (mitText && n.post.length) { out.push(commentText(n.post)); nummer = true; }
      if (!white) nr++;
      white = !white;
    }
    return out.join(' ');
  }

  // Name einer Linie: ihre Abzweigungen vom jeweils ersten Zug (der Hauptlinie), z. B. „3. Qf3 4. d3 5. Bg5".
  function lineName(path, fen, mainName) {
    let { white, nr } = numberOf(fen);
    const dev = [];
    for (const n of path) {
      if (n.parent && n.parent.children[0] !== n) dev.push((white ? nr + '. ' : nr + '... ') + n.san);
      if (!white) nr++;
      white = !white;
    }
    if (!dev.length) return mainName;
    return dev.length > 6 ? dev.slice(0, 2).concat('…', dev.slice(-3)).join(' ') : dev.join(' ');
  }

  function leaves(root) {
    const out = [];
    (function walk(n, path) {
      if (!n.children.length) { if (path.length) out.push(path); return; }
      for (const c of n.children) walk(c, path.concat(c));
    })(root, []);
    return out;
  }

  function gameText(kopf, moves, result) {
    return kopf.filter(([, v]) => v != null && v !== '').map(([k, v]) => '[' + k + ' "' + headerValue(v) + '"]').join('\n')
      + '\n\n' + (moves ? moves + ' ' : '') + result;
  }

  // Jede Linie wiederholt die Kommentare ihrer gemeinsamen Anfangszüge. Bei einem großen, dicht kommentierten Kurs wird aus
  // 2 MB PGN so ein Vielfaches (gemeldet 12/2026: RookHub lehnt über 32 MB ab). Über dieser Größe (UTF-8) kommt deshalb die
  // sparsame Form: jeder Kommentar nur in der ersten Linie durch seinen Zug. Darunter bleibt die Ausgabe byte-gleich, damit
  // schon importierte Kurse als unverändert erkannt werden.
  const MAX_FULL_BYTES = 8 * 1024 * 1024;

  function utf8Length(s) {
    let n = s.length;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) continue;
      // Ersatzzeichenpaar: 2 Einheiten → 4 Bytes, also je Hälfte 2; sonst 2 bzw. 3 Bytes.
      n += c < 0x800 || (c >= 0xD800 && c <= 0xDFFF) ? 1 : 2;
    }
    return n;
  }

  // Sparsame Form: Kommentare, die nur an übersprungenen (doppelten) Linien hängen, an die gleiche, ausgegebene Linie geben.
  function rescueComments(lines, doubles) {
    const covered = new Set();
    for (const l of lines) for (const n of l.path) covered.add(n);
    for (const { path, owner, chapter } of doubles) {
      path.forEach((n, i) => {
        if (covered.has(n)) return;
        covered.add(n);
        pushUnique(owner.path[i].pre, n.pre);
        pushUnique(owner.path[i].post, n.post);
      });
      // Kapitel ohne eine einzige eigene Linie: auch seine Einleitung wandert mit.
      if (!chapter.lines) pushUnique(owner.extraIntro, chapter.g.intro);
    }
  }

  /**
   * Kapitel-PGN (eine oder mehrere Partien mit Varianten) → eine Partie je Linie in Chessable-Form: [Event] = Kurs,
   * [White] = Linienname (Abzweigungen), [Black] = Kapitel, [Round] = „Kapitel.Linie". Der Einleitungstext eines Kapitels
   * steht vor der ersten Linie. Gleiche Linien (auch über Kapitel hinweg) nur einmal. Wird die Ausgabe größer als
   * maxFullBytes, steht jeder Kommentar nur in der ersten Linie durch seinen Zug (`sparse: true`); Züge und NAGs bleiben.
   * opts: { Chess, courseName, site, titles: [Kapitelname], mainLineName, maxFullBytes }.
   * Liefert { pgn, lines, chapters, skipped, sparse }.
   */
  function chaptersToLines(pgnText, opts) {
    const o = opts || {};
    const ChessCtor = typeof o.Chess === 'function' ? o.Chess : null;
    const maxFull = typeof o.maxFullBytes === 'number' ? o.maxFullBytes : MAX_FULL_BYTES;
    const seen = new Map();   // Zugfolge → ausgegebene Linie
    const lines = [], doubles = [];
    let chapters = 0, skipped = 0;
    parsePgnTree(pgnText).forEach((g, ci) => {
      const h = g.headers;
      const fen = h.FEN ? fullFen(h.FEN) : START_FEN;
      if (ChessCtor) {
        const board = validFen(ChessCtor, fen);
        if (!board) return;
        skipped += checkTree(g.root, board);
      }
      chapters++;
      const chapter = {
        g, fen, nr: chapters, lines: 0,
        title: (o.titles && o.titles[ci]) || h.ChapterName || h.Event || ('Chapter ' + (ci + 1)),
      };
      const paths = leaves(g.root);
      if (!paths.length) paths.push([]);
      paths.forEach((path) => {
        const key = fen + '|' + path.map((n) => sanKey(n.san)).join(' ');
        const owner = seen.get(key);
        if (owner) { doubles.push({ path, owner, chapter }); return; }
        const line = { path, chapter, nr: ++chapter.lines, extraIntro: [] };
        seen.set(key, line);
        lines.push(line);
      });
    });

    const lineText = ({ path, chapter, nr, extraIntro }, shown) => {
      const h = chapter.g.headers;
      const intro = commentText((nr === 1 ? chapter.g.intro : []).concat(extraIntro));
      const moves = [intro, pathText(path, chapter.fen, shown)].filter(Boolean).join(' ');
      const kopf = [
        ['Event', o.courseName || h.StudyName || h.Event || ''],
        ['Site', o.site || h.Site || ''],
        ['Date', h.Date && !/\?/.test(h.Date) ? h.Date : ''],
        ['Round', chapter.nr + '.' + nr],
        ['White', lineName(path, chapter.fen, o.mainLineName || 'Main line')],
        ['Black', chapter.title],
        ['Result', '*'],
        ['Annotator', h.Annotator || ''],
        ['ECO', h.ECO || ''],
      ];
      if (chapter.fen !== START_FEN) kopf.push(['SetUp', '1'], ['FEN', chapter.fen]);
      return gameText(kopf, moves, '*');
    };

    // Erst die volle Form; beim Überschreiten abbrechen (nicht zu Ende bauen) und sparsam neu schreiben.
    let games = [], bytes = 0, sparse = false;
    for (const line of lines) {
      const text = lineText(line);
      bytes += utf8Length(text) + (games.length ? 2 : 1);   // Leerzeile dazwischen bzw. Zeilenende der Datei
      if (bytes > maxFull) { sparse = true; break; }
      games.push(text);
    }
    if (sparse) {
      games = [];
      rescueComments(lines, doubles);
      const shown = new Set();
      for (const line of lines) games.push(lineText(line, shown));
    }
    return { pgn: games.length ? games.join('\n\n') + '\n' : '', lines: games.length, chapters, skipped, sparse };
  }

  // ---- Musterpartien (Model Games) ----
  //
  // Die Seite legt ihre geparsten Musterpartien in derselben IndexedDB ab: Schlüssel `parsed:2:<uid>:<UUID>:…:model`,
  // `data.serialized` = JSON eines Objektgraphen { root: {ref}, entries: [{ kind: 'array'|'object'|'map', values }] }, Werte
  // sind Grundwerte, {ref: n} oder {undefined: true}. root ist eine Liste von Partien { headerData: Map (echte Kopfzeilen
  // der Partie: Spieler, Elo, Site …), rootComments, rootFen, courseTree: { children: [{ data: { san, comments,
  // startingComments }, children }] }, legacyModelId }. Kein eigener Abruf nötig.

  /** Objektgraph der Seite (Text oder schon geparst) → Wert. Unbekannte Arten werden null. */
  function decodeSerialized(input) {
    let g = input;
    if (typeof g === 'string') { try { g = JSON.parse(g); } catch (e) { return null; } }
    if (!g || !Array.isArray(g.entries) || !g.root) return null;
    const memo = new Map();
    const val = (v) => {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        if (Object.prototype.hasOwnProperty.call(v, 'ref')) return deref(v.ref);
        if (v.undefined) return undefined;
      }
      return v;
    };
    function deref(i) {
      if (memo.has(i)) return memo.get(i);
      const e = g.entries[i];
      if (!e || !Array.isArray(e.values)) { memo.set(i, null); return null; }
      let out;
      if (e.kind === 'array' || e.kind === 'set') {
        out = []; memo.set(i, out);
        for (const v of e.values) out.push(val(v));
      } else if (e.kind === 'object' || e.kind === 'map') {
        out = {}; memo.set(i, out);
        for (const kv of e.values) if (Array.isArray(kv)) out[String(val(kv[0]))] = val(kv[1]);
      } else { out = null; memo.set(i, out); }
      return out;
    }
    return val(g.root);
  }

  /**
   * Musterpartien eines Kurses aus den Einträgen der IndexedDB (`parsed:…:model`), bevorzugt aus dem Stand `pack`.
   * Liefert [{ headers, comments, rootFen, tree }] (tree im Format von parsePgnTree) oder [].
   */
  function pickModelGames(entries, shortName, pack) {
    if (!Array.isArray(entries) || !shortName) return [];
    const kandidaten = entries.filter((e) => e && typeof e.key === 'string' && /^parsed:.*:model$/.test(e.key)
      && Array.isArray(e.courseKeys) && e.courseKeys.includes(shortName) && e.data && e.data.serialized);
    const e = kandidaten.find((x) => pack && x.packId === pack) || kandidaten[kandidaten.length - 1];
    if (!e) return [];
    const root = decodeSerialized(e.data.serialized);
    if (!Array.isArray(root)) return [];
    const toNode = (src, parent) => {
      const d = (src && src.data) || {};
      const n = newNode(String(d.san || ''), parent);
      pushUnique(n.pre, Array.isArray(d.startingComments) ? d.startingComments : []);
      pushUnique(n.post, Array.isArray(d.comments) ? d.comments : []);
      if (Array.isArray(d.nags)) n.nags = d.nags.map(Number).filter((x) => Number.isInteger(x));
      n.children = (Array.isArray(src && src.children) ? src.children : []).map((c) => toNode(c, n)).filter((c) => c.san);
      return n;
    };
    return root.filter((m) => m && m.courseTree).map((m) => {
      const tree = newNode(null, null);
      tree.children = (m.courseTree.children || []).map((c) => toNode(c, tree)).filter((c) => c.san);
      const headers = {};
      const hd = m.headerData || {};
      for (const k of Object.keys(hd)) if (hd[k] != null) headers[k] = String(hd[k]);
      // „***MODEL GAME 1***" ist nur die Überschrift der Seite
      const comments = (Array.isArray(m.rootComments) ? m.rootComments : []).filter((c) => !/^\s*\*+\s*model game\b.*\*+\s*$/i.test(String(c)));
      return { headers, comments, rootFen: m.rootFen || null, id: m.legacyModelId != null ? String(m.legacyModelId) : null, tree };
    });
  }

  // Baum → Zugtext mit Varianten in Klammern (Musterpartien bleiben EINE Partie).
  function treeText(node, fen) {
    const { white, nr } = numberOf(fen);
    const out = [];
    (function walk(n, w, z, nummer) {
      while (n.children.length) {
        const [haupt, ...neben] = n.children;
        const zug = (h, num) => {
          const t = [];
          if (h.pre.length) { t.push(commentText(h.pre)); num = true; }
          t.push((w ? z + '. ' : (num ? z + '... ' : '')) + h.san + nagText(h.nags));
          if (h.post.length) t.push(commentText(h.post));
          return t.join(' ');
        };
        out.push(zug(haupt, nummer));
        nummer = !!haupt.post.length;
        for (const v of neben) {
          const merk = out.length;
          out.push('(' + zug(v, true));
          walk(v, !w, w ? z : z + 1, !!v.post.length);
          out[out.length - 1] += ')';
          if (out.length === merk) out.push(')');
          nummer = true;
        }
        n = haupt; if (!w) z++; w = !w;
      }
    })(node, white, nr, true);
    return out.join(' ');
  }

  /**
   * Musterpartien → eigenes Kapitel (opts.chapterName, Standard „Model Games" wie der Reiter der Seite), eine Partie je
   * Musterpartie: [White] = „Model Game n: Weiß – Schwarz", [Black] = Kapitel; die echten Spieler, Elo, Ergebnis, Datum
   * und Partie-Adresse stehen als Kopfzeilen (ModelWhite …, Site, Date, Result) und als Einleitungskommentar.
   * opts: { Chess, courseName, chapterName, round (Kapitelnummer) }. Liefert { pgn, games, skipped }.
   */
  function modelGamesToPgn(models, opts) {
    const o = opts || {};
    const ChessCtor = typeof o.Chess === 'function' ? o.Chess : null;
    const kapitel = o.chapterName || MODEL_CHAPTER;
    const games = [];
    let skipped = 0;
    (models || []).forEach((m) => {
      const h = m.headers || {};
      const fen = fullFen(h.FEN || m.rootFen);
      if (ChessCtor) {
        const board = validFen(ChessCtor, fen);
        if (!board) return;
        skipped += checkTree(m.tree, board);
      }
      if (!m.tree.children.length) return;
      const n = games.length + 1;
      const spieler = (h.White || '?') + ' – ' + (h.Black || '?');
      const elo = (name, e) => name + (e && /^\d+$/.test(e) ? ' (' + e + ')' : '');
      const ergebnis = RESULT_RE.test(h.Result || '') ? h.Result : '*';
      const info = [elo(h.White || '?', h.WhiteElo) + ' – ' + elo(h.Black || '?', h.BlackElo) + (ergebnis !== '*' ? ', ' + ergebnis : ''),
        [h.Event, h.Date].filter((x) => x && x !== '?' && !/^\?+[.?]*$/.test(x)).join(', '), h.Site || ''].filter(Boolean).join(' · ');
      const intro = commentText([info].concat(m.comments || []).map(cleanComment).filter(Boolean));
      const kopf = [
        ['Event', o.courseName || ''],
        ['Site', h.Site || ''],
        ['Date', h.Date || ''],
        ['Round', (o.round || 1) + '.' + n],
        ['White', 'Model Game ' + (m.id || n) + ': ' + spieler],
        ['Black', kapitel],
        ['Result', ergebnis],
        ['ModelWhite', h.White || ''], ['ModelBlack', h.Black || ''],
        ['ModelWhiteElo', h.WhiteElo || ''], ['ModelBlackElo', h.BlackElo || ''],
        ['ECO', h.ECO || ''], ['Opening', h.Opening || ''], ['TimeControl', h.TimeControl || ''],
      ];
      if (fen !== START_FEN) kopf.push(['SetUp', '1'], ['FEN', fen]);
      games.push(gameText(kopf, [intro, treeText(m.tree, fen)].filter(Boolean).join(' '), ergebnis));
    });
    return { pgn: games.length ? games.join('\n\n') + '\n' : '', games: games.length, skipped };
  }

  const api = { courseFromPath, pickChapters, losesContent, MODEL_CHAPTER, normalizeChapterPgn, joinChapters, pgnHeader, explorerToPgn, fullFen, playUci, START_FEN,
    parsePgnTree, chaptersToLines, MAX_FULL_BYTES, decodeSerialized, pickModelGames, modelGamesToPgn };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RepCheckChessiverse = api;
})(typeof self !== 'undefined' ? self : this);
