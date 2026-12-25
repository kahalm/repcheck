'use strict';

// ♟-Prüfung: ein Fehlschlag ist am Knopf zu sehen (Review 2026-09-29, S1-015). Bis v1.68.7 meldete
// runCheck jeden Fehler über showBanner — seit v1.14.0 ein No-op. Ein widerrufener Token (401), kein
// Repertoire oder keine Züge endeten also stumm, nur console.warn. Jetzt zeigt der ♟-Knopf ✗ und den
// übersetzten Grund im title und nach 3 s wieder ♟ (wie 💾).
//
// Getestet wird der AUSGELIEFERTE Code: der Prüf-Block und rookhubAnalyzeGame werden per Anker aus
// extension/content.js ausgeschnitten und mit Stubs ausgeführt (Technik wie test/uebersicht-knopf.test.js).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { rcTranslate } = require('../extension/lib/i18n.js');

const ROOT = path.join(__dirname, '..');
// Seit der Zerlegung Z37 steht rookhubAnalyzeGame in content/rookhub-api.js — finde() sucht in allen Laufzeitdateien.
const { finde } = require('./helpers/quelle.js');

const PRUEF_BLOCK = finde('// ─── Main Check Logic', '// ─── Lazy bootstrap');
// Seit v1.85.0 laufen die Aufrufe über authed()/httpError() (lib/rookhub-client.js sendAuthed: Token ODER Gast).
const ANALYZE = finde('// Anfrage mit Token ODER Gast', '// Schickt die SAN-Zugliste');
const Rookhub = require('../extension/lib/rookhub-client.js');

const t = (key, params) => rcTranslate('de', key, params);

function aufbau({ moves = ['e4', 'c5'], cfg = { url: 'https://rookhub.example/', token: 'rkh_x' },
  antwort = { status: 401, ok: false }, lokal = null, spieler = null } = {}) {
  const knopf = { id: 'repcheck-floating', textContent: '♟', title: t('tools.check') };
  const ruf = { markiert: [], timer: [], proxy: [], karte: 0, karteWeg: 0, spieler: 0 };
  const stubs = {
    t,
    document: { getElementById: (id) => (id === 'repcheck-floating' ? knopf : null) },
    injectFloatingButton: () => {},
    isReviewPage: () => true,
    getGameMoves: () => (typeof moves === 'function' ? moves() : moves),
    lastGameMovesKey: '',
    loadRookhubConfig: async () => cfg,
    getGamePlayers: async () => { ruf.spieler++; return typeof spieler === 'function' ? spieler() : spieler; },
    rookhubProxy: async (req) => { ruf.proxy.push(req); return typeof antwort === 'function' ? antwort(req) : antwort; },
    self: { RepCheckRookhub: Rookhub },
    chrome: { storage: { local: { get: (k, cb) => cb({}), set: (o, cb) => cb && cb(), remove: (k, cb) => cb && cb() } } },
    showNoRepertoireCard: () => { ruf.karte++; },
    hideNoRepertoireCard: () => { ruf.karteWeg++; },
    repertoirePositions: lokal,
    analyzeGame: () => ({ deviation: 1, gaps: [] }),
    highlightDeviation: (...args) => { ruf.markiert.push(args); },
    syncChessableButton: () => {},
    syncSaveButton: () => {},
    fenBeforeMove: () => 'fen',
    lastDeviationFen: null,
    console: { warn: () => {}, log: () => {} },
    setTimeout: (fn, ms) => { ruf.timer.push({ fn, ms }); return ruf.timer.length; },
    clearTimeout: () => {},
  };
  const namen = Object.keys(stubs);
  const fn = new Function(...namen, ANALYZE + '\n' + PRUEF_BLOCK + '\nreturn { runCheck };');
  return { api: fn(...namen.map(k => stubs[k])), knopf, ruf };
}

