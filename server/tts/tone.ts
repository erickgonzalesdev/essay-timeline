import type { SynthesizeInput, TtsProvider, VoiceOption } from './types.ts';

const SAMPLE_RATE = 24_000;
const WORDS_PER_SECOND = 2.5;

function estimateSeconds(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.min(120, Math.max(0.8, words / WORDS_PER_SECOND + 0.4));
}

function encodeMonoPcm16Wav(samples: Int16Array, sampleRate: number): Buffer {
  const dataSize = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buffer.writeUInt16LE(2, 32); // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i += 1) {
    buffer.writeInt16LE(samples[i], 44 + i * 2);
  }
  return buffer;
}

/**
 * Offline fallback provider: a short beep followed by silence, sized from the
 * word count. It is NOT speech — it exists so the editor, timeline, caching and
 * rendering can be exercised without network access (`TTS_PROVIDER=tone`).
 */
export class ToneTtsProvider implements TtsProvider {
  readonly id = 'tone';
  readonly label = 'Local tone (offline placeholder — not speech)';
  readonly extension = 'wav' as const;
  readonly defaultVoice = 'tone-soft';
  readonly voices: readonly VoiceOption[] = [
    { id: 'tone-soft', label: 'Soft beep + silence (offline)', locale: 'none' },
  ];

  hasVoice(voiceId: string): boolean {
    return voiceId === 'tone-soft';
  }

  async synthesize({ text }: SynthesizeInput): Promise<Buffer> {
    const seconds = estimateSeconds(text);
    const samples = new Int16Array(Math.round(seconds * SAMPLE_RATE));
    const beepSamples = Math.min(samples.length, Math.round(0.12 * SAMPLE_RATE));
    for (let i = 0; i < beepSamples; i += 1) {
      const attack = Math.min(1, i / 240);
      const release = Math.min(1, (beepSamples - i) / 480);
      const envelope = attack * release;
      const wave = Math.sin(2 * Math.PI * 440 * (i / SAMPLE_RATE));
      samples[i] = Math.round(wave * 0.18 * envelope * 32_767);
    }
    return encodeMonoPcm16Wav(samples, SAMPLE_RATE);
  }
}
