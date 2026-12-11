import { getDocumentProxy, renderPageAsImage } from 'unpdf';
import fs from 'fs';

const buf = fs.readFileSync('/tmp/coa_scan.pdf');
const pdf = await getDocumentProxy(new Uint8Array(buf));
const t0 = Date.now();
const img = await renderPageAsImage(pdf, 1, { scale: 2, canvasImport: () => import('@napi-rs/canvas') });
fs.writeFileSync('/tmp/page1.png', Buffer.from(img));
console.log('rendered', img.length, 'bytes in', Date.now() - t0, 'ms');

const { createWorker } = await import('tesseract.js');
const t1 = Date.now();
const worker = await createWorker('eng');
const { data } = await worker.recognize(Buffer.from(img));
await worker.terminate();
console.log('ocr in', Date.now() - t1, 'ms');
console.log('TEXT:', data.text.replace(/\n+/g, ' | ').slice(0, 300));
