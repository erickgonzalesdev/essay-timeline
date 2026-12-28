import { Player, type PlayerRef } from '@remotion/player';
import { useEffect, useState, type FC, type RefObject } from 'react';
import { EssayVideo } from '../remotion/EssayVideo';
import { formatClock, formatSeconds } from '../shared/format';
import { audibleSegments, type Timeline } from '../shared/timeline';
import type { Project } from '../shared/types';

export type PreviewPanelProps = {
  project: Project;
  timeline: Timeline;
  currentFrame: number;
  onFrameChange: (frame: number) => void;
  playerRef: RefObject<PlayerRef | null>;
};

export const PreviewPanel: FC<PreviewPanelProps> = ({
  project,
  timeline,
  currentFrame,
  onFrameChange,
  playerRef,
}) => {
  const [playing, setPlaying] = useState(false);
  const missingCount = timeline.segments.length - audibleSegments(timeline).length;
  const maxFrame = Math.max(0, timeline.totalFrames - 1);
  const frame = Math.min(Math.max(0, currentFrame), maxFrame);
  const currentSeconds = frame / timeline.fps;

  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;

    const handleFrame = (event: { detail: { frame: number } }) => {
      onFrameChange(event.detail.frame);
    };
    const handlePlay = () => setPlaying(true);
    const handlePause = () => setPlaying(false);

    player.addEventListener('frameupdate', handleFrame);
    player.addEventListener('play', handlePlay);
    player.addEventListener('pause', handlePause);
    player.addEventListener('ended', handlePause);

    return () => {
      player.removeEventListener('frameupdate', handleFrame);
      player.removeEventListener('play', handlePlay);
      player.removeEventListener('pause', handlePause);
      player.removeEventListener('ended', handlePause);
    };
  }, [onFrameChange, playerRef]);

  const seek = (targetFrame: number) => {
    const next = Math.max(0, Math.min(maxFrame, Math.round(targetFrame)));
    playerRef.current?.seekTo(next);
    onFrameChange(next);
  };

  const togglePlay = () => {
    const player = playerRef.current;
    if (!player) return;
    if (player.isPlaying()) {
      player.pause();
      return;
    }
    if (player.getCurrentFrame() >= maxFrame) seek(0);
    player.play();
  };

  const skipSeconds = (delta: number) => seek(frame + Math.round(delta * timeline.fps));

  return (
    <div className="preview-panel">
      <div className="preview-header">
        <div className="preview-title">
          <span className="eyebrow">Program monitor</span>
          <span className="meta">
            {formatClock(timeline.totalSeconds)} · {formatSeconds(timeline.totalSeconds)} ·{' '}
            {timeline.totalFrames} frames @ {timeline.fps}fps
          </span>
        </div>
      </div>

      <div className="player-frame">
        <Player
          ref={playerRef}
          component={EssayVideo}
          inputProps={{ project }}
          durationInFrames={timeline.totalFrames}
          fps={timeline.fps}
          compositionWidth={1920}
          compositionHeight={1080}
          acknowledgeRemotionLicense
          controls={false}
          style={{ width: '100%', aspectRatio: '16 / 9' }}
        />
      </div>

      <div className="preview-transport" aria-label="Playback controls">
        <div className="transport-buttons">
          <button
            type="button"
            className="icon-button"
            title="Go to start"
            aria-label="Go to start"
            onClick={() => seek(0)}
          >
            ⏮
          </button>
          <button
            type="button"
            className="icon-button"
            title="Back 1 second"
            aria-label="Back 1 second"
            onClick={() => skipSeconds(-1)}
          >
            −1s
          </button>
          <button
            type="button"
            className="primary transport-play"
            title="Play / pause (Space)"
            aria-label={playing ? 'Pause preview' : 'Play preview'}
            onClick={togglePlay}
          >
            {playing ? '❚❚ Pause' : '▶ Play'}
          </button>
          <button
            type="button"
            className="icon-button"
            title="Forward 1 second"
            aria-label="Forward 1 second"
            onClick={() => skipSeconds(1)}
          >
            +1s
          </button>
          <button
            type="button"
            className="icon-button"
            title="Go to end"
            aria-label="Go to end"
            onClick={() => seek(maxFrame)}
          >
            ⏭
          </button>
        </div>
        <div className="transport-time">
          <strong>{formatClock(currentSeconds)}</strong>
          <span>
            / {formatClock(timeline.totalSeconds)} · frame {frame}/{maxFrame}
          </span>
        </div>
      </div>

      {missingCount > 0 && (
        <p className="preview-note">
          {missingCount} segment{missingCount === 1 ? '' : 's'} have no generated speech and are not
          on the narration track yet. Generate speech to place them.
        </p>
      )}

      <div className="preview-help">
        <p>
          Visual clips sit on their own tracks at absolute times; narration is laid out in sequence
          from each segment&apos;s generated audio duration.
        </p>
        <p>
          Edit a segment and regenerate it — only that audio changes, and downstream speech shifts
          automatically. Press <kbd>Space</kbd> to play or pause.
        </p>
      </div>
    </div>
  );
};
