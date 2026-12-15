import dns from 'dns/promises';
import net from 'net';

// Tools the model can call. Each entry is the OpenAI-style declaration plus a
// runner that returns plain text for the model to read.
export const TOOL_DECLARATIONS = [
  {
    type: 'function',
    function: {
      name: 'calculate',
      description:
        'احسب عملية حسابية أو عالج بيانات صغيرة بجافاسكريبت. استخدم return لإرجاع الناتج. ' +
        'هذه الأداة حساب فقط وليست تشغيلاً للكود: لا تشغّل برامج ولا تفتح ملفات ولا تتصل بالإنترنت، ' +
        'فلا تقل إنك نفّذت كود المستخدم بسببها.',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'كود جافاسكريبت ينتهي بـ return للناتج' },
        },
        required: ['code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_document',
      description:
        'أنشئ مستنداً حقيقياً (فاتورة، عقد، شهادة، خطاب، سيرة ذاتية) كملف PDF وملف DOCX بالعربية وبتنسيق RTL، ' +
        'وأعد روابط التحميل. املأ الحقول ببيانات حقيقية من طلب المستخدم؛ لا تختلق أرقاماً أو أسماء. ' +
        'لا تستخدمها لإيميل أو رسالة قصيرة أو رد عادي: النص القصير يُكتب في المحادثة نفسها. ' +
        'استخدمها فقط لو طلب صاحبك ملفاً أو مستنداً أو صيغة رسمية مطبوعة.',
      parameters: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            description: 'نوع المستند: invoice أو contract أو certificate أو letter أو cv',
          },
          title: { type: 'string', description: 'عنوان المستند، مثال: فاتورة رقم INV-2026-014' },
          subtitle: { type: 'string', description: 'سطر تحت العنوان: اسم الشركة أو الجهة' },
          meta: {
            type: 'array',
            description: 'سطور بيانات علوية مثل التاريخ والعميل وطريقة الدفع',
            items: {
              type: 'object',
              properties: { label: { type: 'string' }, value: { type: 'string' } },
              required: ['label', 'value'],
            },
          },
          sections: {
            type: 'array',
            description: 'أقسام نصية',
            items: {
              type: 'object',
              properties: { heading: { type: 'string' }, body: { type: 'string' } },
            },
          },
          table: {
            type: 'object',
            description: 'جدول البنود',
            properties: {
              headers: { type: 'array', items: { type: 'string' } },
              rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
            },
          },
          totals: {
            type: 'array',
            description: 'سطور الإجمالي في النهاية',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                value: { type: 'string' },
                strong: { type: 'boolean' },
              },
              required: ['label', 'value'],
            },
          },
          footer: { type: 'string', description: 'سطر تذييل صغير' },
        },
        required: ['title'],
      },
    },
  },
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

// Bing wraps every result in a redirect; the real address is base64 inside it.
function unwrapBing(url) {
  const match = /[?&]u=a1([^&]+)/.exec(url);
  if (!match) return url;
  try {
    const decoded = Buffer.from(decodeURIComponent(match[1]), 'base64').toString('utf8');
    return /^https?:\/\//.test(decoded) ? decoded : url;
  } catch {
    return url;
  }
}

// DuckDuckGo's HTML endpoint answers with a challenge page now, so the search
// asks Bing first, then Wikipedia for the encyclopedic half of the question,
// and only then DuckDuckGo, which has not worked since it closed the endpoint.
async function bingResults(query, limit) {
  const res = await fetch(
    'https://www.bing.com/search?q=' + encodeURIComponent(query) + '&setlang=ar',
    {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
        'Accept-Language': 'ar,en;q=0.8',
      },
      signal: AbortSignal.timeout(9000),
    }
  );
  if (!res.ok) return [];
  const html = await res.text();
  const results = [];
  for (const block of html.split('class="b_algo"').slice(1, limit + 2)) {
    const link = /<h2[^>]*>\s*<a[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!link) continue;
    const snippet = /<p[^>]*>([\s\S]*?)<\/p>/.exec(block);
    const url = unwrapBing(decodeEntities(link[1]));
    const title = decodeEntities(link[2].replace(/<[^>]+>/g, '')).trim();
    if (!title || !/^https?:\/\//.test(url)) continue;
    results.push({
      title,
      url,
      snippet: snippet ? decodeEntities(snippet[1].replace(/<[^>]+>/g, '')).trim() : '',
    });
    if (results.length >= limit) break;
  }
  return results;
}

