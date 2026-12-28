import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Project, Segment } from '../src/shared/types.ts';
import { getDirtyIds } from './audio-cache.ts';
import { HttpError } from './http-error.ts';
import { generateSpeech, type SpeechRuntime } from './speech-service.ts';

const MAX_BODY_BYTES = 1_000_000;
const MAX_TEXT_LENGTH = 20_000;

type Middleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: (error?: unknown) => void,
) => void;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(payload));
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request body is too large');
    chunks.push(buffer);
  }
  if (size === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, 'Request body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new HttpError(400, `${field} must be a string`);
  return value;
}

function projectView(project: Project, runtime: SpeechRuntime) {
  return { project, dirtyIds: getDirtyIds(project, runtime) };
}

function configView(runtime: SpeechRuntime) {
  return {
    provider: runtime.provider.id,
    providerLabel: runtime.provider.label,
    extension: runtime.provider.extension,
    defaultVoice: runtime.defaultVoice,
    voices: runtime.provider.voices,
  };
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  runtime: SpeechRuntime,
): Promise<void> {
  const method = req.method ?? 'GET';
  const parts = url.pathname.split('/').filter(Boolean);

  if (parts[0] !== 'api') throw new HttpError(404, 'Not found');

  // GET /api/health
  if (parts.length === 2 && parts[1] === 'health') {
    if (method !== 'GET') throw new HttpError(405, 'Method not allowed');
    sendJson(res, 200, { ok: true, provider: runtime.provider.id });
    return;
  }

  // GET /api/config
  if (parts.length === 2 && parts[1] === 'config') {
    if (method !== 'GET') throw new HttpError(405, 'Method not allowed');
    sendJson(res, 200, configView(runtime));
    return;
  }

  // /api/project
  if (parts.length === 2 && parts[1] === 'project') {
    if (method === 'GET') {
      sendJson(res, 200, projectView(await runtime.store.read(), runtime));
      return;
    }
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const project = await runtime.store.update((draft) => {
        if ('title' in body) {
          const title = requireString(body.title, 'title').trim();
          if (!title) throw new HttpError(400, 'title must not be empty');
          if (title.length > 200) throw new HttpError(400, 'title is too long');
          draft.title = title;
        }
        if ('fps' in body) {
          const fps = body.fps;
          if (typeof fps !== 'number' || !Number.isInteger(fps) || fps < 1 || fps > 120) {
            throw new HttpError(400, 'fps must be an integer between 1 and 120');
          }
          draft.fps = fps;
        }
        return draft;
      });
      sendJson(res, 200, projectView(project, runtime));
      return;
    }
    throw new HttpError(405, 'Method not allowed');
  }

  // POST /api/segments
  if (parts.length === 2 && parts[1] === 'segments') {
    if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
    const body = await readJsonBody(req);
    const text = 'text' in body ? requireString(body.text, 'text') : '';
    if (text.length > MAX_TEXT_LENGTH) throw new HttpError(400, 'text is too long');
    let afterId: string | undefined;
    if (body.afterId !== undefined && body.afterId !== null) {
      afterId = requireString(body.afterId, 'afterId');
    }

    const segment = await runtime.store.update((project) => {
      let insertIndex = project.segments.length;
      if (afterId !== undefined) {
        const index = project.segments.findIndex((item) => item.id === afterId);
        if (index === -1) throw new HttpError(404, `Unknown segment id: ${afterId}`);
        insertIndex = index + 1;
      }
      let id: string;
      do {
        id = `seg-${randomUUID().slice(0, 8)}`;
      } while (project.segments.some((item) => item.id === id));
      const created: Segment = { id, text, voiceId: runtime.defaultVoice };
      project.segments.splice(insertIndex, 0, created);
      return created;
    });

    sendJson(res, 201, { ...projectView(await runtime.store.read(), runtime), segment });
    return;
  }

  // /api/segments/:id and /api/segments/:id/move
  if (parts.length >= 3 && parts[1] === 'segments') {
    const id = decodeURIComponent(parts[2]);

    if (parts.length === 3) {
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        await runtime.store.update((project) => {
          const segment = project.segments.find((item) => item.id === id);
          if (!segment) throw new HttpError(404, `Unknown segment id: ${id}`);
          if ('text' in body) {
            const text = requireString(body.text, 'text');
            if (text.length > MAX_TEXT_LENGTH) throw new HttpError(400, 'text is too long');
            segment.text = text;
          }
          if ('voiceId' in body) {
            const voiceId = requireString(body.voiceId, 'voiceId');
            if (!runtime.provider.hasVoice(voiceId)) {
              throw new HttpError(
                400,
                `Unsupported voice "${voiceId}" for provider ${runtime.provider.id}`,
              );
            }
            segment.voiceId = voiceId;
          }
        });
        sendJson(res, 200, projectView(await runtime.store.read(), runtime));
        return;
      }

      if (method === 'DELETE') {
        await runtime.store.update((project) => {
          const index = project.segments.findIndex((item) => item.id === id);
          if (index === -1) throw new HttpError(404, `Unknown segment id: ${id}`);
          project.segments.splice(index, 1);
        });
        sendJson(res, 200, projectView(await runtime.store.read(), runtime));
        return;
      }

      throw new HttpError(405, 'Method not allowed');
    }

    if (parts.length === 4 && parts[3] === 'move') {
      if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
      const body = await readJsonBody(req);
      const direction = requireString(body.direction, 'direction');
      if (direction !== 'up' && direction !== 'down') {
        throw new HttpError(400, 'direction must be "up" or "down"');
      }
      await runtime.store.update((project) => {
        const index = project.segments.findIndex((item) => item.id === id);
        if (index === -1) throw new HttpError(404, `Unknown segment id: ${id}`);
        const swapIndex = direction === 'up' ? index - 1 : index + 1;
        if (swapIndex < 0 || swapIndex >= project.segments.length) return;
        const current = project.segments[index];
        project.segments[index] = project.segments[swapIndex];
        project.segments[swapIndex] = current;
      });
      sendJson(res, 200, projectView(await runtime.store.read(), runtime));
      return;
    }
  }

  // POST /api/speech
  if (parts.length === 2 && parts[1] === 'speech') {
    if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
    const body = await readJsonBody(req);
    let ids: string[] | undefined;
    if (body.ids !== undefined) {
      if (!Array.isArray(body.ids) || !body.ids.every((item) => typeof item === 'string')) {
        throw new HttpError(400, 'ids must be an array of segment ids');
      }
      ids = body.ids as string[];
    }
    let force = false;
    if (body.force !== undefined) {
      if (typeof body.force !== 'boolean') throw new HttpError(400, 'force must be a boolean');
      force = body.force;
    }
    const outcome = await generateSpeech(runtime, { ids, force });
    sendJson(res, 200, {
      project: outcome.project,
      dirtyIds: outcome.dirtyIds,
      results: outcome.results,
    });
    return;
  }

  throw new HttpError(404, 'Not found');
}

/** Connect middleware serving the prototype's local JSON API. */
export function createApiMiddleware(runtime: SpeechRuntime): Middleware {
  return (req, res, next) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/')) {
      next();
      return;
    }
    handleRequest(req, res, url, runtime).catch((error: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      const status = error instanceof HttpError ? error.status : 500;
      if (status >= 500) console.error('[api]', error);
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, status, { error: message });
    });
  };
}
