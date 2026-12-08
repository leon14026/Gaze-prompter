import { describe, expect, it } from 'vitest';
import { includeHiddenFor, notesToScript, type DeckSlide } from './notes';
import { parseScript, sectionForSlide } from './script';

const p = (text: string, extra: Partial<{ bold: boolean; italic: boolean; bullet: boolean }> = {}) => ({
  runs: [{ text, bold: extra.bold, italic: extra.italic }],
  bullet: !!extra.bullet,
});

const deck: DeckSlide[] = [
  { title: 'Quarterly update', paragraphs: [p('Good morning, everyone.'), p('Thanks for coming.')], hidden: false },
  { title: 'Backup data', paragraphs: [p('Only if asked.')], hidden: true },
  {
    title: 'The problem',
    paragraphs: [
      { runs: [{ text: 'Materials were ' }, { text: 'late', bold: true }, { text: '.' }], bullet: false },
      p(''),
      p('idle crews', { bullet: true }),
      p('rush shipments', { bullet: true }),
      p('# not a heading'),
      p('[PAUSE] So we asked why.'),
    ],
    hidden: false,
  },
  { title: '', paragraphs: [], hidden: false },
];

describe('speaker notes to script', () => {
  it('writes one "## Slide N: Title" section per slide, skipping hidden slides', () => {
    const r = notesToScript(deck, { includeHidden: false, deckTitle: 'Ops review' });
    expect(r.text).toContain('# Ops review\n');
    expect(r.text).toContain('## Slide 1: Quarterly update\nGood morning, everyone.\nThanks for coming.\n');
    expect(r.text).toContain('## Slide 2: The problem\n');
    expect(r.text).not.toContain('Only if asked');
    expect(r.text).toContain('## Slide 3\n');
    expect(r.slides).toBe(3);
    expect(r.withoutNotes).toEqual([3]);
    expect(r.hasNotes).toBe(true);
  });

  it('keeps bold, bullets, paragraph breaks and cues, and never lets notes create headings', () => {
    const r = notesToScript(deck, { includeHidden: false });
    expect(r.text).toContain('Materials were **late**.\n\n- idle crews\n- rush shipments\nnot a heading\n[PAUSE] So we asked why.');
    const parsed = parseScript(r.text);
    expect(parsed.sections.map((s) => s.slide)).toEqual([1, 2, 3]);
  });

  it('the result links each slide to its part of the script', () => {
    const parsed = parseScript(notesToScript(deck, { includeHidden: true }).text);
    for (let s = 1; s <= 4; s++) expect(sectionForSlide(parsed, s)).not.toBeNull();
    expect(parsed.sections[1].title).toBe('Slide 2: Backup data');
  });

  it('numbers skipped slides only when the PDF has pages for them', () => {
    expect(includeHiddenFor(deck, 4)).toBe(true);
    expect(includeHiddenFor(deck, 3)).toBe(false);
    expect(includeHiddenFor(deck, null)).toBe(false);
    expect(includeHiddenFor(deck, 7)).toBe(false);
  });

  it('reports a deck with no notes at all', () => {
    const r = notesToScript([{ title: 'A', paragraphs: [], hidden: false }], { includeHidden: false });
    expect(r.hasNotes).toBe(false);
  });

  it('cleans odd whitespace and vertical tabs from Google exports', () => {
    const r = notesToScript([{ title: 'Line\u000bbreak', paragraphs: [p('one\u000btwo  three')], hidden: false }], { includeHidden: false });
    expect(r.text).toContain('## Slide 1: Line break\none two three');
  });
});
