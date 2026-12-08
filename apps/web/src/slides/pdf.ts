/**
 * PDF slides, rendered with pdf.js. The library is loaded on demand so the setup
 * screen stays light for people who do not use slides.
 */
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';

type PdfJs = typeof import('pdfjs-dist');

let lib: Promise<PdfJs> | null = null;
function pdfjs(): Promise<PdfJs> {
  lib ??= import('pdfjs-dist').then((m) => {
    m.GlobalWorkerOptions.workerSrc = workerUrl;
    return m;
  });
  return lib;
}

const ASSETS = new URL('./pdfjs/', document.baseURI).href;

export class PdfError extends Error {
  constructor(
    message: string,
    readonly kind: 'password' | 'invalid' | 'other',
  ) {
    super(message);
  }
}

export interface PageSize {
  w: number;
  h: number;
}

export class SlideDeck {
  private sizes = new Map<number, PageSize>();

  private constructor(
    private readonly doc: PDFDocumentProxy,
    private readonly task: PDFDocumentLoadingTask,
    readonly name: string,
    readonly id: string,
  ) {}

  static async open(data: ArrayBuffer, name: string, id: string): Promise<SlideDeck> {
    const head = new Uint8Array(data.slice(0, 1024));
    const text = new TextDecoder('latin1').decode(head);
    if (!text.includes('%PDF-')) throw new PdfError('That does not look like a PDF file.', 'invalid');

    const lib = await pdfjs();
    try {
      // pdf.js takes ownership of the buffer it is given, so hand it a copy.
      const task = lib.getDocument({
        data: new Uint8Array(data.slice(0)),
        cMapUrl: `${ASSETS}cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${ASSETS}standard_fonts/`,
        iccUrl: `${ASSETS}iccs/`,
        wasmUrl: `${ASSETS}wasm/`,
      });
      const doc = await task.promise;
      return new SlideDeck(doc, task, name, id);
    } catch (e) {
      const err = e as { name?: string; message?: string };
      if (err.name === 'PasswordException') {
        throw new PdfError('This PDF is password-protected. Remove the password, then load it again.', 'password');
      }
      if (err.name === 'InvalidPDFException' || err.name === 'FormatError') {
        throw new PdfError('That PDF could not be read. Try exporting it again.', 'invalid');
      }
      throw new PdfError(err.message ?? 'Could not open that PDF.', 'other');
    }
  }

  get pageCount(): number {
    return this.doc.numPages;
  }

  async pageSize(n: number): Promise<PageSize> {
    const known = this.sizes.get(n);
    if (known) return known;
    const page = await this.doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const size = { w: vp.width, h: vp.height };
    this.sizes.set(n, size);
    page.cleanup();
    return size;
  }

  /**
   * Render page `n` (1-based) so it fits inside a box of `boxW` x `boxH` device pixels.
   * Sets the canvas size and returns it.
   */
  async renderFit(n: number, canvas: HTMLCanvasElement, boxW: number, boxH: number): Promise<{ w: number; h: number }> {
    const page = await this.doc.getPage(n);
    try {
      const base = page.getViewport({ scale: 1 });
      const scale = Math.max(0.05, Math.min(boxW / base.width, boxH / base.height));
      const vp = page.getViewport({ scale });
      canvas.width = Math.max(1, Math.floor(vp.width));
      canvas.height = Math.max(1, Math.floor(vp.height));
      // White paper behind pages that have a transparent background.
      await page.render({ canvas, viewport: vp, background: '#ffffff' }).promise;
      return { w: canvas.width, h: canvas.height };
    } finally {
      page.cleanup();
    }
  }

  destroy(): void {
    void this.task.destroy();
  }
}
