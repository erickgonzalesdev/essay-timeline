import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent as ReactDragEvent,
  type FC,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { formatClock, formatSeconds } from '../shared/format';
import type { Timeline as TimelineModel } from '../shared/timeline';
import type { VisualClip } from '../shared/types';
import { MIN_CLIP_DURATION, type ClipPatch, type Selection } from './types';

const MAX_CLIP_SECONDS = 86_400;
const MIN_PIXELS_PER_SECOND = 12;
const MAX_PIXELS_PER_SECOND = 240;
const DEFAULT_PIXELS_PER_SECOND = 48;
const MIN_CLIP_PIXEL_WIDTH = 24;

type DragMode = 'move' | 'trim-start' | 'trim-end';

type RenderedClip = {
  clip: VisualClip;
  left: number;
  width: number;
  duration: number;
  selected: boolean;
};

export type TimelineProps = {
  timeline: TimelineModel;
  selection: Selection | null;
  currentFrame: number;
  dirtyIds: ReadonlySet<string>;
  locked: boolean;
  uploadTrack: number;
  onUploadTrackChange: (track: number) => void;
  onSelect: (selection: Selection) => void;
  onSeek: (frame: number) => void;
  onUpdateClip: (id: string, patch: ClipPatch) => Promise<void>;
  onUploadFiles: (
    files: File[],
    options?: { startSeconds?: number; track?: number },
  ) => Promise<void>;
};

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

