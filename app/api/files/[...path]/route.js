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
  // Serve by extension: storage can hand back a generic type, and a document
  // preview must open as a page, not as a download or a wall of source.
  const servedExt = (path.split('.').pop() || '').toLowerCase();
  const TYPES = {
    html: 'text/html; charset=utf-8',
    pdf: 'application/pdf',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    txt: 'text/plain; charset=utf-8',
    py: 'text/plain; charset=utf-8',
  };
  if (TYPES[servedExt]) file.mime = TYPES[servedExt];
  const params2 = new URL(request.url).searchParams;
  const inline = params2.get('inline') === '1';
  const requested = params2.get('name');
  const name = requested || path.split('/').pop() || 'file';
  // Browsers use the RFC 5987 form for the Arabic name; the plain filename is
  // a fallback for clients that ignore it.
  const ext = /\.([A-Za-z0-9]{1,5})$/.exec(name);
  const cleaned = name.replace(/[^\x20-\x7E]/g, '').replace(/["\\]/g, '').trim();
  const asciiName = /[A-Za-z0-9]/.test(cleaned) ? cleaned : 'document' + (ext ? '.' + ext[1] : '');
  return new Response(file.bytes, {
    headers: {
      'Content-Type': file.mime,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'Cache-Control': 'private, max-age=0, no-store',
    },
  });
}
