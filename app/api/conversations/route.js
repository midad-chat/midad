import { NextResponse } from 'next/server';
import { hasSession } from '@/lib/auth';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const { data, error } = await db()
    .from('conversations')
    .select('id,title,updated_at,messages(count)')
    .order('updated_at', { ascending: false })
    .limit(100);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  // A conversation that never got a message is not a chat yet, so it stays out
  // of the drawer instead of showing up as another "محادثة جديدة".
  const conversations = (data || []).map((row) => ({
    id: row.id,
    title: row.title,
    updated_at: row.updated_at,
    message_count: row.messages?.[0]?.count ?? 0,
  }));

  // Older chats can still carry the placeholder title. Take the title from the
  // first thing the owner wrote in them, and keep it, so the drawer never shows
  // a list of identical "محادثة جديدة" rows.
  const untitled = conversations.filter(
    (row) => row.message_count > 0 && (!row.title || row.title === 'محادثة جديدة')
  );
  if (untitled.length) {
    const { data: firsts } = await db()
      .from('messages')
      .select('conversation_id,content,created_at')
      .in('conversation_id', untitled.map((row) => row.id))
      .eq('role', 'user')
      .order('created_at', { ascending: true });
    const seen = new Map();
    for (const message of firsts || []) {
      if (!seen.has(message.conversation_id)) seen.set(message.conversation_id, message.content);
    }
    for (const row of untitled) {
      const first = String(seen.get(row.id) || '').replace(/\s+/g, ' ').trim();
      if (!first) continue;
      row.title = first.slice(0, 60);
      await db().from('conversations').update({ title: row.title }).eq('id', row.id);
    }
  }

  return NextResponse.json({ conversations });
}

export async function POST() {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const { data, error } = await db()
    .from('conversations')
    .insert({ title: 'محادثة جديدة' })
    .select('id,title,updated_at')
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ conversation: data });
}
