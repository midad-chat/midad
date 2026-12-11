/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Loaded at runtime on the server, not bundled by webpack: the OCR stack ships
  // native binaries and wasm workers that webpack cannot parse.
  serverExternalPackages: [
    'tesseract.js',
    'tesseract.js-core',
    '@napi-rs/canvas',
    'unpdf',
    'puppeteer-core',
    '@sparticuz/chromium',
    'docx',
  ],
  // The OCR stack loads worker scripts, wasm and a native binary at runtime, so
  // they must be traced into the serverless function.
  outputFileTracingIncludes: {
    '/api/chat': [
      './node_modules/unpdf/**',
      './node_modules/puppeteer-core/**',
      './node_modules/@sparticuz/chromium/**',
      './node_modules/docx/**',
      './assets/fonts/**',
    ],
    '/api/documents': [
      './node_modules/tesseract.js/**',
      './node_modules/tesseract.js-core/**',
      './node_modules/@napi-rs/canvas/**',
      './node_modules/@napi-rs/canvas-linux-x64-gnu/**',
    ],
  },
};
export default nextConfig;
