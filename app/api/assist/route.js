import { NextResponse } from 'next/server';
import { hasSession } from '@/lib/auth';
import { completeChat } from '@/lib/providers';
import { getSettings } from '@/lib/settings';
import { resolveModel } from '@/lib/models';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Two small helpers on the question before it is sent: tidy the Arabic, or
// translate it. The text comes back for the owner to edit, nothing is sent to
// the conversation.
const TASKS = {
  proofread:
    'صحّح الإملاء والترقيم في النص التالي مع الحفاظ على المعنى والصياغة كما هي. ' +
    'أعد النص المصحّح فقط، بلا شرح ولا مقدمة ولا علامات اقتباس.',
  translate:
    'ترجم النص التالي إلى الإنجليزية ترجمة طبيعية موجزة. أعد الترجمة فقط، بلا شرح ولا مقدمة.',
};

export async function POST(request) {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null);
  const text = String(body?.text || '').trim().slice(0, 2000);
  const task = String(body?.task || '');
  if (!text) return NextResponse.json({ error: 'لا يوجد نص' }, { status: 400 });
  if (!TASKS[task]) return NextResponse.json({ error: 'مهمة غير معروفة' }, { status: 400 });

  const settings = await getSettings();
  const preferred = process.env.GEMINI_API_KEY ? 'gemini-3.8-flash' : settings.model;
  const choice = resolveModel(undefined, preferred);
  try {
    const turn = await completeChat({
      provider: choice.provider,
      model: choice.id,
      temperature: 0.2,
      messages: [
        { role: 'system', content: TASKS[task] },
        { role: 'user', content: text },
      ],
    });
    const out = String(turn.content || '').trim();
    if (!out) return NextResponse.json({ error: 'ما وصلش نص' }, { status: 502 });
    return NextResponse.json({ text: out.slice(0, 4000) });
  } catch (error) {
    return NextResponse.json({ error: 'تعذر تنفيذ الطلب: ' + error.message }, { status: 502 });
  }
}
