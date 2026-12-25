// Popup: RookHub-Verbindung (Zerlegung Z39, bis v1.73.1 in popup.js) — Ein-Klick-Verbindung ueber den Worker
// (rookhub-pair), Rueckfall „Token von Hand", „Trennen" mit Widerruf in RookHub (DELETE /api/extension/token/self).
// Klassisches Skript im globalen Scope des Popups (popup.html laedt es nach popup.js); beim Laden nur Zugriff auf
// Frueheres, die Neubeschriftung beim Sprachwechsel haengt es in repaintHooks (popup.js) ein.

// ─── RookHub-Verbindung ────────────────────────────────────────────────
// Einzige Eingabestelle für URL + Token. Geschrieben wird nach chrome.storage.local
// (`rookhubConfig`) — dieselbe Quelle, aus der content.js und chessable-activity.js pro
// Aktion frisch lesen; ein hier gesetzter Token wirkt also ohne Reload des Tabs.
// Der Token bleibt dabei im Extension-Origin: er läuft nie durch das DOM einer Website
// (s. CLAUDE.md „Sicherheit").
const ROOKHUB_DEFAULT_URL = 'https://rookhub.org';
const CONN_URL = document.getElementById('conn-url');
const CONN_TOKEN = document.getElementById('conn-token');
const CONN_STATE_EL = document.getElementById('conn-state');
const CONN_PAIR = document.getElementById('conn-pair');
const CONN_TOKENS_LINK = document.getElementById('conn-tokens');
// Seit v1.81.0 ein zugeklappter Abschnitt „RookHub-Konto verbinden (optional)" in den Einstellungen; aufgeklappt wird er
// nur, während eine Verbindung läuft (oder vom Nutzer).
const CONN_DETAILS = document.getElementById('conn-details');

let connPaint = null;
function setConnState(key, params) {
  connPaint = { key, params: params || null };
  paintConnState();
}
function paintConnState() {
  if (connPaint) CONN_STATE_EL.textContent = t(connPaint.key, connPaint.params);
}
repaintHooks.push(paintConnState);

// „Mit RookHub-Konto verbinden" aus dem Leerzustand (popup-repertoires.js, v1.88.0): Einstellungen und den
// Verbinden-Abschnitt aufklappen.
function openRepConnect() {
  showSettings(true);
  if (CONN_DETAILS) {
    CONN_DETAILS.open = true;
    try { CONN_DETAILS.scrollIntoView({ block: 'nearest' }); } catch (e) { /* Kür */ }
  }
}

// Tippfehler-tolerant: fehlendes Schema ergänzen, Slash am Ende weg. `null` = unbrauchbar.
// Klartext-HTTP nur für localhost — sonst ginge der Token unverschlüsselt raus (wie background.js).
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

// Wie readRookhubConfigFromStorage(), aber auch ohne Token — für die URL-Vorbelegung.
function readRawRookhubConfig() {
  return new Promise((resolve) => {
    if (!chrome.storage || !chrome.storage.local) { resolve(null); return; }
    chrome.storage.local.get('rookhubConfig', (res) => resolve((res && res.rookhubConfig) || null));
  });
}

function writeRookhubConfig(cfg) {
  return new Promise((resolve) => {
    try { chrome.storage.local.set({ rookhubConfig: cfg }, resolve); } catch (e) { resolve(); }
  });
}

function updateTokensLink() {
  const url = normalizeRookhubUrl(CONN_URL.value) || ROOKHUB_DEFAULT_URL;
  CONN_TOKENS_LINK.href = url + '/profile';
}
CONN_URL.addEventListener('input', updateTokensLink);

async function refreshConnState() {
  const cfg = await readRawRookhubConfig();
  if (!CONN_URL.value) CONN_URL.value = (cfg && cfg.url) || ROOKHUB_DEFAULT_URL;
  updateTokensLink();
  let key = cfg && cfg.token ? 'popup.conn.connected' : 'popup.conn.notConnected';
  // Gastprofil (v1.80.0): nicht verbunden, aber Kurse laufen über ein anonymes Gastkonto.
  if (!(cfg && cfg.token) && self.RepCheckRookhub && self.RepCheckRookhub.readImportConfig) {
    const imp = await self.RepCheckRookhub.readImportConfig(chrome);
    if (imp && imp.guest) key = 'popup.conn.guest';
  }
  setConnState(key);
  return cfg;
}

