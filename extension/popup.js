// Popup-Logik: zeigt den Repertoire-Status und triggert das Content-Script auf
// Klick. content.js laedt das Manifest auf jeder chess.com- und lichess-Seite
// (`content_scripts`); das Popup injiziert es per chrome.scripting.executeScript
// nur nach, wenn ein Tab es noch nicht hat (etwa ein Tab, der schon vor
// Installation oder Update der Extension offen war).
// Das Popup besteht aus klassischen Skripten in EINEM globalen Scope, popup.html laedt sie in dieser Reihenfolge:
// popup.js (Sprache, Status, Chessable-Token, Tab-Helfer), popup-connection.js (RookHub-Verbindung),
// popup-guest.js (Gastprofil: Zustimmung, Übernahme ins Konto, PGN-Download), popup-settings.js (Chessable-Buttons,
// „Erste Schritte", Kurs-holen-Pause), popup-share.js (Sharebar), popup-import.js (RookHub-Import auf chessable.com).
// Ein Skript greift beim Laden nur auf Frueheres zu.

const STATUS_EL = document.getElementById('status');
const STATUS_TEXT = document.getElementById('status-text');
const STATUS_SIDE = document.getElementById('status-side');
const START_CARD = document.getElementById('start-card');
const ERROR_EL = document.getElementById('error-hint');
const REP_EL = document.getElementById('repertoires');

// ─── Sprache ───────────────────────────────────────────────────────────
// Alle sichtbaren Texte kommen aus der geteilten Tabelle lib/i18n.js (self.RepCheckI18n,
// wird in popup.html VOR dieser Datei geladen). `rcLang` ist die aktive Sprache,
// `rcLangStored` die ausdrückliche Wahl des Nutzers ('' = automatisch nach Browsersprache).
let rcLang = self.RepCheckI18n.resolveLang(null, navigator.languages);
let rcLangStored = '';
function t(key, params) { return self.RepCheckI18n.translate(rcLang, key, params); }

// Die Sprachnamen im Auswahlfeld bleiben in ihrer eigenen Sprache (Konvention, kein Schlüssel).
const LANG_NAMES = { en: 'English', de: 'Deutsch', hr: 'Hrvatski' };
const LANG_SELECT = document.getElementById('lang-select');

// Statische Beschriftungen aus dem HTML (data-i18n / -title / -placeholder) neu setzen.
function applyI18n(root) {
  const scope = root || document;
  scope.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.getAttribute('data-i18n'));
  });
  scope.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = t(el.getAttribute('data-i18n-title'));
  });
  scope.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.getAttribute('data-i18n-placeholder'));
  });
  document.documentElement.lang = rcLang;
  if (LANG_SELECT) {
    const auto = self.RepCheckI18n.resolveLang(null, navigator.languages);
    const autoOpt = LANG_SELECT.querySelector('option[value=""]');
    if (autoOpt) autoOpt.textContent = t('lang.auto', { lang: LANG_NAMES[auto] || auto });
    LANG_SELECT.value = rcLangStored;
  }
}

// Beschriftet das ganze Popup neu — statisches Gerüst plus die zur Laufzeit gesetzten Texte,
// die dafür ihren letzten Zustand (Schlüssel + Parameter) merken statt fertiger Strings.
// Die späteren Popup-Skripte (Verbindung, Kurs-holen-Pause, Sharebar, Import) hängen ihre Neubeschriftung beim Laden
// in repaintHooks ein: ein Rückruf aus dieser Datei (Sprachwechsel im Speicher) kann feuern, bevor sie geladen sind,
// und darf dann nichts aufrufen, was es noch nicht gibt (test/popup-laden.test.js).
const repaintHooks = [];
function repaintAll() {
  applyI18n(document);
  paintStatus();
  renderRepertoireList(repItems);
  paintChessableState();
  paintStatusSide();
  for (const neu of repaintHooks) neu();
}

applyI18n(document);

