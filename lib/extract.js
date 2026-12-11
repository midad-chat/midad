// Text extraction, server side only. unpdf bundles a PDF engine that runs in
// Node and serverless runtimes without browser APIs like DOMMatrix.
export async function extractText(buffer, filename, mimeType) {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.pdf') || mimeType === 'application/pdf') {
    const { extractText: extractPdf, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { text, totalPages } = await extractPdf(pdf, { mergePages: true });
    return { text: Array.isArray(text) ? text.join('\n') : text, pageCount: totalPages || null };
  }
  if (/\.(txt|md|markdown|csv|json|log|ya?ml)$/.test(lower) || (mimeType || '').startsWith('text/')) {
    return { text: buffer.toString('utf8'), pageCount: null };
  }
  throw new Error('نوع الملف غير مدعوم: ' + filename);
}
