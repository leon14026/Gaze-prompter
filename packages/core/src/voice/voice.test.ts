import { describe, expect, it } from 'vitest';
import { parseScript } from '../prompter/script';
import { mulberry32 } from '../testUtils';
import { Aligner } from './aligner';
import { normalizeSpeech, normalizeText, normalizeWord, numberToWords } from './normalize';
import { phoneticKey } from './phonetic';
import { buildScriptIndex, splitWords, suggestPhrases, walkSpokenText } from './scriptIndex';
import { Vad } from './vad';

/* ------------------------------------------------------------------ */
/* Text normalisation                                                  */
/* ------------------------------------------------------------------ */

describe('normalisation', () => {
  it('spells out numbers', () => {
    expect(numberToWords(0)).toEqual(['zero']);
    expect(numberToWords(21)).toEqual(['twenty', 'one']);
    expect(numberToWords(105)).toEqual(['one', 'hundred', 'five']);
    expect(numberToWords(1234)).toEqual(['one', 'thousand', 'two', 'hundred', 'thirty', 'four']);
    expect(numberToWords(2_500_000)).toEqual(['two', 'million', 'five', 'hundred', 'thousand']);
  });

  it('reads four-digit years the way people say them', () => {
    expect(normalizeWord('2026')).toEqual(['twenty', 'twenty', 'six']);
    expect(normalizeWord('1999')).toEqual(['nineteen', 'ninety', 'nine']);
    expect(normalizeWord('2005')).toEqual(['two', 'thousand', 'five']);
    expect(normalizeWord('1905')).toEqual(['nineteen', 'oh', 'five']);
    expect(normalizeWord('3,400')).toEqual(['three', 'thousand', 'four', 'hundred']);
  });

  it('handles symbols, currency, decimals and ordinals', () => {
    expect(normalizeWord('50%')).toEqual(['fifty', 'percent']);
    expect(normalizeWord('$5')).toEqual(['five', 'dollars']);
    expect(normalizeWord('$5.50')).toEqual(['five', 'dollars', 'fifty']);
    expect(normalizeWord('3.5')).toEqual(['three', 'point', 'five']);
    expect(normalizeWord('1st')).toEqual(['first']);
    expect(normalizeWord('22nd')).toEqual(['twenty', 'second']);
    expect(normalizeWord('&')).toEqual(['and']);
  });

  it('expands contractions so "don\'t" matches "do not"', () => {
    expect(normalizeWord("don't")).toEqual(['do', 'not']);
    expect(normalizeWord('don’t')).toEqual(['do', 'not']);
    expect(normalizeWord("can't")).toEqual(['can', 'not']);
    expect(normalizeWord('cannot')).toEqual(['can', 'not']);
    expect(normalizeWord("we're")).toEqual(['we', 'are']);
    expect(normalizeWord("it's")).toEqual(['it', 'is']);
    expect(normalizeWord("Anna's")).toEqual(['anna']);
    expect(normalizeWord("won't")).toEqual(['will', 'not']);
  });

  it('strips punctuation and splits compounds', () => {
    expect(normalizeText('Hello, world!')).toEqual(['hello', 'world']);
    expect(normalizeText('state-of-the-art "idea"')).toEqual(['state', 'of', 'the', 'art', 'idea']);
    expect(normalizeWord('—')).toEqual([]);
    expect(normalizeWord('e.g.')).toEqual(['for', 'example']);
    expect(normalizeWord('Dr.')).toEqual(['doctor']);
  });

  it('drops filler sounds from speech only', () => {
    expect(normalizeSpeech(['um', 'so', 'uh', 'we', 'start'])).toEqual(['so', 'we', 'start']);
  });
});

describe('phonetic keys', () => {
  it('matches sound-alikes', () => {
    expect(phoneticKey('there')).toBe(phoneticKey('their'));
    expect(phoneticKey('night')).toBe(phoneticKey('knight'.slice(1)));
    expect(phoneticKey('phone')).toBe(phoneticKey('fone'));
    expect(phoneticKey('wear')).toBe(phoneticKey('where'));
    expect(phoneticKey('write')).toBe(phoneticKey('right'));
  });
  it('separates different words', () => {
    expect(phoneticKey('market')).not.toBe(phoneticKey('margin'));
    expect(phoneticKey('growth')).not.toBe(phoneticKey('goal'));
    expect(phoneticKey('2026')).toBe('2026');
    expect(phoneticKey('')).toBe('');
  });
});

