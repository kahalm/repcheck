// content.js-Teil (Zerlegung Z37): Metadaten der Partie fuers Speichern — Ergebnis aus der Zugliste, Spieler/Elo aus
// og:title, kanonische Kopfdaten und Zuege von chess.com (Callback-API, TCN) bzw. lichess (Export-API; auf
// Uebertragungen und Studien das Kapitel-PGN), jeweils mit Wiederholung (fetchMetaWithRetry). Kein Zustand.
//
// Laden: Manifest content_scripts, VOR content.js → self.RepCheckContent.gameMeta; getAdapter/detectSiteKey/
// getGameMoves setzt content.js per init().
(function () {
  'use strict';

  // Wie content.js: laeuft content.js in diesem Tab schon (das Popup laedt die Manifest-Liste nach), nichts neu anlegen.
  if (window.__rdc_loaded) return;

  // Shared-Core (lib/repertoire-text.js, per Manifest davor geladen) — wie in content.js.
  const { parsePgnText, chessComPlayedAt, lichessGameId, chessComGameId, fetchMetaWithRetry, lichessChapterRef, parsePgnGame } = (self.RepCheckLib || {});
  let getAdapter, detectSiteKey, getGameMoves;   // aus content.js (init)

  // ─── Metadaten fürs Speichern ───────────────────────────────────────
  // Ergebnis (1-0/0-1/1/2-1/2) aus der Zugliste lesen, falls vorhanden.
  function getGameResult() {
    try {
      const a = getAdapter();
      const root = a && a.getMoveListEl();
      const text = (root ? root.textContent : '') || '';
      const m = text.match(/(1-0|0-1|1\/2-1\/2|½-½)/);
      if (!m) return null;
      return m[1] === '½-½' ? '1/2-1/2' : m[1];
    } catch (e) { return null; }
  }

  // Elo/Rating plausibilisieren (100–4000); sonst null.
  function parseElo(v) {
    const n = parseInt(String(v ?? '').replace(/[^\d]/g, ''), 10);
    return Number.isFinite(n) && n >= 100 && n <= 4000 ? n : null;
  }

  // Name + optionales trailing "(Rating)" trennen (Lichess-og:title: "Name (1234)").
  function splitNameElo(raw) {
    const s = (raw || '').trim();
    const m = s.match(/^(.*?)\s*\((\d{2,4})\)\s*$/);
    if (m) return { name: m[1].trim().slice(0, 120), elo: parseElo(m[2]) };
    return { name: s.slice(0, 120), elo: null };
  }

  // Spielernamen + Ratings aus og:title / document.title ("A (1234) vs B (1456)") best-effort lesen.
  function parsePlayersFromMeta() {
    try {
      const og = document.querySelector('meta[property="og:title"]');
      const t = (og && og.content) || document.title || '';
      const m = t.match(/(.+?)\s+(?:vs\.?|–|-)\s+(.+?)(?:\s+(?:in|•|\||,)|$)/i);
      if (m) {
        // lichess stellt die Partieart voran („Rapid Chess • kahalm vs albert_rus"): der Name ist der Teil nach dem letzten „•".
        const w = splitNameElo(m[1].replace(/^.*•\s*/, ''));
        const b = splitNameElo(m[2]);
        return { white: w.name, black: b.name, whiteElo: w.elo, blackElo: b.elo };
      }
    } catch (e) {}
    return { white: null, black: null, whiteElo: null, blackElo: null };
  }

  // chessComPlayedAt (chess.com Date+EndTime → ISO): siehe Shared-Core (self.RepCheckLib).

  // Kanonische Header (Spieler/Ergebnis/Datum) zu einer chess.com-Game-ID über
  // die same-origin-Callback-API holen — die Analyse-Seite hat sie NICHT im
  // og:title. Best-effort: bei Fehler null, dann greift der og:title-Fallback.
  // Mit Wiederholung (fetchMetaWithRetry, Shared-Core): direkt nach Partieende war die Antwort manchmal noch leer.
  function fetchChessComHeaders(id, isDaily) {
    return fetchMetaWithRetry ? fetchMetaWithRetry(() => fetchChessComHeadersOnce(id, isDaily)) : fetchChessComHeadersOnce(id, isDaily);
  }

  async function fetchChessComHeadersOnce(id, isDaily) {
    try {
      const kind = isDaily ? 'daily' : 'live';
      const resp = await fetch(`https://www.chess.com/callback/${kind}/game/${id}`, { headers: { 'Accept': 'application/json' } });
      if (!resp.ok) return null;
      const data = await resp.json();
      const h = data && data.game && data.game.pgnHeaders;
      if (!h) return null;
      // Die ZUEGE liegen in derselben Antwort (`moveList`, TCN). Sie sind die verlaessliche Quelle: auf
      // der Analyseseite rendert chess.com im Review-Tab gar keine Zugliste, aus der sich lesen liesse
      // (gemeldet 2026-09-24). Unlesbar → leer, dann bleibt es bei der DOM-Auslese.
      const moveApi = (typeof self !== 'undefined' && self.RepCheckChessCom) || null;
      const moves = moveApi && typeof Chess === 'function'
        ? moveApi.sansFromTcn(data.game.moveList, Chess) : [];
      return {
        moves: moves.length ? moves : null,
        white: h.White ? String(h.White).slice(0, 120) : null,
        black: h.Black ? String(h.Black).slice(0, 120) : null,
        result: h.Result || null,
        playedAt: chessComPlayedAt(h),
        whiteElo: parseElo(h.WhiteElo),
        blackElo: parseElo(h.BlackElo),
        timeControl: h.TimeControl ? String(h.TimeControl).slice(0, 32) : null,
      };
    } catch (e) { return null; }
  }

  // Kanonische Partie-Daten (Spieler/Ergebnis/Elo/Datum + saubere SAN-Zugliste) zu einer
  // lichess-Game-ID über die same-origin Export-API holen. Zuverlässiger als der og:title
  // (Namen/Elo) UND die DOM-Zugauslese (die auf Analyse-/Study-Ansichten „…"-Lücken liefern
  // kann). Best-effort: bei Fehler null, dann greifen og:title + DOM-Züge als Fallback.
  function fetchLichessGame(id) {
    return fetchMetaWithRetry ? fetchMetaWithRetry(() => fetchLichessGameOnce(id)) : fetchLichessGameOnce(id);
  }

  async function fetchLichessGameOnce(id) {
    try {
      const resp = await fetch(`https://lichess.org/game/export/${id}?clocks=false&evals=false&literate=false`,
        { headers: { 'Accept': 'application/x-chess-pgn' } });
      if (!resp.ok) return null;
      const pgn = await resp.text();
      if (!pgn || /^\s*</.test(pgn)) return null;   // HTML statt PGN → aufgeben
      const hdr = (tag) => { const m = pgn.match(new RegExp('\\[' + tag + ' "([^"]*)"\\]')); return m ? m[1] : null; };
      let result = hdr('Result');
      if (result !== '1-0' && result !== '0-1' && result !== '1/2-1/2') result = null;
      const games = (typeof parsePgnText === 'function') ? parsePgnText(pgn) : [];
      // parsePgnText liefert Zug-OBJEKTE ({san, variations}); der Save braucht SAN-Strings.
      const moves = (games && games[0] && games[0].length)
        ? games[0].map(m => (typeof m === 'string' ? m : m && m.san)).filter(Boolean)
        : null;
      return {
        white: hdr('White') ? hdr('White').slice(0, 120) : null,
        black: hdr('Black') ? hdr('Black').slice(0, 120) : null,
        result,
        whiteElo: parseElo(hdr('WhiteElo')),
        blackElo: parseElo(hdr('BlackElo')),
        playedAt: chessComPlayedAt({ Date: hdr('UTCDate'), EndTime: hdr('UTCTime') }),
        timeControl: hdr('TimeControl') ? hdr('TimeControl').slice(0, 32) : null,
        moves,
      };
    } catch (e) { return null; }
  }

  // Kapitel einer lichess-Übertragung oder -Studie (v1.75.0): dort gibt es keine Partie-Id, also auch keinen
  // Export-Abruf — und im og:title der Seite stehen Turnier und Runde, keine Spieler. lichess liefert das Kapitel
  // aber same-origin als PGN (`/api/study/<runde>/<kapitel>.pgn`), mit Spielern, Elo, Ergebnis, Datum und den
  // Zügen bis zum aktuellen Stand (laufende Partie: Result „*"). Bei einer Übertragung mit Wiederholung, solange
  // Namen fehlen; ein Studienkapitel ohne Spieler ist dagegen der Normalfall und wird nur einmal gefragt.
  function fetchLichessChapter(ref) {
    return (fetchMetaWithRetry && ref.kind === 'broadcast')
      ? fetchMetaWithRetry(() => fetchLichessChapterOnce(ref)) : fetchLichessChapterOnce(ref);
  }

  async function fetchLichessChapterOnce(ref) {
    try {
      // Ohne Uhren/Kommentare/Varianten angefragt; parsePgnGame kommt auch mit der vollen Fassung zurecht.
      const resp = await fetch(`https://lichess.org/api/study/${ref.studyId}/${ref.chapterId}.pgn?clocks=false&comments=false&variations=false`,
        { headers: { 'Accept': 'application/x-chess-pgn' } });
      if (!resp.ok) return null;
      const pgn = await resp.text();
      if (!pgn || /^\s*</.test(pgn)) return null;   // HTML statt PGN → aufgeben
      const { headers: h, moves } = parsePgnGame(pgn);
      // „?" ist im PGN „unbekannt" (Brett noch nicht besetzt, Studienkapitel ohne Spieler).
      const name = (v) => { const s = String(v || '').trim(); return s && s !== '?' ? s.slice(0, 120) : null; };
      let result = h.Result || null;
      if (result !== '1-0' && result !== '0-1' && result !== '1/2-1/2') result = null;
      // Datum: `Date` ist der Spieltag, `UTCDate`/`UTCTime` der Zeitpunkt, zu dem lichess das Kapitel angelegt hat.
      // Bei einer Übertragung ist das derselbe Tag (dann mit Uhrzeit); in einer Studie über eine alte Partie nicht —
      // dort gilt `Date`. Ein unvollständiges `Date` („1985.??.??") ergibt kein Datum statt des Anlegetags.
      const day = /^\d{4}\.\d{2}\.\d{2}$/;
      let playedAt = null;
      if (day.test(h.Date || '')) playedAt = chessComPlayedAt({ Date: h.Date, EndTime: h.UTCDate === h.Date ? h.UTCTime : null });
      else if (!h.Date) playedAt = chessComPlayedAt({ Date: h.UTCDate, EndTime: h.UTCTime });
      return {
        white: name(h.White),
        black: name(h.Black),
        result,
        whiteElo: parseElo(h.WhiteElo),
        blackElo: parseElo(h.BlackElo),
        playedAt,
        timeControl: name(h.TimeControl) ? name(h.TimeControl).slice(0, 32) : null,
        moves: moves.length ? moves : null,
      };
    } catch (e) { return null; }
  }

  // Metadaten der aktuellen Partie (Quelle, externe ID, Spieler, Ergebnis, URL).
  // Async, weil chess.com die Spielernamen erst per Callback-API liefert.
  async function getGameMeta() {
    const site = detectSiteKey();
    const meta = {
      source: site === 'chesscom' ? 'chess.com' : 'lichess',
      externalId: null,
      result: getGameResult(),
      sourceUrl: location.href,
      white: null,
      black: null,
      playedAt: null,
      whiteElo: null,
      blackElo: null,
      timeControl: null,
      moves: null,
    };
    let chessComGame = null;
    try {
      if (site === 'lichess') {
        // Nur echte Partie-Adressen: auf dem Analysebrett (/analysis) oder /broadcast/… gibt es keine
        // Partie-Id — dort bleibt sie null, sonst fielen alle dort gespeicherten Partien bei RookHub
        // auf einen Datensatz zusammen.
        meta.externalId = lichessGameId(location.pathname);
      } else {
        // Nur echte Partie-Adressen, Art aus dem Pfad (S1-007) — kein Rückfall auf irgendeine Zahl im Pfad.
        chessComGame = chessComGameId(location.pathname);
        if (chessComGame) meta.externalId = chessComGame.id;
      }
    } catch (e) {}
    const players = parsePlayersFromMeta();
    meta.white = players.white;
    meta.black = players.black;
    meta.whiteElo = players.whiteElo;
    meta.blackElo = players.blackElo;
    // lichess: kanonische Daten (Spieler/Ergebnis/Elo/Datum + saubere Züge) via Export-API.
    if (site === 'lichess' && meta.externalId) {
      const g = await fetchLichessGame(meta.externalId);
      if (g) {
        if (g.white) meta.white = g.white;
        if (g.black) meta.black = g.black;
        if (g.result) meta.result = g.result;
        if (g.playedAt) meta.playedAt = g.playedAt;
        if (g.whiteElo != null) meta.whiteElo = g.whiteElo;
        if (g.blackElo != null) meta.blackElo = g.blackElo;
        if (g.timeControl) meta.timeControl = g.timeControl;
        if (g.moves) meta.moves = g.moves;
      }
    }
    // lichess-Übertragung/-Studie: keine Partie-Id (bleibt null), aber das Kapitel-PGN nennt Spieler, Elo, Ergebnis
    // und Datum. Nur wenn die Adresse das Kapitel nennt (lichessChapterRef).
    const chapter = (site === 'lichess' && !meta.externalId) ? lichessChapterRef(location.pathname) : null;
    if (chapter) {
      const g = await fetchLichessChapter(chapter);
      if (g) {
        if (g.white) meta.white = g.white;
        if (g.black) meta.black = g.black;
        if (g.result) meta.result = g.result;
        if (g.playedAt) meta.playedAt = g.playedAt;
        if (g.whiteElo != null) meta.whiteElo = g.whiteElo;
        if (g.blackElo != null) meta.blackElo = g.blackElo;
        if (g.timeControl) meta.timeControl = g.timeControl;
        // Die PGN-Züge schlagen die DOM-Auslese nur, wenn sie mindestens so lang sind: bei einer laufenden Partie
        // kann die Seite (Websocket) einen Zug weiter sein als die Schnittstelle. Sonst bleibt meta.moves leer, und
        // der Aufrufer nimmt wie bisher die DOM-Züge.
        let domCount = 0;
        try { domCount = (getGameMoves() || []).length; } catch (e) {}
        if (g.moves && g.moves.length >= domCount) meta.moves = g.moves;
      }
    }
    // chess.com: kanonische Header (Spieler/Ergebnis/Datum/Elo) nachziehen.
    if (site === 'chesscom' && chessComGame) {
      const h = await fetchChessComHeaders(meta.externalId, chessComGame.daily);
      if (h) {
        if (h.white) meta.white = h.white;
        if (h.black) meta.black = h.black;
        if (h.result) meta.result = h.result;
        if (h.playedAt) meta.playedAt = h.playedAt;
        if (h.whiteElo != null) meta.whiteElo = h.whiteElo;
        if (h.blackElo != null) meta.blackElo = h.blackElo;
        if (h.timeControl) meta.timeControl = h.timeControl;
        // Zuege aus chess.coms eigener Antwort schlagen die DOM-Auslese: sie sind vollstaendig, auch
        // wenn die Seite gerade keine Zugliste zeigt (Analyseseite, Review-Tab).
        if (h.moves && h.moves.length) meta.moves = h.moves;
      }
    }
    return meta;
  }

  // Spieler der gezeigten Partie fuer die Pruefung (v1.94.0): RookHub vergleicht sie mit den Plattform-Namen im Profil und
  // prueft dann nur gegen Repertoires der gespielten Farbe. Nur bei einer echten Partie-Adresse (externalId) — auf dem
  // Analysebrett und in Studien stehen keine verlaesslichen Namen. null = unbekannt; auch, wenn die Plattform nicht binnen
  // `waitMs` antwortet: die Pruefung wartet nicht laenger und laeuft dann ohne Farbe.
  const PLAYERS_WAIT_MS = 3000;
  async function getGamePlayers(waitMs = PLAYERS_WAIT_MS) {
    let timer = null;
    const meta = await Promise.race([
      getGameMeta().catch(() => null),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), waitMs); }),
    ]);
    clearTimeout(timer);
    if (!meta || !meta.externalId || !meta.white || !meta.black) return null;
    return { source: meta.source, white: meta.white, black: meta.black };
  }

  // ─── Export ──────────────────────────────────────────────────────────
  (self.RepCheckContent = self.RepCheckContent || {}).gameMeta = {
    init(deps) { ({ getAdapter, detectSiteKey, getGameMoves } = deps); },
    getGameResult, parseElo, splitNameElo, parsePlayersFromMeta,
    fetchChessComHeaders, fetchChessComHeadersOnce, fetchLichessGame, fetchLichessGameOnce,
    fetchLichessChapter, fetchLichessChapterOnce, getGameMeta, getGamePlayers,
  };
})();
