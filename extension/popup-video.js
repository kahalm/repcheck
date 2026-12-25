// Popup: „Videos sichern" (v1.87.0, nur sichtbar, wenn die verbundene RookHub-Instanz die Video-Endpunkte hat). Seit v1.88.5
// (Popup-Umbau) die EINZIGE Oberfläche dafür — die schwebende Leiste auf Chessable/Chessly ist entfallen. Zeigt den Stand des
// Hintergrunds aus chrome.storage.local „rcVideoArchiv" als Karte (Titel, Balken, „11 % · 176 MB · 1080p" / „noch ~1:27 h",
// Pause + Abbrechen), darunter die Live-Zeile „Warteschlange: N · gesichert: M" und „Meine Videos ↗", und steuert ihn
// ({type:'rc-video'}: pause/resume/cancel/cancelAll/retry/clearList). Die Knöpfe „Dieses Kapitel"/„Ganzer Kurs" gehen an das
// Skript im Kurs-Tab (video-archiv-page.js, {type:'rc-video-page'}), das die Videos sucht. Klassisches Skript im Popup-Scope.

const VD_BOX = document.getElementById('video-box');
const VD_HINT = document.getElementById('vd-hint');
const VD_ONE = document.getElementById('vd-one');
const VD_ALL = document.getElementById('vd-all');
const VD_CARD = document.getElementById('vd-card');
const VD_TITLE = document.getElementById('vd-title');
const VD_BAR = document.getElementById('vd-bar-fill');
const VD_PROG = document.getElementById('vd-prog');
const VD_ETA = document.getElementById('vd-eta');
const VD_INFO = document.getElementById('vd-info');
const VD_MINI = document.getElementById('vd-mini');
const VD_QUEUE = document.getElementById('vd-queue');
let vdQueueOpen = false;   // ▸/▾ Warteschlange (v1.88.8), gemerkt in rcVdQueueOpen
try { chrome.storage.local.get('rcVdQueueOpen', (r) => { vdQueueOpen = !!(r && r.rcVdQueueOpen); vdRender(); }); } catch (e) { /* zu */ }
const VD_PAUSE = document.getElementById('vd-pause');
const VD_CANCEL = document.getElementById('vd-cancel');
const VD_LIVE = document.getElementById('vd-live');
const VD_MINE = document.getElementById('vd-mine');
const VD_EXTRA = document.getElementById('vd-extra');
const VD_RESUME = document.getElementById('vd-resume');
const VD_CANCELALL = document.getElementById('vd-cancelall');
const VD_RETRY = document.getElementById('vd-retry');
const VD_CLEAR = document.getElementById('vd-clear');
const VD_LIST = document.getElementById('vd-list');             // gespeicherte Video-Liste des Kurses (1.92.0)
const VD_LIST_INFO = document.getElementById('vd-list-info');
const VD_FRESH = document.getElementById('vd-fresh');
const VD_SPEED = document.getElementById('vd-speed');           // Abruftempo (1.93.0)
const VD_TEMPO = self.RepCheckVideoPacing;
let vdSpeedLang = null;
const VD_KEY = 'rcVideoArchiv';
const VD_PHASEN = { start: 'video.phase.start', config: 'video.phase.config', subtitles: 'video.phase.subtitles', download: 'video.phase.download', claim: 'video.phase.claim', processing: 'video.phase.processing' };
const VD_STOPP = { auth: 'video.err.auth', not_connected: 'video.err.not_connected' };
let vdAvailable = false;              // verbundene RookHub-Instanz (Konto oder Gast) hat die Video-Endpunkte (Hintergrund: action 'available')
let vdNeedsGuest = false;             // weder Token noch Gast: Box auf Kursseiten trotzdem zeigen, Klick legt nach Zustimmung einen Gast an (v1.87.1)
let vdErneutFehler = null;            // „erneut“ ging nicht (Text) — die Einträge stehen dann noch in der Fehlerliste
let vdTabId = null, vdPage = null, vdState = null, vdBoxFuerTab = false, vdMineUrl = null;

function vdWorker(action, extra) {
  return new Promise((resolve) => {
    try { chrome.runtime.sendMessage(Object.assign({ type: 'rc-video', action }, extra || {}), (r) => { void chrome.runtime.lastError; resolve(r || null); }); }
    catch (e) { resolve(null); }
  });
}

function vdToPage(action) {
  return new Promise((resolve) => {
    if (vdTabId == null) { resolve(null); return; }
    try { chrome.tabs.sendMessage(vdTabId, { type: 'rc-video-page', action }, (r) => { void chrome.runtime.lastError; resolve(r || null); }); }
    catch (e) { resolve(null); }
  });
}

