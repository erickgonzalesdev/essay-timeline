import type { ChangeEvent, FC } from 'react';
import type { Segment } from '../shared/types';
import { formatSeconds, wordCount } from '../shared/format';
import { audioUrl, type ConfigView } from './api';

export type SegmentCardProps = {
  segment: Segment;
  index: number;
  total: number;
  config: ConfigView;
  dirty: boolean;
  generating: boolean;
  locked: boolean;
  selected: boolean;
  onSelect: () => void;
  onTextChange: (id: string, text: string) => void;
  onTextBlur: (id: string) => void;
  onVoiceChange: (id: string, voiceId: string) => void;
  onGenerate: () => void;
  onMove: (direction: 'up' | 'down') => void;
  onInsertBelow: () => void;
  onDelete: () => void;
};

function statusLabel(segment: Segment, dirty: boolean, generating: boolean): string {
  if (generating) return 'generating';
  if (dirty) return segment.text.trim().length === 0 ? 'needs text' : 'dirty';
  return 'ready';
}

export const SegmentCard: FC<SegmentCardProps> = ({
  segment,
  index,
  total,
  config,
  dirty,
  generating,
  locked,
  selected,
  onSelect,
  onTextChange,
  onTextBlur,
  onVoiceChange,
  onGenerate,
  onMove,
  onInsertBelow,
  onDelete,
}) => {
  const status = statusLabel(segment, dirty, generating);
  const words = wordCount(segment.text);
  const rows = Math.min(10, Math.max(2, Math.ceil(segment.text.length / 88)));

  const voices = config.voices;
  const storedVoice = segment.voiceId;
  const storedKnown = storedVoice !== undefined && voices.some((voice) => voice.id === storedVoice);
  const selectValue = storedVoice ?? config.defaultVoice;
  const generateDisabled = locked || generating || !dirty || segment.text.trim().length === 0;

  let generateLabel = 'Speech up to date';
  if (generating) generateLabel = 'Generating…';
  else if (dirty && segment.text.trim().length === 0) generateLabel = 'Add text first';
  else if (dirty) generateLabel = segment.audioPath ? 'Regenerate speech' : 'Generate speech';

  const handleVoice = (event: ChangeEvent<HTMLSelectElement>) => {
    onVoiceChange(segment.id, event.target.value);
  };

  return (
    <article
      data-segment-id={segment.id}
      className={`segment-card${dirty ? ' is-dirty' : ''}${generating ? ' is-generating' : ''}${selected ? ' is-selected' : ''}`}
      onPointerDown={onSelect}
    >
      <header className="segment-head">
        <div className="segment-ident">
          <span className="segment-number">{String(index + 1).padStart(2, '0')}</span>
          <span className="segment-id">{segment.id}</span>
          <span className={`badge badge-${status.replace(' ', '-')}`}>{status}</span>
        </div>
        <div className="segment-actions">
          <button
            type="button"
            className="icon-button"
            title="Move up"
            aria-label="Move segment up"
            disabled={locked || index === 0}
            onClick={() => onMove('up')}
          >
            ↑
          </button>
          <button
            type="button"
            className="icon-button"
            title="Move down"
            aria-label="Move segment down"
            disabled={locked || index === total - 1}
            onClick={() => onMove('down')}
          >
            ↓
          </button>
          <button
            type="button"
            className="icon-button"
            title="Insert segment below"
            aria-label="Insert segment below"
            disabled={locked}
            onClick={onInsertBelow}
          >
            +
          </button>
          <button
            type="button"
            className="icon-button danger"
            title="Delete segment"
            aria-label="Delete segment"
            disabled={locked}
            onClick={onDelete}
          >
            ×
          </button>
        </div>
      </header>

      <textarea
        className="segment-text"
        value={segment.text}
        rows={rows}
        spellCheck
        placeholder="Write the next beat of the essay…"
        aria-label={`Segment ${index + 1} text`}
        disabled={locked}
        onFocus={onSelect}
        onChange={(event) => onTextChange(segment.id, event.target.value)}
        onBlur={() => onTextBlur(segment.id)}
      />

      <div className="segment-meta">
        <span>{words} words</span>
        <span>{segment.duration !== undefined ? formatSeconds(segment.duration) : 'no audio'}</span>
        {segment.audioPath && <span className="audio-path">{segment.audioPath}</span>}
      </div>

      {segment.audioPath && (
        <audio className="segment-audio" controls preload="metadata" src={audioUrl(segment.audioPath)} />
      )}

      <div className="segment-controls">
        <label className="voice-picker">
          <span>Voice</span>
          <select value={selectValue} disabled={locked || generating} onChange={handleVoice}>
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
        <button
          type="button"
          className="primary segment-generate"
          disabled={generateDisabled}
          title={
            dirty && segment.text.trim().length === 0
              ? 'Add some text before generating speech'
              : undefined
          }
          onClick={onGenerate}
        >
          {generateLabel}
        </button>
      </div>
    </article>
  );
};
