/**
 * Maps the script's displayed words to comparable tokens.
 *
 * The web app renders each displayed word as its own element, in the same order this
 * module walks the script, so word `id` n here is the n-th word element on screen.
 */
import type { ParsedScript, Inline } from '../prompter/script';
import { normalizeWord } from './normalize';
import { phoneticKey } from './phonetic';

/** Common words that carry little information; matching them alone is weak evidence. */
export const STOPWORDS = new Set(
  (
    'a an the and or but nor so yet of to in on at by for with from as into onto over up down out off about than ' +
    'is are was were be been being am do does did done have has had having will would can could shall should may might must ' +
    'it its this that these those there here he she they we you i me him her them us my your his our their ' +
    'not no yes if then else when while what which who whom whose how why also too very just ' +
    'one all any some more most other such only own same each both few much many'
  ).split(' '),
);

export interface DisplayWord {
  /** Sequential id: the index of the word element on screen. */
  id: number;
  /** The text as written (with punctuation). */
  text: string;
  /** Range of tokens for this word: [tokenStart, tokenEnd). Empty for pure punctuation. */
  tokenStart: number;
  tokenEnd: number;
  section: number;
}

export interface AlignToken {
  norm: string;
  key: string;
  /** False for stopwords (weak evidence). */
  content: boolean;
  /** Id of the DisplayWord this token came from. */
  word: number;
  section: number;
}

export interface ScriptIndex {
  words: DisplayWord[];
  tokens: AlignToken[];
  /** For each section, the index of its first token (-1 if it has none). */
  sectionFirstToken: number[];
  /** For each section, the index of its last token (-1 if it has none). */
  sectionLastToken: number[];
}

export interface WordPiece {
  /** Whitespace before the word. */
  lead: string;
  word: string;
}

/** Split text into words, keeping the whitespace so rendering can reproduce the text exactly. */
export function splitWords(text: string): { pieces: WordPiece[]; tail: string } {
  const pieces: WordPiece[] = [];
  const re = /(\s*)(\S+)/g;
  let end = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    pieces.push({ lead: m[1], word: m[2] });
    end = m.index + m[0].length;
  }
  return { pieces, tail: text.slice(end) };
}

/** Visit every run of spoken text (headings and cue chips are not spoken), in display order. */
export function walkSpokenText(parsed: ParsedScript, visit: (sectionIndex: number, text: string) => void): void {
  const inlines = (sec: number, list: Inline[]) => {
    for (const i of list) if (i.kind === 'text') visit(sec, i.text);
  };
  for (const s of parsed.sections) {
    for (const b of s.blocks) {
      if (b.kind === 'paragraph') for (const line of b.lines) inlines(s.index, line);
      else if (b.kind === 'list') for (const item of b.items) inlines(s.index, item);
    }
  }
}

export function buildScriptIndex(parsed: ParsedScript): ScriptIndex {
  const words: DisplayWord[] = [];
  const tokens: AlignToken[] = [];
  const first = new Array<number>(parsed.sections.length).fill(-1);
  const last = new Array<number>(parsed.sections.length).fill(-1);

  walkSpokenText(parsed, (section, text) => {
    for (const piece of splitWords(text).pieces) {
      const toks = normalizeWord(piece.word);
      const id = words.length;
      words.push({ id, text: piece.word, tokenStart: tokens.length, tokenEnd: tokens.length + toks.length, section });
      for (const norm of toks) {
        if (first[section] < 0) first[section] = tokens.length;
        last[section] = tokens.length;
        tokens.push({ norm, key: phoneticKey(norm), content: !STOPWORDS.has(norm), word: id, section });
      }
    }
  });

  return { words, tokens, sectionFirstToken: first, sectionLastToken: last };
}

/**
 * Words worth telling the recogniser about: names, numbers and long, unusual words
 * that an off-the-shelf model is likely to mishear ("Gulabari", "Dazzl").
 */
export function suggestPhrases(index: ScriptIndex, max = 60): string[] {
  const counts = new Map<string, number>();
  const bump = (w: string) => counts.set(w, (counts.get(w) ?? 0) + 1);

  index.words.forEach((w, i) => {
    const bare = w.text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    if (bare.length < 3) return;
    const lower = bare.toLowerCase();
    if (STOPWORDS.has(lower)) return;

    const prevText = i > 0 ? index.words[i - 1].text : '';
    const sentenceStart = i === 0 || /[.!?:]["')\]]*$/.test(prevText);
    const capitalised = /^\p{Lu}/u.test(bare);
    const mixedCase = /\p{Ll}\p{Lu}/u.test(bare) || /^\p{Lu}{2,}$/u.test(bare);

    if ((capitalised && !sentenceStart) || mixedCase || bare.length >= 10) bump(bare);
  });

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, max)
    .map(([w]) => w);
}
