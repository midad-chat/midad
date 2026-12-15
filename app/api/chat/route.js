import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { hasSession } from '@/lib/auth';
import { db } from '@/lib/db';
import { composeSystem, getSettings } from '@/lib/settings';
import { completeChat, streamChat } from '@/lib/providers';
import { asksForFreshSearch, TOOL_DECLARATIONS, runTool } from '@/lib/tools';
import { clientKey, rateLimit } from '@/lib/ratelimit';
import { MODELS, resolveModel } from '@/lib/models';
import { buildContext, recentChunks, searchChunks } from '@/lib/retrieval';
import { errorPayload } from '@/lib/errors';
import {
  estimateMessages,
  estimateTokens,
  fitHistory,
  groupByBudget,
  usableBudget,
} from '@/lib/budget';
import { summariseInParts } from '@/lib/longdoc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const HISTORY_LIMIT = 40;
// Stream markers: the client shows progress lines as a quiet status and turns
// error markers into the Arabic sentence plus a collapsed "التفاصيل" block.
const PROGRESS = '[[P]]';
const ERROR = '[[E]]';
const MODEL = '[[M]]';
// The answer was cut off by the model's own limit, not finished.
const CUT = '[[T]]';
// The owner stopped the answer; what arrived is kept and marked, never passed
// off as a complete reply.
const STOP = '[[S]]';

const FALLBACK_ORDER = [
  'allam-2-7b',
  'openai/gpt-oss-20b',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// How long the primary model may stay silent before the app stops waiting for
// its first word. A stalled model costs this much, not twelve seconds; the
// answer itself may then take as long as it needs.
const FIRST_TOKEN_MS = 5000;
// The tool-decision turn runs before the answer and is not streamed, so a slow
// model there is pure waiting. It gets the same budget as a first word.
const TOOL_DECISION_MS = 5000;

function hasKey(provider) {
  if (provider === 'gemini' || provider === 'google') return Boolean(process.env.GEMINI_API_KEY);
  if (provider === 'openrouter') return Boolean(process.env.OPENROUTER_API_KEY);
  return Boolean(process.env.GROQ_API_KEY);
}

function fallbackChoices(primary) {
  // The fastest free model is tried first when the primary stalls or fails, so
  // a slow or unavailable model costs seconds, not half a minute.
  const order = ['nvidia/nemotron-3-ultra-550b-a55b:free', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', ...FALLBACK_ORDER];
  return order.filter((id, index) => order.indexOf(id) === index).filter((id) => id !== primary.id)
    .map((id) => MODELS.find((model) => model.id === id))
    .filter((model) => model && hasKey(model.provider));
}

// Try the chosen model, retry it once on a rate limit, then move to the other
// free models already configured so the owner gets an answer instead of an error.
async function withFallback({ choice, run, progress }) {
  const candidates = [choice, ...fallbackChoices(choice)];
  let lastError = null;
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const tries = index === 0 ? 2 : 1;
    for (let attempt = 0; attempt < tries; attempt += 1) {
      try {
        return await run(candidate);
      } catch (error) {
        lastError = error;
        const info = errorPayload(error);
        if (info.code === 'too_large' || info.code === 'auth') throw error;
        // A tool decision that ran out of time is not worth another model's
        // five seconds: the answer goes ahead without tools.
        if (error.toolsSkipped) throw error;
        // A model that never started is not worth a second wait: move on.
        if (error.noRetry) break;
        // Only a rate limit is worth waiting out; anything else is a slow way
        // to lose the same seconds twice.
        const worthRetry = /429|rate|too large|tokens/i.test(String(info.detail || info.code || ''));
        if (!worthRetry) break;
        if (attempt + 1 < tries) {
          progress('النموذج مشغول شوية، بستنى لحظة وبعيد المحاولة…');
          // The free window is per minute: waiting is the only thing that
          // helps, and switching models just spends more of the same budget.
          await sleep(3200);
          continue;
        }
        if (index + 1 < candidates.length) {
          progress('النموذج الأساسي مش متاح دلوقتي، بجرّب نموذج تاني…');
        }
      }
    }
  }
  throw lastError;
}

function toolNoteFor(toolTrace, lastFailed) {
  if (!toolTrace.length) return '';
  return (
    toolTrace
      .map((step) =>
        step.name === 'create_document'
          ? step.output && step.output.startsWith('فشلت الأداة')
            ? '⚠️ تعذر إنشاء المستند: ' + step.output.slice(0, 180)
            : '🗂 أنشأت المستند: ' + (step.args.title || '')
          : step.name === 'web_search'
            ? '🔎 بحثت في الويب عن: ' + (step.args.query || '')
            : step.name === 'web_fetch'
              ? lastFailed && lastFailed.name === 'web_fetch' && step.args.url === lastFailed.args.url
                ? '📄 حاولت قراءة الرابط ولم يصل منه نص مقروء: ' + (step.args.url || '')
                : '📄 قرأت الرابط: ' + (step.args.url || '')
              : '🧮 حسبت بالكود'
      )
      .join('\n') + '\n\n'
  );
}

const LEAK_LINE =
  'النموذج خرج عن الموضوع في الرد ده، فمش هعرضه. جرّب تبعت السؤال تاني.';
const TOOL_FAIL_LINE =
  'معلش، مقدرتش أنفّذ ده دلوقتي: النموذج رجّع طلب أداة غير مفهوم، ومحبتش أعرضه لك كنص. جرّب تبعتها تاني بعد لحظة.';

// Some fallback models answer with the tool call as plain text instead of a
// real tool_calls block. Executing it is better than printing JSON at the owner.
// A model that answers with a JSON object instead of a sentence has not
// answered: it tried to call a tool and the call did not parse. Raw JSON must
// never reach the chat, whatever keys it happens to use.
// A bare /api/files/... path in the answer is noise: the app already renders
// the document as a button, and the raw path reads like a broken link.
function stripRawPaths(text) {
  return String(text || '')
    .split('\n')
    .filter((line) => !(/\/api\/files\//.test(line) && !/\]\(/.test(line)))
    .join('\n')
    .trim();
}

function looksLikeJsonObject(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
  try {
    const parsed = JSON.parse(trimmed);
    return Boolean(parsed) && typeof parsed === 'object' && Object.keys(parsed).length <= 8;
  } catch {
    return false;
  }
}

function coerceToolCall(text) {
  const trimmed = String(text || '').trim();
  // Some models ask for a tool as a plain JSON object instead of a tool call:
  // {"tool": "browser.search", "args": {...}}. That is a request, not an answer.
  if (trimmed.startsWith('{') && /"(tool|name)"\s*:/.test(trimmed) && /"(args|arguments|parameters)"\s*:/.test(trimmed)) {
    const candidates = [trimmed];
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) candidates.push(trimmed.slice(start, end + 1));
    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate);
        const name = parsed.tool || parsed.name;
        const args = parsed.args || parsed.arguments || parsed.parameters || {};
        if (typeof name === 'string') {
          return {
            id: 'text-' + Date.now(),
            type: 'function',
            function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) },
          };
        }
      } catch {
        // not JSON yet, keep looking
      }
    }
  }
  if (!trimmed.includes('"arguments"')) return null;
  const candidates = [];
  if (trimmed.startsWith('{')) candidates.push(trimmed);
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(trimmed.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed.name === 'string' && parsed.arguments) {
        return {
          id: 'text-' + Date.now(),
          type: 'function',
          function: {
            name: parsed.name,
            arguments:
              typeof parsed.arguments === 'string' ? parsed.arguments : JSON.stringify(parsed.arguments),
          },
        };
      }
    } catch {
      /* not JSON, keep looking */
    }
  }
  return null;
}

