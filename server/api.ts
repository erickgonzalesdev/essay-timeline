import { randomUUID } from 'node:crypto';
import { mkdir, open, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Project, Segment, VisualClip } from '../src/shared/types.ts';
import { getDirtyIds } from './audio-cache.ts';
import { HttpError } from './http-error.ts';
import { generateSpeech, type SpeechRuntime } from './speech-service.ts';

const MAX_BODY_BYTES = 1_000_000;
const MAX_TEXT_LENGTH = 20_000;
const MAX_UPLOAD_BYTES = 300 * 1024 * 1024;
const MAX_CLIP_SECONDS = 86_400;
const MEDIA_SRC_PATTERN = /^media\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

type ClipPatchInput = Partial<
  Pick<
    VisualClip,
    'name' | 'start' | 'duration' | 'sourceStart' | 'track' | 'fit' | 'muted' | 'volume'
  >
>;

const VIDEO_MIME_EXTENSIONS: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/ogg': 'ogv',
};
const IMAGE_MIME_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
};
const VIDEO_EXTENSIONS: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
};
const IMAGE_EXTENSIONS: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};

function requireNumber(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new HttpError(400, `${field} must be a finite number`);
  }
  if (value < min || value > max) {
    throw new HttpError(400, `${field} must be between ${min} and ${max}`);
  }
  return value;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new HttpError(400, `${field} must be a boolean`);
  return value;
}

function readClipName(value: unknown): string {
  const name = requireString(value, 'name').trim();
  if (!name) throw new HttpError(400, 'name must not be empty');
  if (name.length > 200) throw new HttpError(400, 'name is too long');
  return name;
}

function readClipStart(value: unknown): number {
  return requireNumber(value, 'start', 0, MAX_CLIP_SECONDS);
}

function readClipDuration(value: unknown): number {
  return requireNumber(value, 'duration', 0.05, MAX_CLIP_SECONDS);
}

function readClipSourceStart(value: unknown): number {
  return requireNumber(value, 'sourceStart', 0, MAX_CLIP_SECONDS);
}

function readClipTrack(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1) {
    throw new HttpError(400, 'track must be 0 (V1) or 1 (V2)');
  }
  return value;
}

function readClipFit(value: unknown): 'cover' | 'contain' {
  if (value !== 'cover' && value !== 'contain') {
    throw new HttpError(400, 'fit must be "cover" or "contain"');
  }
  return value;
}

function readClipVolume(value: unknown): number {
  return requireNumber(value, 'volume', 0, 2);
}

function validateClipSrc(src: string): string {
  if (!MEDIA_SRC_PATTERN.test(src)) {
    throw new HttpError(400, 'src must reference an uploaded file under media/');
  }
  return src;
}

function readClipPatch(body: Record<string, unknown>): ClipPatchInput {
  const patch: ClipPatchInput = {};
  if ('name' in body) patch.name = readClipName(body.name);
  if ('start' in body) patch.start = readClipStart(body.start);
  if ('duration' in body) patch.duration = readClipDuration(body.duration);
  if ('sourceStart' in body) patch.sourceStart = readClipSourceStart(body.sourceStart);
  if ('track' in body) patch.track = readClipTrack(body.track);
  if ('fit' in body) patch.fit = readClipFit(body.fit);
  if ('muted' in body) patch.muted = requireBoolean(body.muted, 'muted');
  if ('volume' in body) patch.volume = readClipVolume(body.volume);
  return patch;
}

function resolveMediaType(
  filename: string,
  contentType: string | undefined,
): { kind: VisualClip['kind']; ext: string; mime: string } {
  const mime = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (mime in VIDEO_MIME_EXTENSIONS) {
    return { kind: 'video', ext: VIDEO_MIME_EXTENSIONS[mime], mime };
  }
  if (mime in IMAGE_MIME_EXTENSIONS) {
    return { kind: 'image', ext: IMAGE_MIME_EXTENSIONS[mime], mime };
  }
  const ext = path.extname(filename).slice(1).toLowerCase();
  if (ext in VIDEO_EXTENSIONS) {
    const normalized = ext === 'm4v' ? 'mp4' : ext;
    return { kind: 'video', ext: normalized, mime: VIDEO_EXTENSIONS[ext] };
  }
  if (ext in IMAGE_EXTENSIONS) {
    const normalized = ext === 'jpeg' ? 'jpg' : ext;
    return { kind: 'image', ext: normalized, mime: IMAGE_EXTENSIONS[ext] };
  }
  throw new HttpError(
    400,
    `Unsupported media type${mime ? `: ${mime}` : ''}. Use a video or image file.`,
  );
}

