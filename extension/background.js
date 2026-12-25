// Background service worker: proxies fetch() for the content script.
//
// Why: the content script runs in the chess.com page context, so its fetch()
// is subject to the page's CORS rules. RookHub instances that don't allow
// chess.com as Origin would fail. The background worker has `host_permissions`
// (declared in manifest.json) and can fetch cross-origin without CORS.
//
// Hardening: it is NOT a general proxy — it only accepts messages from this
// extension and only forwards to the user's configured RookHub origin
// (chrome.storage.local `rookhubConfig`). Everything else is rejected.

// „Videos sichern" (v1.87.0): Chrome lädt die Teile hier in den Service-Worker nach, Firefox
// über background.scripts im Manifest (dort gibt es kein importScripts).
if (typeof importScripts === 'function' && typeof self !== 'undefined' && !self.RepCheckVideoArchiv) {
  try { importScripts('lib/vimeo-hls.js', 'lib/video-pacing.js', 'lib/video-queue.js', 'video-archiv.js'); } catch (e) { /* ohne Videos weiter */ }
}

// Höchstdauer einer weitergereichten RookHub-Anfrage (v1.81.1). Großzügig: ein Chessable-Ingest bis 8 MB braucht am Server Zeit.
const FETCH_TIMEOUT_MS = 5 * 60 * 1000;
// Takt des Wachhaltens während einer laufenden Anfrage (v1.84.0), unter Firefox' 30-s-Leerlaufgrenze.
const KEEPALIVE_MS = 20 * 1000;

// ─── Zwei Adressen, eine Standard-Instanz (v1.91.0) ─────────────────────────
//
// Hauptadresse ist rookhub.org, die alte Adresse führt auf dieselbe Instanz (gleiche Datenbank, gleiche Tokens). Eine
// gespeicherte alte Adresse bleibt, wie sie ist. Ist eine der beiden nicht ERREICHBAR (Netzfehler, DNS, Zertifikat), geht
// dieselbe Anfrage an die andere — nur zwischen diesen zwei festen Adressen, nie bei einer selbst eingetragenen Instanz und
// nie wegen einer HTTP-Antwort (auch 401/5xx ist eine Antwort). Token gehen damit an kein neues Ziel.
const ROOKHUB_PROD = ['https://rookhub.org', 'https://rookhub.oberschmid.homes'];
const PROD_PROBE_MS = 8000;            // Höchstdauer der Erreichbarkeitsprobe
const PROD_SLOW_MS = 10000;            // so lange still → prüfen, ob die Adresse überhaupt antwortet
const PROD_DOWN_MS = 10 * 60 * 1000;   // so lange direkt die andere nehmen
const prodDown = {};                   // Origin → bis wann übersprungen
const prodSeen = {};                   // Origin hat in diesem Worker-Leben schon geantwortet

function otherProdOrigin(origin) {
  const i = ROOKHUB_PROD.indexOf(origin);
  return i < 0 ? null : ROOKHUB_PROD[1 - i];
}
function urlOrigin(url) { try { return new URL(url).origin; } catch (e) { return null; } }

// Antwortet die Adresse? Ohne Token, ohne Cookies.
async function probeProd(origin) {
  let uhr = null;
  try {
    const init = { method: 'GET', credentials: 'omit', cache: 'no-store' };
    if (typeof AbortController === 'function' && typeof setTimeout === 'function') {
      const ac = new AbortController();
      init.signal = ac.signal;
      uhr = setTimeout(() => ac.abort(), PROD_PROBE_MS);
    }
    const r = await fetch(origin + '/api/menu', init);
    return !!(r && r.ok);
  } catch (e) { return false; } finally { if (uhr != null) clearTimeout(uhr); }
}

// Eine Anfrage; meldet sich eine Adresse, die in diesem Worker-Leben noch nie geantwortet hat, nach PROD_SLOW_MS nicht, wird
// geprüft, ob sie tot ist und die andere lebt — dann abbrechen (sonst hinge der Aufruf bis zur Verbindungsgrenze des Browsers).
async function fetchProd(url, init, origin, other) {
  if (prodSeen[origin] || typeof AbortController !== 'function' || typeof setTimeout !== 'function') {
    const r = await fetch(url, init);
    prodSeen[origin] = true;
    return r;
  }
  const ac = new AbortController();
  const outer = init && init.signal;
  const weiter = () => ac.abort();
  if (outer) { if (outer.aborted) ac.abort(); else outer.addEventListener('abort', weiter); }
  let tot = false, fertig = false;
  const uhr = setTimeout(async () => {
    const [eigene, andere] = await Promise.all([probeProd(origin), probeProd(other)]);
    if (!fertig && !eigene && andere) { tot = true; ac.abort(); }
  }, PROD_SLOW_MS);
  try {
    const r = await fetch(url, Object.assign({}, init, { signal: ac.signal }));
    prodSeen[origin] = true;
    return r;
  } catch (e) {
    if (tot) throw new TypeError('Failed to fetch');
    throw e;
  } finally { fertig = true; clearTimeout(uhr); }
}

