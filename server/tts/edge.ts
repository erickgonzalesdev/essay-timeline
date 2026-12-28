import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EdgeTTS } from 'node-edge-tts';
import type { SynthesizeInput, TtsProvider, VoiceOption } from './types.ts';

// Edge voice names look like "en-US-AriaNeural". Validate before interpolating
// into the SSML request built by node-edge-tts.
const EDGE_VOICE_PATTERN = /^[a-z]{2,3}-[A-Z]{2,3}-[A-Za-z0-9-]+Neural$/;

const VOICES: readonly VoiceOption[] = [
  { id: 'en-US-AriaNeural', label: 'Aria — US English, warm', locale: 'en-US' },
  { id: 'en-US-GuyNeural', label: 'Guy — US English, news', locale: 'en-US' },
  { id: 'en-US-JennyNeural', label: 'Jenny — US English, conversational', locale: 'en-US' },
  { id: 'en-US-AndrewNeural', label: 'Andrew — US English, confident', locale: 'en-US' },
  { id: 'en-US-BrianNeural', label: 'Brian — US English, casual', locale: 'en-US' },
  { id: 'en-US-EmmaNeural', label: 'Emma — US English, cheerful', locale: 'en-US' },
  { id: 'en-GB-SoniaNeural', label: 'Sonia — British English', locale: 'en-GB' },
  { id: 'en-GB-RyanNeural', label: 'Ryan — British English', locale: 'en-GB' },
  { id: 'en-AU-NatashaNeural', label: 'Natasha — Australian English', locale: 'en-AU' },
  { id: 'en-CA-ClaraNeural', label: 'Clara — Canadian English', locale: 'en-CA' },
];

function timeoutMs(): number {
  const configured = Number(process.env.TTS_TIMEOUT_MS ?? 120_000);
  return Number.isFinite(configured) && configured > 0 ? configured : 120_000;
}

/** Microsoft Edge online TTS via node-edge-tts. Returns MP3 audio. */
export class EdgeTtsProvider implements TtsProvider {
  readonly id = 'edge';
  readonly label = 'Microsoft Edge TTS (online)';
  readonly extension = 'mp3' as const;
  readonly defaultVoice = 'en-US-AriaNeural';
  readonly voices = VOICES;

  hasVoice(voiceId: string): boolean {
    return EDGE_VOICE_PATTERN.test(voiceId);
  }

  async synthesize({ text, voiceId }: SynthesizeInput): Promise<Buffer> {
    if (!this.hasVoice(voiceId)) {
      throw new Error(`Unsupported Edge voice: ${voiceId}`);
    }

    const dir = await mkdtemp(path.join(tmpdir(), 'essay-tts-'));
    const file = path.join(dir, 'speech.mp3');
    try {
      const tts = new EdgeTTS({
        voice: voiceId,
        lang: voiceId.split('-').slice(0, 2).join('-'),
        outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
        timeout: timeoutMs(),
      });
      await tts.ttsPromise(text, file);
      const audio = await readFile(file);
      if (audio.length === 0) throw new Error('Edge TTS returned an empty audio file');
      return audio;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
