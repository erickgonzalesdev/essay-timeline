import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Project } from '../src/shared/types';
import type { TtsProvider, VoiceOption } from '../server/tts/types';

/** Build a valid mono 16-bit PCM WAV filled with silence. */
export function makeWavBuffer(seconds: number, sampleRate = 24_000): Buffer {
  const sampleCount = Math.round(seconds * sampleRate);
  const dataSize = sampleCount * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

export type FakeProvider = TtsProvider & {
  calls: Array<{ text: string; voiceId: string }>;
  synthesize: (input: { text: string; voiceId: string }) => Promise<Buffer>;
};

const FAKE_VOICES: readonly VoiceOption[] = [
  { id: 'fake-voice', label: 'Fake voice A', locale: 'en-US' },
  { id: 'fake-voice-b', label: 'Fake voice B', locale: 'en-GB' },
];

export function createFakeProvider(
  durationForText: (text: string) => number = (text) => Math.max(0.5, text.length * 0.02),
): FakeProvider {
  const provider: FakeProvider = {
    id: 'fake',
    label: 'Fake provider (tests)',
    extension: 'wav',
    defaultVoice: 'fake-voice',
    voices: FAKE_VOICES,
    calls: [],
    hasVoice(voiceId: string) {
      return FAKE_VOICES.some((voice) => voice.id === voiceId);
    },
    async synthesize(input) {
      provider.calls.push({ text: input.text, voiceId: input.voiceId });
      return makeWavBuffer(durationForText(input.text));
    },
  };
  return provider;
}

export async function writeProject(dir: string, project: Project): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'project.json');
  await writeFile(file, `${JSON.stringify(project, null, 2)}\n`, 'utf8');
  return file;
}

export function sampleProject(): Project {
  return {
    id: 'test-essay',
    title: 'Test Essay',
    fps: 30,
    clips: [],
    segments: [
      { id: 'seg-1', text: 'First segment.', voiceId: 'fake-voice' },
      { id: 'seg-2', text: 'Second segment has a few more words in it.', voiceId: 'fake-voice' },
      { id: 'seg-3', text: 'Third and final beat.', voiceId: 'fake-voice' },
    ],
  };
}
