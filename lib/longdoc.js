// Long documents: when the file's text does not fit the model's per-minute
// window, read it in parts (map) and hand the summaries to the answer (reduce).
// Each part is summarised in its own call so no request goes over the window.

import { completeChat } from './providers';
import { arabicNumber, estimateTokens, tokenWindow } from './budget';

const SUMMARY_MODEL = { provider: 'groq', id: 'allam-2-7b' };
const SYSTEM =
  'لخّص النص التالي في نقاط قصيرة بنفس لغته، من غير أي إضافة أو رأي من عندك. ' +
  'احتفظ بالأرقام والأسماء والتواريخ كما هي. لو النص مقطوعاً في أوله أو آخره فاكمله ذهنياً ولا تذكر ذلك.';

async function summariseOne({ text, provider, model }) {
  const turn = await completeChat({
    provider,
    model,
    temperature: 0.2,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: text },
    ],
  });
  return String(turn.content || '').trim();
}

export async function summariseInParts({ parts, provider, model, onProgress }) {
  const summaries = [];
  const total = parts.length;
  // Keep the summary model's own window in mind: a part plus its answer must fit.
  const window = tokenWindow(provider);
  const tooBig = parts.filter((part) => estimateTokens(part) > window * 0.6);
  if (tooBig.length) {
    throw new Error(
      'provider error 413: a single part is still larger than the token window (' +
        estimateTokens(tooBig[0]) +
        ' tokens)'
    );
  }
  for (let index = 0; index < total; index += 1) {
    if (onProgress) onProgress(arabicNumber(index + 1), arabicNumber(total));
    let text;
    try {
      text = await summariseOne({ text: parts[index], provider, model });
    } catch (error) {
      // A refused or rate-limited summary model should not sink the answer:
      // fall back to the part's own opening text, trimmed to the window.
      const fallback = parts[index].slice(0, Math.floor(window * 1.2));
      text = 'مقطع من الملف (لم يُلخّص):\n' + fallback;
    }
    summaries.push(text);
  }
  return summaries;
}

export { SUMMARY_MODEL };
