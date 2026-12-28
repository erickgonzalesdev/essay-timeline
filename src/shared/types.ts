export type Segment = {
  id: string;
  text: string;
  audioPath?: string; // path relative to public/, e.g. "audio/<hash>.mp3"
  duration?: number; // seconds, measured from the generated audio file
  voiceId?: string;
};

/**
 * A visual clip on the timeline. Visual clips are independent of the speech
 * track: they sit at an absolute start time in seconds, and the narration
 * generated from the script is layered on top (or underneath) them.
 */
export type VisualClip = {
  id: string;
  kind: 'video' | 'image';
  name: string;
  src: string; // path relative to public/, e.g. "media/<id>-clip.mp4"
  start: number; // timeline start in seconds
  duration: number; // seconds on the timeline
  sourceStart?: number; // trim in-point inside the source video, in seconds
  track: number; // 0 = base video (V1), 1 = overlay (V2)
  fit: 'cover' | 'contain';
  muted?: boolean;
  volume?: number; // 0..2, used when not muted
};

export type Project = {
  id: string;
  title: string;
  segments: Segment[];
  clips: VisualClip[];
  fps: number; // default 30
};
