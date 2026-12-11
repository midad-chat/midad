import { NextResponse } from 'next/server';
import { hasSession } from '@/lib/auth';
import { db } from '@/lib/db';
import { putFile } from '@/lib/files';
import { buildAnswerPdf } from '@/lib/export';
import { safeFileName } from '@/lib/docgen';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function arabicDate(value) {
  try {
    return new Intl.DateTimeFormat('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' }).format(
      new Date(value || Date.now())
    );
  } catch {
    return '';
  }
}

export async function POST(request) {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null);
  const conversationId = String(body?.conversationId || '').trim();
  if (!conversationId) return NextResponse.json({ error: 'لا توجد محادثة للتصدير' }, { status: 400 });

  const supabase = db();
  const { data: conversation } = await supabase
    .from('conversations')
    .select('id,title,created_at')
    .eq('id', conversationId)
    .maybeSingle();
  if (!conversation) return NextResponse.json({ error: 'المحادثة غير موجودة' }, { status: 404 });

  const { data: rows, error } = await supabase
    .from('messages')
    .select('role,content,created_at')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: true })
    .limit(400);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const messages = (rows || []).filter((row) => String(row.content || '').trim());
  if (!messages.length) return NextResponse.json({ error: 'المحادثة فاضية' }, { status: 400 });

  const title = String(conversation.title || 'محادثة مِداد').slice(0, 120);
  const parts = ['# ' + title, '', 'تاريخ المحادثة: ' + arabicDate(conversation.created_at), ''];
  for (const message of messages) {
    parts.push(message.role === 'user' ? '## أنت' : '## مِداد');
    parts.push(String(message.content));
    parts.push('');
  }

  try {
    const pdf = await buildAnswerPdf(title, parts.join('\n'));
    const folder = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const stored = await putFile('chat-' + Date.now() + '.pdf', 'application/pdf', pdf, folder);
    return NextResponse.json({
      url: '/api/files/' + stored + '?name=' + encodeURIComponent(safeFileName(title, 'pdf', 'chat')),
      messages: messages.length,
      bytes: pdf.length,
    });
  } catch (error) {
    return NextResponse.json({ error: 'تعذر إنشاء ملف PDF: ' + error.message }, { status: 500 });
  }
}