async function rookhubFetch(url, init) {
  const origin = urlOrigin(url);
  const other = otherProdOrigin(origin);
  if (!other) return fetch(url, init);
  const altUrl = other + String(url).slice(origin.length);
  if (prodDown[origin] > Date.now()) {
    try { return await fetch(altUrl, init); }
    catch (e) { if (e && e.name === 'AbortError') throw e; delete prodDown[origin]; }
  }
  try { return await fetchProd(url, init, origin, other); }
  catch (e) {
    if (e && e.name === 'AbortError') throw e;   // Zeitgrenze des Aufrufers — kein Ausfall der Adresse
    // Schreibende Anfragen könnten angekommen sein, bevor die Leitung abriss: nur wiederholen, wenn die Adresse wirklich tot
    // ist. Und immer nur, wenn die andere lebt — sonst ist schlicht das Netz weg.
    const lesend = !init || !init.method || init.method === 'GET' || init.method === 'HEAD';
    if (!lesend && await probeProd(origin)) throw e;
    if (!(await probeProd(other))) throw e;
    prodDown[origin] = Date.now() + PROD_DOWN_MS;
    return fetch(altUrl, init);
  }
}
if (typeof self !== 'undefined') self.RepCheckRookhubFetch = rookhubFetch;   // video-archiv.js

// Gastkonto anlegen, je Browser höchstens eines: mehrere offene Kurs-Tabs merken gleichzeitig, dass der Gast-Token nicht mehr
// gilt, und jeder will ein neues anlegen — die Importe landeten auf verschiedenen Konten, der Browser merkt sich nur eines. Der
// Worker ist die eine Stelle, die alle Seiten bedient: er legt nacheinander an, speichert das Konto selbst (bevor er antwortet)
// und gibt dem nächsten Frager derselben Instanz das vorhandene.
const GUEST_PATH_RE = /\/api\/extension\/guest$/;
let gastReihe = Promise.resolve();
function gastNacheinander(url, anfragen) {
  const lauf = gastReihe.then(async () => {
    const base = String(url).replace(GUEST_PATH_RE, '');
    const da = await storeGet(GUEST_KEY);
    if (da && da.token && sameInstance(da.url, base)) {
      return { ok: true, status: 200, body: { token: da.token, tokenId: da.tokenId, username: da.username, guest: true } };
    }
    const antwort = await anfragen();
    const b = antwort.ok && antwort.body;
    if (b && typeof b.token === 'string' && /^rkh_/.test(b.token)) {
      await storeSet({ [GUEST_KEY]: {
        url: base, token: b.token, tokenId: Number.isInteger(b.tokenId) ? b.tokenId : null,
        username: typeof b.username === 'string' ? b.username : null, createdAt: Date.now(),
      } });
    }
    return antwort;
  });
  gastReihe = lauf.catch(() => {});
  return lauf;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'rookhub-fetch') return false;

  // Defense in depth: only accept messages from THIS extension's own content
  // scripts. (onMessage is same-extension only, but be explicit — never let a
  // stray sender drive the privileged fetch proxy.)
  if (!sender || sender.id !== chrome.runtime.id) {
    sendResponse({ ok: false, error: 'unauthorized sender' });
    return false;
  }

  const { url, headers, expect, method, body } = msg;
  if (typeof url !== 'string' || !url) {
    sendResponse({ ok: false, error: 'invalid url' });
    return false;
  }

  // Allow-list: HTTPS only (plus http on localhost/127.0.0.1 for local dev) so the
  // bearer token is never sent in cleartext to a remote host — and file:// /
  // chrome-extension:// / data: are refused. Matches the manifest host_permissions.
  if (!/^https:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(url)) {
    sendResponse({ ok: false, error: 'url must be https (http only allowed for localhost)' });
    return false;
  }

  // The worker must NOT be a general fetch proxy: only forward to the user's own
  // configured RookHub instance. The content script mirrors {url,token} into
  // chrome.storage.local (key `rookhubConfig`); only allow the request if its
  // origin matches that stored URL's origin.
  // Default-Ziel für token-lose getReview-Linien (kein hinterlegter RookHub-Token): auch ohne
  // konfigurierte URL an dieses eine, fest bekannte Origin erlaubt (nicht offener Proxy).
  // Das Gastprofil (v1.80.0, `rookhubGuest`) braucht kein weiteres Ziel: es wird immer an der konfigurierten
  // Adresse bzw. der Standard-Adresse angelegt und nur für genau diese Instanz benutzt (readImportConfig).
  // Seit v1.91.0 sind das die ZWEI Adressen der Standard-Instanz (ROOKHUB_PROD).
  // „Token von Hand" prüft eine Adresse, BEVOR sie gespeichert wird (`probe`): das dürfen nur Seiten der Erweiterung selbst
  // (nie ein Content-Script), nur lesend. Das Schema ist oben schon geprüft.
  const pruefung = msg.probe === true && (!method || method === 'GET')
    && String(sender.url || '').startsWith(chrome.runtime.getURL(''));
  chrome.storage.local.get('rookhubConfig', (res) => {
    const cfgUrl = res && res.rookhubConfig && res.rookhubConfig.url;
    const allowedOrigins = ROOKHUB_PROD.slice();
    if (cfgUrl) { try { allowedOrigins.push(new URL(cfgUrl).origin); } catch (e) { /* ignore */ } }
    let targetOrigin;
    try {
      targetOrigin = new URL(url).origin;
    } catch (e) {
      sendResponse({ ok: false, error: 'invalid url' });
      return;
    }
    if (!pruefung && !allowedOrigins.includes(targetOrigin)) {
      sendResponse({ ok: false, error: 'target origin not allowed' });
      return;
    }

    const init = {
      method: typeof method === 'string' && method ? method : 'GET',
      headers: headers || {},
      credentials: 'omit',
    };
    if (body != null && init.method !== 'GET' && init.method !== 'HEAD') {
      init.body = body;
    }
    // Keine Anfrage bleibt für immer offen (v1.81.1): hängt RookHub, bricht der Worker nach FETCH_TIMEOUT_MS ab und meldet
    // einen Fehler, statt die Antwort an das Content-Script (und damit dessen Lauf) ewig schuldig zu bleiben.
    let uhr = null;
    if (typeof AbortController === 'function' && typeof setTimeout === 'function' && typeof clearTimeout === 'function') {
      const ac = new AbortController();
      init.signal = ac.signal;
      uhr = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
    }
    // Wachhalten (v1.84.0): Firefox legt den Hintergrund nach 30 s ohne Ereignis schlafen — ein langer Upload (großer Kurs bei
    // langsamer Leitung) riss dann genau nach 30 s ab (19.12.2026: nginx loggte 400 ohne Upstream). Alle 20 s ein billiger
    // Erweiterungs-Aufruf, solange die Anfrage läuft (Chrome verlängert die Laufzeit des Workers ebenso bei API-Aufrufen).
    let wach = null;
    if (typeof setInterval === 'function' && chrome.runtime && typeof chrome.runtime.getPlatformInfo === 'function') {
      wach = setInterval(() => { try { chrome.runtime.getPlatformInfo(() => { void chrome.runtime.lastError; }); } catch (e) { /* egal */ } }, KEEPALIVE_MS);
    }
    const aufraeumen = () => {
      if (uhr != null) { clearTimeout(uhr); uhr = null; }
      if (wach != null) { clearInterval(wach); wach = null; }
    };

    const anfragen = async () => {
      const resp = await rookhubFetch(url, init);
      const text = await resp.text();
      let parsed = text;
      if (expect === 'json') {
        try { parsed = text.length > 0 ? JSON.parse(text) : null; }
        catch (e) { return { ok: false, status: resp.status, error: 'invalid json' }; }
      }
      return { ok: resp.ok, status: resp.status, body: parsed };
    };
    (init.method === 'POST' && GUEST_PATH_RE.test(url) ? gastNacheinander(url, anfragen) : anfragen())
      .then(sendResponse)
      .catch((err) => {
        const zeit = err && err.name === 'AbortError';
        sendResponse({ ok: false, error: zeit ? 'timeout after ' + Math.round(FETCH_TIMEOUT_MS / 1000) + ' s' : String(err && err.message || err) });
      })
      .finally(aufraeumen);
  });

  // Tell Chrome we'll respond async.
  return true;
});

