'use strict';

// Grund der Abweichung (v1.95.0, kahalm/rookhub#4): Ende des Repertoires und Abweichung des Gegners sind kein eigener Fehler und
// werden neutral markiert, mit Hinweis im title des Zuges. Ohne Grund (ältere RookHub, lokales Set) bleibt alles wie bisher.
// Getestet wird highlightDeviation, wie es ausgeliefert wird; dass der Grund dort ankommt, steht in test/check-feedback.test.js.

const test = require('node:test');
const assert = require('node:assert');
const { finde } = require('./helpers/quelle.js');
const { rcTranslate } = require('../extension/lib/i18n.js');

const BLOCK = finde('const NEUTRAL_REASONS', '// ─── Main Check Logic');

function zug() {
  const klassen = new Set();
  const attribute = {};
  return {
    klassen, attribute,
    classList: { add: (k) => klassen.add(k), remove: (k) => klassen.delete(k) },
    setAttribute: (k, v) => { attribute[k] = v; },
    removeAttribute: (k) => { delete attribute[k]; },
    scrollIntoView: () => {},
  };
}

function aufbau(lang = 'de') {
  const zuege = [zug(), zug(), zug()];
  const stubs = {
    t: (key) => rcTranslate(lang, key),
    document: { querySelectorAll: (sel) => zuege.filter(z => z.klassen.has(sel.slice(1))) },
    getAdapter: () => ({ getMoveListEl: () => ({}), getMoveNodes: () => zuege }),
    DEVIATION_CLASS: 'abweichung', NEUTRAL_CLASS: 'neutral', GAP_CLASS: 'umstellung', IN_REP_CLASS: 'drin',
  };
  const namen = Object.keys(stubs);
  const markiere = new Function(...namen, BLOCK + '\nreturn highlightDeviation;')(...namen.map(k => stubs[k]));
  return { zuege, markiere };
}

for (const [reason, text] of [
  ['repertoire_end', 'Hier endet dein Repertoire'],
  ['opponent_deviation', 'Hier hat dein Gegner dein Repertoire verlassen — auf diesen Zug kennt es keine Antwort'],
]) {
  test(reason + ': neutral markiert, Hinweis am Zug', () => {
    const { zuege, markiere } = aufbau();
    markiere(2, [], [0, 1], reason);
    assert.deepStrictEqual([...zuege[2].klassen], ['neutral']);
    assert.strictEqual(zuege[2].attribute.title, text);
    assert.deepStrictEqual([...zuege[0].klassen], ['drin']);
    assert.deepStrictEqual(zuege[0].attribute, {});
  });
}

for (const reason of ['own_deviation', null, undefined, 'spaeterer_wert']) {
  test(`${reason}: Abweichung wie bisher, ohne Hinweis`, () => {
    const { zuege, markiere } = aufbau();
    markiere(2, [], [0, 1], reason);
    assert.deepStrictEqual([...zuege[2].klassen], ['abweichung']);
    assert.deepStrictEqual(zuege[2].attribute, {});
  });
}

test('die nächste Prüfung räumt neutrale Markierung und Hinweis weg', () => {
  const { zuege, markiere } = aufbau();
  markiere(1, [], [0], 'repertoire_end');
  markiere(2, [], [0, 1], 'own_deviation');
  assert.deepStrictEqual([...zuege[1].klassen], ['drin']);
  assert.deepStrictEqual(zuege[1].attribute, {});
  assert.deepStrictEqual([...zuege[2].klassen], ['abweichung']);
});

test('ohne Abweichung wird kein Zug neutral markiert', () => {
  const { zuege, markiere } = aufbau();
  markiere(-1, [], [0, 1, 2], null);
  assert.ok(zuege.every(z => !z.klassen.has('neutral') && !z.klassen.has('abweichung')));
});

test('beide Hinweise gibt es in jeder Sprache', () => {
  for (const key of ['check.repertoireEnd', 'check.opponentDeviation']) {
    const texte = ['en', 'de', 'hr'].map(lang => rcTranslate(lang, key));
    assert.ok(texte.every(x => x && x !== key));
    assert.strictEqual(new Set(texte).size, 3, key);
  }
});