/* ------------------------------------------------------------------ */
/* Script index                                                        */
/* ------------------------------------------------------------------ */

const SCRIPT = `
## Slide 1
Good morning everyone. Thank you for joining us today.
Our goal is simple: we want to double our reach in 2026 without doubling the budget. [PAUSE]
We don't want to guess, so we measured everything we could.

## Slide 2
First, the market. Customers told us they care about three things.
- price and quality
- speed of delivery
- how easy the product is to use

Our goal is to make all three better than any competitor in the region.
The brands Dazzl and Gulabari are the two where we saw the biggest change.

## Slide 3
Next, the numbers. Sales grew by 12% in the first quarter and 18% in the second.
We invested $5 million in the supply chain, mostly in new warehouses near Toronto and Montreal.
Our goal is to keep that pace through the end of the year, and then look at new markets.
[CLICK] Thank you. Let's open the floor for questions.
`;

const parsed = parseScript(SCRIPT);
const index = buildScriptIndex(parsed);
const T = index.tokens;
const norms = T.map((t) => t.norm);

describe('script index', () => {
  it('skips headings and cue chips and keeps display order', () => {
    const spoken: string[] = [];
    walkSpokenText(parsed, (_s, text) => spoken.push(text));
    const joined = spoken.join(' ');
    expect(joined).not.toContain('Slide');
    expect(joined).not.toContain('PAUSE');
    expect(index.words[0].text).toBe('Good');
    expect(index.words.map((w) => w.id)).toEqual(index.words.map((_, i) => i));
  });

  it('maps tokens back to display words and sections', () => {
    for (const w of index.words) {
      for (let i = w.tokenStart; i < w.tokenEnd; i++) expect(T[i].word).toBe(w.id);
    }
    expect(index.sectionFirstToken[0]).toBe(0);
    expect(T[index.sectionFirstToken[1]].section).toBe(1);
    expect(index.sectionFirstToken[1]).toBeGreaterThan(index.sectionLastToken[0]);
    const year = index.words.find((w) => w.text === '2026')!;
    expect(year.tokenEnd - year.tokenStart).toBe(3);
  });

  it('splitWords reproduces the text exactly', () => {
    const text = '  hello   big\nworld  ';
    const { pieces, tail } = splitWords(text);
    expect(pieces.map((p) => p.lead + p.word).join('') + tail).toBe(text);
  });

  it('suggests names and long words for the recogniser, not common ones', () => {
    const phrases = suggestPhrases(index);
    expect(phrases).toContain('Dazzl');
    expect(phrases).toContain('Gulabari');
    expect(phrases).toContain('Toronto');
    expect(phrases).not.toContain('the');
  });
});

/* ------------------------------------------------------------------ */
/* Following a speaker                                                 */
/* ------------------------------------------------------------------ */

interface Spoken {
  word: string;
  /** Script token index this word really is, or null for words that are not in the script. */
  truth: number | null;
}

/** Feed words to the aligner the way a recogniser would: growing partials, then a final, per utterance. */
function run(aligner: Aligner, stream: Spoken[], rng = mulberry32(7), chunk: [number, number] = [6, 14]) {
  const positions: number[] = [];
  let id = 0;
  let i = 0;
  let lastTruth = -1;
  const errors: number[] = [];
  const lostFlags: boolean[] = [];
  while (i < stream.length) {
    const len = Math.min(stream.length - i, chunk[0] + Math.floor(rng() * (chunk[1] - chunk[0] + 1)));
    const utter = stream.slice(i, i + len);
    for (let k = 1; k <= len; k++) {
      const r = aligner.hear(id, utter.slice(0, k).map((s) => s.word), k === len);
      const cur = utter[k - 1];
      if (cur.truth !== null) lastTruth = cur.truth;
      positions.push(r.position);
      errors.push(Math.abs(r.position - lastTruth));
      lostFlags.push(r.lost);
    }
    id++;
    i += len;
  }
  return { positions, errors, lostFlags };
}

const read = (from: number, to: number): Spoken[] =>
  Array.from({ length: to - from + 1 }, (_, k) => ({ word: norms[from + k], truth: from + k }));

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