if (chrome.storage && chrome.storage.local) {
  chrome.storage.local.get(['rcLang'], (r) => {
    rcLangStored = (r && r.rcLang) || '';
    rcLang = self.RepCheckI18n.resolveLang(rcLangStored, navigator.languages);
    repaintAll();
  });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.rcLang) {
      rcLangStored = ch.rcLang.newValue || '';
      rcLang = self.RepCheckI18n.resolveLang(rcLangStored, navigator.languages);
      repaintAll();
    }
  });
}

if (LANG_SELECT) {
  LANG_SELECT.addEventListener('change', () => {
    const v = LANG_SELECT.value;
    rcLangStored = v;
    rcLang = self.RepCheckI18n.resolveLang(v, navigator.languages);
    try {
      // Leerer Wert = „automatisch": Schlüssel löschen statt '' zu speichern, sonst würde
      // resolveLang zwar auch fallen, aber der Speicher trüge einen Wert ohne Bedeutung.
      if (v) chrome.storage.local.set({ rcLang: v });
      else chrome.storage.local.remove('rcLang');
    } catch (e) {}
    repaintAll();
  });
}

document.getElementById('open-chesscom').addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://www.chess.com/' });
});
document.getElementById('open-lichess').addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://lichess.org/' });
});

// „Prüfen" (v1.88.6) nur auf chess.com/lichess (dort prüft content.js die Partie, dieselben Hosts wie triggerInTab); sonst
// ganz ausgeblendet. Der Leerzustand („Noch kein Repertoire für die Prüfung") erscheint im Popup erst als Ergebnis des Klicks:
// ist kein Repertoire markiert, bleibt das Popup offen und zeigt ihn; die Prüfung läuft trotzdem (ein lokales Set greift).
const CHECK_TAB_RE = /^https:\/\/(www\.chess\.com|lichess\.org)\//;
const RUN_CHECK = document.getElementById('run-check');
getActiveTab().then((tab) => {
  RUN_CHECK.style.display = tab && CHECK_TAB_RE.test(tab.url || '') ? 'block' : 'none';
}, () => { RUN_CHECK.style.display = 'none'; });

RUN_CHECK.addEventListener('click', () => {
  if (repEmptyNeed) { repEmptyAsked = true; publishRepEmpty(); triggerInTab('runCheck', { keepOpen: true }); return; }
  triggerInTab('runCheck');
});

// „Einstellungen" klappt seit v1.55.0 IMMER die Einstellungen hier im Popup auf — auf jedem
// Tab, auch auf chessable.com oder einem leeren Tab. Vorher hing die RookHub-Verbindung am
// In-Page-Panel und war damit nur auf chess.com/lichess erreichbar. Das seiten-injizierte Panel
// bleibt für das, was Seiten-Kontext braucht (Ordner-Auswahl, PGN einfügen) und ist auf
// chess.com/lichess über „Ordner / PGN auf der Seite…" erreichbar.
const SETTINGS_BOX = document.getElementById('settings-box');
function settingsVisible() { return SETTINGS_BOX.style.display === 'block'; }
function showSettings(on) { SETTINGS_BOX.style.display = on ? 'block' : 'none'; }

document.getElementById('open-settings').addEventListener('click', () => {
  showSettings(!settingsVisible());
});

document.getElementById('open-page-panel').addEventListener('click', () => triggerInTab('openSettings'));

// Holt die für die Prüfung markierten Eröffnungs-Repertoires vom RookHub-Server via Background-Worker (CORS-frei), mit
// Token ODER Gast (lib/rookhub-client.js fetchRepertoires; Gast-401 → einmal neu anlegen, nur mit Zustimmung).
function fetchRookhubRepertoires(cfg) {
  return self.RepCheckRookhub.fetchRepertoires(chrome, cfg, {}, t);
}

// Prüft eine noch NICHT gespeicherte Verbindung („Token von Hand"): derselbe Abruf, als `probe` gekennzeichnet — der Worker
// lässt ihn nur aus einer Seite der Erweiterung an eine andere als die eingetragene Adresse (background.js).
function checkRookhubConnection(cfg) {
  const R = self.RepCheckRookhub;
  return R.fetchRepertoires(chrome, cfg, { send: (msg) => R.sendWithWake(chrome, Object.assign({}, msg, { probe: true }), t) }, t);
}

