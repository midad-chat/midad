import { redirect } from 'next/navigation';
import { hasSession } from '@/lib/auth';
import Chat from './Chat';

export const dynamic = 'force-dynamic';

export default async function Home() {
  if (!(await hasSession())) redirect('/login');
  return (
    <>
      <noscript>
        <div style={{ maxWidth: 680, margin: '24px auto', padding: '0 16px', lineHeight: 1.9 }}>
          <h1>مِداد</h1>
          <p>التطبيق الكامل يحتاج JavaScript. من غيرها تقدر تسأل من هنا:</p>
          <form method="post" action="/api/plain">
            <textarea
              name="message"
              placeholder="اكتب سؤالك…"
              style={{ width: '100%', minHeight: 72, font: 'inherit', padding: 8 }}
            />
            <button type="submit" style={{ font: 'inherit', padding: '8px 14px', marginTop: 8 }}>
              إرسال
            </button>
          </form>
        </div>
      </noscript>
      <Chat />
    </>
  );
}
