import type { Project, Segment, VisualClip } from './types';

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

export type TimelineClip = {
  clip: VisualClip;
  index: number;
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
  clips: TimelineClip[];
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
 * Speech durations drive the narration track; visual clips sit on absolute
 * seconds independently. Start/end frames are derived from cumulative seconds
 * so per-segment rounding never accumulates drift: each boundary is rounded
 * once. Segments without generated audio take zero frames and do not advance
 * the cursor; downstream narration therefore shifts automatically whenever a
 * duration changes.
 *
 * The overall composition is as long as the longest of narration or visuals.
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

  let maxEndSeconds = cursorSeconds;
  const clips = (project.clips ?? []).map((clip, index): TimelineClip => {
    const startSeconds = Number.isFinite(clip.start) && clip.start > 0 ? clip.start : 0;
    const durationSeconds =
      Number.isFinite(clip.duration) && clip.duration > 0 ? clip.duration : 0;
    const endSeconds = startSeconds + durationSeconds;
    const startFrame = Math.max(0, Math.round(startSeconds * fps));
    const endFrame =
      durationSeconds > 0
        ? Math.max(startFrame + 1, Math.round(endSeconds * fps))
        : startFrame;

    if (endSeconds > maxEndSeconds) maxEndSeconds = endSeconds;

    return {
      clip,
      index,
      startFrame,
      endFrame,
      durationInFrames: endFrame - startFrame,
      startSeconds,
      endSeconds,
    };
  });

  return {
    fps,
    totalFrames: Math.max(1, Math.round(maxEndSeconds * fps)),
    totalSeconds: maxEndSeconds,
    segments,
    clips,
  };
}

export function audibleSegments(timeline: Timeline): TimelineSegment[] {
  return timeline.segments.filter((entry) => entry.hasAudio && entry.durationInFrames > 0);
}

/** Render order for the composition: base track first, then overlays. */
export function sortedTimelineClips(timeline: Timeline): TimelineClip[] {
  return [...timeline.clips].sort(
    (a, b) =>
      a.clip.track - b.clip.track ||
      a.startSeconds - b.startSeconds ||
      a.index - b.index,
  );
}
