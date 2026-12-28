import { describe, expect, it } from 'vitest';
import { measureAudioDuration } from '../server/audio-duration';
import { makeWavBuffer } from './helpers';

function makeMp3Frames(count: number): Buffer {
  // MPEG2 Layer III, 48 kbps, mono: frame header 0xFF 0xF3 0x64 0xC4.
  // At 24 kHz the frame length is 72 * 48000 / 24000 = 144 bytes and each
  // frame carries 576 samples (0.024 s).
  const frameLength = 144;
  const buffer = Buffer.alloc(count * frameLength);
  for (let i = 0; i < count; i += 1) {
    const offset = i * frameLength;
    buffer[offset] = 0xff;
    buffer[offset + 1] = 0xf3;
    buffer[offset + 2] = 0x64;
    buffer[offset + 3] = 0xc4;
  }
  return buffer;
}

describe('measureAudioDuration', () => {
  it('measures WAV duration from the data chunk and byte rate', () => {
    expect(measureAudioDuration(makeWavBuffer(1.5))).toBeCloseTo(1.5, 6);
    expect(measureAudioDuration(makeWavBuffer(0.25))).toBeCloseTo(0.25, 6);
  });

  it('measures MP3 duration by walking frames', () => {
    const buffer = makeMp3Frames(100);
    expect(measureAudioDuration(buffer)).toBeCloseTo(2.4, 6);
  });

  it('skips an ID3v2 tag and a trailing ID3v1 tag', () => {
    const id3Size = 16;
    const id3 = Buffer.alloc(10 + id3Size);
    id3.write('ID3', 0, 'ascii');
    id3[3] = 4;
    id3[9] = id3Size;
    const id3v1 = Buffer.alloc(128);
    id3v1.write('TAG', 0, 'ascii');
    const mp3 = Buffer.concat([id3, makeMp3Frames(50), id3v1]);
    expect(measureAudioDuration(mp3)).toBeCloseTo(1.2, 6);
  });

  it('rejects empty, unrecognized and truncated audio', () => {
    expect(() => measureAudioDuration(Buffer.alloc(0))).toThrow(/empty/i);
    expect(() => measureAudioDuration(Buffer.from('not audio at all'))).toThrow(/Unrecognized/);
    const truncated = makeMp3Frames(2).subarray(0, 200);
    expect(() => measureAudioDuration(truncated)).toThrow(/Truncated/);
  });
});
