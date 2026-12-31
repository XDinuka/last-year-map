import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Lets the browser itself enforce the promise that nothing leaves the device.
const csp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; "
  + "connect-src 'self'; worker-src 'self' blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'";

export default defineConfig({
  // Relative, so that the build works in a GitHub Pages subfolder.
  base: './',
  plugins: [react(), {
    name: 'csp', apply: 'build',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: csp }, injectTo: 'head-prepend' }],
  }],
  worker: { format: 'es' },
  build: { target: 'es2022', assetsInlineLimit: 0 },
});
