/**
 * Turn script text and recognised speech into the same comparable tokens.
 *
 * Both sides go through the same function, so what matters is that the result is
 * consistent, and close to how people actually say things: "don't" and "do not"
 * match, "2026" becomes "twenty twenty six", "5%" becomes "five percent".
 */

const ONES = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES: [number, string][] = [
  [1e9, 'billion'],
  [1e6, 'million'],
  [1e3, 'thousand'],
];

function below1000(n: number): string[] {
  const out: string[] = [];
  if (n >= 100) {
    out.push(ONES[Math.floor(n / 100)], 'hundred');
    n %= 100;
  }
  if (n >= 20) {
    out.push(TENS[Math.floor(n / 10)]);
    n %= 10;
    if (n > 0) out.push(ONES[n]);
  } else if (n > 0 || out.length === 0) {
    out.push(ONES[n]);
  }
  return out;
}

/** Spoken form of a non-negative integer, as words. Falls back to digits for huge values. */
export function numberToWords(n: number): string[] {
  if (!Number.isFinite(n) || n < 0 || n >= 1e12) return String(Math.trunc(Math.abs(n))).split('').map((d) => ONES[Number(d)]);
  n = Math.trunc(n);
  if (n === 0) return ['zero'];
  const out: string[] = [];
  for (const [size, name] of SCALES) {
    if (n >= size) {
      out.push(...below1000(Math.floor(n / size)), name);
      n %= size;
    }
  }
  if (n > 0) out.push(...below1000(n));
  return out;
}

/** "2026" is read as a year (twenty twenty six); 2000-2009 as "two thousand ...". */
function yearToWords(n: number): string[] | null {
  if (n < 1100 || n > 2099) return null;
  if (n >= 2000 && n <= 2009) return numberToWords(n);
  const hi = Math.floor(n / 100);
  const lo = n % 100;
  const head = numberToWords(hi);
  if (lo === 0) return [...head, 'hundred'];
  if (lo < 10) return [...head, 'oh', ONES[lo]];
  return [...head, ...numberToWords(lo)];
}

const ORDINAL_WORDS: Record<string, string> = {
  one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth',
};

function ordinalize(words: string[]): string[] {
  const last = words[words.length - 1];
  const rest = words.slice(0, -1);
  let o = ORDINAL_WORDS[last];
  if (!o) {
    if (last.endsWith('y')) o = `${last.slice(0, -1)}ieth`;
    else o = `${last}th`;
  }
  return [...rest, o];
}

const CONTRACTIONS: Record<string, string[]> = {
  "can't": ['can', 'not'], cannot: ['can', 'not'], "won't": ['will', 'not'], "shan't": ['shall', 'not'],
  "ain't": ['is', 'not'], "let's": ['let', 'us'], "i'm": ['i', 'am'], "y'all": ['you', 'all'],
  gonna: ['going', 'to'], wanna: ['want', 'to'], gotta: ['got', 'to'],
};

const ABBREVIATIONS: Record<string, string[]> = {
  'e.g.': ['for', 'example'], 'e.g': ['for', 'example'], 'i.e.': ['that', 'is'], 'i.e': ['that', 'is'],
  'vs.': ['versus'], vs: ['versus'], 'dr.': ['doctor'], dr: ['doctor'], 'mr.': ['mister'], mr: ['mister'],
  'mrs.': ['missus'], mrs: ['missus'], 'ms.': ['miss'], ms: ['miss'], 'etc.': ['et', 'cetera'], etc: ['et', 'cetera'],
  'approx.': ['approximately'], approx: ['approximately'], 'no.': ['number'],
};

const SYMBOLS: Record<string, string[]> = {
  '&': ['and'], '+': ['plus'], '%': ['percent'], '=': ['equals'], '@': ['at'], '#': ['number'],
};

