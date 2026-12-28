import type { Project, Segment } from '../shared/types';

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

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body) headers.set('Content-Type', 'application/json');

  const response = await fetch(url, { ...init, headers });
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
};

/** Public audio URL for browser playback (Vite serves public/ at the root). */
export function audioUrl(audioPath: string): string {
  return `/${audioPath.replace(/^\/+/, '')}`;
}
