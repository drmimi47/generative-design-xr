import { defineConfig } from 'vite';

export default defineConfig({
  // GitHub Pages serves the site from /generative-design-xr/ (see
  // .github/workflows/pages.yml); local dev and builds stay at /.
  base: process.env.PAGES_BASE || '/',
  server: { port: 5173, open: true },
});
