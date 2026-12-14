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
  const source = String(name || '');
  const cleaned = source
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  // An Arabic title strips to nothing but its extension: "-.pdf" became ".pdf"
  // and the file landed with no name at all. Keep a readable name instead; the
  // Arabic one still travels in the download query.
  if (!cleaned || /^\.[A-Za-z0-9]{1,5}$/.test(cleaned)) {
    const ext = (/\.([A-Za-z0-9]{1,5})$/.exec(source) || [])[1] || 'bin';
    return 'document-' + Date.now().toString(36) + '.' + ext;
  }
  return cleaned;
}

export async function putFile(name, mime, bytes, folder) {
  const { url, key } = cfg();
  const dir = folder || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const path = `${dir}/${asciiSafe(name)}`;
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

// Uploaded source files are kept byte-for-byte under a hash path, so the
// original can be read again later and cleaning up document rows never
// destroys the only copy.
export async function putObject(path, mime, bytes) {
  const { url, key } = cfg();
  const res = await fetch(`${url}/storage/v1/object/${BUCKET}/${encodeURI(path)}`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': mime || 'application/octet-stream',
      'cache-control': '3600',
      'x-upsert': 'true',
    },
    body: bytes,
  });
  if (!res.ok) throw new Error('تعذر حفظ الملف الأصلي: ' + res.status);
  return path;
}

export async function getObject(path) {
  const { url, key } = cfg();
  const res = await fetch(`${url}/storage/v1/object/${BUCKET}/${encodeURI(path)}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  });
  if (!res.ok) return null;
  return Buffer.from(await res.arrayBuffer());
}

export async function removeObject(path) {
  const { url, key } = cfg();
  await fetch(`${url}/storage/v1/object/${BUCKET}/${encodeURI(path)}`, {
    method: 'DELETE',
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  }).catch(() => {});
}

export function uploadPath(hash, filename) {
  const ext = (/\.[A-Za-z0-9]{1,5}$/.exec(String(filename || '')) || [''])[0].toLowerCase();
  return 'uploads/' + hash + ext;
}
