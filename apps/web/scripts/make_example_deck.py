#!/usr/bin/env python3
"""
Builds public/example-slides.pdf: a 4-slide, 16:9 example deck that matches the sample script
(src/sample.ts), so "Use example slides" + "Use sample script" works out of the box.

    pip install reportlab
    python3 apps/web/scripts/make_example_deck.py

The chart numbers are made up for the example.
"""
import os

from reportlab.pdfgen import canvas

W, H = 960, 540
OUT = os.path.join(os.path.dirname(__file__), '..', 'public', 'example-slides.pdf')

BG = (0.059, 0.078, 0.125)
CARD = (0.102, 0.133, 0.208)
TEXT = (0.93, 0.95, 0.98)
MUTED = (0.55, 0.61, 0.69)
ACCENT = (0.49, 0.83, 0.99)
WARN = (0.98, 0.75, 0.25)
BAR = (0.30, 0.38, 0.50)
TOTAL = 4


def fill(c, rgb):
    c.setFillColorRGB(*rgb)


def base(c, n, title):
    fill(c, BG)
    c.rect(0, 0, W, H, fill=1, stroke=0)
    fill(c, ACCENT)
    c.rect(0, H - 8, W, 8, fill=1, stroke=0)
    c.setFont('Helvetica', 14)
    fill(c, MUTED)
    c.drawString(56, 28, 'Quarterly update')
    c.drawRightString(W - 56, 28, f'{n} / {TOTAL}')
    if title:
        c.setFont('Helvetica-Bold', 22)
        fill(c, ACCENT)
        c.drawString(56, H - 72, title.upper())


def title_slide(c):
    base(c, 1, '')
    fill(c, ACCENT)
    c.setFont('Helvetica-Bold', 16)
    c.drawString(72, 340, 'OPERATIONS REVIEW')
    fill(c, TEXT)
    c.setFont('Helvetica-Bold', 84)
    c.drawString(68, 250, 'Quarterly update')
    fill(c, MUTED)
    c.setFont('Helvetica', 26)
    c.drawString(72, 196, 'What we set out to do, what happened, what comes next')
    c.setFont('Helvetica', 14)
    c.drawString(72, 70, 'Example deck for GazePrompter: pair it with the sample script')


def problem_slide(c):
    base(c, 2, 'The problem')
    fill(c, TEXT)
    c.setFont('Helvetica-Bold', 46)
    c.drawString(56, 372, 'Orders arrived on time.')
    fill(c, WARN)
    c.drawString(56, 316, 'Materials did not.')
    items = [('Idle crews', 'waiting on parts'), ('3x cost', 'for rush shipments'), ('A growing pile', 'of urgent requests')]
    x, w, gap = 56, 268, 24
    for i, (big, small) in enumerate(items):
        left = x + i * (w + gap)
        fill(c, CARD)
        c.roundRect(left, 110, w, 150, 14, fill=1, stroke=0)
        fill(c, TEXT)
        c.setFont('Helvetica-Bold', 30)
        c.drawString(left + 24, 190, big)
        fill(c, MUTED)
        c.setFont('Helvetica', 20)
        c.drawString(left + 24, 154, small)


def found_slide(c):
    base(c, 3, 'What we found')
    fill(c, TEXT)
    c.setFont('Helvetica-Bold', 38)
    c.drawString(56, 392, 'The delay starts at the handoff')
    fill(c, MUTED)
    c.setFont('Helvetica', 18)
    c.drawString(56, 360, 'Average hours late, by where the delay began')
    rows = [('Supplier', 3, BAR), ('Transport', 4, BAR), ('Handoff between teams', 26, WARN)]
    left, max_w, bar_h = 300, 560, 40
    for i, (label, value, colour) in enumerate(rows):
        y = 280 - i * 66
        fill(c, TEXT if colour == WARN else MUTED)
        c.setFont('Helvetica-Bold' if colour == WARN else 'Helvetica', 20)
        c.drawRightString(left - 18, y + 12, label)
        fill(c, colour)
        c.roundRect(left, y, max(14, max_w * value / 26), bar_h, 8, fill=1, stroke=0)
        fill(c, TEXT)
        c.setFont('Helvetica-Bold', 20)
        c.drawString(left + max(14, max_w * value / 26) + 12, y + 12, f'{value} h')
    fill(c, MUTED)
    c.setFont('Helvetica', 12)
    c.drawString(56, 62, 'Example data')


def next_slide(c):
    base(c, 4, 'What comes next')
    steps = ['Make the handoff visible', 'Review it every Friday for a month', 'Share the results, good or bad']
    for i, text in enumerate(steps):
        y = 340 - i * 96
        fill(c, CARD)
        c.roundRect(56, y - 20, W - 112, 78, 14, fill=1, stroke=0)
        fill(c, ACCENT)
        c.circle(104, y + 19, 24, fill=1, stroke=0)
        fill(c, BG)
        c.setFont('Helvetica-Bold', 28)
        c.drawCentredString(104, y + 9, str(i + 1))
        fill(c, TEXT)
        c.setFont('Helvetica-Bold', 30)
        c.drawString(150, y + 8, text)
    fill(c, MUTED)
    c.setFont('Helvetica', 24)
    c.drawString(56, 74, 'Thank you. Questions?')


def main():
    c = canvas.Canvas(OUT, pagesize=(W, H), pageCompression=1)
    c.setTitle('GazePrompter example slides')
    c.setAuthor('GazePrompter')
    for draw in (title_slide, problem_slide, found_slide, next_slide):
        draw(c)
        c.showPage()
    c.save()
    print('wrote', os.path.abspath(OUT))


if __name__ == '__main__':
    main()
