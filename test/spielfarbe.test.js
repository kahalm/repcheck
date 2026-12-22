'use strict';

// Spielernamen für die Prüfung (v1.94.0, kahalm/rookhub#2): RookHub leitet daraus die gespielte Farbe ab. Getestet wird
// getGamePlayers, wie es ausgeliefert wird; was die Prüfung damit macht, steht in test/check-feedback.test.js.

const test = require('node:test');
const assert = require('node:assert');
const { finde } = require('./helpers/quelle.js');

const BLOCK = finde('const PLAYERS_WAIT_MS', '// ─── Export');
const lade = (getGameMeta) => new Function('getGameMeta', BLOCK + '\nreturn getGamePlayers;')(getGameMeta);
const META = { source: 'chess.com', externalId: '123', white: 'A', black: 'B', whiteElo: 1500, result: '1-0', moves: ['e4'] };

test('echte Partie: nur Plattform und Namen, nichts sonst', async () => {
  assert.deepStrictEqual(await lade(async () => META)(), { source: 'chess.com', white: 'A', black: 'B' });
});

test('ohne Partie-Id (Analysebrett, Studie) oder mit nur einem Namen: null', async () => {
  for (const teil of [{ externalId: null }, { white: null }, { black: '' }]) {
    assert.strictEqual(await lade(async () => ({ ...META, ...teil }))(), null, JSON.stringify(teil));
  }
});

test('Fehler beim Abruf oder zu langsame Plattform: null statt Fehler', async () => {
  assert.strictEqual(await lade(async () => { throw new Error('weg'); })(), null);
  assert.strictEqual(await lade(() => new Promise(() => {}))(20), null);
});
