// old.chessly.com (Chessly 1.0): Kurs-Id aus der Adresse, Erkennen der API-Antworten (Lizenzen, Kursstruktur, Lektion),
// Kursstruktur lesen, Lektionsgraph (MovesGraph) → PGN, Zusammenführen mit dem RookHub-Stand (ohne doppelte Linien) und die
// Prüfung jeder Antwort beim „Kurs holen". Reine Helfer ohne DOM/Netz (Node-getestet, test/chessly-course.test.js); das
// Content-Script chessly-activity.js holt die Daten und spricht mit RookHub. Der geschützte Abruf-Lauf (Pause, Backoff,
// Abbruch) kommt aus lib/chesscom-course.js (runCrawl mit eigener Prüfung).
//
// Mitschnitt 19.12.2026 (~/claude/chessiverse-mitschnitt/CHESSLY.md, Abschnitt „old.chessly.com"):
// - API https://cag.chessly.com (alte Pfade OHNE /beta), Anmeldung nur über das HttpOnly-Session-Cookie der Seite.
// - GET /users/current-user/courses-activity/licenses → { Licenses: [{ ID, UserAccountID, CourseID, CreatedAt }] }.
// - GET /users/current-user/courses/<kurs>/lessons/<lektion> → { Lesson: { ID, Name, CourseModuleID, LessonType, OrderIdx,
//   Study | DrillAndPractice: { RootNodeID, MovesGraph } }, Course: { ID, Name, GameStage, PieceColor, Modules: [{ ID, Name,
//   OrderIdx, IsFree, Lessons: [{ ID, Name, LessonType, OrderIdx }] }] } }.
//   MovesGraph: Knoten-Id → { SAN, AfterMoveFEN, ParentNodeID, AdjacentNodeIDs[], Comments[{ Text, Arrows, Highlights }] };
//   die Wurzel hat SAN null und die Startstellung (Endspiel-/Mittelspielkurse: ≠ Grundstellung). Drills zusätzlich
//   ErrorMessages[{ Text }] je Knoten (Hinweis, wenn der Lernende den Zug nicht findet) und CompletionComments.
//   Arrows/Highlights: { Threats: ['f4-f3' | 'f8'], Opportunities: [...] } oder null.
// - Kursstruktur auch als Next-Data: /_next/data/<buildId>/<locale>/dashboard/courses/<kurs>.json → pageProps.course.
// - Musterpartien: Modul „Chapter N: Model Games" mit STUDY-Lektionen „Study: Model Game N" (E6/B6, E4 New York Style).
// Die Seite selbst ruft die API per XMLHttpRequest (axios), die Next-Data per fetch.
//
// PGN-Form (Wunsch 19.12.2026: wie Chessable-Repertoires EINE Partie je Linie): je Blatt des Graphen eine Partie mit den
// Kommentaren aller Züge auf dem Weg. [Black] = Kapitel (Modulname — RookHub liest das Kapitel aus [Black]), [White] =
// Lektion · Linie n. Musterpartien bleiben EINE Partie je Lektion (mit Nebenlinien als PGN-Varianten) und stehen im
// Kapitel „Model Games" — RookHub zählt solche Kapitel nicht als Repertoire-Linien (TrainingLinesService.IsGamesOrExercisesChapter).