// ─── Ein-Klick-Verbindung mit RookHub (v1.55.0) ────────────────────────────
//
// Vorher musste man den `rkh_`-Token in RookHub von Hand anlegen, kopieren und im
// In-Page-Panel einfügen — das es nur auf chess.com/lichess gibt. Stattdessen öffnet
// die Extension jetzt auf Klick den RookHub-Tab, wartet (falls nötig) auf die Anmeldung
// und legt sich den Token über die vorhandene Sitzung selbst an.
//
// Warum hier im Worker und nicht im Popup: sobald der Nutzer zum RookHub-Tab wechselt,
// um sich anzumelden, ist das Popup zu. Der Zustand liegt deshalb in chrome.storage.local
// (`rookhubPairing`) — der MV3-Worker darf zwischendurch sterben; geweckt wird er von
// tabs.onUpdated (Login-Navigation) bzw. vom Popup-Poll.
//
// Sicherheit: Das RookHub-JWT wird NUR aus einem Tab gelesen, dessen URL zur gerade
// eingetragenen RookHub-Origin passt, und nur nach ausdrücklichem Klick. Es wird nicht
// gespeichert — es dient einzig dem POST /api/profile/tokens und dem Widerruf des Vorgänger-
// Tokens (s. revokeOldToken); persistiert wird allein der zurückgegebene `rkh_`-Token samt
// seiner Id (extension-privat, wie bisher).

const PAIR_KEY = 'rookhubPairing';
const PAIR_TIMEOUT_MS = 10 * 60 * 1000;
const PAIR_LIVE = ['waiting', 'waitingLogin', 'creating'];
// Extension-Tokens laufen nach einem Jahr ab (bis v1.68.10: nie); erneuert wird beim nächsten Verbinden.
const PAT_EXPIRES_DAYS = 365;

function storeGet(key) {
  return new Promise((resolve) => {
    try { chrome.storage.local.get(key, (res) => resolve(res ? res[key] : undefined)); }
    catch (e) { resolve(undefined); }
  });
}

function storeSet(obj) {
  return new Promise((resolve) => {
    try { chrome.storage.local.set(obj, resolve); } catch (e) { resolve(); }
  });
}