// Leerzustand der Prüfung (v1.85.0): null = nichts zu zeigen; { cfg } = kein markiertes Repertoire für cfg (Token oder
// Gast) bzw. cfg null = weder Token noch Gast. popup-repertoires.js zeichnet die Box; es hängt sich in repStateHooks ein
// (spätere Skripte dürfen hier nicht direkt gerufen werden, s. repaintHooks) und liest beim Laden den letzten Stand.
// Seit v1.88.6 zeigt das Popup ihn erst nach einem Klick auf „Prüfen" (repEmptyAsked): refreshStatus merkt den Zustand in
// repEmptyNeed, repEmptyState (das, was popup-repertoires.js zeichnet) bleibt bis zum Klick null.
let repEmptyState = null, repEmptyNeed = null, repEmptyAsked = false;
const repStateHooks = [];
function publishRepEmpty() {
  repEmptyState = repEmptyAsked ? repEmptyNeed : null;
  for (const h of repStateHooks) h();
}
function setRepEmpty(state) {
  repEmptyNeed = state;
  publishRepEmpty();
}

// Zuletzt gezeigte Liste — für das Neubeschriften nach einem Sprachwechsel.
let repItems = null;
// Repertoire-Liste (v1.88.5, Popup-Umbau): standardmäßig eingeklappt („▸ Repertoires · N" + Hinweis „K doppelt"),
// aufgeklappt gleiche Titel zusammengefasst (auch „Titel (2)") mit „×n", ohne Dateizahl; Zustand in rcRepOpen.
// Nichts wird gelöscht — der Link führt zur Repertoire-Seite von RookHub.
let repOpen = false, repBaseUrl = null;
if (chrome.storage && chrome.storage.local) {
  chrome.storage.local.get('rcRepOpen', (r) => { repOpen = !!(r && r.rcRepOpen); renderRepertoireList(repItems); });
}
function repGroups(items) {
  const groups = new Map();
  for (const it of items || []) {
    const name = String((it && it.name) || '').replace(/\s*\(\d+\)\s*$/, '').trim();
    const key = name.toLowerCase();
    const g = groups.get(key);
    if (g) g.count++;
    else groups.set(key, { name, count: 1 });
  }
  return [...groups.values()];
}

function renderRepertoireList(items) {
  repItems = (items && items.length) ? items : null;
  if (!items || items.length === 0) {
    REP_EL.style.display = 'none';
    return;
  }
  const groups = repGroups(items);
  const dupes = items.length - groups.length;
  const head = document.createElement('div');
  head.className = 'rep-head';
  const label = document.createElement('span');
  label.textContent = (repOpen ? '▾ ' : '▸ ') + t('popup.rep.title') + ' · ' + items.length;
  head.appendChild(label);
  if (dupes > 0) {
    const pill = document.createElement('span');
    pill.className = 'pill';
    pill.textContent = t('popup.rep.dupes', { count: dupes });
    head.appendChild(pill);
  }
  head.addEventListener('click', () => {
    repOpen = !repOpen;
    try { chrome.storage.local.set({ rcRepOpen: repOpen }); } catch (e) { /* nur für dieses Öffnen */ }
    renderRepertoireList(repItems);
  });
  const teile = [head];
  if (repOpen) {
    const ul = document.createElement('ul');
    for (const g of groups) {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'rep-name';
      name.textContent = g.name || t('popup.rep.unnamed');
      name.title = name.textContent;
      li.appendChild(name);
      if (g.count > 1) {
        const count = document.createElement('span');
        count.className = 'count';
        count.textContent = '×' + g.count;
        li.appendChild(count);
      }
      ul.appendChild(li);
    }
    teile.push(ul);
    if (dupes > 0 && repBaseUrl) {
      const a = document.createElement('a');
      a.href = '#';
      a.className = 'conn-hint';
      a.textContent = t('popup.rep.merge');
      a.addEventListener('click', (e) => { e.preventDefault(); chrome.tabs.create({ url: repBaseUrl + '/repertoire' }); });
      teile.push(a);
    }
  }
  REP_EL.replaceChildren(...teile);
  REP_EL.style.display = 'block';
}

