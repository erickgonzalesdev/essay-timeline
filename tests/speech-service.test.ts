import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { audioPathFor, getDirtyIds } from '../server/audio-cache';
import { createProjectStore } from '../server/project-store';
import { generateSpeech, type SpeechRuntime } from '../server/speech-service';
import { buildTimeline } from '../src/shared/timeline';
import {
  createFakeProvider,
  makeWavBuffer,
  sampleProject,
  writeProject,
  type FakeProvider,
} from './helpers';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup(
  options: { provider?: FakeProvider; project?: ReturnType<typeof sampleProject> } = {},
): Promise<{ runtime: SpeechRuntime; provider: FakeProvider; projectFile: string; publicDir: string }> {
  const root = await mkdtemp(path.join(tmpdir(), 'essay-speech-'));
  tempDirs.push(root);
  const projectFile = await writeProject(root, options.project ?? sampleProject());
  const publicDir = path.join(root, 'public');
  const provider = options.provider ?? createFakeProvider();
  const store = createProjectStore(projectFile);
  return {
    runtime: { store, publicDir, provider, defaultVoice: provider.defaultVoice },
    provider,
    projectFile,
    publicDir,
  };
}

describe('generateSpeech', () => {
  it('generates only dirty segments, writes cached audio and measures durations', async () => {
    const { runtime, provider, publicDir } = await setup();
    const outcome = await generateSpeech(runtime);

    expect(outcome.results.map((result) => result.status)).toEqual(['generated', 'generated', 'generated']);
    expect(provider.calls).toHaveLength(3);
    expect(outcome.dirtyIds).toEqual([]);

    for (const segment of outcome.project.segments) {
      expect(segment.audioPath).toBe(audioPathFor(segment.text, 'fake-voice', provider));
      expect(segment.duration).toBeGreaterThan(0);
      const bytes = await readFile(path.join(publicDir, segment.audioPath as string));
      expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
    }
  });

  it('reuses cache on repeat runs without calling the provider or rewriting the project', async () => {
    const { runtime, provider, projectFile } = await setup();
    const first = await generateSpeech(runtime);
    const projectAfterFirst = await readFile(projectFile, 'utf8');

    const second = await generateSpeech(runtime);
    expect(second.results).toEqual([]);
    expect(second.dirtyIds).toEqual([]);
    expect(provider.calls).toHaveLength(3);

    const explicit = await generateSpeech(runtime, { ids: ['seg-1'] });
    expect(explicit.results).toEqual([
      {
        segmentId: 'seg-1',
        status: 'cached',
        audioPath: first.project.segments[0].audioPath,
        duration: first.project.segments[0].duration,
      },
    ]);
    expect(provider.calls).toHaveLength(3);
    expect(await readFile(projectFile, 'utf8')).toBe(projectAfterFirst);
  });

  it('regenerates only the edited segment and shifts downstream timing', async () => {
    const { runtime, provider } = await setup();
    const first = await generateSpeech(runtime);
    const before = buildTimeline(first.project);
    const beforePaths = first.project.segments.map((segment) => segment.audioPath);

    await runtime.store.update((project) => {
      const segment = project.segments.find((item) => item.id === 'seg-2');
      if (!segment) throw new Error('missing seg-2');
      segment.text = 'Second segment, now noticeably longer with many extra words added by the editor.';
    });

    const dirtyBefore = getDirtyIds(await runtime.store.read(), runtime);
    expect(dirtyBefore).toEqual(['seg-2']);

    const second = await generateSpeech(runtime);
    expect(second.results).toHaveLength(1);
    expect(second.results[0].segmentId).toBe('seg-2');
    expect(second.results[0].status).toBe('generated');
    expect(provider.calls).toHaveLength(4);
    expect(second.dirtyIds).toEqual([]);

    const [seg1, seg2, seg3] = second.project.segments;
    expect(seg1.audioPath).toBe(beforePaths[0]);
    expect(seg3.audioPath).toBe(beforePaths[2]);
    expect(seg2.audioPath).not.toBe(beforePaths[1]);

    const after = buildTimeline(second.project);
    expect(after.segments[0].startFrame).toBe(before.segments[0].startFrame);
    expect(after.segments[1].startFrame).toBe(before.segments[1].startFrame);
    expect(after.segments[2].startFrame).toBeGreaterThan(before.segments[2].startFrame);
    expect(after.totalFrames).toBeGreaterThan(before.totalFrames);
  });

  it('reuses cached audio when a segment is reverted to previously generated text', async () => {
    const { runtime, provider } = await setup();
    const first = await generateSpeech(runtime);
    const originalText = first.project.segments[1].text;
    const originalPath = first.project.segments[1].audioPath;

    await runtime.store.update((project) => {
      project.segments[1].text = 'A temporary rewrite with different length and words.';
    });
    await generateSpeech(runtime);
    expect(provider.calls).toHaveLength(4);

    await runtime.store.update((project) => {
      project.segments[1].text = originalText;
    });
    const reverted = await generateSpeech(runtime);

    expect(reverted.results).toHaveLength(1);
    expect(reverted.results[0].status).toBe('cached');
    expect(reverted.project.segments[1].audioPath).toBe(originalPath);
    expect(provider.calls).toHaveLength(4);
    expect(reverted.dirtyIds).toEqual([]);
  });

  it('keeps cached files per voice and regenerates when the voice changes', async () => {
    const { runtime, provider } = await setup();
    const first = await generateSpeech(runtime);
    const originalPath = first.project.segments[0].audioPath;

    await runtime.store.update((project) => {
      project.segments[0].voiceId = 'fake-voice-b';
    });
    expect(getDirtyIds(await runtime.store.read(), runtime)).toEqual(['seg-1']);

    const second = await generateSpeech(runtime);
    expect(second.results).toHaveLength(1);
    expect(second.results[0].status).toBe('generated');
    expect(provider.calls.at(-1)).toEqual({ text: 'First segment.', voiceId: 'fake-voice-b' });
    expect(second.project.segments[0].audioPath).not.toBe(originalPath);
    expect(second.project.segments[0].voiceId).toBe('fake-voice-b');
    expect(second.dirtyIds).toEqual([]);
  });

  it('reports empty-text errors for explicit ids and skips empty segments in bulk runs', async () => {
    const project = sampleProject();
    project.segments.push({ id: 'seg-empty', text: '   ', voiceId: 'fake-voice' });
    const { runtime, provider } = await setup({ project });

    const explicit = await generateSpeech(runtime, { ids: ['seg-empty'] });
    expect(explicit.results).toEqual([
      { segmentId: 'seg-empty', status: 'error', error: 'Segment text is empty' },
    ]);
    expect(explicit.dirtyIds).toContain('seg-empty');

    const bulk = await generateSpeech(runtime);
    expect(bulk.results.map((result) => result.segmentId)).toEqual(['seg-1', 'seg-2', 'seg-3']);
    expect(provider.calls).toHaveLength(3);
    expect(bulk.dirtyIds).toEqual(['seg-empty']);
  });

  it('rejects unknown segment ids', async () => {
    const { runtime } = await setup();
    await expect(generateSpeech(runtime, { ids: ['nope'] })).rejects.toMatchObject({
      status: 404,
      message: 'Unknown segment id: nope',
    });
  });

  it('force regenerates even when a cached file exists', async () => {
    const { runtime, provider } = await setup();
    await generateSpeech(runtime);
    const forced = await generateSpeech(runtime, { ids: ['seg-1'], force: true });
    expect(forced.results[0].status).toBe('generated');
    expect(provider.calls).toHaveLength(4);
  });

  it('replaces a corrupt cache entry instead of reusing it', async () => {
    const { runtime, provider, publicDir } = await setup();
    const first = await generateSpeech(runtime);
    const segment = first.project.segments[0];
    await writeFile(path.join(publicDir, segment.audioPath as string), 'corrupt');

    await runtime.store.update((project) => {
      const live = project.segments[0];
      delete live.duration;
    });

    const second = await generateSpeech(runtime, { ids: ['seg-1'] });
    expect(second.results[0].status).toBe('generated');
    expect(provider.calls).toHaveLength(4);
    expect(second.project.segments[0].duration).toBeGreaterThan(0);
  });

  it('never clobbers a text edit made while synthesis is in flight', async () => {
    let release: (buffer: Buffer) => void = () => undefined;
    const pendingBuffer = new Promise<Buffer>((resolve) => {
      release = resolve;
    });
    const provider = createFakeProvider();
    provider.synthesize = async (input) => {
      provider.calls.push({ text: input.text, voiceId: input.voiceId });
      return pendingBuffer;
    };

    const { runtime } = await setup({ provider });
    const generation = generateSpeech(runtime, { ids: ['seg-1'] });
    await new Promise((resolve) => setTimeout(resolve, 20));

    await runtime.store.update((project) => {
      project.segments[0].text = 'Edited while the old audio was still generating.';
    });
    release(makeWavBuffer(1));
    const outcome = await generation;

    expect(outcome.project.segments[0].text).toBe(
      'Edited while the old audio was still generating.',
    );
    expect(outcome.project.segments[0].duration).toBeCloseTo(1, 6);
    expect(outcome.results[0].status).toBe('generated');
    expect(outcome.dirtyIds).toContain('seg-1');
  });
});
