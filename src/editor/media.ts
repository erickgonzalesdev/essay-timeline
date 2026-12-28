/** Default still-image clip length when dropped onto the timeline. */
export const DEFAULT_IMAGE_DURATION = 5;

/**
 * Ask the browser to read a video's metadata and return its duration in
 * seconds. Returns null when the browser cannot decode the file (the caller
 * falls back to a default duration the user can adjust in the inspector).
 */
export function probeVideoDuration(file: File): Promise<number | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);

  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    let settled = false;
    let timer = 0;

    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(value);
    };

    const readFiniteDuration = (): boolean => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        finish(video.duration);
        return true;
      }
      return false;
    };

    timer = window.setTimeout(() => finish(null), 12_000);
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => {
      if (readFiniteDuration()) return;
      // Some WebM recordings report Infinity until the browser seeks near the end.
      video.currentTime = 1e7;
    };
    video.onseeked = () => {
      readFiniteDuration();
    };
    video.onerror = () => finish(null);
    video.src = url;
  });
}