describe('aligner: following a calm reading', () => {
  it('tracks every word of the script', () => {
    const a = new Aligner(T);
    const { positions, errors } = run(a, read(0, T.length - 1));
    expect(positions[positions.length - 1]).toBe(T.length - 1);
    expect(Math.max(...errors.slice(3))).toBeLessThanOrEqual(1);
    expect(median(errors)).toBe(0);
  });

  it('never moves backwards while reading', () => {
    const a = new Aligner(T);
    const { positions } = run(a, read(0, T.length - 1));
    for (let i = 1; i < positions.length; i++) expect(positions[i]).toBeGreaterThanOrEqual(positions[i - 1]);
  });

  it('ignores um and uh', () => {
    const rng = mulberry32(3);
    const stream: Spoken[] = [];
    for (const s of read(0, 90)) {
      if (rng() < 0.12) stream.push({ word: rng() < 0.5 ? 'um' : 'uh', truth: null });
      stream.push(s);
    }
    const { errors, positions } = run(new Aligner(T), stream);
    expect(positions[positions.length - 1]).toBe(90);
    expect(Math.max(...errors.slice(3))).toBeLessThanOrEqual(1);
  });

  it('starts from a spoken script even when speech begins mid-sentence', () => {
    const a = new Aligner(T);
    a.moveTo(index.sectionFirstToken[1] - 1);
    const { positions } = run(a, read(index.sectionFirstToken[1], index.sectionFirstToken[1] + 20));
    expect(positions[positions.length - 1]).toBe(index.sectionFirstToken[1] + 20);
  });
});

describe('aligner: a recogniser that makes mistakes', () => {
  it('copes with mis-heard and missing words', () => {
    const rng = mulberry32(11);
    const wrong = ['banana', 'ocean', 'seven', 'purple', 'garden', 'rocket'];
    const stream: Spoken[] = [];
    for (const s of read(0, T.length - 1)) {
      const r = rng();
      if (r < 0.05) continue; // dropped word
      if (r < 0.1) stream.push({ word: wrong[Math.floor(rng() * wrong.length)], truth: s.truth }); // misheard
      else stream.push(s);
    }
    const { errors, positions } = run(new Aligner(T), stream);
    expect(median(errors)).toBeLessThanOrEqual(1);
    expect(Math.max(...errors.slice(5))).toBeLessThanOrEqual(8);
    expect(Math.abs(positions[positions.length - 1] - (T.length - 1))).toBeLessThanOrEqual(3);
  });

  it('accepts sound-alike spellings', () => {
    const swapped = norms.map((w) => (w === 'their' ? 'there' : w === 'right' ? 'write' : w));
    const stream = read(0, 120).map((s) => ({ ...s, word: swapped[s.truth!] }));
    const { errors } = run(new Aligner(T), stream);
    expect(Math.max(...errors.slice(3))).toBeLessThanOrEqual(1);
  });

  it('is not thrown by a partial result that is revised', () => {
    const a = new Aligner(T);
    const start = 10;
    const good = read(start, start + 8).map((s) => s.word);
    a.moveTo(start - 1);
    a.hear(0, good.slice(0, 3), false);
    // The recogniser changes its mind about the first words.
    a.hear(0, ['and', ...good.slice(1, 5)], false);
    const r = a.hear(0, good, true);
    expect(r.position).toBe(start + 8);
    expect(r.committed).toBe(start + 8);
  });
});

