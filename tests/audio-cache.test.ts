import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  audioCacheId,
  audioPathFor,
  getDirtyIds,
  isSegmentDirty,
  resolveVoiceId,
} from '../server/audio-cache';
import { createFakeProvider } from './helpers';
import type { Segment } from '../src/shared/types';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('audio cache keys', () => {
  it('hashes text, voice and provider id', () => {
    const base = audioCacheId('hello', 'voice-a', 'edge');
    expect(base).toBe(audioCacheId('hello', 'voice-a', 'edge'));
    expect(audioCacheId('hello!', 'voice-a', 'edge')).not.toBe(base);
    expect(audioCacheId('hello', 'voice-b', 'edge')).not.toBe(base);
    expect(audioCacheId('hello', 'voice-a', 'tone')).not.toBe(base);
    expect(audioCacheId('hello', 'voice-a', 'edge')).toMatch(/^[0-9a-f]{32}$/);
  });

  it('builds a public-relative path with the provider extension', () => {
    const provider = createFakeProvider();
    expect(audioPathFor('hello', 'fake-voice', provider)).toMatch(/^audio\/[0-9a-f]{32}\.wav$/);
  });
});

describe('dirty detection', () => {
  it('falls back to the default voice for unknown or missing voices', () => {
    const provider = createFakeProvider();
    expect(resolveVoiceId({ id: 'a', text: 'x', voiceId: 'fake-voice-b' }, provider, provider.defaultVoice)).toBe(
      'fake-voice-b',
    );
    expect(resolveVoiceId({ id: 'a', text: 'x', voiceId: 'edge-voice' }, provider, provider.defaultVoice)).toBe(
      'fake-voice',
    );
    expect(resolveVoiceId({ id: 'a', text: 'x' }, provider, provider.defaultVoice)).toBe('fake-voice');
  });

  it('tracks missing audio, changed text, changed voice and deleted files', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'essay-cache-'));
    tempDirs.push(dir);
    const provider = createFakeProvider();
    const context = { provider, defaultVoice: provider.defaultVoice, publicDir: dir };

    const clean: Segment = {
      id: 'seg-1',
      text: 'hello',
      voiceId: 'fake-voice',
      audioPath: audioPathFor('hello', 'fake-voice', provider),
      duration: 1,
    };
    expect(isSegmentDirty(clean, context)).toBe(true); // file does not exist yet

    await mkdir(path.join(dir, 'audio'), { recursive: true });
    await writeFile(path.join(dir, clean.audioPath as string), 'x');
    expect(isSegmentDirty(clean, context)).toBe(false);

    expect(isSegmentDirty({ ...clean, text: 'changed' }, context)).toBe(true);
    expect(isSegmentDirty({ ...clean, voiceId: 'fake-voice-b' }, context)).toBe(true);
    expect(isSegmentDirty({ ...clean, duration: undefined }, context)).toBe(true);
    expect(isSegmentDirty({ ...clean, audioPath: undefined }, context)).toBe(true);

    await rm(path.join(dir, clean.audioPath as string));
    expect(isSegmentDirty(clean, context)).toBe(true);
  });

  it('lists every dirty segment id', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'essay-cache-'));
    tempDirs.push(dir);
    const provider = createFakeProvider();
    const context = { provider, defaultVoice: provider.defaultVoice, publicDir: dir };
    const ids = getDirtyIds(
      {
        id: 'p',
        title: 'P',
        fps: 30,
        clips: [],
        segments: [
          { id: 'a', text: 'one' },
          { id: 'b', text: 'two', audioPath: audioPathFor('two', 'fake-voice', provider), duration: 1 },
        ],
      },
      context,
    );
    expect(ids).toEqual(['a', 'b']);
  });
});
