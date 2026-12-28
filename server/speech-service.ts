import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Project } from '../src/shared/types.ts';
import { audioPathFor, getDirtyIds, resolveVoiceId } from './audio-cache.ts';
import { measureAudioDuration } from './audio-duration.ts';
import { HttpError } from './http-error.ts';
import type { ProjectStore } from './project-store.ts';
import type { TtsProvider } from './tts/types.ts';

export type SpeechResult = {
  segmentId: string;
  status: 'generated' | 'cached' | 'error';
  audioPath?: string;
  duration?: number;
  error?: string;
};

export type SpeechRuntime = {
  store: ProjectStore;
  publicDir: string;
  provider: TtsProvider;
  defaultVoice: string;
};

export type GenerateSpeechRequest = {
  /** Segment ids to generate. Omit to generate every dirty, non-empty segment. */
  ids?: string[];
  /** Ignore an existing cached file and synthesize again. */
  force?: boolean;
};

export type GenerateSpeechOutcome = {
  project: Project;
  dirtyIds: string[];
  results: SpeechResult[];
};

async function writeAudioAtomically(absolutePath: string, audio: Buffer): Promise<void> {
  await mkdir(path.dirname(absolutePath), { recursive: true });
  const temp = `${absolutePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(temp, audio);
  await rename(temp, absolutePath);
}

/**
 * Generate speech for the requested segments (or all dirty ones).
 *
 * Only the audio fields (audioPath, duration, voiceId) of a segment are ever
 * updated, so a text edit racing with synthesis is never clobbered — the old
 * audio simply no longer matches the text and the segment stays dirty.
 */
export async function generateSpeech(
  runtime: SpeechRuntime,
  request: GenerateSpeechRequest = {},
): Promise<GenerateSpeechOutcome> {
  const { store, publicDir, provider, defaultVoice } = runtime;
  const initial = await store.read();
  const byId = new Map(initial.segments.map((segment) => [segment.id, segment] as const));

  let targets;
  if (request.ids) {
    const uniqueIds = [...new Set(request.ids)];
    const missing = uniqueIds.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw new HttpError(404, `Unknown segment id: ${missing.join(', ')}`);
    }
    targets = uniqueIds.map((id) => byId.get(id)!);
  } else {
    const dirty = new Set(getDirtyIds(initial, runtime));
    targets = initial.segments.filter(
      (segment) => dirty.has(segment.id) && segment.text.trim().length > 0,
    );
  }

  const results: SpeechResult[] = [];

  for (const target of targets) {
    if (target.text.trim().length === 0) {
      results.push({ segmentId: target.id, status: 'error', error: 'Segment text is empty' });
      continue;
    }

    const voiceId = resolveVoiceId(target, provider, defaultVoice);
    const audioPath = audioPathFor(target.text, voiceId, provider);
    const absolutePath = path.join(publicDir, audioPath);

    try {
      const metadataMatches =
        target.audioPath === audioPath &&
        target.voiceId === voiceId &&
        typeof target.duration === 'number' &&
        target.duration > 0;

      let duration: number | null = null;
      let reused = false;

      if (!request.force && existsSync(absolutePath)) {
        try {
          if (metadataMatches) {
            duration = target.duration as number;
          } else {
            duration = measureAudioDuration(await readFile(absolutePath));
          }
          reused = true;
        } catch {
          // Corrupt or unreadable cache entry: fall through and synthesize again.
          duration = null;
          reused = false;
        }
      }

      let status: 'generated' | 'cached';
      let finalDuration: number;
      if (reused && duration !== null) {
        status = 'cached';
        finalDuration = duration;
        if (!metadataMatches) {
          await store.update((project) => {
            const live = project.segments.find((segment) => segment.id === target.id);
            if (!live) return;
            live.audioPath = audioPath;
            live.duration = finalDuration;
            live.voiceId = voiceId;
          });
        }
      } else {
        const audio = await provider.synthesize({ text: target.text, voiceId });
        finalDuration = measureAudioDuration(audio);
        await writeAudioAtomically(absolutePath, audio);
        status = 'generated';
        await store.update((project) => {
          const live = project.segments.find((segment) => segment.id === target.id);
          if (!live) return;
          live.audioPath = audioPath;
          live.duration = finalDuration;
          live.voiceId = voiceId;
        });
      }

      results.push({
        segmentId: target.id,
        status,
        audioPath,
        duration: finalDuration,
      });
    } catch (error) {
      results.push({
        segmentId: target.id,
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const project = await store.read();
  return {
    project,
    dirtyIds: getDirtyIds(project, runtime),
    results,
  };
}
