import type { Project, Segment } from './types';

export type TimelineSegment = {
  segment: Segment;
  index: number; // original index in project.segments
  hasAudio: boolean;
  startFrame: number;
  endFrame: number; // exclusive
  durationInFrames: number;
  startSeconds: number;
  endSeconds: number;
};

export type Timeline = {
  fps: number;
  totalFrames: number;
  totalSeconds: number;
  segments: TimelineSegment[];
};

function hasUsableAudio(segment: Segment): boolean {
  return (
    typeof segment.audioPath === 'string' &&
    segment.audioPath.length > 0 &&
    typeof segment.duration === 'number' &&
    Number.isFinite(segment.duration) &&
    segment.duration > 0
  );
}

/**
 * Speech durations drive the timeline.
 *
 * Start/end frames are derived from cumulative seconds so per-segment rounding
 * never accumulates drift: each boundary is rounded once. Segments without
 * generated audio take zero frames and do not advance the cursor; downstream
 * segments therefore shift automatically whenever a duration changes.
 */
export function buildTimeline(project: Project): Timeline {
  const fps = project.fps > 0 ? project.fps : 30;
  let cursorSeconds = 0;

  const segments = project.segments.map((segment, index): TimelineSegment => {
    if (!hasUsableAudio(segment)) {
      const boundary = Math.round(cursorSeconds * fps);
      return {
        segment,
        index,
        hasAudio: false,
        startFrame: boundary,
        endFrame: boundary,
        durationInFrames: 0,
        startSeconds: cursorSeconds,
        endSeconds: cursorSeconds,
      };
    }

    const duration = segment.duration as number;
    const startSeconds = cursorSeconds;
    const endSeconds = startSeconds + duration;
    const startFrame = Math.round(startSeconds * fps);
    const endFrame = Math.round(endSeconds * fps);
    cursorSeconds = endSeconds;

    return {
      segment,
      index,
      hasAudio: true,
      startFrame,
      endFrame,
      durationInFrames: endFrame - startFrame,
      startSeconds,
      endSeconds,
    };
  });

  return {
    fps,
    totalFrames: Math.max(1, Math.round(cursorSeconds * fps)),
    totalSeconds: cursorSeconds,
    segments,
  };
}

export function audibleSegments(timeline: Timeline): TimelineSegment[] {
  return timeline.segments.filter((entry) => entry.hasAudio && entry.durationInFrames > 0);
}