function storeRemove(key) {
  return new Promise((resolve) => {
    try { chrome.storage.local.remove(key, resolve); } catch (e) { resolve(); }
  });
}

// Tippfehler-tolerant, aber nie Klartext-HTTP nach außen (gleiche Regel wie der Fetch-Proxy).
function normalizeRookhubUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch (e) { return null; }
  if (u.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1)$/i.test(u.hostname)) return null;
  // Tippmuell wie „ht!tp://…" wuerde sonst als https-Adresse durchgehen und erst am Netz scheitern.
  if (!/^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)$/i.test(u.hostname)) return null;
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

function sameOrigin(a, b) {
  try { return new URL(a).origin === new URL(b).origin; } catch (e) { return false; }
}
// Dieselbe Instanz: gleicher Origin oder beide Adressen der Standard-Instanz.
function sameInstance(a, b) {
  return sameOrigin(a, b) || (ROOKHUB_PROD.includes(urlOrigin(a)) && ROOKHUB_PROD.includes(urlOrigin(b)));
}

// Ein JWT, das während des Anlegens abläuft, hilft nicht — 30 s Sicherheitsabstand.
function isUsableJwt(tok) {
  if (typeof tok !== 'string') return false;
  const teile = tok.split('.');
  if (teile.length !== 3) return false;
  try {
    const b64 = teile[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, '=')));
    return !payload.exp || payload.exp * 1000 > Date.now() + 30000;
  } catch (e) { return false; }
}

function setBadge(text, color) {
  try {
    chrome.action.setBadgeText({ text: text || '' });
    if (color) chrome.action.setBadgeBackgroundColor({ color });
  } catch (e) { /* Badge ist Kür */ }
}

// Gastprofil ins frisch verbundene Konto übernehmen (v1.80.0): POST /api/extension/guest/merge mit dem NEUEN echten
// Token. 200 → übernommen, Gast lokal weg; 400 guest_token_invalid → Server kennt ihn nicht mehr, lokal verwerfen;
// alles andere (Netz, 5xx, ältere RookHub-Version) → Gast bleibt, das Popup versucht es beim nächsten Öffnen erneut.
// Eigene Kopie von mergeGuest (lib/rookhub-client.js): der Worker ruft RookHub direkt per fetch, nicht über sich selbst.
const GUEST_KEY = 'rookhubGuest';
async function mergeGuestAfterPair(baseUrl, token) {
  const g = await storeGet(GUEST_KEY);
  if (!g || !g.token || !sameInstance(g.url, baseUrl)) return null;
  try {
    const resp = await rookhubFetch(String(baseUrl).replace(/\/$/, '') + '/api/extension/guest/merge', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'Accept': 'application/json' },
      credentials: 'omit',
      body: JSON.stringify({ guestToken: g.token }),
    });
    let body = null;
    try { const text = await resp.text(); body = text ? JSON.parse(text) : null; } catch (e) { body = null; }
    const nochDerselbe = async () => { const jetzt = await storeGet(GUEST_KEY); return !!(jetzt && jetzt.token === g.token); };
    if (resp.ok) {
      if (await nochDerselbe()) await storeRemove(GUEST_KEY);
      return Object.assign({}, body || {}, { merged: true });
    }
    if (resp.status === 400 && body && body.code === 'guest_token_invalid') {
      if (await nochDerselbe()) await storeRemove(GUEST_KEY);
      return { discarded: true };
    }
    return { error: (body && body.message) || ('HTTP ' + resp.status) };
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
}

async function pairSet(patch) {
  const cur = (await storeGet(PAIR_KEY)) || {};
  const next = Object.assign({}, cur, patch, { updatedAt: Date.now() });
  await storeSet({ [PAIR_KEY]: next });
  return next;
}

// Liest das Anmelde-JWT aus dem RookHub-Tab (Angular legt es unter `rookhub_user` ab).
async function readJwtFromTab(tabId) {
  let res;
  try {
    res = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        try {
          const raw = localStorage.getItem('rookhub_user');
          if (!raw) return null;
          const u = JSON.parse(raw);
          return (u && typeof u.token === 'string') ? u.token : null;
        } catch (e) { return null; }
      },
    });
  } catch (e) { return null; }
  const tok = res && res[0] && res[0].result;
  return isUsableJwt(tok) ? tok : null;
}

// Legt den Extension-Token über die Anmelde-Sitzung an und liefert { token, id }. Fehlercodes
// 'auth'/'notRookhub'/'tooManyTokens' übersetzt das Popup; alles andere ist eine Server-Meldung und
// wird durchgereicht.
async function createApiToken(baseUrl, jwt) {
  const label = /Firefox/i.test(navigator.userAgent) ? 'Firefox'
    : /Edg\//i.test(navigator.userAgent) ? 'Edge'
    : /Chrome/i.test(navigator.userAgent) ? 'Chrome' : 'Browser';
  const resp = await rookhubFetch(baseUrl + '/api/profile/tokens', {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + jwt,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    },
    credentials: 'omit',
    body: JSON.stringify({ name: 'RepCheck (' + label + ')', scope: 'extension', expiresInDays: PAT_EXPIRES_DAYS }),
  });
  const text = await resp.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch (e) { /* HTML/Fehlerseite */ }
  if (resp.status === 401) throw new Error('auth');
  if (resp.status === 404) throw new Error('notRookhub');
  // Deckel je Konto (RookHub: „Maximum of 20 tokens per user reached.") — übersetzt statt roh englisch.
  if (resp.status === 400 && body && /^Maximum of \d+ tokens/i.test(String(body.message || ''))) throw new Error('tooManyTokens');
  if (!resp.ok) throw new Error((body && body.message) || ('HTTP ' + resp.status));
  const raw = body && (body.rawToken || body.RawToken);
  if (!raw) throw new Error('notRookhub');
  const id = body.id != null ? body.id : body.Id;
  return { token: raw, id: Number.isInteger(id) ? id : null };
}

