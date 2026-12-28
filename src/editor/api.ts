import type { Project, Segment, VisualClip } from '../shared/types';

export type VoiceOption = {
  id: string;
  label: string;
  locale: string;
};

export type ConfigView = {
  provider: string;
  providerLabel: string;
  extension: 'mp3' | 'wav';
  defaultVoice: string;
  voices: VoiceOption[];
};

export type ProjectView = {
  project: Project;
  dirtyIds: string[];
};

export type SpeechResult = {
  segmentId: string;
  status: 'generated' | 'cached' | 'error';
  audioPath?: string;
  duration?: number;
  error?: string;
};

export type SpeechResponse = ProjectView & {
  results: SpeechResult[];
};

async function parseResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  let body: unknown;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }

  if (!response.ok) {
    const message =
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof (body as { error: unknown }).error === 'string'
        ? (body as { error: string }).error
        : `Request failed (${response.status})`;
    throw new Error(message);
  }

  return body as T;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(url, { ...init, headers });
  return parseResponse<T>(response);
}

export type MediaKind = 'video' | 'image';

export type MediaUpload = {
  name: string;
  src: string;
  kind: MediaKind;
  size: number;
};

export type ClipInput = {
  kind: MediaKind;
  name: string;
  src: string;
  start: number;
  duration: number;
  sourceStart?: number;
  track?: number;
  fit?: 'cover' | 'contain';
  muted?: boolean;
  volume?: number;
};

export type ClipPatchInput = Partial<Omit<ClipInput, 'kind' | 'src'>>;

export const api = {
  getConfig: () => request<ConfigView>('/api/config'),
  getProject: () => request<ProjectView>('/api/project'),
  updateProject: (patch: { title?: string; fps?: number }) =>
    request<ProjectView>('/api/project', { method: 'PATCH', body: JSON.stringify(patch) }),
  addSegment: (input: { text?: string; afterId?: string } = {}) =>
    request<ProjectView & { segment: Segment }>('/api/segments', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateSegment: (id: string, patch: { text?: string; voiceId?: string }) =>
    request<ProjectView>(`/api/segments/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteSegment: (id: string) =>
    request<ProjectView>(`/api/segments/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  moveSegment: (id: string, direction: 'up' | 'down') =>
    request<ProjectView>(`/api/segments/${encodeURIComponent(id)}/move`, {
      method: 'POST',
      body: JSON.stringify({ direction }),
    }),
  generateSpeech: (input: { ids?: string[]; force?: boolean } = {}) =>
    request<SpeechResponse>('/api/speech', { method: 'POST', body: JSON.stringify(input) }),
  uploadMedia: async (file: File): Promise<{ media: MediaUpload }> => {
    const headers = new Headers();
    headers.set('Content-Type', file.type || 'application/octet-stream');
    const response = await fetch(`/api/media?filename=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers,
      body: file,
    });
    return parseResponse<{ media: MediaUpload }>(response);
  },
  addClip: (input: ClipInput) =>
    request<ProjectView & { clip: VisualClip }>('/api/clips', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateClip: (id: string, patch: ClipPatchInput) =>
    request<ProjectView>(`/api/clips/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteClip: (id: string) =>
    request<ProjectView>(`/api/clips/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

/** Public audio URL for browser playback (Vite serves public/ at the root). */
export function audioUrl(audioPath: string): string {
  return `/${audioPath.replace(/^\/+/, '')}`;
}

/** Public URL for uploaded media clips. */
export function mediaUrl(src: string): string {
  return `/${src.replace(/^\/+/, '')}`;
}
