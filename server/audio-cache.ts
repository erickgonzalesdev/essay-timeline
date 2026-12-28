import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Project, Segment } from '../src/shared/types.ts';
import type { TtsProvider } from './tts/types.ts';

export const AUDIO_DIR = 'audio';

export type CacheContext = {
  provider: TtsProvider;
  defaultVoice: string;
  publicDir: string;
};

/** Cache key: hash of (provider, voiceId, text). */
export function audioCacheId(text: string, voiceId: string, providerId: string): string {
  return createHash('sha256').update(`${providerId}\n${voiceId}\n${text}`, 'utf8').digest('hex').slice(0, 32);
}

export function audioPathFor(
  text: string,
  voiceId: string,
  provider: Pick<TtsProvider, 'id' | 'extension'>,
): string {
  return `${AUDIO_DIR}/${audioCacheId(text, voiceId, provider.id)}.${provider.extension}`;
}

/** The voice a segment will actually use with the active provider. */
export function resolveVoiceId(segment: Segment, provider: TtsProvider, defaultVoice: string): string {
  if (segment.voiceId && provider.hasVoice(segment.voiceId)) return segment.voiceId;
  return defaultVoice;
}

export function isSegmentDirty(segment: Segment, context: CacheContext): boolean {
  const { provider, defaultVoice, publicDir } = context;
  if (!segment.audioPath) return true;
  if (typeof segment.duration !== 'number' || !Number.isFinite(segment.duration) || segment.duration <= 0) {
    return true;
  }
  const voiceId = resolveVoiceId(segment, provider, defaultVoice);
  if (segment.audioPath !== audioPathFor(segment.text, voiceId, provider)) return true;
  return !existsSync(path.join(publicDir, segment.audioPath));
}

export function getDirtyIds(project: Project, context: CacheContext): string[] {
  return project.segments.filter((segment) => isSegmentDirty(segment, context)).map((segment) => segment.id);
}