// Widerruft den Vorgänger-Token DIESER Instanz mit dem Anmelde-JWT (DELETE /api/profile/tokens/{id};
// ein Extension-Token selbst darf das nicht, der Scope-Zaun sperrt /api/profile). Ohne gespeicherte
// Id (verbunden vor v1.68.11) wird er über das Präfix in der Token-Liste gesucht — nur einer, den die
// Ein-Klick-Verbindung angelegt hat („RepCheck (…)"), damit kein von Hand eingetragener Token fällt,
// den der Nutzer noch anderswo benutzt. Best effort: scheitert es, bleibt der alte Token eben gültig,
// wie bis v1.68.10 — das Verbinden selbst ist davon nie betroffen.
async function revokeOldToken(baseUrl, jwt, old) {
  const headers = { 'Authorization': 'Bearer ' + jwt, 'Accept': 'application/json' };
  try {
    let id = Number.isInteger(old.tokenId) ? old.tokenId : null;
    if (id == null) {
      const resp = await rookhubFetch(baseUrl + '/api/profile/tokens', { method: 'GET', headers, credentials: 'omit' });
      if (!resp.ok) return false;
      const liste = JSON.parse((await resp.text()) || '[]');
      const prefix = String(old.token).slice(0, 12);
      const treffer = Array.isArray(liste) ? liste.filter((x) => x && x.prefix === prefix
        && x.scope === 'extension' && /^RepCheck \(/.test(String(x.name || ''))) : [];
      if (treffer.length !== 1 || !Number.isInteger(treffer[0].id)) return false;
      id = treffer[0].id;
    }
    const resp = await rookhubFetch(baseUrl + '/api/profile/tokens/' + id, { method: 'DELETE', headers, credentials: 'omit' });
    return resp.ok || resp.status === 404;   // 404: schon weg (im Profil gelöscht)
  } catch (e) { return false; }
}

// Ein Anlauf: Tab prüfen → JWT lesen → Token anlegen. Popup-Poll und tabs.onUpdated können
// gleichzeitig anklopfen — der Riegel verhindert, dass daraus zwei Tokens werden.
let pairBusy = false;
async function pairAttempt() {
  if (pairBusy) return (await storeGet(PAIR_KEY)) || { state: 'idle' };
  pairBusy = true;
  try { return await pairAttemptOnce(); }
  finally { pairBusy = false; }
}

async function pairAttemptOnce() {
  const st = await storeGet(PAIR_KEY);
  if (!st || !st.tabId || PAIR_LIVE.indexOf(st.state) < 0) return st || { state: 'idle' };
  if (Date.now() - (st.startedAt || 0) > PAIR_TIMEOUT_MS) { setBadge(''); return pairSet({ state: 'timeout' }); }

  let tab = null;
  try { tab = await chrome.tabs.get(st.tabId); } catch (e) { tab = null; }
  if (!tab) { setBadge(''); return pairSet({ state: 'cancelled' }); }
  // Weggenavigiert oder noch am Laden → nichts injizieren, nur weiter warten.
  if (!tab.url || !sameOrigin(tab.url, st.url) || tab.status !== 'complete') return pairSet({ state: 'waiting' });

  const jwt = await readJwtFromTab(st.tabId);
  if (!jwt) {
    // Nicht angemeldet: den (bis dahin unsichtbaren) Tab nach vorn holen, damit der
    // Nutzer sich anmelden kann. Danach weckt tabs.onUpdated den nächsten Anlauf.
    if (!st.activated) {
      try {
        await chrome.tabs.update(st.tabId, { active: true });
        if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
      } catch (e) { /* Fenster-Fokus ist Kür */ }
    }
    return pairSet({ state: 'waitingLogin', activated: true });
  }

  await pairSet({ state: 'creating' });
  try {
    const neu = await createApiToken(st.url, jwt);
    const cfg = (await storeGet('rookhubConfig')) || {};
    const alt = (cfg.token && cfg.token !== neu.token && sameInstance(cfg.url, st.url)) ? cfg : null;
    // Erst den neuen Token speichern, dann den alten widerrufen: stirbt der Worker dazwischen, bleibt
    // höchstens ein verwaister Token übrig — nie ein widerrufener in der Config.
    await storeSet({ rookhubConfig: { url: st.url, token: neu.token, tokenId: neu.id } });
    if (alt) await revokeOldToken(st.url, jwt, alt);
    // Gast-Importe ins Konto (best effort; scheitert es, holt das Popup es beim nächsten Öffnen nach).
    const guestMerge = await mergeGuestAfterPair(st.url, neu.token);
    // Anonyme Installations-Kennung dem Konto zuordnen (v1.86.0, best effort).
    await reportInstallAfterPair(st.url, neu.token, neu.id);
    setBadge('✓', '#2a8c4a');
    // ERST 'done' festschreiben, DANN den Tab schließen: sonst meldet der onRemoved-Horcher
    // den selbst ausgelösten Tab-Schluss als „abgebrochen" und überschreibt den Erfolg.
    const fertig = await pairSet({ state: 'done', error: null, guestMerge });
    // Selbst geöffneten Hintergrund-Tab wieder schließen — den hat der Nutzer nie gesehen.
    if (st.createdTab && !st.activated) { try { await chrome.tabs.remove(st.tabId); } catch (e) { /* egal */ } }
    return fertig;
  } catch (e) {
    setBadge('');
    return pairSet({ state: 'error', error: String((e && e.message) || e) });
  }
}

// Standard-Instanz mit zwei Adressen (v1.91.0): die Anmeldung hängt im Browser an EINER davon. Steht dort schon ein Tab offen,
// wird über diese Adresse verbunden (kein zweites Anmelden); ist die gewünschte Adresse tot, über die lebende. Das JWT wird
// weiter nur aus einem Tab genau der Adresse gelesen, über die verbunden wird.
async function pickPairUrl(url) {
  const origin = urlOrigin(url);
  const other = otherProdOrigin(origin);
  if (!other) return url;
  const offen = async (o) => { try { const t = await chrome.tabs.query({ url: o + '/*' }); return !!(t && t.length); } catch (e) { return false; } };
  if (await offen(origin)) return url;
  if (await offen(other)) return other;
  return !(await probeProd(origin)) && (await probeProd(other)) ? other : url;
}

async function pairStart(rawUrl) {
  const wunsch = normalizeRookhubUrl(rawUrl);
  if (!wunsch) return { state: 'error', error: 'invalid url' };
  const url = await pickPairUrl(wunsch);

  // Die gespeicherte Verbindung bleibt bis zum Erfolg unverändert — auch die mit einer anderen Instanz: Abbruch, Frist oder
  // Fehler dürfen niemanden trennen. Geschrieben wird erst in pairAttemptOnce, zusammen mit dem neuen Token. Alle Abrufe des
  // Ablaufs gehen vom Worker selbst aus und brauchen die Allow-Liste des Proxys oben nicht.
  // Offenen RookHub-Tab wiederverwenden — wer schon angemeldet dort steht, merkt vom
  // ganzen Vorgang nichts. Sonst einen im Hintergrund öffnen.
  let tabId = null, createdTab = false;
  try {
    const offen = await chrome.tabs.query({ url: new URL(url).origin + '/*' });
    if (offen && offen.length) tabId = offen[0].id;
  } catch (e) { /* ohne Treffer neu öffnen */ }
  if (tabId == null) {
    try {
      const tab = await chrome.tabs.create({ url, active: false });
      tabId = tab.id;
      createdTab = true;
    } catch (e) {
      return { state: 'error', error: String((e && e.message) || e) };
    }
  }
  await storeSet({ [PAIR_KEY]: { url, tabId, createdTab, activated: false, state: 'waiting', startedAt: Date.now() } });
  setBadge('…', '#7a8a9a');
  return pairAttempt();
}

// Weckt den Worker, wenn im RookHub-Tab navigiert wird (Anmeldung, SPA-Wechsel).
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo || (!changeInfo.status && !changeInfo.url)) return;
  storeGet(PAIR_KEY).then((st) => {
    if (st && st.tabId === tabId && PAIR_LIVE.indexOf(st.state) >= 0) pairAttempt();
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  storeGet(PAIR_KEY).then((st) => {
    if (st && st.tabId === tabId && PAIR_LIVE.indexOf(st.state) >= 0) { setBadge(''); pairSet({ state: 'cancelled' }); }
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || (msg.type !== 'rookhub-pair' && msg.type !== 'rookhub-pair-state')) return false;
  if (!sender || sender.id !== chrome.runtime.id) {
    sendResponse({ state: 'error', error: 'unauthorized sender' });
    return false;
  }
  (async () => {
    if (msg.type === 'rookhub-pair') {
      sendResponse(await pairStart(msg.url));
      return;
    }
    let st = (await storeGet(PAIR_KEY)) || { state: 'idle' };
    if (msg.poll && PAIR_LIVE.indexOf(st.state) >= 0) st = await pairAttempt();
    if (st.state === 'done') setBadge('');   // Popup hat den Erfolg gesehen
    sendResponse(st);
  })();
  return true;
});

// ─── Einführung für neue Nutzer (v1.59.0) ──────────────────────────────────
//
// Nach einer FRISCHEN Installation öffnet sich einmal die Willkommensseite (welcome.html), und das Popup
// zeigt die „Erste Schritte"-Checkliste (`rcOnboarding: 'active'`). Bestehende Nutzer brauchen keine
// Einführung — sie bekommen nach dem Update von einer Version vor 1.59.0 einmal den Hinweis, dass die
// Chessable-Buttons jetzt standardmäßig aus sind (`rcButtonsNotice: 'pending'`; Popup und Practice-Seite
// zeigen ihn, bis er bestätigt oder eine Button-Auswahl gespeichert wird).
const BUTTONS_DEFAULT_OFF_SINCE = '1.59.0';

// „1.9.0" < „1.59.0": Teile als Zahlen vergleichen, nicht als Text.
function versionLess(a, b) {
  const pa = String(a || '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d < 0;
  }
  return false;
}

// Was nach runtime.onInstalled zu tun ist — rein, damit testbar (test/onboarding.test.js).
function onboardingPlan(details) {
  if (!details) return {};
  if (details.reason === 'install') return { openWelcome: true, onboarding: 'active' };
  if (details.reason === 'update' && details.previousVersion
      && versionLess(details.previousVersion, BUTTONS_DEFAULT_OFF_SINCE)) {
    return { buttonsNotice: 'pending' };
  }
  return {};
}

function openWelcome(section) {
  const hash = ['connect', 'usage', 'buttons'].indexOf(section) >= 0 ? '#' + section : '';
  try { chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') + hash }); } catch (e) { /* Kür */ }
}

async function applyInstallDetails(details) {
  const plan = onboardingPlan(details);
  const patch = {};
  if (plan.onboarding) patch.rcOnboarding = plan.onboarding;
  if (plan.buttonsNotice) patch.rcButtonsNotice = plan.buttonsNotice;
  if (Object.keys(patch).length) await storeSet(patch);
  if (plan.openWelcome) openWelcome();
  return plan;
}

chrome.runtime.onInstalled.addListener((details) => {
  applyInstallDetails(details);
  // Kennung beim Install anlegen (bzw. nach einem Update, falls sie fehlt) und die Abschiedsseite setzen.
  updateUninstallUrl();
});

// ─── Abschiedsseite + anonyme Installations-Kennung (v1.86.0, RookHub ≥ 1.179.0) ─────────────────────────────
//
// `rcInstallId`: zufällige UUID je Installation (extension-privat, KEIN Token, keine Konto-Id). setUninstallURL zeigt
// nach dem Deinstallieren die öffentliche RookHub-Seite /repcheck/bye mit Version, Browser, Sprache und dieser Kennung
// (Grund dort freiwillig). Ziel ist die Origin der eingetragenen RookHub-Adresse, sonst die Standard-Instanz. Gesetzt
// beim Start des Workers, nach Install/Update und wenn sich rookhubConfig oder rcLang ändern. Dieselbe Kennung geht bei
// Gast-Anlage (lib/rookhub-client.js createGuest) und nach dem Verbinden (POST /api/extension/install) an RookHub, damit
// RookHub eine Deinstallation einem Konto zuordnen kann. Kopie der Lib-Helfer (ensureInstallId, browserKey) — die Lib
// wird im Worker nicht geladen; test/abschied.test.js hält beide gleich.
const INSTALL_ID_KEY = 'rcInstallId';
const INSTALL_REPORTED_KEY = 'rcInstallReported';
const INSTALL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNINSTALL_URL_MAX = 1023;
const BYE_LANGS = ['en', 'de', 'hr'];

function newInstallId() {
  const c = typeof crypto !== 'undefined' ? crypto : null;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const b = c && c.getRandomValues ? c.getRandomValues(new Uint8Array(16)) : Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}
async function ensureInstallId() {
  const cur = await storeGet(INSTALL_ID_KEY);
  if (typeof cur === 'string' && INSTALL_ID_RE.test(cur)) return cur;
  const id = newInstallId();
  await storeSet({ [INSTALL_ID_KEY]: id });
  return id;
}
function browserKey(ua) {
  const s = String(ua || '');
  return /Firefox/i.test(s) ? 'firefox' : /Edg\//i.test(s) ? 'edge' : /Chrome/i.test(s) ? 'chrome' : 'other';
}
// Oberflächensprache wie überall: ausdrückliche Wahl (rcLang), sonst die erste passende Browsersprache, sonst en.
function byeLang(stored, langs) {
  if (BYE_LANGS.indexOf(stored) >= 0) return stored;
  for (const l of (langs || [])) { const k = String(l || '').slice(0, 2).toLowerCase(); if (BYE_LANGS.indexOf(k) >= 0) return k; }
  return 'en';
}
function extVersion() {
  try { return chrome.runtime.getManifest().version || '?'; } catch (e) { return '?'; }
}
// Rein, damit testbar. Nur Origin + vier Parameter; nie Token, Token-Id oder Konto-Daten.
function byeUrl(cfgUrl, version, browser, lang, installId) {
  let base = DEFAULT_BYE_ORIGIN;
  try { if (cfgUrl) { const u = new URL(cfgUrl); if (u.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(u.hostname)) base = u.origin; } } catch (e) { /* Standard */ }
  const q = (b) => b + '/repcheck/bye?v=' + encodeURIComponent(String(version || '?').slice(0, 32)) + '&b=' + encodeURIComponent(browser)
    + '&l=' + encodeURIComponent(lang) + '&i=' + encodeURIComponent(installId || '');
  let url = q(base);
  if (url.length > UNINSTALL_URL_MAX) url = q(DEFAULT_BYE_ORIGIN);
  return url.length > UNINSTALL_URL_MAX ? '' : url;
}
const DEFAULT_BYE_ORIGIN = 'https://rookhub.org';

async function updateUninstallUrl() {
  try {
    if (!chrome.runtime || typeof chrome.runtime.setUninstallURL !== 'function') return null;
    const installId = await ensureInstallId();
    const cfg = (await storeGet('rookhubConfig')) || {};
    const lang = byeLang(await storeGet('rcLang'), typeof navigator !== 'undefined' ? (navigator.languages || [navigator.language]) : []);
    const url = byeUrl(cfg.url, extVersion(), browserKey(typeof navigator !== 'undefined' ? navigator.userAgent : ''), lang, installId);
    const r = chrome.runtime.setUninstallURL(url);
    if (r && typeof r.catch === 'function') r.catch(() => {});
    return url;
  } catch (e) { return null; }
}

// Nach der Ein-Klick-Verbindung: POST /api/extension/install mit dem NEUEN Token (best effort, 404 still; gemerkt wie im
// Popup je Instanz + Token-Id + Version, damit das Popup es nicht noch einmal schickt).
async function reportInstallAfterPair(baseUrl, token, tokenId) {
  try {
    const version = extVersion();
    const key = new URL(baseUrl).origin + '|id' + tokenId + '|' + version;
    if (tokenId == null || (await storeGet(INSTALL_REPORTED_KEY)) === key) return null;
    const installId = await ensureInstallId();
    const resp = await rookhubFetch(String(baseUrl).replace(/\/$/, '') + '/api/extension/install', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'Accept': 'application/json' },
      credentials: 'omit',
      body: JSON.stringify({ installId, version, browser: browserKey(typeof navigator !== 'undefined' ? navigator.userAgent : '') }),
    });
    if (resp.ok || resp.status === 404) await storeSet({ [INSTALL_REPORTED_KEY]: key });
    return resp.status;
  } catch (e) { return null; }
}

