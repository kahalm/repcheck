// Content-Script (ISOLIERTE Welt) auf chessiverse.com: „Kurs holen" für das Popup (v1.76.0). Liest den Kurs der
// geöffneten Seite und schickt ihn als PGN an RookHub (POST /api/extension/course-import → Repertoire). Keine eigene
// Oberfläche auf der Seite; das Popup fragt den Zustand per {type:'rc-chessiverse', action:'state'|'fetch'} ab.
//
// Quellen in dieser Reihenfolge (Einzelheiten in lib/chessiverse-course.js):
//   1. Klartext-PGN aus der IndexedDB `chessiverse-course-content` der Seite — mit Kommentaren und Varianten. Gibt es
//      erst, wenn der Kurs einmal im Lesemodus geöffnet war.
//   2. Zugbaum des Explorer-Endpunkts (GET, mit dem Firebase-Anmeldetoken der Seite aus `firebaseLocalStorageDb`) —
//      nur Züge.
// Beide Datenbanken gehören der SEITE und werden nur gelesen: fehlt eine, wird sie nicht angelegt (Upgrade abgebrochen).
// Gegen chessiverse.com gehen höchstens drei GET-Abrufe je Klick (Kursliste für Name/UUID, Explorer) — nie etwas
// Schreibendes, und der verschleierte content-Endpunkt wird nicht angefasst.
(function () {
  'use strict';

  if (window.__repcheckChessiverse) return;
  window.__repcheckChessiverse = true;

  const Lib = self.RepCheckChessiverse;
  const ChessCtor = typeof Chess !== 'undefined' ? Chess : undefined;
  const API = 'https://api.chessiverse.com/api';
  const CONTENT_DB = 'chessiverse-course-content';
  const AUTH_DB = 'firebaseLocalStorageDb';
  const SOURCE_KEYS = { idb: 'cvImport.source.idb', explorer: 'cvImport.source.explorer' };

  let rcLang = 'en';
  function t(key, params) {
    const i18n = self.RepCheckI18n;
    if (!i18n || typeof i18n.translate !== 'function') return key;
    return i18n.translate(rcLang, key, params);
  }
  try {
    chrome.storage.local.get(['rcLang'], (r) => {
      const i18n = self.RepCheckI18n;
      rcLang = (i18n && typeof i18n.resolveLang === 'function') ? i18n.resolveLang(r && r.rcLang, navigator.languages) : 'en';
    });
  } catch (e) { /* bleibt en */ }

  // auth 'import' (v1.80.0): ohne Verbindung an das Gastprofil (rookhubGuest), sonst wie bisher mit dem echten Token.
  const Rookhub = self.RepCheckRookhub ? self.RepCheckRookhub.create({ t, chrome: typeof chrome !== 'undefined' ? chrome : undefined, auth: 'import' }) : null;

  // Zustand für das Popup. `status` ist fertiger Text in der Sprache des Augenblicks (wie bei chessable-activity.js).
  const S = { busy: false, status: '', ok: null, courseName: null, courseUuid: null, nameFor: null };

  // ---- Website-Speicher lesen, ohne etwas anzulegen ----
  async function dbExists(name) {
    try {
      if (typeof indexedDB.databases !== 'function') return true; // alter Browser: open() bricht das Anlegen ab
      return (await indexedDB.databases()).some((d) => d && d.name === name);
    } catch (e) { return true; }
  }

  function openExisting(name) {
    return new Promise((resolve) => {
      let req;
      try { req = indexedDB.open(name); } catch (e) { resolve(null); return; }
      // Neu anlegen hieße: die Datenbank der Seite gibt es nicht — dann nichts erzeugen.
      req.onupgradeneeded = () => { try { req.transaction.abort(); } catch (e) { /* egal */ } };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
  }

  async function readAll(dbName, store) {
    if (!(await dbExists(dbName))) return [];
    const db = await openExisting(dbName);
    if (!db) return [];
    try {
      if (!db.objectStoreNames.contains(store)) return [];
      return await new Promise((resolve) => {
        const req = db.transaction(store, 'readonly').objectStore(store).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([]);
      });
    } catch (e) { return []; } finally { try { db.close(); } catch (e) { /* egal */ } }
  }

  // Anmeldung der Seite (Firebase): uid + ID-Token. Abgelaufen → null (die Seite erneuert ihn selbst, solange sie offen ist).
  async function readAuth() {
    const rows = await readAll(AUTH_DB, 'firebaseLocalStorage');
    const row = rows.find((r) => r && String(r.fbase_key || '').startsWith('firebase:authUser:'));
    const v = row && row.value;
    const tm = v && v.stsTokenManager;
    if (!v || !v.uid || !tm || !tm.accessToken) return null;
    if (tm.expirationTime && Number(tm.expirationTime) < Date.now() + 30000) return null;
    return { uid: v.uid, token: tm.accessToken };
  }

  async function apiGet(auth, path) {
    const res = await fetch(API + path, { headers: { Authorization: 'Bearer ' + auth.token, Accept: 'application/json' }, credentials: 'omit' });
    if (!res.ok) { const err = new Error('chessiverse HTTP ' + res.status); err.status = res.status; throw err; }
    const j = await res.json();
    return (j && typeof j === 'object' && 'data' in j) ? j.data : j;
  }

  // Titel + UUID aus der eigenen Kursliste (ein GET). Fehlt der Kurs dort, bleibt es beim shortName.
  async function courseMeta(auth, shortName) {
    try {
      const list = await apiGet(auth, '/users/' + encodeURIComponent(auth.uid) + '/courses/explorer-courses');
      const arr = Array.isArray(list) ? list : (list && (list.courses || list.items)) || [];
      const c = arr.find((x) => x && x.shortName === shortName);
      return c ? { title: c.title || null, uuid: c.courseId || c.id || null } : null;
    } catch (e) { return null; }
  }

  function currentCourse() { return Lib ? Lib.courseFromPath(location.pathname) : null; }

  // Titel + UUID des Kurses, höchstens ein Abruf je Klick. Nur aus fetchCourse(): vor dem Klick auf „Kurs holen" liest RepCheck
  // weder die Anmeldung der Seite noch die Kursliste (PRIVACY.md) — bis dahin zeigt das Popup die Kennung aus der Adresse.
  async function ensureName(shortName, auth) {
    if (S.nameFor !== shortName) { S.nameFor = shortName; S.courseName = null; S.courseUuid = null; }
    if (!auth || (S.courseName && S.courseUuid)) return;
    const meta = await courseMeta(auth, shortName);
    if (meta) { S.courseName = meta.title; S.courseUuid = meta.uuid; }
  }

  // Stand des Kurses in RookHub ('' = noch keiner; eine ältere Instanz ohne die Abfrage zählt ebenso).
  async function gespeichert(shortName) {
    try { return await Rookhub.storedCoursePgn('chessiverse', shortName); }
    catch (e) { if (e && e.status === 404) return ''; throw e; }
  }

  async function fetchCourse() {
    const shortName = currentCourse();
    if (!shortName || S.busy) return;
    S.busy = true; S.ok = null; S.status = t('cvImport.reading');
    try {
      let kapitelPgn = '', source = 'idb', titles = [], pack = null, missing = 0, total = 0, skipped = 0;
      const entries = await readAll(CONTENT_DB, 'content');
      const picked = Lib.pickChapters(entries, shortName);
      const auth = await readAuth();
      await ensureName(shortName, auth);
      if (picked && picked.chapters.length) {
        kapitelPgn = Lib.joinChapters(picked.chapters);
        titles = picked.titles || [];
        pack = picked.packId || null;
        missing = picked.missing; total = picked.total;
        if (!S.courseUuid) S.courseUuid = picked.courseUuid;
      } else {
        if (!auth) throw Object.assign(new Error(t('cvImport.err.login')), { shown: true });
        const uuid = S.courseUuid;
        if (!uuid) throw Object.assign(new Error(t('cvImport.err.noData')), { shown: true });
        const data = await apiGet(auth, '/users/' + encodeURIComponent(auth.uid) + '/courses/' + encodeURIComponent(uuid) + '/explorer?library=main');
        if (!S.courseName && data && data.title) S.courseName = data.title;
        const res = Lib.explorerToPgn(data, ChessCtor, { site: location.origin + '/courses/' + shortName, courseName: S.courseName });
        if (!res.pgn || !res.moves) throw Object.assign(new Error(t('cvImport.err.noData')), { shown: true });
        kapitelPgn = res.pgn; source = 'explorer'; skipped = res.skipped;
      }
      const name = S.courseName || Lib.pgnHeader(kapitelPgn, 'StudyName') || shortName;
      // Eine Partie je Linie (wie Chessable-Repertoires), dahinter die Musterpartien als eigenes Kapitel.
      const site = location.origin + '/courses/' + shortName;
      const lines = Lib.chaptersToLines(kapitelPgn, { Chess: ChessCtor, courseName: name, site, titles });
      if (!lines.lines) throw Object.assign(new Error(t('cvImport.err.noData')), { shown: true });
      const models = Lib.modelGamesToPgn(Lib.pickModelGames(entries, shortName, pack),
        { Chess: ChessCtor, courseName: name, round: lines.chapters + 1 });
      const pgn = lines.pgn + (models.games ? '\n' + models.pgn : '');
      skipped += lines.skipped;
      S.status = t('cvImport.sending');
      if (!Rookhub) throw new Error(t('err.libMissing'));
      // Der Import ersetzt den Kurs ganz. Hat dieser Browser womöglich weniger als RookHub, erst vergleichen.
      if ((missing !== 0 || source === 'explorer' || !models.games)
        && Lib.losesContent(await gespeichert(shortName), { pgn, missing, comments: source === 'idb' })) {
        throw Object.assign(new Error(t('cvImport.err.fuller')), { shown: true });
      }
      // Große Kurse in Teilen (v1.84.0, lib/rookhub-client.js courseImport).
      const body = { source: 'chessiverse', courseId: shortName, courseName: name, pgn };
      const r = await (Rookhub.courseImport
      ? Rookhub.courseImport(body, { onProgress: ({ part, parts }) => { S.status = t('import.sendingPart', { part, parts }); } })
      : Rookhub.request('/api/extension/course-import', { method: 'POST', body: body }));
      const params = { name: (r && r.name) || name, count: lines.lines, source: t(SOURCE_KEYS[source]) };
      const done = r && r.created ? 'cvImport.doneCreated' : (r && r.unchanged ? 'cvImport.doneUnchanged' : 'cvImport.doneReplaced');
      S.status = t(done, params) + (models.games && !(r && r.unchanged) ? ' ' + t('cvImport.models', { count: models.games }) : '')
        + (missing ? ' ' + t('cvImport.incomplete', { have: total - missing, total }) : '')
        + (skipped ? ' ' + t('cvImport.skipped', { count: skipped }) : '');
      S.ok = true;
      try { chrome.storage.local.set({ rcCourseFetched: true }); } catch (e) { /* nur Einführung */ }
    } catch (e) {
      S.ok = false;
      S.status = e && e.shown ? e.message : t('cvImport.err.failed', { error: (e && e.message) || String(e) });
    } finally {
      S.busy = false;
    }
  }

  function state() {
    const shortName = currentCourse();
    return { onCourse: !!shortName, courseId: shortName, courseName: shortName && S.nameFor === shortName ? S.courseName : null, busy: S.busy, status: S.status, ok: S.ok };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'rc-chessiverse') return false;
    if (msg.action === 'fetch') { fetchCourse(); sendResponse(state()); return false; }
    if (msg.action === 'state') { sendResponse(state()); return false; }
    return false;
  });
})();
