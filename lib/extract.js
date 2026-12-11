// Text extraction for the file types the app accepts.
// PDF: pdf-parse. Plain text formats: read directly. Anything else is refused
// with a clear message instead of being stored uselessly.
export async function extractText(buffer, filename, mimeType) {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.pdf') || mimeType === 'application/pdf') {
    const pdfParse = (await import('pdf-parse')).default;
    const data = await pdfParse(buffer);
    return { text: data.text || '', pageCount: data.numpages || null };
  }
  if (/\.(txt|md|markdown|csv|json|log|ya?ml)$/.test(lower) || (mimeType || '').startsWith('text/')) {
    return { text: buffer.toString('utf8'), pageCount: null };
  }
  throw new Error('unsupported file type: ' + filename);
}
