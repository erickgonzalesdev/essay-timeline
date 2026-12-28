import { useEffect, useState, type FC } from 'react';
import { formatClock, formatSeconds, wordCount } from '../shared/format';
import type { Timeline } from '../shared/timeline';
import type { Project, Segment, VisualClip } from '../shared/types';
import { audioUrl, type ConfigView } from './api';
import type { ClipPatch, Selection } from './types';

const MAX_CLIP_SECONDS = 86_400;

function formatNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

type CommitTextProps = {
  label: string;
  value: string;
  disabled?: boolean;
  onCommit: (value: string) => void;
};

const CommitText: FC<CommitTextProps> = ({ label, value, disabled, onCommit }) => {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(value);
  }, [value, focused]);

  const commit = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      setDraft(value);
      return;
    }
    if (trimmed !== value) onCommit(trimmed);
    else setDraft(value);
  };

  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="text"
        value={draft}
        disabled={disabled}
        onFocus={() => setFocused(true)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          setFocused(false);
          commit();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
    </label>
  );
};

type NumberFieldProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  onCommit: (value: number) => void;
};

const NumberField: FC<NumberFieldProps> = ({
  label,
  value,
  min,
  max,
  step = 0.05,
  disabled,
  onCommit,
}) => {
  const [draft, setDraft] = useState(formatNumber(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(formatNumber(value));
  }, [value, focused]);

  const commit = () => {
    const parsed = Number(draft);
    if (!Number.isFinite(parsed)) {
      setDraft(formatNumber(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, Math.round(parsed * 1000) / 1000));
    if (clamped !== value) onCommit(clamped);
    setDraft(formatNumber(clamped));
  };

  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        value={draft}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onFocus={() => setFocused(true)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          setFocused(false);
          commit();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
    </label>
  );
};

type ClipInspectorProps = {
  clip: VisualClip;
  timeline: Timeline;
  locked: boolean;
  onUpdateClip: (id: string, patch: ClipPatch) => Promise<void>;
  onDeleteClip: (id: string) => void;
  onSeek: (frame: number) => void;
};

const ClipInspector: FC<ClipInspectorProps> = ({
  clip,
  timeline,
  locked,
  onUpdateClip,
  onDeleteClip,
  onSeek,
}) => {
  const timelineEntry = timeline.clips.find((entry) => entry.clip.id === clip.id);
  const startSeconds = timelineEntry?.startSeconds ?? clip.start;
  const endSeconds = timelineEntry?.endSeconds ?? clip.start + clip.duration;
  const startFrame = timelineEntry?.startFrame ?? Math.round(clip.start * timeline.fps);
  const endFrame = timelineEntry?.endFrame ?? Math.round(endSeconds * timeline.fps);
  const muted = clip.muted !== false;

  const update = (patch: ClipPatch) => {
    void onUpdateClip(clip.id, patch);
  };

  return (
    <div className="inspector-content">
      <div className="inspector-heading">
        <span className="eyebrow">Selected clip</span>
        <span className="badge badge-ready">{clip.kind}</span>
      </div>

      <CommitText
        label="Name"
        value={clip.name}
        disabled={locked}
        onCommit={(name) => update({ name })}
      />
      <div className="inspector-path" title={clip.src}>
        {clip.src}
      </div>

      <div className="inspector-group">
        <div className="field-row">
          <label className="field">
            <span>Track</span>
            <select
              value={clip.track === 1 ? 1 : 0}
              disabled={locked}
              onChange={(event) =>
                update({ track: Number(event.target.value) === 1 ? 1 : 0 })
              }
            >
              <option value={0}>V1 · base</option>
              <option value={1}>V2 · overlay</option>
            </select>
          </label>
          <label className="field">
            <span>Fit</span>
            <select
              value={clip.fit}
              disabled={locked}
              onChange={(event) =>
                update({ fit: event.target.value === 'contain' ? 'contain' : 'cover' })
              }
            >
              <option value="cover">Cover</option>
              <option value="contain">Contain</option>
            </select>
          </label>
        </div>

        <div className="field-row">
          <NumberField
            label="Start (s)"
            value={clip.start}
            min={0}
            max={MAX_CLIP_SECONDS}
            disabled={locked}
            onCommit={(start) => update({ start })}
          />
          <NumberField
            label="Duration (s)"
            value={clip.duration}
            min={0.05}
            max={MAX_CLIP_SECONDS}
            disabled={locked}
            onCommit={(duration) => update({ duration })}
          />
        </div>

        {clip.kind === 'video' && (
          <NumberField
            label="Source in (s)"
            value={clip.sourceStart ?? 0}
            min={0}
            max={MAX_CLIP_SECONDS}
            disabled={locked}
            onCommit={(sourceStart) => update({ sourceStart })}
          />
        )}
      </div>

      {clip.kind === 'video' && (
        <div className="inspector-group">
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={muted}
              disabled={locked}
              onChange={(event) => update({ muted: event.target.checked })}
            />
            <span>Mute clip audio</span>
          </label>
          <NumberField
            label="Volume"
            value={clip.volume ?? 1}
            min={0}
            max={2}
            step={0.05}
            disabled={locked || muted}
            onCommit={(volume) => update({ volume })}
          />
        </div>
      )}

      <div className="inspector-meta-line">
        <span>
          {formatClock(startSeconds)} – {formatClock(endSeconds)}
        </span>
        <span>
          frames {startFrame}–{endFrame}
        </span>
      </div>

      <div className="inspector-actions">
        <button
          type="button"
          onClick={() => onSeek(startFrame)}
          disabled={!timelineEntry}
        >
          Go to clip
        </button>
        <button
          type="button"
          className="danger"
          onClick={() => onDeleteClip(clip.id)}
          disabled={locked}
        >
          Remove clip
        </button>
      </div>

      <p className="inspector-hint">
        Drag the clip to move it; drag its left or right edge to trim. Edges snap to the playhead,
        speech boundaries, and other clips.
      </p>
    </div>
  );
};

type SegmentInspectorProps = {
  segment: Segment;
  index: number;
  timeline: Timeline;
  config: ConfigView;
  dirty: boolean;
  generating: boolean;
  locked: boolean;
  onVoiceChange: (id: string, voiceId: string) => void;
  onGenerate: (id: string) => void;
  onDelete: (id: string) => void;
  onSeek: (frame: number) => void;
};

const SegmentInspector: FC<SegmentInspectorProps> = ({
  segment,
  index,
  timeline,
  config,
  dirty,
  generating,
  locked,
  onVoiceChange,
  onGenerate,
  onDelete,
  onSeek,
}) => {
  const entry = timeline.segments.find((item) => item.segment.id === segment.id);
  const words = wordCount(segment.text);
  const empty = segment.text.trim().length === 0;
  const status = generating ? 'generating' : dirty ? (empty ? 'needs text' : 'dirty') : 'ready';

  const voices = config.voices;
  const storedVoice = segment.voiceId;
  const storedKnown =
    storedVoice !== undefined && voices.some((voice) => voice.id === storedVoice);
  const selectValue = storedVoice ?? config.defaultVoice;
  const generateDisabled = locked || generating || !dirty || empty;

  let generateLabel = 'Speech up to date';
  if (generating) generateLabel = 'Generating…';
  else if (dirty && empty) generateLabel = 'Add text first';
  else if (dirty) generateLabel = segment.audioPath ? 'Regenerate speech' : 'Generate speech';

  return (
    <div className="inspector-content">
      <div className="inspector-heading">
        <span className="eyebrow">
          Narration {String(index + 1).padStart(2, '0')}
        </span>
        <span className={`badge badge-${status.replace(' ', '-')}`}>{status}</span>
      </div>

      <p className="inspector-quote">{segment.text.trim() || 'No text yet.'}</p>
      <div className="inspector-meta-line">
        <span>{words} words</span>
        <span>
          {segment.duration !== undefined ? formatSeconds(segment.duration) : 'no audio'}
        </span>
        {entry && entry.hasAudio ? (
          <span>
            {formatClock(entry.startSeconds)} – {formatClock(entry.endSeconds)}
          </span>
        ) : (
          <span>not on timeline</span>
        )}
      </div>
      {segment.audioPath && (
        <div className="inspector-path" title={segment.audioPath}>
          {segment.audioPath}
        </div>
      )}
      {segment.audioPath && (
        <audio className="segment-audio" controls preload="metadata" src={audioUrl(segment.audioPath)} />
      )}

      <div className="inspector-group">
        <label className="field">
          <span>Voice</span>
          <select
            value={selectValue}
            disabled={locked || generating}
            onChange={(event) => onVoiceChange(segment.id, event.target.value)}
          >
            {storedVoice && !storedKnown && (
              <option value={storedVoice}>{storedVoice} — saved voice</option>
            )}
            {voices.map((voice) => (
              <option key={voice.id} value={voice.id}>
                {voice.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="inspector-actions">
        {entry && entry.hasAudio && (
          <button type="button" onClick={() => onSeek(entry.startFrame)}>
            Go to speech
          </button>
        )}
        <button
          type="button"
          className="primary"
          disabled={generateDisabled}
          title={
            dirty && empty ? 'Add some text before generating speech' : undefined
          }
          onClick={() => onGenerate(segment.id)}
        >
          {generateLabel}
        </button>
        <button
          type="button"
          className="danger"
          disabled={locked}
          onClick={() => onDelete(segment.id)}
        >
          Delete segment
        </button>
      </div>

      <p className="inspector-hint">
        Edit the text in the script panel. Only this dirty segment regenerates; editing a speech
        duration shifts everything downstream automatically.
      </p>
    </div>
  );
};

export type InspectorProps = {
  project: Project;
  timeline: Timeline;
  config: ConfigView;
  selection: Selection | null;
  dirtyIds: ReadonlySet<string>;
  locked: boolean;
  generating: boolean;
  onUpdateClip: (id: string, patch: ClipPatch) => Promise<void>;
  onDeleteClip: (id: string) => void;
  onVoiceChange: (id: string, voiceId: string) => void;
  onGenerateSegment: (id: string) => void;
  onDeleteSegment: (id: string) => void;
  onSeek: (frame: number) => void;
};

export const Inspector: FC<InspectorProps> = ({
  project,
  timeline,
  config,
  selection,
  dirtyIds,
  locked,
  generating,
  onUpdateClip,
  onDeleteClip,
  onVoiceChange,
  onGenerateSegment,
  onDeleteSegment,
  onSeek,
}) => {
  if (selection?.type === 'clip') {
    const clip = project.clips.find((item) => item.id === selection.id);
    if (!clip) {
      return (
        <div className="inspector-content">
          <div className="inspector-heading">
            <span className="eyebrow">Inspector</span>
          </div>
          <p className="inspector-empty-text">That clip no longer exists.</p>
        </div>
      );
    }
    return (
      <ClipInspector
        clip={clip}
        timeline={timeline}
        locked={locked}
        onUpdateClip={onUpdateClip}
        onDeleteClip={onDeleteClip}
        onSeek={onSeek}
      />
    );
  }

  if (selection?.type === 'segment') {
    const index = project.segments.findIndex((item) => item.id === selection.id);
    const segment = index >= 0 ? project.segments[index] : undefined;
    if (!segment) {
      return (
        <div className="inspector-content">
          <div className="inspector-heading">
            <span className="eyebrow">Inspector</span>
          </div>
          <p className="inspector-empty-text">That segment no longer exists.</p>
        </div>
      );
    }
    return (
      <SegmentInspector
        segment={segment}
        index={index}
        timeline={timeline}
        config={config}
        dirty={dirtyIds.has(segment.id)}
        generating={generating}
        locked={locked}
        onVoiceChange={onVoiceChange}
        onGenerate={onGenerateSegment}
        onDelete={onDeleteSegment}
        onSeek={onSeek}
      />
    );
  }

  return (
    <div className="inspector-content">
      <div className="inspector-heading">
        <span className="eyebrow">Inspector</span>
      </div>
      <p className="inspector-empty-text">
        Select a clip on the timeline or a segment in the script to inspect it.
      </p>

      <div className="inspector-stats">
        <div>
          <span>Duration</span>
          <strong>{formatClock(timeline.totalSeconds)}</strong>
        </div>
        <div>
          <span>Frames</span>
          <strong>{timeline.totalFrames}</strong>
        </div>
        <div>
          <span>Segments</span>
          <strong>{project.segments.length}</strong>
        </div>
        <div>
          <span>Clips</span>
          <strong>{project.clips.length}</strong>
        </div>
      </div>

      <ul className="inspector-tips">
        <li>Use <strong>+ Add media</strong> or drop video/image files onto V1 or V2.</li>
        <li>Drag a clip to move it; drag its edges to trim. Everything snaps to nearby edges.</li>
        <li>Click an A1 speech block to jump to its segment in the script and edit it.</li>
        <li>Speech is sequential and duration-driven; visual clips sit at absolute times.</li>
      </ul>
    </div>
  );
};
