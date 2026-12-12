// Token accounting for the free tiers. Groq's free window for the models this
// app uses is 8000 tokens per minute, counted over the whole request (system
// prompt + document context + history + the message), so the route has to fit
// the request to the window instead of firing and failing with a 413.

// Arabic runs about 2.5-3 characters per token; 3 keeps the estimate on the
// safe side, and an over-estimate only costs a slightly shorter history.
const CHARS_PER_TOKEN = 3;

export function estimateTokens(text) {
  return Math.ceil(String(text || '').length / CHARS_PER_TOKEN);
}

export function estimateMessages(messages) {
  return messages.reduce((total, message) => total + estimateTokens(message.content) + 8, 0);
}

// The window is per provider and per model; TPM_BUDGET overrides it for tests.
export function tokenWindow(provider) {
  const override = Number(process.env.TPM_BUDGET || 0);
  if (override > 0) return override;
  if (provider === 'openrouter') return 20000;
  if (provider === 'gemini' || provider === 'google') return 100000;
  return 8000;
}

// Leave room for the answer itself: three quarters of the window for the prompt.
export function usableBudget(provider) {
  return Math.floor(tokenWindow(provider) * 0.75);
}

// Newest turns first, oldest dropped, so history never eats the whole window.
export function fitHistory(history, budget) {
  if (budget <= 0) return [];
  const kept = [];
  let used = 0;
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const item = history[index];
    const cost = estimateTokens(item.content) + 8;
    if (used + cost > budget) break;
    used += cost;
    kept.unshift({ role: item.role, content: item.content });
  }
  return kept;
}

// Group texts into batches that each fit a token budget, never splitting a
// single oversized text (a chunk is already smaller than the window).
export function groupByBudget(texts, budget) {
  const groups = [];
  let current = '';
  for (const text of texts) {
    const next = current ? current + '\n\n' + text : text;
    if (current && estimateTokens(next) > budget) {
      groups.push(current);
      current = text;
    } else {
      current = next;
    }
  }
  if (current) groups.push(current);
  return groups;
}

const arabicDigits = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];

export function arabicNumber(value) {
  return String(value)
    .split('')
    .map((char) => (/[0-9]/.test(char) ? arabicDigits[Number(char)] : char))
    .join('');
}