test('401 ohne lokales Repertoire: ✗ und „Token ungültig" am ♟-Knopf, nach 3 s wieder ♟', async () => {
  const { api, knopf, ruf } = aufbau();
  await api.runCheck();

  assert.strictEqual(ruf.proxy.length, 1, 'RookHub wurde gefragt');
  assert.strictEqual(knopf.textContent, '✗');
  assert.strictEqual(knopf.title, t('status.error', { error: t('err.tokenInvalid') }));
  assert.match(knopf.title, /Token ungültig/);
  assert.deepStrictEqual(ruf.markiert, [], 'keine Markierung ohne Ergebnis');

  assert.strictEqual(ruf.timer.length, 1);
  assert.strictEqual(ruf.timer[0].ms, 3000);
  ruf.timer[0].fn();
  assert.strictEqual(knopf.textContent, '♟');
  assert.strictEqual(knopf.title, t('tools.check'));
});

test('RookHub nicht erreichbar (502): der Grund steht am Knopf', async () => {
  const { api, knopf } = aufbau({ antwort: { status: 502, ok: false, error: 'Bad Gateway' } });
  await api.runCheck();
  assert.strictEqual(knopf.textContent, '✗');
  assert.strictEqual(knopf.title, t('status.error', { error: 'Bad Gateway' }));
});

test('keine Züge: ✗ mit „Keine Züge gefunden", ohne RookHub zu fragen', async () => {
  const { api, knopf, ruf } = aufbau({ moves: [] });
  await api.runCheck();
  assert.strictEqual(knopf.textContent, '✗');
  assert.strictEqual(knopf.title, t('check.noMoves'));
  assert.strictEqual(ruf.proxy.length, 0);
});

test('weder RookHub noch lokales Repertoire: ✗ mit dem Einrichtungs-Hinweis (ohne das entfernte ⚙)', async () => {
  const { api, knopf } = aufbau({ cfg: null });
  await api.runCheck();
  assert.strictEqual(knopf.textContent, '✗');
  assert.strictEqual(knopf.title, t('check.noRepertoire'));
  for (const lang of ['en', 'de', 'hr']) {
    assert.ok(!rcTranslate(lang, 'check.noRepertoire').includes('⚙'), `${lang}: verweist noch auf das entfernte ⚙`);
  }
});

test('401 mit lokalem Repertoire: Rückfall aufs lokale Set, kein ✗', async () => {
  const { api, knopf, ruf } = aufbau({ lokal: new Set(['x']) });
  await api.runCheck();
  assert.strictEqual(knopf.textContent, '♟');
  assert.strictEqual(ruf.markiert.length, 1, 'Ergebnis aus dem lokalen Set markiert');
  assert.strictEqual(ruf.markiert[0][0], 1);
});

// Leerzustand (v1.85.0): kein markiertes Repertoire → bleibende Karte statt ✗ (neuer Server mit code, alter nur mit 0 Dateien).
for (const [name, body] of [
  ['code no_repertoire', { code: 'no_repertoire', deviation: -1, gaps: [], repertoireFileCount: 0 }],
  ['alte RookHub: repertoireFileCount 0', { deviation: -1, gaps: [], repertoireFileCount: 0 }],
]) {
  test('kein markiertes Repertoire (' + name + '): Karte statt ✗, keine Markierung', async () => {
    const { api, knopf, ruf } = aufbau({ antwort: { status: 200, ok: true, body } });
    await api.runCheck();
    assert.strictEqual(ruf.karte, 1, 'Karte gezeigt');
    assert.strictEqual(knopf.textContent, '♟', 'kein ✗');
    assert.deepStrictEqual(ruf.markiert, []);
    assert.strictEqual(ruf.timer.length, 0);
  });
}

test('nach dem Leerzustand fragt die nächste Prüfung neu (kein Client-Cache): Repertoire umgeschaltet → Karte weg', async () => {
  // v1.88.0: auf repertoires.html umgeschaltet (Server verwirft seinen Cache beim PUT) — dieselbe Partie erneut prüfen.
  let markiert = false;
  const { api, ruf } = aufbau({ antwort: () => (markiert
    ? { status: 200, ok: true, body: { deviation: -1, gaps: [], inRepertoire: [0, 1], repertoireFileCount: 1 } }
    : { status: 200, ok: true, body: { code: 'no_repertoire', repertoireFileCount: 0 } }) });
  await api.runCheck();
  assert.strictEqual(ruf.karte, 1);
  markiert = true;
  await api.runCheck();   // gleiche Züge
  assert.strictEqual(ruf.proxy.length, 2, 'zweite Prüfung kam aus einem Cache');
  assert.strictEqual(ruf.karteWeg, 1, 'Karte blieb stehen');
  assert.strictEqual(ruf.markiert.length, 1);
});

