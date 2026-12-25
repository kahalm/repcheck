// Gemeinsamer RookHub-Client der Extension (S1-009): EINE Stelle für Standard-Adresse, Adress-Normalisierung,
// Config-Lesen, Bearer-/JSON-Kopfzeilen und die Fehlerabbildung einer RookHub-Antwort — vor allem 401 → „Token
// ungültig oder abgelaufen" statt eines nackten „HTTP 401". Der eigentliche fetch läuft weiter im Background-Worker
// (`rookhub-fetch`: CORS-frei, Egress-Allowlist); hier wird nur die Nachricht gebaut und die Antwort ausgewertet.
//
// Stand: die drei Import-Pfade in chessable-activity.js (ingest, ingest/chunk, ingest/live) laufen hierüber. Die
// übrigen Aufrufer (Best-effort-Pfade in chessable-activity.js, rookhubProxy in content.js, popup.js bis auf „Trennen") folgen mit
// der Zerlegung von chessable-activity.js/content.js; die Standard-Adresse hält test/rookhub-client.test.js in
// allen Dateien gleich.

(function (root) {
  'use strict';

  // Voreingestellte Instanz (token-lose getReview-Linien, Vorbelegung beim Verbinden). Steht zusätzlich in
  // background.js (Egress-Allowlist), popup.js, welcome.js und chessable-activity.js — der Test hält alle gleich.
  const DEFAULT_URL = 'https://rookhub.org';
  // Bis v1.90.0 die Standard-Adresse. Beide führen auf DIESELBE Instanz (gleiche Datenbank, gleiche Tokens), eine gespeicherte
  // alte Adresse bleibt deshalb gültig und wird nicht umgeschrieben. Gleiche Liste in background.js und video-archiv.js.
  const LEGACY_URL = 'https://rookhub.oberschmid.homes';

  function baseUrl(url) { return String(url || '').replace(/\/$/, ''); }

  // Wurde die Erweiterung aktualisiert oder neu geladen, waehrend das Content-Script lief, ist es abgehaengt:
  // `chrome.runtime.id` fehlt, und jeder Zugriff auf Speicher oder Worker wirft „Extension context invalidated".
  // Vorher wurde daraus „Nicht mit RookHub verbunden" (gemeldet 07.10.2026 mitten in „Kurs holen") — die
  // Verbindung war aber in Ordnung, nur die Seite musste neu geladen werden.
  function contextInvalidated(c, error) {
    // Ohne API-Objekt ist das KEIN Neuladen, sondern ein Aufrufer, der seine API nicht mitgegeben hat.
    if (!c) return false;
    try { if (!c.runtime || !c.runtime.id) return true; } catch (e) { return true; }
    return /context invalidated/i.test(String((error && error.message) || error || ''));
  }
  function isConnected(cfg) { return !!(cfg && cfg.url && cfg.token); }

  function originOf(url) { try { return new URL(String(url || '')).origin; } catch (e) { return null; } }
  function sameOrigin(a, b) { const o = originOf(a); return !!o && o === originOf(b); }
  function isProdOrigin(o) { return o === DEFAULT_URL || o === LEGACY_URL; }
  // Dieselbe RookHub-Instanz: gleicher Origin oder beide Adressen der Standard-Instanz (feste Liste, nie ein Muster).
  function sameInstance(a, b) { return sameOrigin(a, b) || (isProdOrigin(originOf(a)) && isProdOrigin(originOf(b))); }
  function hostOf(url) { try { return new URL(String(url || '')).host; } catch (e) { return String(url || ''); } }

  // Die Config liegt extension-weit in chrome.storage.local (`rookhubConfig`, geschrieben von Popup und Worker).
  function readConfig(chromeApi) {
    const c = chromeApi || root.chrome || (typeof chrome !== 'undefined' ? chrome : undefined);
    return new Promise((resolve) => {
      try {
        c.storage.local.get('rookhubConfig', (r) => resolve((r && r.rookhubConfig) || null));
      } catch (e) { resolve(null); }
    });
  }

  function apiOf(chromeApi) { return chromeApi || root.chrome || (typeof chrome !== 'undefined' ? chrome : undefined); }
  function storageGet(chromeApi, keys) {
    const c = apiOf(chromeApi);
    return new Promise((resolve) => {
      try { c.storage.local.get(keys, (r) => resolve(r || {})); } catch (e) { resolve({}); }
    });
  }
  function storageSet(chromeApi, obj) {
    const c = apiOf(chromeApi);
    return new Promise((resolve) => { try { c.storage.local.set(obj, () => resolve()); } catch (e) { resolve(); } });
  }
  function storageRemove(chromeApi, key) {
    const c = apiOf(chromeApi);
    return new Promise((resolve) => { try { c.storage.local.remove(key, () => resolve()); } catch (e) { resolve(); } });
  }
  // ─── Hintergrund nicht erreichbar (v1.81.2) ─────────────────────────────────────────────────────────────
  // „Could not establish connection. Receiving end does not exist." heißt: runtime.sendMessage fand KEINEN Empfänger —
  // das Hintergrundskript (Chrome: Service-Worker, Firefox: Event-Page) lief nicht oder startete gerade (nach
  // Update/Neuladen, nach Absturz des Erweiterungsprozesses, beim Aufwachen aus dem Leerlauf). Gemeldet 19.12.2026
  // (RepCheck 1.81.0, „Als Linien/Als Baum herunterladen" auf chessiverse): das Popup zeigte die englische Browsermeldung
  // roh in „Download fehlgeschlagen: …". Jetzt: Hintergrund wecken (getBackgroundPage, wo es das gibt), mit kurzer Pause
  // bis zu dreimal neu senden, danach eine übersetzte Meldung (err.backgroundUnreachable, `backgroundUnreachable`).
  const NO_RECEIVER_RE = /receiving end does not exist|could not establish connection/i;
  function isNoReceiver(e) { return NO_RECEIVER_RE.test(String((e && e.message) || e || '')); }
  // Pausen vor dem 2./3./4. Versuch; der Test setzt sie auf 0 (dasselbe Array-Objekt ist exportiert).
  const WAKE_RETRY_MS = [250, 750, 1500];
  function pause(ms) { return new Promise((r) => { if (ms > 0) setTimeout(r, ms); else r(); }); }
  // Weckt eine Event-Page (Firefox) bzw. eine Hintergrundseite; im Chrome-Service-Worker gibt es das nicht (lastError
  // wird geschluckt), in Content-Scripts fehlt die Funktion. Höchstens 1 s, Fehler zählen nicht.
  function wakeBackground(c) {
    return new Promise((resolve) => {
      let fertig = false;
      const ende = () => { if (!fertig) { fertig = true; resolve(); } };
      try {
        if (!c || !c.runtime || typeof c.runtime.getBackgroundPage !== 'function') { ende(); return; }
        setTimeout(ende, 1000);
        const p = c.runtime.getBackgroundPage(() => { try { void c.runtime.lastError; } catch (e) { /* egal */ } ende(); });
        if (p && typeof p.then === 'function') p.then(ende, ende);
      } catch (e) { ende(); }
    });
  }
  function backgroundError(t, cause) {
    const err = new Error(trOf(t)('err.backgroundUnreachable'));
    err.backgroundUnreachable = true;
    err.cause = cause;
    return err;
  }
  function sendOnce(c, msg) {
    return new Promise((resolve, reject) => {
      try {
        c.runtime.sendMessage(msg, (resp) => {
          if (c.runtime.lastError) { reject(new Error(c.runtime.lastError.message || 'runtime error')); return; }
          resolve(resp);
        });
      } catch (e) { reject(e); }
    });
  }
  async function sendWithWake(c, msg, t) {
    for (let i = 0; ; i++) {
      try { return await sendOnce(c, msg); }
      catch (e) {
        if (!isNoReceiver(e)) throw e;
        if (i >= WAKE_RETRY_MS.length) throw backgroundError(t, e);
        if (i === 0) await wakeBackground(c);
        await pause(WAKE_RETRY_MS[i]);
      }
    }
  }
  function sendVia(chromeApi, msg, t) {
    return sendWithWake(apiOf(chromeApi), msg, t);
  }

  // ─── RookHub kurz weg (v1.83.0) ────────────────────────────────────────────────────────────────────────
  // Startet die RookHub-API neu (Deploy, ~20 s), antwortet der Proxy mit 502/503/504 und einer HTML-Seite; der Worker
  // meldete dann „invalid json" und „Alle Kurse holen" brach mitten im Lauf ab (gemeldet 20.12.2026, Kurs 61/73). Die
  // Import-Clients (auth 'import') wiederholen solche Antworten jetzt mit wachsender Pause (zusammen ~77 s plus die
  // Anfragen selbst) und melden jeden Versuch über onRetry; erst danach ein Fehler, der den Statuscode nennt.
  // Nicht vorübergehend: 2xx mit Nicht-JSON (falsche Adresse, keine RookHub-Instanz) und Zeitüberschreitungen.
  const TRANSIENT_STATUS = [502, 503, 504];
  // Pausen vor dem 2.…6. Versuch; der Test setzt sie auf 0 (dasselbe Array-Objekt ist exportiert).
  const TRANSIENT_RETRY_MS = [2000, 5000, 10000, 20000, 40000];
  const NETWORK_ERR_RE = /failed to fetch|networkerror|network error|load failed/i;
  function isTransient(resp) {
    if (!resp || resp.ok) return false;
    const status = resp.status || 0;
    if (TRANSIENT_STATUS.indexOf(status) >= 0) return true;
    if (resp.error === 'invalid json') return status === 0 || status >= 500;
    return status === 0 && NETWORK_ERR_RE.test(String(resp.error || ''));
  }
  async function sendRetrying(send, msg, onRetry) {
    for (let i = 0; ; i++) {
      const resp = await send(msg);
      if (!isTransient(resp) || i >= TRANSIENT_RETRY_MS.length) return resp;
      const ms = TRANSIENT_RETRY_MS[i];
      if (typeof onRetry === 'function') {
        try { onRetry({ seconds: Math.round(ms / 1000), attempt: i + 1, max: TRANSIENT_RETRY_MS.length, status: (resp && resp.status) || 0 }); }
        catch (e) { /* Anzeige ist Nebensache */ }
      }
      await pause(ms);
    }
  }

  // ─── Gastprofil (v1.80.0) ───────────────────────────────────────────────────────────────────────────────
  // Ohne Verbindung holt RepCheck Kurse trotzdem: nach einer einmaligen Zustimmung (`rcGuestConsent`, nur
  // 'granted' wird gemerkt — eine Ablehnung fragt beim nächsten Versuch wieder) legt POST /api/extension/guest
  // ein anonymes Gastkonto samt Extension-Token an. Der Gast-Token liegt GETRENNT von `rookhubConfig` unter
  // `rookhubGuest` = { url, token, tokenId, username, createdAt } — „verbunden" (Statuszeile, Verbinden-Karte,
  // „Erste Schritte") bleibt an `rookhubConfig.token` gebunden. Seit v1.85.0 (RookHub ≥ 1.179.0) nehmen ALLE Wege zu
  // RookHub readImportConfig (Import, Download, Prüfung, 💾, Zeilenknopf, Teilen, Trainingszeit …): das echte Token,
  // sonst den Gast. Ein Gast gilt
  // nur für DIE Instanz, an die gerade gesendet würde (konfigurierte Adresse, sonst die Standard-Adresse) — der
  // Worker-Proxy erlaubt genau diese beiden Ziele, ein Gast öffnet also kein weiteres.
  // Verbindet der Nutzer später ein echtes Konto, übernimmt POST /api/extension/guest/merge alles ins Konto
  // (mergeGuest; im Worker nach der Ein-Klick-Verbindung, im Popup nach „Token von Hand" und beim Öffnen).
  const GUEST_KEY = 'rookhubGuest';
  const GUEST_CONSENT_KEY = 'rcGuestConsent';

  function guestTargetUrl(cfg) { return baseUrl((cfg && cfg.url) || DEFAULT_URL); }
  function guestFor(cfg, guest) {
    return guest && guest.token && guest.url && sameInstance(guest.url, guestTargetUrl(cfg)) ? guest : null;
  }
  async function readGuest(chromeApi) {
    const r = await storageGet(chromeApi, [GUEST_KEY]);
    return r[GUEST_KEY] || null;
  }
  // Nur entfernen, wenn noch DERSELBE Gast gespeichert ist (ein parallel neu angelegter bleibt).
  async function clearGuest(chromeApi, token) {
    const g = await readGuest(chromeApi);
    if (!g || (token && g.token !== token)) return false;
    await storageRemove(chromeApi, GUEST_KEY);
    return true;
  }
  // Ziel der Import-Wege: { url, token, guest } oder null (weder verbunden noch Gast für diese Instanz).
  async function readImportConfig(chromeApi) {
    const r = await storageGet(chromeApi, ['rookhubConfig', GUEST_KEY]);
    const cfg = r.rookhubConfig || null;
    if (isConnected(cfg)) return { url: cfg.url, token: cfg.token, guest: false };
    const g = guestFor(cfg, r[GUEST_KEY]);
    return g ? { url: g.url, token: g.token, guest: true, username: g.username || null } : null;
  }
  function clientLabel(ua) {
    const s = String(ua || '');
    return /Firefox/i.test(s) ? 'Firefox' : /Edg\//i.test(s) ? 'Edge' : /Chrome/i.test(s) ? 'Chrome' : 'Browser';
  }
  // 404 an einem Endpunkt, den die RookHub-Instanz noch nicht kennt (Gastprofil, Download, Übernahme): eigene,
  // übersetzte Meldung statt „HTTP 404" (v1.80.2).
  function tooOldError(t) {
    const err = new Error(trOf(t)('err.rookhubTooOld'));
    err.status = 404;
    err.rookhubTooOld = true;
    return err;
  }

  function trOf(t) { return typeof t === 'function' ? t : (k) => k; }

  // ─── Anonyme Installations-Kennung (v1.86.0, RookHub ≥ 1.179.0) ─────────────────────────────────────────
  // Zufällige UUID je Installation (`rcInstallId`, extension-privat; KEIN Token, keine Konto-Id). Sie steht in der
  // Abschiedsseiten-Adresse (background.js setUninstallURL) und geht bei Gast-Anlage (POST guest) und nach dem Verbinden
  // (POST install) an RookHub — damit lässt sich eine Deinstallation einem Konto/Gast zuordnen. Erzeugt beim Install
  // (Worker) bzw. hier, falls sie fehlt. background.js hat eine eigene Kopie (lädt die Lib nicht); test hält beide gleich.
  const INSTALL_ID_KEY = 'rcInstallId';
  const INSTALL_REPORTED_KEY = 'rcInstallReported';
  const INSTALL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  function newInstallId() {
    const c = root.crypto || (typeof crypto !== 'undefined' ? crypto : null);
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    const b = c && c.getRandomValues ? c.getRandomValues(new Uint8Array(16)) : Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  async function ensureInstallId(chromeApi) {
    const cur = (await storageGet(chromeApi, [INSTALL_ID_KEY]))[INSTALL_ID_KEY];
    if (typeof cur === 'string' && INSTALL_ID_RE.test(cur)) return cur;
    const id = newInstallId();
    await storageSet(chromeApi, { [INSTALL_ID_KEY]: id });
    return id;
  }
  // Browser für Abschiedsseite und install-Meldung: chrome | firefox | edge | other.
  function browserKey(ua) {
    const s = String(ua || '');
    return /Firefox/i.test(s) ? 'firefox' : /Edg\//i.test(s) ? 'edge' : /Chrome/i.test(s) ? 'chrome' : 'other';
  }
  function extVersion(chromeApi) {
    try { return apiOf(chromeApi).runtime.getManifest().version || '?'; } catch (e) { return '?'; }
  }
  // Merker „schon gemeldet": Instanz + Token (Id, sonst ein kurzer Hash, nie der Token selbst) + Version.
  async function installReportKey(cfg, version) {
    let wer = cfg.tokenId != null ? 'id' + cfg.tokenId : null;
    if (!wer) { const h = await sha256Hex(String(cfg.token || '')); wer = 'h' + (h ? h.slice(0, 16) : String(cfg.token || '').length); }
    return (originOf(cfg.url) || baseUrl(cfg.url)) + '|' + wer + '|' + version;
  }
  // POST /api/extension/install { installId, version, browser } mit Token oder Gast — best effort, je Token+Version EINMAL
  // (nach Erfolg oder 404 = ältere RookHub gemerkt; Netz-/Serverfehler → beim nächsten Öffnen erneut). Wirft nie.
  async function reportInstallOnce(chromeApi, cfg, t) {
    try {
      if (!cfg || !cfg.url || !cfg.token) return null;
      const version = extVersion(chromeApi);
      const key = await installReportKey(cfg, version);
      if ((await storageGet(chromeApi, [INSTALL_REPORTED_KEY]))[INSTALL_REPORTED_KEY] === key) return { skipped: true };
      const installId = await ensureInstallId(chromeApi);
      const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
      const resp = await sendAuthed(chromeApi, cfg, '/api/extension/install', { body: { installId, version, browser: browserKey(ua) } }, t);
      if (resp && (resp.ok || resp.status === 404)) {
        await storageSet(chromeApi, { [INSTALL_REPORTED_KEY]: await installReportKey(cfg, version) });
        return { ok: !!resp.ok, status: resp.status };
      }
      return { error: (resp && resp.status) || 'no response' };
    } catch (e) {
      return { error: String((e && e.message) || e) };
    }
  }

  // POST /api/extension/guest (ohne Authorization) → rookhubGuest speichern. Seit v1.86.0 mit der anonymen
  // Installations-Kennung (RookHub ≥ 1.179.0; ältere ignorieren das Feld).
  async function createGuest(chromeApi, url, t) {
    const base = baseUrl(url);
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const installId = await ensureInstallId(chromeApi);
    const msg = {
      type: 'rookhub-fetch', url: base + '/api/extension/guest', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ client: clientLabel(ua), installId }), expect: 'json',
    };
    const resp = await sendVia(chromeApi, msg, t);
    if (resp && resp.status === 404) throw tooOldError(t);
    if (!resp || !resp.ok) throw responseError(resp, t);
    const b = resp.body || {};
    if (typeof b.token !== 'string' || !/^rkh_/.test(b.token)) {
      const err = new Error(trOf(t)('popup.conn.errNotRookhub'));
      err.status = resp.status;
      throw err;
    }
    const guest = {
      url: base, token: b.token, tokenId: Number.isInteger(b.tokenId) ? b.tokenId : null,
      username: typeof b.username === 'string' ? b.username : null, createdAt: Date.now(),
    };
    await storageSet(chromeApi, { [GUEST_KEY]: guest });
    return guest;
  }

  // Import-Ziel sicherstellen. Gibt es weder Verbindung noch Gast, wird nur angelegt, wenn `ask` (Popup: fragt den
  // Nutzer, liefert true/false) mitkommt oder `recreate` gesetzt ist (Gast-Token war ungültig — die Zustimmung lag
  // also schon vor). Content-Scripts legen nie von sich aus einen Gast an.
  let guestInFlight = null;
  async function ensureImportConfig(chromeApi, opts) {
    const o = opts || {};
    const t = trOf(o.t);
    const cfg = await readImportConfig(chromeApi);
    if (cfg) return cfg;
    if (typeof o.ask !== 'function' && !o.recreate) {
      const err = new Error(t('err.notConnected'));
      err.notConnected = true;
      throw err;
    }
    const raw = (await storageGet(chromeApi, ['rookhubConfig'])).rookhubConfig || null;
    const url = guestTargetUrl(raw);
    const consent = (await storageGet(chromeApi, [GUEST_CONSENT_KEY]))[GUEST_CONSENT_KEY];
    if (consent !== 'granted') {
      if (typeof o.ask !== 'function') {
        const err = new Error(t('err.notConnected'));
        err.notConnected = true;
        throw err;
      }
      const ja = await o.ask(hostOf(url));
      if (!ja) {
        const err = new Error(t('guest.err.denied'));
        err.consentDenied = true;
        throw err;
      }
      await storageSet(chromeApi, { [GUEST_CONSENT_KEY]: 'granted' });
    }
    if (!guestInFlight) guestInFlight = createGuest(chromeApi, url, t).finally(() => { guestInFlight = null; });
    const g = await guestInFlight;
    return { url: g.url, token: g.token, guest: true, username: g.username };
  }

  // Gast ins echte Konto übernehmen (POST /api/extension/guest/merge mit dem ECHTEN Token). Ergebnis:
  // null (nichts zu tun), { merged: true, … } (übernommen, Gast lokal gelöscht), { discarded: true } (Server kennt den
  // Gast nicht mehr: abgelaufen/schon übernommen → lokal verworfen) oder { error } (Netz/Server — Gast bleibt, nächster
  // Versuch beim nächsten Öffnen des Popups).
  async function mergeGuest(chromeApi, cfg, t) {
    if (!isConnected(cfg)) return null;
    const g = await readGuest(chromeApi);
    if (!g || !g.token || !sameInstance(g.url, cfg.url)) return null;
    let resp;
    try { resp = await sendVia(chromeApi, buildMessage(cfg, '/api/extension/guest/merge', { body: { guestToken: g.token } }), t); }
    catch (e) { return { error: String((e && e.message) || e) }; }
    if (resp && resp.ok) {
      await clearGuest(chromeApi, g.token);
      return Object.assign({}, resp.body || {}, { merged: true });
    }
    if (resp && resp.status === 400 && resp.body && resp.body.code === 'guest_token_invalid') {
      await clearGuest(chromeApi, g.token);
      return { discarded: true };
    }
    if (resp && resp.status === 404) return { error: tooOldError(t).message, status: 404, rookhubTooOld: true };
    return { error: responseError(resp, t).message, status: (resp && resp.status) || 0 };
  }

  // Dateiname für den PGN-Download: Kursname (sonst Quelle-Id), ohne Zeichen, die ein Dateisystem ablehnt; der Baum
  // (format 'tree', v1.80.1) endet auf „_tree.pgn" wie der Content-Disposition-Name des Servers.
  const PGN_FORMATS = ['lines', 'tree'];
  function pgnFormat(format) { return PGN_FORMATS.indexOf(format) >= 0 ? format : 'lines'; }
  function pgnFileName(source, courseId, courseName, format) {
    let s = String(courseName || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim();
    s = s.replace(/^[.\s]+|[.\s]+$/g, '');
    if (!s) s = (String(source || 'course') + '-' + String(courseId || '')).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/-$/, '');
    if (s.length > 120) s = s.slice(0, 120).trim();
    return s + (pgnFormat(format) === 'tree' ? '_tree' : '') + '.pgn';
  }

  // GET /api/extension/course-pgn über den Worker: { pgn } oder { none: true } (404: noch nichts importiert);
  // ohne Verbindung und ohne Gast ist ebenfalls nichts da. Wirft bei anderen Fehlern. `format`: 'lines' (Standard, eine
  // Partie je Linie wie in RookHub gespeichert) oder 'tree' (alle Linien zu einem Zugbaum je Startstellung, baut der Server).
  async function fetchCoursePgn(chromeApi, source, courseId, t, format) {
    const cfg = await readImportConfig(chromeApi);
    if (!cfg) return { none: true };
    const path = '/api/extension/course-pgn?source=' + encodeURIComponent(source) + '&courseId=' + encodeURIComponent(courseId) +
      '&format=' + pgnFormat(format);
    const resp = await sendVia(chromeApi, buildMessage(cfg, path, { method: 'GET', expect: 'text' }), t);
    // Ab RookHub 1.172.1: 404 + code 'not_imported' = Kurs liegt (noch) nicht vor. Ein 404 ohne diesen Code heißt, die
    // Instanz kennt den Endpunkt nicht (zu alt).
    if (resp && resp.status === 404) {
      let b = resp.body;
      if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
      if (b && b.code === 'not_imported') return { none: true };
      throw tooOldError(t);
    }
    if (resp && resp.status === 401 && cfg.guest) { await clearGuest(chromeApi, cfg.token); return { none: true }; }
    if (!resp || !resp.ok) {
      // Fehler kommen als JSON, der Worker reicht bei expect 'text' den rohen Text durch.
      let body = resp && resp.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
      throw responseError(resp ? Object.assign({}, resp, { body }) : resp, t);
    }
    return { pgn: typeof resp.body === 'string' ? resp.body : '' };
  }

  // Text als Datei speichern — Blob + <a download> aus dem Popup (keine Berechtigung `downloads` nötig).
  // `env` = { document, URL, Blob, setTimeout }; die Blob-URL bleibt eine Minute gültig (Firefox liest sie asynchron).
  function saveTextFile(env, text, fileName) {
    const blob = new env.Blob([text], { type: 'application/x-chess-pgn' });
    const href = env.URL.createObjectURL(blob);
    const a = env.document.createElement('a');
    a.href = href;
    a.download = fileName;
    a.style.display = 'none';
    (env.document.body || env.document.documentElement).appendChild(a);
    a.click();
    a.remove();
    (env.setTimeout || setTimeout)(() => { try { env.URL.revokeObjectURL(href); } catch (e) { /* egal */ } }, 60000);
    return { href, fileName };
  }

  // Die Nachricht an den Worker. Mit `body` wird er als JSON geschickt (Standard-Methode dann POST).
  function buildMessage(cfg, path, opts) {
    const o = opts || {};
    const hasBody = o.body !== undefined;
    const headers = { 'Authorization': 'Bearer ' + cfg.token };
    if (hasBody) headers['Content-Type'] = 'application/json';
    headers['Accept'] = o.expect === 'text' ? 'text/plain, application/json' : 'application/json';
    const msg = { type: 'rookhub-fetch', url: baseUrl(cfg.url) + path, method: o.method || (hasBody ? 'POST' : 'GET'), headers };
    if (hasBody) msg.body = typeof o.body === 'string' ? o.body : JSON.stringify(o.body);
    msg.expect = o.expect || 'json';
    return msg;
  }

  // Fehler aus einer Worker-Antwort ({ ok, status, body, error } oder nichts). 401 heißt immer: Token ungültig oder
  // widerrufen — der Nutzer muss neu verbinden; RookHub schreibt dazu keinen Text, also nie „HTTP 401" zeigen.
  function responseError(resp, t) {
    const tr = typeof t === 'function' ? t : (k) => k;
    const status = (resp && resp.status) || 0;
    let message;
    if (!resp) message = tr('err.noBackground');
    else if (status === 401) message = tr('err.tokenInvalid');
    // Gast-Token an einem Endpunkt, der ein echtes Konto braucht (Partie speichern, Teilen …).
    else if (status === 403 && resp.body && resp.body.code === 'guest_account') message = tr('guest.err.account');
    // Proxy-Fehlerseite (RookHub startet neu / ist weg): verständlich mit Statuscode statt „invalid json".
    else if (isTransient(resp)) message = tr('err.rookhubUnavailable', { status: status || '–' });
    // Zu groß (413, v1.84.0): nginx schickt dafür HTML („invalid json“), neuere RookHub JSON — beides wird zu einer Meldung.
    else if (status === 413) message = tr('err.courseTooLarge');
    else message = (resp.body && typeof resp.body.message === 'string' && resp.body.message) || resp.error || tr('err.http', { status });
    const err = new Error(message);
    err.status = status;
    err.tokenInvalid = status === 401;
    if (isTransient(resp)) err.rookhubUnavailable = true;
    if (status === 413) err.courseTooLarge = true;
    if (status === 403 && resp && resp.body && resp.body.code === 'guest_account') err.guestAccount = true;
    return err;
  }

  // ─── Gäste dürfen alles, Leerzustand, Einstellung (v1.85.0, braucht RookHub ≥ 1.179.0) ──────────────────────
  // Neue Repertoires automatisch für die Prüfung markieren (`rcAutoUseForExtension`, Popup → Einstellungen). Fehlt der
  // Schlüssel, gilt true. Jeder Kurs-Import (course-import, chessable/ingest, ingest/chunk, ingest/live) schickt den Wert
  // als `useForExtension` mit — der Server setzt UseForExtension nur, wenn er dabei ein Eröffnungs-Repertoire NEU anlegt;
  // ältere Server ignorieren das Feld. Gelesen wird beim Senden, nicht beim Laden.
  const AUTO_USE_KEY = 'rcAutoUseForExtension';
  async function readAutoUseForExtension(chromeApi) {
    const v = (await storageGet(chromeApi, [AUTO_USE_KEY]))[AUTO_USE_KEY];
    return v !== false;
  }
  async function withUseForExtension(chromeApi, body) {
    return Object.assign({}, body || {}, { useForExtension: await readAutoUseForExtension(chromeApi) });
  }

  // Anfrage mit einer Config aus readImportConfig ({ url, token, guest }) — für alle Wege, die seit v1.85.0 auch Gäste
  // gehen (Prüfung, 💾, Knopf je Partiezeile, Teilen, Repertoire-Liste …). Liefert die ROHE Worker-Antwort (die Aufrufer
  // haben eigene Fehlerbilder). Liefert ein GAST-Token 401 (abgelaufen, widerrufen, übernommen), wird er verworfen und
  // EINMAL neu angelegt — nur wenn die Zustimmung schon vorlag (ensureImportConfig mit recreate prüft rcGuestConsent),
  // dann wird wiederholt; `cfg` trägt danach den neuen Token. Ein echter Token wird nie gegen einen Gast getauscht.
  // `sendFn(msg)` (optional) ersetzt den Versand, z. B. den eigenen Proxy von content.js.
  async function sendAuthed(chromeApi, cfg, path, ro, t, sendFn) {
    const send = typeof sendFn === 'function' ? sendFn : (m) => sendVia(chromeApi, m, t);
    let resp = await send(buildMessage(cfg, path, ro));
    if (resp && resp.status === 401 && cfg && cfg.guest) {
      await clearGuest(chromeApi, cfg.token);
      let neu;
      try { neu = await ensureImportConfig(chromeApi, { t, recreate: true }); } catch (e) { return resp; }
      cfg.url = neu.url;
      cfg.token = neu.token;
      cfg.guest = !!neu.guest;
      resp = await send(buildMessage(cfg, path, ro));
    }
    return resp;
  }

  // Leerzustand der Prüfung: RookHub ≥ 1.179.0 meldet code 'no_repertoire', ältere nur repertoireFileCount 0.
  function isNoRepertoire(analysis) {
    return !!analysis && (analysis.code === 'no_repertoire' || analysis.repertoireFileCount === 0);
  }

  // Es gibt markierte Repertoires, aber keines der Farbe, die der Nutzer in der Partie hatte (nur wenn die Anfrage Spieler nennt).
  function isNoRepertoireForColor(analysis) {
    return !!analysis && analysis.code === 'no_repertoire_for_color';
  }

  // GET /api/extension/repertoires — ohne `all` nur die für die Prüfung markierten Eröffnungs-Repertoires (wie bisher),
  // mit `all` (RookHub ≥ 1.179.0) ALLE eigenen Eröffnungs-Repertoires samt useForExtension. Ältere Server ignorieren
  // all=true und liefern nur die markierten. Wirft bei Fehlern (responseError).
  async function fetchRepertoires(chromeApi, cfg, opts, t) {
    const o = opts || {};
    const path = '/api/extension/repertoires?' + (o.all ? 'all=true&' : '') + 'kind=opening';
    const resp = await sendAuthed(chromeApi, cfg, path, { method: 'GET' }, t, o.send);
    if (!resp || !resp.ok) throw responseError(resp, t);
    return Array.isArray(resp.body) ? resp.body : [];
  }

  // PUT /api/extension/repertoires/{id}/use-for-extension (RookHub ≥ 1.179.0) → { id, useForExtension }. 404 = nicht das
  // eigene Repertoire oder eine Instanz ohne den Endpunkt; ohne Servertext heißt das „RookHub zu alt".
  async function setUseForExtension(chromeApi, cfg, id, on, t, sendFn) {
    const path = '/api/extension/repertoires/' + encodeURIComponent(id) + '/use-for-extension';
    const resp = await sendAuthed(chromeApi, cfg, path, { method: 'PUT', body: { useForExtension: !!on } }, t, sendFn);
    if (resp && resp.status === 404 && !(resp.body && typeof resp.body.message === 'string')) throw tooOldError(t);
    if (!resp || !resp.ok) throw responseError(resp, t);
    const b = resp.body || {};
    return { id: b.id != null ? b.id : id, useForExtension: typeof b.useForExtension === 'boolean' ? b.useForExtension : !!on };
  }

  // ─── Große Kurse in Teilen (v1.84.0) ────────────────────────────────────────────────────────────────────
  // Gemeldet 19.12.2026 (chessiverse, bezahlter Kurs): „reading → sending → invalid json“. Der Kurs war als EINE Anfrage
  // über 15 MB — nginx antwortete mit einer HTML-413, der Worker meldete „invalid json“; lief der Upload länger als 30 s,
  // riss er ganz ab (Firefox legt den Hintergrund nach 30 s Leerlauf schlafen). Jetzt: passt die Anfrage nicht in
  // COURSE_PART_BYTES, fragt courseImport erst nach dem Hash des gespeicherten Stands (gleich → nichts senden) und schickt
  // den Kurs sonst in Teilen (RookHub ≥ 1.177.0: uploadId/part/parts/pgnPart, Server hängt sie in Nummernfolge an
  // und importiert mit dem letzten). Die Teile schneidet splitCoursePgn an Partiegrenzen; zusammengesetzt ergeben sie
  // EXAKT das PGN (gleicher Hash wie ein ganzer Upload). `pgn` bleibt in Teil-Anfragen leer: ein älterer RookHub lehnt sie
  // mit 400 ab, statt ein Bruchstück als ganzen Kurs zu speichern.
  const COURSE_PART_BYTES = 3 * 1024 * 1024;
  const COURSE_MAX_PARTS = 64;
  const COURSE_PATH = '/api/extension/course-import';

  function utf8Length(s) {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }
  // Bytes, die ein Text als JSON-Zeichenkette (ohne die Anführungszeichen) braucht.
  function jsonBytes(s) { return utf8Length(JSON.stringify(s)) - 2; }

  // PGN in Stücke von höchstens maxBytes (als JSON) schneiden, bevorzugt vor „[Event “ am Zeilenanfang. Eine einzelne
  // Partie über maxBytes wird hart geteilt (nie zwischen zwei Hälften eines Ersatzzeichenpaars). join('') === pgn.
  function splitCoursePgn(pgn, maxBytes) {
    const text = String(pgn || '');
    const pieces = [];
    const re = /\n(?=\[Event )/g;
    let last = 0, m;
    while ((m = re.exec(text)) !== null) { pieces.push(text.slice(last, m.index + 1)); last = m.index + 1; }
    pieces.push(text.slice(last));
    const out = [];
    let cur = '', curBytes = 0;
    const flush = () => { if (cur) { out.push(cur); cur = ''; curBytes = 0; } };
    for (const piece of pieces) {
      if (!piece) continue;
      const b = jsonBytes(piece);
      if (curBytes + b <= maxBytes) { cur += piece; curBytes += b; continue; }
      flush();
      if (b <= maxBytes) { cur = piece; curBytes = b; continue; }
      // Riesige Einzelpartie: zeichenweise in Scheiben, die passen.
      let start = 0;
      while (start < piece.length) {
        let end = Math.min(piece.length, start + Math.max(1, Math.floor(maxBytes / 6)));
        // So weit wie möglich wachsen lassen (Schritte halbieren), ohne maxBytes zu überschreiten.
        let step = Math.max(1, Math.floor((piece.length - end) / 2));
        while (end < piece.length && step >= 1) {
          const next = Math.min(piece.length, end + step);
          if (jsonBytes(piece.slice(start, next)) <= maxBytes) end = next; else step = Math.floor(step / 2);
        }
        const c = piece.charCodeAt(end - 1);
        if (end < piece.length && c >= 0xd800 && c <= 0xdbff && end - 1 > start) end--;
        out.push(piece.slice(start, end));
        start = end;
      }
    }
    flush();
    return out;
  }

  async function sha256Hex(text) {
    try {
      const subtle = (root.crypto && root.crypto.subtle) || (typeof crypto !== 'undefined' && crypto.subtle);
      if (!subtle || typeof TextEncoder === 'undefined') return null;
      const buf = await subtle.digest('SHA-256', new TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch (e) { return null; }
  }

  function newUploadId() {
    const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let s = 'u';
    const rnd = (root.crypto && root.crypto.getRandomValues) ? root.crypto.getRandomValues(new Uint8Array(23)) : null;
    for (let i = 0; i < 23; i++) s += abc[(rnd ? rnd[i] : Math.floor(Math.random() * 256)) % abc.length];
    return s;
  }

  function courseTooLargeError(t) {
    const err = new Error(trOf(t)('err.courseTooLarge'));
    err.status = 413;
    err.courseTooLarge = true;
    return err;
  }

  // Wiederholbar: Netz weg, Zeitüberschreitung, Hintergrund abgerissen (Port geschlossen) — der Server nimmt denselben Teil
  // ein zweites Mal an (überschreibt), nach dem Abschluss liefert er das gemerkte Ergebnis.
  const PART_RETRY_RE = /timeout|failed to fetch|networkerror|network error|load failed|message port closed|receiving end|before a response/i;
  const PART_RETRY_MS = [1500, 5000];

  // Kurs an RookHub (POST course-import), groß in Teilen. `request` = client.request; `body` = { source, courseId,
  // courseName?, kind?, target?, pgn }; `o.onProgress({ part, parts })` meldet jeden gesendeten Teil.
  async function courseImport(request, body, t, o) {
    const opts = o || {};
    const pgn = String((body && body.pgn) || '');
    const whole = JSON.stringify(body);
    const partBytes = opts.partBytes || COURSE_PART_BYTES;
    if (utf8Length(whole) <= partBytes) return request(COURSE_PATH, { method: 'POST', body });

    // Vorhandenes prüfen: gleicher Stand → nichts senden (RookHub ≥ 1.177.0 liefert hash; ältere ignorieren meta).
    try {
      const q = COURSE_PATH + '?source=' + encodeURIComponent(body.source) + '&courseId=' + encodeURIComponent(body.courseId) + '&meta=true';
      const stored = await request(q, { method: 'GET' });
      const want = (body.target || 'repertoire');
      if (stored && stored.found && typeof stored.hash === 'string' && (stored.target || 'repertoire') === want) {
        const hash = await sha256Hex(pgn);
        if (hash && hash === stored.hash) {
          return {
            target: want, repertoireId: stored.repertoireId == null ? null : stored.repertoireId,
            courseId: stored.courseId == null ? null : stored.courseId, name: stored.name || body.courseName || body.courseId,
            created: false, unchanged: true, games: stored.games || 0,
          };
        }
      }
    } catch (e) { /* Vorab-Prüfung ist Nebensache — dann eben senden */ }

    const meta = Object.assign({}, body, { pgn: '' });
    const envelope = utf8Length(JSON.stringify(Object.assign({}, meta, { uploadId: 'u'.repeat(24), part: 99, parts: 99, pgnPart: '' })));
    const parts = splitCoursePgn(pgn, Math.max(64 * 1024, partBytes - envelope - 64));
    if (parts.length > COURSE_MAX_PARTS) throw courseTooLargeError(t);
    const uploadId = newUploadId();
    let res = null;
    for (let i = 0; i < parts.length; i++) {
      const partBody = Object.assign({}, meta, { uploadId, part: i, parts: parts.length, pgnPart: parts[i] });
      for (let versuch = 0; ; versuch++) {
        try { res = await request(COURSE_PATH, { method: 'POST', body: partBody }); break; }
        catch (e) {
          if (i === 0 && e && e.status === 400 && /valid PGN/i.test(String(e.message || ''))) throw tooOldError(t);
          if (e && e.status === 413) throw courseTooLargeError(t);
          const wiederholbar = !e || !e.status ? PART_RETRY_RE.test(String((e && e.message) || e || '')) : false;
          if (!wiederholbar || versuch >= PART_RETRY_MS.length) throw e;
          await pause(PART_RETRY_MS[versuch]);
        }
      }
      if (typeof opts.onProgress === 'function') {
        try { opts.onProgress({ part: i + 1, parts: parts.length }); } catch (e) { /* Anzeige ist Nebensache */ }
      }
    }
    if (res && res.pending) throw new Error(trOf(t)('err.courseIncomplete'));
    return res;
  }

  // Gespeicherter Stand eines Kurses als PGN ('' = noch keiner). Ein langer Lauf sichert mehrmals; dazwischen kann ein anderer
  // Tab oder Browser denselben Kurs ergänzt haben. Darum vor JEDEM Zusammenführen hier fragen: `known` = der Stand, von dem der
  // Aufrufer ausgeht (zuletzt gelesen oder gesendet). Passt sein Hash, geht kein PGN über die Leitung (meta=true, RookHub
  // ≥ 1.177.0; ältere ignorieren den Parameter und liefern das PGN gleich mit).
  async function storedCoursePgn(request, source, courseId, known) {
    const q = COURSE_PATH + '?source=' + encodeURIComponent(source) + '&courseId=' + encodeURIComponent(courseId);
    if (known) {
      const m = await request(q + '&meta=true', { method: 'GET' });
      if (!m || !m.found) return known;
      if (typeof m.pgn === 'string') return m.pgn;
      const hash = typeof m.hash === 'string' ? await sha256Hex(known) : null;
      if (hash && hash === m.hash) return known;
    }
    const r = await request(q, { method: 'GET' });
    return r && r.found && typeof r.pgn === 'string' ? r.pgn : (known || '');
  }

  // Client mit der Übersetzung des Aufrufers (jede Oberfläche hat ihre eigene Sprachwahl).
  function create(options) {
    const o = options || {};
    const t = typeof o.t === 'function' ? o.t : (k) => k;
    // In Firefox-Content-Scripts ist `root` (self) das Fenster der Seite und trägt kein `chrome` — dann der globale Bezeichner.
    const chromeApi = () => o.chrome || root.chrome || (typeof chrome !== 'undefined' ? chrome : undefined);

    function send(msg) {
      return sendWithWake(chromeApi(), msg, t);
    }
    // Import-Wege (lange Läufe) überstehen einen Neustart von RookHub; andere Aufrufer melden sofort.
    // `retryTransient: false` schaltet das für einen Import-Client ab (kurze Popup-Abfragen sollen sofort melden).
    const retrying = o.retryTransient === true || (o.auth === 'import' && o.retryTransient !== false);
    function sendR(msg) {
      return retrying ? sendRetrying(send, msg, o.onRetry) : send(msg);
    }

    // Wirft bei fehlender Verbindung (`notConnected`), Laufzeitfehler und HTTP-Fehler (`status`, `tokenInvalid`);
    // liefert sonst den Antwortrumpf.
    function reloadError() {
      const err = new Error(t('err.extensionReloaded'));
      err.contextInvalidated = true;
      return err;
    }

    // `auth: 'import'` (Kurs-Import-Wege): echtes Token, sonst der Gast (readImportConfig). Liefert der Gast 401
    // (abgelaufen/widerrufen/übernommen), wird er verworfen, EINMAL neu angelegt und die Anfrage wiederholt.
    async function importRequest(path, ro) {
      let cfg;
      try { cfg = await ensureImportConfig(chromeApi(), { t, ask: o.ask }); }
      catch (e) { if (contextInvalidated(chromeApi(), e)) throw reloadError(); throw e; }
      let resp;
      try { resp = await sendR(buildMessage(cfg, path, ro)); }
      catch (e) { if (contextInvalidated(chromeApi(), e)) throw reloadError(); throw e; }
      if (resp && resp.status === 401 && cfg.guest) {
        await clearGuest(chromeApi(), cfg.token);
        cfg = await ensureImportConfig(chromeApi(), { t, ask: o.ask, recreate: true });
        resp = await sendR(buildMessage(cfg, path, ro));
      }
      if (!resp || !resp.ok) throw responseError(resp, t);
      return resp.body;
    }

    async function request(path, opts) {
      const ro = opts || {};
      if (contextInvalidated(chromeApi())) throw reloadError();
      if (o.auth === 'import' && !ro.cfg) return importRequest(path, ro);
      const cfg = ro.cfg || await readConfig(chromeApi());
      if (!cfg && contextInvalidated(chromeApi())) throw reloadError();
      if (!isConnected(cfg)) {
        const err = new Error(t('err.notConnected'));
        err.notConnected = true;
        throw err;
      }
      let resp;
      try { resp = await sendR(buildMessage(cfg, path, ro)); }
      catch (e) { if (contextInvalidated(chromeApi(), e)) throw reloadError(); throw e; }
      if (!resp || !resp.ok) throw responseError(resp, t);
      return resp.body;
    }

    return {
      request, send, readConfig: () => readConfig(chromeApi()),
      // useForExtension (Einstellung rcAutoUseForExtension) reist in JEDER Anfrage mit, bei Teil-Uploads in jedem Teil.
      courseImport: async (body, ro) => courseImport(request, await withUseForExtension(chromeApi(), body), t, ro),
      storedCoursePgn: (source, courseId, known) => storedCoursePgn(request, source, courseId, known),
    };
  }

  const api = {
    DEFAULT_URL, LEGACY_URL, GUEST_KEY, GUEST_CONSENT_KEY, baseUrl, contextInvalidated, isConnected, readConfig, buildMessage,
    responseError, create, sameOrigin, sameInstance, hostOf, guestTargetUrl, guestFor, readGuest, clearGuest, readImportConfig,
    clientLabel, createGuest, ensureImportConfig, mergeGuest, pgnFormat, pgnFileName, fetchCoursePgn, saveTextFile,
    isNoReceiver, sendWithWake, WAKE_RETRY_MS, isTransient, sendRetrying, TRANSIENT_RETRY_MS,
    COURSE_PART_BYTES, COURSE_MAX_PARTS, utf8Length, splitCoursePgn, sha256Hex, courseImport, PART_RETRY_MS,
    AUTO_USE_KEY, readAutoUseForExtension, withUseForExtension, sendAuthed, isNoRepertoire, isNoRepertoireForColor, fetchRepertoires,
    setUseForExtension, INSTALL_ID_KEY, INSTALL_REPORTED_KEY, newInstallId, ensureInstallId, browserKey, reportInstallOnce,
    installReportKey,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RepCheckRookhub = api;
})(typeof self !== 'undefined' ? self : this);
