#!/usr/bin/env python3
"""
End-to-end test for importing speaker notes from a .pptx (Google Slides: File -> Download ->
Microsoft PowerPoint) together with the PDF of the same slides (v0.4).

The .pptx files are made with python-pptx, shaped like a Google Slides export (titles, notes in the
body placeholder, bold runs, bullets, a skipped slide). Needs a saved calibration (GP_STATE).

    pip install playwright python-pptx reportlab
    python3 apps/web/e2e/notes_import.py
"""
import copy
import os
import sys
import tempfile
import time

from lxml import etree
from playwright.sync_api import sync_playwright
from pptx import Presentation
from pptx.util import Inches
from reportlab.pdfgen import canvas as rl

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gp_sim import SIM as SYNTH  # noqa: E402

URL = os.environ.get('GP_URL', 'http://localhost:4173/?debug&fakevoice')
SHOTS = os.environ.get('GP_SHOTS', 'e2e-shots')
STATE = os.environ.get('GP_STATE', os.path.join(SHOTS, 'state.json'))
CHROME_PATH = os.environ.get('CHROME_PATH')
os.makedirs(SHOTS, exist_ok=True)
W, H = 1280, 720
logs, results, external = [], [], []
A = 'http://schemas.openxmlformats.org/drawingml/2006/main'


def check(name, ok, detail=''):
    results.append((name, ok, detail))
    print(('PASS' if ok else 'FAIL'), name, detail)


def wait_until(fn, timeout=8.0, step=0.1):
    end = time.time() + timeout
    while time.time() < end:
        try:
            v = fn()
            if v:
                return v
        except Exception:  # noqa: BLE001
            pass
        time.sleep(step)
    return False


def make_pptx(path, slides, title='Ops review'):
    """slides: list of (title, [paragraph specs], hidden). A spec is a str, ('bold', str) parts list, or ('-', str) bullet."""
    prs = Presentation()
    prs.core_properties.title = title
    layout = prs.slide_layouts[5]  # title only
    for stitle, notes, hidden in slides:
        s = prs.slides.add_slide(layout)
        s.shapes.title.text = stitle
        if hidden:
            s._element.set('show', '0')
        if notes is None:
            continue
        tf = s.notes_slide.notes_text_frame
        tf.clear()
        for i, spec in enumerate(notes):
            p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            if isinstance(spec, str):
                p.text = spec
            elif spec[0] == '-':
                p.text = spec[1]
                pPr = p._p.get_or_add_pPr()
                bu = etree.SubElement(pPr, f'{{{A}}}buChar')
                bu.set('char', '•')
            else:
                for bold, text in spec[1]:
                    r = p.add_run()
                    r.text = text
                    r.font.bold = bold
    prs.save(path)


def make_pdf(path, pages):
    c = rl.Canvas(path, pagesize=(960, 540))
    for i in range(pages):
        c.setFillColorRGB(0.1 + 0.2 * i, 0.3, 0.5)
        c.rect(0, 0, 960, 540, fill=1, stroke=0)
        c.setFillColorRGB(1, 1, 1)
        c.setFont('Helvetica-Bold', 48)
        c.drawString(60, 270, f'Page {i + 1}')
        c.showPage()
    c.save()


DECK = [
    ('Welcome', ['Good morning, everyone, and thank you for making the time.', 'Today I will walk you through three things.'], False),
    ('Backup numbers', ['Only show this if someone asks.'], True),
    ('The problem', [('b', [(False, 'Orders arrived on time, but materials were '), (True, 'not'), (False, '.')]), ('-', 'idle crews'), ('-', 'rush shipments'), '[PAUSE] So we asked why.'], False),
    ('Next steps', None, False),
]


