import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vitest/config';
import { createApiMiddleware } from './server/api.ts';
import { createRuntime } from './server/runtime.ts';

function projectApiPlugin(): Plugin {
  return {
    name: 'essay-project-api',
    configureServer(server) {
      server.middlewares.use(createApiMiddleware(createRuntime()));
    },
    configurePreviewServer(server) {
      server.middlewares.use(createApiMiddleware(createRuntime()));
    },
  };
}

export default defineConfig({
  plugins: [react(), projectApiPlugin()],
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
