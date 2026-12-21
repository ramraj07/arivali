// Tamil letter handling and Wordle scoring. No DOM, so it runs under node too.
//
// A "letter" is one Tamil akshara: a vowel (அ), a consonant with an optional
// vowel sign (க, கா, க்), or ஃ. Each letter splits into a consonant part
// (மெய்) and a vowel part (உயிர்). A bare consonant like க carries the
// inherent அ; க் carries the pulli (no vowel).

export const VOWELS = ['அ', 'ஆ', 'இ', 'ஈ', 'உ', 'ஊ', 'எ', 'ஏ', 'ஐ', 'ஒ', 'ஓ', 'ஔ'];
export const CONSONANTS = ['க', 'ங', 'ச', 'ஞ', 'ட', 'ண', 'த', 'ந', 'ப', 'ம', 'ய', 'ர', 'ல', 'வ', 'ழ', 'ள', 'ற', 'ன'];
export const GRANTHA = ['ஜ', 'ஷ', 'ஸ', 'ஹ'];
export const AYTHAM = 'ஃ';
export const PULLI = '\u0BCD';
// Vowel sign for each vowel; அ has none (inherent), PULLI stands for "no vowel".
export const SIGNS = {
  'ஆ': 'ா', 'இ': 'ி', 'ஈ': 'ீ', 'உ': 'ு', 'ஊ': 'ூ',
  'எ': 'ெ', 'ஏ': 'ே', 'ஐ': 'ை', 'ஒ': 'ொ', 'ஓ': 'ோ', 'ஔ': 'ௌ',
};
const SIGN_TO_VOWEL = Object.fromEntries(Object.entries(SIGNS).map(([v, s]) => [s, v]));
SIGN_TO_VOWEL[PULLI] = PULLI;
// ௌ is sometimes written as ெ + ௗ; ொ/ோ as ெ/ே + ா. Normalize those first.
const NORMALIZE = [['\u0BC6\u0BD7', 'ௌ'], ['\u0BC6\u0BBE', 'ொ'], ['\u0BC7\u0BBE', 'ோ']];

const ALL_CONS = new Set([...CONSONANTS, ...GRANTHA]);
const ALL_VOWELS = new Set(VOWELS);

export const isConsonant = (ch) => ALL_CONS.has(ch);
export const isVowel = (ch) => ALL_VOWELS.has(ch);
export const isSign = (ch) => ch in SIGN_TO_VOWEL;

export function normalize(s) {
  let out = s.normalize('NFC');
  for (const [a, b] of NORMALIZE) out = out.split(a).join(b);
  return out;
}

// Split a word into letters. Returns null if it holds anything that is not Tamil.
export function splitLetters(word) {
  const out = [];
  for (const ch of normalize(word)) {
    if (isSign(ch)) {
      const last = out[out.length - 1];
      if (!last || !isConsonant(last)) return null; // sign must follow a bare consonant
      out[out.length - 1] = last + ch;
    } else if (isConsonant(ch) || isVowel(ch) || ch === AYTHAM) {
      out.push(ch);
    } else {
      return null;
    }
  }
  return out;
}

// { c: consonant or null, v: vowel letter, PULLI, or null (for ஃ) }
export function parts(letter) {
  const first = letter[0];
  if (isVowel(first)) return { c: null, v: first };
  if (first === AYTHAM) return { c: null, v: null };
  const sign = letter.slice(1);
  return { c: first, v: sign ? SIGN_TO_VOWEL[sign] : 'அ' };
}

// Build a letter from a consonant and a vowel (or PULLI).
export function compose(c, v) {
  if (!c) return v;
  if (v === 'அ') return c;
  if (v === PULLI) return c + PULLI;
  return c + SIGNS[v];
}

// How a vowel part is shown on its own (key label, hint badge).
export const vowelLabel = (v) => (v === PULLI ? '்' : v);

// Score a guess against the answer, both as letter arrays of equal length.
// Each tile gets:
//   state: 'correct' (same letter here), 'present' (letter is elsewhere in the
//          word, counted Wordle-style so repeats are not over-reported),
//          'absent'
//   cons:  true when the tile is not correct but its consonant matches the
//          answer's consonant in this spot
//   vowel: true when the tile is not correct but its vowel matches the
//          answer's vowel in this spot
export function score(guess, answer) {
  const n = answer.length;
  const tiles = guess.map(() => ({ state: 'absent', cons: false, vowel: false }));
  const left = new Map();
  for (let i = 0; i < n; i++) {
    if (guess[i] === answer[i]) tiles[i].state = 'correct';
    else left.set(answer[i], (left.get(answer[i]) || 0) + 1);
  }
  for (let i = 0; i < n; i++) {
    if (tiles[i].state === 'correct') continue;
    const k = left.get(guess[i]) || 0;
    if (k > 0) {
      tiles[i].state = 'present';
      left.set(guess[i], k - 1);
    }
    const g = parts(guess[i]);
    const a = parts(answer[i]);
    tiles[i].cons = !!g.c && g.c === a.c;
    tiles[i].vowel = !!g.v && g.v === a.v;
  }
  return tiles;
}

// Key colours for the on-screen keyboard, built from every scored guess.
// A consonant or vowel key is 'correct' if it has been placed in a spot where
// the answer has it, 'present' if the answer uses it somewhere, else 'absent'.
export function keyStates(guesses, answer) {
  const ans = answer.map(parts);
  const consAt = ans.map((p) => p.c);
  const vowAt = ans.map((p) => p.v);
  const rank = { absent: 0, present: 1, correct: 2 };
  const out = {};
  const bump = (key, st) => {
    if (!key) return;
    if (out[key] === undefined || rank[st] > rank[out[key]]) out[key] = st;
  };
  for (const g of guesses) {
    g.forEach((letter, i) => {
      const p = parts(letter);
      if (p.c) bump('c:' + p.c, consAt[i] === p.c ? 'correct' : consAt.includes(p.c) ? 'present' : 'absent');
      if (p.v) bump('v:' + p.v, vowAt[i] === p.v ? 'correct' : vowAt.includes(p.v) ? 'present' : 'absent');
      if (letter === AYTHAM) bump('c:' + AYTHAM, answer[i] === AYTHAM ? 'correct' : answer.includes(AYTHAM) ? 'present' : 'absent');
    });
  }
  return out;
}

// Seeded shuffle so every player gets the same daily word.
export function seededOrder(n, seed) {
  let s = seed >>> 0;
  const rnd = () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const idx = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx;
}

// Puzzle number for a local date: 1 on 21 Dec 2026.
const EPOCH = Date.UTC(2026, 11, 21);
export function dayNumber(date = new Date()) {
  const local = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.floor((local - EPOCH) / 86400000) + 1;
}
