import { NextResponse } from 'next/server';
import { hasSession } from '@/lib/auth';
import { putFile } from '@/lib/files';
import { buildAnswerPdf } from '@/lib/export';
import { safeFileName } from '@/lib/docgen';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(request) {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null);
  const markdown = String(body?.markdown || '').slice(0, 40000);
  const title = String(body?.title || 'إجابة مِداد').slice(0, 120);
  if (!markdown.trim()) {
    return NextResponse.json({ error: 'لا يوجد نص لتصديره' }, { status: 400 });
  }
  try {
    const pdf = await buildAnswerPdf(title, markdown);
    const folder = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const stored = await putFile('answer-' + Date.now() + '.pdf', 'application/pdf', pdf, folder);
    return NextResponse.json({
      url: '/api/files/' + stored + '?name=' + encodeURIComponent(safeFileName(title, 'pdf', 'answer')),
      bytes: pdf.length,
    });
  } catch (error) {
    return NextResponse.json({ error: 'تعذر إنشاء ملف PDF: ' + error.message }, { status: 500 });
  }
}
