// Text extraction, server side only.
// PDFs: unpdf (runs in Node/serverless, no browser APIs).
// Scans and image-only PDFs: rasterise the page and OCR it with tesseract.
import { presentationRatio, stripBidiControls, visualToLogical } from './bidi';

export async function extractText(buffer, filename, mimeType) {
  const lower = filename.toLowerCase();
  const isPdf = lower.endsWith('.pdf') || mimeType === 'application/pdf';
  const isImage = /\.(png|jpe?g|webp)$/.test(lower) || (mimeType || '').startsWith('image/');

  if (isPdf) {
    const { extractText: extractPdf, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { text, totalPages } = await extractPdf(pdf, { mergePages: true });
    const raw = (Array.isArray(text) ? text.join('\n') : text || '').trim();
    // Arabic PDFs often store glyphs in visual order and in presentation forms,
    // which reads as mirrored words. Put them back; when the text layer still
    // looks mirrored, read the pages optically instead, which always comes out
    // in logical order.
    const plain = visualToLogical(stripBidiControls(raw));
    // Arabic PDFs are the weak spot: the text layer often comes out with the
    // words interleaved or mirrored, which no reordering can repair. Read those
    // optically instead, and keep the text layer for other languages.
    const letters = plain.replace(/\s/g, '').length || 1;
    const arabicShare = (plain.match(/[\u0600-\u06FF\uFB50-\uFEFF]/g) || []).length / letters;
    const mirrored = presentationRatio(raw) > 0.08 || arabicShare > 0.3;
    if (plain.length > 120 && !mirrored) {
      return { text: plain, pageCount: totalPages || null, ocr: false };
    }
    const ocr = await ocrPdf(pdf, totalPages || 1);
    const ocrText = ocr.text.trim();
    const best = ocrText.length > plain.length ? ocrText : plain;
    return {
      text: best,
      pageCount: totalPages || null,
      ocr: Boolean(ocrText.length && ocrText.length >= plain.length * 0.6),
      empty: !best.trim(),
    };
  }

  if (isImage) {
    const ocr = await ocrImages([buffer]);
    return { text: ocr.text, pageCount: 1, ocr: true, empty: !ocr.text.trim() };
  }

  if (/\.(txt|md|markdown|csv|json|log|ya?ml)$/.test(lower) || (mimeType || '').startsWith('text/')) {
    return { text: buffer.toString('utf8'), pageCount: null, ocr: false };
  }
  throw new Error('نوع الملف غير مدعوم: ' + filename);
}

async function ocrPdf(pdf, totalPages) {
  const { renderPageAsImage } = await import('unpdf');
  const pages = Math.min(totalPages, 3);
  const images = [];
  for (let page = 1; page <= pages; page += 1) {
    try {
      const rendered = await renderPageAsImage(pdf, page, {
        scale: 2.5,
        canvasImport: () => import('@napi-rs/canvas'),
      });
      images.push(Buffer.from(rendered));
    } catch {
      // a page that will not render is skipped
    }
  }
  if (!images.length) return { text: '' };
  return ocrImages(images);
}

// One worker per server instance: starting it costs a second or two, and the
// language data comes from a free CDN, so keep both warm between requests.
let workerPromise = null;

function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { createWorker } = await import('tesseract.js');
      const options = {
        langPath: 'https://tessdata.projectnaptha.com/4.0.0_fast',
        cachePath: '/tmp',
        gzip: true,
        logger: () => {},
      };
      try {
        return await createWorker('ara+eng', 1, options);
      } catch {
        return await createWorker('eng', 1, options);
      }
    })().catch((error) => {
      workerPromise = null;
      throw error;
    });
  }
  return workerPromise;
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('ocr timeout')), ms)),
  ]);
}

async function ocrImages(images) {
  try {
    const worker = await withTimeout(getWorker(), 20000);
    const parts = [];
    for (const image of images) {
      const { data } = await withTimeout(worker.recognize(image), 25000);
      if (data.text && data.text.trim()) parts.push(data.text.trim());
    }
    return { text: parts.join('\n\n') };
  } catch {
    // Timeout or missing model data: report nothing read rather than hang the request.
    return { text: '' };
  }
}
