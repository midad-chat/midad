import { NextResponse } from 'next/server';
import { hasSession } from '@/lib/auth';
import { db } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Save a thought in the conversation without asking the model anything.
export async function POST(request) {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null);
  const text = String(body?.text || '').trim().slice(0, 4000);
  if (!text) return NextResponse.json({ error: 'لا يوجد نص' }, { status: 400 });
  const supabase = db();
  let conversationId = String(body?.conversationId || '');
  if (!conversationId) {
    const created = await supabase
      .from('conversations')
      .insert({ title: text.slice(0, 60) })
      .select('id')
      .single();
    conversationId = created.data?.id || '';
  }
  if (!conversationId) return NextResponse.json({ error: 'تعذر إنشاء محادثة' }, { status: 500 });
  const { error } = await supabase.from('messages').insert({
    conversation_id: conversationId,
    role: 'user',
    content: text,
  });
  if (error) return NextResponse.json({ error: 'تعذر الحفظ: ' + error.message }, { status: 500 });
  return NextResponse.json({ conversationId });
}
