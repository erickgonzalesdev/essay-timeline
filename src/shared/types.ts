export type Segment = {
  id: string;
  text: string;
  audioPath?: string; // path relative to public/, e.g. "audio/<hash>.mp3"
  duration?: number; // seconds, measured from the generated audio file
  voiceId?: string;
};

export type Project = {
  id: string;
  title: string;
  segments: Segment[];
  fps: number; // default 30
};
