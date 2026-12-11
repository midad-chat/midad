// Text extraction, server side only.
// PDFs: unpdf (runs in Node/serverless, no browser APIs).
// Scans and image-only PDFs: rasterise the page and OCR it with tesseract.
export async function extractText(buffer, filename, mimeType) {
  const lower = filename.toLowerCase();
  const isPdf = lower.endsWith('.pdf') || mimeType === 'application/pdf';
  const isImage = /\.(png|jpe?g|webp)$/.test(lower) || (mimeType || '').startsWith('image/');

  if (isPdf) {
    const { extractText: extractPdf, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { text, totalPages } = await extractPdf(pdf, { mergePages: true });
    const plain = (Array.isArray(text) ? text.join('\n') : text || '').trim();
    if (plain.length > 40) {
      return { text: plain, pageCount: totalPages || null, ocr: false };
    }
    const ocr = await ocrPdf(pdf, totalPages || 1);
    return { text: ocr.text, pageCount: totalPages || null, ocr: true, empty: !ocr.text.trim() };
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
        scale: 2,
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

async function ocrImages(images) {
  const { createWorker } = await import('tesseract.js');
  let worker;
  try {
    worker = await createWorker('ara+eng');
  } catch {
    worker = await createWorker('eng');
  }
  try {
    const parts = [];
    for (const image of images) {
      const { data } = await worker.recognize(image);
      if (data.text && data.text.trim()) parts.push(data.text.trim());
    }
    return { text: parts.join('\n\n') };
  } finally {
    await worker.terminate();
  }
}
