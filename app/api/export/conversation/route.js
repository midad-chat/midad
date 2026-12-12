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
  const raw = (rows || []).filter((row) => String(row.content || '').trim());
  if (!raw.length) return NextResponse.json({ error: 'المحادثة فاضية' }, { status: 400 });
  // Pair every question with its answer. A turn whose answer never arrived is
  // printed as one honest line instead of a question with nobody answering.
  const messages = [];
  let unanswered = 0;
  for (let index = 0; index < raw.length; index += 1) {
    const row = raw[index];
    if (row.role === 'assistant') {
      messages.push(row);
      continue;
    }
    const next = raw[index + 1];
    messages.push(row);
    if (next && next.role === 'assistant') {
      messages.push(next);
      index += 1;
    } else {
      unanswered += 1;
      messages.push({ role: 'assistant', content: 'لم يصل رد على هذه الرسالة.', created_at: row.created_at });
    }
  }

  const title = String(conversation.title || 'محادثة مِداد').slice(0, 120);
  const parts = ['# ' + title, '', 'تاريخ المحادثة: ' + arabicDate(conversation.created_at), ''];
  for (const message of messages) {
    parts.push(message.role === 'user' ? '## أنت' : '## مِداد');
    parts.push(String(message.content));
    parts.push('');
  }

  if (String(body?.format || 'pdf') === 'docx') {
    try {
      const { Document, Packer, Paragraph, TextRun, AlignmentType } = await import('docx');
      const line = (text, opts = {}) =>
        new Paragraph({
          bidirectional: true,
          alignment: AlignmentType.RIGHT,
          spacing: { after: opts.after ?? 120 },
          children: [
            new TextRun({
              text,
              rightToLeft: true,
              bold: Boolean(opts.bold),
              size: opts.size || 24,
              color: opts.color || '16202A',
            }),
          ],
        });
      const children = [line(title, { bold: true, size: 34, color: '0F2B3D', after: 200 })];
      children.push(line('تاريخ المحادثة: ' + arabicDate(conversation.created_at), { color: '6B7D8C', after: 300 }));
      const plain = (text) =>
        String(text)
          .replace(/\*\*([^*]+)\*\*/g, '$1')
          .replace(/`([^`]+)`/g, '$1')
          .replace(/^#{1,6}\s*/gm, '')
          .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 ($2)');
      for (const message of messages) {
        children.push(
          line(message.role === 'user' ? 'أنت' : 'مِداد', {
            bold: true,
            size: 26,
            color: message.role === 'user' ? '33475A' : '12608A',
            after: 80,
          })
        );
        for (const para of String(message.content).split(/\n{2,}/)) {
          const text = plain(para).trim();
          if (text) children.push(line(text, { after: 140 }));
        }
      }
      const doc = new Document({ sections: [{ properties: {}, children }] });
      const buffer = await Packer.toBuffer(doc);
      const folder = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const stored = await putFile('chat-' + Date.now() + '.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer, folder);
      return NextResponse.json({
        url: '/api/files/' + stored + '?name=' + encodeURIComponent(safeFileName(title, 'docx', 'chat')),
        messages: messages.length,
        unanswered,
        bytes: buffer.length,
      });
    } catch (error) {
      return NextResponse.json({ error: 'تعذر إنشاء ملف DOCX: ' + error.message }, { status: 500 });
    }
  }

  try {
    const pdf = await buildAnswerPdf(title, parts.join('\n'));
    const folder = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const stored = await putFile('chat-' + Date.now() + '.pdf', 'application/pdf', pdf, folder);
    return NextResponse.json({
      url: '/api/files/' + stored + '?name=' + encodeURIComponent(safeFileName(title, 'pdf', 'chat')),
      messages: messages.length,
      unanswered,
      bytes: pdf.length,
    });
  } catch (error) {
    return NextResponse.json({ error: 'تعذر إنشاء ملف PDF: ' + error.message }, { status: 500 });
  }
}