// Seit v1.85.0 (RookHub ≥ 1.179.0, Gäste dürfen alles): ohne Token das Gastprofil derselben Instanz ({ url, token,
// guest: true }, readImportConfig) — für Repertoire-Liste und Sharebar. „Verbunden" bleibt der echte Token.
// Die RookHub-Config liegt in chrome.storage.local (Key `rookhubConfig`, geschrieben
// von Popup und Worker — seit v1.68.2 nie mehr aus dem Seiten-Panel). Das ist hier die
// EINZIGE Quelle: die IndexedDB `RepertoireCheckerDB` ist origin-scoped (chess.com/lichess)
// und im Popup-Origin (chrome-extension://…) leer. Bis v1.68.12 öffnete das Popup sie
// trotzdem und legte dabei nur eine leere DB im Extension-Origin an.
function readRookhubConfigFromStorage() {
  return new Promise((resolve) => {
    if (!chrome.storage || !chrome.storage.local) { resolve(null); return; }
    chrome.storage.local.get('rookhubConfig', (res) => {
      const c = res && res.rookhubConfig;
      if (c && c.url && c.token) { resolve(c); return; }
      const R = self.RepCheckRookhub;
      if (!R || typeof R.readImportConfig !== 'function') { resolve(null); return; }
      R.readImportConfig(chrome).then((g) => resolve(g && g.guest ? g : null), () => resolve(null));
    });
  });
}

// Statuszeile: Schlüssel + Parameter merken (nicht den fertigen Text), damit ein
// Sprachwechsel dieselbe Aussage ohne erneuten Netz-Roundtrip neu beschriften kann.
let statusPaint = { cls: 'status', key: 'popup.status.loading', params: null };
function setStatus(cls, key, params) {
  statusPaint = { cls, key, params: params || null };
  paintStatus();
}
function paintStatus() {
  STATUS_EL.className = statusPaint.cls;
  STATUS_TEXT.textContent = t(statusPaint.key, statusPaint.params);
}

// Rechte Seite der Statuszeile (v1.88.5): Gast → „Konto verbinden", verbunden → „Chessable-Token ✓" (nur wenn erfasst).
// Ohne Konto und Gast (erster Start) zeigt das Popup stattdessen die Karte „Loslegen – ohne Konto" (#start-card).
// Token des KONTOS ungültig (401, v1.89.0): Knopf „Erneuern" neben der Meldung (renewToken, popup-connection.js) und darunter
// der Stand des Erneuerns (renewNote). Gäste bekommen ihn nicht: ein Gast-Token lässt sich nicht über eine Anmeldung
// erneuern, dort bleibt „Konto verbinden". connBusy = eine Verbindung läuft gerade (beide Verbinden-Knöpfe gesperrt).
let statusMode = 'loading', chessableTokenDa = false;
let tokenInvalid = false, connBusy = false, renewNote = null;
const RENEW_STATE = document.getElementById('renew-state');
function paintStatusSide() {
  STATUS_SIDE.replaceChildren();
  if (statusMode === 'guest') {
    const a = document.createElement('a');
    a.href = '#';
    a.textContent = t('popup.guest.connect');
    a.addEventListener('click', (e) => { e.preventDefault(); if (typeof openRepConnect === 'function') openRepConnect(); });
    STATUS_SIDE.appendChild(a);
  } else if (statusMode === 'conn' && tokenInvalid) {
    const b = document.createElement('button');
    b.type = 'button';
    b.id = 'renew-token';
    b.className = 'renew';
    b.textContent = t('popup.conn.renew');
    b.title = t('popup.conn.renewHint');
    b.disabled = connBusy;
    b.addEventListener('click', () => { if (typeof renewToken === 'function') renewToken(); });
    STATUS_SIDE.appendChild(b);
  } else if (statusMode === 'conn' && chessableTokenDa) {
    STATUS_SIDE.textContent = t('popup.chessable.ok');
  }
  const note = statusMode === 'conn' && tokenInvalid ? renewNote : null;
  RENEW_STATE.textContent = note ? t(note.key, note.params) : '';
  RENEW_STATE.style.display = note ? 'block' : 'none';
  START_CARD.style.display = statusMode === 'none' ? 'block' : 'none';
  for (const n of document.querySelectorAll('.guest-note')) n.style.display = statusMode === 'guest' ? 'block' : 'none';
}
function setStatusMode(mode) { statusMode = mode; paintStatusSide(); }

