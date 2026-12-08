/**
 * Speaker notes to script.
 *
 * Takes the slides of a presentation (title, speaker notes, whether the slide is skipped) and
 * writes a GazePrompter script: one `## Slide N: Title` section per slide with its notes, so
 * the script jumps with the slides and voice can change them. Reading the file itself (a .pptx
 * downloaded from Google Slides or PowerPoint) happens in the web app.
 */

export interface NoteRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
}

export interface NoteParagraph {
  runs: NoteRun[];
  bullet: boolean;
}

export interface DeckSlide {
  /** The slide's title placeholder text ('' if none). */
  title: string;
  paragraphs: NoteParagraph[];
  /** Skipped ("hidden") in the presentation. */
  hidden: boolean;
}

export interface NotesScript {
  text: string;
  /** Number of slides written to the script. */
  slides: number;
  /** Slide numbers (as written) that had no notes. */
  withoutNotes: number[];
  /** True if at least one slide had notes. */
  hasNotes: boolean;
}

/** One line of plain text: no line breaks, no leading characters that would turn it into a heading. */
function clean(text: string): string {
  return text
    .replace(/[\u000b\r\n\t]+/g, ' ')
    .replace(/ /g, ' ')
    .replace(/ {2,}/g, ' ');
}

/** Runs to one line of the script's Markdown-ish text, keeping bold and italic. */
function runsToLine(runs: NoteRun[]): string {
  let out = '';
  for (const r of runs) {
    const text = clean(r.text);
    if (!text) continue;
    const core = text.trim();
    if (!core || (!r.bold && !r.italic)) {
      out += text;
      continue;
    }
    // Keep the spaces outside the markers, or "**word**" would swallow its neighbours' spacing.
    const lead = text.slice(0, text.indexOf(core));
    const trail = text.slice(text.indexOf(core) + core.length);
    const mark = r.bold && r.italic ? '***' : r.bold ? '**' : '*';
    out += `${lead}${mark}${core}${mark}${trail}`;
  }
  // A line that starts with # would become a heading and break the slide sections.
  return out.trim().replace(/^#+\s*/, '');
}

export function notesToScript(
  slides: DeckSlide[],
  opts: { includeHidden: boolean; deckTitle?: string },
): NotesScript {
  const lines: string[] = [];
  const title = clean(opts.deckTitle ?? '').trim().replace(/^#+\s*/, '');
  if (title) lines.push(`# ${title}`, '');

  let n = 0;
  const withoutNotes: number[] = [];
  for (const slide of slides) {
    if (slide.hidden && !opts.includeHidden) continue;
    n++;
    const name = clean(slide.title).trim().replace(/^#+\s*/, '').slice(0, 80);
    lines.push(name ? `## Slide ${n}: ${name}` : `## Slide ${n}`);

    const body: string[] = [];
    let blankPending = false;
    for (const p of slide.paragraphs) {
      const line = runsToLine(p.runs);
      if (!line) {
        blankPending = body.length > 0;
        continue;
      }
      if (blankPending) body.push('');
      blankPending = false;
      body.push(p.bullet ? `- ${line}` : line);
    }
    if (body.length === 0) withoutNotes.push(n);
    lines.push(...body, '');
  }

  return {
    text: `${lines.join('\n').trimEnd()}\n`,
    slides: n,
    withoutNotes,
    hasNotes: n > withoutNotes.length,
  };
}

/**
 * Should skipped slides be numbered? Only if the PDF of the same deck has a page for them.
 * With no PDF to compare against, assume they are left out (as in a presentation).
 */
export function includeHiddenFor(slides: DeckSlide[], pdfPages: number | null): boolean {
  if (pdfPages === null) return false;
  const all = slides.length;
  const shown = slides.filter((s) => !s.hidden).length;
  if (pdfPages === all && pdfPages !== shown) return true;
  return false;
}
