/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Loaded at runtime on the server, not bundled by webpack: the OCR stack ships
  // native binaries and wasm workers that webpack cannot parse.
  serverExternalPackages: ['tesseract.js', 'tesseract.js-core', '@napi-rs/canvas', 'unpdf'],
};
export default nextConfig;