def main():
    tmp = tempfile.mkdtemp(prefix='gp-notes-')
    deck = os.path.join(tmp, 'Ops review.pptx')
    make_pptx(deck, DECK)
    pdf3 = os.path.join(tmp, 'Ops review.pdf')
    make_pdf(pdf3, 3)
    pdf4 = os.path.join(tmp, 'Ops review with skipped.pdf')
    make_pdf(pdf4, 4)
    pdf5 = os.path.join(tmp, 'Another deck.pdf')
    make_pdf(pdf5, 5)
    bare = os.path.join(tmp, 'No notes.pptx')
    make_pptx(bare, [('Only a title', None, False), ('Another', None, False)])
    broken = os.path.join(tmp, 'Broken.pptx')
    with open(broken, 'w') as f:
        f.write('not a zip file')

    with sync_playwright() as p:
        launch = dict(headless=True, args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--no-sandbox',
                                           '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        browser = p.chromium.launch(executable_path=CHROME_PATH, **launch) if CHROME_PATH else p.chromium.launch(channel='chrome', **launch)
        ctx = browser.new_context(viewport={'width': W, 'height': H}, permissions=['camera'],
                                  **({'storage_state': STATE} if os.path.exists(STATE) else {}))
        page = ctx.new_page()
        ctx.on('request', lambda r: external.append(r.url) if ('localhost' not in r.url and '127.0.0.1' not in r.url and not r.url.startswith(('blob:', 'data:'))) else None)
        page.on('console', lambda m: logs.append((m.type, m.text)))
        page.on('pageerror', lambda e: logs.append(('pageerror', str(e))))
        page.goto(URL)
        if page.is_visible('button:has-text("Remove slides")'):
            page.click('button:has-text("Remove slides")')
        page.click('button:has-text("Use sample script")')
        sample = page.input_value('textarea')
        inp = 'input[accept*="pptx"]'
        status = '.notes-status'

        check('Slides card explains the Google Slides route', 'Microsoft PowerPoint (.pptx)' in page.inner_text('.setup'))
        check('the file picker takes several files', page.get_attribute(inp, 'multiple') is not None)

        # ---- notes alone ----
        page.set_input_files(inp, deck)
        ok = wait_until(lambda: page.is_visible(status) and 'speaker notes' in page.inner_text(status))
        check('notes alone replace the script', bool(ok), page.inner_text(status) if page.is_visible(status) else '')
        txt = page.input_value('textarea')
        check('the script has a heading per slide with the slide titles',
              '## Slide 1: Welcome' in txt and '## Slide 2: The problem' in txt and '## Slide 3: Next steps' in txt, txt[:300].replace('\n', ' / '))
        check('the skipped slide is left out (no PDF to compare against yet)', 'Backup numbers' not in txt and 'left out' in page.inner_text(status))
        check('bold, bullets and cues come through', 'materials were **not**.' in txt and '- idle crews\n- rush shipments' in txt and '[PAUSE] So we asked why.' in txt, txt)
        check('the deck title becomes the script title', txt.startswith('# Ops review\n'))
        check('slides without notes are listed', 'Slide 3 had no notes' in page.inner_text(status), page.inner_text(status))
        check('it asks for the PDF next', 'Now load the PDF' in page.inner_text(status))
        check('script stats update', '3 sections' in page.inner_text('.setup') or '4 sections' in page.inner_text('.setup'))

        # ---- undo ----
        page.click('.notes-status button:has-text("Undo")')
        check('Undo brings the previous script back', page.input_value('textarea') == sample)

        # ---- notes and PDF together ----
        page.set_input_files(inp, [pdf3, deck])
        ok = wait_until(lambda: '3 slides' in page.inner_text('.slides-box') and 'speaker notes' in page.inner_text(status), 15)
        check('PDF and notes chosen together: both load', bool(ok), page.inner_text('.slides-box').replace('\n', ' | '))
        check('every slide matches a part of the script', 'Every slide has a matching part' in page.inner_text('.slides-box'), page.inner_text('.slides-box'))
        check('no request for the PDF this time', 'Now load the PDF' not in page.inner_text(status))
        page.screenshot(path=f'{SHOTS}/40-notes-imported.png', full_page=True)

        # A PDF that includes the skipped slide: the skipped slide gets a number too.
        page.set_input_files(inp, [deck, pdf4])
        wait_until(lambda: '4 slides' in page.inner_text('.slides-box'), 15)
        txt = page.input_value('textarea')
        check('when the PDF has a page for the skipped slide, it is numbered too',
              '## Slide 2: Backup numbers' in txt and '## Slide 3: The problem' in txt and 'Every slide has a matching part' in page.inner_text('.slides-box'), txt[:200].replace('\n', ' / '))

        # A mismatched deck is flagged.
        page.set_input_files(inp, pdf3)
        wait_until(lambda: '3 slides' in page.inner_text('.slides-box'), 15)
        page.set_input_files(inp, bare)
        ok = wait_until(lambda: 'no speaker notes' in page.inner_text(status))
        check('a deck without notes leaves the script alone', bool(ok) and page.input_value('textarea') == txt, page.inner_text(status))
        page.set_input_files(inp, [pdf5, deck])
        ok = wait_until(lambda: '5 slides' in page.inner_text('.slides-box') and 'same deck' in page.inner_text(status), 15)
        check('a notes file that does not match the PDF is flagged', bool(ok), page.inner_text(status))
        page.set_input_files(inp, broken)
        ok = wait_until(lambda: page.is_visible('.notice') and 'PowerPoint' in page.inner_text('.notice'))
        check('a broken .pptx gets a clear message', bool(ok), page.inner_text('.notice') if page.is_visible('.notice') else '')

        # ---- presenting with the imported script ----
        page.set_input_files(inp, [pdf3, deck])
        wait_until(lambda: '3 slides' in page.inner_text('.slides-box') and 'Every slide' in page.inner_text('.slides-box'), 15)
        page.click('button:has-text("Enable camera")')
        page.wait_for_function("[...document.querySelectorAll('button')].some(b => b.textContent.includes('Camera on'))", timeout=120000)
        page.evaluate(SYNTH)
        page.evaluate('window.__vg.on = true; window.__vg.x = 0.5; window.__vg.y = 0.12')
        if 'Saved calibration' in page.inner_text('.setup'):
            page.click('button:has-text("Start presenting")')
            page.wait_for_selector('.present.has-slides', timeout=10000)
            time.sleep(0.6)
            check('the panel shows the first slide\'s notes', 'Good morning' in page.inner_text('.panel'))
            page.keyboard.press('ArrowRight')
            time.sleep(1.0)
            top = page.evaluate("""() => { const vp = document.querySelector('.panel-viewport').getBoundingClientRect();
              const hd = [...document.querySelectorAll('.script-heading')].find(e => e.textContent.includes('The problem'));
              return hd ? hd.getBoundingClientRect().top - vp.top : null; }""")
            check('→ brings that slide\'s notes into view', top is not None and -5 < top < 200, str(top))
            page.keyboard.press('Escape')
        else:
            check('presenting check needs a saved calibration (run slides_voice.py first)', False)
        browser.close()

    errors = [(t, m) for t, m in logs if t in ('error', 'pageerror') and 'XNNPACK' not in m and 'Content Security Policy' not in m]
    check('no third-party network requests', not external, str(external[:3]))
    check('no unexpected console errors', not errors, str(errors[:3]))
    failed = [r for r in results if not r[1]]
    print(f'\n{len(results) - len(failed)}/{len(results)} checks passed')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
