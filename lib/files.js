// Generated files live in a private Supabase Storage bucket and are served back
// through our own route, so a link only works for a signed-in owner.
const BUCKET = 'docs';

function cfg() {
  return {
    url: process.env.SUPABASE_URL,
    key: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
}

function asciiSafe(name) {
  const cleaned = String(name)
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'file';
}

export async function putFile(name, mime, bytes) {
  const { url, key } = cfg();
  const path = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}/${asciiSafe(name)}`;
  const res = await fetch(`${url}/storage/v1/object/${BUCKET}/${encodeURI(path)}`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': mime,
      'cache-control': '3600',
    },
    body: bytes,
  });
  if (!res.ok) throw new Error('تعذر حفظ الملف: ' + res.status);
  return path;
}

export async function getFile(path) {
  const { url, key } = cfg();
  const res = await fetch(`${url}/storage/v1/object/${BUCKET}/${encodeURI(path)}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  });
  if (!res.ok) return null;
  return {
    bytes: Buffer.from(await res.arrayBuffer()),
    mime: res.headers.get('content-type') || 'application/octet-stream',
  };
}