try {
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === 'local' && ch && (ch.rookhubConfig || ch.rcLang)) updateUninstallUrl();
    });
  }
} catch (e) { /* ohne Speicher-Ereignisse bleibt die zuletzt gesetzte Adresse */ }
updateUninstallUrl();   // bei jedem Start des Workers

// Leerzustand der Prüfung (v1.85.0, seit v1.88.0 ohne Popup): die Karte auf chess.com/lichess öffnet in ALLEN Browsern
// gleich die Seite repertoires.html der Erweiterung (Extension-Origin; derselbe Leerzustand wie im Popup, Code geteilt
// über popup-repertoires.js). Bis v1.87.x versuchte der Worker chrome.action.openPopup — Firefox und ältere Chrome können
// das ohne Klick aufs Symbol nicht, dort landete man auf der Willkommensseite. Ein schon offener Tab dieser Seite wird
// wiederverwendet (nach vorn geholt, Fenster fokussiert) statt einen zweiten zu öffnen. Absender-Prüfung wie beim
// Fetch-Proxy. Die Seite selbst schaltet nichts im DOM von chess.com/lichess (Sicherheitsregel: Seiten-Skripte könnten
// Schalter dort bedienen).
const REPERTOIRES_PAGE = 'repertoires.html';
async function findRepertoiresTab(url) {
  try {
    const tabs = await chrome.tabs.query({ url: url + '*' });
    const tab = (tabs || []).find((x) => x && x.id != null);
    if (tab) return tab;
  } catch (e) { /* Muster nicht unterstützt → Rückfall */ }
  // Rückfall: alle Tabs nach der eigenen Adresse durchsuchen (die URL eigener Seiten sieht die Erweiterung auch ohne
  // Berechtigung „tabs").
  try {
    const alle = await chrome.tabs.query({});
    const tab = (alle || []).find((x) => x && x.id != null && typeof x.url === 'string' && x.url.indexOf(url) === 0);
    if (tab) return tab;
  } catch (e) { /* kein Tab-Zugriff */ }
  return null;
}
async function openRepertoiresPage() {
  const url = chrome.runtime.getURL(REPERTOIRES_PAGE);
  const tab = await findRepertoiresTab(url);
  if (tab) {
    try {
      await chrome.tabs.update(tab.id, { active: true });
      if (tab.windowId != null && chrome.windows && typeof chrome.windows.update === 'function') {
        await chrome.windows.update(tab.windowId, { focused: true });
      }
      return { reused: true };
    } catch (e) { /* Tab inzwischen zu → neu öffnen */ }
  }
  await chrome.tabs.create({ url });
  return { reused: false };
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'rc-open-repertoires') return false;
  if (!sender || sender.id !== chrome.runtime.id) return false;
  openRepertoiresPage().then((r) => sendResponse({ ok: true, reused: r.reused }),
    (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
  return true;
});

// Der Hinweis auf chessable.com öffnet die Willkommensseite über den Worker — ein Content-Script darf
// chrome.tabs nicht selbst benutzen.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'rc-open-welcome') return false;
  if (!sender || sender.id !== chrome.runtime.id) return false;
  openWelcome(msg.section);
  sendResponse({ ok: true });
  return false;
});