/** Vimeo kennt die Nummer nicht mehr (1.92.0): eigener Hinweis, kein „erneut". */
const vdWeg = (e) => !!e && e.code === 'video_gone';
function vdFehlerText(e) { return vdWeg(e) ? t('video.err.video_gone') : (e.error || ''); }

/** Anbieter zur Host-Angabe des Pausier-Schutzes (Markennamen unübersetzt). */
function vdAnbieter(host) {
  const h = String(host || '');
  if (/vimeo/.test(h) || /akamaized/.test(h)) return 'Vimeo';
  if (/chessable/.test(h)) return 'Chessable';
  if (/chessly/.test(h)) return 'Chessly';
  return h || '?';
}
/** „403" bzw. „HTML"/„Captcha"/„Login" für die Pausier-Meldung. */
function vdGrund(b) {
  if (b && b.status && (b.status < 200 || b.status >= 300) && b.reason === 'http') return String(b.status);
  const namen = { html: 'HTML', challenge: 'Captcha/Cloudflare', login: 'Login', json: 'JSON', format: 'Format', empty: '∅', content_type: 'Content-Type' };
  return (b && (namen[b.reason] || b.reason)) || '?';
}

/** Gesamtzeit (v1.88.8): Restzeit des laufenden Videos + Summe der bekannten Dauern; „ca. 5 h 40 min (+ 3 ohne Angabe)". */
function vdDauer(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return h ? t('video.durHM', { h, m }) : t('video.durM', { m: Math.max(1, m) });
}
const vdTempo = () => VD_TEMPO.normalizeSpeed(vdState && vdState.speed);
function vdGesamt(cur, q) {
  let sek = 0, ohne = 0;
  const tempo = vdTempo();
  if (cur) {
    const rest = cur.etaSec != null ? Number(cur.etaSec) : ((Number(cur.totalSec || (cur.item && cur.item.durationSec)) || 0) - (Number(cur.loadedSec) || 0)) / tempo;
    if (rest > 0) sek += rest; else if (!(cur.totalSec || (cur.item && cur.item.durationSec))) ohne++;
  }
  for (const it of q) { const d = Number(it && it.durationSec); if (d > 0) sek += d / tempo; else ohne++; }
  return { sek, ohne };
}
function vdLiveText(cur, q, fertig) {
  let s = t('video.liveQueue', { count: q.length });
  const g = vdGesamt(cur, q);
  if (g.sek > 0) s += ' · ' + t('video.liveTotal', { total: vdDauer(g.sek) }) + (g.ohne ? ' ' + t('video.liveUnknown', { count: g.ohne }) : '');
  else if (g.ohne && q.length) s += ' · ' + t('video.liveAllUnknown');
  return s + ' · ' + t('video.liveDone', { done: fertig.length });
}
const vdKeyOf = (it) => String(it && it.source) + ':' + String(it && it.vimeoId);
function vdTitel(it) { return [it.courseTitle, it.chapterTitle, it.lessonTitle || it.title].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(' · ') || ('Vimeo ' + it.vimeoId); }
function vdKnopf(text, titel, fn) {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = text; b.title = titel; b.setAttribute('aria-label', titel);
  b.addEventListener('click', fn);
  return b;
}
// Ausgeklappte Liste: eingereihte Videos in Reihenfolge (✕ entfernen, ↑ als Nächstes), darunter Fehlgeschlagene (erneut).
function vdQueueRender(q, fehler) {
  const zeigen = vdQueueOpen && (q.length || fehler.length);
  VD_QUEUE.style.display = zeigen ? 'block' : 'none';
  if (!zeigen) { VD_QUEUE.replaceChildren(); return; }
  const zeilen = [];
  q.forEach((it, i) => {
    const z = document.createElement('div'); z.className = 'vd-q';
    const ti = document.createElement('span'); ti.className = 'vd-q-title'; ti.textContent = vdTitel(it); ti.title = ti.textContent;
    const me = document.createElement('span'); me.className = 'vd-q-meta';
    me.textContent = (it.source === 'chessable' ? 'Chessable' : 'Chessly') + (Number(it.durationSec) > 0 ? ' · ' + vdKurz(it.durationSec).replace(/^~/, '') : '');
    z.append(ti, me);
    if (i > 0) z.appendChild(vdKnopf('↑', t('video.q.first'), async () => { vdState = await vdWorker('moveFirst', { key: vdKeyOf(it) }); vdRender(); }));
    z.appendChild(vdKnopf('✕', t('video.q.remove'), async () => { vdState = await vdWorker('remove', { key: vdKeyOf(it) }); vdRender(); }));
    zeilen.push(z);
  });
  if (fehler.length) {
    const h = document.createElement('div'); h.className = 'vd-q-head'; h.textContent = t('video.q.failed', { count: fehler.length });
    zeilen.push(h);
    for (const e of fehler.slice().reverse()) {
      const z = document.createElement('div'); z.className = 'vd-q err';
      const ti = document.createElement('span'); ti.className = 'vd-q-title'; ti.textContent = (e.item ? vdTitel(e.item) : (e.title || e.vimeoId)); ti.title = ti.textContent + ' — ' + vdFehlerText(e);
      z.appendChild(ti);
      if (e.item && !vdWeg(e)) z.appendChild(vdKnopf(t('video.q.retry'), t('video.q.retry'), () => vdErneut('retryOne', { key: vdKeyOf(e.item) })));
      zeilen.push(z);
    }
  }
  VD_QUEUE.replaceChildren(...zeilen);
}
// Fehlgeschlagene erneut einreihen; geht das nicht, steht der Grund in der Box, bis der nächste Versuch klappt.
async function vdErneut(action, extra) {
  const r = await vdWorker(action, extra);
  vdErneutFehler = !r ? t('video.err.worker') : r.error ? String(r.error) : null;
  vdState = await vdWorker('state');
  vdRender();
}
function vdQueueToggle() {
  vdQueueOpen = !vdQueueOpen;
  try { chrome.storage.local.set({ rcVdQueueOpen: vdQueueOpen }); } catch (e) { /* nur jetzt */ }
  vdRender();
}

