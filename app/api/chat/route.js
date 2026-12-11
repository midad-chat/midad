import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { hasSession } from '@/lib/auth';
import { db } from '@/lib/db';
import { composeSystem, getSettings } from '@/lib/settings';
import { completeChat, streamChat } from '@/lib/providers';
import { TOOL_DECLARATIONS, runTool } from '@/lib/tools';
import { clientKey, rateLimit } from '@/lib/ratelimit';
import { resolveModel } from '@/lib/models';
import { buildContext, recentChunks, searchChunks } from '@/lib/retrieval';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const HISTORY_LIMIT = 40;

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
        model: extra.model,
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
  const conversationId = body.conversationId;
  const regenerate = Boolean(body.regenerate);

  if (!message || !conversationId) {
    return NextResponse.json({ error: 'message and conversationId are required' }, { status: 400 });
  }
  if (String(message).length > 8000) {
    return NextResponse.json({ error: 'message too long' }, { status: 413 });
  }

  const settings = await getSettings();
  const choice = resolveModel(body.model, settings.model);
  const model = choice.id;
  const supabase = db();

  let history = [];
  if (settings.history_enabled) {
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
      }
    }
    const { data } = await supabase
      .from('messages')
      .select('role,content')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true })
      .limit(HISTORY_LIMIT);
    history = data || [];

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
  }

  let systemContent = composeSystem(settings);
  try {
    let chunks = await searchChunks(message);
    if (!chunks.length) chunks = await recentChunks();
    const context = buildContext(chunks);
    if (context) systemContent += '\n\n' + context;
  } catch {
    // retrieval is best effort; a miss must never block the answer
  }

  const payload = [
    { role: 'system', content: systemContent },
    ...history.map((item) => ({ role: item.role, content: item.content })),
    { role: 'user', content: message },
  ];

  // Tool round: one non-streaming call that may ask for a tool. If it does, run
  // it (at most 3 rounds), append the result, and let the final answer stream.
  const toolTrace = [];
  const seen = new Map();
  let lastFailed = null;
  const failedFetches = [];
  const documentLinks = [];
  if (body.tools !== false) {
    try {
      for (let round = 0; round < 3; round += 1) {
        const turn = await completeChat({
          provider: choice.provider,
          model,
          temperature: settings.temperature,
          messages: payload,
          tools: TOOL_DECLARATIONS,
        });
        if (!turn.toolCalls.length) {
          if (round === 0 && turn.content) {
            // No tool needed: answer straight away, no second round trip.
            const text = turn.content;
            if (settings.history_enabled) {
              await supabase.from('messages').insert({
                conversation_id: conversationId,
                role: 'assistant',
                content: text,
              });
            }
            log({ status: 'completed', chars: text.length, tools: 0 });
            return new Response(text, {
              headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
            });
          }
          break;
        }
        payload.push({ role: 'assistant', content: turn.content || '', tool_calls: turn.toolCalls });
        let repeated = false;
        let emptyResult = false;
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
              output = await runTool(call.function.name, args);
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
            if (output.startsWith('لم أستطع قراءة نص مفهوم') || output.startsWith('لم أجد نتائج') || output.startsWith('فشلت الأداة')) {
              emptyResult = true;
              lastFailed = toolTrace[toolTrace.length - 1];
              if (output.startsWith('لم أستطع قراءة نص مفهوم')) failedFetches.push(String(args.url || ''));
            }
          }
          payload.push({ role: 'tool', tool_call_id: call.id, content: output.slice(0, 6000) });
        }
        if (repeated || emptyResult) break;
      }
    } catch {
      // a failed tool round must never block a plain answer
    }
    if (failedFetches.length) {
      payload.push({
        role: 'system',
        content:
          'الأداة لم تُرجع أي نص مقروء من: ' + failedFetches.join(' , ') + '. ' +
          'ممنوع وصف محتوى هذه الصفحات أو تخمين ما فيها. قل بصراحة إنها لم تُقرأ ' +
          '(غالباً تحتاج JavaScript أو تسجيل دخول أو ليست صفحة HTML)، واقترح بديلاً عملياً.',
      });
    }
  }

  const iterator = streamChat({
    model,
    provider: choice.provider,
    temperature: settings.temperature,
    messages: payload,
  })[Symbol.asyncIterator]();

  let first;
  try {
    first = await iterator.next();
  } catch (error) {
    log({ status: 'provider_error', detail: String(error.message).slice(0, 120) });
    return NextResponse.json({ error: error.message }, { status: 502 });
  }

  const encoder = new TextEncoder();
  const linkLines = documentLinks
    .map(
      (doc) =>
        '📥 **' + doc.title + '**: ' +
        [
          doc.pdf ? '[تحميل PDF](' + doc.pdf + ')' : null,
          doc.docx ? '[تحميل DOCX](' + doc.docx + ')' : null,
        ]
          .filter(Boolean)
          .join(' · ')
    )
    .join('\n');
  const toolNote = toolNoteFor(toolTrace, lastFailed) + (linkLines ? linkLines + '\n\n' : '');
  let answer = toolNote;

  const stream = new ReadableStream({
    async start(controller) {
      try {
        if (toolNote) controller.enqueue(encoder.encode(toolNote));
        if (!first.done && first.value) {
          answer += first.value;
          controller.enqueue(encoder.encode(first.value));
        }
        while (true) {
          const { value, done } = await iterator.next();
          if (done) break;
          if (value) {
            answer += value;
            controller.enqueue(encoder.encode(value));
          }
        }
      } catch (error) {
        controller.enqueue(encoder.encode('\n\n[انقطع الاتصال: ' + error.message + ']'));
      } finally {
        controller.close();
        log({ status: 'completed', chars: answer.length });
        if (settings.history_enabled && answer.trim()) {
          try {
            await supabase.from('messages').insert({
              conversation_id: conversationId,
              role: 'assistant',
              content: answer,
            });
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
      }
    },
    cancel() {
      // The browser stopped the answer (or navigated away): keep what arrived
      // and mark it as stopped, so the conversation shows the partial reply.
      try {
        iterator.return?.();
      } catch {
        // nothing to clean up
      }
      if (settings.history_enabled && answer.trim()) {
        supabase
          .from('messages')
          .insert({
            conversation_id: conversationId,
            role: 'assistant',
            content: answer + '\n\n[تم إيقاف الرد]',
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
