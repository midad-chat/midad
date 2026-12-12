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
  try {
    // A partial save changes only what it sends. Sending just a model used to
    // wipe the system prompt and switch history off.
    const current = await getSettings();
    const temperature = Math.min(2, Math.max(0, Number(body.temperature)));
    const settings = await saveSettings({
      system_prompt:
        body.system_prompt === undefined ? current.system_prompt : String(body.system_prompt || ''),
      rules: body.rules === undefined ? current.rules : String(body.rules || ''),
      model: body.model === undefined ? current.model : String(body.model || '').trim() || current.model,
      temperature: Number.isFinite(temperature) ? temperature : current.temperature,
      history_enabled:
        body.history_enabled === undefined ? current.history_enabled : Boolean(body.history_enabled),
    });
    return NextResponse.json({ settings });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