document.getElementById('start-guest').addEventListener('click', async () => {
  if (typeof ensureImportAccess !== 'function') return;
  if (!(await ensureImportAccess())) return;
  await refreshStatus();
  if (typeof vdInit === 'function') vdInit();
});
document.getElementById('start-connect').addEventListener('click', () => { if (typeof openRepConnect === 'function') openRepConnect(); });

// Laufnummer: antwortet ein älterer Lauf (alter Token → 401) erst nach dem Erneuern, darf er den neuen Stand nicht überschreiben.
let statusRun = 0;
async function refreshStatus() {
  const lauf = ++statusRun;
  const config = await readRookhubConfigFromStorage();
  if (lauf !== statusRun) return;
  tokenInvalid = false;

  repBaseUrl = config && config.url ? String(config.url).replace(/\/+$/, '') : null;
  if (config && config.url && config.token) {
    setStatusMode(config.guest ? 'guest' : 'conn');
    // Gastprofil (v1.80.0): die Statuszeile lädt zum Verbinden ein (bleibt so, Wunsch des Users); die Repertoire-Liste
    // und der Leerzustand gelten seit v1.85.0 für Gäste genauso.
    if (config.guest) setStatus('status guest', 'popup.guest.status');
    else setStatus('status', 'popup.rookhub.loading');
    try {
      const items = await fetchRookhubRepertoires(config);
      if (lauf !== statusRun) return;
      if (items.length > 0) {
        if (!config.guest) setStatus('status loaded', 'popup.rookhub.connected', { count: items.length });
        renderRepertoireList(items);
        setRepEmpty(null);
      } else {
        if (!config.guest) setStatus('status empty', 'popup.rookhub.noOpenings');
        renderRepertoireList(null);
        setRepEmpty({ cfg: config });
      }
    } catch (e) {
      if (lauf !== statusRun) return;
      setStatus('status error', 'popup.rookhub.error', { error: e.message });
      // Nur 401 eines echten Kontos; Netz, 403 und 5xx sind mit einem neuen Token nicht behoben.
      if (e && e.tokenInvalid && !config.guest) { tokenInvalid = true; paintStatusSide(); }
      setRepEmpty(null);
    }
    return;
  }

  // Erster Start ohne Konto und ohne Gast (v1.88.5): graue Zeile + Karte „Loslegen – ohne Konto", kein Repertoire-Block.
  setStatus('status muted', 'popup.notSetUp');
  setStatusMode('none');
  renderRepertoireList(null);   // nach „Trennen" keine Liste des alten Kontos stehen lassen
  setRepEmpty(null);
}

refreshStatus();

// ─── Chessable-Token ───────────────────────────────────────────────────
// Der von chessable.com abgefangene Bearer-Token liegt in chrome.storage.local
// (origin-uebergreifend lesbar). Das Popup zeigt ihn nicht an (zu lang), sondern
// bietet nur einen Copy-Button fuer die Weitergabe an piratechess.
const CHESSABLE_BOX = document.getElementById('chessable-box');
const COPY_CHESSABLE = document.getElementById('copy-chessable');
const CHESSABLE_STATE = document.getElementById('chessable-state');

