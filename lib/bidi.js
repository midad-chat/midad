// PDF text layers written by Chrome, Word and most Arabic word processors keep
// the glyphs in visual order and in Arabic presentation forms. PDF.js returns
// them exactly as stored, so the model receives mirrored words and reports that
// the file is unreadable. Detect that case and put the line back in logical
// order, with the presentation forms folded back to normal letters.

const PRESENTATION = /[\uFB50-\uFDFF\uFE70-\uFEFF]/;
const ARABIC = /[\u0600-\u06FF\uFB50-\uFEFF]/g;
const LTR_RUN = /[A-Za-z0-9@._:/+#%()\-]+/;

// Frequent Arabic words. In a line stored in visual order each of them shows up
// reversed ("من" as "نم"), so comparing the two counts tells the direction.
const COMMON = ['من', 'في', 'على', 'التي', 'هذا', 'أن', 'عن', 'مع', 'إلى', 'قد', 'كل', 'بعد', 'قبل', 'بين', 'هو', 'لا', 'ما', 'ثم'];

const reverse = (word) => [...word].reverse().join('');

function countOccurrences(haystack, needle) {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

function looksVisual(text) {
  const arabic = (text.match(ARABIC) || []).length;
  const presentation = (text.match(PRESENTATION) || []).length;
  if (arabic < 20) return false;
  if (presentation / arabic > 0.3) return true;
  const normalised = text.normalize('NFKC');
  let forward = 0;
  let reversed = 0;
  for (const word of COMMON) {
    forward += countOccurrences(normalised, word);
    reversed += countOccurrences(normalised, reverse(word));
  }
  return reversed > forward + 1;
}

function lineToLogical(line) {
  const normalised = line.normalize('NFKC');
  const runs = normalised.match(/[A-Za-z0-9@._:/+#%()\-]+|\s+|./gu) || [];
  const out = [];
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    if (LTR_RUN.test(run)) out.push(run);
    else out.push([...run].reverse().join(''));
  }
  return out.join('');
}

export function presentationRatio(text) {
  const source = String(text || '');
  const arabic = (source.match(ARABIC) || []).length;
  if (!arabic) return 0;
  return (source.match(PRESENTATION) || []).length / arabic;
}

export function visualToLogical(text) {
  const source = String(text || '');
  if (!looksVisual(source)) return source;
  return source
    .split('\n')
    .map((line) => (line.trim() ? lineToLogical(line) : line))
    .join('\n');
}

// Invisible bidi marks that some PDFs and Word files carry into the text layer.
export function stripBidiControls(text) {
  return String(text || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]/g, '');
}
