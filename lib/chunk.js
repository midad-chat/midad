// Split text into overlapping chunks on paragraph, then sentence, then hard
// character boundaries. Sized for ~800 tokens with ~150 overlap.
const SIZE = 3000;
const OVERLAP = 600;

export function chunkText(text) {
  const clean = String(text || '')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!clean) return [];

  const paragraphs = clean.split(/\n\n+/);
  const pieces = [];
  let current = '';

  const push = () => {
    if (current.trim()) pieces.push(current.trim());
    current = '';
  };

  for (const paragraph of paragraphs) {
    if (paragraph.length > SIZE) {
      push();
      const sentences = paragraph.split(/(?<=[.!?؟])\s+/);
      let buffer = '';
      for (const sentence of sentences) {
        if ((buffer + ' ' + sentence).length > SIZE) {
          if (buffer) pieces.push(buffer.trim());
          buffer = sentence;
        } else {
          buffer += (buffer ? ' ' : '') + sentence;
        }
      }
      if (buffer.trim()) pieces.push(buffer.trim());
      continue;
    }
    if ((current + '\n\n' + paragraph).length > SIZE) {
      push();
      current = paragraph;
    } else {
      current += (current ? '\n\n' : '') + paragraph;
    }
  }
  push();

  const chunks = [];
  for (let i = 0; i < pieces.length; i += 1) {
    const body = pieces[i];
    const overlap = i > 0 ? pieces[i - 1].slice(-OVERLAP) : '';
    chunks.push((overlap ? overlap + '\n' : '') + body);
  }
  return chunks;
}
