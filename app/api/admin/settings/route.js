import { NextResponse } from 'next/server';
import { hasSession } from '@/lib/auth';
import { getSettings, saveSettings } from '@/lib/settings';

export const dynamic = 'force-dynamic';

export async function GET() {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  return NextResponse.json({ settings: await getSettings() });
}

export async function PUT(request) {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const temperature = Math.min(2, Math.max(0, Number(body.temperature)));
  try {
    const settings = await saveSettings({
      system_prompt: String(body.system_prompt || ''),
      rules: String(body.rules || ''),
      model: String(body.model || '').trim(),
      temperature: Number.isFinite(temperature) ? temperature : 0.7,
      history_enabled: Boolean(body.history_enabled),
    });
    return NextResponse.json({ settings });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
