import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiMiddleware } from '../server/api';
import { createProjectStore } from '../server/project-store';
import type { SpeechRuntime } from '../server/speech-service';
import type { Project } from '../src/shared/types';
import { createFakeProvider, sampleProject, writeProject } from './helpers';

const servers: Server[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function startApi(project: Project = sampleProject()) {
  const root = await mkdtemp(path.join(tmpdir(), 'essay-api-'));
  tempDirs.push(root);
  const projectFile = await writeProject(root, project);
  const provider = createFakeProvider();
  const runtime: SpeechRuntime = {
    store: createProjectStore(projectFile),
    publicDir: path.join(root, 'public'),
    provider,
    defaultVoice: provider.defaultVoice,
  };
  const middleware = createApiMiddleware(runtime);
  const server = createServer((req, res) => {
    middleware(req, res, () => {
      res.statusCode = 404;
      res.end('not found');
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind test server');
  const base = `http://127.0.0.1:${address.port}`;

  async function call<T = Record<string, unknown>>(
    route: string,
    init?: RequestInit,
  ): Promise<{ status: number; body: T }> {
    const headers = new Headers(init?.headers);
    if (init?.body) headers.set('Content-Type', 'application/json');
    const response = await fetch(`${base}${route}`, { ...init, headers });
    return { status: response.status, body: (await response.json()) as T };
  }

  return { call, runtime, provider, base };
}

type ProjectResponse = { project: Project; dirtyIds: string[] };

describe('API middleware', () => {
  it('serves config and project state', async () => {
    const { call } = await startApi();
    const config = await call<{ provider: string; defaultVoice: string; voices: unknown[] }>('/api/config');
    expect(config.status).toBe(200);
    expect(config.body.provider).toBe('fake');
    expect(config.body.defaultVoice).toBe('fake-voice');
    expect(config.body.voices).toHaveLength(2);

    const project = await call<ProjectResponse>('/api/project');
    expect(project.status).toBe(200);
    expect(project.body.project.segments.map((segment) => segment.id)).toEqual([
      'seg-1',
      'seg-2',
      'seg-3',
    ]);
    expect(project.body.dirtyIds).toEqual(['seg-1', 'seg-2', 'seg-3']);
  });

  it('edits segments and generates speech per segment through the API', async () => {
    const { call, provider } = await startApi();

    const patched = await call<ProjectResponse>('/api/segments/seg-1', {
      method: 'PATCH',
      body: JSON.stringify({ text: 'Rewritten opening line with extra words for a longer duration.' }),
    });
    expect(patched.status).toBe(200);
    expect(patched.body.project.segments[0].text).toContain('Rewritten opening');
    expect(patched.body.dirtyIds).toContain('seg-1');

    const speech = await call<ProjectResponse & { results: Array<{ status: string; segmentId: string }> }>(
      '/api/speech',
      { method: 'POST', body: JSON.stringify({ ids: ['seg-1'] }) },
    );
    expect(speech.status).toBe(200);
    expect(speech.body.results).toHaveLength(1);
    expect(speech.body.results[0]).toMatchObject({ segmentId: 'seg-1', status: 'generated' });
    expect(speech.body.project.segments[0].audioPath).toBeTruthy();
    expect(speech.body.project.segments[0].duration).toBeGreaterThan(0);
    expect(speech.body.dirtyIds).toEqual(['seg-2', 'seg-3']);
    expect(provider.calls).toHaveLength(1);

    const bulk = await call<ProjectResponse & { results: Array<{ status: string; segmentId: string }> }>(
      '/api/speech',
      { method: 'POST', body: JSON.stringify({}) },
    );
    expect(bulk.status).toBe(200);
    expect(bulk.body.results.map((result) => result.segmentId)).toEqual(['seg-2', 'seg-3']);
    expect(bulk.body.dirtyIds).toEqual([]);
    expect(provider.calls).toHaveLength(3);
  });

  it('adds, moves and deletes segments', async () => {
    const { call } = await startApi();

    const added = await call<ProjectResponse & { segment: { id: string } }>('/api/segments', {
      method: 'POST',
      body: JSON.stringify({ text: 'Inserted beat.', afterId: 'seg-1' }),
    });
    expect(added.status).toBe(201);
    const newId = added.body.segment.id;
    expect(added.body.project.segments.map((segment) => segment.id)).toEqual([
      'seg-1',
      newId,
      'seg-2',
      'seg-3',
    ]);

    const moved = await call<ProjectResponse>(`/api/segments/${newId}/move`, {
      method: 'POST',
      body: JSON.stringify({ direction: 'up' }),
    });
    expect(moved.status).toBe(200);
    expect(moved.body.project.segments.map((segment) => segment.id)).toEqual([
      newId,
      'seg-1',
      'seg-2',
      'seg-3',
    ]);

    const deleted = await call<ProjectResponse>(`/api/segments/${newId}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect(deleted.body.project.segments.map((segment) => segment.id)).toEqual([
      'seg-1',
      'seg-2',
      'seg-3',
    ]);
  });

  it('updates project title and fps', async () => {
    const { call } = await startApi();
    const updated = await call<ProjectResponse>('/api/project', {
      method: 'PATCH',
      body: JSON.stringify({ title: 'A Better Title', fps: 24 }),
    });
    expect(updated.status).toBe(200);
    expect(updated.body.project.title).toBe('A Better Title');
    expect(updated.body.project.fps).toBe(24);
  });

  it('uploads media and manages visual clips on the timeline', async () => {
    const { call, base, runtime } = await startApi();
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const uploadResponse = await fetch(`${base}/api/media?filename=still.png`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: pngBytes,
    });
    expect(uploadResponse.status).toBe(201);
    const uploadBody = (await uploadResponse.json()) as {
      media: { name: string; src: string; kind: string; size: number };
    };
    expect(uploadBody.media).toMatchObject({
      name: 'still.png',
      kind: 'image',
      size: pngBytes.length,
    });
    expect(uploadBody.media.src).toMatch(/^media\/.*\.png$/);
    const stored = await readFile(path.join(runtime.publicDir, uploadBody.media.src));
    expect(stored.equals(Buffer.from(pngBytes))).toBe(true);

    const added = await call<ProjectResponse & { clip: { id: string } }>('/api/clips', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'image',
        name: 'Opening still',
        src: uploadBody.media.src,
        start: 1.5,
        duration: 4,
      }),
    });
    expect(added.status).toBe(201);
    const clipId = added.body.clip.id;
    expect(added.body.project.clips).toHaveLength(1);
    expect(added.body.project.clips[0]).toMatchObject({
      id: clipId,
      kind: 'image',
      name: 'Opening still',
      start: 1.5,
      duration: 4,
      track: 0,
      fit: 'cover',
      muted: true,
      volume: 1,
    });

    const patched = await call<ProjectResponse>(`/api/clips/${clipId}`, {
      method: 'PATCH',
      body: JSON.stringify({ start: 2, duration: 3.5, track: 1, fit: 'contain', sourceStart: 0.5 }),
    });
    expect(patched.status).toBe(200);
    expect(patched.body.project.clips[0]).toMatchObject({
      start: 2,
      duration: 3.5,
      track: 1,
      fit: 'contain',
      sourceStart: 0.5,
    });

    const rejected = await call<{ error: string }>('/api/clips', {
      method: 'POST',
      body: JSON.stringify({ kind: 'image', name: 'Bad', src: '../etc/passwd', duration: 2 }),
    });
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toMatch(/uploaded file/);

    const badTrack = await call<{ error: string }>(`/api/clips/${clipId}`, {
      method: 'PATCH',
      body: JSON.stringify({ track: 3 }),
    });
    expect(badTrack.status).toBe(400);

    const unsupported = await fetch(`${base}/api/media?filename=notes.txt`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'not media',
    });
    expect(unsupported.status).toBe(400);

    const deleted = await call<ProjectResponse>(`/api/clips/${clipId}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect(deleted.body.project.clips).toEqual([]);
  });

  it('returns clear errors for bad input and unknown routes', async () => {
    const { call } = await startApi();

    const badJson = await call<{ error: string }>('/api/segments/seg-1', {
      method: 'PATCH',
      body: '{not json',
    });
    expect(badJson.status).toBe(400);
    expect(badJson.body.error).toMatch(/valid JSON/);

    const badVoice = await call<{ error: string }>('/api/segments/seg-1', {
      method: 'PATCH',
      body: JSON.stringify({ voiceId: 'does-not-exist' }),
    });
    expect(badVoice.status).toBe(400);
    expect(badVoice.body.error).toMatch(/Unsupported voice/);

    const unknownSegment = await call<{ error: string }>('/api/segments/nope', {
      method: 'PATCH',
      body: JSON.stringify({ text: 'x' }),
    });
    expect(unknownSegment.status).toBe(404);

    const unknownSpeech = await call<{ error: string }>('/api/speech', {
      method: 'POST',
      body: JSON.stringify({ ids: ['nope'] }),
    });
    expect(unknownSpeech.status).toBe(404);
    expect(unknownSpeech.body.error).toBe('Unknown segment id: nope');

    const unknownRoute = await call<{ error: string }>('/api/unknown');
    expect(unknownRoute.status).toBe(404);

    const badMethod = await call<{ error: string }>('/api/project', { method: 'PUT' });
    expect(badMethod.status).toBe(405);

    const badFps = await call<{ error: string }>('/api/project', {
      method: 'PATCH',
      body: JSON.stringify({ fps: 0 }),
    });
    expect(badFps.status).toBe(400);
  });
});