/** Restzeit kurz: „~1:27 h" bzw. „~12 min". */
function vdKurz(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? h + ':' + (m < 10 ? '0' : '') + m + ' h' : Math.max(1, m) + ' min';
}

const vdZeig = (el, an) => { el.style.display = an ? '' : 'none'; };

function vdRender() {
  const st = vdState;
  const S = self.RepCheckVideoStatus;
  const q = (st && st.queue) || [], fertig = (st && st.done) || [], fehler = (st && st.errors) || [];
  const cur = st && st.current && st.current.item ? st.current : null;
  const aktiv = !!(cur || q.length || fehler.length || fertig.length);
  // Seit v1.88.6 nur auf chessly.com/old.chessly.com/chessable.com; anderswo höchstens eine Zeile, solange im Hintergrund
  // etwas läuft oder wartet.
  if (!vdBoxFuerTab) {
    VD_BOX.style.display = 'none';
    const offen = (cur ? 1 : 0) + q.length;
    VD_MINI.textContent = vdAvailable && offen ? t(st.running ? 'video.mini' : 'video.miniPaused', { count: offen }) : '';
    vdZeig(VD_MINI, !!VD_MINI.textContent);
    return;
  }
  vdZeig(VD_MINI, false);
  if (!(vdAvailable || vdNeedsGuest)) { VD_BOX.style.display = 'none'; return; }
  VD_BOX.style.display = 'block';
  const chessable = vdPage && vdPage.site === 'chessable';
  VD_ONE.textContent = t(chessable ? 'video.btnChapter' : 'video.btnLesson');
  VD_ONE.title = t(chessable ? 'video.saveChapter' : 'video.saveOne');
  VD_ALL.textContent = t('video.btnCourse');
  VD_ALL.title = t('video.saveAll');
  VD_ONE.disabled = !vdPage || !vdPage.onCourse || !vdPage.single || !!vdPage.busy;
  VD_ALL.disabled = !vdPage || !vdPage.onCourse || !!vdPage.busy;
  let hint = vdPage ? (vdPage.onCourse ? (vdPage.message || '') : t('video.popup.notOnCourse')) : t('video.popup.reload');
  if (!vdAvailable && vdNeedsGuest && vdPage && vdPage.onCourse && !vdPage.message) hint = t('video.popup.guest');
  VD_HINT.textContent = hint;
  vdZeig(VD_HINT, !!hint);
  VD_HINT.style.color = vdPage && vdPage.message && vdPage.ok === false ? '#b71c1c' : '#7a8a9a';

  // Der Stand kommt beim Laden jede Sekunde neu: Auswahl nur anfassen, wenn sich etwas ändert, sonst klappt sie wieder zu.
  if (vdSpeedLang !== rcLang) VD_SPEED.replaceChildren(...VD_TEMPO.SPEEDS.map((s) => { const o = document.createElement('option'); o.value = String(s); o.textContent = s.toLocaleString(rcLang) + '×'; return o; }));
  if (vdSpeedLang !== rcLang || VD_SPEED.value !== String(vdTempo())) VD_SPEED.value = String(vdTempo());
  vdSpeedLang = rcLang;
  VD_SPEED.title = t('video.etaInfo');

  const liste = vdPage && vdPage.onCourse && vdPage.list;
  vdZeig(VD_LIST, !!liste);
  if (liste) {
    VD_LIST_INFO.textContent = t(liste.complete ? 'video.list' : 'video.listPartial', { count: liste.count, date: liste.date });
    VD_FRESH.disabled = !!vdPage.busy;
  }

  // Karte: laufendes (oder angehaltenes) Video
  vdZeig(VD_CARD, !!cur);
  if (cur) {
    const it = cur.item;
    VD_TITLE.textContent = it.title || it.lessonTitle || it.chapterTitle || ('Vimeo ' + it.vimeoId);
    VD_TITLE.title = VD_TITLE.textContent;
    const pct = S ? S.prozent(cur) : 0;
    VD_BAR.style.width = pct + '%';
    let prog = cur.phase === 'download' && cur.totalSec
      ? t('video.cardProgress', { percent: pct, mb: Math.round((Number(cur.bytesSent) || 0) / 1048576), height: cur.height || '?' })
      : t(VD_PHASEN[cur.phase] || VD_PHASEN.start);
    if (!st.running) prog += ' · ' + t('video.paused');
    VD_PROG.textContent = prog;
    VD_ETA.textContent = st.running && cur.phase === 'download' && cur.etaSec != null ? t('video.cardEta', { eta: vdKurz(cur.etaSec) }) : '';
    // (i) hinter der Restzeit (v1.88.6, ersetzt die frühere Fußzeile): warum es so lange dauert — Tooltip, per Tastatur erreichbar.
    VD_INFO.title = t('video.etaInfo');
    VD_INFO.setAttribute('aria-label', VD_INFO.title);
    vdZeig(VD_INFO, !!VD_ETA.textContent);
    vdZeig(VD_PAUSE, !!st.running);
  }
  VD_LIVE.textContent = aktiv ? (q.length || fehler.length ? (vdQueueOpen ? '▾ ' : '▸ ') : '') + vdLiveText(cur, q, fertig) : t('video.none');
  VD_LIVE.setAttribute('aria-expanded', vdQueueOpen ? 'true' : 'false');
  vdQueueRender(q, fehler);
  vdZeig(VD_MINE, !!vdMineUrl);

  const extra = [];
  // Pausier-Schutz (v1.88.6): deutlich als Warnkasten, mit Anbieter und Status; bei 429 Fortsetzen erst ab Retry-After.
  const gesperrt = !!(st && (st.stopReason === 'provider_blocked' || st.stopReason === 'provider_streak'));
  const wartenBis = st && st.stopReason === 'provider_blocked' && st.block && st.block.resumeAfter && st.block.resumeAfter > Date.now() ? st.block.resumeAfter : null;
  if (st && st.stopReason === 'provider_blocked') {
    const b = st.block || {};
    extra.push(t('video.err.provider_blocked', { provider: vdAnbieter(b.host), status: vdGrund(b) }));
    if (wartenBis) extra.push(t('video.err.resumeAfter', { time: new Date(wartenBis).toLocaleTimeString(rcLang, { hour: '2-digit', minute: '2-digit' }) }));
  } else if (st && st.stopReason === 'provider_streak') extra.push(t('video.err.provider_streak'));
  else if (st && VD_STOPP[st.stopReason]) extra.push(t(VD_STOPP[st.stopReason]));
  if (st && st.speedReset) extra.push(t('video.speedReset'));
  const geteilt = fertig.filter((d) => d && d.claimed);
  if (geteilt.length) { const l = geteilt[geteilt.length - 1]; extra.push(t('video.claimed', { count: geteilt.length, title: l.title || l.vimeoId })); }
  if (fehler.length) { const l = fehler[fehler.length - 1]; extra.push(t('video.errors', { count: fehler.length, title: l.title || l.vimeoId, error: vdFehlerText(l) })); }
  if (vdErneutFehler) extra.push(t('video.err.failed', { error: vdErneutFehler }));
  VD_EXTRA.textContent = extra.join('\n');
  VD_EXTRA.className = gesperrt ? 'ci-alert' : 'small-note';
  vdZeig(VD_EXTRA, extra.length > 0);
  VD_RESUME.disabled = !!wartenBis;

  vdZeig(VD_RESUME, !!(st && !st.running && (cur || q.length)));
  vdZeig(VD_CANCELALL, q.length > 0);
  vdZeig(VD_RETRY, fehler.some((e) => !vdWeg(e)));
  vdZeig(VD_CLEAR, fehler.length > 0 || fertig.length > 0);
}
repaintHooks.push(() => vdRender());

