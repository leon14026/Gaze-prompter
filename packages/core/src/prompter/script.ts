/**
 * A tiny Markdown-ish script parser.
 *
 *  - `## Heading` starts a new section. `## Slide 3` ties a section to slide 3.
 *  - Blank lines separate paragraphs; single line breaks are kept (one sentence per line is common).
 *  - `-` / `*` bullets, `**bold**`, `*italic*`.
 *  - Cue tags [PAUSE] [CLICK] [SLOW] become chips.
 *
 * The parser produces data only (no HTML), so the UI renders it with textContent
 * and user text can never inject markup.
 */

export type Cue = 'PAUSE' | 'CLICK' | 'SLOW';

export type Inline =
  | { kind: 'text'; text: string; bold?: boolean; italic?: boolean }
  | { kind: 'cue'; cue: Cue };

export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; inlines: Inline[] }
  | { kind: 'paragraph'; lines: Inline[][] }
  | { kind: 'list'; items: Inline[][] };

export interface Section {
  index: number;
  /** Plain-text title ('' for text before the first ## heading). */
  title: string;
  /** Slide number if the heading looks like "Slide N". */
  slide: number | null;
  blocks: Block[];
}

export interface ParsedScript {
  sections: Section[];
  wordCount: number;
}

const CUE_RE = /\[(PAUSE|CLICK|SLOW)\]/gi;
const INLINE_RE = /\*\*(.+?)\*\*|\*(.+?)\*|\[(PAUSE|CLICK|SLOW)\]/gi;

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  INLINE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_RE.exec(src)) !== null) {
    if (m.index > last) out.push({ kind: 'text', text: src.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ kind: 'text', text: m[1], bold: true });
    else if (m[2] !== undefined) out.push({ kind: 'text', text: m[2], italic: true });
    else if (m[3] !== undefined) out.push({ kind: 'cue', cue: m[3].toUpperCase() as Cue });
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push({ kind: 'text', text: src.slice(last) });
  return out;
}

export function inlineText(inlines: Inline[]): string {
  return inlines.map((i) => (i.kind === 'text' ? i.text : '')).join('');
}

/** Number of spoken words in a script (cue tags and markdown symbols excluded). */
export function countWords(src: string): number {
  const cleaned = src
    .replace(CUE_RE, ' ')
    .replace(/^#{1,3}\s.*$/gm, ' ') // headings are not spoken
    .replace(/[*_`>#-]/g, ' ');
  const words = cleaned.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu);
  return words ? words.length : 0;
}

export function parseScript(src: string): ParsedScript {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const sections: Section[] = [];
  let current: Section | null = null;
  let para: Inline[][] = [];
  let list: Inline[][] = [];

  const ensureSection = (): Section => {
    if (!current) {
      current = { index: sections.length, title: '', slide: null, blocks: [] };
      sections.push(current);
    }
    return current;
  };
  const flushPara = () => {
    if (para.length) ensureSection().blocks.push({ kind: 'paragraph', lines: para });
    para = [];
  };
  const flushList = () => {
    if (list.length) ensureSection().blocks.push({ kind: 'list', items: list });
    list = [];
  };
  const flush = () => {
    flushPara();
    flushList();
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);

    if (heading) {
      flush();
      const level = heading[1].length as 1 | 2 | 3;
      const inlines = parseInline(heading[2].trim());
      if (level === 2) {
        const title = inlineText(inlines).trim();
        const slideMatch = /^slide\s+(\d+)/i.exec(title);
        current = { index: sections.length, title, slide: slideMatch ? Number(slideMatch[1]) : null, blocks: [] };
        sections.push(current);
      }
      ensureSection().blocks.push({ kind: 'heading', level, inlines });
    } else if (bullet) {
      flushPara();
      list.push(parseInline(bullet[1]));
    } else if (line.trim() === '') {
      flush();
    } else {
      flushList();
      para.push(parseInline(line.trim()));
    }
  }
  flush();

  return { sections, wordCount: countWords(src) };
}

/** Rough speaking time in minutes at a given pace. */
export function estimateMinutes(wordCount: number, wordsPerMinute = 130): number {
  return wordCount / wordsPerMinute;
}

/**
 * Which script section goes with slide `slide` (1-based)?
 * Uses "## Slide N" headings when the script has them; otherwise the titled sections in order.
 * Returns null when nothing matches (the script then stays where it is).
 */
export function sectionForSlide(parsed: ParsedScript, slide: number): number | null {
  const numbered = parsed.sections.filter((s) => s.slide !== null);
  if (numbered.length > 0) return numbered.find((s) => s.slide === slide)?.index ?? null;
  const titled = parsed.sections.filter((s) => s.title !== '');
  return titled[slide - 1]?.index ?? null;
}

/** The slide a section belongs to (the inverse of sectionForSlide), or null. */
export function slideForSection(parsed: ParsedScript, sectionIndex: number): number | null {
  const sec = parsed.sections[sectionIndex];
  if (!sec) return null;
  if (parsed.sections.some((s) => s.slide !== null)) return sec.slide;
  if (sec.title === '') return null;
  return parsed.sections.filter((s) => s.title !== '').findIndex((s) => s.index === sectionIndex) + 1;
}