function roundSeconds(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function snapToCandidates(value: number, candidates: number[], threshold: number): number {
  let best = value;
  let bestDistance = threshold + 1;
  for (const candidate of candidates) {
    const distance = Math.abs(candidate - value);
    if (distance <= threshold && distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return roundSeconds(best);
}

function snapMove(
  start: number,
  duration: number,
  candidates: number[],
  threshold: number,
): number {
  let bestShift = 0;
  let bestDistance = threshold + 1;
  for (const candidate of candidates) {
    const startShift = candidate - start;
    const startDistance = Math.abs(startShift);
    if (startDistance <= threshold && startDistance < bestDistance) {
      bestDistance = startDistance;
      bestShift = startShift;
    }
    const endShift = candidate - (start + duration);
    const endDistance = Math.abs(endShift);
    if (endDistance <= threshold && endDistance < bestDistance) {
      bestDistance = endDistance;
      bestShift = endShift;
    }
  }
  return roundSeconds(start + bestShift);
}

function pickTickStep(pixelsPerSecond: number, totalSeconds: number): number {
  const steps = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
  const minByPixels = 56 / pixelsPerSecond;
  const minByDensity = totalSeconds > 0 ? totalSeconds / 240 : 0;
  const minStep = Math.max(minByPixels, minByDensity);
  for (const step of steps) {
    if (step >= minStep) return step;
  }
  return 3600;
}

function rulerLabel(seconds: number, tickStep: number): string {
  if (tickStep >= 1) return formatClock(seconds);
  return `${seconds.toFixed(tickStep < 0.5 ? 2 : 1)}s`;
}

export const Timeline: FC<TimelineProps> = ({
  timeline,
  selection,
  currentFrame,
  dirtyIds,
  locked,
  uploadTrack,
  onUploadTrackChange,
  onSelect,
  onSeek,
  onUpdateClip,
  onUploadFiles,
}) => {
  const [pixelsPerSecond, setPixelsPerSecond] = useState(DEFAULT_PIXELS_PER_SECOND);
  const [viewportWidth, setViewportWidth] = useState(900);
  const [dragOverride, setDragOverride] = useState<{ id: string; patch: ClipPatch } | null>(null);
  const [dropTrack, setDropTrack] = useState<number | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pointerCleanupRef = useRef<(() => void) | null>(null);

  const fps = timeline.fps;
  const totalSeconds = timeline.totalSeconds;
  const currentSeconds = currentFrame / fps;
  const maxFrame = Math.max(0, timeline.totalFrames - 1);
  const contentWidth = Math.max(
    viewportWidth,
    Math.ceil(totalSeconds * pixelsPerSecond) + 140,
  );

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => setViewportWidth(Math.max(300, element.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(
    () => () => {
      pointerCleanupRef.current?.();
    },
    [],
  );

  const tickStep = pickTickStep(pixelsPerSecond, totalSeconds);
  const tickCount = Math.min(400, Math.floor(totalSeconds / tickStep) + 1);
  const ticks = Array.from({ length: tickCount }, (_, index) => roundSeconds(index * tickStep));
  const gridStep = pixelsPerSecond >= 28 ? 1 : pixelsPerSecond >= 14 ? 2 : 5;

  const renderedClips = useMemo<RenderedClip[]>(() => {
    return timeline.clips.map((entry) => {
      const merged =
        dragOverride && dragOverride.id === entry.clip.id
          ? { ...entry.clip, ...dragOverride.patch }
          : entry.clip;
      const start =
        Number.isFinite(merged.start) && merged.start >= 0 ? merged.start : 0;
      const duration =
        Number.isFinite(merged.duration) && merged.duration > 0 ? merged.duration : 0;
      return {
        clip: merged,
        left: start * pixelsPerSecond,
        width: Math.max(MIN_CLIP_PIXEL_WIDTH, duration * pixelsPerSecond),
        duration,
        selected: selection?.type === 'clip' && selection.id === merged.id,
      };
    });
  }, [dragOverride, pixelsPerSecond, selection, timeline.clips]);

  function seekFromClientX(clientX: number) {
    const content = contentRef.current;
    if (!content) return;
    const rect = content.getBoundingClientRect();
    const seconds = clamp((clientX - rect.left) / pixelsPerSecond, 0, totalSeconds);
    const frame = clamp(Math.round(seconds * fps), 0, maxFrame);
    onSeek(frame);
  }

  function installPointerSession(
    onMove: (event: PointerEvent) => void,
    onUp: (event: PointerEvent) => void,
  ): () => void {
    pointerCleanupRef.current?.();

    function cleanup() {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancel);
      if (pointerCleanupRef.current === cleanup) pointerCleanupRef.current = null;
    }
    function handleMove(event: PointerEvent) {
      onMove(event);
    }
    function handleUp(event: PointerEvent) {
      cleanup();
      onUp(event);
    }
    function handleCancel() {
      cleanup();
      setDragOverride(null);
    }

    pointerCleanupRef.current = cleanup;
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
    return cleanup;
  }

  function beginScrub(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    seekFromClientX(event.clientX);
    installPointerSession(
      (moveEvent) => seekFromClientX(moveEvent.clientX),
      () => undefined,
    );
  }

  function collectSnapPoints(clip: VisualClip): number[] {
    const points = [0, currentSeconds, totalSeconds];
    for (const entry of timeline.segments) {
      if (entry.hasAudio) points.push(entry.startSeconds, entry.endSeconds);
    }
    for (const entry of timeline.clips) {
      if (entry.clip.id !== clip.id) points.push(entry.startSeconds, entry.endSeconds);
    }
    return points;
  }

  function beginDrag(event: ReactPointerEvent<HTMLElement>, clip: VisualClip, mode: DragMode) {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    onSelect({ type: 'clip', id: clip.id });

    if (locked) {
      if (mode === 'move') onSeek(clamp(Math.round(clip.start * fps), 0, maxFrame));
      return;
    }

    const origin = {
      id: clip.id,
      kind: clip.kind,
      start: clip.start,
      duration: clip.duration,
      sourceStart: clip.sourceStart ?? 0,
    };
    const candidates = collectSnapPoints(clip);
    const threshold = 8 / pixelsPerSecond;
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    let lastPatch: ClipPatch = {};

    function computePatch(dx: number): ClipPatch {
      if (mode === 'move') {
        const rawStart = clamp(origin.start + dx, 0, MAX_CLIP_SECONDS);
        const start = clamp(
          snapMove(rawStart, origin.duration, candidates, threshold),
          0,
          MAX_CLIP_SECONDS,
        );
        return { start: roundSeconds(start) };
      }

      if (mode === 'trim-start') {
        const sourceFloor =
          origin.kind === 'video' ? -origin.sourceStart : -origin.start;
        const durationFloor = -(MAX_CLIP_SECONDS - origin.duration);
        const minDelta = Math.max(sourceFloor, durationFloor);
        const maxDelta = origin.duration - MIN_CLIP_DURATION;
        let delta = clamp(dx, minDelta, maxDelta);
        const snappedStart = snapToCandidates(origin.start + delta, candidates, threshold);
        delta = clamp(snappedStart - origin.start, minDelta, maxDelta);
        const start = roundSeconds(origin.start + delta);
        const duration = clamp(
          roundSeconds(origin.duration - delta),
          MIN_CLIP_DURATION,
          MAX_CLIP_SECONDS,
        );
        const patch: ClipPatch = { start, duration };
        if (origin.kind === 'video') {
          patch.sourceStart = roundSeconds(Math.max(0, origin.sourceStart + delta));
        }
        return patch;
      }

      const minDelta = MIN_CLIP_DURATION - origin.duration;
      const maxDelta = MAX_CLIP_SECONDS - origin.duration;
      let delta = clamp(dx, minDelta, maxDelta);
      const snappedEnd = snapToCandidates(
        origin.start + origin.duration + delta,
        candidates,
        threshold,
      );
      delta = clamp(snappedEnd - origin.start - origin.duration, minDelta, maxDelta);
      return {
        duration: clamp(
          roundSeconds(origin.duration + delta),
          MIN_CLIP_DURATION,
          MAX_CLIP_SECONDS,
        ),
      };
    }

    function onPointerMove(moveEvent: PointerEvent) {
      const dxPixels = moveEvent.clientX - startX;
      const dyPixels = moveEvent.clientY - startY;
      if (!moved) {
        if (Math.abs(dxPixels) < 2 && Math.abs(dyPixels) < 2) return;
        moved = true;
      }
      lastPatch = computePatch(dxPixels / pixelsPerSecond);
      setDragOverride({ id: origin.id, patch: lastPatch });
    }

    async function onPointerUp() {
      if (!moved) {
        setDragOverride(null);
        if (mode === 'move') {
          onSeek(clamp(Math.round(origin.start * fps), 0, maxFrame));
        }
        return;
      }
      try {
        await onUpdateClip(origin.id, lastPatch);
      } catch {
        // App displays the error; the preview override is cleared below.
      } finally {
        setDragOverride(null);
      }
    }

    installPointerSession(onPointerMove, onPointerUp);
  }

  function renderVisualClip(item: RenderedClip) {
    const { clip, left, width, duration, selected } = item;
    const trackLabel = clip.track === 1 ? 'V2' : 'V1';
    return (
      <div
        key={clip.id}
        className={`tl-clip tl-clip-${clip.kind}${selected ? ' is-selected' : ''}${
          locked ? ' is-locked' : ''
        }`}
        style={{ left, width }}
        role="button"
        tabIndex={0}
        aria-label={`${clip.kind} clip ${clip.name} on ${trackLabel}`}
        title={`${clip.name} — drag to move, drag the edges to trim`}
        onPointerDown={(event) => beginDrag(event, clip, 'move')}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            onSelect({ type: 'clip', id: clip.id });
            onSeek(clamp(Math.round(clip.start * fps), 0, maxFrame));
          }
        }}
      >
        <span className="tl-clip-kind">{clip.kind === 'video' ? 'VID' : 'IMG'}</span>
        <span className="tl-clip-name">{clip.name}</span>
        <span className="tl-clip-meta">{formatSeconds(duration, 1)}</span>
        <span
          className="tl-clip-handle tl-clip-handle-start"
          aria-hidden="true"
          title="Trim start"
          onPointerDown={(event) => beginDrag(event, clip, 'trim-start')}
        />
        <span
          className="tl-clip-handle tl-clip-handle-end"
          aria-hidden="true"
          title="Trim end"
          onPointerDown={(event) => beginDrag(event, clip, 'trim-end')}
        />
      </div>
    );
  }

  function handleFileInput(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length > 0) void onUploadFiles(files, { track: uploadTrack });
  }

  function handleDragOver(event: ReactDragEvent<HTMLDivElement>, track: number) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (dropTrack !== track) setDropTrack(track);
  }

  function handleDragLeave(event: ReactDragEvent<HTMLDivElement>) {
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) return;
    setDropTrack(null);
  }

  function handleDrop(event: ReactDragEvent<HTMLDivElement>, track: number) {
    event.preventDefault();
    setDropTrack(null);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length === 0) return;
    const content = contentRef.current;
    if (!content) return;
    const rect = content.getBoundingClientRect();
    const seconds = clamp(
      roundSeconds((event.clientX - rect.left) / pixelsPerSecond),
      0,
      MAX_CLIP_SECONDS,
    );
    void onUploadFiles(files, { startSeconds: seconds, track });
  }

  function fitTimeline() {
    if (totalSeconds <= 0) {
      setPixelsPerSecond(DEFAULT_PIXELS_PER_SECOND);
      return;
    }
    const available = Math.max(300, viewportWidth - 120);
    setPixelsPerSecond(
      clamp(Math.round(available / totalSeconds), MIN_PIXELS_PER_SECOND, MAX_PIXELS_PER_SECOND),
    );
  }

  const laneStyle = { backgroundSize: `${gridStep * pixelsPerSecond}px 100%` };
  const v2Clips = renderedClips.filter((item) => item.clip.track === 1);
  const v1Clips = renderedClips.filter((item) => item.clip.track !== 1);
  const narration = timeline.segments.filter(
    (entry) => entry.hasAudio && entry.durationInFrames > 0,
  );

  return (
    <section className="timeline-panel" aria-label="Timeline">
      <div className="timeline-header">
        <div className="timeline-title">
          <span className="eyebrow">Timeline</span>
          <span className="meta">
            {timeline.clips.length} clip{timeline.clips.length === 1 ? '' : 's'} ·{' '}
            {formatSeconds(timeline.totalSeconds)} · {timeline.totalFrames} frames @ {fps}fps
          </span>
        </div>
        <div className="timeline-header-spacer" />
        <div className="timeline-controls">
          <label className="track-picker">
            Add to
            <select
              value={uploadTrack}
              disabled={locked}
              aria-label="Track for new media"
              onChange={(event) =>
                onUploadTrackChange(Number(event.target.value) === 1 ? 1 : 0)
              }
            >
              <option value={0}>V1</option>
              <option value={1}>V2</option>
            </select>
          </label>
          <label className={`add-media-button${locked ? ' is-disabled' : ''}`}>
            + Add media
            <input
              type="file"
              accept="video/*,image/*"
              multiple
              disabled={locked}
              aria-label="Add media files"
              onChange={handleFileInput}
            />
          </label>
          <div className="tl-zoom" aria-label="Timeline zoom">
            <button
              type="button"
              className="icon-button"
              title="Zoom out"
              aria-label="Zoom out"
              disabled={pixelsPerSecond <= MIN_PIXELS_PER_SECOND}
              onClick={() =>
                setPixelsPerSecond((current) =>
                  clamp(current - 8, MIN_PIXELS_PER_SECOND, MAX_PIXELS_PER_SECOND),
                )
              }
            >
              −
            </button>
            <input
              type="range"
              min={MIN_PIXELS_PER_SECOND}
              max={MAX_PIXELS_PER_SECOND}
              step={4}
              value={pixelsPerSecond}
              aria-label="Timeline zoom"
              onChange={(event) => setPixelsPerSecond(Number(event.target.value))}
            />
            <button
              type="button"
              className="icon-button"
              title="Zoom in"
              aria-label="Zoom in"
              disabled={pixelsPerSecond >= MAX_PIXELS_PER_SECOND}
              onClick={() =>
                setPixelsPerSecond((current) =>
                  clamp(current + 8, MIN_PIXELS_PER_SECOND, MAX_PIXELS_PER_SECOND),
                )
              }
            >
              +
            </button>
            <button type="button" onClick={fitTimeline} title="Fit the whole project">
              Fit
            </button>
          </div>
        </div>
      </div>

      <div className="timeline-body">
        <div className="tl-labels" aria-hidden="true">
          <div className="tl-label tl-label-ruler">TIME</div>
          <div className="tl-label tl-label-track">
            <strong>V2</strong>
            <span>Overlay</span>
          </div>
          <div className="tl-label tl-label-track">
            <strong>V1</strong>
            <span>Video</span>
          </div>
          <div className="tl-label tl-label-speech">
            <strong>A1</strong>
            <span>Speech</span>
          </div>
        </div>

        <div className="timeline-scroll" ref={scrollRef}>
          <div className="timeline-content" ref={contentRef} style={{ width: contentWidth }}>
            <div className="tl-ruler" onPointerDown={beginScrub} title="Click or drag to seek">
              {ticks.map((seconds) => (
                <div
                  key={seconds}
                  className="tl-tick"
                  style={{ left: roundSeconds(seconds * pixelsPerSecond) }}
                >
                  <span className="tl-tick-label">{rulerLabel(seconds, tickStep)}</span>
                </div>
              ))}
            </div>

            <div
              className={`tl-lane${dropTrack === 1 ? ' is-drop-target' : ''}`}
              style={laneStyle}
              onPointerDown={beginScrub}
              onDragOver={(event) => handleDragOver(event, 1)}
              onDragLeave={handleDragLeave}
              onDrop={(event) => handleDrop(event, 1)}
            >
              {v2Clips.map(renderVisualClip)}
              {v2Clips.length === 0 && (
                <span className="tl-lane-hint">
                  V2 overlay — drop footage or images, or use + Add media
                </span>
              )}
            </div>

            <div
              className={`tl-lane${dropTrack === 0 ? ' is-drop-target' : ''}`}
              style={laneStyle}
              onPointerDown={beginScrub}
              onDragOver={(event) => handleDragOver(event, 0)}
              onDragLeave={handleDragLeave}
              onDrop={(event) => handleDrop(event, 0)}
            >
              {v1Clips.map(renderVisualClip)}
              {v1Clips.length === 0 && (
                <span className="tl-lane-hint">
                  V1 base video — drop footage or images, or use + Add media
                </span>
              )}
            </div>

            <div
              className="tl-lane tl-lane-speech"
              style={laneStyle}
              onPointerDown={beginScrub}
              title="Narration timing follows generated speech durations"
            >
              {narration.map((entry) => {
                const selected =
                  selection?.type === 'segment' && selection.id === entry.segment.id;
                const dirty = dirtyIds.has(entry.segment.id);
                const left = entry.startSeconds * pixelsPerSecond;
                const width = Math.max(
                  MIN_CLIP_PIXEL_WIDTH,
                  (entry.endSeconds - entry.startSeconds) * pixelsPerSecond,
                );
                return (
                  <div
                    key={entry.segment.id}
                    className={`tl-speech-clip${selected ? ' is-selected' : ''}${
                      dirty ? ' is-dirty' : ''
                    }`}
                    style={{ left, width }}
                    role="button"
                    tabIndex={0}
                    aria-label={`Narration segment ${entry.index + 1} on A1`}
                    title="Narration is timed by generated speech. Click to edit its text; regenerate to change its duration."
                    onPointerDown={(event) => {
                      if (event.button !== 0) return;
                      event.stopPropagation();
                      event.preventDefault();
                      onSelect({ type: 'segment', id: entry.segment.id });
                      onSeek(entry.startFrame);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        event.stopPropagation();
                        onSelect({ type: 'segment', id: entry.segment.id });
                        onSeek(entry.startFrame);
                      }
                    }}
                  >
                    <div className="tl-speech-top">
                      <span className="tl-speech-num">
                        {String(entry.index + 1).padStart(2, '0')}
                      </span>
                      <span className="tl-speech-duration">
                        {formatSeconds(entry.segment.duration ?? 0, 1)}
                      </span>
                      {dirty && <span className="tl-speech-dirty">dirty</span>}
                    </div>
                    <span className="tl-speech-text">
                      {entry.segment.text.trim() || 'Empty segment'}
                    </span>
                  </div>
                );
              })}
              {narration.length === 0 && (
                <span className="tl-lane-hint">
                  A1 speech — generate narration in the script panel to place it here
                </span>
              )}
            </div>

            <div
              className="tl-playhead"
              style={{ left: clamp(currentSeconds, 0, totalSeconds) * pixelsPerSecond }}
              aria-hidden="true"
            />
          </div>
        </div>
      </div>
    </section>
  );
};