test('kein markiertes Repertoire, aber lokales Set: Rückfall aufs lokale Set, keine Karte', async () => {
  const { api, ruf } = aufbau({ antwort: { status: 200, ok: true, body: { code: 'no_repertoire', repertoireFileCount: 0 } }, lokal: new Set(['x']) });
  await api.runCheck();
  assert.strictEqual(ruf.karte, 0);
  assert.strictEqual(ruf.markiert.length, 1);
});

test('Gast auf älterer RookHub (403 guest_account): übersetzter Grund am Knopf', async () => {
  const { api, knopf } = aufbau({ cfg: { url: 'https://rookhub.example', token: 'rkh_g', guest: true },
    antwort: { status: 403, ok: false, body: { code: 'guest_account' } } });
  await api.runCheck();
  assert.strictEqual(knopf.textContent, '✗');
  assert.strictEqual(knopf.title, t('status.error', { error: t('guest.err.account') }));
});

test('Gast: Prüfung schickt den Gast-Token (Bearer) an analyze-game', async () => {
  const { api, ruf } = aufbau({ cfg: { url: 'https://rookhub.example', token: 'rkh_g', guest: true },
    antwort: { status: 200, ok: true, body: { deviation: -1, gaps: [], inRepertoire: [0], repertoireFileCount: 2 } } });
  await api.runCheck();
  assert.strictEqual(ruf.proxy[0].url, 'https://rookhub.example/api/extension/analyze-game');
  assert.strictEqual(ruf.proxy[0].headers.Authorization, 'Bearer rkh_g');
  assert.strictEqual(ruf.markiert.length, 1);
  assert.strictEqual(ruf.karteWeg, 1, 'eine alte Karte verschwindet bei Erfolg');
});

test('Erfolg: Markierung in der Zugliste, der Knopf bleibt ♟', async () => {
  const { api, knopf, ruf } = aufbau({
    antwort: { status: 200, ok: true, body: { deviation: -1, gaps: [3], inRepertoire: [0, 1] } },
  });
  await api.runCheck();
  assert.strictEqual(knopf.textContent, '♟');
  assert.strictEqual(knopf.title, t('tools.check'));
  assert.deepStrictEqual(ruf.markiert, [[-1, [3], [0, 1], undefined]]);
  assert.strictEqual(ruf.timer.length, 0);
});

test('der Grund der Abweichung geht an die Markierung, der Knopf bleibt ♟', async () => {
  const { api, knopf, ruf } = aufbau({
    antwort: { status: 200, ok: true, body: { deviation: 1, gaps: [], inRepertoire: [0], repertoireFileCount: 1, reason: 'repertoire_end' } },
  });
  await api.runCheck();
  assert.deepStrictEqual(ruf.markiert, [[1, [], [0], 'repertoire_end']]);
  assert.strictEqual(knopf.textContent, '♟');
});

// ─── Gespielte Farbe (v1.94.0, kahalm/rookhub#2) ─────────────────────────────
const SPIELER = { source: 'lichess', white: 'Weissname', black: 'Schwarzname' };
const OK = { status: 200, ok: true, body: { deviation: -1, gaps: [], inRepertoire: [0], repertoireFileCount: 2 } };
const gesendet = (ruf) => { const b = ruf.proxy[0].body; return typeof b === 'string' ? JSON.parse(b) : b; };

test('Prüfung mit Konto: Plattform und Spielernamen gehen mit', async () => {
  const { api, ruf } = aufbau({ spieler: SPIELER, antwort: OK });
  await api.runCheck();
  assert.deepStrictEqual(gesendet(ruf), { moves: ['e4', 'c5'], kind: 'Opening', refresh: false, ...SPIELER });
});

