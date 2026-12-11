import { NextResponse } from 'next/server';
import { hasSession } from '@/lib/auth';
import { getFile } from '@/lib/files';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request, context) {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const params = await context.params;
  const path = (params.path || []).join('/');
  if (!path) return NextResponse.json({ error: 'missing path' }, { status: 400 });
  const file = await getFile(path);
  if (!file) return NextResponse.json({ error: 'not found' }, { status: 404 });
  const requested = new URL(request.url).searchParams.get('name');
  const name = requested || path.split('/').pop() || 'file';
  return new Response(file.bytes, {
    headers: {
      'Content-Type': file.mime,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      'Cache-Control': 'private, max-age=0, no-store',
    },
  });
}