document.getElementById('conn-save').addEventListener('click', async () => {
  const url = normalizeRookhubUrl(CONN_URL.value);
  const token = (CONN_TOKEN.value || '').trim();
  if (!url) { setConnState('popup.conn.needUrl'); return; }
  if (!token) { setConnState('popup.conn.needToken'); return; }
  setConnState('popup.conn.checking');
  // Erst prüfen, dann speichern: ein Klick neben das Popup beendet es mitten in der Prüfung. Bis zum Erfolg bleibt die
  // bisherige Verbindung darum unangetastet; die Prüfung geht als `probe` an der Allow-Liste des Workers vorbei.
  try {
    await checkRookhubConnection({ url, token });
    await writeRookhubConfig({ url, token });
    CONN_TOKEN.value = '';
    setConnState('popup.conn.connected');
    refreshStatus();
    // Gast-Importe derselben Instanz ins Konto übernehmen (popup-guest.js; bleibt bei Netzfehler für später liegen).
    if (typeof tryGuestMerge === 'function') tryGuestMerge();
    // Anonyme Installations-Kennung dem Konto zuordnen (v1.86.0, best effort, einmal je Token+Version).
    if (self.RepCheckRookhub && self.RepCheckRookhub.reportInstallOnce) self.RepCheckRookhub.reportInstallOnce(chrome, { url, token }, t);
  } catch (e) {
    const msg = (e && e.message) ? e.message : String(e);
    // Häufigster Fall bei vertippter Adresse: es antwortet zwar etwas, aber kein RookHub
    // (der Proxy meldet dann „invalid json", weil eine HTML-Fehlerseite zurückkommt).
    if (/invalid json/i.test(msg)) setConnState('popup.conn.errNotRookhub');
    else setConnState('popup.conn.failed', { error: msg });
  }
});

// „Trennen" widerruft den Token auch in RookHub (DELETE /api/extension/token/self — ein Extension-Token darf nur
// sich selbst widerrufen). `true`, wenn er dort nicht mehr gilt: widerrufen (2xx) oder ohnehin ungültig (401).
// Eine ältere RookHub-Version kennt den Endpunkt nicht (404), ohne Netz geht es auch nicht — dann wird nur hier
// getrennt, und der Nutzer erfährt, dass er den Token im Profil löschen muss. Vor dem Überschreiben der Config
// aufrufen: der Worker lässt den Abruf nur zur eingetragenen Origin durch.
async function revokeOwnToken(cfg) {
  if (!self.RepCheckRookhub.isConnected(cfg)) return true;
  try {
    await self.RepCheckRookhub.create({ t }).request('/api/extension/token/self', { method: 'DELETE', cfg });
    return true;
  } catch (e) {
    return !!(e && e.tokenInvalid);
  }
}

document.getElementById('conn-forget').addEventListener('click', async () => {
  const url = normalizeRookhubUrl(CONN_URL.value) || ROOKHUB_DEFAULT_URL;
  const widerrufen = await revokeOwnToken(await readRawRookhubConfig());
  await writeRookhubConfig({ url });   // URL behalten, Token weg
  CONN_TOKEN.value = '';
  setConnState(widerrufen ? 'popup.conn.notConnected' : 'popup.conn.forgetLocalOnly');
  refreshStatus();
});

// Ein-Klick-Verbindung: der Background-Worker öffnet RookHub, wartet auf die Anmeldung und
// legt den `rkh_`-Token über die vorhandene Sitzung selbst an (s. background.js `pairStart`).
// Der Worker macht das, nicht das Popup: sobald der Nutzer zum RookHub-Tab wechselt, ist das
// Popup zu — der Ablauf muss das überleben.
function sendBg(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (resp) => {
        if (chrome.runtime.lastError) { resolve(null); return; }
        resolve(resp || null);
      });
    } catch (e) { resolve(null); }
  });
}

let pairPoll = null;
function stopPairPoll() { if (pairPoll) { clearInterval(pairPoll); pairPoll = null; } }

// Beide Verbinden-Knöpfe (Einstellungen und „Erneuern" in der Statuszeile) gehören zu EINEM Ablauf.
function setPairBusy(on) {
  connBusy = !!on;
  CONN_PAIR.disabled = connBusy;
  paintStatusSide();
}

// Stand der Verbindung in den Einstellungen und — bei ungültigem Token — unter der Statuszeile zeigen.
function renderPairState(st) {
  paintPairState(st);
  renewNote = st && (st.state === 'done' || st.state === 'idle') ? null : connPaint;
  paintStatusSide();
}

