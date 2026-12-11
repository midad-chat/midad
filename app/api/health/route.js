import { NextResponse } from 'next/server';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  const started = Date.now();
  let database = 'ok';
  try {
    const { error } = await db().from('settings').select('id').limit(1);
    if (error) database = 'error: ' + error.message;
  } catch (error) {
    database = 'error: ' + error.message;
  }
  return NextResponse.json(
    {
      status: database === 'ok' ? 'ok' : 'degraded',
      database,
      provider: process.env.MODEL_PROVIDER || 'groq',
      build: 'bidi-ocr-v3',
      uptime_ms: Math.round(process.uptime() * 1000),
      check_ms: Date.now() - started,
    },
    { status: database === 'ok' ? 200 : 503 }
  );
}
