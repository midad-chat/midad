// Server-side document generation: real PDF and DOCX files with Arabic RTL.
// The PDF is printed from HTML by headless Chrome, which gives correct Arabic
// shaping, RTL layout and page breaking without any client-side library.
import fs from 'fs/promises';
import path from 'path';

const FONT_PATH = path.join(process.cwd(), 'assets', 'fonts', 'NotoNaskhArabic-Regular.ttf');

export async function launchBrowser() {
  const puppeteer = (await import('puppeteer-core')).default;
  const onServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
  if (onServerless) {
    const chromium = (await import('@sparticuz/chromium')).default;
    return puppeteer.launch({
      args: chromium.args,
      defaultViewport: { width: 1240, height: 1754 },
      executablePath: await chromium.executablePath(),
      headless: true,
    });
  }
  return puppeteer.launch({
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    defaultViewport: { width: 1240, height: 1754 },
    executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
    headless: true,
  });
}

// Arabic paragraphs reorder digit groups around a hyphen ("2026-001" becomes
// "001-2026"). Wrapping each numeric token in an LTR isolate keeps it intact.
function isolateNumbers(value) {
  return String(value ?? '').replace(
    /([A-Za-z0-9][A-Za-z0-9\u0660-\u0669\-:\/.,%]*)/g,
    (match) => '\u2066' + match + '\u2069'
  );
}

const AR_MONTHS = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];

// A formal Arabic document dates things the way a reader writes them, so a bare
// ISO date in the model's output becomes "11 ديسمبر 2026" before it is printed.
function formatDates(value) {
  return String(value ?? '').replace(
    /(^|[^\w\u0600-\u06FF])(\d{4})-(\d{2})-(\d{2})(?![\w-])/g,
    (all, lead, year, month, day) => {
      const m = Number(month);
      const d = Number(day);
      if (m < 1 || m > 12 || d < 1 || d > 31) return all;
      return lead + d + ' ' + AR_MONTHS[m - 1] + ' ' + year;
    }
  );
}

// The model sometimes writes <br> inside a section body. Escaping would print
// it as literal text, so turn any break tag into a real newline first.
function plainBody(value) {
  return String(value ?? '').replace(/<br\s*\/?>/gi, '\n');
}

// Money and quantities get thousands separators so a total never prints as a
// bare run of digits. Four-digit numbers stay alone: those are years and codes.
function formatNumbers(value) {
  return String(value ?? '')
    .replace(
      /(^|[^\w\u0600-\u06FF.,])(\d{5,})(?![\w])/g,
      (all, lead, digits) => lead + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    )
    .replace(
      /(^|[^\w\u0600-\u06FF.,\u066C])([\u0660-\u0669]{5,})(?![\w])/g,
      (all, lead, digits) => lead + digits.replace(/\B(?=([\u0660-\u0669]{3})+(?![\u0660-\u0669]))/g, '\u066C')
    );
}

