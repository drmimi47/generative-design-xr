import { defineConfig } from 'vite';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Stills from director.still() land next to the repo (large files, never committed).
const CAPTURES = path.resolve(HERE, '..', '..', 'final-deliverables', 'captures');

/**
 * Dev server only: POST /__capture?name=… with a PNG body writes it to
 * CAPTURES. It lets the viewer save full-resolution stills (director.js
 * still()) without going through the browser's downloads. Not in builds.
 */
const capture = () => ({
  name: 'capture-endpoint',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use('/__capture', (req, res) => {
      if (req.method !== 'POST') {
        res.statusCode = 405;
        return res.end();
      }
      const raw = new URL(req.url, 'http://localhost').searchParams.get('name') || 'still';
      const name = raw.replace(/[^\w.-]/g, '_').slice(0, 80);
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        mkdirSync(CAPTURES, { recursive: true });
        const file = path.join(CAPTURES, `${name}.png`);
        writeFileSync(file, Buffer.concat(chunks));
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ file }));
      });
    });
    // A shot's progress (main.js ?shot=): one JSON line per event, so a
    // recording can be cut to the shot.
    server.middlewares.use('/__shot', (req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        mkdirSync(CAPTURES, { recursive: true });
        appendFileSync(path.join(CAPTURES, 'shots.log'), `${Buffer.concat(chunks).toString('utf8').replace(/\n/g, ' ')}\n`);
        res.end('{}');
      });
    });
  },
});

export default defineConfig({
  // GitHub Pages serves the site from /generative-design-xr/ (see
  // .github/workflows/pages.yml); local dev and builds stay at /.
  base: process.env.PAGES_BASE || '/',
  server: { port: 5173, open: true },
  plugins: [capture()],
});
