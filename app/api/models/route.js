import { NextResponse } from 'next/server';
import { hasSession } from '@/lib/auth';
import { MODELS } from '@/lib/models';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Which models this deployment can actually reach: a model whose provider key
// is missing is never offered, so the picker cannot claim a provider the app
// does not use.
export async function GET() {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const available = MODELS.filter((model) => {
    if (model.provider === 'gemini' || model.provider === 'google') return Boolean(process.env.GEMINI_API_KEY);
    if (model.provider === 'openrouter') return Boolean(process.env.OPENROUTER_API_KEY);
    return Boolean(process.env.GROQ_API_KEY);
  }).map((model) => ({ id: model.id, label: model.label }));
  return NextResponse.json({ models: available });
}
