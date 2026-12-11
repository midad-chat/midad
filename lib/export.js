import fs from 'node:fs/promises';
import path from 'node:path';
import { PAGINATE_SCRIPT, launchBrowser } from './docgen';

const FONT_PATH = path.join(process.cwd(), 'assets', 'fonts', 'NotoNaskhArabic-Regular.ttf');

function esc(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function inline(text) {
  return esc(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2">$1</a>');
}

// A small markdown reader: headings, lists, tables, code fences and quotes.
// Anything it does not understand comes out as plain text, never as broken HTML.
// Emoji have no glyph in the embedded Arabic font and print as empty boxes,
// so the document carries the words only.
function stripEmoji(text) {
  return String(text).replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2B00}-\u{2BFF}]/gu, '').replace(/[ \t]{2,}/g, ' ');
}

export function mdToHtml(markdown) {
  const lines = stripEmoji(markdown).replace(/\r/g, '').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const body = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      i += 1;
      out.push('<pre dir="ltr"><code>' + esc(body.join('\n')) + '</code></pre>');
      continue;
    }
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length + 1, 5);
      out.push('<h' + level + '>' + inline(heading[2]) + '</h' + level + '>');
      i += 1;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
      const cells = (row) =>
        row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        rows.push(cells(lines[i]));
        i += 1;
      }
      out.push(
        '<table><thead><tr>' +
          head.map((cell) => '<th>' + inline(cell) + '</th>').join('') +
          '</tr></thead><tbody>' +
          rows.map((row) => '<tr>' + row.map((cell) => '<td>' + inline(cell) + '</td>').join('') + '</tr>').join('') +
          '</tbody></table>'
      );
      continue;
    }
    if (/^\s*([-*•])\s+/.test(line) || /^\s*\d+[.)]\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items = [];
      while (i < lines.length && (/^\s*([-*•])\s+/.test(lines[i]) || /^\s*\d+[.)]\s+/.test(lines[i]))) {
        items.push(lines[i].replace(/^\s*([-*•]|\d+[.)])\s+/, ''));
        i += 1;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push('<' + tag + '>' + items.map((item) => '<li>' + inline(item) + '</li>').join('') + '</' + tag + '>');
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        body.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      out.push('<blockquote>' + inline(body.join(' ')) + '</blockquote>');
      continue;
    }
    if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
      out.push('<hr/>');
      i += 1;
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|\s*\|)/.test(lines[i]) && !/^\s*([-*•]|\d+[.)])\s+/.test(lines[i])) {
      para.push(lines[i]);
      i += 1;
    }
    out.push('<p>' + inline(para.join(' ')) + '</p>');
  }
  return out.join('\n');
}

export function answerHtml(title, markdown, fontDataUri) {
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"/>
<title>${esc(title)}</title>
<style>
  @font-face { font-family: 'NotoNaskh'; src: url(${fontDataUri}) format('truetype'); font-weight: 400; }
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'NotoNaskh', 'Segoe UI', sans-serif; color: #16202a; background: #fff; }
  .page { width: 210mm; min-height: 297mm; height: 297mm; padding: 18mm 16mm 22mm; overflow: hidden;
          position: relative; page-break-after: always; background: #fff; }
  .page:last-child { page-break-after: auto; }
  h1 { font-size: 22pt; margin: 0 0 10mm; color: #0f2b3d; }
  h2 { font-size: 16pt; margin: 7mm 0 3mm; color: #14415c; }
  h3, h4, h5 { font-size: 13pt; margin: 5mm 0 2mm; color: #14415c; }
  p, li, td, th, blockquote { font-size: 11.5pt; line-height: 1.9; }
  p { margin: 0 0 3mm; }
  ul, ol { margin: 0 0 3mm; padding-inline-start: 7mm; }
  table { width: 100%; border-collapse: collapse; margin: 0 0 4mm; }
  th, td { border: 0.4mm solid #cbd6df; padding: 2mm 2.5mm; text-align: right; }
  th { background: #eef4f8; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; }
  pre { direction: ltr; text-align: left; background: #f4f6f8; border: 0.3mm solid #d8e0e7; border-radius: 2mm;
        padding: 3mm; font-size: 9.5pt; white-space: pre-wrap; word-break: break-word; }
  code { font-family: 'DejaVu Sans Mono', monospace; font-size: 10pt; background: #f1f4f7; padding: 0 1mm; }
  blockquote { border-inline-start: 1mm solid #9fb6c6; margin: 0 0 3mm; padding-inline-start: 4mm; color: #33475a; }
  a { color: #12608a; text-decoration: none; }
  .sheet-foot { direction: rtl; position: absolute; bottom: 10mm; inset-inline: 16mm; display: flex; justify-content: space-between;
                font-size: 9pt; color: #6b7d8c; border-top: 0.3mm solid #dde5ec; padding-top: 2mm; }
</style></head>
<body><div class="page"><main>
${mdToHtml(markdown)}
</main></div></body></html>`;
}

export async function buildAnswerPdf(title, markdown) {
  const fontBytes = await fs.readFile(FONT_PATH);
  const html = answerHtml(title, markdown, 'data:font/ttf;base64,' + fontBytes.toString('base64'));
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluateHandle('document.fonts.ready');
    await page.evaluate(PAGINATE_SCRIPT);
    const pdf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true });
    return Buffer.from(pdf);
  } finally {
    await browser.close();
  }
}
