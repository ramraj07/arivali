// Run: node tamil-wordle/test/score.test.mjs
import assert from 'node:assert/strict';
import { splitLetters, parts, compose, score, keyStates, PULLI } from '../js/tamil.js';
import { ANSWERS, DICT } from '../js/words.js';

assert.deepEqual(splitLetters('கடல்'), ['க', 'ட', 'ல்']);
assert.deepEqual(splitLetters('பச்சை'), ['ப', 'ச்', 'சை']);
assert.deepEqual(splitLetters('கொசு'), ['கொ', 'சு']);
assert.deepEqual(splitLetters('கெ\u0BBEசு'), ['கொ', 'சு'], 'two-part ொ is normalized');
assert.equal(splitLetters('abc'), null);
assert.deepEqual(parts('கா'), { c: 'க', v: 'ஆ' });
assert.deepEqual(parts('க'), { c: 'க', v: 'அ' });
assert.deepEqual(parts('க்'), { c: 'க', v: PULLI });
assert.deepEqual(parts('இ'), { c: null, v: 'இ' });
assert.equal(compose('க', 'ஐ'), 'கை');
assert.equal(compose('க', PULLI), 'க்');

const S = (g, a) => score(g, a).map((t) => t.state[0] + (t.cons ? 'C' : '') + (t.vowel ? 'V' : '')).join(' ');
assert.equal(S(['க', 'ட', 'ல்'], ['க', 'ட', 'ல்']), 'c c c');
assert.equal(S(['கா', 'டு'], ['க', 'ட']), 'aC aC');                 // consonants right, vowels wrong
assert.equal(S(['மி', 'ள', 'கு'], ['கி', 'ளி', 'ல்']), 'aV aC a');  // vowel / consonant half-matches
// Repeats: no more yellows than the answer has.
assert.equal(S(['ப', 'ப', 'ப'], ['அ', 'ப', 'பா']), 'aV c aC'); // ப carries அ, so the vowel half-matches அ
assert.equal(S(['ம', 'ம', 'த'], ['த', 'ம', 'ம']), 'pV c pV');
assert.equal(S(['ம', 'ம', 'ம'], ['த', 'ம', 'ர']), 'aV c aV');
assert.equal(S(['ம்', 'அ', 'ஃ'], ['ல்', 'அ', 'க']), 'aV c a');      // pulli counts as a vowel part

const ks = keyStates([['கா', 'டு']], ['க', 'ட']);
assert.equal(ks['c:க'], 'correct');
assert.equal(ks['c:ட'], 'correct');
assert.equal(ks['v:ஆ'], 'absent');
assert.equal(ks['v:உ'], 'absent');
const ks2 = keyStates([['ட', 'க']], ['க', 'டி']);
assert.equal(ks2['c:ட'], 'present');
assert.equal(ks2['v:அ'], 'correct');

for (const n of [3, 4]) {
  const dict = new Set(DICT[n].split(' '));
  for (const w of ANSWERS[n]) {
    assert.equal(splitLetters(w).length, n, w);
    assert.ok(dict.has(w), w);
  }
}
console.log('ok');
