import { NextResponse } from 'next/server';
import { hasSession } from '@/lib/auth';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

// The files that were uploaded inside one conversation, so a chip in an old
// message can still open its file after a reload. The message itself keeps only
// the name; the bytes live in storage, keyed by the chunk metadata.
export async function GET(_request, { params }) {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const { id } = await params;
  const { data, error } = await db()
    .from('document_chunks')
    .select('metadata,document_id,documents(filename,mime_type,byte_size)')
    .eq('metadata->>conversation_id', id)
    .limit(200);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const seen = new Set();
  const files = [];
  for (const row of data || []) {
    const name = row.documents?.filename || row.metadata?.filename;
    const path = row.metadata?.storage_path;
    if (!name || !path || seen.has(name)) continue;
    seen.add(name);
    files.push({
      name,
      path,
      type: row.documents?.mime_type || '',
      size: row.documents?.byte_size || 0,
    });
  }
  return NextResponse.json({ files });
}