describe('aligner: leaving the script and coming back', () => {
  const ADLIB =
    'you know that actually reminds me of a story about my dog and the park we went to last summer which was the best trip of the year'.split(
      ' ',
    );

  it('holds still during an ad-lib and picks up again afterwards', () => {
    const resumeAt = 61;
    const stream = [...read(0, 60), ...ADLIB.map((word) => ({ word, truth: null })), ...read(resumeAt, resumeAt + 30)];
    const a = new Aligner(T);
    const { positions } = run(a, stream);

    // During the ad-lib the position must not wander more than a few words.
    const adlibStart = 61;
    const duringAdlib = positions.slice(adlibStart, adlibStart + ADLIB.length);
    expect(Math.max(...duringAdlib) - 60).toBeLessThanOrEqual(3);
    expect(Math.min(...duringAdlib)).toBeGreaterThanOrEqual(58);

    // Soon after resuming it is back on the right word.
    const resumeIdx = adlibStart + ADLIB.length;
    expect(Math.abs(positions[resumeIdx + 4] - (resumeAt + 4))).toBeLessThanOrEqual(2);
    expect(positions[positions.length - 1]).toBe(resumeAt + 30);
  });

  it('reports lost during a long ad-lib and recovers', () => {
    const stream = [...read(0, 40), ...ADLIB.map((word) => ({ word, truth: null })), ...read(41, 70)];
    const { lostFlags } = run(new Aligner(T), stream);
    const during = lostFlags.slice(41 + 10, 41 + ADLIB.length);
    expect(during.some(Boolean)).toBe(true);
    expect(lostFlags[lostFlags.length - 1]).toBe(false);
  });

  it('jumps ahead when a paragraph is skipped', () => {
    const stream = [...read(0, 40), ...read(110, 140)];
    const { positions } = run(new Aligner(T), stream);
    const afterSkip = positions.slice(41);
    // Within six words of the new place it is there.
    expect(Math.abs(afterSkip[5] - 115)).toBeLessThanOrEqual(2);
    expect(positions[positions.length - 1]).toBe(140);
    // And it did not go anywhere wrong on the way.
    for (const p of afterSkip) expect(p === 40 || p >= 108).toBe(true);
  });

  it('goes back when a phrase is repeated on purpose', () => {
    const stream = [...read(0, 60), ...read(50, 75)];
    const { positions } = run(new Aligner(T), stream);
    expect(positions[positions.length - 1]).toBe(75);
    expect(Math.min(...positions.slice(65, 72))).toBeLessThanOrEqual(62);
  });

  it('finds its way back from far away by searching the whole script', () => {
    const a = new Aligner(T);
    a.moveTo(5);
    const noise = Array.from({ length: 24 }, (_, i) => ({ word: ['alpha', 'bravo', 'charlie', 'delta'][i % 4], truth: null }));
    const target = T.length - 40;
    const { positions } = run(a, [...noise, ...read(target, target + 25)]);
    expect(positions[positions.length - 1]).toBe(target + 25);
  });
});

describe('aligner: repeated phrases', () => {
  const goalAt: number[] = [];
  norms.forEach((w, i) => {
    if (w === 'our' && norms[i + 1] === 'goal' && norms[i + 2] === 'is') goalAt.push(i);
  });

  it('the script repeats "our goal is" in three places', () => {
    expect(goalAt.length).toBe(3);
  });

  it('does not snap to a later copy while reading toward the first', () => {
    const a = new Aligner(T);
    const { positions } = run(a, read(0, goalAt[0] + 10));
    expect(positions[positions.length - 1]).toBe(goalAt[0] + 10);
    for (const p of positions) expect(p).toBeLessThanOrEqual(goalAt[0] + 10);
  });

  it('follows each copy in turn', () => {
    const a = new Aligner(T);
    const { positions, errors } = run(a, read(0, T.length - 1));
    expect(positions[positions.length - 1]).toBe(T.length - 1);
    expect(Math.max(...errors.slice(3))).toBeLessThanOrEqual(1);
  });

  it('does not jump on an ambiguous phrase alone', () => {
    const a = new Aligner(T);
    const start = goalAt[1] - 20;
    a.moveTo(start);
    // Saying a repeated phrase from somewhere else is ambiguous (it could be either copy): wait for more words.
    const r = a.hear(0, ['our', 'goal', 'is'], false);
    expect(r.position).toBe(start);
    // A few more words say which copy it was.
    const r2 = a.hear(0, ['our', 'goal', 'is', 'to', 'make', 'all', 'three'], false);
    expect(r2.position).toBe(goalAt[1] + 6);
  });
});

describe('aligner: numbers and contractions', () => {
  it('matches "do not" to "don\'t" and years spoken as digits', () => {
    const i = norms.findIndex((w, k) => w === 'we' && norms[k + 1] === 'do' && norms[k + 2] === 'not');
    expect(i).toBeGreaterThan(0);
    const a = new Aligner(T);
    a.moveTo(i - 1);
    const r = a.hear(0, ['we', "don't", 'want', 'to', 'guess'], true);
    expect(r.position).toBe(i + 5);

    const y = norms.findIndex((w, k) => w === 'twenty' && norms[k + 1] === 'twenty' && norms[k + 2] === 'six');
    const b = new Aligner(T);
    b.moveTo(y - 5);
    const r2 = b.hear(0, ['reach', 'in', '2026', 'without'], true);
    expect(r2.position).toBe(y + 3);
  });
});