function esc(value) {
  return isolateNumbers(formatNumbers(formatDates(value)))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const KINDS = new Set(['invoice', 'contract', 'certificate', 'letter', 'cv']);

export function renderHtml(spec, fontDataUri) {
  const kind = KINDS.has(spec.kind) ? spec.kind : 'invoice';
  const meta = (spec.meta || [])
    .map(
      (item) =>
        `<div class="meta-row"><span class="k">${esc(item.label)}</span><span class="v">${esc(item.value)}</span></div>`
    )
    .join('');
  const numbered = kind === 'contract';
  const sections = (spec.sections || [])
    .map((section, index) => {
      const rawHeading = String(section.heading || '').replace(/^\s*[0-9\u0660-\u0669]+\s*[.)\-]\s*/, '');
      const heading = rawHeading ? `<h2>${numbered ? `${index + 1}. ` : ''}${esc(rawHeading)}</h2>` : '';
      const body = section.body ? `<p>${esc(plainBody(section.body)).replace(/\n/g, '<br/>')}</p>` : '';
      return `<section>${heading}${body}</section>`;
    })
    .join('');
  const table =
    spec.table && (spec.table.headers || []).length
      ? `<table>
          <thead><tr>${spec.table.headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
          <tbody>${(spec.table.rows || [])
            .map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join('')}</tr>`)
            .join('')}</tbody>
        </table>`
      : '';
  const totals = (spec.totals || [])
    .map(
      (total) =>
        `<div class="total${total.strong ? ' strong' : ''}"><span class="k">${esc(total.label)}</span><span class="v">${esc(total.value)}</span></div>`
    )
    .join('');

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<style>
  @font-face { font-family: 'NotoNaskh'; src: url(${fontDataUri}) format('truetype'); font-weight: 400; }
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'NotoNaskh', serif; color: #14161d; background: #fff; }
  .page { width: 210mm; height: 297mm; position: relative; overflow: hidden; break-after: page; page-break-after: always; }
  .page:last-of-type { break-after: auto; page-break-after: auto; }
  .sheet-foot { position: absolute; bottom: 6mm; left: 18mm; right: 18mm; display: flex; justify-content: space-between; font-size: 9px; color: #6b7280; }
  header { background: #16233a; color: #fff; padding: 16mm 18mm 12mm; }
  header h1 { margin: 0; font-size: 26px; line-height: 1.5; }
  header .sub { margin-top: 3mm; font-size: 12px; color: #c8d3e8; }
  main { padding: 10mm 18mm 0; }
  .meta { border-bottom: 1px solid #dfe3ec; padding-bottom: 4mm; margin-bottom: 6mm; }
  .meta-row { display: flex; justify-content: space-between; gap: 10mm; font-size: 12px; padding: 1.6mm 0; }
  .meta-row .k { color: #6b7280; }
  section { margin-bottom: 6mm; }
  h2 { font-size: 14px; margin: 0 0 2mm; padding-bottom: 1.5mm; border-bottom: 1px solid #e3e7ef; }
  p { font-size: 12px; line-height: 2; margin: 0; color: #1b1f2a; }
  table { width: 100%; border-collapse: collapse; margin: 4mm 0 2mm; font-size: 11.5px; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  td, th { break-inside: avoid; }
  th { background: #eef2f9; color: #1f2937; font-weight: 400; text-align: right; padding: 2.6mm 3mm; border-bottom: 1px solid #dfe3ec; }
  td { padding: 2.4mm 3mm; border-bottom: 1px solid #e9edf4; text-align: right; }
  .total { display: flex; justify-content: space-between; font-size: 12px; padding: 1.6mm 0; color: #4b5563; }
  .total.strong { font-size: 15px; color: #111827; border-top: 1px solid #cbd5e1; margin-top: 2mm; padding-top: 3mm; }
  body.kind-certificate .page { border: 2px solid #b08d3f; }
  body.kind-certificate header { background: #fff; color: #16233a; text-align: center; padding: 22mm 18mm 8mm; border-bottom: 2px solid #b08d3f; }
  body.kind-certificate header h1 { font-size: 30px; }
  body.kind-certificate header .sub { color: #6b7280; }
  body.kind-certificate main { text-align: center; }
  body.kind-certificate .meta-row { justify-content: center; gap: 6mm; }
  body.kind-certificate p { font-size: 14px; line-height: 2.2; }
  body.kind-certificate h2 { text-align: center; border: none; font-size: 16px; }
  body.kind-letter header { background: #fff; color: #14161d; padding: 18mm 18mm 4mm; border-bottom: 1px solid #e3e7ef; }
  body.kind-letter header .sub { color: #6b7280; }
  body.kind-cv header { background: #fff; color: #14161d; padding: 16mm 18mm 6mm; border-bottom: 2px solid #16233a; }
  body.kind-cv header .sub { color: #4b5563; }
  body.kind-cv h2 { font-size: 13px; color: #16233a; }
  body.kind-cv section { margin-bottom: 4mm; }
</style>
</head>
<body class="kind-${kind}">
  <div class="page" data-foot="${esc(spec.footer || '')}">
    <header>
      <h1>${esc(spec.title || 'مستند')}</h1>
      ${spec.subtitle ? `<div class="sub">${esc(spec.subtitle)}</div>` : ''}
    </header>
    <main>
      ${meta ? `<div class="meta">${meta}</div>` : ''}
      ${sections}
      ${table}
      ${totals}
    </main>
  </div>
</body>
</html>`;
}


