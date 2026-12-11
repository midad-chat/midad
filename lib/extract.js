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
    const { text, totalPages } = await extractPdf(pdf, { mergePages: false });
    const layers = (Array.isArray(text) ? text : [text || '']).map((page) =>
      visualToLogical(stripBidiControls(String(page || '')))
    );
    const pageCount = layers.length || totalPages || 1;
    const deadline = Date.now() + 32000;
    const pieces = [];
    let ocrPages = 0;
    let layerPages = 0;

    for (let index = 0; index < pageCount; index += 1) {
      const layer = (layers[index] || '').trim();
      const hasArabic = /[\u0600-\u06FF]/.test(layer);
      // A page whose text layer reads like real Arabic is trusted as it is;
      // only the pages that fail the check are read optically, so a mixed file
      // does not pay the OCR cost on pages that are already fine.
      if (layer.length > 120 && (!hasArabic || arabicSane(layer))) {
        pieces.push(layer);
        layerPages += 1;
        continue;
      }
      if (Date.now() > deadline) {
        if (layer) pieces.push(layer);
        continue;
      }
      const ocr = await ocrPdfPage(pdf, index + 1);
      if (ocr.trim().length > 40) {
        pieces.push(paragraphs(ocr));
        ocrPages += 1;
      } else if (layer) {
        pieces.push(layer);
        layerPages += 1;
      }
    }

    const merged = pieces.filter(Boolean).join('\n\n').trim();
    const ocrOnly = ocrPages > 0 && layerPages === 0;
    return {
      text: merged,
      pageCount,
      ocr: ocrPages > 0,
      // "partial" means some pages were read optically and little came back, so
      // the answer should describe what was recovered instead of refusing.
      partial: ocrPages > 0 && merged.length < 400,
      empty: !merged,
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

async function ocrPdfPage(pdf, pageNumber) {
  const { renderPageAsImage } = await import('unpdf');
  try {
    const rendered = await renderPageAsImage(pdf, pageNumber, {
      // 3.2 keeps small Arabic print legible; 2.5 loses the dots on some fonts.
      scale: 3.2,
      canvasImport: () => import('@napi-rs/canvas'),
    });
    const result = await ocrImages([Buffer.from(rendered)]);
    return result.text || '';
  } catch {
    return '';
  }
}

// Frequent Arabic words, used to tell a real text layer from a mangled one.
const COMMON_WORDS = ['من', 'في', 'على', 'أن', 'التي', 'هذا', 'إلى', 'عن', 'مع', 'قد', 'لا', 'ما', 'هو', 'كل', 'بعد', 'قبل', 'بين'];

export function arabicSane(text) {
  const words = String(text || '')
    .split(/\s+/)
    .map((word) => word.replace(/[^\u0600-\u06FF]/g, ''))
    .filter((word) => word.length > 0);
  if (words.length < 12) return false;
  const average = words.reduce((total, word) => total + [...word].length, 0) / words.length;
  if (average < 2 || average > 14) return false;
  const withAl = words.filter((word) => word.startsWith('ال')).length;
  const mirroredAl = words.filter((word) => word.endsWith('لا')).length;
  if (mirroredAl > withAl) return false;
  const hits = COMMON_WORDS.filter((word) => words.includes(word)).length;
  return hits >= 2;
}

// Tesseract returns one line at a time; join the lines that belong together so
// the model receives paragraphs instead of a bag of short lines.
export function paragraphs(text) {
  const lines = String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const out = [];
  for (const line of lines) {
    const previous = out[out.length - 1];
    const closed = previous && /[.؟!:؛…]$/.test(previous);
    const fresh = /^([-•*]|\d+[.)]|البند|المادة|الفصل)/.test(line);
    if (previous && !closed && !fresh) out[out.length - 1] = previous + ' ' + line;
    else out.push(line);
  }
  return out.join('\n\n');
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
