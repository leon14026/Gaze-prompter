import type { Block, Inline, ParsedScript } from '@gazeprompter/core';
import { h } from './dom';

function renderInlines(inlines: Inline[]): Node[] {
  return inlines.map((i) => {
    if (i.kind === 'cue') return h('span', { class: `cue cue-${i.cue.toLowerCase()}` }, i.cue);
    if (i.bold) return h('strong', null, i.text);
    if (i.italic) return h('em', null, i.text);
    return document.createTextNode(i.text);
  });
}

function renderBlock(b: Block): HTMLElement {
  switch (b.kind) {
    case 'heading': {
      const tag = (['h1', 'h2', 'h3'] as const)[b.level - 1];
      return h(tag, { class: 'script-heading' }, ...renderInlines(b.inlines));
    }
    case 'paragraph': {
      const p = h('p');
      b.lines.forEach((line, i) => {
        if (i > 0) p.appendChild(document.createElement('br'));
        for (const n of renderInlines(line)) p.appendChild(n);
      });
      return p;
    }
    case 'list':
      return h('ul', null, ...b.items.map((item) => h('li', null, ...renderInlines(item))));
  }
}

export interface RenderedScript {
  root: HTMLElement;
  /** One element per parsed section, for jumping between sections. */
  sections: HTMLElement[];
}

export function renderScript(parsed: ParsedScript): RenderedScript {
  const root = h('div', { class: 'script' });
  const sections: HTMLElement[] = [];

  if (parsed.sections.length === 0) {
    root.appendChild(h('p', { class: 'script-empty' }, 'Your script is empty. Press Esc, then paste or load one.'));
    return { root, sections };
  }

  for (const s of parsed.sections) {
    const el = h('section', { class: 'script-section' }, ...s.blocks.map(renderBlock));
    sections.push(el);
    root.appendChild(el);
  }
  // Trailing space so the last line can rise to the reading area.
  root.appendChild(h('div', { class: 'script-end' }, '— end —'));
  return { root, sections };
}
