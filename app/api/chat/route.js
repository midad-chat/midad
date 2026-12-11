import { NextResponse } from 'next/server';
import { hasSession } from '@/lib/auth';
import { db } from '@/lib/db';
import { composeSystem, getSettings } from '@/lib/settings';
import { streamChat } from '@/lib/providers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const HISTORY_LIMIT = 40;

export async function POST(request) {
  if (!(await hasSession())) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const body = await request.json().catch(() => ({}));
  const message = String(body.message || '').trim();
  const conversationId = body.conversationId;

  if (!message || !conversationId) {
    return NextResponse.json({ error: 'message and conversationId are required' }, { status: 400 });
  }

  const settings = await getSettings();
  const supabase = db();

  let history = [];
  if (settings.history_enabled) {
    const { data } = await supabase
      .from('messages')
      .select('role,content')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true })
      .limit(HISTORY_LIMIT);
    history = data || [];

    await supabase.from('messages').insert({
      conversation_id: conversationId,
      role: 'user',
      content: message,
    });
    await supabase
      .from('conversations')
      .update({ updated_at: new Date().toISOString() })
      .eq('id', conversationId);
  }

  const payload = [
    { role: 'system', content: composeSystem(settings) },
    ...history.map((item) => ({ role: item.role, content: item.content })),
    { role: 'user', content: message },
  ];

  const iterator = streamChat({
    model: settings.model,
    temperature: settings.temperature,
    messages: payload,
  })[Symbol.asyncIterator]();

  let first;
  try {
    first = await iterator.next();
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 502 });
  }

  const encoder = new TextEncoder();
  let answer = '';

  const stream = new ReadableStream({
    async start(controller) {
      try {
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