describe('aligner: control', () => {
  it('moveTo re-anchors and the next words follow from there', () => {
    const a = new Aligner(T);
    a.hear(0, norms.slice(0, 5), true);
    a.moveTo(100);
    expect(a.position).toBe(100);
    const r = a.hear(1, norms.slice(101, 105), false);
    expect(r.position).toBe(104);
  });

  it('sensitivity changes how quickly weak evidence is accepted', () => {
    // One solid word two places ahead: enough on medium, not on low.
    const at = norms.findIndex(
      (w, k) => k > 20 && T[k].content && norms.slice(k - 12, k + 61).filter((x) => x === w).length === 1,
    );
    const lone = norms[at];
    const medium = new Aligner(T, { sensitivity: 'medium' });
    medium.moveTo(at - 2);
    expect(medium.hear(0, [lone], false).position).toBe(at);
    const low = new Aligner(T, { sensitivity: 'low' });
    low.moveTo(at - 2);
    expect(low.hear(0, [lone], false).position).toBe(at - 2);
  });

  it('copes with an empty script', () => {
    const a = new Aligner([]);
    expect(a.hear(0, ['hello'], true).position).toBe(-1);
  });
});

/* ------------------------------------------------------------------ */
/* Voice activity detection                                            */
/* ------------------------------------------------------------------ */

/** Feed `ms` of constant level at 50 Hz; returns [time, state] pairs. */
function feed(v: Vad, t0: number, ms: number, db: number): { t: number; state: string }[] {
  const out: { t: number; state: string }[] = [];
  for (let t = t0; t < t0 + ms; t += 20) out.push({ t: t + 20, state: v.update(t + 20, db) });
  return out;
}

describe('voice activity detection', () => {
  it('learns the room, hears speech, pauses and idles', () => {
    const v = new Vad();
    feed(v, 0, 2000, -60); // quiet room
    expect(v.state).toBe('idle');
    expect(v.noiseFloorDb).toBeLessThan(-55);

    const speech = feed(v, 2000, 1000, -28);
    expect(speech[speech.length - 1].state).toBe('speaking');
    expect(speech.find((s) => s.state === 'speaking')!.t - 2000).toBeLessThanOrEqual(120);

    const quiet = feed(v, 3000, 2000, -60);
    const pausedAt = quiet.find((s) => s.state === 'pausing')!.t;
    const idleAt = quiet.find((s) => s.state === 'idle')!.t;
    expect(pausedAt - 3000).toBeGreaterThanOrEqual(280);
    expect(pausedAt - 3000).toBeLessThanOrEqual(360);
    expect(idleAt - 3000).toBeGreaterThanOrEqual(1480);
    expect(idleAt - 3000).toBeLessThanOrEqual(1560);
  });

  it('does not stop for the short gaps between words', () => {
    const v = new Vad();
    feed(v, 0, 2000, -60);
    let t = 2000;
    for (let w = 0; w < 8; w++) {
      feed(v, t, 400, -30);
      t += 400;
      const gap = feed(v, t, 200, -60);
      t += 200;
      expect(gap.every((g) => g.state === 'speaking')).toBe(true);
    }
  });

  it('ignores a click', () => {
    const v = new Vad();
    feed(v, 0, 2000, -60);
    feed(v, 2000, 40, -20);
    expect(feed(v, 2040, 200, -60).every((s) => s.state === 'idle')).toBe(true);
  });

  it('adapts to a noisy room and still hears speech above it', () => {
    const v = new Vad();
    feed(v, 0, 2000, -42);
    expect(feed(v, 2000, 400, -42).every((s) => s.state === 'idle')).toBe(true);
    expect(feed(v, 2400, 600, -22).some((s) => s.state === 'speaking')).toBe(true);
  });

  it('hears speech that starts during calibration', () => {
    const v = new Vad();
    const s = feed(v, 0, 1200, -28);
    expect(s[s.length - 1].state).toBe('speaking');
  });

  it('respects a longer stop delay', () => {
    const v = new Vad({ stopDelayMs: 600 });
    feed(v, 0, 2000, -60);
    feed(v, 2000, 500, -28);
    const q = feed(v, 2500, 1000, -60);
    expect(q.find((s) => s.state === 'pausing')!.t - 2500).toBeGreaterThanOrEqual(580);
  });
});