async function wikiResults(query, limit) {
  const res = await fetch(
    'https://ar.wikipedia.org/w/api.php?action=query&list=search&srsearch=' +
      encodeURIComponent(query) +
      '&srlimit=' +
      limit +
      '&format=json',
    {
      headers: { 'User-Agent': 'Midad/1.0 (Arabic assistant)' },
      signal: AbortSignal.timeout(7000),
    }
  );
  if (!res.ok) return [];
  const data = await res.json().catch(() => null);
  const rows = data?.query?.search || [];
  return rows.map((row) => ({
    title: row.title,
    url: 'https://ar.wikipedia.org/wiki/' + encodeURIComponent(row.title.replace(/ /g, '_')),
    snippet: decodeEntities(String(row.snippet || '').replace(/<[^>]+>/g, '')).trim(),
  }));
}

async function duckResults(query, limit) {
  const res = await fetch('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query), {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Midad/1.0)' },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) return [];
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
  return results;
}

export function asksForFreshSearch(query) {
  const text = String(query || '');
  return /(?:اليوم|النهارده|أحدث|آخر أخبار|الآن|حالياً|حاليًا|دلوقتي|سعر صرف|today|latest|right now|current(?:ly)?|exchange rate)/iu.test(text);
}

export async function webSearchResults(query, limit = 5, fresh = asksForFreshSearch(query)) {
  // For live facts, an encyclopedia match is not evidence of the current value.
  const attempts = await Promise.allSettled([
    bingResults(query, limit),
    fresh ? Promise.resolve([]) : wikiResults(query, 2),
  ]);
  const bing = attempts[0].status === 'fulfilled' ? attempts[0].value : [];
  const wiki = attempts[1].status === 'fulfilled' ? attempts[1].value : [];
  const merged = [...bing];
  for (const row of wiki) {
    if (!merged.some((item) => item.url === row.url)) merged.push(row);
  }
  if (merged.length) return merged.slice(0, limit + 2);
  try {
    return fresh ? [] : await duckResults(query, limit);
  } catch {
    return [];
  }
}

export async function webSearch(query, limit = 5) {
  const results = await webSearchResults(query, limit);
  if (!results.length) return 'لم أجد نتائج.';
  return results
    .map((r, i) => `${i + 1}. ${r.title}\n${r.url}\n${r.snippet}`)
    .join('\n\n');
}

