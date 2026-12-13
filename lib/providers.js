// Streaming adapters for the model providers this app supports.
// The provider is chosen by the MODEL_PROVIDER env var; the model name and
// temperature come from the admin settings. Keys never leave the server.

async function fetchWithRetry(url, options, attempts = 2) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const res = await fetch(url, options);
    if (res.ok) return res;
    // 429 (provider pressure) and 5xx are worth retrying; 4xx are not.
    if (res.status !== 429 && res.status < 500) return res;
    lastError = res;
    const retryAfter = Number(res.headers.get('retry-after')) || 0;
    const backoff = retryAfter * 1000 || 400 * 2 ** attempt + Math.random() * 250;
    await new Promise((resolve) => setTimeout(resolve, Math.min(backoff, 1500)));
  }
  return lastError;
}

function openAICompatible({ baseUrl, apiKey, extraHeaders }) {
  return async function* stream({ model, temperature, messages, trace }) {
    // The caller can stop a stream that never started: a provider that accepts
    // the request and then says nothing must not hold the answer hostage.
    const control = new AbortController();
    if (trace) trace.abort = () => control.abort();
    const res = await fetchWithRetry(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey,
        ...extraHeaders,
      },
      body: JSON.stringify({ model, temperature, messages, stream: true }),
      // Long enough for a long answer, with the first token watched separately.
      signal: AbortSignal.any([AbortSignal.timeout(60000), control.signal]),
    });
    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => '');
      throw new Error('provider error ' + res.status + ': ' + detail.slice(0, 400));
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    // Tool calls arrive as fragments across chunks: name and id once, arguments
    // a few characters at a time. They are collected here so the answer can be
    // streamed and still ask for a tool at the end of the same stream.
    const toolCalls = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const json = JSON.parse(payload);
          const choice = json.choices?.[0];
          for (const part of choice?.delta?.tool_calls || []) {
            const slot = (toolCalls[part.index || 0] = toolCalls[part.index || 0] || {
              id: '',
              name: '',
              arguments: '',
            });
            if (part.id) slot.id = part.id;
            if (part.function?.name) slot.name += part.function.name;
            if (part.function?.arguments) slot.arguments += part.function.arguments;
          }
          // Why the stream ended matters: "length" means the model was cut off
          // mid-answer, and the owner is told so instead of being left with a
          // reply that stops in the middle of a sentence.
          if (choice?.finish_reason && trace) trace.finish = choice.finish_reason;
          const text = choice?.delta?.content;
          if (text) yield text;
        } catch {
          // ignore keep-alive fragments
        }
      }
    }
    if (trace) trace.toolCalls = toolCalls.filter(Boolean);
  };
}

async function* geminiStream({ model, temperature, messages, apiKey, trace }) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  const url =
    'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(model) +
    ':streamGenerateContent?alt=sse';
  const control = new AbortController();
  if (trace) trace.abort = () => control.abort();
  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    signal: AbortSignal.any([AbortSignal.timeout(60000), control.signal]),
    body: JSON.stringify({
      systemInstruction: system ? { parts: [{ text: system }] } : undefined,
      contents,
      generationConfig: { temperature },
    }),
  });
  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => '');
    throw new Error('provider error ' + res.status + ': ' + detail.slice(0, 400));
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload) continue;
      try {
        const json = JSON.parse(payload);
        const reason = json.candidates?.[0]?.finishReason;
        if (reason && trace) trace.finish = reason === 'MAX_TOKENS' ? 'length' : reason;
        const parts = json.candidates?.[0]?.content?.parts || [];
        for (const part of parts) {
          if (part.text) yield part.text;
        }
      } catch {
        // ignore keep-alive fragments
      }
    }
  }
}

// One non-streaming turn that may come back with tool calls.
export async function completeChat({ provider, model, temperature, messages, tools, signal }) {
  const isGemini = provider === 'gemini' || provider === 'google';
  // Gemini exposes an OpenAI-compatible endpoint, so tool turns work the same
  // way there as on Groq and OpenRouter.
  const baseUrl = isGemini
    ? 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
    : provider === 'openrouter'
      ? 'https://openrouter.ai/api/v1/chat/completions'
      : 'https://api.groq.com/openai/v1/chat/completions';
  const apiKey = isGemini
    ? process.env.GEMINI_API_KEY
    : provider === 'openrouter'
      ? process.env.OPENROUTER_API_KEY
      : process.env.GROQ_API_KEY;

  const res = await fetchWithRetry(baseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
    body: JSON.stringify({ model, temperature, messages, tools, tool_choice: 'auto' }),
    signal,
  });
  if (!res.ok) throw new Error('provider error ' + res.status + ': ' + (await res.text()).slice(0, 200));
  const json = await res.json();
  const message = json.choices?.[0]?.message || {};
  return { content: message.content || '', toolCalls: message.tool_calls || [], raw: message };
}

export function providerName() {
  return (process.env.MODEL_PROVIDER || 'groq').toLowerCase();
}

// The caller gets the stream plus the reason the provider stopped, so a
// truncated answer can say so instead of ending mid-sentence in silence.
function withTrace(generator, trace) {
  return {
    trace,
    next: (value) => generator.next(value),
    return: (value) => generator.return(value),
    throw: (error) => generator.throw(error),
    [Symbol.asyncIterator]() {
      return this;
    },
  };
}

export function streamChat(args) {
  const provider = args.provider || providerName();
  if (provider === 'gemini' || provider === 'google') {
    const trace = {};
    return withTrace(geminiStream({ ...args, apiKey: process.env.GEMINI_API_KEY, trace }), trace);
  }
  if (provider === 'openrouter') {
    const trace = {};
    return withTrace(
      openAICompatible({
        baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
        apiKey: process.env.OPENROUTER_API_KEY,
        extraHeaders: { 'HTTP-Referer': 'https://midad.app', 'X-Title': 'Midad' },
      })({ ...args, trace }),
      trace
    );
  }
  const trace = {};
  return withTrace(
    openAICompatible({
      baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
      apiKey: process.env.GROQ_API_KEY,
    })({ ...args, trace }),
    trace
  );
}
