import { NextResponse } from 'next/server';
import { safeEqual, sessionCookie, userToken } from '@/lib/auth';

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const expected = process.env.SITE_PASSWORD || '';
  if (!expected || !safeEqual(body.password || '', expected)) {
    return NextResponse.json({ error: 'invalid password' }, { status: 401 });
  }
  const response = NextResponse.json({ ok: true });
  const cookie = sessionCookie(userToken());
  response.cookies.set(cookie.name, cookie.value, cookie);
  return response;
}
