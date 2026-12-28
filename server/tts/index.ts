import { EdgeTtsProvider } from './edge.ts';
import { ToneTtsProvider } from './tone.ts';
import type { TtsProvider } from './types.ts';

const PROVIDERS = new Map<string, () => TtsProvider>([
  ['edge', () => new EdgeTtsProvider()],
  ['tone', () => new ToneTtsProvider()],
]);

export function listTtsProviderIds(): string[] {
  return [...PROVIDERS.keys()];
}

export function getTtsProvider(id: string): TtsProvider {
  const factory = PROVIDERS.get(id);
  if (!factory) {
    throw new Error(`Unknown TTS provider "${id}". Available: ${listTtsProviderIds().join(', ')}`);
  }
  return factory();
}
