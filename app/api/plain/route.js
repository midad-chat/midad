import { hasSession } from '@/lib/auth';
import { composeSystem, getSettings } from '@/lib/settings';
import { completeChat } from '@/lib/providers';
import { resolveModel } from '@/lib/models';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const page = (body) =>
  '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<title>مِداد</title><style>body{font-family:system-ui,sans-serif;background:#faf8f1;color:#23201a;' +
  'margin:0;padding:24px;line-height:1.9}main{max-width:680px;margin:0 auto}a{color:#0b4a3e}' +
  'form{display:flex;gap:8px;margin-top:18px}textarea{flex:1;min-height:64px;font:inherit;padding:8px}' +
  'button{font:inherit;padding:8px 14px;background:#0b4a3e;color:#fff;border:0;border-radius:8px}</style>' +
  '</head><body><main>' + body + '</main></body></html>';

const form = (value = '') =>
  '<form method="post" action="/api/plain"><textarea name="message" placeholder="اكتب سؤالك…">' +
  value.replace(/[<>&]/g, '') +
  '</textarea><button type="submit">إرسال</button></form>';

// A plain form for the case where the app's JavaScript never loads.
export async function POST(request) {
  if (!(await hasSession())) {
    return new Response(page('<h1>مِداد</h1><p>سجّل الدخول أولاً من <a href="/login">صفحة الدخول</a>.</p>'), {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
  const formData = await request.formData().catch(() => null);
  const message = String(formData?.get('message') || '').trim().slice(0, 2000);
  if (!message) {
    return new Response(page('<h1>مِداد</h1>' + form()), {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
  const settings = await getSettings();
  const preferred = process.env.GEMINI_API_KEY ? 'gemini-3.8-flash' : settings.model;
  const choice = resolveModel(undefined, preferred);
  let answer = '';
  try {
    const turn = await completeChat({
      provider: choice.provider,
      model: choice.id,
      temperature: settings.temperature,
      messages: [
        { role: 'system', content: composeSystem(settings) },
        { role: 'user', content: message },
      ],
    });
    answer = String(turn.content || '').trim();
  } catch (error) {
    answer = 'تعذر الوصول للنموذج: ' + error.message;
  }
  const safe = (text) => text.replace(/[<>&]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[ch]);
  return new Response(
    page(
      '<h1>مِداد</h1><p><strong>سؤالك:</strong> ' + safe(message) + '</p>' +
        '<p><strong>الإجابة:</strong></p><p>' + safe(answer || 'ما وصلتش إجابة.') + '</p>' +
        '<p><a href="/">رجوع للتطبيق</a></p>' + form()
    ),
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  );
}
