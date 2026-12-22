// content.js-Teil (Zerlegung Z37): RookHub-Aufrufe von chess.com/lichess aus — alle ueber den Background-Worker
// (`rookhub-fetch`, CORS-frei, Egress-Allowlist dort). Endpunkte: analyze-game, games, games/known,
// games/{id}/analyze; dazu der Teilen-Link einer gespeicherten Partie. Kein Zustand. Seit v1.85.0 mit Token ODER Gast
// (lib/rookhub-client.js sendAuthed, per Manifest davor geladen).
//
// Laden: Manifest content_scripts, VOR content.js → self.RepCheckContent.rookhubApi; `t` setzt content.js per init().
(function () {
  'use strict';

  // Wie content.js: laeuft content.js in diesem Tab schon (das Popup laedt die Manifest-Liste nach), nichts neu anlegen.
  if (window.__rdc_loaded) return;

  let t;   // Uebersetzer aus content.js (init)

  // ─── RookHub Fetch ──────────────────────────────────────────────────
  // Server-seitige Partie-Analyse: kein Vorab-Pull des Repertoires noetig.
  // Fetch laeuft ueber den Background-Service-Worker — der hat `host_permissions`
  // und ist nicht an die Page-CORS-Policy gebunden. Das macht die Extension
  // robust gegenueber RookHub-Instanzen, deren CORS-Policy chess.com nicht
  // explizit erlaubt.
  function rookhubProxy(req) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(
          Object.assign({ type: 'rookhub-fetch' }, req),
          (response) => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message || 'runtime error'));
              return;
            }
            if (!response) {
              reject(new Error(t('err.noBackground')));
              return;
            }
            resolve(response);
          }
        );
      } catch (e) {
        reject(e);
      }
    });
  }

  // Anfrage mit Token ODER Gast (cfg aus loadRookhubConfig, v1.85.0): lib/rookhub-client.js sendAuthed baut Kopfzeilen und
  // legt bei 401 eines Gasts EINMAL einen neuen an (nur mit vorliegender Zustimmung) — der Versand bleibt rookhubProxy.
  function authed(cfg, path, opts) {
    const R = self.RepCheckRookhub;
    if (!R || typeof R.sendAuthed !== 'function') return Promise.reject(new Error(t('err.libMissing')));
    return R.sendAuthed(chrome, cfg, path, opts, t, rookhubProxy);
  }
  // Fehlertext einer Antwort: 401 → Token ungültig; 403 guest_account (RookHub < 1.179.0 lässt Gäste hier nicht) →
  // guest.err.account; sonst Worker-Fehler bzw. HTTP-Status.
  function httpError(resp) {
    if (resp.status === 401) return new Error(t('err.tokenInvalid'));
    if (resp.status === 403 && resp.body && resp.body.code === 'guest_account') {
      const e = new Error(t('guest.err.account'));
      e.guestAccount = true;
      return e;
    }
    return new Error(resp.error || t('err.rookhubHttp', { status: resp.status }));
  }

  // POST /api/extension/analyze-game. Antwort:
  // { deviation, gaps, inRepertoire, fenBeforeDeviation, repertoireFileCount, illegalMoveAt, code, reason }.
  // reason (v1.95.0): 'repertoire_end' | 'own_deviation' | 'opponent_deviation' | null; aeltere RookHub schicken das Feld nicht.
  // options.players = { source, white, black } (v1.94.0): daraus leitet RookHub die gespielte Farbe ab; aeltere RookHub
  // ignorieren die Felder und vergleichen mit allen Repertoires.
  async function rookhubAnalyzeGame(cfg, moves, options) {
    if (!cfg || !cfg.url || !cfg.token) throw new Error(t('err.urlTokenMissing'));
    const resp = await authed(cfg, '/api/extension/analyze-game', {
      body: { moves: moves || [], kind: 'Opening', refresh: !!(options && options.refresh), ...((options && options.players) || {}) },
    });
    if (!resp.ok) throw httpError(resp);
    return resp.body;
  }

  // Schickt die SAN-Zugliste + Best-Effort-Metadaten; der Server baut daraus das PGN
  // (reicheres Format als ein vorgebautes PGN: Spieler/Ergebnis/Game-ID für Dedup + Anzeige).
  async function rookhubSaveGame(cfg, moves, meta) {
    if (!cfg || !cfg.url || !cfg.token) throw new Error(t('err.urlTokenMissing'));
    const resp = await authed(cfg, '/api/extension/games', {
      body: ({
        source: meta.source,
        moves: moves,
        externalId: meta.externalId,
        white: meta.white,
        black: meta.black,
        result: meta.result,
        sourceUrl: meta.sourceUrl,
        playedAt: meta.playedAt,
        whiteElo: meta.whiteElo,
        blackElo: meta.blackElo,
        // Bedenkzeit in der Schreibweise der Plattform („180+2"); RookHub >= 0.526.0 zeigt sie in der
        // Partienliste, aeltere ignorieren das Feld.
        timeControl: meta.timeControl,
        // Aus der Uebersicht gesendete Partien sollen gleich gerechnet werden (RookHub >= 0.524.0;
        // aeltere ignorieren das Feld, die Partie ist trotzdem gespeichert).
        analyze: !!meta.analyze,
      }),
    });
    if (!resp.ok) throw httpError(resp);
    return resp.body;
  }

  /**
   * Welche dieser Partien liegen schon bei RookHub? `[]` heisst „keine davon" — auch bei einer aelteren
   * RookHub-Version, die den Endpunkt nicht kennt (404), dann bleiben eben alle Knoepfe stehen. `null`
   * heisst „keine Auskunft" (Netzfehler, 401, 5xx, kaputte Antwort): der Aufrufer merkt sich dann nichts
   * und fragt spaeter erneut. Bis v1.68.8 war auch das `[]`, und ein kurzer 502 liess jede Zeile bis zum
   * Neuladen als „nicht bei RookHub" stehen (↗ statt ✓/📈).
   */
  async function rookhubKnownGames(cfg, source, ids) {
    if (!cfg || !cfg.url || !cfg.token || !ids.length) return [];
    try {
      const resp = await authed(cfg, '/api/extension/games/known', { body: { source, externalIds: ids } });
      if (resp && resp.status === 404) return [];
      return resp && resp.ok && Array.isArray(resp.body) ? resp.body : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * „In RookHub analysieren" fuer eine Partie, die schon dort liegt (RookHub >= 0.528.0,
   * `POST /api/extension/games/{id}/analyze`). Wirft mit einer lesbaren Meldung: die Absage-Gruende
   * des Servers (`no-engine`, `too-many-open`) werden uebersetzt, statt eine Sanduhr vorzutaeuschen.
   */
  async function rookhubAnalyzeSavedGame(cfg, id) {
    const resp = await authed(cfg, '/api/extension/games/' + encodeURIComponent(id) + '/analyze', { method: 'POST' });
    if (resp && resp.ok) return resp.body;
    const reason = resp && resp.body && resp.body.reason;
    if (reason === 'no-engine') throw new Error(t('overview.analyzeNoEngine'));
    if (reason === 'too-many-open') throw new Error(t('overview.analyzeTooMany'));
    if (resp && (resp.status === 401 || (resp.status === 403 && resp.body && resp.body.code === 'guest_account'))) throw httpError(resp);
    throw new Error(t('overview.analyzeFailed'));
  }

  // Öffentlicher Teilen-Link der gespeicherten Partie ({url}/g/{shareToken}).
  // saved = Server-Antwort von rookhubSaveGame (SavedGameDetailDto).
  function buildShareLink(cfg, saved) {
    const token = saved && (saved.shareToken || saved.ShareToken);
    if (!cfg || !cfg.url || !token) return '';
    return cfg.url.replace(/\/$/, '') + '/g/' + token;
  }

  // ─── Export ──────────────────────────────────────────────────────────
  (self.RepCheckContent = self.RepCheckContent || {}).rookhubApi = {
    init(deps) { ({ t } = deps); },
    rookhubProxy, rookhubAnalyzeGame, rookhubSaveGame, rookhubKnownGames, rookhubAnalyzeSavedGame, buildShareLink,
  };
})();