const SUFFIX_CONTRACTIONS: [RegExp, string[]][] = [
  [/^(.+)n't$/, ['not']],
  [/^(.+)'re$/, ['are']],
  [/^(.+)'ve$/, ['have']],
  [/^(.+)'ll$/, ['will']],
  [/^(.+)'d$/, ['would']],
  [/^(.+)'m$/, ['am']],
];

/** Filler sounds that are never in a script. Dropped from speech outright. */
export const HARD_FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'er', 'erm', 'ah', 'hmm', 'hm', 'mm', 'mmm', 'eh']);
/** Words speakers add freely. They may appear in a script, so they are not dropped, but extra ones cost nothing. */
export const SOFT_FILLERS = new Set(['like', 'so', 'well', 'okay', 'ok', 'right', 'actually', 'basically', 'just', 'yeah', 'you', 'know']);

function expandNumeric(core: string): string[] | null {
  // 1st 2nd 3rd 4th ...
  const ord = /^(\d+)(st|nd|rd|th)$/.exec(core);
  if (ord) return ordinalize(numberToWords(Number(ord[1])));

  // 1,000  3.5  2026
  const cleaned = core.replace(/,(?=\d{3}\b)/g, '');
  const dec = /^(\d+)\.(\d+)$/.exec(cleaned);
  if (dec) {
    const whole = numberToWords(Number(dec[1]));
    const frac = dec[2].split('').map((d) => ONES[Number(d)]);
    return [...whole, 'point', ...frac];
  }
  if (/^\d+$/.test(cleaned)) {
    const n = Number(cleaned);
    if (cleaned.length === 4) {
      const y = yearToWords(n);
      if (y) return y;
    }
    return numberToWords(n);
  }
  return null;
}

/**
 * Tokens for ONE whitespace-delimited word. May return zero tokens (pure punctuation),
 * one, or several ("don't" -> do, not; "2026" -> twenty, twenty, six).
 */
export function normalizeWord(raw: string): string[] {
  let w = raw.toLowerCase().replace(/[‘’ʼ]/g, "'");

  // Currency: $5 -> five dollars, £3.50 -> three pounds fifty
  const cur = /^([$£€])(\d[\d,]*)(?:\.(\d{1,2}))?$/.exec(w.replace(/[.,;:!?)\]"]+$/, ''));
  if (cur) {
    const unit = cur[1] === '$' ? 'dollars' : cur[1] === '£' ? 'pounds' : 'euros';
    const out = [...numberToWords(Number(cur[2].replace(/,/g, ''))), unit];
    if (cur[3] && Number(cur[3]) > 0) out.push(...numberToWords(Number(cur[3].padEnd(2, '0'))));
    return out;
  }

  // Abbreviations, checked before punctuation is stripped.
  const abbr = ABBREVIATIONS[w.replace(/^[("'[]+|[,;:!?)\]"']+$/g, '')];
  if (abbr) return [...abbr];

  // Trim leading and trailing punctuation, keeping inner apostrophes, hyphens and decimal points.
  w = w.replace(/^[^\p{L}\p{N}$£€&+%=@#']+|[^\p{L}\p{N}%&+=@#]+$/gu, '');
  w = w.replace(/^'+|'+$/g, '');
  if (!w) return [];

  if (SYMBOLS[w]) return [...SYMBOLS[w]];

  // 50% -> fifty percent
  if (w.endsWith('%') && w.length > 1) return [...normalizeWord(w.slice(0, -1)), 'percent'];
  if (w.endsWith('&') || w.startsWith('&')) return w.split('&').flatMap((p) => (p ? normalizeWord(p) : ['and']));

  // Hyphenated or slashed compounds: state-of-the-art -> state of the art
  if (/[-–—/]/.test(w) && !/^\d+[-–]\d+$/.test(w)) {
    return w.split(/[-–—/]+/).filter(Boolean).flatMap(normalizeWord);
  }
  if (/^\d+[-–]\d+$/.test(w)) return w.split(/[-–]/).flatMap(normalizeWord);

  const num = expandNumeric(w);
  if (num) return num;

  const direct = CONTRACTIONS[w];
  if (direct) return [...direct];
  for (const [re, tail] of SUFFIX_CONTRACTIONS) {
    const m = re.exec(w);
    if (m) return [...normalizeWord(m[1]), ...tail];
  }
  // Possessive / "is": it's -> it is, john's -> john
  const poss = /^(.+)'s$/.exec(w);
  if (poss) {
    const base = poss[1];
    if (['it', 'that', 'there', 'here', 'what', 'who', 'he', 'she', 'how', 'where', 'when'].includes(base)) return [base, 'is'];
    return [base];
  }

  w = w.replace(/'/g, '');
  w = w.replace(/\./g, '');
  return w ? [w] : [];
}

/** Tokens for a stretch of text (script or speech). */
export function normalizeText(text: string): string[] {
  const out: string[] = [];
  for (const piece of text.split(/\s+/)) {
    if (!piece) continue;
    out.push(...normalizeWord(piece));
  }
  return out;
}

/** Speech tokens with hard filler sounds removed. */
export function normalizeSpeech(words: string[]): string[] {
  return normalizeText(words.join(' ')).filter((t) => !HARD_FILLERS.has(t));
}
