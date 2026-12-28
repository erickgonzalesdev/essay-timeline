export type VoiceOption = {
  id: string;
  label: string;
  locale: string;
};

export type SynthesizeInput = {
  text: string;
  voiceId: string;
};

/**
 * A TTS backend. To swap providers, implement this interface and register the
 * provider in server/tts/index.ts. Audio is cached by provider id + voice + text,
 * so switching providers never reuses incompatible files.
 */
export interface TtsProvider {
  readonly id: string;
  readonly label: string;
  readonly extension: 'mp3' | 'wav';
  readonly defaultVoice: string;
  readonly voices: readonly VoiceOption[];
  hasVoice(voiceId: string): boolean;
  synthesize(input: SynthesizeInput): Promise<Buffer>;
}