async function handleMediaUpload(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  runtime: SpeechRuntime,
): Promise<void> {
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  const rawFilename = url.searchParams.get('filename')?.trim();
  if (!rawFilename) throw new HttpError(400, 'filename query parameter is required');
  const displayName = path.basename(rawFilename).slice(0, 200) || 'Untitled media';
  const mediaType = resolveMediaType(displayName, req.headers['content-type']);
  const declaredLength = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_UPLOAD_BYTES) {
    throw new HttpError(413, 'Media file is too large');
  }

  const mediaDir = path.join(runtime.publicDir, 'media');
  await mkdir(mediaDir, { recursive: true });
  const base =
    path
      .basename(rawFilename)
      .replace(/\.[^.]+$/, '')
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .slice(0, 80) || 'media';
  const storedName = `${randomUUID().slice(0, 8)}-${base}.${mediaType.ext}`;
  const target = path.join(mediaDir, storedName);
  const handle = await open(target, 'w');
  let size = 0;
  try {
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      size += buffer.length;
      if (size > MAX_UPLOAD_BYTES) throw new HttpError(413, 'Media file is too large');
      await handle.write(buffer);
    }
  } catch (error) {
    await handle.close().catch(() => undefined);
    await rm(target, { force: true });
    throw error;
  }
  await handle.close();
  if (size === 0) {
    await rm(target, { force: true });
    throw new HttpError(400, 'Media file is empty');
  }
  sendJson(res, 201, {
    media: {
      name: displayName,
      src: `media/${storedName}`,
      kind: mediaType.kind,
      size,
    },
  });
}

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

  // POST /api/media?filename=... (raw binary body)
  if (parts.length === 2 && parts[1] === 'media') {
    await handleMediaUpload(req, res, url, runtime);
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

  // /api/clips
  if (parts.length === 2 && parts[1] === 'clips') {
    if (method !== 'POST') throw new HttpError(405, 'Method not allowed');
    const body = await readJsonBody(req);
    const kind = requireString(body.kind, 'kind');
    if (kind !== 'video' && kind !== 'image') {
      throw new HttpError(400, 'kind must be "video" or "image"');
    }
    const name = readClipName(body.name);
    const src = validateClipSrc(requireString(body.src, 'src').trim());
    const start = body.start === undefined ? 0 : readClipStart(body.start);
    const duration = readClipDuration(body.duration);
    const sourceStart = body.sourceStart === undefined ? 0 : readClipSourceStart(body.sourceStart);
    const track = body.track === undefined ? 0 : readClipTrack(body.track);
    const fit = body.fit === undefined ? 'cover' : readClipFit(body.fit);
    const muted = body.muted === undefined ? true : requireBoolean(body.muted, 'muted');
    const volume = body.volume === undefined ? 1 : readClipVolume(body.volume);

    const clip = await runtime.store.update((project) => {
      let id: string;
      do {
        id = `clip-${randomUUID().slice(0, 8)}`;
      } while (project.clips.some((item) => item.id === id));
      const created: VisualClip = {
        id,
        kind,
        name,
        src,
        start,
        duration,
        sourceStart,
        track,
        fit,
        muted,
        volume,
      };
      project.clips.push(created);
      return created;
    });
    sendJson(res, 201, { ...projectView(await runtime.store.read(), runtime), clip });
    return;
  }

  // /api/clips/:id
  if (parts.length === 3 && parts[1] === 'clips') {
    const id = decodeURIComponent(parts[2]);
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const patch = readClipPatch(body);
      await runtime.store.update((project) => {
        const clip = project.clips.find((item) => item.id === id);
        if (!clip) throw new HttpError(404, `Unknown clip id: ${id}`);
        Object.assign(clip, patch);
      });
      sendJson(res, 200, projectView(await runtime.store.read(), runtime));
      return;
    }
    if (method === 'DELETE') {
      await runtime.store.update((project) => {
        const index = project.clips.findIndex((item) => item.id === id);
        if (index === -1) throw new HttpError(404, `Unknown clip id: ${id}`);
        project.clips.splice(index, 1);
      });
      sendJson(res, 200, projectView(await runtime.store.read(), runtime));
      return;
    }
    throw new HttpError(405, 'Method not allowed');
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
