import { NextResponse } from 'next/server';
import { hasSession } from '@/lib/auth';
import { db } from '@/lib/db';
import { removeObject, uploadPath } from '@/lib/files';

export const dynamic = 'force-dynamic';

export async function GET(_request, { params }) {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const { id } = await params;
  const { data, error } = await db()
    .from('messages')
    .select('role,content,created_at')
    .eq('conversation_id', id)
    .order('created_at', { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ messages: data || [] });
}

export async function DELETE(_request, { params }) {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const { id } = await params;
  const supabase = db();

  // Files uploaded inside this conversation belong to it: deleting the
  // conversation is the only thing that removes their bytes.
  const { data: linked } = await supabase
    .from('document_chunks')
    .select('document_id')
    .eq('metadata->>conversation_id', id);
  const documentIds = [...new Set((linked || []).map((row) => row.document_id))];
  for (const documentId of documentIds) {
    const { data: doc } = await supabase
      .from('documents')
      .select('id,filename,content_hash')
      .eq('id', documentId)
      .maybeSingle();
    await supabase.from('document_chunks').delete().eq('document_id', documentId);
    await supabase.from('documents').delete().eq('id', documentId);
    if (doc?.content_hash) {
      const { count } = await supabase
        .from('documents')
        .select('id', { count: 'exact', head: true })
        .eq('content_hash', doc.content_hash);
      if (!count) await removeObject(uploadPath(doc.content_hash, doc.filename));
    }
  }

  await supabase.from('messages').delete().eq('conversation_id', id);
  const { error } = await supabase.from('conversations').delete().eq('id', id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, documents_removed: documentIds.length });
}
