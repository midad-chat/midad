import { NextResponse } from 'next/server';
import { hasSession } from '@/lib/auth';
import { db } from '@/lib/db';
import { extractText } from '@/lib/extract';
import { chunkText } from '@/lib/chunk';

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

  const supabase = db();
  const { data: document, error: docError } = await supabase
    .from('documents')
    .insert({
      filename: file.name,
      mime_type: file.type || null,
      byte_size: file.size,
      page_count: extracted.pageCount,
      processing_status: 'ready',
    })
    .select('id,filename')
    .single();
  if (docError) return NextResponse.json({ error: docError.message }, { status: 500 });

  const rows = chunks.map((content, index) => ({
    document_id: document.id,
    chunk_index: index,
    content,
    metadata: { filename: file.name },
  }));
  const { error: chunkError } = await supabase.from('document_chunks').insert(rows);
  if (chunkError) return NextResponse.json({ error: chunkError.message }, { status: 500 });

  return NextResponse.json({ document, chunks: rows.length, ocr: Boolean(extracted.ocr) });
}

export async function DELETE(request) {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const id = new URL(request.url).searchParams.get('id');
  if (!id) return NextResponse.json({ error: 'no id' }, { status: 400 });
  const { error } = await db().from('documents').delete().eq('id', id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