// Search, then actually read the top results instead of trusting snippets.
export async function searchRead(query, ctx) {
  const results = await webSearchResults(query, 5, asksForFreshSearch(query) || ctx?.freshSearch === true);
  if (!results.length) return 'لم أجد نتائج.';
  const listed = results
    .map((r, i) => `${i + 1}. ${r.title}\n${r.url}\n${r.snippet}`)
    .join('\n\n');
  // Snippets only. Reading a page pushed the request past the free window, and
  // an answer that never arrives is worse than a shorter answer that does.
  const top = [];
  // Reading pages is the slow half of a search. The whole read is capped, and
  // whatever has not arrived by then is dropped: a fast answer from snippets is
  // better than a slow answer that never comes.
  const reads = await Promise.race([
    Promise.all(
      top.map(async (r) => {
        try {
          const text = await webFetch(r.url);
          if (usableLength(text) < MIN_USABLE) return null;
          return { title: r.title, url: r.url, text: text.slice(0, 2500) };
        } catch {
          return null;
        }
      })
    ),
    new Promise((resolve) => setTimeout(() => resolve([]), 7000)),
  ]);
  const ok = reads.filter(Boolean);
  if (ctx && Array.isArray(ctx.sources)) {
    for (const r of ok) ctx.sources.push({ title: r.title, url: r.url });
  }
  if (!ok.length) {
    return (
      listed +
      '\n\n[هذه مقتطفات من نتائج البحث. أجب منها مباشرة واذكر الموقع كمصدر، ' +
      'وقل إنك قرأت المقتطفات لا الصفحة كاملة إذا كان الرقم يحتاج تأكيداً]'
    );
  }
  const body = ok
    .map((r) => '### ' + r.title + '\n' + r.url + '\n' + r.text.slice(0, 2200))
    .join('\n\n');
  // Groq's free window is 8000 tokens for the whole request, so the tool output
  // has to stay small enough for an answer to fit after it.
  return (listed + '\n\n===== النصوص المقروءة من أفضل ' + ok.length + ' نتائج =====\n\n' + body).slice(
    0,
    1500
  );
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

const MIN_USABLE = 200;

function usableLength(text) {
  return (text || '').replace(/\s+/g, ' ').trim().length;
}

async function readDirect(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Midad/1.0)' },
    redirect: 'follow',
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error('fetch failed ' + res.status);
  const type = res.headers.get('content-type') || '';
  if (/application\/pdf/i.test(type)) {
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > 12 * 1024 * 1024) throw new Error('الملف أكبر من 12 ميجابايت');
    const { extractText: extractPdf, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractPdf(pdf, { mergePages: true });
    const { visualToLogical, stripBidiControls } = await import('./bidi');
    const plain = visualToLogical(
      stripBidiControls((Array.isArray(text) ? text.join('\n') : text || '').trim())
    );
    if (plain.length > 8) return plain.slice(0, 8000) + '[نص مستخرج من ملف PDF]';
    throw new Error('الملف PDF بلا طبقة نص (مسح ضوئي)؛ ارفعه في المحادثة ليُقرأ بالتعرف الضوئي');
  }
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
  return text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Free reader that renders JavaScript pages server side and returns text.
async function readThroughReader(url) {
  const res = await fetch('https://r.jina.ai/' + url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Midad/1.0)', 'X-Return-Format': 'markdown' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error('reader failed ' + res.status);
  const text = await res.text();
  return text.replace(/^(Title|URL Source|Published Time|Markdown Content|Warning):.*$/gm, '').trim();
}

export async function webFetch(rawUrl) {
  const url = await assertPublicUrl(rawUrl);
  let direct = '';
  let reason = '';
  try {
    direct = await readDirect(url);
  } catch (error) {
    reason = error.message;
  }
  if (usableLength(direct) >= MIN_USABLE) {
    return direct.slice(0, 8000) + (direct.length > 8000 ? '\n\n[اقتُطع النص]' : '');
  }

  let reader = '';
  try {
    reader = await readThroughReader(url);
  } catch (error) {
    reason = reason ? reason + ' / ' + error.message : error.message;
  }
  if (usableLength(reader) >= MIN_USABLE) {
    const size = usableLength(reader);
    const note =
      size < 600
        ? '\n\n[تنبيه: النص المتاح من الصفحة قصير (' + size + ' حرف) ويبدو صفحة دخول أو هيكل صفحة. ' +
          'اذكر فقط ما هو مكتوب هنا حرفياً، ولا توسّع في وصف الشركة أو خدماتها ولا تخترع أقساماً.]'
        : '\n\n[قُرئ عبر قارئ نصوص بديل، لأن الصفحة تعتمد على JavaScript]';
    return reader.slice(0, 8000) + note;
  }

  if (/just a moment|enable javascript and cookies|cf-browser-verification/i.test(direct)) {
    reason = 'الصفحة محمية بـ Cloudflare ولا تسمح بالقراءة الآلية';
  }
  return (
    'لم أستطع قراءة نص مفهوم من هذا الرابط: ' + url + '. ' +
    'الصفحة على الأرجح تطبيق JavaScript أو تحتاج تسجيل دخول، فلم يصل منها نص. ' +
    'لا تخمّن ماذا تحتوي الصفحة ولا تصفها. قل لصاحبك بوضوح إن الصفحة لم تُعطِ نصاً مقروءاً، ' +
    'واقترح عليه رابطاً آخر أو أن يصف له ما يريده منها.' +
    (reason ? ' [السبب: ' + reason + ']' : '')
  );
}

export async function calculate(code) {
  // Small, dependency-free sandbox for arithmetic and light data work.
  // No network, no filesystem, no require, 1s ceiling. It is not a security
  // boundary against a determined attacker: it exists so the model can add up
  // numbers and reshape small arrays, not to run untrusted programs.
  const vm = await import('node:vm');
  const sandbox = Object.create(null);
  sandbox.Math = Math;
  sandbox.JSON = JSON;
  sandbox.Number = Number;
  sandbox.String = String;
  sandbox.Array = Array;
  sandbox.Object = Object;
  sandbox.console = { log: () => {} };
  const context = vm.createContext(sandbox);
  try {
    const result = vm.runInContext(String(code), context, { timeout: 1000 });
    return String(result).slice(0, 4000);
  } catch (error) {
    return 'خطأ في التنفيذ: ' + error.message;
  }
}

// Ceilings that keep one document to a sane length. Crossing one is reported
// in plain Arabic instead of quietly dropping the extra items.
const DOC_LIMITS = { sections: 30, rows: 150, meta: 16, totals: 12 };

function overLimit(what, count, limit) {
  return new Error(
    `الحد الأقصى ${limit} ${what} للمستند الواحد، وطلبك فيه ${count}. قلّل العدد أو اطلب المستند على ملفين.`
  );
}

export async function createDocument(args) {
  const { buildPdf, buildDocx, buildHtml, safeFileName } = await import('./docgen');
  const { putFile } = await import('./files');
  const rawSections = Array.isArray(args.sections) ? args.sections : [];
  const rawRows = args.table && Array.isArray(args.table.rows) ? args.table.rows : [];
  const rawMeta = Array.isArray(args.meta) ? args.meta : [];
  const rawTotals = Array.isArray(args.totals) ? args.totals : [];
  if (rawSections.length > DOC_LIMITS.sections)
    throw overLimit('قسماً', rawSections.length, DOC_LIMITS.sections);
  if (rawRows.length > DOC_LIMITS.rows) throw overLimit('بنداً في الجدول', rawRows.length, DOC_LIMITS.rows);
  if (rawMeta.length > DOC_LIMITS.meta) throw overLimit('سطر بيانات', rawMeta.length, DOC_LIMITS.meta);
  if (rawTotals.length > DOC_LIMITS.totals)
    throw overLimit('سطر إجمالي', rawTotals.length, DOC_LIMITS.totals);
  const spec = {
    kind: ['invoice', 'contract', 'certificate', 'letter', 'cv'].includes(String(args.kind))
      ? String(args.kind)
      : 'invoice',
    title: String(args.title || 'مستند'),
    subtitle: args.subtitle ? String(args.subtitle) : '',
    meta: rawMeta,
    sections: rawSections,
    table: args.table && Array.isArray(args.table.headers) ? args.table : null,
    totals: rawTotals,
    footer: args.footer ? String(args.footer) : '',
  };
  const [pdf, docx, html] = await Promise.all([buildPdf(spec), buildDocx(spec), buildHtml(spec)]);
  const fallbackName = spec.kind + '-' + new Date().toISOString().slice(0, 10);
  const pdfName = safeFileName(spec.title, 'pdf', fallbackName);
  const pdfPath = await putFile(pdfName, 'application/pdf', pdf);
  // The preview link is derived by swapping .pdf for .html, so the HTML has to
  // sit at exactly that path. Writing it through putFile re-cleaned the name and
  // produced a different one, which is why the preview came up blank.
  const { putObject } = await import('./files');
  await putObject(pdfPath.replace(/\.pdf$/i, '.html'), 'text/html; charset=utf-8', Buffer.from(html, 'utf8'));
  const docxPath = await putFile(
    safeFileName(spec.title, 'docx', fallbackName),
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    docx
  );
  const name = encodeURIComponent(spec.title);
  return (
    'تم إنشاء المستند: ' + spec.title + '\n' +
    'PDF: /api/files/' + pdfPath + '?name=' + name + '.pdf' + '\n' +
    'DOCX: /api/files/' + docxPath + '?name=' + name + '.docx' + '\n' +
    'اعرض الرابطين للمستخدم كروابط تحميل في إجابتك، ولا تقل إنك لا تستطيع إنشاء ملفات.'
  );
}

export async function runTool(name, args, ctx) {
  if (name === 'create_document') return createDocument(args);
  if (name === 'calculate') return calculate(String(args.code || ''));
  if (name === 'web_search') return searchRead(String(args.query || ''), ctx);
  if (name === 'web_fetch') {
    const out = await webFetch(String(args.url || ''));
    if (ctx && Array.isArray(ctx.sources) && usableLength(out) >= MIN_USABLE) {
      ctx.sources.push({ title: String(args.url || ''), url: String(args.url || '') });
    }
    return out;
  }
  throw new Error('أداة غير معروفة: ' + name);
}
