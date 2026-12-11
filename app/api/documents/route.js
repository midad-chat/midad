import { NextResponse } from 'next/server';
import { hasSession } from '@/lib/auth';
import { db } from '@/lib/db';
import crypto from 'crypto';
import { extractText } from '@/lib/extract';
import { chunkText } from '@/lib/chunk';
import { putObject, removeObject, uploadPath } from '@/lib/files';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET() {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const { data, error } = await db()
    .from('documents')
    .select('id,filename,mime_type,byte_size,page_count,created_at')
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ documents: data || [] });
}

export async function POST(request) {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  if (!file || typeof file === 'string') {
    return NextResponse.json({ error: 'no file' }, { status: 400 });
  }
  if (file.size > 15 * 1024 * 1024) {
    return NextResponse.json({ error: 'الحد الأقصى 15 ميجابايت' }, { status: 413 });
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  const conversationId = String(form?.get('conversationId') || '').trim() || null;
  const supabase = db();

  // The same file uploaded again is read from what was already extracted, so a
  // repeat question never pays for OCR twice.
  const { data: existing } = await supabase
    .from('documents')
    .select('id,filename,page_count')
    .eq('content_hash', hash)
    .limit(1)
    .maybeSingle();
  if (existing) {
    const { count } = await supabase
      .from('document_chunks')
      .select('id', { count: 'exact', head: true })
      .eq('document_id', existing.id);
    if (count) {
      if (conversationId) {
        await supabase
          .from('document_chunks')
          .update({ metadata: { filename: existing.filename, conversation_id: conversationId, hash } })
          .eq('document_id', existing.id);
      }
      return NextResponse.json({
        document: { id: existing.id, filename: existing.filename },
        chunks: count,
        ocr: false,
        cached: true,
      });
    }
  }

  let extracted;
  try {
    extracted = await extractText(buffer, file.name, file.type);
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 415 });
  }
  // Some PDF text layers carry NUL bytes or lone surrogates, which Postgres
  // refuses to store ("unsupported Unicode escape sequence"). Drop them here so
  // a readable file never fails on one bad code unit.
  const clean = String(extracted.text || '')
    // Chrome and Word write bidi control marks into the PDF text layer; they
    // are invisible but they scramble the words for the model, so drop them.
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c]/g, '')
    .replace(/\u0000/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '')
    .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
  // When the file had to be read optically and little came back, tell the model
  // so it describes what was recovered instead of calling the file unreadable.
  const note = extracted.partial
    ? '[ملاحظة استخراج: هذا الملف قُرئ بالتعرف الضوئي وجزء من نصه غير واضح. ' +
      'اذكر ما استطعت قراءته فعلاً، وقل بصراحة إن أجزاء منه غير مقروءة، ' +
      'ولا تقل إن الملف كله غير مقروء.]\n\n'
    : '';
  const chunks = chunkText(note + clean);
  if (!chunks.length) {
    return NextResponse.json(
      {
        error:
          'الملف يبدو صورة بلا نص مقروء، ولم أستطع استخراج أي كلام منه حتى بالتعرّف الضوئي. ' +
          'لو كان مسحاً ضوئياً بجودة منخفضة، جرّب نسخة أوضح.',
      },
      { status: 422 }
    );
  }

  // Keep the original bytes: the document rows are only an index over them.
  let stored = null;
  try {
    stored = await putObject(uploadPath(hash, file.name), file.type, buffer);
  } catch {
    stored = null;
  }

  const { data: document, error: docError } = await supabase
    .from('documents')
    .insert({
      filename: file.name,
      mime_type: file.type || null,
      byte_size: file.size,
      page_count: extracted.pageCount,
      content_hash: hash,
      processing_status: 'ready',
    })
    .select('id,filename')
    .single();
  if (docError) return NextResponse.json({ error: docError.message }, { status: 500 });

  const rows = chunks.map((content, index) => ({
    document_id: document.id,
    chunk_index: index,
    content,
    metadata: { filename: file.name, conversation_id: conversationId, hash, storage_path: stored },
  }));
  const { error: chunkError } = await supabase.from('document_chunks').insert(rows);
  if (chunkError) return NextResponse.json({ error: chunkError.message }, { status: 500 });

  return NextResponse.json({
    document,
    chunks: rows.length,
    ocr: Boolean(extracted.ocr),
    partial: Boolean(extracted.partial),
    stored: Boolean(stored),
  });
}

export async function DELETE(request) {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const id = params.get('id');
  if (!id) return NextResponse.json({ error: 'no id' }, { status: 400 });
  const supabase = db();
  const { data: doc } = await supabase
    .from('documents')
    .select('id,filename,content_hash')
    .eq('id', id)
    .maybeSingle();
  await supabase.from('document_chunks').delete().eq('document_id', id);
  const { error } = await supabase.from('documents').delete().eq('id', id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  // The bytes stay unless this is the last document using them and the caller
  // is deleting the conversation itself.
  if (params.get('purge') === '1' && doc?.content_hash) {
    const { count } = await supabase
      .from('documents')
      .select('id', { count: 'exact', head: true })
      .eq('content_hash', doc.content_hash);
    if (!count) await removeObject(uploadPath(doc.content_hash, doc.filename));
  }
  return NextResponse.json({ ok: true });
}
