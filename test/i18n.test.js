// Languages: the choice, templates and their values. (The French dictionary is not written yet.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickLang, templateKey, translator, tx } from '../src/shared/i18n.js';

test('language: the saved choice, else Windows; the self-test stays in English unless asked', () => {
  assert.equal(pickLang({ system: 'fr-FR' }), 'fr');
  assert.equal(pickLang({ system: 'fr' }), 'fr');
  assert.equal(pickLang({ system: 'en-US' }), 'en');
  assert.equal(pickLang({ system: 'de-DE' }), 'en');
  assert.equal(pickLang({ choice: 'en', system: 'fr-FR' }), 'en');
  assert.equal(pickLang({ choice: 'fr', system: 'en-US' }), 'fr');
  assert.equal(pickLang({ choice: 'fr', system: 'fr-FR', search: '?smoke=1' }), 'en');
  assert.equal(pickLang({ system: 'en-US', search: '?smoke=1&lang=fr' }), 'fr');
});

test('translator: plain texts, templates with values (also reordered), unknown texts unchanged', () => {
  const fr = translator({ Save: 'Enregistrer', 'Screen {0}': 'Écran {0}', '{0} of {1}': '{1} / {0}' });
  assert.equal(fr('Save'), 'Enregistrer');
  assert.equal(fr('Unknown'), 'Unknown');
  assert.equal(fr`Screen ${2}`, 'Écran 2');
  assert.equal(fr`${1} of ${9}`, '9 / 1');
  assert.equal(fr`No entry ${'{0} $&'}`, 'No entry {0} $&', 'values are never read as placeholders');
  assert.equal(translator(null)`Screen ${3}`, 'Screen 3');
  assert.equal(templateKey(((s) => s)`a ${1} b ${2}`), 'a {0} b {1}');
  assert.equal(tx('Save'), 'Save', 'no page: English');
});