// Runs inside the printed page: pours the document into fixed-height sheets and
// stamps each one with "صفحة ٢ من ٣". Everything is measured against the sheet's
// own box, so padding and the header band are counted, never assumed.
export const PAGINATE_SCRIPT = `(() => {
  const mm = 96 / 25.4;
  const limit = 297 * mm - 13 * mm;
  const first = document.querySelector('.page');
  if (!first) return 0;
  const main = first.querySelector('main');
  const blocks = Array.from(main.children);
  main.innerHTML = '';
  const sheets = [first];
  let sheet = first;
  let host = main;

  const overflow = () => host.getBoundingClientRect().bottom - sheet.getBoundingClientRect().top > limit;

  function newSheet() {
    const next = document.createElement('div');
    next.className = first.className;
    const body = document.createElement('main');
    next.appendChild(body);
    document.body.appendChild(next);
    sheets.push(next);
    sheet = next;
    host = body;
  }

  function makeTable(source) {
    const table = document.createElement('table');
    const head = source.querySelector('thead');
    if (head) table.appendChild(head.cloneNode(true));
    table.appendChild(document.createElement('tbody'));
    return table;
  }

  for (const block of blocks) {
    if (block.tagName === 'TABLE') {
      const rows = Array.from(block.querySelectorAll('tbody tr'));
      let table = makeTable(block);
      host.appendChild(table);
      for (const row of rows) {
        table.querySelector('tbody').appendChild(row);
        if (overflow()) {
          table.querySelector('tbody').removeChild(row);
          if (!table.querySelector('tbody').children.length) host.removeChild(table);
          newSheet();
          table = makeTable(block);
          host.appendChild(table);
          table.querySelector('tbody').appendChild(row);
        }
      }
      continue;
    }
    host.appendChild(block);
    if (overflow() && host.children.length > 1) {
      host.removeChild(block);
      newSheet();
      host.appendChild(block);
    }
  }

  const total = sheets.length;
  const arabic = (n) => String(n).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
  sheets.forEach((each, index) => {
    const foot = document.createElement('div');
    foot.className = 'sheet-foot';
    foot.dir = 'rtl';
    // Each part is its own span in a right-to-left row, so the words and the
    // numbers can never swap places the way one mixed string can.
    const num = document.createElement('span');
    num.dir = 'rtl';
    num.style.display = 'inline-flex';
    num.style.flexDirection = 'row';
    num.style.gap = '3px';
    const part = (text) => {
      const span = document.createElement('span');
      span.dir = 'rtl';
      span.textContent = text;
      return span;
    };
    num.append(part('صفحة'), part(arabic(index + 1)), part('من'), part(arabic(total)));
    const custom = document.createElement('span');
    custom.textContent = each.dataset.foot || '';
    foot.appendChild(num);
    foot.appendChild(custom);
    each.appendChild(foot);
  });
  return total;
})()`;

// The printed HTML, kept beside the PDF so the app can show a real preview
// without depending on the phone's PDF viewer.
export async function buildHtml(spec) {
  const fontBytes = await fs.readFile(FONT_PATH);
  const fontDataUri = 'data:font/ttf;base64,' + fontBytes.toString('base64');
  return renderHtml(spec, fontDataUri);
}

