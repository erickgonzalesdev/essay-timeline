import path from 'node:path';
import { createProjectStore, type ProjectStore } from './project-store.ts';
import type { SpeechRuntime } from './speech-service.ts';
import { getTtsProvider, listTtsProviderIds } from './tts/index.ts';
import type { TtsProvider } from './tts/types.ts';

export type RuntimeOverrides = Partial<SpeechRuntime>;

function resolveDefaultVoice(provider: TtsProvider, configuredVoice: string | undefined): string {
  if (!configuredVoice) return provider.defaultVoice;
  if (!provider.hasVoice(configuredVoice)) {
    throw new Error(
      `TTS_VOICE "${configuredVoice}" is not valid for provider "${provider.id}". ` +
        `Valid providers: ${listTtsProviderIds().join(', ')}.`,
    );
  }
  return configuredVoice;
}

/**
 * Build runtime dependencies from environment variables:
 *   TTS_PROVIDER  edge (default) | tone
 *   TTS_VOICE     provider-specific voice id (default: provider default)
 *   PROJECT_FILE  data/project.json
 *   PUBLIC_DIR    public
 */
export function createRuntime(overrides: RuntimeOverrides = {}): SpeechRuntime {
  const provider: TtsProvider =
    overrides.provider ?? getTtsProvider(process.env.TTS_PROVIDER ?? 'edge');
  const defaultVoice =
    overrides.defaultVoice ?? resolveDefaultVoice(provider, process.env.TTS_VOICE);
  const store: ProjectStore =
    overrides.store ??
    createProjectStore(process.env.PROJECT_FILE ?? path.resolve('data/project.json'));
  const publicDir = overrides.publicDir ?? path.resolve(process.env.PUBLIC_DIR ?? 'public');
  return { store, publicDir, provider, defaultVoice };
}