async function vdInit() {
  const av = await vdWorker('available');
  vdAvailable = !!(av && av.available);
  vdNeedsGuest = !vdAvailable && !!av && av.reason === 'not_connected';
  try {   // „Meine Videos" nur mit echtem Konto (die Seite in RookHub braucht eine Anmeldung)
    const cfg = await readRookhubConfigFromStorage();
    vdMineUrl = cfg && cfg.url && cfg.token && !cfg.guest ? String(cfg.url).replace(/\/+$/, '') + '/my-videos' : null;
  } catch (e) { vdMineUrl = null; }
  if (!vdAvailable && !vdNeedsGuest) { vdRender(); return; }
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (tab && /^https:\/\/(www\.|old\.)?(chessly|chessable)\.com\//.test(tab.url || '')) {
      vdTabId = tab.id;
      vdBoxFuerTab = true;
      vdPage = await vdToPage('info');
    }
  } catch (e) { /* ohne Tab */ }
  vdState = await vdWorker('state');
  vdRender();
}

// Ohne Konto und ohne Gast: dieselbe Einmal-Zustimmung wie bei „Kurs holen" (ensureImportAccess, popup-guest.js), dann
// die Fähigkeit neu abfragen; erst wenn die Instanz die Video-Endpunkte hat, geht der Klick an die Seite.
async function vdKlick(action) {
  if (!vdAvailable) {
    if (!vdNeedsGuest) return;
    if (!(await ensureImportAccess())) return;
    const av = await vdWorker('available', { force: true });
    vdAvailable = !!(av && av.available);
    vdNeedsGuest = false;
    if (typeof refreshStatus === 'function') refreshStatus();
    if (!vdAvailable) { vdRender(); VD_HINT.textContent = t('video.popup.unavailable'); vdZeig(VD_HINT, true); return; }
  }
  await vdToPage(action);
  setTimeout(async () => { vdPage = await vdToPage('info'); vdRender(); }, 800);
}