export async function POST(request) {
  if (!(await hasSession())) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const requestId = crypto.randomUUID().slice(0, 8);
  const startedAt = Date.now();
  const log = (extra) =>
    console.log(
      JSON.stringify({
        request_id: requestId,
        route: '/api/chat',
        latency_ms: Date.now() - startedAt,
        ...extra,
      })
    );

  const limit = rateLimit(clientKey(request), 30, 60_000);
  if (!limit.ok) {
    return NextResponse.json(
      { error: 'too many requests' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfter || 60) } }
    );
  }

  const body = await request.json().catch(() => ({}));
  const message = String(body.message || '').trim();
  // A reply-style preference is a directive to the model, never part of the
  // user's own words: it is added to the system prompt, not to the message.
  const style = String(body.style || '').trim().slice(0, 40);
  const conversationId = body.conversationId;
  const regenerate = Boolean(body.regenerate);
  // The streamed answer may itself ask for a tool. Until that path is proven on
  // a question that needs the web, it stays behind a flag and the default keeps
  // the single decision call.
  const streamTools = body.streamTools === true;

  if (!message || !conversationId) {
    return NextResponse.json({ error: 'message and conversationId are required' }, { status: 400 });
  }
  if (String(message).length > 8000) {
    return NextResponse.json({ error: 'message too long' }, { status: 413 });
  }

  const supabase = db();
  // Everything the answer needs from the database runs in one preparation step
  // that the stream awaits. The response itself is handed back first, so the
  // progress line reaches the owner while these reads are still in flight.
  const prep = (async () => {
  // The settings row and the conversation history are independent reads. Asking
  // for both at once takes one round trip off the path to the first character,
  // which is the difference between the answer starting in one second and three.
  const [settings, historyRows, preloadedChunks] = await Promise.all([
    getSettings(),
    supabase
      .from('messages')
      .select('role,content')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true })
      .limit(HISTORY_LIMIT)
      .then((result) => result.data || []),
    // Document retrieval runs beside the reads, not after them: it is the same
    // round trip to the database either way.
    searchChunks(message).catch(() => []),
  ]);
  // The owner's chosen model answers everything. Routing short questions to a
  // faster model was tried and reverted: it answered in the same 2-3 seconds
  // but got facts wrong (it put Karnak in Aswan), and a wrong fast answer is
  // worse than a right one a second later. A slow model still fails over to the
  // fast one within the provider timeout, so a stall never becomes a long wait.
  // Gemini flash is the first pick for Arabic answers when its key is present.
  // Without the key the app behaves exactly as before: the owner's setting wins.
  const preferred = process.env.GEMINI_API_KEY ? 'gemini-3.8-flash' : settings.model;
  let choice = resolveModel(body.model, preferred);
  if (!hasKey(choice.provider)) choice = resolveModel(undefined, settings.model);

  let history = settings.history_enabled ? historyRows : [];
  if (regenerate) {
    // Drop the previous answer so the new one replaces it instead of stacking.
    const { data: last } = await supabase
      .from('messages')
      .select('id,role')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(1);
    if (last && last[0] && last[0].role === 'assistant') {
      await supabase.from('messages').delete().eq('id', last[0].id);
      history = history.filter((row, index) => index < history.length - 1 || row.role !== 'assistant');
    }
  }

  // Storing the turn is not on the way to the answer: it runs while the model
  // is already writing, and is awaited before the reply is stored so the two
  // keep their order.
  const savedTurn = settings.history_enabled
    ? (async () => {
        try {
          if (!regenerate) {
            await supabase.from('messages').insert({
              conversation_id: conversationId,
              role: 'user',
              content: message,
            });
          }
          const { data: conversation } = await supabase
            .from('conversations')
            .select('title')
            .eq('id', conversationId)
            .maybeSingle();
          const patch = { updated_at: new Date().toISOString() };
          if (!conversation?.title || conversation.title === 'محادثة جديدة') {
            patch.title = String(message).replace(/\s+/g, ' ').trim().slice(0, 60);
          }
          await supabase.from('conversations').update(patch).eq('id', conversationId);
        } catch {
          // a failed write must never stop the answer
        }
      })()
    : Promise.resolve();

    return { settings, choice, history, savedTurn, chunks: preloadedChunks };
  })();

  const encoder = new TextEncoder();
  let answer = '';
  let usedModel = '';
  let activeIterator = null;
  let cutShort = false;
  const stream = new ReadableStream({
    async start(controller) {
      let finished = false;
      const send = (text) => {
        if (finished) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          finished = true;
        }
      };
      const progress = (text) => send(PROGRESS + text + '\n');
      const push = (text) => {
        answer += text;
        send(text);
      };
      const fail = (error) => {
        const info = errorPayload(error);
        log({ status: 'provider_error', code: info.code, detail: info.detail.slice(0, 160) });
        send(ERROR + JSON.stringify(info) + '\n');
      };

      // The first byte leaves before the database is touched, so the owner sees
      // that the message landed even when a read is slow.
      progress('بجهّز الرد…');

      let settings;
      // A plain flag for the write-back: the finally block must never throw
      // because the preparation object is missing.
      let keepHistory = true;
      let choice;
      let history;
      let savedTurn;
      let chunks;
      try {
        const ready = await prep;
        settings = ready.settings;
        keepHistory = Boolean(ready.settings.history_enabled);
        choice = ready.choice;
        history = ready.history;
        savedTurn = ready.savedTurn;
        chunks = ready.chunks;
        usedModel = choice.id;
      } catch (error) {
        fail(error);
        return;
      }

      try {
        // ---- what the model is allowed to see, sized to the free window ----
        if (!chunks.length) {
          try {
            chunks = await recentChunks();
          } catch {
            // retrieval is best effort; a miss must never block the answer
          }
        }

        const budget = usableBudget(choice.provider);
        const base =
          composeSystem(settings) +
          (style ? '\n\nأسلوب الرد المطلوب في هذه الرسالة: ' + style + '. التزم به دون أن تذكره.' : '');
        let contextText = buildContext(chunks);
        // A long document must never crowd out the question: keep the context
        // inside a fixed share of the window, newest chunks first.
        const contextRoom = Math.max(600, Math.floor(budget * 0.45));
        if (contextText && estimateTokens(contextText) > contextRoom) {
          contextText = contextText.slice(0, contextRoom * 3) + '\n… (باقي الملف مقصوص)';
        }
        const historyRoom = Math.max(
          400,
          budget - estimateTokens(base) - estimateTokens(message) - estimateTokens(contextText) - 700
        );
        let keptHistory = fitHistory(history, historyRoom);

        const buildPayload = () => [
          { role: 'system', content: base + (contextText ? '\n\n' + contextText : '') },
          ...keptHistory,
          { role: 'user', content: message },
        ];
        let payload = buildPayload();

        // The document does not fit the window: read it in parts first, then
        // answer from the summaries (map then reduce) with visible progress.
        const readInParts = async () => {
          if (!chunks.length) return false;
          const partBudget = Math.floor(budget * 0.55);
          const parts = groupByBudget(
            chunks.map((chunk) => chunk.content),
            partBudget
          );
          progress('الملف أطول من سعة النموذج في الطلب الواحد، هقراه على أجزاء…');
          const summaries = await summariseInParts({
            parts,
            provider: choice.provider,
            model: choice.id,
            onProgress: (index, total) => progress(`بقرأ الجزء ${index} من ${total}…`),
          });
          contextText =
            'خلاصة مقاطع ملفات صاحب التطبيق، قُرئت على أجزاء وكل خلاصة منقولة من جزءها:\n\n' +
            summaries.map((summary, index) => `[${index + 1}]\n${summary}`).join('\n\n');
          keptHistory = fitHistory(history, Math.floor(budget * 0.25));
          payload = buildPayload();
          progress('خلّصت قراءة الأجزاء، بكتب الإجابة…');
          return true;
        };

        if (estimateMessages(payload) > budget) {
          const split = await readInParts();
          if (!split) {
            keptHistory = fitHistory(history, Math.floor(budget * 0.35));
            payload = buildPayload();
          }
        }

        // ---- tool round: one non-streaming turn that may ask for a tool ----
        const toolTrace = [];
        let retriedPrimary = false;
        const seen = new Map();
        let lastFailed = null;
        const failedFetches = [];
        const freshSearch = asksForFreshSearch(message);
        const ctx = { sources: [], freshSearch };
        let naturalEnd = false;
        let streamedChars = 0;
        let answerBefore = 0;
        const documentLinks = [];
        const toolChars = Math.max(1500, Math.min(6000, Math.floor(budget * 0.5) * 3));
        let splitTried = false;
        // Set when the tool-decision turn timed out: the answer then starts on a
        // different model instead of waiting on the same one again.
        let slowModel = '';
        let toolMs = 0;

        if (body.tools !== false && !streamTools) {
          try {
            for (let round = 0; round < 2; round += 1) {
              if (round === 2) naturalEnd = false;
              if (estimateMessages(payload) > budget) {
                if (!splitTried) {
                  splitTried = true;
                  if (!(await readInParts())) {
                    keptHistory = fitHistory(history, Math.floor(budget * 0.2));
                    payload = buildPayload();
                  }
                }
              }
              let turn;
              const toolStarted = Date.now();
              try {
                turn = await withFallback({
                  choice,
                  progress,
                  run: async (candidate) => {
                    usedModel = candidate.id;
                    send(MODEL + candidate.id + '\n');
                    const control = new AbortController();
                    const timer = setTimeout(() => control.abort(), TOOL_DECISION_MS);
                    try {
                      return await completeChat({
                        provider: candidate.provider,
                        model: candidate.id,
                        temperature: settings.temperature,
                        messages: payload,
                        // One search is enough: the second turn may still make a
                        // document, but it cannot go looking again and spend
                        // another five seconds.
                        tools:
                          round === 0
                            ? TOOL_DECLARATIONS
                            : TOOL_DECLARATIONS.filter(
                                (tool) => !/web_search|web_fetch/.test(tool.name || tool.function?.name || '')
                              ),
                        signal: control.signal,
                      });
                    } catch (error) {
                      if (control.signal.aborted) {
                        // No tool decision in time: answer without tools, and
                        // let the answer skip the model that just stalled.
                        slowModel = candidate.id;
                        const skipped = new Error('tool decision timed out');
                        skipped.toolsSkipped = true;
                        skipped.noRetry = true;
                        throw skipped;
                      }
                      throw error;
                    } finally {
                      clearTimeout(timer);
                    }
                  },
                });
              } catch (error) {
                if (error.toolsSkipped) {
                  progress('بكتب الرد…');
                  turn = { content: '', toolCalls: [] };
                  naturalEnd = false;
                  break;
                }
                if (errorPayload(error).code === 'too_large' && !splitTried) {
                  splitTried = true;
                  if (await readInParts()) continue;
                }
                throw error;
              }
              // A tool decision that took seconds means the model is slow right
              // now: the answer starts on another one instead of paying for the
              // same wait twice.
              toolMs = Date.now() - toolStarted;
              if (toolMs > 3000) slowModel = choice.id;
              if (!turn.toolCalls.length) {
                const coerced = coerceToolCall(turn.content);
                if (coerced) turn = { content: '', toolCalls: [coerced] };
              }
              if (!turn.toolCalls.length && coerceToolCall(turn.content) === null && String(turn.content || '').includes('"arguments"')) {
                // The answering model asked for a tool but we could not read it.
                // One more try on the primary model, then an honest failure.
                if (usedModel !== choice.id && !retriedPrimary) {
                  retriedPrimary = true;
                  progress('بجرّب النموذج الأساسي تاني…');
                  const retry = await completeChat({
                    provider: choice.provider,
                    model: choice.id,
                    temperature: settings.temperature,
                    messages: payload,
                    tools: TOOL_DECLARATIONS,
                  });
                  usedModel = choice.id;
                  const parsed = retry.toolCalls.length ? retry : null;
                  if (parsed) turn = retry;
                  else {
                    const again = coerceToolCall(retry.content);
                    turn = again ? { content: '', toolCalls: [again] } : retry;
                  }
                }
                if (!turn.toolCalls.length) {
                  naturalEnd = true;
                  push(TOOL_FAIL_LINE);
                  break;
                }
              }
              if (!turn.toolCalls.length) {
                naturalEnd = true;
                // The final turn is the answer, whether it came before a tool or
                // after one. Dropping the after-a-tool answer left the reader
                // with a search note and nothing else.
                if (looksLikeJsonObject(turn.content)) {
                  push(TOOL_FAIL_LINE);
                } else if (turn.content) {
                  push(stripRawPaths(turn.content));
                }
                break;
              }
              payload.push({
                role: 'assistant',
                content: turn.content || '',
                tool_calls: turn.toolCalls,
              });
              let repeated = false;
              let emptyResult = false;
              let freshSearchFailed = false;
              let webResultsReturned = false;
              for (const call of turn.toolCalls) {
                const args = JSON.parse(call.function.arguments || '{}');
                const key = call.function.name + ':' + JSON.stringify(args);
                let output;
                if (seen.has(key)) {
                  // Same tool with the same arguments: never run it twice in one message.
                  repeated = true;
                  output = 'هذه الأداة نُفّذت بنفس المدخلات سابقاً في هذه الرسالة، وناتجها في الأعلى. لا تعدها.';
                } else {
                  const traceStep = { name: call.function.name, args };
                  toolTrace.push(traceStep);
                  try {
                    output = await runTool(call.function.name, args, ctx);
                  } catch (error) {
                    output = 'فشلت الأداة: ' + error.message;
                  }
                  seen.set(key, output);
                  traceStep.output = String(output).slice(0, 300);
                  if (call.function.name === 'create_document') {
                    const pdf = /PDF:\s*(\S+)/.exec(output);
                    const docx = /DOCX:\s*(\S+)/.exec(output);
                    if (pdf || docx) {
                      documentLinks.push({
                        title: String(args.title || 'مستند'),
                        pdf: pdf ? pdf[1] : null,
                        docx: docx ? docx[1] : null,
                      });
                    }
                  }
                  const isWebTool = ['web_search', 'web_fetch'].includes(call.function.name);
                  if (
                    output.startsWith('لم أستطع قراءة نص مفهوم') ||
                    output.startsWith('لم أجد نتائج') ||
                    output.startsWith('فشلت الأداة')
                  ) {
                    if (isWebTool && freshSearch) freshSearchFailed = true;
                    emptyResult = true;
                    lastFailed = toolTrace[toolTrace.length - 1];
                    if (output.startsWith('لم أستطع قراءة نص مفهوم')) {
                      failedFetches.push(String(args.url || ''));
                    }
                  } else if (isWebTool) {
                    webResultsReturned = true;
                  }
                }
                payload.push({
                  role: 'tool',
                  tool_call_id: call.id,
                  content: String(output).slice(0, toolChars),
                });
              }
              if (freshSearchFailed && !webResultsReturned) {
                // No result can verify a fresh value. Retrying the model cannot
                // turn its memory into a current source.
                push('مش قادر أتحقق من المعلومة دي دلوقتي. البحث ما رجّعش مصدر ينفع أعتمد عليه.');
                naturalEnd = true;
                break;
              }
              if (!emptyResult && round === 0 && webResultsReturned) {
                payload.push({
                  role: 'system',
                  content:
                    'استخدم نتائج البحث فقط لو كانت تدعم الإجابة وتطابق تاريخ السؤال. اذكر الرابط الذي يدعمها. ' +
                    'لو النتائج غير كافية، قل إنك لم تستطع التحقق. لا تخمّن قيمة حديثة ولا تنسبها لمصدر بلا دليل.',
                });
              }
              if (repeated || emptyResult) {
                naturalEnd = true;
                if (emptyResult && round < 2) {
                  // A tool that found nothing is not an answer: say so plainly
                  // and answer from what the model knows, marked as unverified.
                  payload.push({
                    role: 'system',
                    content:
                      'الأداة لم تُرجع أي نتيجة. اكتب الآن إجابة قصيرة من معرفتك، وابدأها بجملة واحدة ' +
                      'صريحة بأنك لم تستطع التحقق من هذا الآن. لا تخترع مصادر، ولا تقل إنك بحثت، ' +
                      'ولا تعتذر أكثر من سطر واحد.',
                  });
                  continue;
                }
                break;
              }
            }
          } catch (error) {
            // A tool round that hits the window ceiling is worth one split.
            if (errorPayload(error).code === 'too_large' && !splitTried) {
              splitTried = true;
              if (!(await readInParts())) throw error;
            } else if (!answer) {
              throw error;
            }
          }
          if (!naturalEnd && toolTrace.length) {
            // The tool rounds ran out with no final answer turn: stop here and
            // answer only from what was actually collected, saying so.
            payload.push({
              role: 'system',
              content:
                'وصلت لحد جولات البحث في هذه الرسالة. أجب الآن من المعلومات التي جمعتها فعلاً فقط، ' +
                'ولا تطلب أدوات جديدة، واذكر بصراحة أي شيء لم تستطع التحقق منه.',
            });
          }
          if (failedFetches.length) {
            payload.push({
              role: 'system',
              content:
                'الأداة لم تُرجع أي نص مقروء من: ' +
                failedFetches.join(' , ') +
                '. ' +
                'ممنوع وصف محتوى هذه الصفحات أو تخمين ما فيها. قل بصراحة إنها لم تُقرأ ' +
                '(غالباً تحتاج JavaScript أو تسجيل دخول أو ليست صفحة HTML)، واقترح بديلاً عملياً.',
            });
          }
        }

        const linkLines = documentLinks
          .map(
            (doc) =>
              '📥 **' +
              doc.title +
              '**: ' +
              [
                doc.pdf ? '[📄 ' + doc.title + '.pdf](' + doc.pdf + ')' : null,
                doc.docx ? '[📄 ' + doc.title + '.docx](' + doc.docx + ')' : null,
              ]
                .filter(Boolean)
                .join(' · ')
          )
          .join('\n');
        const toolNote = toolNoteFor(toolTrace, lastFailed) + (linkLines ? linkLines + '\n\n' : '');
        // The note is a status line, not an answer: measuring the answer before
        // the note is what decides whether an answer still has to be written.
        answerBefore = answer.length;
        const noteLength = toolNote ? toolNote.length : 0;
        if (toolNote) push(toolNote);

        if (answerBefore === 0) {
          // ---- the answer itself, streamed ----
          // A model that leaks English reasoning or comments on itself has not
          // answered: the text is replaced, never shown next to a real answer.
          const leakPhrases = /(^|\n)\s*(note:|let's|let us|i'm sorry|i am sorry|as an ai|assistant outputs|that generated|sure,? here)/i;
          const latinHeavy = (line) => {
            if (/https?:\/\//.test(line)) return false;
            const letters = line.replace(/[^\p{L}]/gu, '');
            if (letters.length < 40) return false;
            const latin = (line.match(/[A-Za-z]/g) || []).length;
            return latin / letters.length > 0.8;
          };
          const detectLeak = (text) => {
            if (!text || !text.trim()) return false;
            const arabic = (text.match(/[\u0600-\u06FF]/g) || []).length;
            const letters = (text.match(/\p{L}/gu) || []).length || 1;
            if (arabic / letters < 0.3) return false;
            if (leakPhrases.test(text)) return true;
            // A stray character from another script (Devanagari, CJK, Cyrillic)
            // inside an Arabic answer is a garbled token, not a word.
            if (/[\u0900-\u097F\u4E00-\u9FFF\u3040-\u30FF\u0400-\u04FF\uAC00-\uD7AF]/.test(text)) return true;
            return text.split('\n').some(latinHeavy);
          };

          const looksLikePayload = (text) => {
            const head = text.trimStart();
            if (!head.startsWith('{')) return false;
            return head.includes('"name"') || head.includes('"arguments"') || head.length < 24;
          };

          const runStream = async (iterator, first) => {
            activeIterator = iterator;
            let held = '';
            let releasing = false;
            let text = '';
            const release = () => {
              if (held) {
                text += held;
                streamedChars += held.length;
                push(held);
                held = '';
              }
              releasing = true;
            };
            const feed = (chunk) => {
              if (!chunk) return;
              if (releasing) {
                text += chunk;
                streamedChars += chunk.length;
                push(chunk);
                return;
              }
              held += chunk;
              if (held.trimStart().length >= 24 || held.length > 400) {
                if (!looksLikePayload(held)) release();
                else if (held.length > 20000) release();
              }
            };
            if (first.value) feed(first.value);
            while (true) {
              const step = await iterator.next();
              if (step.done) break;
              if (step.value) feed(step.value);
            }
            if (iterator.trace?.finish === 'length') cutShort = true;
            // A reasoning tag is not an answer: keep what the model wrote after
            // it and drop everything before, including a repeated copy.
            const thinkAt = text.lastIndexOf('</think>');
            if (thinkAt !== -1) {
              const after = text.slice(thinkAt + 8).replace(/<\/?think>/g, '').trim();
              if (after) {
                send('\n[[R]]\n');
                answer = '';
                streamedChars = 0;
                push(after);
                text = after;
              }
            }
            if (!releasing && held) {
              const payloadCall = coerceToolCall(held);
              if (payloadCall) {
                held = '';
                let toolOutput = '';
                try {
                  toolOutput = await runTool(payloadCall.function.name, JSON.parse(payloadCall.function.arguments || '{}'), ctx);
                } catch (error) {
                  toolOutput = 'فشلت الأداة: ' + error.message;
                }
                const args = (() => {
                  try {
                    return JSON.parse(payloadCall.function.arguments || '{}');
                  } catch {
                    return {};
                  }
                })();
                if (payloadCall.function.name === 'create_document' && !toolOutput.startsWith('فشلت')) {
                  const pdf = /PDF:\s*(\S+)/.exec(toolOutput);
                  const docx = /DOCX:\s*(\S+)/.exec(toolOutput);
                  if (pdf || docx) {
                    push(
                      '📥 **' + String(args.title || 'مستند') + '**: ' +
                        [pdf ? '[تحميل PDF](' + pdf[1] + ')' : null, docx ? '[تحميل DOCX](' + docx[1] + ')' : null]
                          .filter(Boolean)
                          .join(' · ')
                    );
                  } else {
                    push(TOOL_FAIL_LINE);
                  }
                } else {
                  push(TOOL_FAIL_LINE);
                }
              } else {
                release();
              }
            }
            return text;
          };

          const openStream = async (candidate) => {
            usedModel = candidate.id;
            send(MODEL + candidate.id + '\n');
            const iterator = streamChat({
              model: candidate.id,
              provider: candidate.provider,
              temperature: settings.temperature,
              messages: payload,
            })[Symbol.asyncIterator]();
            // The first word is watched: silence past the budget aborts the
            // request and hands over to the next model instead of waiting.
            const first = await new Promise((resolve, reject) => {
              let stalled = false;
              const stop = () => {
                stalled = true;
                try {
                  iterator.trace?.abort?.();
                } catch {
                  // already gone
                }
                const stall = new Error('provider sent no first token');
                stall.noRetry = true;
                reject(stall);
              };
              const timer = setTimeout(stop, FIRST_TOKEN_MS);
              iterator.next().then(
                (value) => {
                  clearTimeout(timer);
                  resolve(value);
                },
                (error) => {
                  clearTimeout(timer);
                  // The abort we asked for surfaces as its own error; it still
                  // means the model stayed silent, so it must not be retried.
                  if (stalled) return;
                  reject(error);
                }
              );
            });
            // An empty stream is a failure, not an answer.
            if (first.done) throw new Error('empty stream');
            return { iterator, first };
          };

          let leaked = false;
          let toolRounds = 0;
          const answerChoice =
            slowModel && choice.id === slowModel
              ? fallbackChoices(choice)[0] || choice
              : choice;
          try {
            while (true) {
              const started = await withFallback({
                choice: answerChoice,
                progress,
                run: (candidate) => openStream(candidate),
              });
              const text = await runStream(started.iterator, started.first);
              let calls = streamTools ? started.iterator.trace?.toolCalls || [] : [];
              if (streamTools && !calls.length) {
                // The model may ask for a tool in plain text instead of a tool
                // call; that text is a request, never the answer.
                const asked = coerceToolCall(text);
                if (asked) {
                  calls = [
                    {
                      id: asked.id,
                      name: asked.function.name,
                      arguments: asked.function.arguments,
                    },
                  ];
                }
              }
              if (!calls.length) {
                leaked = detectLeak(text);
                break;
              }
              // The stream asked for a tool: run it, then stream the answer
              // again. Whatever text came before the request is not the answer.
              payload.push({
                role: 'assistant',
                content: text || '',
                tool_calls: calls.map((call, index) => ({
                  id: call.id || 'call_' + index,
                  type: 'function',
                  function: { name: call.name, arguments: call.arguments || '{}' },
                })),
              });
              for (const [index, call] of calls.entries()) {
                let output = '';
                let args = {};
                try {
                  args = JSON.parse(call.arguments || '{}');
                } catch {
                  args = {};
                }
                try {
                  output = await runTool(call.name, args, ctx);
                } catch (error) {
                  output = 'فشلت الأداة: ' + error.message;
                }
                toolTrace.push({ name: call.name, args, output: String(output).slice(0, 300) });
                const pdf = /PDF:\s*(\S+)/.exec(output);
                const docx = /DOCX:\s*(\S+)/.exec(output);
                if (call.name === 'create_document' && (pdf || docx)) {
                  documentLinks.push({
                    title: String(args.title || 'مستند'),
                    pdf: pdf ? pdf[1] : null,
                    docx: docx ? docx[1] : null,
                  });
                }
                payload.push({
                  role: 'tool',
                  tool_call_id: call.id || 'call_' + index,
                  content: String(output).slice(0, 8000),
                });
              }
              toolRounds += 1;
              if (toolRounds >= 3) {
                leaked = detectLeak(text);
                break;
              }
              send('\n[[R]]\n');
              answer = '';
              streamedChars = 0;
            }
          } catch (error) {
            throw error;
          }

          if (leaked) {
            const next = fallbackChoices(choice)[0];
            // Drop whatever reached the browser and start the answer again.
            send('\n[[R]]\n');
            answer = '';
            streamedChars = 0;
            let fixed = false;
            if (next) {
              try {
                const started = await openStream(next);
                const text = await runStream(started.iterator, started.first);
                fixed = !detectLeak(text) && Boolean(text.trim());
              } catch {
                fixed = false;
              }
            }
            if (!fixed) {
              send('\n[[R]]\n');
              answer = '';
              push(LEAK_LINE);
            }
          }
        }
        if (noteLength && answer.length === noteLength) {
          // Nothing but the status line arrived: never leave the reader with a
          // search note and silence.
          push('\nمش قادر أتأكد من ده دلوقتي، والبحث لم يرجع نتيجة. ');
        } else if (!answer.trim()) {
          // Whatever happened above, an empty turn is never sent: the reader
          // always gets one honest line instead of nothing.
          push('مش قادر أجهّز إجابة دلوقتي. جرّب تبعت السؤال تاني بعد لحظة.');
        }
        if (ctx.sources.length) {
          const unique = [];
          const usedUrls = new Set();
          for (const item of ctx.sources) {
            if (!item.url || usedUrls.has(item.url)) continue;
            usedUrls.add(item.url);
            unique.push(item);
          }
          if (unique.length) {
            const list = unique
              .slice(0, 6)
              .map((item, index) => index + 1 + '. [' + (item.title || item.url) + '](' + item.url + ')')
              .join('\n');
            push('\n\n**المصادر**\n' + list);
          }
        }
        if (cutShort) {
          // The line the owner reads is rendered by the client from this marker;
          // it is stored too, so a reloaded conversation still says so.
          answer += '\n\n' + CUT;
          send('\n' + CUT + '\n');
        }
      } catch (error) {
        fail(error);
      } finally {
        finished = true;
        // The write-back happens BEFORE the response closes: once the stream is
        // closed the platform may end the function, and an awaited write after
        // that point never lands.
        if (keepHistory && answer.trim()) {
          try {
            await savedTurn;
            // Postgres refuses NUL bytes and lone surrogates, and a model can
            // emit either. A refused write used to lose the whole answer
            // silently, so the text is cleaned first and retried once.
            const stored = String(answer)
              .replace(/\u0000/g, '')
              .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '')
              .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
            const write = await supabase.from('messages').insert({
              conversation_id: conversationId,
              role: 'assistant',
              content: stored,
            });
            if (write?.error) {
              await supabase.from('messages').insert({
                conversation_id: conversationId,
                role: 'assistant',
                content: stored.replace(/[\u0001-\u0008\u000B\u000C\u000E-\u001F]/g, ''),
              });
            }
            const title = message.length > 60 ? message.slice(0, 60) + '…' : message;
            await supabase
              .from('conversations')
              .update({ title, updated_at: new Date().toISOString() })
              .eq('id', conversationId)
              .eq('title', 'محادثة جديدة');
          } catch {
            // the answer already reached the browser; a failed write is not fatal
          }
        }
        try {
          controller.close();
        } catch {
          // already closed
        }
        log({ status: 'completed', chars: answer.length, model: usedModel, tool_ms: toolMs });
      }
    },
    cancel() {
      // The browser stopped the answer (or navigated away): keep what arrived
      // and mark it as stopped, so the conversation shows the partial reply.
      try {
        activeIterator?.return?.();
      } catch {
        // nothing to clean up
      }
      const partial = answer;
      answer = '';
      if (partial.trim()) {
        supabase
          .from('messages')
          .insert({
            conversation_id: conversationId,
            role: 'assistant',
            content: partial + '\n\n' + STOP,
          })
          .then(() => {});
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
