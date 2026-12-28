import type { CSSProperties, FC } from 'react';
import { AbsoluteFill, Audio, Img, OffthreadVideo, Sequence, staticFile } from 'remotion';
import { audibleSegments, buildTimeline, sortedTimelineClips } from '../shared/timeline';
import type { Project, VisualClip } from '../shared/types';

export type EssayVideoProps = {
  project: Project;
};

const clipStyle = (clip: VisualClip): CSSProperties => ({
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  objectFit: clip.fit,
  backgroundColor: '#000',
});

const VisualClipLayer: FC<{ clip: VisualClip; fps: number }> = ({ clip, fps }) => {
  if (clip.kind === 'image') {
    return <Img src={staticFile(clip.src)} style={clipStyle(clip)} />;
  }

  const trimBefore = Math.round((clip.sourceStart ?? 0) * fps);
  const muted = clip.muted !== false;
  return (
    <OffthreadVideo
      src={staticFile(clip.src)}
      muted={muted}
      volume={muted ? 0 : (clip.volume ?? 1)}
      trimBefore={trimBefore > 0 ? trimBefore : undefined}
      style={clipStyle(clip)}
    />
  );
};

/**
 * Timeline composition:
 *  - Visual footage/images are independent clips placed at absolute timeline
 *    positions; V1 renders first and V2 overlays on top.
 *  - Generated narration is sequential, driven by each segment's audio
 *    duration, and layered as <Audio> at the cumulative start frames.
 */
export const EssayVideo: FC<EssayVideoProps> = ({ project }) => {
  const timeline = buildTimeline(project);
  const segments = audibleSegments(timeline);
  const clips = sortedTimelineClips(timeline);

  return (
    <AbsoluteFill style={{ backgroundColor: '#000' }}>
      {clips.map((entry) => (
        <Sequence
          key={entry.clip.id}
          name={`${entry.clip.track === 1 ? 'V2' : 'V1'} · ${entry.clip.name}`}
          from={entry.startFrame}
          durationInFrames={entry.durationInFrames}
        >
          <VisualClipLayer clip={entry.clip} fps={timeline.fps} />
        </Sequence>
      ))}

      {segments.map((entry) => (
        <Sequence
          key={entry.segment.id}
          name={`Narration ${entry.index + 1} · ${entry.segment.id}`}
          from={entry.startFrame}
          durationInFrames={entry.durationInFrames}
        >
          {entry.segment.audioPath ? (
            <Audio src={staticFile(entry.segment.audioPath)} />
          ) : null}
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
