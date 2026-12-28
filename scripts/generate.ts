import { createRuntime } from '../server/runtime.ts';
import { generateSpeech } from '../server/speech-service.ts';

const force = process.argv.includes('--force');
const runtime = createRuntime();
const provider = runtime.provider;

console.log(`TTS provider: ${provider.id} (${provider.label})${force ? ' · force' : ''}`);

try {
  const outcome = await generateSpeech(runtime, { force });
  for (const result of outcome.results) {
    const segment = outcome.project.segments.find((item) => item.id === result.segmentId);
    const preview = segment
      ? `${segment.id}: ${segment.text.slice(0, 56)}${segment.text.length > 56 ? '…' : ''}`
      : result.segmentId;
    if (result.status === 'error') {
      console.error(`  ✗ ${preview} — ${result.error}`);
    } else {
      const mark = result.status === 'generated' ? '+' : '=';
      console.log(
        `  ${mark} ${result.status.padEnd(9)} ${(result.duration ?? 0).toFixed(2)}s  ${result.audioPath}  ${preview}`,
      );
    }
  }

  const generated = outcome.results.filter((result) => result.status === 'generated').length;
  const cached = outcome.results.filter((result) => result.status === 'cached').length;
  const errors = outcome.results.filter((result) => result.status === 'error').length;

  if (outcome.results.length === 0) {
    console.log('All segments up to date — nothing to generate.');
  } else {
    console.log(
      `Done: ${generated} generated, ${cached} cached, ${errors} failed · ${outcome.dirtyIds.length} still dirty.`,
    );
  }
  if (errors > 0) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
