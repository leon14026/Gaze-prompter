/**
 * Reads speaker notes from a .pptx file (Google Slides: File → Download → Microsoft PowerPoint).
 * Everything happens in the browser: the file is unzipped and its XML read with DOMParser.
 * Only text is taken (slide titles, notes, bold/italic, bullets, skipped slides); nothing is run.
 */
import { unzipSync } from 'fflate';
import type { DeckSlide, NoteParagraph, NoteRun } from '@gazeprompter/core';

const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

export interface PptxNotes {
  /** Presentation title from the file's properties, if any. */
  title: string;
  slides: DeckSlide[];
}

/** Elements by local name, whatever their namespace prefix. */
function all(el: Element | Document, name: string): Element[] {
  return Array.from(el.getElementsByTagNameNS('*', name));
}

function first(el: Element | Document, name: string): Element | null {
  return el.getElementsByTagNameNS('*', name)[0] ?? null;
}

/** Direct children with this local name. */
function kids(el: Element, name: string): Element[] {
  return Array.from(el.children).filter((c) => c.localName === name);
}

/** Resolve a relationship target against the folder of the part that refers to it. */
function resolve(fromPart: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = fromPart.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.' && seg !== '') parts.push(seg);
  }
  return parts.join('/');
}

function relsPath(part: string): string {
  const i = part.lastIndexOf('/');
  return `${part.slice(0, i)}/_rels/${part.slice(i + 1)}.rels`;
}

export async function readPptxNotes(data: ArrayBuffer): Promise<PptxNotes> {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(data), {
      // Only the XML we need: skip images and media (they can be large).
      filter: (f) => f.name.endsWith('.xml') || f.name.endsWith('.rels'),
    });
  } catch {
    throw new Error('That file is not a PowerPoint (.pptx) file. In Google Slides use File → Download → Microsoft PowerPoint.');
  }
  const decoder = new TextDecoder();
  const parser = new DOMParser();
  const xml = (path: string): Document | null => {
    const bytes = files[path];
    if (!bytes) return null;
    const doc = parser.parseFromString(decoder.decode(bytes), 'application/xml');
    return doc.getElementsByTagName('parsererror').length ? null : doc;
  };
  const rels = (part: string): Map<string, { target: string; type: string }> => {
    const m = new Map<string, { target: string; type: string }>();
    const doc = xml(relsPath(part));
    if (!doc) return m;
    for (const r of all(doc, 'Relationship')) {
      const id = r.getAttribute('Id');
      const target = r.getAttribute('Target');
      if (id && target) m.set(id, { target: resolve(part, target), type: r.getAttribute('Type') ?? '' });
    }
    return m;
  };

  const presPart = 'ppt/presentation.xml';
  const pres = xml(presPart);
  if (!pres) {
    throw new Error('That file is not a PowerPoint (.pptx) file. In Google Slides use File → Download → Microsoft PowerPoint.');
  }
  const presRels = rels(presPart);

  const slides: DeckSlide[] = [];
  for (const sldId of all(pres, 'sldId')) {
    const rid = sldId.getAttributeNS(R_NS, 'id') ?? sldId.getAttribute('r:id');
    const rel = rid ? presRels.get(rid) : undefined;
    if (!rel) continue;
    const slideDoc = xml(rel.target);
    if (!slideDoc) continue;
    const root = slideDoc.documentElement;
    const hidden = root.getAttribute('show') === '0';

    const title = shapesWithPlaceholder(slideDoc, ['title', 'ctrTitle'])
      .map((sp) => paragraphsOf(sp).map((p) => p.runs.map((r) => r.text).join('')).join(' '))
      .join(' ')
      .trim();

    let paragraphs: NoteParagraph[] = [];
    const notesRel = [...rels(rel.target).values()].find((r) => r.type.endsWith('/notesSlide'));
    const notesDoc = notesRel ? xml(notesRel.target) : null;
    if (notesDoc) {
      for (const sp of shapesWithPlaceholder(notesDoc, ['body'])) paragraphs = paragraphs.concat(paragraphsOf(sp));
    }
    slides.push({ title, paragraphs, hidden });
  }
  if (slides.length === 0) throw new Error('No slides were found in that PowerPoint file.');

  const core = xml('docProps/core.xml');
  const deckTitle = core ? (first(core, 'title')?.textContent ?? '').trim() : '';
  return { title: deckTitle, slides };
}

/** Shapes whose placeholder type is one of `types`. */
function shapesWithPlaceholder(doc: Document, types: string[]): Element[] {
  return all(doc, 'sp').filter((sp) => {
    const ph = first(sp, 'ph');
    return !!ph && types.includes(ph.getAttribute('type') ?? '');
  });
}

/** Text paragraphs of a shape, with bold/italic runs, bullets and line breaks. */
function paragraphsOf(sp: Element): NoteParagraph[] {
  const body = first(sp, 'txBody');
  if (!body) return [];
  const out: NoteParagraph[] = [];
  for (const p of kids(body, 'p')) {
    const pPr = kids(p, 'pPr')[0];
    const bullet = !!pPr && (kids(pPr, 'buChar').length > 0 || kids(pPr, 'buAutoNum').length > 0);
    let runs: NoteRun[] = [];
    const push = () => {
      out.push({ runs, bullet });
      runs = [];
    };
    for (const c of Array.from(p.children)) {
      if (c.localName === 'r' || c.localName === 'fld') {
        const rPr = kids(c, 'rPr')[0];
        const on = (a: string) => rPr?.getAttribute(a) === '1' || rPr?.getAttribute(a) === 'true';
        runs.push({ text: kids(c, 't')[0]?.textContent ?? '', bold: on('b'), italic: on('i') });
      } else if (c.localName === 'br') {
        push();
      }
    }
    push();
  }
  return out;
}