function paintPairState(st) {
  if (!st) { setConnState('popup.conn.failed', { error: t('err.noBackground') }); setPairBusy(false); return; }
  switch (st.state) {
    case 'waiting':
      setConnState('popup.conn.pairing');
      break;
    case 'waitingLogin':
      setConnState('popup.conn.login');
      break;
    case 'creating':
      setConnState('popup.conn.creating');
      break;
    case 'done':
      stopPairPoll();
      setPairBusy(false);
      CONN_TOKEN.value = '';
      setConnState('popup.conn.connected');
      refreshConnState();
      refreshStatus();
      // Was beim Öffnen mit dem alten Token gescheitert ist, neu laden (Videos: Fähigkeit hängt am Token; Teilen-Link).
      if (typeof vdInit === 'function') vdInit();
      if (typeof initShareBar === 'function') initShareBar();
      // Der Worker hat die Übernahme schon versucht (st.guestMerge); sonst/bei Fehler hier nachholen.
      if (typeof tryGuestMerge === 'function') tryGuestMerge(st.guestMerge && !st.guestMerge.error ? st.guestMerge : null);
      break;
    case 'timeout':
    case 'cancelled':
      stopPairPoll();
      setPairBusy(false);
      setConnState(st.state === 'timeout' ? 'popup.conn.timeout' : 'popup.conn.cancelled');
      break;
    case 'error':
      stopPairPoll();
      setPairBusy(false);
      // Bekannte Fälle übersetzt, alles andere als Server-/Netzmeldung durchreichen.
      if (st.error === 'auth') setConnState('popup.conn.errAuth');
      else if (st.error === 'notRookhub') setConnState('popup.conn.errNotRookhub');
      else if (st.error === 'tooManyTokens') setConnState('popup.conn.errTooMany');
      else setConnState('popup.conn.failed', { error: st.error || '?' });
      break;
    default:
      stopPairPoll();
      setPairBusy(false);
      break;
  }
}

function startPairPoll() {
  stopPairPoll();
  pairPoll = setInterval(async () => {
    renderPairState(await sendBg({ type: 'rookhub-pair-state', poll: true }));
  }, 900);
}

async function startPair(url) {
  setPairBusy(true);
  setConnState('popup.conn.pairing');
  renewNote = connPaint;
  paintStatusSide();
  renderPairState(await sendBg({ type: 'rookhub-pair', url }));
  if (connBusy) startPairPoll();   // noch am Laufen → weiter beobachten
}

CONN_PAIR.addEventListener('click', () => {
  const url = normalizeRookhubUrl(CONN_URL.value);
  if (!url) { setConnState('popup.conn.needUrl'); return; }
  return startPair(url);
});

// „Erneuern" neben „Token ungültig oder abgelaufen" (v1.89.0): derselbe Ablauf mit der GESPEICHERTEN Adresse (nicht mit
// dem vielleicht halb geänderten Feld). Der Worker behält den alten Eintrag, bis der neue Token da ist; Abbruch oder
// Fehler ändern also nichts. Nur auf Klick, nie von selbst.
async function renewToken() {
  if (connBusy) return;
  setPairBusy(true);
  const cfg = await readRawRookhubConfig();
  const url = normalizeRookhubUrl(cfg && cfg.url);
  if (!url) { setPairBusy(false); openRepConnect(); return; }
  await startPair(url);
}

// Beim Öffnen: Zustand herstellen. Ohne Token wird die Einstellungs-Box gleich aufgeklappt —
// das ist der Erstkontakt, und ohne Verbindung tut die Extension sonst nichts Sichtbares.
(async () => {
  const cfg = await refreshConnState();
  // Ordner-/PGN-Panel gibt es nur dort, wo content.js läuft.
  const tab = await getActiveTab();
  if (tab && tab.url && /^https:\/\/(www\.chess\.com|lichess\.org)\//.test(tab.url)) {
    document.getElementById('page-panel-row').style.display = 'flex';
  }
  const st = await sendBg({ type: 'rookhub-pair-state' });
  // Ohne Verbindung öffnen sich die Einstellungen NICHT mehr von selbst (v1.81.0): Kurse gehen auch mit dem Gastprofil,
  // verbinden ist optional. Nur eine laufende Verbindung wird wieder sichtbar gemacht.
  if (st && (st.state === 'waiting' || st.state === 'waitingLogin' || st.state === 'creating')) {
    showSettings(true);
    if (CONN_DETAILS) CONN_DETAILS.open = true;
    // Gespeichert wird die Adresse erst mit dem Erfolg — das Feld zeigt solange die, mit der gerade verbunden wird.
    if (st.url) { CONN_URL.value = st.url; updateTokensLink(); }
    setPairBusy(true);
    renderPairState(st);
    startPairPoll();
  } else if (st && ['cancelled', 'timeout', 'error'].includes(st.state) && Date.now() - (st.updatedAt || 0) < 10 * 60 * 1000) {
    // Für die Anmeldung kommt der RookHub-Tab nach vorn, das Popup ist dann zu: beim nächsten Öffnen sagen, warum das
    // Erneuern nicht geklappt hat (nur sichtbar, solange der Token ungültig ist). Die Einstellungen zeigen den Zustand.
    // Ohne Verbindung steht die versuchte Adresse wieder im Feld, damit der nächste Versuch sie nicht verliert.
    if (st.url && !(cfg && cfg.token)) { CONN_URL.value = st.url; updateTokensLink(); }
    renderPairState(st);
    refreshConnState();
  }
})();
