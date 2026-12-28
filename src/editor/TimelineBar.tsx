import type { FC } from 'react';
import { formatSeconds } from '../shared/format';
import { audibleSegments, type Timeline } from '../shared/timeline';

export type TimelineBarProps = {
  timeline: Timeline;
  dirtyIds: ReadonlySet<string>;
};

export const TimelineBar: FC<TimelineBarProps> = ({ timeline, dirtyIds }) => {
  const entries = audibleSegments(timeline);

  if (entries.length === 0) {
    return (
      <div className="timeline-empty">
        Timeline is empty — generate speech for at least one segment.
      </div>
    );
  }

  return (
    <div className="timeline" aria-label="Timeline overview">
      <div className="timeline-track">
        {entries.map((entry) => {
          const dirty = dirtyIds.has(entry.segment.id);
          const width = (entry.durationInFrames / timeline.totalFrames) * 100;
          const tooltip =
            `#${entry.index + 1} · ${formatSeconds(entry.startSeconds)} → ${formatSeconds(entry.endSeconds)} ` +
            `· ${entry.durationInFrames} frames` +
            (dirty ? ' · audio stale (regenerate)' : '');
          return (
            <div
              key={entry.segment.id}
              className={`timeline-block${dirty ? ' is-dirty' : ''}${entry.index % 2 === 1 ? ' is-alt' : ''}`}
              style={{ width: `${width}%` }}
              title={tooltip}
            >
              <span className="timeline-index">{String(entry.index + 1).padStart(2, '0')}</span>
              <span className="timeline-duration">{formatSeconds(entry.endSeconds - entry.startSeconds, 1)}</span>
              {dirty && <span className="timeline-stale">stale</span>}
            </div>
          );
        })}
      </div>
      <div className="timeline-ticks">
        <span>0s</span>
        <span>{formatSeconds(timeline.totalSeconds)}</span>
      </div>
    </div>
  );
};
