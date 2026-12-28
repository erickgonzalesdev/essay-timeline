import { Player } from '@remotion/player';
import { useMemo, type FC } from 'react';
import { EssayVideo } from '../remotion/EssayVideo';
import { formatClock, formatSeconds } from '../shared/format';
import { audibleSegments, buildTimeline } from '../shared/timeline';
import type { Project } from '../shared/types';
import { TimelineBar } from './TimelineBar';

export type PreviewPanelProps = {
  project: Project;
  dirtyIds: ReadonlySet<string>;
};

export const PreviewPanel: FC<PreviewPanelProps> = ({ project, dirtyIds }) => {
  const timeline = useMemo(() => buildTimeline(project), [project]);
  const missingCount = timeline.segments.length - audibleSegments(timeline).length;

  return (
    <div className="preview-panel">
      <div className="preview-header">
        <span className="eyebrow">Live preview</span>
        <span className="meta">
          {formatClock(timeline.totalSeconds)} · {formatSeconds(timeline.totalSeconds)} ·{' '}
          {timeline.totalFrames} frames @ {project.fps}fps
        </span>
      </div>

      <div className="player-frame">
        <Player
          component={EssayVideo}
          inputProps={{ project }}
          durationInFrames={timeline.totalFrames}
          fps={project.fps}
          compositionWidth={1920}
          compositionHeight={1080}
          controls
          style={{ width: '100%', aspectRatio: '16 / 9' }}
        />
      </div>

      <TimelineBar timeline={timeline} dirtyIds={dirtyIds} />

      {missingCount > 0 && (
        <p className="preview-note">
          {missingCount} segment{missingCount === 1 ? '' : 's'} have no speech yet and are not on the
          timeline. Generate speech to place them.
        </p>
      )}

      <div className="preview-help">
        <p>
          The timeline is driven by generated audio durations. Edit a segment, regenerate it, and
          everything downstream shifts automatically.
        </p>
        <p>
          Add your own footage and images in <code>src/remotion/VisualSlot.tsx</code>. Audio files
          are cached in <code>public/audio/</code> by a hash of text + voice.
        </p>
        <p>
          Studio: <code>pnpm studio</code> · Render: <code>pnpm render</code>
        </p>
      </div>
    </div>
  );
};
