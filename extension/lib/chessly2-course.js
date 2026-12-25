// chessly.com (Chessly 2.0, mit Abo, v1.81.0): Kurs-Id aus der Adresse, Erkennen der API-Antworten, Kursverzeichnis und
// Kursstruktur lesen, FEN-Kantengraph + FEN-Kommentare einer Study → PGN und die Prüfung jeder Antwort beim „Kurs holen".
// Reine Helfer ohne DOM/Netz (Node-getestet, test/chessly2-course.test.js); das Content-Script chessly2-activity.js holt die
// Daten und spricht mit RookHub. Zusammenführen mit dem RookHub-Stand, Kommentar-Markierungen und Linien-Schlüssel kommen aus
// lib/chessly-course.js (old.chessly.com) — dieselbe RookHub-Quelle 'chessly', dieselben Kopfzeilen (ChesslyLessonId = Study-Id).
//
// Mitschnitt 19.12.2026 (~/claude/chessiverse-mitschnitt/CHESSLY.md, Abschnitt „chessly.com (Chessly 2.0) mit Abo"):
// - API https://cag.chessly.com/beta, Anmeldung nur über das HttpOnly-Session-Cookie der Seite (credentials: 'include').
// - GET /users/current/access → { mode: 'subscription' | 'free-tile', canClaim, freeTile }.
// - GET /openings/courses → [{ id, name, shortName, description, color, imageUrl, tags, createdAt }] (55 mit Abo).
// - GET /openings/courses/<kurs> → Kurs-Metadaten ({ id, name, … }).
// - GET /openings/courses/<kurs>/tree → chapters[] { id, name, index, studies[] { id, name, index, tiles[] { id, kind, index } } }.
// - GET /openings/courses/studies/<study>/moves → { FEN vor dem Zug: [{ fen, san, nextFen, variationId, variationIndex }] }:
//   je Variante eine eigene Kante (auch bei gleichem Zug), Verzweigung = gleicher Schlüssel mit verschiedenem san.
// - GET /openings/courses/studies/<study>/comments → { FEN nach dem Zug: [{ text, arrows, highlights: { threats, opportunities } }] }.
// NIE schreibend: /progress/…-POSTs (Drill-/Video-/Review-Fortschritt), tiles/<id>/claim.
//
// PGN-Form (wie old.chessly/chessiverse): EINE Partie je Variante der Study (die Seite zeigt sie als „Variation n") —
// [Black] = Kapitel, [White] = Study · Variation n, [Round] = Study-Position.Variante, [ChesslyLessonId] = Study-Id,
// [ChesslyLine] = variationIndex, [ChesslyVariationId]. Kommentare über die FEN nach dem Zug; Markierungen als [%csl]/[%cal].
// Musterpartien (Kapitel/Study „Model Game(s)", falls es sie gibt): EINE Partie je Study mit Nebenlinien als PGN-Varianten.

