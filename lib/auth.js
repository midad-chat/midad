import { cookies } from 'next/headers';
import crypto from 'crypto';

const SECRET = process.env.SESSION_SECRET || 'midad-dev-secret';

export function hash(value) {
  return crypto.createHmac('sha256', SECRET).update(String(value)).digest('hex');
}

export function userToken() {
  return hash('user:' + (process.env.SITE_PASSWORD || ''));
}

export async function hasSession() {
  const jar = await cookies();
  return jar.get('midad_user')?.value === userToken();
}

export function sessionCookie(value) {
  return {
    name: 'midad_user',
    value,
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
  };
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}
