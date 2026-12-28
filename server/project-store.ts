import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Project, Segment } from '../src/shared/types.ts';
import { HttpError } from './http-error.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeSegment(raw: unknown, index: number): Segment {
  if (!isRecord(raw)) throw new HttpError(500, `Segment at index ${index} must be an object`);
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id : `seg-${randomUUID().slice(0, 8)}`;
  const segment: Segment = { id, text: typeof raw.text === 'string' ? raw.text : '' };
  if (typeof raw.audioPath === 'string' && raw.audioPath) segment.audioPath = raw.audioPath;
  if (typeof raw.duration === 'number' && Number.isFinite(raw.duration) && raw.duration > 0) {
    segment.duration = raw.duration;
  }
  if (typeof raw.voiceId === 'string' && raw.voiceId) segment.voiceId = raw.voiceId;
  return segment;
}

export function normalizeProject(raw: unknown): Project {
  if (!isRecord(raw)) throw new Error('Project must be a JSON object');
  const segments = Array.isArray(raw.segments) ? raw.segments.map(normalizeSegment) : [];
  const seen = new Set<string>();
  for (const segment of segments) {
    if (seen.has(segment.id)) throw new Error(`Duplicate segment id: ${segment.id}`);
    seen.add(segment.id);
  }
  const rawFps = typeof raw.fps === 'number' && Number.isFinite(raw.fps) && raw.fps > 0 ? raw.fps : 30;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : 'essay',
    title: typeof raw.title === 'string' ? raw.title : 'Untitled essay',
    fps: Math.max(1, Math.round(rawFps)),
    segments,
  };
}

export interface ProjectStore {
  readonly path: string;
  read(): Promise<Project>;
  update<T>(mutator: (project: Project) => T | Promise<T>): Promise<T>;
}

/**
 * JSON file as the source of truth. Reads are fresh from disk; mutations are
 * serialized through a promise queue and written atomically (temp + rename).
 */
export function createProjectStore(filePath: string): ProjectStore {
  const resolved = path.resolve(filePath);
  let queue: Promise<void> = Promise.resolve();

  async function read(): Promise<Project> {
    let raw: string;
    try {
      raw = await readFile(resolved, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`Project file not found: ${resolved}`);
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new Error(`Project file is not valid JSON: ${resolved} (${(error as Error).message})`);
    }
    return normalizeProject(parsed);
  }

  async function write(project: Project): Promise<void> {
    await mkdir(path.dirname(resolved), { recursive: true });
    const temp = `${resolved}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    await writeFile(temp, `${JSON.stringify(project, null, 2)}\n`, 'utf8');
    await rename(temp, resolved);
  }

  function update<T>(mutator: (project: Project) => T | Promise<T>): Promise<T> {
    const run = queue.then(async () => {
      const project = await read();
      const result = await mutator(project);
      await write(project);
      return result;
    });
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  return { path: resolved, read, update };
}
