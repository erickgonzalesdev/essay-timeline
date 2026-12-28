import type { FC } from 'react';
import { AbsoluteFill, Audio, Sequence, staticFile } from 'remotion';
import { audibleSegments, buildTimeline } from '../shared/timeline';
import type { Project } from '../shared/types';
import { VisualSlot } from './VisualSlot';

export type EssayVideoProps = {
  project: Project;
};

/**
 * One <Sequence> per generated segment, in order. Each sequence lasts exactly
 * as long as the segment's speech audio (duration × fps), and starts at the
 * cumulative frame offset of all preceding segments.
 */
export const EssayVideo: FC<EssayVideoProps> = ({ project }) => {
  const timeline = buildTimeline(project);
  const segments = audibleSegments(timeline);

  if (segments.length === 0) {
    return (
      <AbsoluteFill
        style={{
          backgroundColor: '#0d1014',
          color: '#8f9aa8',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          fontSize: 32,
        }}
      >
        Generate speech for at least one segment to populate the timeline.
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill style={{ backgroundColor: '#05070a' }}>
      {segments.map((entry) => (
        <Sequence
          key={entry.segment.id}
          name={`Segment ${entry.index + 1} · ${entry.segment.id}`}
          from={entry.startFrame}
          durationInFrames={entry.durationInFrames}
        >
          {entry.segment.audioPath ? (
            <Audio src={staticFile(entry.segment.audioPath)} />
          ) : null}

          {/* Visuals live inside the segment's speech sequence so they stay in sync with the audio. */}
          <VisualSlot segment={entry.segment} index={entry.index} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