(function (root) {
  'use strict';

  const Cc = root.RepCheckChesscomCourse || (typeof require === 'function' ? require('./chesscom-course.js') : null);

  const API_ORIGIN = 'https://cag.chessly.com';
  const SITE_ORIGIN = 'https://old.chessly.com';
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  // Kopfzeilen mit der Identität einer Lektion im PGN (inkrementelles Holen, Zusammenführen).
  const ID_TAG = 'ChesslyLessonId';
  const ALSO_TAG = 'ChesslyAlsoIn';      // Lektionen, deren Linien in dieser Partie schon enthalten sind (Duplikate)
  const LINE_TAG = 'ChesslyLine';
  const ORDER_TAG = 'ChesslyOrder';      // Stelle im Kurs (Lektion.Linie) — die Reihenfolge; [Round] bleibt je Linie gleich
  const MODEL_CHAPTER = 'Model Games';
  const MAX_LINES = 1000;                // je Lektion — ein entarteter Graph soll das PGN nicht sprengen
  // Spiegel in RookHub: ExtensionController.ExternalUnexpectedEndpoints — nur gemeinsam ändern.
  const ENDPOINTS = Object.freeze({ licenses: 'ChesslyLicenses', course: 'ChesslyCourse', lesson: 'ChesslyLesson' });
  // Lektionsarten mit Zuginhalt. Videos und Quizze (SAN_QUIZ, MOVE_QUIZ, VANILLA_QUIZ, SPOTTER_QUIZ) bleiben draußen.
  const MOVE_TYPES = Object.freeze({ STUDY: 'Study', DRILL_AND_PRACTICE: 'DrillAndPractice' });

  const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
  const PATH_RE = new RegExp('/courses/(' + UUID + ')(?:[/?#]|$)');
  const UUID_RE = new RegExp('^' + UUID + '$');
  const LESSON_RE = new RegExp('^/users/current-user/courses/(' + UUID + ')/lessons/(' + UUID + ')/?$');
  const LICENSES_PATH = '/users/current-user/courses-activity/licenses';
  const COURSE_DATA_RE = new RegExp('/_next/data/[^/]+/(?:[a-zA-Z-]+/)?dashboard/courses/(' + UUID + ')\\.json$');
  const MODEL_RE = /\bmodel\s+games?\b/i;

  function lower(s) { return String(s).toLowerCase(); }

  /** Kurs-Id aus dem Pfad einer old.chessly.com-Seite (`/dashboard/courses/<uuid>…`), klein geschrieben; sonst null. */
  function courseFromPath(pathname) {
    const m = PATH_RE.exec(String(pathname || ''));
    return m ? lower(m[1]) : null;
  }

  function isUuid(s) { return UUID_RE.test(String(s || '')); }

  function splitUrl(url) {
    const m = /^(https?:\/\/[^/?#]+)?([^?#]*)/.exec(String(url || ''));
    return { origin: m && m[1] ? lower(m[1]) : '', path: m ? m[2] : '' };
  }

  /**
   * Art einer Adresse: { kind: 'lesson', courseId, lessonId } | { kind: 'licenses' } | { kind: 'course', courseId } | null.
   * API-Adressen nur auf cag.chessly.com, Next-Data nur relativ oder auf old.chessly.com.
   */
  function classifyUrl(url) {
    const { origin, path } = splitUrl(url);
    if (origin === API_ORIGIN) {
      const m = LESSON_RE.exec(path);
      if (m) return { kind: 'lesson', courseId: lower(m[1]), lessonId: lower(m[2]) };
      if (path.replace(/\/$/, '') === LICENSES_PATH) return { kind: 'licenses' };
      return null;
    }
    if (origin === '' || origin === SITE_ORIGIN) {
      const m = COURSE_DATA_RE.exec(path);
      if (m) return { kind: 'course', courseId: lower(m[1]) };
    }
    return null;
  }

  function lessonUrl(courseId, lessonId) {
    return API_ORIGIN + '/users/current-user/courses/' + encodeURIComponent(courseId) + '/lessons/' + encodeURIComponent(lessonId);
  }

  function licensesUrl() { return API_ORIGIN + LICENSES_PATH; }

  /** Next-Data-Adresse der Kursseite (same-origin); `locale` aus __NEXT_DATA__ (fehlt → ohne Sprachteil). */
  function courseDataUrl(buildId, locale, courseId) {
    if (!buildId || !/^[A-Za-z0-9_-]+$/.test(String(buildId)) || !isUuid(courseId)) return null;
    const loc = locale && /^[a-zA-Z-]+$/.test(String(locale)) ? '/' + locale : '';
    return '/_next/data/' + buildId + loc + '/dashboard/courses/' + courseId + '.json?courseId=' + courseId;
  }

  function parseJson(x) {
    if (x && typeof x === 'object') return x;
    try { return JSON.parse(String(x)); } catch (e) { return null; }
  }

  // ---- Antworten lesen ----

  /** Lizenz-Antwort → Set der Kurs-Ids (klein) oder null, wenn die Form nicht passt. */
  function parseLicenses(input) {
    const j = parseJson(input);
    if (!j || !Array.isArray(j.Licenses)) return null;
    return new Set(j.Licenses.filter((l) => l && l.CourseID).map((l) => lower(l.CourseID)));
  }

  function nameOf(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }

  function courseObject(j) {
    if (!j || typeof j !== 'object') return null;
    if (j.pageProps && j.pageProps.course) return j.pageProps.course;                                  // Next-Data
    if (j.props && j.props.pageProps && j.props.pageProps.course) return j.props.pageProps.course;    // __NEXT_DATA__
    if (j.Course && Array.isArray(j.Course.Modules)) return j.Course;                                  // Lektions-Antwort
    if (Array.isArray(j.Modules) && j.ID) return j;
    return null;
  }

  /** Repertoire-Art in RookHub aus GameStage bzw. Kursname: 'endgame' | 'middlegame' | 'opening'. */
  function kindOf(gameStage, name) {
    const s = String(gameStage || '') + ' ' + String(name || '');
    if (/end\s*game/i.test(s)) return 'endgame';
    if (/middle\s*game/i.test(s)) return 'middlegame';
    return 'opening';
  }

  function isModelGame(moduleName, lessonName) {
    return MODEL_RE.test(String(moduleName || '')) || MODEL_RE.test(String(lessonName || ''));
  }

  /**
   * Kursstruktur (Next-Data, __NEXT_DATA__ der Kursseite oder Course einer Lektions-Antwort) →
   * { id, name, kind, modules: [{ id, name, order, isFree }], lessons: [{ id, name, type, moduleId, moduleName, order,
   *   pos, fetchable, model }] } in Kursreihenfolge, oder null. fetchable = Lektion mit Zügen (Study, Drill); pos = 1-basierte
   * Stelle unter den fetchable-Lektionen; model = Musterpartie.
   */
  function parseCourse(input) {
    const c = courseObject(parseJson(input));
    if (!c || !c.ID || !Array.isArray(c.Modules)) return null;
    const mods = c.Modules.filter((m) => m && m.ID)
      .map((m, i) => ({ id: lower(m.ID), name: nameOf(m.Name), order: Number.isFinite(Number(m.OrderIdx)) ? Number(m.OrderIdx) : i,
        isFree: !!m.IsFree, raw: m }))
      .sort((a, b) => a.order - b.order);
    const lessons = [];
    let pos = 0;
    for (const m of mods) {
      const ls = (Array.isArray(m.raw.Lessons) ? m.raw.Lessons : []).filter((l) => l && l.ID)
        .map((l, i) => ({ l, order: Number.isFinite(Number(l.OrderIdx)) ? Number(l.OrderIdx) : i }))
        .sort((a, b) => a.order - b.order);
      for (const { l, order } of ls) {
        if (l.IsPublished === false) continue;
        const type = String(l.LessonType || '');
        const fetchable = Object.prototype.hasOwnProperty.call(MOVE_TYPES, type);
        lessons.push({ id: lower(l.ID), name: nameOf(l.Name), type, moduleId: m.id, moduleName: m.name, order,
          pos: fetchable ? ++pos : null, fetchable, model: fetchable && isModelGame(m.name, l.Name) });
      }
    }
    return {
      id: lower(c.ID), name: nameOf(c.Name) || null, kind: kindOf(c.GameStage, c.Name),
      modules: mods.map(({ id, name, order, isFree }) => ({ id, name, order, isFree })), lessons,
    };
  }

  /** Zugteil einer Lektions-Antwort: { kind: 'Study'|'DrillAndPractice', data } oder null. */
  function lessonMoves(lesson) {
    if (!lesson || typeof lesson !== 'object') return null;
    const pref = MOVE_TYPES[lesson.LessonType];
    for (const kind of (pref ? [pref] : []).concat(['Study', 'DrillAndPractice'])) {
      const d = lesson[kind];
      if (d && typeof d === 'object' && d.MovesGraph && typeof d.MovesGraph === 'object' && !Array.isArray(d.MovesGraph)
        && d.RootNodeID != null && d.MovesGraph[d.RootNodeID]) return { kind, data: d };
    }
    return null;
  }

  // ---- Prüfung beim „Kurs holen" ----

  function shapeOf(kind) {
    if (kind === 'lesson') return (o) => !!(o.Lesson && o.Lesson.ID && lessonMoves(o.Lesson));
    if (kind === 'licenses') return (o) => Array.isArray(o.Licenses);
    if (kind === 'course') return (o) => !!courseObject(o);
    return () => true;
  }

  /**
   * Prüft eine Antwort ('lesson' | 'licenses' | 'course'). null = in Ordnung, sonst { reason, status, message, banned,
   * snippet } — dieselbe Prüfung wie bei chess.com (Cc = lib/chesscom-course.js, checkRpcResponse mit eigener Form): auth
   * (401: Anmeldung abgelaufen, kein Alarm), challenge (Prüfseite, nie lösen), http / json / error / shape.
   */
  function checkResponse(kind, text, status, Cc, Crawl, cfMitigated) {
    return Cc.checkRpcResponse(shapeOf(kind), text, status, Crawl, cfMitigated);
  }

  // ---- Lektion → PGN ----

  function fenTeile(fen) {
    const t = String(fen || '').trim().split(/\s+/).filter(Boolean);
    if (!t.length) return START_FEN.split(' ');
    while (t.length < 4) t.push('-');
    if (t.length === 4) t.push('0', '1');
    else if (t.length === 5) t.push('1');
    return t.slice(0, 6);
  }

  function istGrundstellung(fen) {
    return fenTeile(fen).slice(0, 4).join(' ') === START_FEN.split(' ').slice(0, 4).join(' ');
  }

  function headerValue(v) { return String(v == null ? '' : v).replace(/[\\"]/g, (c) => '\\' + c).replace(/[\r\n]+/g, ' '); }

  /** Kommentartext: Leerraum zusammengezogen, geschweifte Klammern (in PGN verboten) rund. */
  function cleanText(s) {
    return String(s == null ? '' : s).replace(/[{]/g, '(').replace(/[}]/g, ')').replace(/\s+/g, ' ').trim();
  }

  const FELD = /^[a-h][1-8]$/;
  const PFEIL = /^([a-h][1-8])\s*-?\s*([a-h][1-8])$/;

  /** Pfeile/Markierungen eines Kommentars → { cal: ['Gf4f3', …], csl: ['Rf8', …] } (Threats rot, Opportunities grün). */
  function marks(comment) {
    const cal = [], csl = [];
    for (const [key, f] of [['Threats', 'R'], ['Opportunities', 'G']]) {
      const a = comment && comment.Arrows && Array.isArray(comment.Arrows[key]) ? comment.Arrows[key] : [];
      for (const x of a) { const m = PFEIL.exec(String(x).trim().toLowerCase()); if (m && m[1] !== m[2]) cal.push(f + m[1] + m[2]); }
      const h = comment && comment.Highlights && Array.isArray(comment.Highlights[key]) ? comment.Highlights[key] : [];
      for (const x of h) { const s = String(x).trim().toLowerCase(); if (FELD.test(s)) csl.push(f + s); }
    }
    return { cal, csl };
  }

  /**
   * Kommentar eines Knotens: die Texte des Autors, bei Drills die Hinweise (ErrorMessages, als „Hint: …" — sie stehen am
   * Zug, den der Lernende finden soll), dazu `extra` (CompletionComments am Linienende), vorne [%csl]/[%cal]. '' wenn leer.
   */
  function nodeComment(node, extra) {
    const texte = [], cal = [], csl = [];
    for (const c of (node && Array.isArray(node.Comments) ? node.Comments : [])) {
      const t = cleanText(c && c.Text);
      if (t) texte.push(t);
      const m = marks(c);
      cal.push(...m.cal); csl.push(...m.csl);
    }
    for (const e of (node && Array.isArray(node.ErrorMessages) ? node.ErrorMessages : [])) {
      const t = cleanText(e && e.Text);
      if (t) texte.push('Hint: ' + t);
    }
    for (const t of (extra || [])) { const s = cleanText(t); if (s) texte.push(s); }
    const teile = [];
    const uniq = (a) => [...new Set(a)];
    if (csl.length) teile.push('[%csl ' + uniq(csl).join(',') + ']');
    if (cal.length) teile.push('[%cal ' + uniq(cal).join(',') + ']');
    if (texte.length) teile.push(texte.join(' '));
    return teile.join(' ');
  }

  // Ein Zug als Text: Nummer aus der Stellung davor; "N..." nach einem Kommentar oder am Linien-/Variantenanfang.
  function zugText(parentFen, san, nummerZeigen) {
    const t = fenTeile(parentFen);
    const nr = Number(t[5]) || 1;
    if (t[1] === 'b') return nummerZeigen ? nr + '... ' + san : san;
    return nr + '. ' + san;
  }

  /** Graph einer Lektion lesen: { G, rootId, startFen, kind, drill, ende, endKommentar, child(id, fen, pfad) } oder null. */
  function graphOf(lesson, Chess) {
    const lm = lessonMoves(lesson);
    if (!lm) return null;
    const G = lm.data.MovesGraph;
    const rootId = String(lm.data.RootNodeID);
    const startFen = fenTeile(G[rootId].AfterMoveFEN || START_FEN).join(' ');
    const ChessCtor = typeof Chess === 'function' ? Chess : null;
    const spielbarCache = new Map();
    function spielbar(fen, san) {
      if (!ChessCtor) return true;
      const k = fen + '|' + san;
      if (spielbarCache.has(k)) return spielbarCache.get(k);
      let ok = false;
      try {
        const b = new ChessCtor();
        ok = !(typeof b.load === 'function' && !b.load(fen)) && !!b.move(san, { sloppy: true });
      } catch (e) { ok = false; }
      spielbarCache.set(k, ok);
      return ok;
    }
    // Gültige Kinder: vorhanden, mit SAN, spielbar, nicht schon auf dem Weg (Zugumstellungs-Schleifen).
    function kinder(id, fen, aufDemWeg) {
      const out = [];
      let verworfen = 0;
      for (const raw of (G[id].AdjacentNodeIDs || [])) {
        const c = String(raw);
        const n = G[c];
        if (!n || aufDemWeg.has(c)) continue;
        const san = typeof n.SAN === 'string' ? n.SAN.trim() : '';
        if (!san || !spielbar(fen, san)) { verworfen++; continue; }
        out.push({ id: c, san, node: n, fen: fenTeile(n.AfterMoveFEN).join(' ') });
      }
      return { out, verworfen };
    }
    // Ende der Hauptlinie (erste Kanten) — dort hängen bei Drills die CompletionComments.
    let ende = rootId;
    for (const seen = new Set([rootId]); ;) {
      const next = (G[ende].AdjacentNodeIDs || []).map(String).find((c) => G[c] && !seen.has(c));
      if (!next) break;
      seen.add(next); ende = next;
    }
    const end = (Array.isArray(lm.data.CompletionComments) ? lm.data.CompletionComments : []).map((c) => c && c.Text);
    return { G, rootId, startFen, drill: lm.kind === 'DrillAndPractice', ende, endKommentar: (id) => (id === ende ? end : null), kinder };
  }

  /**
   * Graph als EINE Partie mit Varianten (Musterpartien, auch chessly.com 2.0): ab `start` ({ id, fen }) ist die erste noch nicht
   * geschriebene Kante jeder Stellung die Fortsetzung, die übrigen werden Varianten. Jede Stellung wird einmal ausgeführt;
   * eine Linie belegt ihren ganzen Weg, BEVOR ihre Varianten an die Reihe kommen — mündet eine Variante durch Zugumstellung in
   * sie, endet die Variante mit dem mündenden Zug und nicht die Linie. Züge zurück auf den eigenen Weg (Schleifen) fallen weg.
   * kinder(k, aufDemWeg) → { out: [{ id, san, fen }], verworfen }, kommentar(k) → Text. Ergebnis: { tokens, moves, skipped }.
   */
  function gameWithVariations(start, kinder, kommentar) {
    const res = { moves: 0, skipped: 0 };
    const belegt = new Set([start.id]);
    const linie = (von, vorfahren, zeigen) => {
      const schritte = [];
      const auf = new Set(vorfahren);
      for (let k = von; ;) {
        const { out: ks, verworfen } = kinder(k, auf);
        res.skipped += verworfen;
        if (!ks.length) break;
        const weiter = ks.find((x) => !belegt.has(x.id));
        const zug = weiter || ks[0];
        schritte.push({ fen: k.fen, zug, neben: ks.filter((x) => x !== zug), muendet: !weiter });
        if (!weiter) break;
        belegt.add(zug.id); auf.add(zug.id);
        k = zug;
      }
      const out = [];
      const weg = new Set(vorfahren);
      let z = zeigen;
      for (const s of schritte) {
        out.push(zugText(s.fen, s.zug.san, z)); res.moves++; z = false;
        const c = s.muendet ? '' : kommentar(s.zug);
        if (c) { out.push('{ ' + c + ' }'); z = true; }
        for (const v of s.neben) {
          const vt = [zugText(s.fen, v.san, true)]; res.moves++;
          if (!belegt.has(v.id)) {
            belegt.add(v.id);
            const vc = kommentar(v);
            if (vc) vt.push('{ ' + vc + ' }');
            vt.push(...linie(v, new Set(weg).add(v.id), !!vc));
          }
          out.push('(' + vt.join(' ') + ')');
          z = true;
        }
        weg.add(s.zug.id);
      }
      return out;
    };
    res.tokens = linie(start, new Set([start.id]), true);
    return res;
  }

  function kopfzeilen(paare) {
    return paare.filter(([, v]) => v !== '' && v != null).map(([k, v]) => '[' + k + ' "' + headerValue(v) + '"]').join('\n');
  }

  function grundKopf(o, lesson, g) {
    return [
      ['Event', o.courseName || '?'],     // immer da: splitGames trennt an [Event
      ['Site', o.courseId ? SITE_ORIGIN + '/dashboard/courses/' + o.courseId : ''],
      ['Date', '????.??.??'],
    ];
  }

  /**
   * Lektions-Antwort → { lessonId, name, kind: 'study'|'drill'|'model', games: [{ lessonId, line, pgn, key }], moves,
   * skipped, truncated } oder null.
   * Study/Drill: je Blatt des Graphen EINE Partie (Weg von der Wurzel, Kommentare aller Züge darauf; die CompletionComments
   * eines Drills am Ende der Hauptlinie). Ein Knoten, der schon auf dem Weg liegt (Zugumstellungs-Schleife), wird nicht
   * noch einmal betreten; gleiche Zugfolgen innerhalb der Lektion zählen einmal. Musterpartie (opts.model): EINE Partie mit
   * den Nebenlinien als PGN-Varianten, Kapitel „Model Games".
   * Zugnummer und Farbe kommen aus der FEN des Elternknotens, die Startstellung aus der Wurzel ([SetUp]/[FEN], wenn sie nicht
   * die Grundstellung ist). Mit opts.Chess (chess.js) wird jeder Zug gegen die Stellung davor geprüft; ein unspielbarer Zug
   * schneidet seinen Ast ab (skipped zählt solche Kanten).
   * opts: { courseName, courseId, moduleName, pos, model, Chess }.
   */
  function lessonToGames(input, opts) {
    const o = opts || {};
    const j = parseJson(input);
    const lesson = j && j.Lesson;
    if (!lesson || !lesson.ID) return null;
    const g = graphOf(lesson, o.Chess);
    if (!g) return null;
    const lessonId = lower(lesson.ID);
    const name = nameOf(lesson.Name);
    const model = !!o.model;
    const res = { lessonId, name, kind: model ? 'model' : (g.drill ? 'drill' : 'study'), games: [], moves: 0, skipped: 0, truncated: false };
    const wurzelK = nodeComment(g.G[g.rootId], g.endKommentar(g.rootId));
    const setup = istGrundstellung(g.startFen) ? [] : [['SetUp', '1'], ['FEN', g.startFen]];
    const typ = model ? 'ModelGame' : (g.drill ? 'Drill' : 'Study');

    if (model) {
      const p = gameWithVariations({ id: g.rootId, fen: g.startFen }, (k, auf) => g.kinder(k.id, k.fen, auf), (k) => nodeComment(k.node, g.endKommentar(k.id)));
      const tokens = (wurzelK ? ['{ ' + wurzelK + ' }'] : []).concat(p.tokens);
      res.moves += p.moves; res.skipped += p.skipped;
      const kopf = grundKopf(o).concat([
        ['Round', o.pos != null ? String(o.pos) : ''],
        ['White', name], ['Black', MODEL_CHAPTER], ['Result', '*'],
        [ID_TAG, lessonId], ['ChesslyLessonType', typ],
      ], Cc.partialHeader(res), setup);
      res.games.push({ lessonId, line: 1, model: true, key: null, pgn: kopfzeilen(kopf) + '\n\n' + (tokens.length ? tokens.join(' ') + ' ' : '') + '*' });
      return res;
    }

    // Alle Wege Wurzel → Blatt (Tiefensuche, Hauptlinie zuerst).
    const wege = [];
    const weg = [];
    const aufDemWeg = new Set([g.rootId]);
    const tiefe = (id, fen) => {
      if (wege.length >= MAX_LINES) { res.truncated = true; return; }
      const { out: ks, verworfen } = g.kinder(id, fen, aufDemWeg);
      res.skipped += verworfen;
      if (!ks.length) { if (weg.length) wege.push(weg.slice()); return; }
      for (const k of ks) {
        weg.push(k); aufDemWeg.add(k.id);
        tiefe(k.id, k.fen);
        weg.pop(); aufDemWeg.delete(k.id);
      }
    };
    tiefe(g.rootId, g.startFen);

    const gesehen = new Set();
    for (const w of wege) {
      const key = g.startFen.split(' ').slice(0, 4).join(' ') + '|' + w.map((k) => k.san).join(' ');
      if (gesehen.has(key)) continue;
      gesehen.add(key);
      const tokens = wurzelK ? ['{ ' + wurzelK + ' }'] : [];
      let fen = g.startFen, zeigen = true;
      for (const k of w) {
        tokens.push(zugText(fen, k.san, zeigen)); zeigen = false;
        const c = nodeComment(k.node, g.endKommentar(k.id));
        if (c) { tokens.push('{ ' + c + ' }'); zeigen = true; }
        fen = k.fen;
      }
      res.moves += w.length;
      const nr = res.games.length + 1;
      res.games.push({ lessonId, line: nr, model: false, key, tokens, fenStart: g.startFen });
    }
    const viele = res.games.length > 1;
    for (const gm of res.games) {
      const kopf = grundKopf(o).concat([
        ['Round', o.pos != null ? o.pos + '.' + gm.line : String(gm.line)],
        ['White', viele ? name + ' · Line ' + gm.line : name],
        ['Black', o.moduleName || ''], ['Result', '*'],
        [ID_TAG, lessonId], [LINE_TAG, String(gm.line)], ['ChesslyLessonType', typ],
      ], Cc.partialHeader(res), setup);
      gm.pgn = kopfzeilen(kopf) + '\n\n' + (gm.tokens.length ? gm.tokens.join(' ') + ' ' : '') + '*';
      delete gm.tokens; delete gm.fenStart;
    }
    return res;
  }

  // ---- Stand in RookHub zusammenführen ----

  /** Partien eines PGN-Textes (an jeder Zeile, die mit [Event beginnt und nach einer Leerzeile steht). */
  function splitGames(pgn) {
    const s = String(pgn || '').replace(/\r\n?/g, '\n').trim();
    if (!s) return [];
    return s.split(/\n\s*\n(?=\[Event\s)/).map((x) => x.trim()).filter(Boolean);
  }

  function tagOf(game, tag) {
    const m = new RegExp('^\\s*\\[' + tag + '\\s+"([^"]*)"\\]', 'm').exec(String(game || ''));
    return m ? m[1] : null;
  }

  /** Schlüssel einer Linie aus ihrem PGN: Startstellung (4 Felder) | SAN-Folge — ohne Kommentare, Nummern, Varianten. */
  function lineKeyOf(game) {
    const s = String(game || '');
    const fen = tagOf(s, 'FEN');
    const start = fenTeile(fen || START_FEN).slice(0, 4).join(' ');
    const body = s.replace(/^\s*\[[^\]\n]*\]\s*$/gm, '');
    let ohne = '', tiefe = 0, inK = false;
    for (const ch of body) {
      if (inK) { if (ch === '}') inK = false; continue; }
      if (ch === '{') { inK = true; continue; }
      if (ch === '(') { tiefe++; continue; }
      if (ch === ')') { tiefe = Math.max(0, tiefe - 1); continue; }
      if (!tiefe) ohne += ch;
    }
    const sans = ohne.replace(/;[^\n]*/g, ' ').split(/\s+/)
      .map((t) => t.replace(/^\d+\.(\.\.)?/, ''))
      .filter((t) => t && !/^(\*|1-0|0-1|1\/2-1\/2|\$\d+)$/.test(t));
    return start + '|' + sans.join(' ');
  }

  /**
   * Ids der Lektionen, die ein (in RookHub gespeichertes) Kurs-PGN schon abdeckt (eigene Partien + ChesslyAlsoIn). Eine Lektion,
   * die eine ältere Fassung des Lesers nur unvollständig lesen konnte, zählt nicht.
   */
  function lessonIdsInPgn(pgn) {
    const ids = new Set();
    for (const gm of splitGames(pgn)) {
      const id = Cc.isOutdatedPartial(gm) ? null : tagOf(gm, ID_TAG);
      if (id) ids.add(lower(id));
      const also = tagOf(gm, ALSO_TAG);
      if (also) for (const x of also.split(/[\s,]+/)) if (x) ids.add(lower(x));
    }
    return ids;
  }

  function setAlso(game, ids) {
    const ohne = String(game).replace(new RegExp('^\\s*\\[' + ALSO_TAG + '\\s+"[^"]*"\\]\\s*\\n?', 'm'), '');
    if (!ids.size) return ohne;
    const zeile = '[' + ALSO_TAG + ' "' + [...ids].sort().join(' ') + '"]';
    return ohne.replace(new RegExp('^(\\s*\\[' + ID_TAG + '\\s+"[^"]*"\\])', 'm'), '$1\n' + zeile);
  }

  function setTag(game, tag, value) {
    const re = new RegExp('^\\s*\\[' + tag + '\\s+"[^"]*"\\]', 'm');
    const zeile = '[' + tag + ' "' + value + '"]';
    return re.test(game) ? String(game).replace(re, (m) => /^\s*/.exec(m)[0] + zeile) : game;
  }

  /**
   * Nummern im zusammengeführten Stand. [Round] ist je Linie fest: wer schon eine hat, behält sie (auch eine neu geholte
   * Lektion bekommt ihre alten wieder), Neues bekommt eine freie — so trifft keine Linie auf die Nummer einer anderen, auch
   * wenn im Kurs vorne etwas dazukam. Die Reihenfolge im Kurs steht in [ChesslyOrder] (RookHub sortiert danach); Lektionen,
   * die (noch) nicht in der Kursstruktur stehen, folgen dahinter in ihrer bisherigen Reihenfolge — ein Mitschnitt kennt oft
   * erst einen Teil des Kurses, das nächste vollständige Holen rückt sie an ihre Stelle. `vorher` = Map Lektion|Linie → alte Runde.
   */
  function nummerieren(eintraege, vorher, rang, anzahl) {
    const belegt = new Set();
    let hoechste = 0;
    const merke = (r) => { belegt.add(r); const n = parseInt(r, 10); if (n > hoechste) hoechste = n; };
    const linie = (e) => tagOf(e.pgn, LINE_TAG) || '1';
    for (const e of eintraege) {
      const r = tagOf(e.pgn, 'Round');
      if (r == null) { e.runde = null; continue; }
      const alt = e.neu ? vorher.get(e.lid + '|' + linie(e)) : r;
      e.runde = alt && !belegt.has(alt) ? alt : undefined;
      if (e.runde) merke(e.runde);
    }
    for (const r of vorher.values()) if (r) merke(r);   // auch die Nummer einer weggefallenen Linie bekommt keine andere
    const lektionNr = new Map();
    for (const e of eintraege) {
      if (e.runde !== undefined) continue;
      const mitLinie = /\./.test(tagOf(e.pgn, 'Round'));
      let r = tagOf(e.pgn, 'Round');
      if (belegt.has(r) || !r || lektionNr.has(e.lid)) {
        if (!lektionNr.has(e.lid)) lektionNr.set(e.lid, hoechste + 1);
        r = lektionNr.get(e.lid) + (mitLinie ? '.' + linie(e) : '');
        while (belegt.has(r)) r = (hoechste + 1) + (mitLinie ? '.' + linie(e) : '');
      }
      e.runde = r;
      merke(r);
    }
    const dahinter = new Map();
    const platz = (e) => {
      if (rang(e) !== Infinity) return rang(e) + 1;
      const k = e.lid || e;
      if (!dahinter.has(k)) dahinter.set(k, anzahl + dahinter.size + 1);
      return dahinter.get(k);
    };
    for (const e of eintraege) {
      if (!e.runde || !anzahl) continue;
      const ohne = e.pgn.replace(new RegExp('^\\s*\\[' + ORDER_TAG + '\\s+"[^"]*"\\]\\s*\\n?', 'm'), '');
      const stelle = platz(e) + (/\./.test(e.runde) ? '.' + linie(e) : '');
      e.pgn = setTag(ohne, 'Round', e.runde + '"]\n[' + ORDER_TAG + ' "' + stelle);
    }
  }

  /**
   * Alter Stand + neu geholte Lektionen → ein PGN, ohne doppelte Linien. `fresh` = [{ lessonId, games: [{ pgn }] }]; eine
   * neu geholte Lektion ersetzt alle alten Partien dieser Lektion — außer sie ist unvollständig gelesen und die alte (im selben
   * Format) nicht. Reihenfolge = `order` (Lektions-Ids in Kursreihenfolge),
   * innerhalb der Lektion nach [ChesslyLine]; Unbekanntes danach in alter Reihenfolge.
   * Doppelte Linien (dieselbe Zugfolge ab derselben Stellung, oder eine Linie, die ganz in einer längeren steckt — Drills
   * wiederholen meist die Linien der Study) fallen weg; die Lektion der weggefallenen Linie steht dann in [ChesslyAlsoIn]
   * der Partie, die sie enthält, damit ein neues „Kurs holen" sie nicht wieder abruft. Musterpartien bleiben unberührt.
   * Runden und Reihenfolge: siehe nummerieren.
   * Ergebnis: { pgn, games, dropped }.
   */
  function mergeCoursePgn(existingPgn, fresh, order) {
    const neu = new Map();
    for (const f of (fresh || [])) if (f && f.lessonId) neu.set(lower(f.lessonId), (f.games || []).map((x) => String(x.pgn || x).trim()).filter(Boolean));
    const pos = new Map((order || []).map((id, i) => [lower(id), i]));
    const eintraege = [];
    const vorher = new Map();
    let alt = 0;
    const vorhanden = splitGames(existingPgn);
    for (const [lid, games] of neu) {
      if (!games.some((gm) => Cc.partialVersionOf(gm) != null)) continue;
      const alte = vorhanden.filter((gm) => lower(tagOf(gm, ID_TAG) || '') === lid);
      const format = (gm) => tagOf(gm, 'ChesslyFormat') || '';
      if (alte.length && alte.every((gm) => Cc.partialVersionOf(gm) == null && format(gm) === format(games[0]))) neu.delete(lid);
    }
    for (const gm of vorhanden) {
      const id = tagOf(gm, ID_TAG);
      const lid = id ? lower(id) : null;
      if (lid && neu.has(lid)) {
        const k = lid + '|' + (tagOf(gm, LINE_TAG) || '1');
        if (!vorher.has(k)) vorher.set(k, tagOf(gm, 'Round'));
        continue;
      }
      const also = new Set(((tagOf(gm, ALSO_TAG) || '').split(/[\s,]+/)).filter(Boolean).map(lower).filter((x) => !neu.has(x)));
      eintraege.push({ lid, pgn: setAlso(gm, new Set()), also, alt: alt++ });
    }
    for (const [lid, games] of neu) for (const gm of games) eintraege.push({ lid, pgn: setAlso(gm, new Set()), also: new Set(), alt: alt++, neu: true });
    const rang = (e) => (e.lid && pos.has(e.lid) ? pos.get(e.lid) : Infinity);
    const linie = (e) => Number(tagOf(e.pgn, LINE_TAG)) || 0;
    eintraege.sort((a, b) => (rang(a) - rang(b)) || (rang(a) === Infinity ? a.alt - b.alt : (linie(a) - linie(b)) || (a.alt - b.alt)));
    for (const e of eintraege) {
      // Musterpartien und Quizze (chessly.com non-opening-courses, v1.82.0: eine Aufgabe = eine Partie) bleiben, wie sie sind.
      e.model = /^(ModelGame|Quiz)$/.test(tagOf(e.pgn, 'ChesslyLessonType') || '');
      // Nicht-Eröffnungskurse ab [ChesslyFormat "2"] (RepCheck 1.83.0): Study (Durchklicken) und Drill (Aufgabe) sind
      // verschiedene Dinge — eine Drill-Linie fällt nicht weg, nur weil die Study dieselben Züge zeigt. Doppelte nur je Art.
      const art = Number(tagOf(e.pgn, 'ChesslyFormat')) >= 2 ? (tagOf(e.pgn, 'ChesslyLessonType') || '') + '#' : '';
      e.key = e.model ? null : art + lineKeyOf(e.pgn);
    }
    const linien = eintraege.filter((e) => !e.model);
    // Behalten: keine strikte Teilfolge einer anderen Linie und keine Wiederholung einer früheren.
    const erstesGleiches = new Map();
    for (const e of linien) if (!erstesGleiches.has(e.key)) erstesGleiches.set(e.key, e);
    const behalten = new Set();
    for (const e of linien) {
      if (erstesGleiches.get(e.key) !== e) continue;
      const pre = e.key.endsWith('|') ? e.key : e.key + ' ';
      if (linien.some((x) => x !== e && x.key !== e.key && x.key.startsWith(pre))) continue;
      behalten.add(e);
    }
    let dropped = 0;
    for (const e of linien) {
      if (behalten.has(e)) continue;
      const pre = e.key.endsWith('|') ? e.key : e.key + ' ';
      const ziel = linien.find((x) => behalten.has(x) && (x.key === e.key || x.key.startsWith(pre)));
      dropped++;
      if (!ziel) continue;
      if (e.lid && e.lid !== ziel.lid) ziel.also.add(e.lid);
      for (const a of e.also) if (a !== ziel.lid) ziel.also.add(a);
    }
    const bleibt = eintraege.filter((e) => e.model || behalten.has(e));
    nummerieren(bleibt, vorher, rang, pos.size);
    const games = bleibt.map((e) => {
      if (e.lid) e.also.delete(e.lid);
      return setAlso(e.pgn, e.also);
    });
    return { pgn: games.length ? games.join('\n\n') + '\n' : '', games: games.length, dropped };
  }

  const api = {
    API_ORIGIN, SITE_ORIGIN, START_FEN, ID_TAG, ALSO_TAG, LINE_TAG, ORDER_TAG, MODEL_CHAPTER, MAX_LINES, ENDPOINTS, MOVE_TYPES,
    courseFromPath, isUuid, classifyUrl, lessonUrl, licensesUrl, courseDataUrl, parseLicenses, parseCourse, kindOf,
    isModelGame, lessonMoves, checkResponse, marks, nodeComment, cleanText, gameWithVariations, lessonToGames, splitGames, lineKeyOf,
    lessonIdsInPgn, mergeCoursePgn,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RepCheckChessly = api;
})(typeof self !== 'undefined' ? self : this);