export async function buildPdf(spec) {
  const fontBytes = await fs.readFile(FONT_PATH);
  const fontDataUri = 'data:font/ttf;base64,' + fontBytes.toString('base64');
  const html = renderHtml(spec, fontDataUri);
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluateHandle('document.fonts.ready');
    // We paginate the document ourselves so the footer can carry Arabic-Indic
    // page numbers, which Chrome's own header/footer cannot produce.
    await page.evaluate(PAGINATE_SCRIPT);
    const pdf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true });
    return Buffer.from(pdf);
  } finally {
    await browser.close();
  }
}

export async function buildDocx(spec) {
  const {
    Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, AlignmentType, WidthType, BorderStyle,
    Footer, PageNumber,
  } = await import('docx');
  const fontName = 'Noto Naskh Arabic';

  const para = (text, opts = {}) =>
    new Paragraph({
      bidirectional: true,
      alignment: opts.align || AlignmentType.RIGHT,
      spacing: { after: opts.after ?? 120 },
      children: [
        new TextRun({
          text: formatNumbers(formatDates(text)),
          rightToLeft: true,
          bold: Boolean(opts.bold),
          size: (opts.size || 12) * 2,
          color: opts.color || '1A1D26',
          font: fontName,
        }),
      ],
    });

  const children = [];
  children.push(para(spec.title || 'مستند', { bold: true, size: 22, align: AlignmentType.CENTER, after: 80 }));
  if (spec.subtitle) children.push(para(spec.subtitle, { size: 12, color: '5A6273', align: AlignmentType.CENTER, after: 240 }));

  for (const item of spec.meta || []) {
    children.push(para(`${item.label}: ${item.value}`, { size: 11, after: 60 }));
  }
  if ((spec.meta || []).length) children.push(para('', { after: 120 }));

  for (const section of spec.sections || []) {
    if (section.heading) children.push(para(section.heading, { bold: true, size: 14, after: 80 }));
    if (section.body) children.push(para(plainBody(section.body), { size: 12, after: 160 }));
  }

  if (spec.table && (spec.table.headers || []).length) {
    const border = { style: BorderStyle.SINGLE, size: 4, color: 'C9CEDA' };
    const cell = (text, bold) =>
      new TableCell({
        borders: { top: border, bottom: border, left: border, right: border },
        children: [para(text, { bold, size: 11, after: 40 })],
      });
    const rows = [
      new TableRow({ children: spec.table.headers.map((h) => cell(h, true)), tableHeader: true }),
      ...(spec.table.rows || []).map((row) => new TableRow({ children: row.map((c) => cell(c, false)) })),
    ];
    children.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
    children.push(para('', { after: 160 }));
  }

  for (const total of spec.totals || []) {
    children.push(para(`${total.label}: ${total.value}`, { bold: Boolean(total.strong), size: total.strong ? 14 : 11, after: 80 }));
  }


  const footRun = (text) =>
    new TextRun({ text, rightToLeft: true, size: 16, color: '6B7280', font: fontName });
  const numRun = (child) =>
    new TextRun({ children: [child], size: 16, color: '6B7280', font: fontName });

  const doc = new Document({
    creator: 'مِداد',
    title: spec.title || 'مستند',
    styles: { default: { document: { run: { font: fontName, rightToLeft: true } } } },
    sections: [
      {
        properties: { page: { margin: { top: 900, bottom: 900, left: 900, right: 900 } } },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                bidirectional: true,
                children: [
                  footRun('صفحة '),
                  numRun(PageNumber.CURRENT),
                  footRun(' من '),
                  numRun(PageNumber.TOTAL_PAGES),
                  spec.footer ? footRun('   ·   ' + formatDates(spec.footer)) : footRun(''),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });
  return Packer.toBuffer(doc);
}

export function safeFileName(title, ext, fallback = 'document') {
  const base =
    String(title || fallback)
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, '-')
      .slice(0, 60) || fallback;
  return `${base}.${ext}`;
}
