import type { VisualClip } from '../shared/types';

export type Selection =
  | { type: 'clip'; id: string }
  | { type: 'segment'; id: string };

export type ClipPatch = Partial<
  Pick<
    VisualClip,
    'name' | 'start' | 'duration' | 'sourceStart' | 'track' | 'fit' | 'muted' | 'volume'
  >
>;

export const MIN_CLIP_DURATION = 0.2;
