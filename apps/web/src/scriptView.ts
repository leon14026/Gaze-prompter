import { splitWords, type Block, type Inline, type ParsedScript } from '@gazeprompter/core';
import { h } from './dom';

/**
 * Renders the parsed script. Every spoken word gets its own <span class="w">, created in the
 * same order the core walks the script, so span n is word n of the script index (used by voice following).
 */
export interface RenderedScript {
  root: HTMLElement;
  /** One element per parsed section, for jumping between sections. */
  sections: HTMLElement[];
  /** One element per spoken word, in order. */
  words: HTMLElement[];
}

export function renderScript(parsed: ParsedScript): RenderedScript {
  const root = h('div', { class: 'script' });
  const sections: HTMLElement[] = [];
  const words: HTMLElement[] = [];

  /** Text -> text nodes and word spans. Headings pass spoken=false and get plain text. */
  const textNodes = (text: string, spoken: boolean): Node[] => {
    if (!spoken) return [document.createTextNode(text)];
    const out: Node[] = [];
    const { pieces, tail } = splitWords(text);
    for (const p of pieces) {
      if (p.lead) out.push(document.createTextNode(p.lead));
      const span = h('span', { class: 'w' }, p.word);
      words.push(span);
      out.push(span);
    }
    if (tail) out.push(document.createTextNode(tail));
    return out;
  };

  const renderInlines = (inlines: Inline[], spoken: boolean): Node[] =>
    inlines.flatMap((i): Node[] => {
      if (i.kind === 'cue') return [h('span', { class: `cue cue-${i.cue.toLowerCase()}` }, i.cue)];
      const nodes = textNodes(i.text, spoken);
      if (i.bold) return [h('strong', null, ...nodes)];
      if (i.italic) return [h('em', null, ...nodes)];
      return nodes;
    });

  const renderBlock = (b: Block): HTMLElement => {
    switch (b.kind) {
      case 'heading': {
        const tag = (['h1', 'h2', 'h3'] as const)[b.level - 1];
        return h(tag, { class: 'script-heading' }, ...renderInlines(b.inlines, false));
      }
      case 'paragraph': {
        const p = h('p');
        b.lines.forEach((line, i) => {
          if (i > 0) p.appendChild(document.createElement('br'));
          for (const n of renderInlines(line, true)) p.appendChild(n);
        });
        return p;
      }
      case 'list':
        return h('ul', null, ...b.items.map((item) => h('li', null, ...renderInlines(item, true))));
    }
  };

  if (parsed.sections.length === 0) {
    root.appendChild(h('p', { class: 'script-empty' }, 'Your script is empty. Press Esc, then paste or load one.'));
    return { root, sections, words };
  }

  for (const s of parsed.sections) {
    const el = h('section', { class: 'script-section' }, ...s.blocks.map(renderBlock));
    sections.push(el);
    root.appendChild(el);
  }
  // Trailing space so the last line can rise to the reading area.
  root.appendChild(h('div', { class: 'script-end' }, '— end —'));
  return { root, sections, words };
}
