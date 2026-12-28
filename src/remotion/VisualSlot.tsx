import type { FC } from 'react';
import type { Segment } from '../shared/types';

export type VisualSlotProps = {
  segment: Segment;
  index: number;
};

/**
 * ─────────────────────────────────────────────────────────────────────────────
 *  VISUAL SLOT — replace this placeholder with your own footage / images.
 * ─────────────────────────────────────────────────────────────────────────────
 *  This component renders for the full duration of the segment's speech
 *  sequence, so any media placed here stays in sync with the narration.
 *
 *  Stills (put files in public/visuals/):
 *    import { Img, staticFile } from 'remotion';
 *    <Img
 *      src={staticFile(`visuals/${segment.id}.png`)}
 *      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
 *    />
 *
 *  Footage (muted — narration stays in control):
 *    import { OffthreadVideo, staticFile } from 'remotion';
 *    <OffthreadVideo
 *      src={staticFile(`visuals/${segment.id}.mp4`)}
 *      muted
 *      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
 *    />
 *
 *  Branch on `index` or `segment.id` to choose different media per segment.
 *  No AI-generated images or video are created by this project.
 */
export const VisualSlot: FC<VisualSlotProps> = ({ segment, index }) => {
  const length = segment.text.length;
  const fontSize = length > 420 ? 40 : length > 260 ? 48 : length > 160 ? 56 : 68;

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        backgroundColor: '#0d1014',
        color: '#f2ead9',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '72px 96px',
        fontFamily: 'Georgia, "Times New Roman", serif',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          gap: 32,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          fontSize: 22,
          letterSpacing: '0.16em',
          textTransform: 'uppercase',
          color: '#8f9aa8',
        }}
      >
        <span>Visual slot {String(index + 1).padStart(2, '0')}</span>
        <span>Replace in src/remotion/VisualSlot.tsx</span>
      </div>

      <p style={{ margin: 0, maxWidth: 1480, fontSize, lineHeight: 1.32, fontWeight: 400 }}>
        {segment.text}
      </p>

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          fontSize: 20,
          color: '#5d6773',
        }}
      >
        <span>{segment.id}</span>
        <span>{segment.duration ? `${segment.duration.toFixed(2)}s` : ''}</span>
      </div>
    </div>
  );
};
