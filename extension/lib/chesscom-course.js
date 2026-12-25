// chess.com-Kurse (/courses/learn/<kurs>/variations/<variante>): Kurs-/Variantenerkennung aus der Adresse, Lesen der
// Connect-RPC-Antworten (GetCourseLearningSession, GetCourseTrainingForLearning), Umwandlung einer Variante in PGN mit den
// Kommentaren des Autors, Zusammenführen mit dem schon in RookHub liegenden Stand und der geschützte Abruf-Lauf für
// „Kurs holen" (Pause, Backoff, Abbruch bei unerwarteter Antwort). Reine Helfer ohne DOM/Netz (Node-getestet,
// test/chesscom-course.test.js); das Content-Script chesscom-course-activity.js holt die Daten und spricht mit RookHub.
//
// Mitschnitt 19.12.2026 (~/claude/chessiverse-mitschnitt/CHESSCOM-KURSE.md):
// - POST /service/courses/rpc/chesscom.courses.v1.CoursesTrainingService/<Methode>, Connect-JSON, Cookies der Seite UND
//   Authorization: Bearer <JWT> aus localStorage `CoursesAuthenticationAccessToken` (Ablauf in
//   `CoursesAuthenticationAccessTokenExpiryDate`, ms). Ohne JWT antwortet der Server 500 „User not found".
// - GetCourseLearningSession { contextType: 'moveTrainer', contextId: <Kurs-UUID oder ''>, courseSlug, learningSessionId }
//   → { learningSessionId, learningSession: { lessonsHeaders: [Variante…], moveTrainers: [Kurs] } }. Die
//   learningSessionId bildet die Seite selbst: SHA-1 über "<courseSlug>:<anchor>" als UUID v4-Form, anchor aus
//   localStorage `COURSES_SESSION` ({ anchor, lastSeenAt }, gültig 4 h).
// - GetCourseTrainingForLearning { variationId, learningSessionId } → { lesson: { variation, plies[] }, trainingId }.
//   plies[]: san, moveNumber, color, position.{fen,nags}, isLearnable, alternativeMoves[{san,fen}], postComment
//   (JSON-Text: data[] aus Bausteinen { key, state, val }: C = Text, M/S = Zug im Text, V = Block aus weiteren Bausteinen).