VD_ONE.addEventListener('click', () => vdKlick('saveOne'));
VD_ALL.addEventListener('click', () => vdKlick('saveAll'));
VD_FRESH.addEventListener('click', () => vdKlick('readAgain'));
VD_PAUSE.addEventListener('click', async () => { vdState = await vdWorker('pause'); vdRender(); });
// Abbrechen stoppt seit v1.88.6 auch ein noch laufendes Einlesen des Kurses auf der Seite („Ganzer Kurs" reiht schon beim Lesen ein).
VD_CANCEL.addEventListener('click', async () => { vdToPage('stop'); vdState = await vdWorker('cancel'); vdRender(); });
// „Warteschlange leeren" (v1.88.8): nur die wartenden Videos; das laufende hat sein eigenes „Abbrechen".
VD_CANCELALL.addEventListener('click', async () => { vdToPage('stop'); vdState = await vdWorker('clearQueue'); vdRender(); });
VD_LIVE.addEventListener('click', vdQueueToggle);
VD_LIVE.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { if (e.preventDefault) e.preventDefault(); vdQueueToggle(); } });
VD_SPEED.addEventListener('change', async () => { vdState = await vdWorker('setSpeed', { speed: Number(VD_SPEED.value) }); vdRender(); });
VD_RETRY.addEventListener('click', () => vdErneut('retry'));
VD_CLEAR.addEventListener('click', async () => { vdState = await vdWorker('clearList'); vdRender(); });
VD_RESUME.addEventListener('click', async () => { vdState = await vdWorker('resume'); vdRender(); });
VD_MINE.addEventListener('click', (e) => { e.preventDefault(); if (vdMineUrl) chrome.tabs.create({ url: vdMineUrl }); });
try {
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch[VD_KEY]) { vdState = ch[VD_KEY].newValue; vdRender(); }
  });
} catch (e) { /* ohne Live-Stand */ }
setInterval(async () => { if ((vdAvailable || vdNeedsGuest) && vdTabId != null) { const p = await vdToPage('info'); if (p) { vdPage = p; vdRender(); } } }, 2000);
vdInit();
