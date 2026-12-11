// Saves a code block from an answer as a real file, so the owner can download
// it instead of selecting text out of the chat.
import { NextResponse } from 'next/server';
import { hasSession } from '@/lib/auth';
import { putFile } from '@/lib/files';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MIME = {
  py: 'text/x-python',
  js: 'text/javascript',
  mjs: 'text/javascript',
  ts: 'text/typescript',
  jsx: 'text/jsx',
  tsx: 'text/tsx',
  json: 'application/json',
  html: 'text/html',
  css: 'text/css',
  sql: 'application/sql',
  sh: 'application/x-sh',
  bash: 'application/x-sh',
  java: 'text/x-java',
  c: 'text/x-c',
  cpp: 'text/x-c++',
  cs: 'text/x-csharp',
  go: 'text/x-go',
  rb: 'text/x-ruby',
  php: 'text/x-php',
  rs: 'text/x-rust',
  swift: 'text/x-swift',
  kt: 'text/x-kotlin',
  dart: 'text/x-dart',
  yml: 'text/yaml',
  yaml: 'text/yaml',
  xml: 'text/xml',
  md: 'text/markdown',
  txt: 'text/plain',
};

// The model names languages the way a person would ("python", "javascript").
const ALIAS = {
  python: 'py', python3: 'py', javascript: 'js', node: 'js', typescript: 'ts',
  react: 'jsx', shell: 'sh', console: 'sh', zsh: 'sh', golang: 'go', rust: 'rs',
  kotlin: 'kt', csharp: 'cs', 'c++': 'cpp', plaintext: 'txt', text: 'txt',
  yml: 'yaml', sql: 'sql', json: 'json', html: 'html', css: 'css',
};

const MAX_BYTES = 200 * 1024;

export async function POST(request) {
  if (!(await hasSession())) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }
  const code = String(body.code ?? '');
  if (!code.trim()) return NextResponse.json({ error: 'الكود فارغ.' }, { status: 400 });
  if (Buffer.byteLength(code, 'utf8') > MAX_BYTES) {
    return NextResponse.json({ error: 'الملف أكبر من 200 كيلوبايت.' }, { status: 413 });
  }
  const rawLang = String(body.language || 'txt').toLowerCase().trim().replace(/[^a-z0-9+]/g, '');
  const ext = MIME[rawLang] ? rawLang : MIME[ALIAS[rawLang]] ? ALIAS[rawLang] : 'txt';
  const base = String(body.filename || '').replace(/[\\/:*?"<>|]+/g, ' ').trim();
  const name = (base || `code-${Date.now()}`).replace(/\.(py|js|ts|txt)$/i, '') + '.' + ext;
  const path = await putFile(name, MIME[ext], Buffer.from(code, 'utf8'));
  return NextResponse.json({
    path,
    name,
    url: '/api/files/' + path + '?name=' + encodeURIComponent(name),
  });
}