test('Spieler unbekannt: Anfrage wie bisher, ohne Namensfelder', async () => {
  const { api, ruf } = aufbau({ antwort: OK });
  await api.runCheck();
  assert.deepStrictEqual(gesendet(ruf), { moves: ['e4', 'c5'], kind: 'Opening', refresh: false });
  assert.strictEqual(ruf.markiert.length, 1);
});

test('Gastprofil: Spieler werden weder geholt noch gesendet', async () => {
  const { api, ruf } = aufbau({ cfg: { url: 'https://rookhub.example', token: 'rkh_g', guest: true }, spieler: SPIELER, antwort: OK });
  await api.runCheck();
  assert.strictEqual(ruf.spieler, 0);
  assert.ok(!('white' in gesendet(ruf)));
});

for (const lokal of [null, new Set(['x'])]) {
  test('kein Repertoire der gespielten Farbe' + (lokal ? ' (lokales Set vorhanden)' : '') + ': ✗ mit Grund, alte Markierung weg', async () => {
    const { api, knopf, ruf } = aufbau({ spieler: SPIELER, lokal,
      antwort: { status: 200, ok: true, body: { code: 'no_repertoire_for_color', deviation: -1, gaps: [], inRepertoire: [], repertoireFileCount: 1 } } });
    await api.runCheck();
    assert.strictEqual(knopf.textContent, '✗');
    assert.strictEqual(knopf.title, t('check.noRepertoireForColor'));
    assert.deepStrictEqual(ruf.markiert, [[-1, [], [], undefined]]);
    assert.strictEqual(ruf.karte, 0);
  });
}

// ─── Partiewechsel ohne Neuladen, während die Prüfung läuft ──────────────────
for (const [name, antwort, lokal] of [
  ['Ergebnis', { status: 200, ok: true, body: { deviation: 1, gaps: [], inRepertoire: [0], repertoireFileCount: 1 } }, null],
  ['Leerzustand', { status: 200, ok: true, body: { code: 'no_repertoire', repertoireFileCount: 0 } }, null],
  ['Fehler', { status: 502, ok: false, error: 'Bad Gateway' }, null],
  ['Rückfall aufs lokale Set', { status: 502, ok: false, error: 'Bad Gateway' }, new Set(['x'])],
]) {
  test('während der Prüfung zur nächsten Partie gewechselt (' + name + '): dort erscheint nichts, der nächste Klick prüft neu', async () => {
    let zuege = ['e4', 'c5'];
    let wechsel = true;
    const { api, knopf, ruf } = aufbau({ moves: () => zuege, lokal, antwort: () => { if (wechsel) zuege = ['d4', 'd5', 'c4']; return antwort; } });
    await api.runCheck();
    assert.deepStrictEqual([ruf.markiert.length, ruf.karte, ruf.karteWeg, knopf.textContent], [0, 0, 0, '♟']);
    wechsel = false;
    zuege = ['e4', 'c5'];   // zurück zur ersten Partie
    await api.runCheck();
    assert.strictEqual(ruf.proxy.length, 2);
  });
}

test('gewechselt, während die Spielernamen geladen werden: die alte Partie geht nicht mit fremden Namen an RookHub', async () => {
  let zuege = ['e4', 'c5'];
  const { api, ruf } = aufbau({ moves: () => zuege, spieler: () => { zuege = ['d4']; return SPIELER; }, antwort: OK });
  await api.runCheck();
  assert.strictEqual(ruf.proxy.length, 0);
});

test('die Seite lädt nur Züge nach: das Ergebnis der geprüften Züge wird gezeigt', async () => {
  let zuege = ['e4', 'c5'];
  const { api, ruf } = aufbau({ moves: () => zuege, antwort: () => { zuege = ['e4', 'c5', 'Nf3']; return OK; } });
  await api.runCheck();
  assert.strictEqual(ruf.markiert.length, 1);
});