(function (root) {
  'use strict';

  const RPC_PATH = '/service/courses/rpc/chesscom.courses.v1.CoursesTrainingService/';
  // Spiegel in RookHub: ExtensionController.ExternalUnexpectedEndpoints — nur gemeinsam ändern.
  const RPC_METHODS = Object.freeze(['GetCourseLearningSession', 'GetCourseTrainingForLearning']);
  const TOKEN_KEY = 'CoursesAuthenticationAccessToken';
  const TOKEN_EXPIRY_KEY = 'CoursesAuthenticationAccessTokenExpiryDate';
  const SESSION_KEY = 'COURSES_SESSION';
  const SESSION_MAX_AGE_MS = 4 * 60 * 60 * 1000;   // wie die Seite (144e5)
  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const FULL_ACCESS = 'VARIATION_ACCESS_TYPE_FULL_ACCESS';
  const INFORMATIONAL = 'COURSE_VARIATION_TYPE_INFORMATIONAL';

  const PATH_RE = /^\/courses\/learn\/([A-Za-z0-9][A-Za-z0-9_-]{0,99})(?:\/variations\/([A-Za-z0-9][A-Za-z0-9_-]{0,199}))?(?:\/|$)/;

  /** Kurs und Variante aus dem Pfad (`/courses/learn/<kurs>/variations/<variante>`), klein geschrieben; sonst null. */
  function courseFromPath(pathname) {
    const m = PATH_RE.exec(String(pathname || ''));
    if (!m) return null;
    return { courseSlug: m[1].toLowerCase(), variationSlug: m[2] ? m[2].toLowerCase() : null };
  }

  /** 'session' | 'training' | null für eine Adresse der Kurs-RPCs. */
  function classifyRpc(url) {
    const s = String(url || '');
    const i = s.indexOf(RPC_PATH);
    if (i < 0) return null;
    const method = s.slice(i + RPC_PATH.length).split(/[?#]/)[0];
    if (method === 'GetCourseLearningSession') return 'session';
    if (method === 'GetCourseTrainingForLearning') return 'training';
    return null;
  }

  function parseJson(x) {
    if (x && typeof x === 'object') return x;
    try { return JSON.parse(String(x)); } catch (e) { return null; }
  }

  // ---- Anmeldung und Sitzung der Seite ----

  /** JWT der Kursseite aus dem localStorage-Inhalt (Wert + Ablauf in ms); abgelaufen oder fehlend → null. */
  function readAccessToken(token, expiry, now) {
    const t = typeof token === 'string' ? token.trim() : '';
    if (!t) return null;
    const exp = Number(expiry);
    const jetzt = typeof now === 'number' ? now : Date.now();
    if (Number.isFinite(exp) && exp > 0 && exp < jetzt + 30000) return null;
    return t;
  }

  function hexUuid(bytes) {
    const n = Array.from(bytes.slice(0, 16));
    n[6] = (n[6] & 15) | 64;
    n[8] = (n[8] & 63) | 128;
    const h = n.map((b) => b.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  function utf8(s) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s);
    const bin = unescape(encodeURIComponent(s));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  }

  /**
   * learningSessionId wie die Seite sie bildet (SHA-1 über "<courseSlug>:<anchor>" als UUID). `stored` = Rohwert von
   * localStorage COURSES_SESSION; abgelaufen (lastSeenAt älter als 4 h) oder fehlend → null (die Seite legte dann einen
   * neuen Anker an — RepCheck schreibt dort nichts, also: Seite neu laden). `subtle` = crypto.subtle (Test: webcrypto).
   */
  async function learningSessionIdFor(courseSlug, stored, subtle, now) {
    const s = parseJson(stored);
    if (!courseSlug || !s || !Number.isInteger(s.anchor) || !Number.isInteger(s.lastSeenAt)) return null;
    const jetzt = typeof now === 'number' ? now : Date.now();
    if (jetzt - s.lastSeenAt >= SESSION_MAX_AGE_MS) return null;
    const sc = subtle || (root.crypto && root.crypto.subtle);
    if (!sc) return null;
    const digest = await sc.digest('SHA-1', utf8(courseSlug + ':' + s.anchor));
    return hexUuid(new Uint8Array(digest));
  }

  /** Rumpf von GetCourseLearningSession, wie die Seite ihn schickt. */
  function sessionRequest(courseSlug, learningSessionId, courseId) {
    return { contextType: 'moveTrainer', contextId: courseId || '', courseSlug, learningSessionId };
  }

  // ---- Antworten lesen ----

  function isFetchable(v) {
    return !!v && v.type !== INFORMATIONAL && v.accessType === FULL_ACCESS;
  }

  function nameOf(x) {
    if (!x || typeof x !== 'object') return '';
    const n = x.name != null ? x.name : (x.title != null ? x.title : '');
    return String(n).replace(/\s+/g, ' ').trim();
  }

  /**
   * GetCourseLearningSession → { learningSessionId, course: { id, slug, name, authors, chapters: [{id,name}] },
   * variations: [{ id, name, slug, chapterId, type, accessType, moveCount, learnerColor, fetchable }] } oder null.
   */
  function parseSession(input) {
    const j = parseJson(input);
    const ls = j && j.learningSession;
    if (!ls || !Array.isArray(ls.lessonsHeaders)) return null;
    const mt = Array.isArray(ls.moveTrainers) && ls.moveTrainers[0] ? ls.moveTrainers[0] : {};
    const chapters = Array.isArray(mt.chapters) ? mt.chapters
      .filter((c) => c && c.id).map((c) => ({ id: String(c.id).toLowerCase(), name: nameOf(c) })) : [];
    const authors = Array.isArray(mt.authors) ? mt.authors.map(nameOf).filter(Boolean) : [];
    const variations = ls.lessonsHeaders.filter((v) => v && v.id).map((v) => ({
      id: String(v.id).toLowerCase(),
      name: nameOf(v),
      slug: v.slug ? String(v.slug) : null,
      chapterId: v.chapterId ? String(v.chapterId).toLowerCase() : null,
      type: v.type || null,
      accessType: v.accessType || null,
      moveCount: Number(v.moveCount) || 0,
      learnerColor: v.learnerColor || null,
      fetchable: isFetchable(v),
    }));
    return {
      learningSessionId: j.learningSessionId ? String(j.learningSessionId) : null,
      course: { id: mt.id ? String(mt.id).toLowerCase() : null, slug: mt.slug ? String(mt.slug).toLowerCase() : null,
        name: nameOf(mt) || null, authors, chapters },
      variations,
    };
  }

  // ---- Kommentarbausteine ----

  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", hellip: '…', ndash: '–', mdash: '—' };

  /** Text eines Bausteins: HTML-Tags weg, Entitäten aufgelöst, @@SANStart@@e4@@SANEnd@@ → e4, Leerraum zusammengezogen. */
  function cleanText(s) {
    return String(s == null ? '' : s)
      .replace(/@@SANStart@@(.*?)@@SANEnd@@/g, '$1')
      .replace(/@@[A-Za-z]+@@/g, '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]*>/g, '')
      .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/gi, (m, e) => {
        const k = e.toLowerCase();
        if (k[0] === '#') {
          const code = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
          return Number.isFinite(code) ? String.fromCodePoint(code) : m;
        }
        return Object.prototype.hasOwnProperty.call(ENTITIES, k) ? ENTITIES[k] : m;
      })
      .replace(/\s+/g, ' ')
      .trim();
  }

  function flatten(items) {
    const out = [];
    (Array.isArray(items) ? items : []).forEach((it, i) => {
      if (!it || typeof it !== 'object') return;
      if (Array.isArray(it.val)) {
        const inner = flatten(it.val);
        if (!inner) return;
        // Ein Block (V) mitten im Text ist eine Nebenlinie des Autors → in Klammern; steht er allein, ist er der Text.
        out.push(out.length || i > 0 ? '(' + inner + ')' : inner);
        return;
      }
      const t = cleanText(it.val);
      if (t) out.push(t);
    });
    return out.join(' ')
      .replace(/\s+([,;:!?)]|\.(?!\.))/g, '$1')
      .replace(/\(\s+/g, '(')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * postComment (JSON-Text { data: [ { key, state, val } ] }) → ein Kommentartext. C = Text, M/S = Züge im Text (bleiben
   * als Text stehen), V = Block; ein Block nach anderem Text (die Nebenlinien des Autors, z. B. „6.Nf3? Bxf2+! …") steht in
   * runden Klammern. Die Nebenlinien werden NICHT zu PGN-Varianten — ihre Zugnummern und Bewertungszeichen sind Freitext.
   * Geschweifte Klammern (in PGN-Kommentaren verboten) werden rund.
   */
  function commentText(postComment) {
    const j = parseJson(postComment);
    if (!j) return typeof postComment === 'string' ? cleanText(postComment).replace(/[{}]/g, (c) => (c === '{' ? '(' : ')')) : '';
    const items = Array.isArray(j.data) ? j.data : Array.isArray(j) ? j : [];
    return flatten(items).replace(/[{}]/g, (c) => (c === '{' ? '(' : ')'));
  }

  // ---- Unvollständig gelesene Teile ----
  // Kann RepCheck einen Zug nicht lesen (oder sprengt eine Lektion die Liniengrenze), endet die Linie dort. Solche Partien tragen
  // [RepCheckPartial "<Fassung des Lesers>"]: der Lauf nennt sie am Ende, und erst eine neuere Fassung des Lesers holt sie noch
  // einmal — dieselbe Fassung käme jedes Mal zum selben Ergebnis, der Abruf wäre umsonst. Ändert sich am Lesen der Züge etwas,
  // das Lücken schließt, PARSER_VERSION erhöhen. Auch für old.chessly.com und chessly.com.
  const PARSER_VERSION = 1;
  const PARTIAL_TAG = 'RepCheckPartial';
  const PARTIAL_RE = new RegExp('^\\s*\\[' + PARTIAL_TAG + '\\s+"(\\d+)"\\]', 'm');
  /** Ergebnis von trainingToGame/lessonToGames/studyToGames mit Lücken? */
  function isPartial(res) { return !!res && (res.skipped > 0 || !!res.truncated); }
  /** Kopfzeilen-Paare für ein Ergebnis: [] oder [[RepCheckPartial, Fassung]]. */
  function partialHeader(res) { return isPartial(res) ? [[PARTIAL_TAG, String(PARSER_VERSION)]] : []; }
  /** Fassung, mit der eine Partie unvollständig gelesen wurde; null = vollständig. */
  function partialVersionOf(game) { const m = PARTIAL_RE.exec(String(game || '')); return m ? Number(m[1]) : null; }
  /** Unvollständig aus einer älteren Fassung des Lesers → neu holen. */
  function isOutdatedPartial(game) { const v = partialVersionOf(game); return v != null && v < PARSER_VERSION; }

  // ---- Variante → PGN ----

  function headerValue(v) { return String(v == null ? '' : v).replace(/[\\"]/g, (c) => '\\' + c).replace(/[\r\n]+/g, ' '); }

  function fullFen(fen) {
    const f = String(fen || '').trim();
    if (!f) return START_FEN;
    const teile = f.split(/\s+/);
    while (teile.length < 4) teile.push('-');
    if (teile.length === 4) teile.push('0', '1');
    else if (teile.length === 5) teile.push('1');
    return teile.slice(0, 6).join(' ');
  }

  /**
   * GetCourseTrainingForLearning → { variationId, name, chapterId, pgn, moves, skipped } (eine Partie je Variante) oder null.
   * opts: { courseName, courseSlug, chapterName, round, Chess } — mit `Chess` (chess.js) wird jeder Zug geprüft; ein
   * unspielbarer beendet die Variante (`skipped` zählt die fehlenden Halbzüge).
   * Die `alternativeMoves` (Züge, die der Trainer an einer Lernstelle als andere Antwort kennt) bleiben bewusst draußen:
   * sie sind keine Empfehlung des Autors, als Varianten im Repertoire würden sie Abweichungen als „im Repertoire" werten.
   */
  function trainingToGame(input, opts) {
    const o = opts || {};
    const j = parseJson(input);
    const lesson = j && j.lesson;
    const v = lesson && lesson.variation;
    if (!v || !v.id || !Array.isArray(lesson.plies)) return null;
    const fen = fullFen(v.startingPosition && v.startingPosition.fen);
    const ChessCtor = typeof o.Chess === 'function' ? o.Chess : null;
    let board = null;
    if (ChessCtor) { try { board = new ChessCtor(fen); } catch (e) { board = null; } }
    const teile = [];
    let moves = 0, skipped = 0, nummerZeigen = true;
    const startNummer = Number(fen.split(' ')[5]) || 1;
    for (let i = 0; i < lesson.plies.length; i++) {
      const p = lesson.plies[i];
      const san = p && typeof p.san === 'string' ? p.san.trim() : '';
      if (!san) { skipped = lesson.plies.length - i; break; }
      if (board) {
        let ok = null;
        try { ok = board.move(san, { sloppy: true }); } catch (e) { ok = null; }
        if (!ok) { skipped = lesson.plies.length - i; break; }
      }
      const weiss = p.color ? p.color === 'COLOR_WHITE' : (board ? board.turn() === 'b' : i % 2 === 0);
      const nr = Number(p.moveNumber) || (startNummer + Math.floor(i / 2));
      let zug = weiss ? nr + '. ' + san : (nummerZeigen ? nr + '... ' + san : san);
      const nags = p.position && Array.isArray(p.position.nags) ? p.position.nags : [];
      for (const n of nags) { const id = Number(n && n.nagId); if (Number.isInteger(id) && id > 0 && id < 256) zug += ' $' + id; }
      teile.push(zug);
      moves++;
      nummerZeigen = false;
      const c = p.postComment ? commentText(p.postComment) : '';
      if (c) { teile.push('{ ' + c + ' }'); nummerZeigen = true; }
    }
    const site = o.courseSlug
      ? 'https://www.chess.com/courses/learn/' + o.courseSlug + (v.slug ? '/variations/' + v.slug : '')
      : '';
    const kopf = [
      ['Event', o.courseName || ''],
      ['Site', site],
      ['Date', '????.??.??'],
      ['Round', o.round != null ? String(o.round) : ''],
      // RookHub liest wie bei Chessable [White] = Linienname, [Black] = Kapitel (RepertoireLineSource.ParseGames).
      ['White', v.name || ''],
      ['Black', o.chapterName || ''],
      ['Result', '*'],
      ['ChesscomVariationId', String(v.id).toLowerCase()],
      ['ChesscomChapterId', v.chapterId ? String(v.chapterId).toLowerCase() : ''],
    ].filter(([, val]) => val !== '').concat(partialHeader({ skipped }));
    if (fen !== START_FEN) kopf.push(['SetUp', '1'], ['FEN', fen]);
    const pgn = kopf.map(([k, val]) => '[' + k + ' "' + headerValue(val) + '"]').join('\n') + '\n\n'
      + (teile.length ? teile.join(' ') + ' ' : '') + '*';
    return { variationId: String(v.id).toLowerCase(), name: v.name || '', chapterId: v.chapterId ? String(v.chapterId).toLowerCase() : null, pgn, moves, skipped };
  }

  // ---- Stand in RookHub zusammenführen ----

  /** Partien eines PGN-Textes (an jeder Zeile, die mit [Event beginnt und nach einer Leerzeile steht). */
  function splitGames(pgn) {
    const s = String(pgn || '').replace(/\r\n?/g, '\n').trim();
    if (!s) return [];
    return s.split(/\n\s*\n(?=\[Event\s)/).map((g) => g.trim()).filter(Boolean);
  }

  function variationIdOf(game) {
    const m = /^\s*\[ChesscomVariationId\s+"([^"]+)"\]/m.exec(String(game || ''));
    return m ? m[1].toLowerCase() : null;
  }

  /** Ids der Varianten, die ein (in RookHub gespeichertes) Kurs-PGN schon enthält (ohne veraltete unvollständige). */
  function variationIdsInPgn(pgn) {
    return new Set(splitGames(pgn).filter((g) => !isOutdatedPartial(g)).map(variationIdOf).filter(Boolean));
  }

  /**
   * Alter Stand + neu geholte Varianten → ein PGN. `fresh` = [{ variationId, pgn }]; eine neue Fassung ersetzt die alte
   * derselben Variante — außer sie ist unvollständig und die alte nicht. Reihenfolge = `order` (Variantenreihenfolge des Kurses), Unbekanntes danach in alter Reihenfolge.
   */
  function mergeCoursePgn(existingPgn, fresh, order) {
    const byId = new Map();
    const ohneId = [];
    for (const g of splitGames(existingPgn)) {
      const id = variationIdOf(g);
      if (id) byId.set(id, g); else ohneId.push(g);
    }
    for (const f of (fresh || [])) {
      if (!f || !f.variationId || !f.pgn) continue;
      const id = String(f.variationId).toLowerCase();
      if (byId.has(id) && partialVersionOf(f.pgn) != null && partialVersionOf(byId.get(id)) == null) continue;
      byId.set(id, String(f.pgn).trim());
    }
    const reihenfolge = (order || []).map((x) => String(x).toLowerCase());
    const pos = new Map(reihenfolge.map((id, i) => [id, i]));
    const ids = [...byId.keys()];
    ids.sort((a, b) => (pos.has(a) ? pos.get(a) : Infinity) - (pos.has(b) ? pos.get(b) : Infinity));
    const games = ids.map((id) => byId.get(id)).concat(ohneId);
    return { pgn: games.length ? games.join('\n\n') + '\n' : '', games: games.length };
  }

  // ---- Antworten beim „Kurs holen" prüfen ----

  /** Sieht der Text nach einer Cloudflare-Prüfseite (Turnstile/Challenge) aus? Gelöst wird so etwas nie. */
  function looksLikeChallenge(text, cfMitigated) {
    if (String(cfMitigated || '').toLowerCase() === 'challenge') return true;
    const s = String(text || '').slice(0, 20000);
    if (/^\s*[[{]/.test(s)) return false;
    return /challenge-platform|cf-chl|cf_chl|turnstile|Just a moment\.\.\.|Attention Required! \| Cloudflare/i.test(s);
  }

  function hasExpectedShape(kind, obj) {
    // Eine Funktion als „kind" prüft die Form selbst (old.chessly.com, lib/chessly-course.js checkResponse).
    if (typeof kind === 'function') return !!kind(obj);
    if (kind === 'session') return !!(obj.learningSession && Array.isArray(obj.learningSession.lessonsHeaders));
    if (kind === 'training') return !!(obj.lesson && obj.lesson.variation && obj.lesson.variation.id && Array.isArray(obj.lesson.plies));
    return true;
  }

  /**
   * Prüft eine RPC-Antwort. null = in Ordnung, sonst { reason, status, message, code, banned, snippet } mit reason
   *   auth      — Anmeldung abgelaufen (401 / Connect-Code unauthenticated): kein Alarm, Seite neu laden,
   *   challenge — Cloudflare-Prüfseite: Abbruch, Meldung, nie lösen,
   *   http / json / error / shape — wie bei Chessable (checkChessableResponse).
   * `Crawl` = lib/chessable-crawl.js (looksBanned, scrubSnippet) — dieselbe Sperr-Wortliste wie RookHub.
   */
  function checkRpcResponse(kind, text, status, Crawl, cfMitigated) {
    const code = status == null ? 200 : Number(status);
    const raw = text == null ? '' : String(text);
    let obj = null;
    try { obj = JSON.parse(raw); } catch (e) { obj = null; }
    const isObj = obj !== null && typeof obj === 'object' && !Array.isArray(obj);
    const ok2xx = code >= 200 && code < 300;
    if (ok2xx && isObj && hasExpectedShape(kind, obj)) return null;
    const scrub = Crawl && typeof Crawl.scrubSnippet === 'function' ? Crawl.scrubSnippet : (s) => String(s).slice(0, 1000);
    const connectCode = isObj && typeof obj.code === 'string' ? obj.code : null;
    const rawMsg = isObj ? (obj.message != null ? obj.message : (obj.msg != null ? obj.msg : (obj.error && (obj.error.message || obj.error)))) : null;
    const message = rawMsg != null && String(rawMsg).trim() ? scrub(String(rawMsg)).slice(0, 300) : null;
    const snippet = scrub(raw);
    let reason;
    if (code === 401 || connectCode === 'unauthenticated') reason = 'auth';
    else if (!isObj && looksLikeChallenge(raw, cfMitigated)) reason = 'challenge';
    else if (looksLikeChallenge('', cfMitigated)) reason = 'challenge';
    else if (!ok2xx) reason = 'http';
    else if (!isObj) reason = 'json';
    else if (message || connectCode) reason = 'error';
    else reason = 'shape';
    const banned = reason === 'challenge' || !!(Crawl && typeof Crawl.looksBanned === 'function' && Crawl.looksBanned(message, snippet));
    return { reason, status: code, message, code: connectCode, banned, snippet };
  }

  // ---- Der Abruf-Lauf ----

  const RETRYABLE = Object.freeze([429, 500, 502, 503, 504]);
  const MAX_ATTEMPTS = 5;
  const BACKOFF_BASE_MS = 3000;
  const SAVE_EVERY = 10;

  // Zwischenspeichern darf ausfallen (RookHub startet neu, kurz kein Netz): die Partien bleiben im Speicher und gehen beim
  // nächsten Mal mit. Nach MAX_SAVE_FAILS Ausfällen in Folge endet der Lauf, sonst sammelte sich zu viel Ungesichertes an.
  const MAX_SAVE_FAILS = 3;
  function saveMayRecover(e) {
    if (!e || e.notConnected || e.contextInvalidated || e.tokenInvalid || e.courseTooLarge) return false;
    const s = Number(e.status) || 0;
    return s === 0 || s === 408 || s === 429 || s >= 500;
  }

  function retryAfterMs(header, now) {
    if (header == null || header === '') return null;
    const secs = Number(header);
    if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
    const when = Date.parse(header);
    return Number.isNaN(when) ? null : Math.max(0, when - (typeof now === 'number' ? now : Date.now()));
  }

  /**
   * Holt die Varianten eines Kurses nacheinander — mit denselben Schutzregeln wie „Kurs holen" bei Chessable:
   *   - zufällige Pause vor jedem Abruf außer dem ersten (`pauseMs(v)`, aus crawlDelay, nur nach oben verstellbar; 0 für eine
   *     Variante, die schon im Mitschnitt liegt und gar nicht abgerufen wird),
   *   - bei 429/5xx bis zu MAX_ATTEMPTS Versuche mit Retry-After bzw. Backoff (6/12/24/30 s),
   *   - jede Antwort wird geprüft (checkRpcResponse); passt eine nicht, endet der Lauf mit `unexpected`,
   *   - schon in RookHub liegende Varianten (`skipIds`) und nicht freigeschaltete werden nicht geholt,
   *   - alle SAVE_EVERY Varianten `save(games)` (unterwegs sichern; ein vorübergehender Fehler beendet den Lauf nicht, das
   *     Ungesicherte geht beim nächsten Mal mit — ein bleibender wie „Token ungültig" beendet ihn sofort), `shouldStop()` beendet nach dem laufenden Abruf.
   * deps: { variations, skipIds, fetchTraining(v) → { status, text, retryAfter, cfMitigated }, toGame(text, v) → game|null,
   *         pauseMs, sleep, shouldStop, onProgress, onThrottle, save, Crawl, saveEvery, backoffBaseMs, random,
   *         check(r, v) → null|Fehler (Standard: checkRpcResponse 'training'), endpoint (Name in der Meldung) }
   * Auch für old.chessly.com (chessly-activity.js: Lektionen statt Varianten, eigene Prüfung).
   * Ergebnis: { games, fetched, total, partial (davon unvollständig gelesen), stopped, unexpected, auth, error }.
   */
  async function runCrawl(deps) {
    const d = deps || {};
    const skip = d.skipIds instanceof Set ? d.skipIds : new Set(d.skipIds || []);
    const todo = (d.variations || []).filter((v) => v && v.fetchable && !skip.has(String(v.id).toLowerCase()));
    const sleep = d.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const rnd = typeof d.random === 'function' ? d.random : Math.random;
    const base = d.backoffBaseMs != null ? d.backoffBaseMs : BACKOFF_BASE_MS;
    const saveEvery = d.saveEvery > 0 ? d.saveEvery : SAVE_EVERY;
    const res = { games: [], fetched: 0, total: todo.length, partial: 0, stopped: false, unexpected: null, auth: false, error: null };
    let unsaved = 0, naechstes = saveEvery, ausfaelle = 0, endgueltig = false;
    const sichern = async (unterwegs) => {
      if (!unsaved || endgueltig || typeof d.save !== 'function') return;
      try {
        await d.save(res.games.slice());
      } catch (e) {
        endgueltig = !saveMayRecover(e);
        if (!unterwegs || endgueltig || ++ausfaelle >= MAX_SAVE_FAILS) throw e;
        naechstes = unsaved + saveEvery;
        return;
      }
      unsaved = 0; naechstes = saveEvery; ausfaelle = 0;
    };
    try {
      for (let i = 0; i < todo.length; i++) {
        if (d.shouldStop && d.shouldStop()) { res.stopped = true; break; }
        const v = todo[i];
        if (i > 0) {
          const ms = typeof d.pauseMs === 'function' ? d.pauseMs(v) : 2500;
          if (ms > 0) await sleep(ms);
        }
        if (d.shouldStop && d.shouldStop()) { res.stopped = true; break; }
        let r = null;
        for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
          r = await d.fetchTraining(v);
          if (!r || !RETRYABLE.includes(Number(r.status)) || attempt === MAX_ATTEMPTS) break;
          if (looksLikeChallenge(r.text, r.cfMitigated)) break;
          const ra = retryAfterMs(r.retryAfter);
          const wait = (ra != null ? ra : Math.min(30000, base * Math.pow(2, attempt))) + Math.floor(rnd() * 400);
          if (typeof d.onThrottle === 'function') d.onThrottle({ status: r.status, ms: wait, attempt, max: MAX_ATTEMPTS - 1 });
          await sleep(wait);
        }
        const bad = typeof d.check === 'function'
          ? d.check(r || { status: 0, text: '' }, v)
          : checkRpcResponse('training', r && r.text, r ? r.status : 0, d.Crawl, r && r.cfMitigated);
        if (bad) {
          if (bad.reason === 'auth') { res.auth = true; break; }
          res.unexpected = Object.assign({ endpoint: d.endpoint || 'GetCourseTrainingForLearning', variationId: String(v.id).toLowerCase() }, bad);
          break;
        }
        const game = typeof d.toGame === 'function' ? d.toGame(r.text, v) : null;
        res.fetched++;
        if (game) { res.games.push(game); unsaved++; if (isPartial(game)) res.partial++; }
        if (typeof d.onProgress === 'function') d.onProgress({ done: i + 1, total: todo.length, variation: v });
        if (unsaved >= naechstes) await sichern(true);
      }
    } catch (e) {
      res.error = e;
    }
    // Was geholt und geprüft ist, wird auch bei Stopp/Abbruch noch gesichert — sonst müsste ein neuer Lauf es erneut holen.
    try { await sichern(); } catch (e) { if (!res.error) res.error = e; }
    return res;
  }

  const api = {
    RPC_PATH, RPC_METHODS, TOKEN_KEY, TOKEN_EXPIRY_KEY, SESSION_KEY, START_FEN, RETRYABLE, MAX_ATTEMPTS, SAVE_EVERY,
    courseFromPath, classifyRpc, readAccessToken, learningSessionIdFor, sessionRequest, parseSession, isFetchable,
    cleanText, commentText, trainingToGame, fullFen, splitGames, variationIdsInPgn, PARSER_VERSION, PARTIAL_TAG, isPartial, partialHeader, partialVersionOf, isOutdatedPartial, mergeCoursePgn,
    looksLikeChallenge, checkRpcResponse, retryAfterMs, runCrawl, MAX_SAVE_FAILS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RepCheckChesscomCourse = api;
})(typeof self !== 'undefined' ? self : this);
