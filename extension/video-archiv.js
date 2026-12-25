// „Videos sichern" (v1.87.0, braucht RookHub ≥ 1.178.0): lädt Vimeo-Videos von chessly.com und
// chessable.com über den Browser und schickt die Bytes an RookHub (VIDEO-ARCHIV-API-VERTRAG: /api/extension/videos/…).
//
// Ablauf je Video (immer nur EINES gleichzeitig, Warteschlange in chrome.storage.local „rcVideoArchiv"):
//   1. Referer-Regel setzen (declarativeNetRequest, Session-Regel nur für Anfragen ohne Tab = die der Erweiterung, nur
//      vimeo.com/vimeocdn.com/akamaized.net) — Vimeo liefert die Player-Config sonst nicht (Domain-Sperre der Kurs-Anbieter).
//   2. player.vimeo.com/video/<id>/config → HLS-Master → beste Variante ≤ 1080p + Audio-Spur → Media-Playlists.
//   3. POST uploads (Metadaten); fertig vorhanden → überspringen; offener Upload → fortsetzen (s. u.).
//   4. Untertitel (menschliche vor automatischen) als VTT.
//   5. Segmente beider Spuren nach Spielzeit geordnet laden, gebremst nach Spielzeit × Tempo (lib/video-pacing.js, Vorlauf
//      15 s), je Spur in Stücken ≤ 8 MiB per PUT …/tracks/<spur>?offset= hochladen (Upload läuft ungebremst nebenher).
//   6. POST complete, Status pollen bis done/failed.
// Fortsetzen (Neustart des Browsers/Workers): der Stand (uploadId, Spur-Kennung, Bytegröße jedes geladenen Teils, gesendete
// Bytes) liegt in „rcVideoArchiv". POST uploads liefert die beim Server angekommenen Bytes je Spur; daraus bestimmt
// resumePoint das Segment und die zu überspringenden Bytes. Passt die Spur-Kennung nicht (andere Rendition) oder fehlt der
// lokale Stand, wird der Upload verworfen und das Video neu begonnen — lieber neu als ein Strom mit falschen Bytes.
(function (root) {
  'use strict';

  const STATE_KEY = 'rcVideoArchiv';
  const RULE_ID = 9417;
  const KEEP = 30;                    // so viele erledigte/fehlgeschlagene Einträge bleiben in der Liste
  const MAX_UPLOAD_BACKLOG = 3;       // höchstens so viele 8-MiB-Stücke je Spur warten auf den Upload
  const POLL_MS = 3000;
  const POLL_MAX_MS = 30 * 60 * 1000;
  const VIMEO_DOMAINS = ['vimeo.com', 'vimeocdn.com', 'akamaized.net'];
  const DEFAULT_URL = 'https://rookhub.org';   // Standard-Instanz wie lib/rookhub-client.js (test/rookhub-client.test.js)
  const PROD_URLS = [DEFAULT_URL, 'https://rookhub.oberschmid.homes'];   // beide Adressen derselben Instanz (v1.91.0)
  // Fähigkeits-Abfrage (v1.87.0): hat die verbundene RookHub-Instanz die Video-Endpunkte (ab 1.178.0) und einen Speicherort?
  // Ergebnis je Instanz+Token gemerkt, damit nicht jeder Seitenaufruf fragt.
  const AVAIL_KEY = 'rcVideoAvailable';
  const AVAIL_YES_MS = 6 * 60 * 60 * 1000;   // vorhanden: 6 h merken
  const AVAIL_NO_MS = 30 * 60 * 1000;        // fehlt (404/405/503 videos_not_configured/401): 30 min
  const AVAIL_ERR_MS = 2 * 60 * 1000;        // Netz/sonstiger Status: bald erneut
  const REPORTED_KEY = 'rcVideoReported';    // schon an RookHub gemeldete Anbieter-Fehler (je Video + Art), v1.88.6
  // Keine Anfrage bleibt für immer offen: großzügig für ein Stück oder Segment an einer langsamen Leitung, kurz für Nebensachen
  // (Aufräumen, Meldung, Fähigkeits-Abfrage).
  const FETCH_TIMEOUT_MS = 5 * 60 * 1000;
  const SIDE_TIMEOUT_MS = 30 * 1000;
  const MAX_FAIL_STREAK = 2;                 // so viele gescheiterte Videos hintereinander → anhalten (v1.88.6)

  function emptyState() { return { running: false, queue: [], current: null, done: [], errors: [] }; }
  const keyOf = (it) => String(it.source) + ':' + String(it.vimeoId);
  const uploadPath = (id) => '/api/extension/videos/uploads/' + encodeURIComponent(id);

  function createVideoArchiv(env) {
    const Hls = env.Hls, Pacing = env.Pacing;
    const sleep = env.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const now = env.now || (() => Date.now());
    let busy = false;
    let again = false;           // run() kam, während ein Lauf noch endete → danach erneut prüfen (v1.88.3)
    let cancel = null;           // 'current' | 'all' | 'pause' | 'block' | 'resume' (Anhalten zurückgenommen) | null
    const offen = new Set();     // laufende Anfragen des Laufs (je eine Funktion, die sie abbricht)
    let lastSave = 0;

    // ---- Anhalten, Abbrechen, Zeitgrenze ----
    const abgebrochen = () => Object.assign(new Error('cancelled'), { code: 'cancelled', grund: cancel });
    const abbruch = () => { if (cancel && cancel !== 'resume') throw abgebrochen(); };
    // Pause/Abbrechen wirkt sofort: auch eine Anfrage, auf die niemand antwortet, hält den Lauf nicht fest.
    function halteAn(art) {
      cancel = art;
      for (const f of [...offen]) f();
    }
    // Eine Anfrage samt Lesen der Antwort (`lesen(res)`). `lauf`: gehört zum laufenden Video, endet mit Pause/Abbrechen.
    async function abruf(url, init, o, lesen) {
      if (o.lauf) abbruch();
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      let ende = null;
      const vorzeitig = new Promise((_, reject) => { ende = (e) => { reject(e); if (ac) ac.abort(); }; });
      const ms = o.timeoutMs || env.fetchTimeoutMs || FETCH_TIMEOUT_MS;
      const uhr = setTimeout(() => ende(Object.assign(new Error('timeout after ' + Math.round(ms / 1000) + ' s'), { code: 'timeout' })), ms);
      const stopp = () => ende(abgebrochen());
      if (o.lauf) offen.add(stopp);
      try {
        return await Promise.race([(async () => lesen(await env.fetch(url, ac ? Object.assign({ signal: ac.signal }, init) : init)))(), vorzeitig]);
      } finally { clearTimeout(uhr); offen.delete(stopp); }
    }
    // Warten vor einer Wiederholung; im Lauf in kurzen Schritten, damit Pause/Abbrechen sofort greift.
    async function warte(ms, lauf) {
      if (!lauf) { await sleep(ms); return; }
      for (let rest = ms; rest > 0; rest -= 1000) { abbruch(); await sleep(Math.min(rest, 1000)); }
    }

    async function load() {
      const st = await env.storeGet(STATE_KEY);
      const s = Object.assign(emptyState(), st || {});
      s.speed = Pacing.normalizeSpeed(s.speed);   // Tempo (v1.93.0): nie einem gespeicherten Wert ungeprüft vertrauen
      return s;
    }
    // Drosselung (429): zurück auf 1x (ein langsameres Tempo bleibt), das Popup sagt es, bis der Nutzer neu wählt.
    function drosseln(s, status) {
      if (Number(status) !== 429) return;
      if (s.speed > Pacing.DEFAULT_SPEED) { s.speed = Pacing.DEFAULT_SPEED; s.speedReset = now(); }
    }
    // Zustandsänderungen (v1.88.6): NUR noch über mutate — eine serialisierte Kette, die jedes Mal frisch lädt, ändert und
    // schreibt (read-modify-write). Bis 1.88.5 schrieb der Lauf sein am Schleifenanfang geladenes st mit jedem Fortschritt
    // ganz zurück und überschrieb damit eine inzwischen per enqueue angehängte Warteschlange („28 eingereiht", gleich danach
    // „Warteschlange: 0"). Der Lauf schreibt seitdem nur noch current (saveCur) bzw. hängt an done/errors an.
    let chain = Promise.resolve();
    async function rawSave(st) { lastSave = now(); await env.storeSet({ [STATE_KEY]: JSON.parse(JSON.stringify(st)) }); }
    function mutate(fn) {
      const p = chain.then(async () => {
        const st = await load();
        const r = fn(st);
        if (r !== false) await rawSave(st);
        return st;
      });
      chain = p.catch(() => null);
      return p;
    }
    // Fortschritt des laufenden Videos: nur current übernehmen — außer der Eintrag wurde inzwischen verworfen.
    function saveCur(st) {
      return mutate((s) => { if (s.current && st.current && keyOf(s.current.item) !== keyOf(st.current.item)) return false; s.current = st.current; });
    }
    async function saveSoon(st) { if (now() - lastSave >= 1000) await saveCur(st); }

    // ---- RookHub ----
    // Anfragen des laufenden Videos: enden mit Pause/Abbrechen (Aufräumen danach und Abfragen des Popups nicht).
    const rhLauf = (method, path, opts) => rookhub(method, path, Object.assign({ lauf: true }, opts));
    // opts: bytes | text+contentType | json, lauf, einmal (keine Wiederholung), timeoutMs.
    async function rookhub(method, path, opts) {
      const cfg = await env.rookhubConfig();
      if (!cfg || !cfg.url || !cfg.token) throw Object.assign(new Error('not connected to RookHub'), { code: 'not_connected' });
      const base = String(cfg.url).replace(/\/+$/, '');
      if (!/^https:\/\//i.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(base)) throw new Error('rookhub url must be https');
      const o = opts || {};
      const headers = { Authorization: 'Bearer ' + cfg.token, Accept: 'application/json' };
      let body;
      if (o.bytes) { headers['Content-Type'] = 'application/octet-stream'; body = o.bytes; }
      else if (o.text != null) { headers['Content-Type'] = o.contentType || 'text/plain'; body = o.text; }
      else if (o.json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(o.json); }
      let attempt = 0;
      for (;;) {
        attempt++;
        let res, text;
        try {
          [res, text] = await abruf(base + path, { method, headers, body, credentials: 'omit' }, o, async (x) => [x, await x.text()]);
        } catch (e) {
          if (o.einmal || attempt >= (e && e.code === 'timeout' ? 2 : 5) || (e && e.code === 'cancelled')) throw e;
          await warte(Math.min(30000, 5000 * attempt), o.lauf);
          continue;
        }
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (res.status === 429 && attempt < 8 && !o.einmal) {
          const ra = Number(res.headers && res.headers.get && res.headers.get('Retry-After'));
          await warte((Number.isFinite(ra) && ra > 0 ? ra : 10) * 1000, o.lauf);
          continue;
        }
        if ([502, 503, 504].includes(res.status) && attempt < 6 && !o.einmal) { await warte(Math.min(30000, 5000 * attempt), o.lauf); continue; }
        if (res.status === 401) throw Object.assign(new Error('RookHub: token invalid (401)'), { code: 'auth' });
        if (!res.ok) {
          const err = new Error('RookHub ' + method + ' ' + path.split('?')[0] + ': ' + ((data && data.message) || ('HTTP ' + res.status)));
          err.status = res.status; err.code = data && data.code; err.data = data;
          throw err;
        }
        return data;
      }
    }

    // ---- Vimeo (Anbieter-Seite) ----
    // Pausier-Schutz (v1.88.6, Wunsch des Users 20.12.2026): jede Antwort wird geprüft (Hls.classifyResponse). Höchstens EINE
    // Wiederholung nach kurzer Pause, und nur bei Netzfehler/5xx. 401/403/429, HTML statt Daten, Cloudflare-/Captcha-Seite,
    // Umleitung auf eine Anmeldung → Fehler 'provider_blocked' ohne jede Wiederholung: run() hält die ganze Warteschlange an
    // (Upload-Stand bleibt, „Fortsetzen" macht dort weiter). 404, leer, ungültig, falscher Content-Type → 'provider_unexpected'
    // (dieses Video scheitert, keine Wiederholung); 410 bei einem Segment → 'expired' (signierte Adresse abgelaufen, einmal
    // frisch holen). RookHub-Antworten (rookhub()) behalten ihre eigene Wiederholungslogik.
    const PROVIDER_RETRY_MS = 4000;
    function providerError(url, info) {
      const what = info.status && (info.status < 200 || info.status >= 300) ? 'HTTP ' + info.status : info.reason;
      const err = new Error('Vimeo: unexpected response (' + what + ')');
      err.status = info.status;
      err.code = info.block ? 'provider_blocked' : info.status === 410 ? 'expired' : 'provider_unexpected';
      err.provider = Object.assign({ host: hostOf(url), url: Hls.cleanUrl(url) }, info);
      return err;
    }
    async function vimeo(url, opts) {
      const o = opts || {};
      const kind = o.kind || (o.bytes ? 'bytes' : 'text');
      for (let attempt = 1; ; attempt++) {
        let res = null, text = null, data = null;
        const header = (k) => (res.headers && typeof res.headers.get === 'function' ? res.headers.get(k) : null);
        const contentType = () => header('Content-Type') || '';
        try {
          const headers = {};
          if (o.range) headers.Range = o.range;
          await abruf(url, { method: 'GET', headers, credentials: 'omit', cache: 'no-store' }, { lauf: true }, async (x) => {
            res = x;
            if (kind === 'bytes' && res.ok && !/^text\/|json/i.test(contentType())) data = new Uint8Array(await res.arrayBuffer());
            else { try { text = await res.text(); } catch (e) { text = ''; } }
          });
        } catch (e) {
          if (attempt >= 2 || (e && e.code === 'cancelled')) throw e;
          await warte(PROVIDER_RETRY_MS, true);
          continue;
        }
        const ct = contentType();
        const bad = Hls.classifyResponse({ status: res.status, contentType: ct, redirected: !!res.redirected, finalUrl: res.url || '',
          kind, text: text == null ? '' : String(text), byteLength: data ? data.length : null });
        if (!bad) return data || text;
        if (bad.retry && attempt < 2) { await warte(PROVIDER_RETRY_MS, true); continue; }
        const ra = res.status === 429 ? Hls.retryAfterSec(header('Retry-After'), now()) : null;
        throw providerError(url, { status: res.status, reason: bad.reason, block: bad.block, contentType: String(ct).slice(0, 100),
          retryAfterSec: ra, snippet: text ? Hls.cleanSnippet(text) : null });
      }
    }
    function hostOf(u) { try { return new URL(String(u)).host; } catch (e) { return ''; } }

    // Meldung an RookHub fürs Log (v1.88.6): eine je Video und Fehlerart (gemerkt in rcVideoReported), ein Versuch, Fehler
    // geschluckt; ältere RookHub ohne den Endpunkt antworten 404 — auch das still. Auch mit Gastprofil.
    async function reportProvider(item, p) {
      try {
        if (!p) return;
        const key = [item.source, item.vimeoId || ('kurs-' + (item.courseId || '')), p.endpoint || 'vimeo', p.reason, p.status || 0].join(':');
        const seen = (await env.storeGet(REPORTED_KEY)) || [];
        if (seen.includes(key)) return;
        await env.storeSet({ [REPORTED_KEY]: seen.concat([key]).slice(-200) });
        const cfg = await env.rookhubConfig();
        if (!cfg || !cfg.url || !cfg.token) return;
        const base = String(cfg.url).replace(/\/+$/, '');
        if (!/^https:\/\//i.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(base)) return;
        await abruf(base + '/api/extension/videos/unexpected-response', {
          method: 'POST', credentials: 'omit',
          headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            source: String(item.source || '').slice(0, 20), vimeoId: String(item.vimeoId || '').slice(0, 40),
            courseId: item.courseId != null ? String(item.courseId).slice(0, 100) : null,
            endpoint: p.endpoint || 'vimeo', host: String(p.host || '').slice(0, 100), url: p.url || null, status: p.status || null, reason: p.reason,
            contentType: p.contentType || null, blocked: !!p.block, snippet: p.snippet || null,
            extensionVersion: env.version || null, browser: env.browser || null,
          }),
        }, { timeoutMs: SIDE_TIMEOUT_MS }, () => null);
      } catch (e) { /* Meldung best effort */ }
    }

    // ---- Schon auf RookHub (von jemand anderem geladen)? Dann ohne Download übernehmen (v1.87.0) ----
    // GET lookup → { available, mine, durationSec?, needsProof }. mine → nichts tun. available → Nachweis, dass dieser Nutzer
    // selbst Zugriff hat: SHA-256 des ERSTEN Teils der gewählten Video-Spur (mit #EXT-X-MAP das Init-Segment = die ersten Bytes
    // des hochgeladenen Video-Stroms; firstSegmentBytes nennt die Länge) + Dauer → POST claim. Jeder Fehler (403 falscher
    // Nachweis, 404, Endpunkt fehlt bei älterem RookHub, Netz) → null = normal laden und hochladen.
    async function sha256Hex(bytes) {
      if (env.sha256) return env.sha256(bytes);
      const subtle = (root.crypto && root.crypto.subtle) || (globalThis.crypto && globalThis.crypto.subtle);
      if (!subtle) throw new Error('no crypto.subtle');
      const h = new Uint8Array(await subtle.digest('SHA-256', bytes));
      return Array.from(h, (b) => (b < 16 ? '0' : '') + b.toString(16)).join('');
    }

    // Liegt das Video schon im eigenen Konto, schickt ein erneutes Sichern nur die Metadaten (Titel, Abschnitte) über claim —
    // RookHub aktualisiert damit das eigene Video (v1.88.3; ältere Instanzen antworten „schon vorhanden" ohne Änderung).
    async function refreshMeta(item, lauf) {
      const body = Hls.uploadBody(item);
      if (item.source === 'chessable') delete body.durationSec;   // aus getCourse, auf Minuten gerundet — die echte steht schon dort
      try { await rookhub('POST', '/api/extension/videos/claim', { json: body, lauf }); return true; } catch (e) { return false; }
    }

    async function tryClaim(st, item, streams, body, totalSec) {
      let lk;
      try {
        lk = await rhLauf('GET', '/api/extension/videos/lookup?source=' + encodeURIComponent(item.source) + '&vimeoId=' + encodeURIComponent(body.vimeoId));
      } catch (e) { if (e && e.code === 'cancelled') throw e; return null; }
      if (!lk) return null;
      if (lk.mine) { await refreshMeta(item, true); return { videoId: lk.videoId || null, skipped: true }; }
      if (!lk.available) return null;
      const cur = st.current;
      cur.phase = 'claim';
      await saveCur(st);
      try {
        const first = streams.tracks.video.parts[0];
        let bytes = await vimeo(first.url, { bytes: true, range: Hls.rangeHeader(first) });
        if (first.length != null && bytes.length > first.length && !first.offset) bytes = bytes.subarray(0, first.length);
        // (Pausier-Schutz: ein 'provider_blocked' aus diesem Abruf geht unten weiter nach oben)
        const proof = { firstSegmentSha256: await sha256Hex(bytes), firstSegmentBytes: bytes.length, durationSec: totalSec || lk.durationSec || undefined };
        const r = await rhLauf('POST', '/api/extension/videos/claim', { json: Object.assign({}, body, { proof }) });
        return { videoId: (r && r.videoId) || null, claimed: true };
      } catch (e) {
        if (e && (e.code === 'cancelled' || e.code === 'provider_blocked')) throw e;
        return null;
      }
    }

    async function resolveStreams(vimeoId) {
      let roh;
      try { roh = await vimeo('https://player.vimeo.com/video/' + encodeURIComponent(vimeoId) + '/config', { kind: 'json' }); }
      catch (e) {   // Nummer gibt es nicht mehr (1.92.0): verständlicher Hinweis, kein erneuter Versuch mit derselben Nummer
        if (e && (e.status === 404 || e.status === 410)) { e.code = 'video_gone'; e.message = 'Vimeo: video no longer available (HTTP ' + e.status + ')'; }
        throw e;
      }
      const conf = Hls.readConfig(roh);
      const master = Hls.parseMaster(await vimeo(conf.masterUrl, { kind: 'm3u8' }), conf.masterUrl);
      const v = Hls.pickVariant(master.variants);
      if (!v) throw new Error('no video variant');
      const a = Hls.pickAudio(master, v);
      const tracks = {};
      for (const [name, url] of [['video', v.url], ['audio', a && a.url]]) {
        if (!url) continue;
        const media = Hls.parseMedia(await vimeo(url, { kind: 'm3u8' }), url);
        if (media.encrypted) throw new Error('encrypted stream (DRM) – not supported');
        const parts = Hls.trackParts(media);
        if (!parts.length) throw new Error('empty playlist (' + name + ')');
        tracks[name] = { url, parts, key: Hls.streamKey(url, parts.length), duration: media.duration };
      }
      return { conf, tracks, height: v.height || conf.height || null };
    }

    // ---- ein Video ----
    async function processCurrent(st) {
      const cur = st.current;
      const item = cur.item;
      // Nach einem Fehler erneut versucht: den gemerkten Upload-Stand übernehmen (Fortsetzen statt neu).
      if (!cur.uploadId && item._resume && item._resume.uploadId) { cur.uploadId = item._resume.uploadId; cur.tracks = item._resume.tracks; }
      cur.phase = 'config'; cur.error = null;
      await saveCur(st);
      await env.dnrSet(item.referer || 'https://chessly.com/');

      let streams = await resolveStreams(item.vimeoId);
      const trackNames = Object.keys(streams.tracks);
      // Vimeos Angabe zuerst: Chessables Dauer (getCourse vTotal) ist auf Minuten aufgerundet, RookHub prüft auf Sekunden.
      const totalSec = streams.conf.durationSec || streams.tracks.video.duration || item.durationSec || 0;
      cur.totalSec = totalSec;
      cur.height = streams.height;
      const body = Hls.uploadBody(item, { durationSec: totalSec || undefined, height: streams.height || undefined, tracks: trackNames });

      const geteilt = await tryClaim(st, item, streams, body, totalSec);
      if (geteilt) return geteilt;
      cur.phase = 'config';

      let up = await rhLauf('POST', '/api/extension/videos/uploads', { json: body });
      if (up && (up.alreadyExists || up.state === 'done')) return { videoId: up.videoId || null, skipped: true };
      if (up && up.state === 'failed') {
        await rhLauf('DELETE', uploadPath(up.uploadId)).catch(() => null);
        up = await rhLauf('POST', '/api/extension/videos/uploads', { json: body });
      }
      if (up && up.state === 'processing') return pollDone(st, up.uploadId);

      // Fortsetzen oder neu?
      const received = Object.assign({}, (up && up.received) || {});
      const sameUpload = !!cur.uploadId && cur.uploadId === up.uploadId;
      let neu = false;
      for (const t of trackNames) {
        const rec = Number(received[t]) || 0;
        const saved = sameUpload && cur.tracks && cur.tracks[t];
        if (rec > 0 && (!saved || saved.key !== streams.tracks[t].key)) neu = true;
      }
      if (neu) {
        await rhLauf('DELETE', uploadPath(up.uploadId)).catch(() => null);
        up = await rhLauf('POST', '/api/extension/videos/uploads', { json: body });
      }
      const tracksState = {};
      for (const t of trackNames) {
        const rec = neu ? Number(((up && up.received) || {})[t]) || 0 : Number(received[t]) || 0;
        const saved = !neu && sameUpload && cur.tracks && cur.tracks[t];
        const sizes = saved && Array.isArray(saved.sizes) ? saved.sizes.slice() : [];
        let rp = Hls.resumePoint(sizes, rec);
        if (!rp) rp = { index: 0, skip: rec };      // Größen fehlen: von vorn laden, die schon angekommenen Bytes verwerfen
        tracksState[t] = { key: streams.tracks[t].key, sizes, sent: rec, from: rp.index, skip: rp.skip, parts: streams.tracks[t].parts.length };
      }
      cur.uploadId = up.uploadId;
      cur.tracks = tracksState;
      cur.resumed = !neu && trackNames.some((t) => tracksState[t].sent > 0);
      cur.bytesSent = trackNames.reduce((s, x) => s + (tracksState[x].sent || 0), 0);
      cur.phase = 'subtitles';
      await saveCur(st);

      // Untertitel
      const have = new Set((up && up.subtitles) || []);
      for (const tt of Hls.pickTextTracks(streams.conf.textTracks, 5)) {
        if (have.has(tt.lang)) continue;
        try {
          const vtt = await vimeo(tt.url);
          const ohneBom = vtt.charCodeAt(0) === 0xFEFF ? vtt.slice(1) : vtt;
          if (!/^WEBVTT/.test(ohneBom) || vtt.length > 2 * 1024 * 1024) continue;
          await rhLauf('PUT', uploadPath(cur.uploadId) + '/subtitles?lang=' + encodeURIComponent(tt.lang), { text: vtt, contentType: 'text/vtt' });
        } catch (e) {
          if (e && (e.code === 'auth' || e.code === 'provider_blocked' || e.code === 'cancelled')) throw e;
          /* Untertitel sind Kür — das Video geht trotzdem */
        }
      }

      // Bild + Ton laden (gebremst) und hochladen (ungebremst)
      cur.phase = 'download';
      const chunkers = {}, backlog = {};
      const pending = {};
      let uploadError = null;
      for (const t of trackNames) {
        chunkers[t] = Hls.createChunker(Hls.MAX_CHUNK);
        chunkers[t].skip(tracksState[t].skip);
        pending[t] = Promise.resolve();
        backlog[t] = 0;
      }
      const putChunk = (t, bytes) => {
        backlog[t]++;
        pending[t] = pending[t].then(async () => {
          if (uploadError) return;
          try {
            const ts = cur.tracks[t];
            const r = await rhLauf('PUT', uploadPath(cur.uploadId) + '/tracks/' + t + '?offset=' + ts.sent, { bytes });
            const rec = Number(r && r.received);
            ts.sent = Number.isFinite(rec) ? rec : ts.sent + bytes.length;
            cur.bytesSent = trackNames.reduce((s, x) => s + (cur.tracks[x].sent || 0), 0);
            await saveSoon(st);
          } catch (e) { uploadError = uploadError || e; }
          finally { backlog[t]--; }
        });
      };

      const order = Pacing.schedule(Object.fromEntries(trackNames.map((t) => [t, streams.tracks[t].parts])),
        Object.fromEntries(trackNames.map((t) => [t, tracksState[t].from])));
      const loadedTo = {};
      for (const t of trackNames) loadedTo[t] = Pacing.startOf(streams.tracks[t].parts, tracksState[t].from);
      const startPos = Math.min(...trackNames.map((t) => loadedTo[t]));
      const pacer = Pacing.createPacer({ leadSec: Pacing.DEFAULT_LEAD_SEC, now, speed: st.speed });
      const tempo = async () => pacer.setSpeed((await load()).speed, cur.loadedSec);   // Wechsel im Popup wirkt ab dem nächsten Teil
      pacer.start(startPos);   // Uhr ab Fortsetzung neu messen
      cur.loadedSec = startPos;
      cur.partsTotal = trackNames.reduce((s, t) => s + cur.tracks[t].parts, 0);

      for (const step of order) {
        abbruch();
        if (uploadError) throw uploadError;
        await tempo();
        // Spielzeit-Bremse: das Ende des Teils darf der Uhr höchstens um den Vorlauf voraus sein; in kurzen Schritten
        // warten, damit Abbrechen sofort greift.
        for (let w = pacer.waitMs(step.endSec); w > 0; w = pacer.waitMs(step.endSec)) {
          await sleep(Math.min(w, 1000));
          abbruch();
          await tempo();
        }
        while (backlog[step.track] >= MAX_UPLOAD_BACKLOG && !uploadError) { await sleep(200); abbruch(); }
        let part = streams.tracks[step.track].parts[step.index];
        let bytes;
        try {
          bytes = await vimeo(part.url, { bytes: true, range: Hls.rangeHeader(part) });
        } catch (e) {
          if (e.code !== 'expired') throw e;
          // Signierte Adressen abgelaufen (lange Videos): Config und Playlists neu holen, gleiche Spur verlangen.
          const frisch = await resolveStreams(item.vimeoId);
          for (const t of trackNames) {
            if (!frisch.tracks[t] || frisch.tracks[t].key !== streams.tracks[t].key) throw new Error('stream changed while loading');
          }
          streams = frisch;
          part = streams.tracks[step.track].parts[step.index];
          bytes = await vimeo(part.url, { bytes: true, range: Hls.rangeHeader(part) });
        }
        if (part.length != null && bytes.length !== part.length) {
          // Server ignorierte den Range-Header? Nur beim Bereich ab 0 lässt sich das retten.
          if (bytes.length > part.length && !part.offset) bytes = bytes.subarray(0, part.length);
          else throw new Error('segment size ' + bytes.length + ' != ' + part.length);
        }
        const ts = cur.tracks[step.track];
        ts.sizes[step.index] = bytes.length;
        ts.from = step.index + 1;
        chunkers[step.track].push(bytes);
        for (const c of chunkers[step.track].drain(false)) putChunk(step.track, c);
        loadedTo[step.track] = step.endSec;
        cur.loadedSec = Math.min(...trackNames.map((t) => loadedTo[t]));
        cur.partsDone = trackNames.reduce((s, t) => s + cur.tracks[t].from, 0);
        cur.etaSec = Pacing.remainingSec(totalSec, cur.loadedSec, null, pacer.speed);
        await saveSoon(st);
        await sleep(50 + Math.floor(Math.random() * 150));   // kleine Pause zwischen Segmenten
      }
      for (const t of trackNames) for (const c of chunkers[t].drain(true)) putChunk(t, c);
      await Promise.all(trackNames.map((t) => pending[t]));
      if (uploadError) throw uploadError;
      cur.phase = 'processing'; cur.etaSec = 0;
      await saveCur(st);
      await rhLauf('POST', uploadPath(cur.uploadId) + '/complete', { json: {} });
      return pollDone(st, cur.uploadId);
    }

    async function pollDone(st, uploadId) {
      const t0 = now();
      st.current.phase = 'processing';
      await saveCur(st);
      while (now() - t0 < POLL_MAX_MS) {
        await sleep(POLL_MS);
        abbruch();
        const s = await rhLauf('GET', uploadPath(uploadId));
        if (s && s.state === 'done') return { videoId: s.videoId || null };
        if (s && s.state === 'failed') throw new Error('RookHub: ' + (s.error || 'processing failed'));
      }
      throw new Error('RookHub: processing takes too long (still running on the server)');
    }

    function trim(list) { while (list.length > KEEP) list.shift(); return list; }
    const titelOf = (item) => item.title || item.lessonTitle || item.chapterTitle || ('Vimeo ' + item.vimeoId);

    async function run() {
      if (busy) { again = true; return; }
      busy = true;
      again = false;
      const stopKeep = env.keepAlive ? env.keepAlive() : null;
      try {
        for (;;) {
          // Nächstes Video aus der FRISCH geladenen Warteschlange nehmen (mutate), nie einen alten Stand zurückschreiben.
          let ende = false;
          const st = await mutate((s) => {
            if (!s.running) { ende = true; return false; }
            if (s.current) return false;
            if (!s.queue.length) { s.running = false; ende = true; return; }
            s.current = { item: s.queue.shift(), phase: 'start', startedAt: now() };
          });
          if (ende) break;
          cancel = null;
          const item = st.current.item;
          let ergebnis = null, fehler = null;
          try {
            const r = await processCurrent(st);
            ergebnis = { title: titelOf(item), vimeoId: item.vimeoId, source: item.source, videoId: r.videoId, skipped: !!r.skipped, claimed: !!r.claimed, at: now() };
          } catch (e) { fehler = e; }
          const code = fehler && fehler.code;
          if (code === 'provider_blocked') {
            // Pausier-Schutz (v1.88.6): sofort alles anhalten, laufendes Video samt Upload-Stand behalten (wie Pause), kein
            // automatisches Wiederaufnehmen; bei 429 frühestens nach Retry-After fortsetzen lassen.
            const p = fehler.provider || {};
            await mutate((s) => {
              s.current = st.current;
              s.running = false; s.stopReason = 'provider_blocked'; s.failStreak = 0;
              drosseln(s, p.status);
              s.block = { host: p.host || '', status: p.status || null, reason: p.reason || null, at: now(),
                resumeAfter: p.retryAfterSec ? now() + p.retryAfterSec * 1000 : null };
            });
            cancel = null;
            await reportProvider(item, p);
            break;
          }
          // Was gilt: das zuletzt Verlangte. 'resume' = seit dem Anhalten wurde schon wieder „Fortsetzen" gedrückt.
          const art = code !== 'cancelled' ? null : (!cancel || cancel === 'resume' ? fehler.grund : cancel);
          if (art === 'pause' || art === 'block') {
            // Pause (v1.88.5): laufendes Video samt Upload-Kennung behalten, „Fortsetzen" lädt dort weiter. 'block' (v1.88.6):
            // das Einlesen auf der Kursseite hat eine unerwartete Antwort bekommen — Grund steht schon im Zustand.
            let weiter = false;
            await mutate((s) => {
              s.current = st.current;
              if (cancel === 'resume') { weiter = true; return; }
              s.running = false;
              if (art === 'pause') s.stopReason = 'paused';
            });
            cancel = null;
            if (weiter) continue;
            break;
          }
          if ((code === 'auth' || code === 'not_connected') && (!cancel || cancel === 'pause' || cancel === 'resume')) {
            // Token ungültig/nicht verbunden (v1.89.0): wie Pause — das laufende Video samt Upload-Stand behalten. Nach dem
            // Erneuern im Popup macht „Fortsetzen" genau dort weiter (bis v1.88.8 landete es bei den Fehlgeschlagenen).
            await mutate((s) => { s.current = st.current; s.running = false; s.stopReason = code; });
            cancel = null;
            break;
          }
          if (code === 'cancelled' && st.current.uploadId) await rookhub('DELETE', uploadPath(st.current.uploadId), { einmal: true, timeoutMs: SIDE_TIMEOUT_MS }).catch(() => null);
          const alle = cancel === 'all';
          await mutate((s) => {
            s.current = null;
            if (alle) s.queue = [];
            if (ergebnis) { s.done.push(ergebnis); trim(s.done); s.failStreak = 0; }
            else if (code !== 'cancelled') {
              s.errors.push({ title: titelOf(item), vimeoId: item.vimeoId, source: item.source, error: String((fehler && fehler.message) || fehler).slice(0, 300), code: code || null, at: now(), item,
                resume: st.current.uploadId ? { uploadId: st.current.uploadId, tracks: st.current.tracks } : null });
              trim(s.errors);
              if (code === 'auth' || code === 'not_connected') { s.running = false; s.stopReason = code; }
              else {
                // Schutz über mehrere Videos (v1.88.6): nach 2 gescheiterten Videos hintereinander anhalten.
                s.failStreak = (s.failStreak || 0) + 1;
                if (s.failStreak >= MAX_FAIL_STREAK) { s.running = false; s.stopReason = 'provider_streak'; }
              }
            }
          });
          if (fehler && fehler.provider && code !== 'cancelled') await reportProvider(item, fehler.provider);
          cancel = null;
          await sleep(1500);
        }
      } finally {
        busy = false;
        try { await env.dnrClear(); } catch (e) { /* egal */ }
        if (stopKeep) stopKeep();
      }
      // Kam währenddessen Neues dazu (enqueue/resume rief run(), als busy noch stand), gleich weiter.
      if (again) { again = false; return run(); }
    }

    async function knownIds(source, ids) {
      const known = new Set();
      for (let i = 0; i < ids.length; i += 500) {
        const r = await rookhub('POST', '/api/extension/videos/known', { json: { source, vimeoIds: ids.slice(i, i + 500) } });
        for (const k of (r && r.known) || []) known.add(String(k));
      }
      return known;
    }

    const istWeg = (e) => !!e && e.code === 'video_gone';
    async function enqueue(items, referer, auto, neuGelesen) {
      const st0 = await load();
      // Nummern, die Vimeo nicht mehr kennt, nicht noch einmal versuchen — außer der Kurs wurde gerade neu eingelesen.
      const weg = new Set(neuGelesen ? [] : st0.errors.filter(istWeg).map((e) => e.source + ':' + e.vimeoId));
      const alle = items || [];
      items = alle.filter((it) => !it || !weg.has(keyOf(it)));
      const gone = alle.length - items.length;
      const plan = env.Queue.planEnqueue(st0, items.map((it) => Object.assign({}, it, { referer: referer || (it && it.referer) })), { auto: !!auto });
      const fresh = plan.fresh.map((it) => (auto ? Object.assign(it, { auto: true }) : it));
      const known = new Set();
      for (const source of ['chessly', 'chessable']) {
        const ids = fresh.filter((x) => x.source === source).map((x) => x.vimeoId);
        if (ids.length) for (const k of await knownIds(source, ids)) known.add(source + ':' + k);
      }
      const add = fresh.filter((x) => !known.has(keyOf(x)));
      // Von Hand erneut gesichert, liegt aber schon in RookHub → Metadaten auffrischen (z. B. Abschnitte reparieren).
      if (!auto) for (const x of fresh.filter((y) => known.has(keyOf(y)))) await refreshMeta(x);
      let added = 0;
      const st2 = await mutate((s) => {   // frisch laden: könnte sich während der Abfrage geändert haben
        // Doppelte gegen den AKTUELLEN Stand prüfen (zwei Klicks kurz hintereinander).
        const da = new Set(s.queue.map(keyOf).concat(s.current && s.current.item ? [keyOf(s.current.item)] : []));
        // Von einem Fehlgeschlagenen den Upload-Stand mitnehmen, auch wenn das Video von der Seite aus neu eingereiht wird.
        const stand = new Map(s.errors.filter((e) => e.resume).map((e) => [e.source + ':' + e.vimeoId, e.resume]));
        const neu = add.filter((x) => !da.has(keyOf(x)))
          .map((x) => (!x._resume && stand.has(keyOf(x)) ? Object.assign({}, x, { _resume: stand.get(keyOf(x)) }) : x));
        s.queue = s.queue.concat(neu);
        added = neu.length;
        // Aus der Fehlerliste fällt erst, was wirklich weiterläuft: eingereiht, schon in der Warteschlange oder in RookHub.
        const erledigt = new Set(neu.map(keyOf).concat(alle.filter((x) => x && (da.has(keyOf(x)) || known.has(keyOf(x)))).map(keyOf)));
        s.errors = s.errors.filter((e) => !erledigt.has(e.source + ':' + e.vimeoId));
      // Vom Pausier-Schutz angehalten: neue Videos nur einreihen, nicht von selbst weiterlaufen (Fortsetzen von Hand).
        if (neu.length && s.stopReason !== 'provider_blocked' && s.stopReason !== 'provider_streak') { s.running = true; s.stopReason = null; }
      });
      if (added && st2.running) run();
      return { added, known: known.size, already: plan.already, total: fresh.length + plan.already + plan.invalid, ...(gone ? { gone } : {}) };
    }

    // { available, reason }: reason ok | not_connected | too_old | not_configured | auth | error. Probe = POST videos/known mit
    // leerer Liste (antwortet ohne DB-Abfrage, schreibt nichts), EIN Versuch ohne die Wiederholungen von rookhub().
    async function available(force) {
      const cfg = await env.rookhubConfig();
      if (!cfg || !cfg.url || !cfg.token) return { available: false, reason: 'not_connected' };
      const base = String(cfg.url).replace(/\/+$/, '');
      if (!/^https:\/\//i.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(base)) return { available: false, reason: 'error' };
      const who = base + '|' + String(cfg.token).slice(-8);
      const c = await env.storeGet(AVAIL_KEY);
      if (!force && c && c.who === who && now() < c.until) return { available: !!c.available, reason: c.reason };
      let reason = 'error';
      try {
        const [res, text] = await abruf(base + '/api/extension/videos/known', {
          method: 'POST', credentials: 'omit',
          headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: 'chessly', vimeoIds: [] }),
        }, { timeoutMs: SIDE_TIMEOUT_MS }, async (x) => [x, await x.text().catch(() => '')]);
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (res.ok) reason = 'ok';
        else if (res.status === 404 || res.status === 405) reason = 'too_old';
        else if (res.status === 503 && data && data.code === 'videos_not_configured') reason = 'not_configured';
        else if (res.status === 401) reason = 'auth';
      } catch (e) { reason = 'error'; }
      const ok = reason === 'ok';
      const ttl = ok ? AVAIL_YES_MS : reason === 'error' ? AVAIL_ERR_MS : AVAIL_NO_MS;
      await env.storeSet({ [AVAIL_KEY]: { who, available: ok, reason, until: now() + ttl } });
      return { available: ok, reason };
    }

    async function handle(msg) {
      const a = msg && msg.action;
      if (a === 'available') return available(!!msg.force);
      if (a === 'enqueue') return enqueue(msg.items, msg.referer, !!msg.auto, !!msg.fresh);
      // Video-Liste je Kurs (1.92.0, RookHub ≥ 1.190.0). Ohne Verbindung, ohne Video-Archiv oder bei älterem RookHub still „keine Liste".
      if (a === 'courseListGet' || a === 'courseListSave') {
        try {
          if (!(await available()).available) return a === 'courseListGet' ? { list: null } : { ok: false };
          if (a === 'courseListGet') {
            const r = await rookhub('GET', '/api/extension/videos/course-list?source=' + encodeURIComponent(String(msg.source || ''))
              + '&courseId=' + encodeURIComponent(String(msg.courseId || '')) + (msg.fill ? '&fill=true' : ''));
            return { list: r && r.found ? r : null };
          }
          const l = msg.list || {};
          const r = await rookhub('PUT', '/api/extension/videos/course-list', { json: { source: l.source, courseId: l.courseId, courseTitle: l.courseTitle || null, chapters: l.chapters, items: l.items } });
          return Object.assign({ ok: !!r }, r || {});
        } catch (e) { return a === 'courseListGet' ? { list: null } : { ok: false }; }
      }
      if (a === 'course') {   // eigene Videos eines Kurses → Markierung der Kursseite (RookHub ≥ 1.185.0; älter → items null)
        try {
          const r = await rookhub('GET', '/api/extension/videos/course?source=' + encodeURIComponent(String(msg.source || '')) + '&courseId=' + encodeURIComponent(String(msg.courseId || '')));
          return { items: r && Array.isArray(r.items) ? r.items : null };
        } catch (e) { return { items: null }; }
      }
      if (a === 'state') { await wake(); return Object.assign(await load(), { busy }); }   // Popup/Leiste wecken einen liegengebliebenen Lauf
      if (a === 'cancel' || a === 'cancelAll') {
        const st = await mutate((s) => { if (a === 'cancelAll') s.queue = []; else return false; });
        if (busy && st.current) halteAn(a === 'cancelAll' ? 'all' : 'current');
        else if (st.current) {   // Worker war weg: Stand ohne Lauf aufräumen
          if (st.current.uploadId) await rookhub('DELETE', uploadPath(st.current.uploadId)).catch(() => null);
          await mutate((s) => { s.current = null; });
        }
        return load();
      }
      if (a === 'pause') {   // v1.88.5: anhalten, nichts verwerfen (Fortsetzen = resume)
        const st = await mutate((s) => { if (!(s.current || s.queue.length)) return false; s.running = false; s.stopReason = 'paused'; });
        if (busy && st.current) halteAn('pause');
        return load();
      }
      // Warteschlange bearbeiten (v1.88.8, Popup „▸ Warteschlange"): einzelnen Eintrag entfernen bzw. als Nächstes vorziehen,
      // nur die Warteschlange leeren (das laufende Video hat sein eigenes Abbrechen), einen Fehlgeschlagenen erneut versuchen.
      // Alles über mutate; das laufende Video (current) wird hier nie angefasst.
      if (a === 'remove' || a === 'moveFirst') {
        const k = String(msg.key || '');
        return mutate((s) => {
          const i = s.queue.findIndex((x) => keyOf(x) === k);
          if (i < 0) return false;
          const [it] = s.queue.splice(i, 1);
          if (a === 'moveFirst') s.queue.unshift(it);
        });
      }
      if (a === 'setSpeed') {   // Tempo der ganzen Warteschlange (v1.93.0), begrenzt in Pacing.normalizeSpeed
        return mutate((s) => {
          s.speed = Pacing.normalizeSpeed(msg.speed);
          s.speedReset = null;
          const c = s.current;
          if (c && c.phase === 'download' && c.totalSec) c.etaSec = Pacing.remainingSec(c.totalSec, c.loadedSec, null, s.speed);
        });
      }
      if (a === 'clearQueue') return mutate((s) => { if (!s.queue.length) return false; s.queue = []; });
      if (a === 'retryOne') {
        // Der Eintrag bleibt in der Liste, bis enqueue ihn eingereiht hat — scheitert das (RookHub nicht erreichbar, Token
        // ungültig), ist weder er noch sein Upload-Stand weg, und der Fehler geht ans Popup.
        const k = String(msg.key || '');
        const e = (await load()).errors.find((x) => x.item && !istWeg(x) && keyOf(x.item) === k);
        if (e) return enqueue([Object.assign({}, e.item, { _resume: e.resume || null })]);
        return load();
      }
      if (a === 'providerBlocked') {
        // Pausier-Schutz beim Einlesen der Kursdaten (video-archiv-page.js, v1.88.6): Warteschlange sofort anhalten, Stand
        // behalten, melden. Kein automatisches Wiederaufnehmen.
        const p = Object.assign({}, msg.info || {});
        const st = await mutate((s) => {
          s.running = false; s.stopReason = 'provider_blocked';
          drosseln(s, p.status);
          s.block = { host: String(p.host || '').slice(0, 100), status: Number(p.status) || null, reason: p.reason ? String(p.reason).slice(0, 20) : null, at: now(),
            resumeAfter: Number(p.retryAfterSec) > 0 ? now() + Number(p.retryAfterSec) * 1000 : null };
        });
        if (busy && st.current) halteAn('block');
        await reportProvider({ source: msg.source, vimeoId: '', courseId: msg.courseId }, p);
        return load();
      }
      if (a === 'retry') {
        const items = (await load()).errors.filter((e) => e.item && !istWeg(e)).map((e) => Object.assign({}, e.item, { _resume: e.resume || null }));
        if (items.length) return enqueue(items);
        return load();
      }
      if (a === 'clearList') return mutate((s) => { s.errors = []; s.done = []; });
      if (a === 'resume') {
        let verweigert = false, los = false;
        const st = await mutate((s) => {
          if (s.block && s.block.resumeAfter && now() < s.block.resumeAfter) { verweigert = true; return false; }
          if (!(s.queue.length || s.current)) return false;
          s.running = true; s.stopReason = null; s.block = null; s.failStreak = 0; los = true;
          if (cancel === 'pause' || cancel === 'block') cancel = 'resume';   // der Lauf hält noch an → er macht gleich weiter
        });
        if (verweigert) return Object.assign(st, { resumeRefused: true });
        if (los) run();
        return load();
      }
      return null;
    }

    // Nach dem Aufwachen des Workers (Browser-Neustart, Worker beendet): offenen Lauf fortsetzen.
    async function wake() {
      if (busy) return;
      const st = await load();
      if (st.running && (st.current || st.queue.length)) run();
    }

    return { handle, run, wake, enqueue, get busy() { return busy; } };
  }

  // ---- Verdrahtung im Hintergrund der Erweiterung ----
  function install() {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.onMessage) return null;
    const get = (k) => new Promise((resolve) => { try { chrome.storage.local.get(k, (r) => resolve(r ? r[k] : undefined)); } catch (e) { resolve(undefined); } });
    const dnr = chrome.declarativeNetRequest;
    const archiv = createVideoArchiv({
      Hls: root.RepCheckVimeoHls, Pacing: root.RepCheckVideoPacing, Queue: root.RepCheckVideoQueue,
      version: (() => { try { return chrome.runtime.getManifest().version; } catch (e) { return null; } })(),
      browser: (() => { const ua = String((root.navigator && root.navigator.userAgent) || ''); return /Firefox\//.test(ua) ? 'firefox' : /Edg\//.test(ua) ? 'edge' : /Chrome\//.test(ua) ? 'chrome' : 'other'; })(),
      // Fällt eine der beiden Adressen der Standard-Instanz aus, nimmt background.js die andere (rookhubFetch); alles andere
      // (auch die Video-Hosts) geht dort unverändert durch.
      fetch: (u, i) => (typeof root.RepCheckRookhubFetch === 'function' ? root.RepCheckRookhubFetch(u, i) : fetch(u, i)),
      storeGet: get,
      storeSet: (obj) => new Promise((resolve) => { try { chrome.storage.local.set(obj, resolve); } catch (e) { resolve(); } }),
      // Echter Token, sonst das Gastprofil (v1.87.1) — wie readImportConfig in lib/rookhub-client.js: nur wenn der Gast zur
      // aktuellen Ziel-Instanz gehört (rookhubConfig.url, sonst Standard-Adresse). Angelegt wird ein Gast nur im Popup.
      rookhubConfig: async () => {
        const cfg = await get('rookhubConfig');
        if (cfg && cfg.url && cfg.token) return cfg;
        const guest = await get('rookhubGuest');
        const ziel = (cfg && cfg.url) || DEFAULT_URL;
        const origin = (u) => { try { return new URL(String(u)).origin; } catch (e) { return null; } };
        if (guest && guest.token && guest.url && origin(guest.url)
          && (origin(guest.url) === origin(ziel) || (PROD_URLS.includes(origin(guest.url)) && PROD_URLS.includes(origin(ziel))))) return { url: guest.url, token: guest.token, guest: true };
        return null;
      },
      dnrSet: async (referer) => {
        if (!dnr || !dnr.updateSessionRules) return;
        let origin = null;
        try { origin = new URL(referer).origin; } catch (e) { origin = null; }
        const requestHeaders = [{ header: 'referer', operation: 'set', value: referer }];
        if (origin) requestHeaders.push({ header: 'origin', operation: 'set', value: origin });
        await dnr.updateSessionRules({
          removeRuleIds: [RULE_ID],
          addRules: [{
            id: RULE_ID, priority: 1,
            action: { type: 'modifyHeaders', requestHeaders },
            // Nur Anfragen ohne Tab (= die der Erweiterung selbst), nur die Vimeo-Hosts — normale Seitenaufrufe bleiben unberührt.
            condition: { requestDomains: VIMEO_DOMAINS, tabIds: [-1] },
          }],
        });
      },
      dnrClear: async () => { if (dnr && dnr.updateSessionRules) await dnr.updateSessionRules({ removeRuleIds: [RULE_ID] }); },
      keepAlive: () => {
        const h = setInterval(() => { try { chrome.runtime.getPlatformInfo(() => { void chrome.runtime.lastError; }); } catch (e) { /* egal */ } }, 20000);
        return () => clearInterval(h);
      },
    });
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || msg.type !== 'rc-video') return false;
      if (!sender || sender.id !== chrome.runtime.id) { sendResponse({ error: 'unauthorized sender' }); return false; }
      archiv.handle(msg).then((r) => sendResponse(r), (e) => sendResponse({ error: String((e && e.message) || e) }));
      return true;
    });
    try { chrome.runtime.onStartup.addListener(() => { archiv.wake(); }); } catch (e) { /* egal */ }
    archiv.wake();
    return archiv;
  }

  root.RepCheckVideoArchiv = { STATE_KEY, AVAIL_KEY, RULE_ID, VIMEO_DOMAINS, createVideoArchiv, install };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.RepCheckVideoArchiv;
  else if (!root.__repcheckVideoArchivInstalled) { root.__repcheckVideoArchivInstalled = true; install(); }
})(typeof self !== 'undefined' ? self : globalThis);
