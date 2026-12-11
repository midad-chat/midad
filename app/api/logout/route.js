import { NextResponse } from 'next/server';
import { sessionCookie } from '@/lib/auth';

export async function POST() {
  const response = NextResponse.json({ ok: true });
  const cookie = sessionCookie('');
  response.cookies.set(cookie.name, '', { ...cookie, maxAge: 0 });
  return response;
}
