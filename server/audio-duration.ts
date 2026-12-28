import { readFile } from 'node:fs/promises';

// MPEG audio frame tables (Layer III only — what Edge TTS emits).
const BITRATES_KBPS_MPEG1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] as const;
const BITRATES_KBPS_MPEG2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] as const;
const SAMPLE_RATES_MPEG1 = [44_100, 48_000, 32_000] as const;
const SAMPLE_RATES_MPEG2 = [22_050, 24_000, 16_000] as const;
const SAMPLE_RATES_MPEG25 = [11_025, 12_000, 8_000] as const;

function parseMp3Duration(buffer: Buffer): number {
  let offset = 0;

  // Skip ID3v2 tag if present.
  if (buffer.length >= 10 && buffer.toString('ascii', 0, 3) === 'ID3') {
    const flags = buffer[5];
    const size =
      ((buffer[6] & 0x7f) << 21) |
      ((buffer[7] & 0x7f) << 14) |
      ((buffer[8] & 0x7f) << 7) |
      (buffer[9] & 0x7f);
    offset = 10 + size + (flags & 0x10 ? 10 : 0);
  }

  let seconds = 0;
  let frames = 0;

  while (offset + 4 <= buffer.length) {
    // ID3v1 tag at the end of the file.
    if (buffer[offset] === 0x54 && buffer[offset + 1] === 0x41 && buffer[offset + 2] === 0x47) break;
    if (buffer.subarray(offset).every((byte) => byte === 0)) break;

    const header = buffer.readUInt32BE(offset);
    if (header >>> 21 !== 0x7ff) {
      throw new Error(`Invalid MP3 frame header at byte ${offset}`);
    }

    const versionBits = (header >>> 19) & 0x03;
    const layerBits = (header >>> 17) & 0x03;
    const bitrateIndex = (header >>> 12) & 0x0f;
    const sampleRateIndex = (header >>> 10) & 0x03;
    const padding = (header >>> 9) & 0x01;

    if (versionBits === 1) throw new Error(`Reserved MPEG version at byte ${offset}`);
    if (layerBits !== 1) throw new Error(`Unsupported MPEG layer at byte ${offset} (expected Layer III)`);
    if (bitrateIndex === 0 || bitrateIndex === 15) {
      throw new Error(`Unsupported MP3 bitrate index at byte ${offset}`);
    }
    if (sampleRateIndex === 3) throw new Error(`Unsupported MP3 sample rate index at byte ${offset}`);

    const isMpeg1 = versionBits === 3;
    const bitrateKbps = isMpeg1 ? BITRATES_KBPS_MPEG1[bitrateIndex] : BITRATES_KBPS_MPEG2[bitrateIndex];
    const sampleRates = isMpeg1
      ? SAMPLE_RATES_MPEG1
      : versionBits === 2
        ? SAMPLE_RATES_MPEG2
        : SAMPLE_RATES_MPEG25;
    const sampleRate = sampleRates[sampleRateIndex];
    const bitrate = bitrateKbps * 1000;
    const samplesPerFrame = isMpeg1 ? 1152 : 576;
    const frameLength = Math.floor(((isMpeg1 ? 144 : 72) * bitrate) / sampleRate) + padding;

    if (frameLength < 4 || offset + frameLength > buffer.length) {
      throw new Error(`Truncated MP3 frame at byte ${offset}`);
    }

    seconds += samplesPerFrame / sampleRate;
    frames += 1;
    offset += frameLength;
  }

  if (frames === 0) throw new Error('No MP3 frames found');
  return seconds;
}

function parseWavDuration(buffer: Buffer): number {
  if (
    buffer.length < 12 ||
    buffer.toString('ascii', 0, 4) !== 'RIFF' ||
    buffer.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new Error('Invalid WAV header');
  }

  let offset = 12;
  let byteRate = 0;
  let dataSize: number | null = null;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;

    if (chunkId === 'fmt ') {
      if (chunkSize < 16 || dataStart + 16 > buffer.length) throw new Error('Invalid WAV fmt chunk');
      const blockAlign = buffer.readUInt16LE(dataStart + 12);
      const sampleRate = buffer.readUInt32LE(dataStart + 4);
      byteRate = buffer.readUInt32LE(dataStart + 8) || sampleRate * blockAlign;
      if (byteRate === 0) throw new Error('Invalid WAV byte rate');
    } else if (chunkId === 'data') {
      dataSize = Math.min(chunkSize, buffer.length - dataStart);
      break;
    }

    offset = dataStart + chunkSize + (chunkSize % 2);
  }

  if (byteRate === 0 || dataSize === null) throw new Error('WAV file is missing fmt or data chunk');
  return dataSize / byteRate;
}

/** Measure duration in seconds from raw audio bytes (MP3 or WAV). */
export function measureAudioDuration(buffer: Buffer): number {
  if (buffer.length === 0) throw new Error('Audio buffer is empty');

  let duration: number;
  const isWav =
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WAVE';
  const looksLikeMp3 =
    buffer.length >= 4 &&
    (buffer.toString('ascii', 0, 3) === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0));

  if (isWav) duration = parseWavDuration(buffer);
  else if (looksLikeMp3) duration = parseMp3Duration(buffer);
  else throw new Error('Unrecognized audio format (expected MP3 or WAV)');

  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error('Could not determine a positive audio duration');
  }
  return duration;
}

export async function measureAudioFile(filePath: string): Promise<number> {
  return measureAudioDuration(await readFile(filePath));
}
