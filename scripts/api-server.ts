/**
 * Standalone JSON API server for non-web clients (e.g. the Blender add-on).
 *
 * `pnpm dev` / `vite preview` serve the same middleware; this entry lets you
 * keep the editor closed while editing in Blender:
 *
 *   pnpm api              # http://127.0.0.1:5173
 *   API_PORT=5180 pnpm api
 */
import { createServer } from 'node:http';
import { createApiMiddleware } from '../server/api.ts';
import { createRuntime } from '../server/runtime.ts';

const port = Number(process.env.API_PORT ?? process.env.PORT ?? 5173);
const host = process.env.API_HOST ?? '127.0.0.1';

if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  console.error(`Invalid API port: ${process.env.API_PORT ?? process.env.PORT ?? '5173'}`);
  process.exit(1);
}

const middleware = createApiMiddleware(createRuntime());

const server = createServer((req, res) => {
  middleware(req, res, (error?: unknown) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (error) {
      console.error('[api-server]', error);
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Internal server error' }));
      return;
    }
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Not found. Try GET /api/project.' }));
  });
});

server.on('error', (error) => {
  console.error(`[api-server] ${error.message}`);
  process.exit(1);
});

server.listen(port, host, () => {
  console.log(
    `Essay API listening on http://${host}:${port} (GET /api/project, POST /api/speech). ` +
      'Run `pnpm api` in the repository root with audio files in public/audio.',
  );
});

function shutdown(): void {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