(function (root) {
  'use strict';

  const Ly = root.RepCheckChessly || (typeof require === 'function' ? require('./chessly-course.js') : null);
  const Cc = root.RepCheckChesscomCourse || (typeof require === 'function' ? require('./chesscom-course.js') : null);

  const API_ORIGIN = 'https://cag.chessly.com';
  const API_BASE = API_ORIGIN + '/beta';
  const SITE_ORIGIN = 'https://chessly.com';
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const ID_TAG = 'ChesslyLessonId';
  const LINE_TAG = 'ChesslyLine';
  const VAR_TAG = 'ChesslyVariationId';
  const MODEL_CHAPTER = 'Model Games';
  const MAX_LINES = 1000;
  // Dieselben Endpunkt-Namen wie old.chessly (RookHub: ExtensionController.ExternalUnexpectedEndpoints) — keine RookHub-Änderung:
  // Zugang/Verzeichnis → ChesslyLicenses, Kursstruktur → ChesslyCourse, Züge/Kommentare einer Study → ChesslyLesson.
  const ENDPOINTS = Object.freeze({ access: 'ChesslyLicenses', catalog: 'ChesslyLicenses', course: 'ChesslyCourse',
    tree: 'ChesslyCourse', moves: 'ChesslyLesson', comments: 'ChesslyLesson', study: 'ChesslyLesson' });

  const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
  const PATH_RE = new RegExp('^/courses/(' + UUID + ')(?:[/?#]|$)');
  const UUID_RE = new RegExp('^' + UUID + '$');
  const TREE_RE = new RegExp('^/beta/openings/courses/(' + UUID + ')/tree$');
  const COURSE_RE = new RegExp('^/beta/openings/courses/(' + UUID + ')$');
  const MOVES_RE = new RegExp('^/beta/openings/courses/studies/(' + UUID + ')/moves$');
  const COMMENTS_RE = new RegExp('^/beta/openings/courses/studies/(' + UUID + ')/comments$');
  const MODEL_RE = /\bmodel\s+games?\b/i;

  function lower(s) { return String(s).toLowerCase(); }
  function isUuid(s) { return UUID_RE.test(String(s || '')); }
  function nameOf(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function parseJson(x) {
    if (x && typeof x === 'object') return x;
    try { return JSON.parse(String(x)); } catch (e) { return null; }
  }

  /** Kurs-Id aus dem Pfad einer chessly.com-Seite (/courses/<uuid>…), klein; sonst null. */
  function courseFromPath(pathname) {
    const m = PATH_RE.exec(String(pathname || ''));
    return m ? lower(m[1]) : null;
  }

  function splitUrl(url) {
    const m = /^(https?:\/\/[^/?#]+)?([^?#]*)/.exec(String(url || ''));
    return { origin: m && m[1] ? lower(m[1]) : '', path: m ? m[2].replace(/\/+$/, '') : '' };
  }

  /**
   * Art einer API-Adresse (nur cag.chessly.com/beta): { kind: 'tree'|'course', courseId } | { kind: 'moves'|'comments',
   * studyId } | { kind: 'catalog' } | { kind: 'access' } | null.
   */
  function classifyUrl(url) {
    const { origin, path } = splitUrl(url);
    if (origin !== API_ORIGIN) return null;
    let m;
    if ((m = TREE_RE.exec(path))) return { kind: 'tree', courseId: lower(m[1]) };
    if ((m = COURSE_RE.exec(path))) return { kind: 'course', courseId: lower(m[1]) };
    if ((m = MOVES_RE.exec(path))) return { kind: 'moves', studyId: lower(m[1]) };
    if ((m = COMMENTS_RE.exec(path))) return { kind: 'comments', studyId: lower(m[1]) };
    if (path === '/beta/openings/courses') return { kind: 'catalog' };
    if (path === '/beta/users/current/access') return { kind: 'access' };
    return null;
  }

  const enc = encodeURIComponent;
  function accessUrl() { return API_BASE + '/users/current/access'; }
  function catalogUrl() { return API_BASE + '/openings/courses'; }
  function courseUrl(cid) { return API_BASE + '/openings/courses/' + enc(cid); }
  function treeUrl(cid) { return API_BASE + '/openings/courses/' + enc(cid) + '/tree'; }
  function movesUrl(sid) { return API_BASE + '/openings/courses/studies/' + enc(sid) + '/moves'; }
  function commentsUrl(sid) { return API_BASE + '/openings/courses/studies/' + enc(sid) + '/comments'; }
  function siteCourseUrl(cid) { return SITE_ORIGIN + '/courses/' + cid; }

  // ---- Antworten lesen ----

  function listOf(j, keys) {
    if (Array.isArray(j)) return j;
    if (!j || typeof j !== 'object') return null;
    for (const k of keys) if (Array.isArray(j[k])) return j[k];
    return null;
  }

  /** Zugang: true = Abo, false = kein Abo (Free-Modus), null = Form unbekannt. */
  function parseAccess(input) {
    const j = parseJson(input);
    if (!j || typeof j !== 'object' || typeof j.mode !== 'string') return null;
    return j.mode === 'subscription';
  }

  /** Kursverzeichnis → [{ id, name }] (Reihenfolge der Seite) oder null. */
  function parseCatalog(input) {
    const a = listOf(parseJson(input), ['courses', 'data', 'items']);
    if (!a) return null;
    const out = [], seen = new Set();
    for (const c of a) {
      if (!c || !isUuid(c.id)) continue;
      const id = lower(c.id);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name: nameOf(c.name) || null });
    }
    return out;
  }

  /** Kurs-Metadaten → { id, name } oder null. */
  function parseCourseMeta(input) {
    const j = parseJson(input);
    const c = j && typeof j === 'object' && !Array.isArray(j) ? (j.course && j.course.id ? j.course : j) : null;
    if (!c || !isUuid(c.id)) return null;
    return { id: lower(c.id), name: nameOf(c.name) || null };
  }

  function ord(x, i) { const n = Number(x && x.index); return Number.isFinite(n) ? n : i; }

  /**
   * Kursstruktur (/tree) → { chapters: [{ id, name, order }], studies: [{ id, name, chapterId, chapterName, order, pos,
   * fetchable, model }] } in Kursreihenfolge, oder null. fetchable = nicht nur Video-Kacheln; pos = 1-basierte Stelle unter
   * den fetchable-Studies; model = Musterpartie (Kapitel- oder Study-Name „Model Game(s)").
   */
  function parseTree(input) {
    const chs = listOf(parseJson(input), ['chapters']);
    if (!chs) return null;
    const chapters = chs.filter((c) => c && c.id).map((c, i) => ({ c, order: ord(c, i) })).sort((a, b) => a.order - b.order);
    const studies = [];
    let pos = 0;
    for (const { c, order } of chapters) {
      const ss = (Array.isArray(c.studies) ? c.studies : []).filter((s) => s && s.id)
        .map((s, i) => ({ s, order: ord(s, i) })).sort((a, b) => a.order - b.order);
      for (const { s, order: so } of ss) {
        const tiles = Array.isArray(s.tiles) ? s.tiles : null;
        const nurVideo = !!(tiles && tiles.length && tiles.every((t) => t && String(t.kind || '').toLowerCase() === 'video'));
        const fetchable = !nurVideo;
        const study = { id: lower(s.id), name: nameOf(s.name), chapterId: lower(c.id), chapterName: nameOf(c.name), order: so,
          pos: fetchable ? ++pos : null, fetchable, model: fetchable && (MODEL_RE.test(nameOf(c.name)) || MODEL_RE.test(nameOf(s.name))) };
        if (tiles && tiles.some((t) => t && String(t.kind || '').toLowerCase() === 'video')) study.video = true;   // für die Video-Liste (1.92.0)
        studies.push(study);
      }
    }
    return { chapters: chapters.map(({ c, order }) => ({ id: lower(c.id), name: nameOf(c.name), order })), studies };
  }

  function isEdgeMap(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
    return Object.keys(o).every((k) => Array.isArray(o[k]));
  }

  function shapeOf(kind) {
    if (kind === 'access') return (o) => typeof o.mode === 'string';
    if (kind === 'catalog') return (o) => !!parseCatalog(o);
    if (kind === 'course') return (o) => !!parseCourseMeta(o);
    if (kind === 'tree') return (o) => !!parseTree(o);
    if (kind === 'moves' || kind === 'comments') return (o) => isEdgeMap(o);
    if (kind === 'study') return (o) => isEdgeMap(o.moves) && isEdgeMap(o.comments);
    return () => true;
  }

  /**
   * Prüft eine Antwort ('access'|'catalog'|'course'|'tree'|'moves'|'comments'|'study'). null = in Ordnung, sonst { reason,
   * status, message, banned, snippet } wie bei chess.com/old.chessly (checkRpcResponse aus lib/chesscom-course.js).
   * Das Verzeichnis darf ein Array sein: es wird für die Prüfung in { courses } gelegt.
   */
  function checkResponse(kind, text, status, Cc, Crawl, cfMitigated) {
    let t = text;
    const code = status == null ? 200 : Number(status);
    if (kind === 'catalog' && code >= 200 && code < 300) {
      const j = parseJson(text);
      if (Array.isArray(j)) t = JSON.stringify({ courses: j });
    }
    if (kind === 'tree' && code >= 200 && code < 300) {
      const j = parseJson(text);
      if (Array.isArray(j)) t = JSON.stringify({ chapters: j });
    }
    return Cc.checkRpcResponse(shapeOf(kind), t, status, Crawl, cfMitigated);
  }

  // ---- Study → PGN ----

  function fenTeile(fen) {
    const t = String(fen || '').trim().split(/\s+/).filter(Boolean);
    if (!t.length) return START_FEN.split(' ');
    while (t.length < 4) t.push('-');
    if (t.length === 4) t.push('0', '1');
    else if (t.length === 5) t.push('1');
    return t.slice(0, 6);
  }
  function fen4(fen) { return fenTeile(fen).slice(0, 4).join(' '); }
  function istGrundstellung(fen) { return fen4(fen) === fen4(START_FEN); }
  function headerValue(v) { return String(v == null ? '' : v).replace(/[\\"]/g, (c) => '\\' + c).replace(/[\r\n]+/g, ' '); }
  function kopfzeilen(paare) {
    return paare.filter(([, v]) => v !== '' && v != null).map(([k, v]) => '[' + k + ' "' + headerValue(v) + '"]').join('\n');
  }
  function zugText(fen, san, zeigen) {
    const t = fenTeile(fen);
    const nr = Number(t[5]) || 1;
    if (t[1] === 'b') return zeigen ? nr + '... ' + san : san;
    return nr + '. ' + san;
  }

  // Pfeile: Format nie gesehen (immer null) — angenommen werden Felder-Paare als Text ('e2e4', 'e2-e4') oder Objekte
  // { from, to, color }; rot/threat → R, sonst G. Unbekanntes fällt still weg.
  function pfeile(arrows) {
    const out = { Threats: [], Opportunities: [] };
    const add = (x, rot) => {
      let s = null;
      if (typeof x === 'string') s = x;
      else if (x && typeof x === 'object' && x.from && x.to) s = String(x.from) + String(x.to);
      if (!s) return;
      const r = rot || !!(x && typeof x === 'object' && /red|threat/i.test(String(x.color || x.kind || x.type || '')));
      (r ? out.Threats : out.Opportunities).push(String(s).replace(/^([a-h][1-8])-?([a-h][1-8])$/i, '$1$2').replace(/^([a-h][1-8])([a-h][1-8])$/i, '$1-$2'));
    };
    if (Array.isArray(arrows)) arrows.forEach((x) => add(x, false));
    else if (arrows && typeof arrows === 'object') {
      for (const x of (Array.isArray(arrows.threats) ? arrows.threats : [])) add(x, true);
      for (const x of (Array.isArray(arrows.opportunities) ? arrows.opportunities : [])) add(x, false);
    }
    return out;
  }

  /** Kommentare einer Stellung (Liste der Antwort) → Knoten in der Form von old.chessly ({ Comments: [{ Text, Arrows, Highlights }] }). */
  function alsKnoten(liste) {
    const Comments = [];
    for (const c of (Array.isArray(liste) ? liste : [])) {
      if (!c || typeof c !== 'object') continue;
      const h = c.highlights && typeof c.highlights === 'object' ? c.highlights : {};
      Comments.push({
        Text: typeof c.text === 'string' ? c.text : '',
        Arrows: pfeile(c.arrows),
        Highlights: { Threats: Array.isArray(h.threats) ? h.threats : [], Opportunities: Array.isArray(h.opportunities) ? h.opportunities : [] },
      });
    }
    return { Comments };
  }

  /**
   * Graph einer Study: Kanten je Stellung (nach san zusammengefasst, Reihenfolge = kleinster variationIndex), Varianten
   * (id → index), Kommentar je Stellung. Schlüssel werden genau und über die ersten vier FEN-Felder gefunden.
   */
  function graphOf(movesIn, commentsIn, Chess) {
    const moves = parseJson(movesIn);
    if (!isEdgeMap(moves)) return null;
    const comments = parseJson(commentsIn);
    const kAlle = new Map(), k4 = new Map();
    for (const key of Object.keys(moves)) { kAlle.set(key, key); if (!k4.has(fen4(key))) k4.set(fen4(key), key); }
    const find = (fen) => (kAlle.has(fen) ? fen : (k4.get(fen4(fen)) || null));
    const komm = new Map();
    if (comments && typeof comments === 'object' && !Array.isArray(comments)) {
      for (const [k, v] of Object.entries(comments)) {
        if (!Array.isArray(v) || !v.length) continue;
        komm.set(k, v);
        if (!komm.has('4|' + fen4(k))) komm.set('4|' + fen4(k), v);
      }
    }
    const kommentar = (fen, extra) => Ly.nodeComment(alsKnoten(komm.get(fen) || komm.get('4|' + fen4(fen))), extra);
    const ChessCtor = typeof Chess === 'function' ? Chess : null;
    const cache = new Map();
    function spielbar(fen, san) {
      if (!ChessCtor) return true;
      const k = fen + '|' + san;
      if (cache.has(k)) return cache.get(k);
      let ok = false;
      try {
        const b = new ChessCtor();
        ok = !(typeof b.load === 'function' && !b.load(fenTeile(fen).join(' '))) && !!b.move(san, { sloppy: true });
      } catch (e) { ok = false; }
      cache.set(k, ok);
      return ok;
    }
    const varianten = new Map();       // variationId → kleinster variationIndex
    const ziele = new Set();
    for (const [key, edges] of Object.entries(moves)) {
      for (const e of edges) {
        if (!e || typeof e.san !== 'string' || !e.san.trim() || typeof e.nextFen !== 'string') continue;
        ziele.add(fen4(e.nextFen));
        if (e.variationId != null) {
          const vid = String(e.variationId);
          const ix = Number(e.variationIndex);
          const alt = varianten.get(vid);
          if (alt == null || (Number.isFinite(ix) && ix < alt)) varianten.set(vid, Number.isFinite(ix) ? ix : Infinity);
        }
      }
      void key;
    }
    function kanten(fen) {
      const key = find(fen);
      if (!key) return [];
      const bySan = new Map();
      for (const e of moves[key]) {
        if (!e || typeof e.san !== 'string' || !e.san.trim() || typeof e.nextFen !== 'string') continue;
        const san = e.san.trim();
        const ix = Number.isFinite(Number(e.variationIndex)) ? Number(e.variationIndex) : Infinity;
        const alt = bySan.get(san);
        if (!alt) bySan.set(san, { san, nextFen: e.nextFen, ix, vids: new Set(e.variationId != null ? [String(e.variationId)] : []) });
        else { if (ix < alt.ix) alt.ix = ix; if (e.variationId != null) alt.vids.add(String(e.variationId)); }
      }
      return [...bySan.values()].sort((a, b) => a.ix - b.ix);
    }
    // Startstellungen: Schlüssel ohne eingehende Kante, sortiert nach kleinstem variationIndex.
    // Liegt jede Stellung auf einem Kreis (Zugwiederholung zurück zum Anfang), gilt der erste Schlüssel der Antwort als Start.
    const mitKanten = Object.keys(moves).filter((k) => moves[k].length);
    const frei = mitKanten.filter((k) => !ziele.has(fen4(k)));
    const starts = (frei.length ? frei : mitKanten.slice(0, 1))
      .map((k) => ({ k, ix: Math.min(...kanten(k).map((e) => e.ix)) })).sort((a, b) => a.ix - b.ix).map((x) => x.k);
    return { moves, find, kanten, kommentar, spielbar, varianten, starts };
  }

  /**
   * Study (moves + comments) → { studyId, name, kind: 'study'|'model', games: [{ lessonId, line, pgn }], moves, skipped,
   * truncated } oder null (Antwort ohne Zugkarte).
   * Je Variante EINE Partie: von ihrer Startstellung aus immer der Kante dieser variationId folgen (eine Stellung auf dem Weg
   * wird nicht zweimal betreten); fehlen variationIds, je Blatt des zusammengefassten Graphen eine Partie. Gleiche
   * Zugfolgen innerhalb der Study zählen einmal. Musterpartie (opts.model): EINE Partie mit Nebenlinien als PGN-Varianten.
   * opts: { studyId, studyName, chapterName, courseName, courseId, pos, model, Chess }.
   */
  function studyToGames(movesIn, commentsIn, opts) {
    const o = opts || {};
    const g = graphOf(movesIn, commentsIn, o.Chess);
    if (!g || !Ly) return null;
    const studyId = lower(o.studyId || '');
    const name = nameOf(o.studyName) || 'Study';
    const res = { studyId, lessonId: studyId, name, kind: o.model ? 'model' : 'study', games: [], moves: 0, skipped: 0, truncated: false };
    if (!g.starts.length) return res;
    const grundKopf = () => [
      ['Event', o.courseName || '?'],
      ['Site', o.courseId ? siteCourseUrl(o.courseId) : ''],
      ['Date', '????.??.??'],
    ];
    const setupOf = (fen) => (istGrundstellung(fen) ? [] : [['SetUp', '1'], ['FEN', fenTeile(fen).join(' ')]]);

    if (o.model) {
      const start = g.starts[0];
      const kinder = (k, auf) => {
        const out = [];
        let verworfen = 0;
        for (const e of g.kanten(k.fen)) {
          const id = fen4(e.nextFen);
          if (auf.has(id)) continue;
          if (g.spielbar(k.fen, e.san)) out.push({ id, san: e.san, fen: e.nextFen }); else verworfen++;
        }
        return { out, verworfen };
      };
      const p = Ly.gameWithVariations({ id: fen4(start), fen: start }, kinder, (k) => g.kommentar(k.fen));
      const wk = g.kommentar(start);
      const tokens = (wk ? ['{ ' + wk + ' }'] : []).concat(p.tokens);
      res.moves += p.moves; res.skipped += p.skipped;
      const kopf = grundKopf().concat([
        ['Round', o.pos != null ? String(o.pos) : ''],
        ['White', name], ['Black', MODEL_CHAPTER], ['Result', '*'],
        [ID_TAG, studyId], ['ChesslyLessonType', 'ModelGame'],
      ], Cc.partialHeader(res), setupOf(start));
      res.games.push({ lessonId: studyId, line: 1, model: true, pgn: kopfzeilen(kopf) + '\n\n' + (tokens.length ? tokens.join(' ') + ' ' : '') + '*' });
      return res;
    }

    // Wege sammeln: [{ start, schritte: [{ san, fen (davor), next }], index, vid }]
    const wege = [];
    const gehe = (start, waehle) => {
      const schritte = [];
      const weg = new Set([fen4(start)]);
      let akt = start;
      for (let n = 0; n < 2000; n++) {
        const k = waehle(akt);
        if (!k || weg.has(fen4(k.nextFen))) break;
        if (!g.spielbar(akt, k.san)) { res.skipped++; break; }
        schritte.push({ san: k.san, fen: akt, next: k.nextFen });
        weg.add(fen4(k.nextFen));
        akt = k.nextFen;
      }
      return schritte;
    };
    if (g.varianten.size) {
      const vs = [...g.varianten.entries()].sort((a, b) => a[1] - b[1]);
      for (const [vid, ix] of vs) {
        if (wege.length >= MAX_LINES) { res.truncated = true; break; }
        // Start der Variante: Stellung mit einer Kante dieser Variante, die keine Kante dieser Variante erreicht.
        const eigene = Object.keys(g.moves).filter((k) => g.moves[k].some((e) => e && String(e.variationId) === vid));
        const erreicht = new Set();
        for (const k of eigene) for (const e of g.moves[k]) if (e && String(e.variationId) === vid && typeof e.nextFen === 'string') erreicht.add(fen4(e.nextFen));
        const start = eigene.find((k) => !erreicht.has(fen4(k))) || eigene[0];
        if (!start) continue;
        const schritte = gehe(start, (fen) => {
          const key = g.find(fen);
          const e = key ? g.moves[key].find((x) => x && String(x.variationId) === vid && typeof x.san === 'string' && x.san.trim()) : null;
          return e ? { san: e.san.trim(), nextFen: e.nextFen } : null;
        });
        if (schritte.length) wege.push({ start, schritte, index: Number.isFinite(ix) ? ix : null, vid });
      }
    } else {
      // Ohne Varianten-Ids: alle Wege Wurzel → Blatt über den zusammengefassten Graphen.
      for (const start of g.starts) {
        const pfad = [];
        const auf = new Set([fen4(start)]);
        const tiefe = (fen) => {
          if (wege.length >= MAX_LINES) { res.truncated = true; return; }
          const ks = g.kanten(fen).filter((k) => !auf.has(fen4(k.nextFen)) && (g.spielbar(fen, k.san) || (res.skipped++, false)));
          if (!ks.length) { if (pfad.length) wege.push({ start, schritte: pfad.slice(), index: null, vid: null }); return; }
          for (const k of ks) {
            pfad.push({ san: k.san, fen, next: k.nextFen }); auf.add(fen4(k.nextFen));
            tiefe(k.nextFen);
            pfad.pop(); auf.delete(fen4(k.nextFen));
          }
        };
        tiefe(start);
      }
    }

    const gesehen = new Set();
    const linien = [];
    for (const w of wege) {
      const key = fen4(w.start) + '|' + w.schritte.map((s) => s.san).join(' ');
      if (gesehen.has(key)) continue;
      gesehen.add(key);
      const wk = g.kommentar(w.start);
      const tokens = wk ? ['{ ' + wk + ' }'] : [];
      let zeigen = true;
      for (const s of w.schritte) {
        tokens.push(zugText(s.fen, s.san, zeigen)); zeigen = false;
        const c = g.kommentar(s.next);
        if (c) { tokens.push('{ ' + c + ' }'); zeigen = true; }
      }
      res.moves += w.schritte.length;
      linien.push({ w, tokens });
    }
    const viele = linien.length > 1;
    linien.forEach(({ w, tokens }, i) => {
      const nr = w.index != null ? w.index : i + 1;
      const kopf = grundKopf().concat([
        ['Round', o.pos != null ? o.pos + '.' + (i + 1) : String(i + 1)],
        ['White', viele ? name + ' · Variation ' + nr : name],
        ['Black', nameOf(o.chapterName)], ['Result', '*'],
        [ID_TAG, studyId], [LINE_TAG, String(i + 1)], ['ChesslyLessonType', 'Study'],
        [VAR_TAG, w.vid || ''],
      ], Cc.partialHeader(res), setupOf(w.start));
      res.games.push({ lessonId: studyId, line: i + 1, model: false, pgn: kopfzeilen(kopf) + '\n\n' + (tokens.length ? tokens.join(' ') + ' ' : '') + '*' });
    });
    return res;
  }

  /** Repertoire-Art aus dem Kursnamen (alle Chessly-2.0-Kurse sind Eröffnungskurse, außer der Name sagt etwas anderes). */
  function kindOf(name) { return Ly ? Ly.kindOf('', name) : 'opening'; }


  // ---- Nicht-Eröffnungskurse (non-opening-courses, v1.82.0) ----
  // Mitschnitt 19.12.2026 (CHESSLY.md, Abschnitt „chessly.com non-opening-courses"): eigene API unter /beta/legacy/… —
  // die alten Chessly-1.0-Kurse (Taktik, Mittelspiel, Endspiel) in camelCase:
  // - GET /legacy/courses → [{ id, name, shortName, description, imageUrl, tags: ['Middlegame'|'Endgame'|'Beginners'|…] }]
  // - GET /legacy/courses/<kurs> → dieselben Felder; GET /legacy/courses/<kurs>/chapters → [{ id, name }]
  // - GET /legacy/courses/chapters/<kapitel>/lessons → [{ id, name, type }], type = VIDEO, STUDY, DRILL_AND_PRACTICE,
  //   VANILLA_QUIZ, MOVE_QUIZ, SAN_QUIZ, SPOTTER_QUIZ
  // - GET /legacy/courses/lessons/<lektion> → { id, name, type, videoVimeoId, study, drill, quiz } (genau eins gefüllt):
  //   study/drill = { rootNodeId, movesGraph: { id: { san, afterMoveFen, parentNodeId, adjacentNodeIds, comments[{ text,
  //   arrows, highlights }], errorMessages? } }, studentColor?, withFirstAutoMove?, completionComments? } — dieselbe Form wie
  //   old.chessly in PascalCase, deshalb läuft das PGN über lessonToGames aus lib/chessly-course.js;
  //   quiz = { question, answers[], distractors[] ({ text, feedback: { text, arrows, highlights }, comment, afterMoveFen }),
  //   positionFen, arrows, highlights, contextMove: { san, afterMoveFen } }.
  // Ziel in RookHub: ein KURS (target 'course'), nicht ein Repertoire — Wunsch 19.12.2026.
  const LEGACY_PATH_RE = new RegExp('^/non-opening-courses/(' + UUID + ')(?:[/?#]|$)');
  const L_CATALOG_PATH = '/beta/legacy/courses';
  const L_COURSE_RE = new RegExp('^/beta/legacy/courses/(' + UUID + ')$');
  const L_CHAPTERS_RE = new RegExp('^/beta/legacy/courses/(' + UUID + ')/chapters$');
  const L_LESSONS_RE = new RegExp('^/beta/legacy/courses/chapters/(' + UUID + ')/lessons$');
  const L_LESSON_RE = new RegExp('^/beta/legacy/courses/lessons/(' + UUID + ')$');
  const QUIZ_TYPES = Object.freeze(['VANILLA_QUIZ', 'MOVE_QUIZ', 'SAN_QUIZ', 'SPOTTER_QUIZ']);
  const LEGACY_FETCHABLE = Object.freeze(['STUDY', 'DRILL_AND_PRACTICE'].concat(QUIZ_TYPES));
  const LEGACY_ENDPOINTS = Object.freeze({ legacyCatalog: 'ChesslyLicenses', legacyCourse: 'ChesslyCourse',
    legacyChapters: 'ChesslyCourse', legacyLessons: 'ChesslyCourse', legacyLesson: 'ChesslyLesson' });

  /** Kurs-Id aus /non-opening-courses/<uuid>…, klein; sonst null. */
  function legacyCourseFromPath(pathname) {
    const m = LEGACY_PATH_RE.exec(String(pathname || ''));
    return m ? lower(m[1]) : null;
  }

  /** Kurs der Seite: { id, legacy } (Eröffnungskurs /courses/… oder Nicht-Eröffnungskurs) oder null. */
  function courseRefFromPath(pathname) {
    const o = courseFromPath(pathname);
    if (o) return { id: o, legacy: false };
    const l = legacyCourseFromPath(pathname);
    return l ? { id: l, legacy: true } : null;
  }

  /** Legacy-Adressen: { kind: 'legacyCatalog' | 'legacyCourse' | 'legacyChapters' | 'legacyLessons' | 'legacyLesson', … } | null. */
  function classifyLegacyUrl(url) {
    const { origin, path } = splitUrl(url);
    if (origin !== API_ORIGIN) return null;
    let m;
    if (path === L_CATALOG_PATH) return { kind: 'legacyCatalog' };
    if ((m = L_COURSE_RE.exec(path))) return { kind: 'legacyCourse', courseId: lower(m[1]) };
    if ((m = L_CHAPTERS_RE.exec(path))) return { kind: 'legacyChapters', courseId: lower(m[1]) };
    if ((m = L_LESSONS_RE.exec(path))) return { kind: 'legacyLessons', chapterId: lower(m[1]) };
    if ((m = L_LESSON_RE.exec(path))) return { kind: 'legacyLesson', lessonId: lower(m[1]) };
    return null;
  }

  function legacyCatalogUrl() { return API_BASE + '/legacy/courses'; }
  function legacyCourseUrl(cid) { return API_BASE + '/legacy/courses/' + enc(cid); }
  function legacyChaptersUrl(cid) { return API_BASE + '/legacy/courses/' + enc(cid) + '/chapters'; }
  function legacyLessonsUrl(chid) { return API_BASE + '/legacy/courses/chapters/' + enc(chid) + '/lessons'; }
  function legacyLessonUrl(lid) { return API_BASE + '/legacy/courses/lessons/' + enc(lid); }
  function legacySiteUrl(cid) { return SITE_ORIGIN + '/non-opening-courses/' + cid; }

  /** Legacy-Verzeichnis → [{ id, name, tags, legacy: true }] oder null. */
  function parseLegacyCatalog(input) {
    const a = listOf(parseJson(input), ['courses', 'data', 'items']);
    if (!a) return null;
    const out = [], seen = new Set();
    for (const c of a) {
      if (!c || !isUuid(c.id)) continue;
      const id = lower(c.id);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name: nameOf(c.name) || null, tags: Array.isArray(c.tags) ? c.tags.map(String) : [], legacy: true });
    }
    return out;
  }

  /** Legacy-Kurs → { id, name, tags } oder null. */
  function parseLegacyCourse(input) {
    const j = parseJson(input);
    if (!j || typeof j !== 'object' || Array.isArray(j) || !isUuid(j.id)) return null;
    return { id: lower(j.id), name: nameOf(j.name) || null, tags: Array.isArray(j.tags) ? j.tags.map(String) : [] };
  }

  /** Kapitel → [{ id, name, order }] oder null. */
  function parseLegacyChapters(input) {
    const a = listOf(parseJson(input), ['chapters']);
    if (!a) return null;
    return a.filter((c) => c && isUuid(c.id)).map((c, i) => ({ id: lower(c.id), name: nameOf(c.name), order: ord(c, i) }));
  }

  /** Lektionen eines Kapitels → [{ id, name, type }] oder null. */
  function parseLegacyLessons(input) {
    const a = listOf(parseJson(input), ['lessons']);
    if (!a) return null;
    return a.filter((l) => l && isUuid(l.id)).map((l) => ({ id: lower(l.id), name: nameOf(l.name), type: String(l.type || '').toUpperCase() }));
  }

  /**
   * Kapitel + Lektionslisten (Map Kapitel-Id → Liste) → Kursstruktur in derselben Form wie parseTree: { legacy: true,
   * chapters, studies: [{ id, name, type, chapterId, chapterName, chapterNo, order, pos, fetchable, model }], complete }.
   * fetchable = Study, Drill und die vier Quizarten (Videos nie); complete = für jedes Kapitel liegt die Lektionsliste vor.
   */
  function legacyTree(chapters, lessonsByChapter) {
    const chs = (chapters || []).slice().sort((a, b) => a.order - b.order);
    const studies = [];
    let pos = 0, complete = true;
    chs.forEach((c, ci) => {
      const ls = lessonsByChapter && lessonsByChapter.get ? lessonsByChapter.get(c.id) : null;
      if (!ls) { complete = false; return; }
      ls.forEach((l, i) => {
        const fetchable = LEGACY_FETCHABLE.includes(l.type);
        studies.push({ id: l.id, name: l.name, type: l.type, chapterId: c.id, chapterName: c.name, chapterNo: ci + 1, order: i,
          pos: fetchable ? ++pos : null, fetchable, model: fetchable && (MODEL_RE.test(c.name) || MODEL_RE.test(l.name)) });
      });
    });
    return { legacy: true, chapters: chs, studies, complete };
  }

  function isLegacyLesson(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o) || !isUuid(o.id) || typeof o.type !== 'string') return false;
    const t = o.type.toUpperCase();
    if (t === 'VIDEO') return true;
    if (t === 'STUDY') return !!(o.study && o.study.movesGraph && typeof o.study.movesGraph === 'object');
    if (t === 'DRILL_AND_PRACTICE') return !!(o.drill && o.drill.movesGraph && typeof o.drill.movesGraph === 'object');
    if (QUIZ_TYPES.includes(t)) return !!(o.quiz && typeof o.quiz === 'object');
    // Unbekannte Art: Form passt, solange eines der Inhaltsfelder da ist (wird dann übersprungen).
    return 'study' in o || 'drill' in o || 'quiz' in o;
  }

  function legacyShapeOf(kind) {
    if (kind === 'legacyCatalog') return (o) => !!parseLegacyCatalog(o.items || o);
    if (kind === 'legacyCourse') return (o) => !!parseLegacyCourse(o);
    if (kind === 'legacyChapters') return (o) => !!parseLegacyChapters(o.items || o);
    if (kind === 'legacyLessons') return (o) => !!parseLegacyLessons(o.items || o);
    if (kind === 'legacyLesson') return (o) => isLegacyLesson(o);
    return () => true;
  }

  /** Prüfung einer Legacy-Antwort (wie checkResponse; Arrays werden für die Prüfung in { items } gelegt). */
  function checkLegacyResponse(kind, text, status, Cc, Crawl, cfMitigated) {
    let t = text;
    const code = status == null ? 200 : Number(status);
    if (code >= 200 && code < 300) {
      const j = parseJson(text);
      if (Array.isArray(j)) t = JSON.stringify({ items: j });
    }
    return Cc.checkRpcResponse(legacyShapeOf(kind), t, status, Crawl, cfMitigated);
  }

  // camelCase → PascalCase der old.chessly-Form (Kommentare, Pfeile, Markierungen, Hinweise).
  function grossMarken(m) {
    if (!m || typeof m !== 'object') return null;
    return { Threats: Array.isArray(m.threats) ? m.threats : [], Opportunities: Array.isArray(m.opportunities) ? m.opportunities : [] };
  }
  function grossKommentare(a) {
    return (Array.isArray(a) ? a : []).filter((c) => c && typeof c === 'object')
      .map((c) => ({ Text: typeof c.text === 'string' ? c.text : '', Arrows: grossMarken(c.arrows), Highlights: grossMarken(c.highlights) }));
  }
  function grossGraph(d) {
    const G = {};
    for (const [id, n] of Object.entries(d.movesGraph || {})) {
      if (!n || typeof n !== 'object') continue;
      G[id] = {
        SAN: typeof n.san === 'string' ? n.san : null, AfterMoveFEN: n.afterMoveFen || null, ParentNodeID: n.parentNodeId,
        AdjacentNodeIDs: Array.isArray(n.adjacentNodeIds) ? n.adjacentNodeIds.map(String) : [],
        Comments: grossKommentare(n.comments),
        ErrorMessages: (Array.isArray(n.errorMessages) ? n.errorMessages : []).map((e) => ({ Text: e && e.text })),
      };
    }
    return { RootNodeID: d.rootNodeId, MovesGraph: G,
      CompletionComments: (Array.isArray(d.completionComments) ? d.completionComments : []).map((c) => ({ Text: c && c.text })) };
  }

  function setzeKopf(pgn, tag, wert) {
    const re = new RegExp('^\\[' + tag + ' "[^"]*"\\]$', 'm');
    const zeile = '[' + tag + ' "' + headerValue(wert) + '"]';
    return re.test(pgn) ? pgn.replace(re, () => zeile) : pgn.replace(/^(\[Event "[^"]*"\])$/m, (z) => z + '\n' + zeile);
  }

  // Ein Quiz-Kommentar: Frage bzw. Rückmeldung mit [%csl]/[%cal].
  function quizKommentar(text, marken, extra) {
    const node = { Comments: [{ Text: text || '', Arrows: grossMarken(marken && marken.arrows), Highlights: grossMarken(marken && marken.highlights) }] };
    return Ly.nodeComment(node, extra);
  }

  function spielbarIn(Chess, fen, san) {
    if (typeof Chess !== 'function') return fen ? { fen: null } : null;
    try {
      const b = new Chess();
      if (typeof b.load === 'function' && !b.load(fenTeile(fen).join(' '))) return null;
      const m = b.move(String(san || '').trim(), { sloppy: true });
      return m ? { fen: b.fen(), san: m.san, uci: m.from + m.to + (m.promotion || '') } : null;
    } catch (e) { return null; }
  }

  // ---- Quiz für RookHub (v1.83.0): Kopfzeile [RookHubQuiz] = Base64(UTF-8-JSON) ----
  // RookHub ≥ 1.176.0 stellt SAN_/VANILLA_QUIZ als Auswahlfrage und SPOTTER_QUIZ als „Felder anklicken" dar (BookPuzzle.Quiz).
  // Form: { v: 1, kind: 'choice'|'squares', question, shapes, options: [{ text, correct, feedback, shapes, move? }],
  //         squares: [..], feedbackCorrect, feedbackWrong, shapesCorrect, shapesWrong }. Shapes wie BookPuzzle.MoveShapes
  // ({ o, d?, b }): threats rot, opportunities grün.
  const QUIZ_TAG = 'RookHubQuiz';
  const FORMAT_TAG = 'ChesslyFormat';
  const LEGACY_FORMAT = 2;
  const SQ_RE = /^[a-h][1-8]$/;
  function quizText(s) { return String(s == null ? '' : s).replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').trim(); }
  function quizShapes(arrows, highlights) {
    const out = [];
    const pfeil = (x, b) => {
      const m = /^([a-h][1-8])\s*-?\s*([a-h][1-8])$/i.exec(String(x || '').trim());
      if (m) out.push({ o: m[1].toLowerCase(), d: m[2].toLowerCase(), b });
    };
    const feld = (x, b) => { const s = String(x || '').trim().toLowerCase(); if (SQ_RE.test(s)) out.push({ o: s, b }); };
    const a = arrows && typeof arrows === 'object' ? arrows : {};
    const h = highlights && typeof highlights === 'object' ? highlights : {};
    for (const x of (Array.isArray(a.threats) ? a.threats : [])) pfeil(x, 'red');
    for (const x of (Array.isArray(a.opportunities) ? a.opportunities : [])) pfeil(x, 'green');
    for (const x of (Array.isArray(h.threats) ? h.threats : [])) feld(x, 'red');
    for (const x of (Array.isArray(h.opportunities) ? h.opportunities : [])) feld(x, 'green');
    return out;
  }
  // Eigene Umsetzung: in jeder Welt (Content-Script, Node-Test, vm ohne btoa/Buffer) gleich.
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function base64Utf8(s) {
    const bytes = [];
    for (const ch of String(s)) {
      const c = ch.codePointAt(0);
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
      out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? B64[n & 63] : '=');
    }
    return out;
  }

  /** Quiz-Lektion → RookHub-Quizobjekt (oder null für MOVE_QUIZ/Unbekanntes). fragFen = Stellung nach dem contextMove. */
  function quizObjekt(lesson, fragFen, Chess) {
    const q = lesson.quiz || {};
    const typ = String(lesson.type || '').toUpperCase();
    const fb = (a) => (a && a.feedback && typeof a.feedback === 'object' ? a.feedback : {});
    const answers = (Array.isArray(q.answers) ? q.answers : []).filter((a) => a && typeof a.text === 'string');
    const distractors = (Array.isArray(q.distractors) ? q.distractors : []).filter((a) => a && typeof a.text === 'string');
    const basis = { v: 1, question: quizText(q.question), shapes: quizShapes(q.arrows, q.highlights) };
    if (typ === 'SAN_QUIZ' || typ === 'VANILLA_QUIZ') {
      const option = (a, correct) => {
        const text = a.text.trim();
        const o = { text: typ === 'SAN_QUIZ' && a.comment ? text + ', ' + quizText(a.comment) : text, correct,
          feedback: quizText(fb(a).text), shapes: quizShapes(fb(a).arrows, fb(a).highlights) };
        if (typ === 'SAN_QUIZ' && fragFen) { const z = spielbarIn(Chess, fragFen, text); if (z && z.uci) o.move = z.uci; }
        return o;
      };
      const options = answers.map((a) => option(a, true)).concat(distractors.filter((d) => d.text.trim() !== '*').map((d) => option(d, false)));
      if (!options.length || !options.some((o) => o.correct)) return null;
      return Object.assign(basis, { kind: 'choice', options });
    }
    if (typ === 'SPOTTER_QUIZ') {
      const a = answers[0];
      const squares = a ? [...new Set(a.text.split(/[^a-h1-8]+/i).map((x) => x.toLowerCase()).filter((x) => SQ_RE.test(x)))] : [];
      if (!squares.length) return null;
      const sonst = distractors.find((d) => d.text.trim() === '*');
      return Object.assign(basis, { kind: 'squares', squares, feedbackCorrect: quizText(fb(a).text), shapesCorrect: quizShapes(fb(a).arrows, fb(a).highlights),
        feedbackWrong: sonst ? quizText(fb(sonst).text) : '', shapesWrong: sonst ? quizShapes(fb(sonst).arrows, fb(sonst).highlights) : [] });
    }
    return null;
  }

  function farbeAmZug(fen) { const t = fenTeile(fen); return t[1] === 'b' ? 'black' : 'white'; }

  /** Kopfzeile [ChesslyFormat] einer Partie (0 = alt, vor v1.83.0). */
  function formatOf(game) { const m = /^\s*\[ChesslyFormat\s+"(\d+)"\]/m.exec(String(game || '')); return m ? Number(m[1]) : 0; }

  /**
   * Wie lessonIdsInPgn, aber für Nicht-Eröffnungskurse: nur Partien im aktuellen Format (v1.83.0: Zugfolge, Quiz) zählen als
   * geholt — ältere Lektionen holt „Kurs holen" neu, damit RookHub Zugfolge und Auswahlfragen bekommt.
   */
  function legacyLessonIdsInPgn(pgn) {
    const aktuell = Ly.splitGames(pgn).filter((g) => formatOf(g) >= LEGACY_FORMAT);
    return Ly.lessonIdsInPgn(aktuell.join('\n\n'));
  }

  /**
   * Quiz → EINE Partie: Startstellung = positionFen, erster Zug = contextMove (der Zug des Gegners, nach dem die Frage
   * kommt) mit der Frage als Kommentar. MOVE/SAN_QUIZ: die Lösung als Zug mit der Rückmeldung, falsche Züge (distractors mit
   * echtem Zug) als PGN-Varianten mit „Wrong: …"; „*" (jeder andere Zug) als Satz an der Lösung. VANILLA/SPOTTER_QUIZ
   * (Textantworten): „Answer: …" und „Wrong: …" im Kommentar nach der Frage.
   */
  function quizToGame(lesson, o, Chess) {
    const q = lesson.quiz;
    const typ = String(lesson.type || '').toUpperCase();
    const ctx = q.contextMove && typeof q.contextMove.san === 'string' && q.contextMove.san.trim() ? q.contextMove : null;
    let startFen = q.positionFen ? fenTeile(q.positionFen).join(' ') : null;
    let fragFen = startFen;
    const tokens = [];
    const frage = quizKommentar(q.question, { arrows: q.arrows, highlights: q.highlights });
    if (ctx && startFen) {
      const z = spielbarIn(Chess, startFen, ctx.san);
      if (z) {
        tokens.push(zugText(startFen, z.san || ctx.san.trim(), true));
        fragFen = z.fen || (ctx.afterMoveFen ? fenTeile(ctx.afterMoveFen).join(' ') : null);
      } else if (ctx.afterMoveFen) { startFen = fenTeile(ctx.afterMoveFen).join(' '); fragFen = startFen; }
    } else if (ctx && ctx.afterMoveFen) { startFen = fenTeile(ctx.afterMoveFen).join(' '); fragFen = startFen; }
    if (!startFen) return null;
    const answers = Array.isArray(q.answers) ? q.answers.filter((a) => a && typeof a.text === 'string') : [];
    const distractors = Array.isArray(q.distractors) ? q.distractors.filter((a) => a && typeof a.text === 'string') : [];
    const fb = (a) => (a.feedback && typeof a.feedback === 'object' ? a.feedback : {});
    const satz = (vor, a) => [vor + ': ' + Ly.cleanText(a.text) + (a.comment ? ' (' + Ly.cleanText(a.comment) + ')' : ''), Ly.cleanText(fb(a).text)].filter(Boolean).join(' — ');
    let moves = tokens.length;
    const zugArt = typ === 'MOVE_QUIZ' || typ === 'SAN_QUIZ';
    const loesung = zugArt && fragFen ? answers.map((a) => ({ a, z: spielbarIn(Chess, fragFen, a.text) })).find((x) => x.z) : null;
    if (loesung) {
      const sonst = distractors.filter((d) => d.text.trim() === '*').map((d) => 'Other moves: ' + Ly.cleanText(fb(d).text));
      if (frage) tokens.push('{ ' + frage + ' }');
      tokens.push(zugText(fragFen, loesung.z.san || loesung.a.text.trim(), !!frage || !tokens.length)); moves++;
      const lk = quizKommentar(fb(loesung.a).text, fb(loesung.a), (loesung.a.comment ? [loesung.a.comment] : []).concat(sonst));
      if (lk) tokens.push('{ ' + lk + ' }');
      for (const d of distractors) {
        if (d.text.trim() === '*') continue;
        const z = spielbarIn(Chess, fragFen, d.text);
        if (!z) continue;
        const dk = quizKommentar('Wrong: ' + (fb(d).text || ''), fb(d), d.comment ? [d.comment] : null);
        tokens.push('(' + zugText(fragFen, z.san || d.text.trim(), true) + (dk ? ' { ' + dk + ' }' : '') + ')'); moves++;
      }
    } else {
      const extra = answers.map((a) => satz('Answer', a)).concat(distractors.filter((d) => d.text.trim() !== '*').map((d) => satz('Wrong', d)),
        distractors.filter((d) => d.text.trim() === '*' && fb(d).text).map((d) => 'Other answers: ' + Ly.cleanText(fb(d).text)));
      const k = Ly.nodeComment({ Comments: [{ Text: q.question || '', Arrows: grossMarken(q.arrows), Highlights: grossMarken(q.highlights) }] }, extra);
      if (k) tokens.push('{ ' + k + ' }');
    }
    // Wer antwortet: die Seite, die nach dem contextMove am Zug ist (RookHub spielt den Gegnerzug vor, v1.83.0).
    const amZug = farbeAmZug(fragFen || startFen);
    const quiz = quizObjekt(lesson, fragFen, Chess);
    const kopf = [
      ['Event', o.courseName || '?'], ['Site', o.courseId ? legacySiteUrl(o.courseId) : ''], ['Date', '????.??.??'],
      ['Round', o.pos != null ? String(o.pos) : ''], ['White', nameOf(lesson.name) || 'Quiz'], ['Black', nameOf(o.chapterName)],
      ['Result', '*'], [ID_TAG, lower(lesson.id)], ['ChesslyLessonType', 'Quiz'], ['ChesslyQuizType', typ],
      ['SolverColor', amZug], [FORMAT_TAG, String(LEGACY_FORMAT)],
    ].concat(quiz ? [[QUIZ_TAG, base64Utf8(JSON.stringify(quiz))]] : [],
      istGrundstellung(startFen) ? [] : [['SetUp', '1'], ['FEN', startFen]]);
    return { pgn: kopfzeilen(kopf) + '\n\n' + (tokens.length ? tokens.join(' ') + ' ' : '') + '*', moves };
  }

  /**
   * Legacy-Lektion (Antwort von /legacy/courses/lessons/<id>) → { lessonId, name, kind, games: [{ lessonId, line, pgn }],
   * moves, skipped, truncated } oder null (Video, unbekannte Art, kein Inhalt).
   * Study/Drill über lessonToGames (eine Partie je Linie, Drill-Hinweise als „Hint: …"), Quiz als eine Partie (quizToGame).
   * opts: { courseName, courseId, chapterName, pos, model, Chess }.
   */
  function legacyLessonToGames(input, opts) {
    const o = opts || {};
    const j = parseJson(input);
    if (!j || !isUuid(j.id)) return null;
    const typ = String(j.type || '').toUpperCase();
    const lessonId = lower(j.id);
    if (QUIZ_TYPES.includes(typ)) {
      if (!j.quiz || !Ly) return null;
      const g = quizToGame(j, o, o.Chess);
      if (!g) return null;
      return { lessonId, name: nameOf(j.name), kind: 'quiz', games: [{ lessonId, line: 1, model: false, pgn: g.pgn }], moves: g.moves, skipped: 0, truncated: false };
    }
    const teil = typ === 'STUDY' ? j.study : typ === 'DRILL_AND_PRACTICE' ? j.drill : null;
    if (!teil || !teil.movesGraph || !Ly) return null;
    const alt = { Lesson: { ID: j.id, Name: j.name, LessonType: typ } };
    alt.Lesson[typ === 'STUDY' ? 'Study' : 'DrillAndPractice'] = grossGraph(teil);
    const res = Ly.lessonToGames(alt, { courseName: o.courseName, courseId: null, moduleName: o.chapterName, pos: o.pos, model: o.model, Chess: o.Chess });
    if (!res) return null;
    const site = o.courseId ? legacySiteUrl(o.courseId) : '';
    // v1.83.0 (chessly-Verhalten, im Browser nachgesehen 20.12.2026): Drill = der Gegnerzug wird vorgespielt, der Lernende
    // spielt studentColor → [SolverColor]; Study = Durchklicken mit „Weiter", nichts zu lösen → Info-Linie ([%info]).
    const solver = typ === 'DRILL_AND_PRACTICE' && /^[wb]$/i.test(String(teil.studentColor || ''))
      ? (String(teil.studentColor).toLowerCase() === 'w' ? 'white' : 'black') : null;
    for (const g of res.games) {
      if (site) g.pgn = setzeKopf(g.pgn, 'Site', site);
      if (solver) g.pgn = setzeKopf(g.pgn, 'SolverColor', solver);
      g.pgn = setzeKopf(g.pgn, FORMAT_TAG, String(LEGACY_FORMAT));
      if (typ === 'STUDY' && !g.model) g.pgn = g.pgn.replace(/\n\n/, '\n\n{[%info]} ');
    }
    return res;
  }

  /** Kursart für RookHub aus Tags und Name: 'endgame' | 'tactics' | 'opening' | 'middlegame'. */
  function legacyKindOf(name, tags) {
    const t = (Array.isArray(tags) ? tags : []).map((x) => String(x).toLowerCase());
    const n = String(name || '');
    if (t.includes('endgame') || /end\s*game/i.test(n)) return 'endgame';
    if (/tactic|checkmate|mates?\b/i.test(n)) return 'tactics';
    if (/opening/i.test(n)) return 'opening';
    return 'middlegame';
  }

  // ---- Fortsetzen von „Alle Kurse holen" (v1.81.1) ----
  // Stand des Laufs in chrome.storage.local (RUN_KEY): { startedAt, updatedAt, total, done: [Kurs-Ids] }. Nach jedem fertigen
  // Kurs (geholt, schon aktuell, leer) kommt seine Id dazu; ein abgebrochener Kurs bleibt draußen und wird beim Fortsetzen
  // inkrementell nachgeholt (nur die fehlenden Studies). Nach einem vollständigen Lauf wird der Stand gelöscht.
  const RUN_KEY = 'rcChessly2AllRun';
  const RUN_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

  function cleanRun(run) {
    if (!run || typeof run !== 'object' || !Array.isArray(run.done)) return null;
    const done = [...new Set(run.done.filter((id) => isUuid(id)).map((id) => String(id).toLowerCase()))];
    const total = Number(run.total) > 0 ? Math.floor(Number(run.total)) : 0;
    const startedAt = Number(run.startedAt) || 0;
    const updatedAt = Number(run.updatedAt) || startedAt;
    return { startedAt, updatedAt, total, done };
  }

  // Lohnt ein Fortsetzen? → { next, done, total, at } (next = erster offener Kurs, 1-basiert) oder null (kein, leerer,
  // fertiger oder zu alter Lauf).
  function resumeInfo(run, now) {
    const r = cleanRun(run);
    if (!r || !r.total || !r.done.length || r.done.length >= r.total) return null;
    const jetzt = Number(now) || Date.now();
    if (!r.updatedAt || jetzt - r.updatedAt > RUN_MAX_AGE_MS) return null;
    return { next: r.done.length + 1, done: r.done.length, total: r.total, at: r.updatedAt };
  }

  // Neuer Laufstand: fortsetzen (alter, gültiger Stand) oder neu von vorn.
  function startRun(run, resume, now) {
    const jetzt = Number(now) || Date.now();
    const r = resume && resumeInfo(run, jetzt) ? cleanRun(run) : null;
    return r ? Object.assign(r, { updatedAt: jetzt }) : { startedAt: jetzt, updatedAt: jetzt, total: 0, done: [] };
  }

  function markRunDone(run, courseId, now) {
    const id = String(courseId || '').toLowerCase();
    if (id && !run.done.includes(id)) run.done.push(id);
    run.updatedAt = Number(now) || Date.now();
    return run;
  }

  const api = {
    RUN_KEY, RUN_MAX_AGE_MS, resumeInfo, startRun, markRunDone,
    API_ORIGIN, API_BASE, SITE_ORIGIN, START_FEN, ID_TAG, LINE_TAG, VAR_TAG, MODEL_CHAPTER, MAX_LINES, ENDPOINTS,
    courseFromPath, isUuid, classifyUrl, accessUrl, catalogUrl, courseUrl, treeUrl, movesUrl, commentsUrl, siteCourseUrl,
    parseAccess, parseCatalog, parseCourseMeta, parseTree, checkResponse, studyToGames, kindOf,
    mergeCoursePgn: (a, b, c) => Ly.mergeCoursePgn(a, b, c),
    lessonIdsInPgn: (p) => Ly.lessonIdsInPgn(p),
    QUIZ_TYPES, LEGACY_FETCHABLE, LEGACY_ENDPOINTS, legacyCourseFromPath, courseRefFromPath, classifyLegacyUrl,
    legacyCatalogUrl, legacyCourseUrl, legacyChaptersUrl, legacyLessonsUrl, legacyLessonUrl, legacySiteUrl,
    parseLegacyCatalog, parseLegacyCourse, parseLegacyChapters, parseLegacyLessons, legacyTree, checkLegacyResponse,
    legacyLessonToGames, legacyKindOf, legacyLessonIdsInPgn, QUIZ_TAG, FORMAT_TAG, LEGACY_FORMAT,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RepCheckChessly2 = api;
})(typeof self !== 'undefined' ? self : this);
