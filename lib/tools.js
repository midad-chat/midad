import dns from 'dns/promises';
import net from 'net';

// Tools the model can call. Each entry is the OpenAI-style declaration plus a
// runner that returns plain text for the model to read.
export const TOOL_DECLARATIONS = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'ابحث في الويب عن معلومة حديثة أو رابط. استخدمها عندما يكون السؤال عن شيء قد تغيّر أو لا تعرفه.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'نص البحث' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_fetch',
      description: 'اقرأ محتوى صفحة ويب من رابط وأعد نصها منظّماً.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'رابط كامل يبدأ بـ http أو https' },
        },
        required: ['url'],
      },
    },
  },
];

function decodeEntities(text) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

export async function webSearch(query, limit = 5) {
  const res = await fetch('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query), {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Midad/1.0)' },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) throw new Error('search failed ' + res.status);
  const html = await res.text();
  const results = [];
  const blocks = html.split('result__body').slice(1, limit + 1);
  for (const block of blocks) {
    const link = /href="([^"]+)"/.exec(block);
    const title = /result__a[^>]*>([\s\S]*?)<\/a>/.exec(block);
    const snippet = /result__snippet[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!link) continue;
    let url = decodeEntities(link[1]);
    const match = /uddg=([^&]+)/.exec(url);
    if (match) url = decodeURIComponent(match[1]);
    results.push({
      title: decodeEntities((title?.[1] || '').replace(/<[^>]+>/g, '')).trim(),
      url,
      snippet: decodeEntities((snippet?.[1] || '').replace(/<[^>]+>/g, '')).trim(),
    });
  }
  if (!results.length) return 'لم أجد نتائج.';
  return results
    .map((r, i) => `${i + 1}. ${r.title}\n${r.url}\n${r.snippet}`)
    .join('\n\n');
}

const PRIVATE = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^0\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
];

async function assertPublicUrl(rawUrl) {
  const url = new URL(rawUrl);
  if (!/^https?:$/.test(url.protocol)) throw new Error('بروتوكول غير مسموح');
  if (url.hostname === 'localhost' || url.hostname.endsWith('.local')) throw new Error('عنوان داخلي مرفوض');
  const addresses = net.isIP(url.hostname)
    ? [{ address: url.hostname, family: net.isIP(url.hostname) }]
    : await dns.lookup(url.hostname, { all: true });
  for (const { address, family } of addresses) {
    if (family === 6) {
      if (address === '::1' || address.startsWith('fc') || address.startsWith('fd') || address.startsWith('fe80')) {
        throw new Error('عنوان داخلي مرفوض');
      }
      continue;
    }
    if (PRIVATE.some((pattern) => pattern.test(address))) throw new Error('عنوان داخلي مرفوض');
  }
  return url;
}

export async function webFetch(rawUrl) {
  const url = await assertPublicUrl(rawUrl);
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Midad/1.0)' },
    redirect: 'follow',
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error('fetch failed ' + res.status);
  const type = res.headers.get('content-type') || '';
  if (!/text|html|json|xml/.test(type)) throw new Error('نوع المحتوى غير مدعوم: ' + type);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    text += decoder.decode(value, { stream: true });
    if (size > 2 * 1024 * 1024) break;
  }
  const cleaned = text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 8000) + (cleaned.length > 8000 ? '\n\n[اقتُطع النص]' : '');
}

export async function runTool(name, args) {
  if (name === 'web_search') return webSearch(String(args.query || ''));
  if (name === 'web_fetch') return webFetch(String(args.url || ''));
  throw new Error('أداة غير معروفة: ' + name);
}
