import { defineConfig } from 'vite';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Dev-only helper used by /bake.html to store the pre-computed analysis of the
// bundled example photo (so the example appears instantly without loading the
// vision models).
function bakePlugin() {
  return {
    name: 'glyphroom-bake',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__bake', (req, res) => {
        const name = (req.url || '').replace(/^\//, '').split('?')[0];
        if (req.method !== 'POST' || !['example.analysis.json', 'example.mask.png'].includes(name)) {
          res.statusCode = 404;
          res.end('nope');
          return;
        }
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          writeFileSync(join(server.config.root, 'public', name), Buffer.concat(chunks));
          res.end('ok');
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [bakePlugin()],
  build: {
    target: 'es2020',
    rollupOptions: {
      input: { main: 'index.html' },
    },
  },
});
