import { describe, expect, it } from 'vitest';
import { audibleSegments, buildTimeline, sortedTimelineClips } from '../src/shared/timeline';
import type { Project } from '../src/shared/types';

function projectWithDurations(durations: Array<number | undefined>, fps = 30): Project {
  return {
    id: 'p',
    title: 'P',
    fps,
    clips: [],
    segments: durations.map((duration, index) => ({
      id: `seg-${index + 1}`,
      text: `Segment ${index + 1}`,
      audioPath: duration !== undefined ? `audio/seg-${index + 1}.mp3` : undefined,
      duration,
    })),
  };
}

describe('buildTimeline', () => {
  it('places segments in order using audio durations and fps', () => {
    const timeline = buildTimeline(projectWithDurations([2, 1.5, 0.75]));
    expect(timeline.totalSeconds).toBeCloseTo(4.25, 6);
    expect(timeline.totalFrames).toBe(128);
    expect(timeline.segments.map((entry) => entry.startFrame)).toEqual([0, 60, 105]);
    expect(timeline.segments.map((entry) => entry.endFrame)).toEqual([60, 105, 128]);
    expect(timeline.segments.map((entry) => entry.durationInFrames)).toEqual([60, 45, 23]);
    expect(timeline.segments.map((entry) => entry.startSeconds)).toEqual([0, 2, 3.5]);
  });

  it('rounds cumulative boundaries instead of accumulating per-segment drift', () => {
    // Each 0.04s segment is 1.2 frames at 30fps. Rounding each segment alone
    // would give 1 + 1 + 1 = 3 frames; cumulative boundaries give 1 + 1 + 2 = 4.
    const timeline = buildTimeline(projectWithDurations([0.04, 0.04, 0.04], 30));
    expect(timeline.segments.map((entry) => entry.durationInFrames)).toEqual([1, 1, 2]);
    expect(timeline.totalFrames).toBe(4);
  });

  it('skips segments without audio and does not advance the cursor', () => {
    const timeline = buildTimeline(projectWithDurations([1, undefined, 2]));
    expect(timeline.segments[1].hasAudio).toBe(false);
    expect(timeline.segments[1].startFrame).toBe(30);
    expect(timeline.segments[1].durationInFrames).toBe(0);
    expect(timeline.segments[2].startFrame).toBe(30);
    expect(timeline.segments[2].endFrame).toBe(90);
    expect(audibleSegments(timeline).map((entry) => entry.segment.id)).toEqual(['seg-1', 'seg-3']);
  });

  it('shifts downstream segments when one duration changes', () => {
    const before = buildTimeline(projectWithDurations([2, 3, 1]));
    const after = buildTimeline(projectWithDurations([2, 4.5, 1]));

    expect(after.segments[0].startFrame).toBe(before.segments[0].startFrame);
    expect(after.segments[1].startFrame).toBe(before.segments[1].startFrame);
    expect(after.segments[2].startFrame).toBe(before.segments[2].startFrame + 45);
    expect(after.totalFrames).toBe(before.totalFrames + 45);
  });

  it('recalculates frame counts when fps changes', () => {
    const project = projectWithDurations([2, 1], 24);
    const timeline = buildTimeline(project);
    expect(timeline.segments.map((entry) => entry.durationInFrames)).toEqual([48, 24]);
    expect(timeline.totalFrames).toBe(72);
  });

  it('returns a single-frame empty timeline for a project without audio', () => {
    const timeline = buildTimeline(projectWithDurations([undefined, undefined]));
    expect(timeline.totalSeconds).toBe(0);
    expect(timeline.totalFrames).toBe(1);
    expect(audibleSegments(timeline)).toEqual([]);
  });

  it('extends the timeline for independent visual clips and sorts render order', () => {
    const project = projectWithDurations([2]);
    project.clips = [
      {
        id: 'overlay',
        kind: 'image',
        name: 'Overlay',
        src: 'media/overlay.png',
        start: 0.5,
        duration: 2.5,
        track: 1,
        fit: 'cover',
      },
      {
        id: 'base',
        kind: 'video',
        name: 'Base',
        src: 'media/base.mp4',
        start: 1,
        duration: 2,
        sourceStart: 0.5,
        track: 0,
        fit: 'contain',
        muted: true,
        volume: 1,
      },
    ];

    const timeline = buildTimeline(project);
    expect(timeline.totalSeconds).toBeCloseTo(3, 6);
    expect(timeline.totalFrames).toBe(90);
    expect(timeline.clips.find((entry) => entry.clip.id === 'overlay')).toMatchObject({
      startFrame: 15,
      endFrame: 90,
      durationInFrames: 75,
    });
    expect(timeline.clips.find((entry) => entry.clip.id === 'base')).toMatchObject({
      startFrame: 30,
      endFrame: 90,
      durationInFrames: 60,
    });
    // V1 renders before V2 regardless of their start times.
    expect(sortedTimelineClips(timeline).map((entry) => entry.clip.id)).toEqual([
      'base',
      'overlay',
    ]);
  });
});