let chessablePaint = null;
function setChessableState(key, params) {
  chessablePaint = { key, params: params || null };
  paintChessableState();
}
function paintChessableState() {
  if (chessablePaint) CHESSABLE_STATE.textContent = t(chessablePaint.key, chessablePaint.params);
}

function refreshChessableToken() {
  if (!chrome.storage || !chrome.storage.local) return;
  chrome.storage.local.get('chessableToken', (res) => {
    const entry = res && res.chessableToken;
    chessableTokenDa = !!(entry && entry.token);
    paintStatusSide();
    if (!entry || !entry.token) {
      CHESSABLE_BOX.style.display = 'none';
      return;
    }
    CHESSABLE_BOX.style.display = 'block';
    COPY_CHESSABLE.disabled = false;
    const ago = Math.round((Date.now() - (entry.capturedAt || 0)) / 60000);
    if (ago <= 0) setChessableState('popup.chessable.justCaptured');
    else setChessableState('popup.chessable.capturedAgo', { min: ago });
  });
}

COPY_CHESSABLE.addEventListener('click', () => {
  chrome.storage.local.get('chessableToken', async (res) => {
    const entry = res && res.chessableToken;
    if (!entry || !entry.token) return;
    try {
      await navigator.clipboard.writeText(entry.token);
      setChessableState('popup.copied');
    } catch (e) {
      setChessableState('popup.copyFailed');
    }
  });
});

refreshChessableToken();

function showError(msg) {
  ERROR_EL.textContent = msg;
  ERROR_EL.style.display = 'block';
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

// Nachladen in Tabs, die schon vor Installation oder Update offen waren: genau die Dateien, die Chrome über das
// Manifest lädt (`content_scripts`, isolierte Welt), in derselben Reihenfolge — EINE Quelle statt Kopien. Bis
// v1.68.11 standen die Listen hier von Hand und fehlten lib/chesscom-moves.js (keine Züge beim Schicken) bzw.
// lib/i18n.js, lib/chessable-feedback.js und chessable-token.js (rohe Schlüssel, falsche Genauigkeit).
// Firefox liefert content_scripts[].js in getManifest() absolut ('moz-extension://<uuid>/content.js'), Chrome
// relativ; executeScript({ files }) nimmt in Firefox aber nur relative Pfade. Deshalb relativ vergleichen UND
// relativ zurückgeben (bis v1.68.14 griff der Vergleich in Firefox nie → nur content.js nachgeladen).
function manifestScripts(consumer) {
  const base = chrome.runtime.getURL('');
  const rel = (p) => (p.startsWith(base) ? p.slice(base.length) : p.replace(/^\//, ''));
  const eintrag = (chrome.runtime.getManifest().content_scripts || [])
    .find((cs) => (cs.world || 'ISOLATED') === 'ISOLATED' && (cs.js || []).map(rel).includes(consumer));
  return eintrag ? eintrag.js.map(rel) : [consumer];
}

async function ensureContentLoaded(tab) {
  const [precheck] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => !!window.__rdc_loaded,
  });
  if (!precheck || !precheck.result) {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: manifestScripts('content.js'),
    });
  }
}

// Triggert die angegebene Aktion im Content-Script. Laedt content.js samt Libs
// nur dann nach, wenn der Tab es noch nicht hat (ensureContentLoaded).
async function triggerInTab(action, opts) {
  const tab = await getActiveTab();
  if (!tab || !tab.url || !CHECK_TAB_RE.test(tab.url)) {
    showError(t('popup.needTab'));
    return;
  }
  try {
    await ensureContentLoaded(tab);
    // Aktion ausloesen.
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [action],
      func: (act) => {
        const api = window.__rdc_loaded;
        if (!api || typeof api[act] !== 'function') {
          console.warn('[RepertoireChecker] Kein Eintrag fuer Aktion:', act);
          return;
        }
        api[act]();
      },
    });
    if (!(opts && opts.keepOpen)) window.close();
  } catch (e) {
    showError(t('popup.error', { error: (e && e.message ? e.message : String(e)) }));
  }
}
