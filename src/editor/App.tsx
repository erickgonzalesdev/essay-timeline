import type { PlayerRef } from '@remotion/player';
import { useCallback, useEffect, useMemo, useRef, useState, type FC } from 'react';
import { buildTimeline } from '../shared/timeline';
import type { Project, VisualClip } from '../shared/types';
import { api, type ConfigView, type ProjectView } from './api';
import { Inspector } from './Inspector';
import { DEFAULT_IMAGE_DURATION, probeVideoDuration } from './media';
import { PreviewPanel } from './PreviewPanel';
import { SegmentCard } from './SegmentCard';
import { Timeline } from './Timeline';
import type { ClipPatch, Selection } from './types';

type PendingEdit = {
  text: string;
  timer: number;
};

const AUTOSAVE_DELAY_MS = 500;
const MAX_CLIP_SECONDS = 86_400;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundSeconds(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export const App: FC = () => {
  const [config, setConfig] = useState<ConfigView | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [dirtyIds, setDirtyIds] = useState<ReadonlySet<string>>(new Set());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [status, setStatus] = useState('Loading project…');
  const [saving, setSaving] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [bulkGenerating, setBulkGenerating] = useState(false);
  const [generatingIds, setGeneratingIds] = useState<ReadonlySet<string>>(new Set());
  const [mutating, setMutating] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [uploadTrack, setUploadTrack] = useState(0);

  const playerRef = useRef<PlayerRef | null>(null);

  // Debounced text autosave: pending timers, in-flight PATCH ids and a serial
  // queue so a later edit can never be overwritten by an earlier response.
  const pendingEdits = useRef(new Map<string, PendingEdit>());
  const inFlightEdits = useRef(new Set<string>());
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const savingCounter = useRef(0);

  const locked = bulkGenerating || generatingIds.size > 0 || mutating;
  const timeline = useMemo(() => (project ? buildTimeline(project) : null), [project]);

  const applyView = useCallback((view: ProjectView) => {
    setProject(view.project);
    setDirtyIds(new Set(view.dirtyIds));
  }, []);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [nextConfig, nextView] = await Promise.all([api.getConfig(), api.getProject()]);
      setConfig(nextConfig);
      setProject(nextView.project);
      setDirtyIds(new Set(nextView.dirtyIds));
      setTitleDraft(nextView.project.title);
      setStatus(
        `Loaded ${nextView.project.segments.length} segments · ${nextView.project.clips.length} clips · provider ${nextConfig.provider}`,
      );
    } catch (error) {
      setLoadError(errorMessage(error));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const pending = pendingEdits.current;
    return () => {
      for (const entry of pending.values()) window.clearTimeout(entry.timer);
    };
  }, []);

  useEffect(() => {
    if (!timeline) return;
    const max = Math.max(0, timeline.totalFrames - 1);
    if (currentFrame > max) {
      setCurrentFrame(max);
      playerRef.current?.seekTo(max);
    }
  }, [timeline, currentFrame]);

  useEffect(() => {
    if (!project || !selection) return;
    if (selection.type === 'segment') {
      if (!project.segments.some((segment) => segment.id === selection.id)) setSelection(null);
      return;
    }
    if (!project.clips.some((clip) => clip.id === selection.id)) setSelection(null);
  }, [project, selection]);

  useEffect(() => {
    if (!selection || selection.type !== 'segment') return;
    const cards = document.querySelectorAll<HTMLElement>('[data-segment-id]');
    const card = Array.from(cards).find((item) => item.dataset.segmentId === selection.id);
    card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selection]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest(
          'input, textarea, select, button, a, [contenteditable="true"], [role="button"]',
        )
      ) {
        return;
      }
      const player = playerRef.current;
      if (!player || !timeline) return;
      event.preventDefault();
      if (player.isPlaying()) {
        player.pause();
        return;
      }
      if (player.getCurrentFrame() >= timeline.totalFrames - 1) {
        player.seekTo(0);
        setCurrentFrame(0);
      }
      player.play();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [timeline]);

  const runSegmentPatch = useCallback(
    (id: string, patch: { text?: string; voiceId?: string }): Promise<void> => {
      inFlightEdits.current.add(id);
      savingCounter.current += 1;
      setSaving(true);

      const task = saveChain.current.then(async () => {
        try {
          const response = await api.updateSegment(id, patch);
          inFlightEdits.current.delete(id);
          setDirtyIds(() => {
            const next = new Set(response.dirtyIds);
            for (const pendingId of pendingEdits.current.keys()) next.add(pendingId);
            for (const flightId of inFlightEdits.current) next.add(flightId);
            return next;
          });
        } catch (error) {
          inFlightEdits.current.delete(id);
          setDirtyIds((previous) => {
            const next = new Set(previous);
            next.add(id);
            return next;
          });
          throw error;
        } finally {
          savingCounter.current = Math.max(0, savingCounter.current - 1);
          if (savingCounter.current === 0) setSaving(false);
        }
      });

      saveChain.current = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    },
    [],
  );

  const takePendingEdit = useCallback((id: string): PendingEdit | null => {
    const entry = pendingEdits.current.get(id);
    if (!entry) return null;
    window.clearTimeout(entry.timer);
    pendingEdits.current.delete(id);
    return entry;
  }, []);

  const handleTextChange = useCallback(
    (id: string, text: string) => {
      setProject((current) =>
        current
          ? {
              ...current,
              segments: current.segments.map((segment) =>
                segment.id === id ? { ...segment, text } : segment,
              ),
            }
          : current,
      );
      setDirtyIds((previous) => {
        const next = new Set(previous);
        next.add(id);
        return next;
      });
      setActionError(null);

      const existing = pendingEdits.current.get(id);
      if (existing) window.clearTimeout(existing.timer);

      const timer = window.setTimeout(() => {
        const entry = takePendingEdit(id);
        if (!entry) return;
        void runSegmentPatch(id, { text: entry.text }).catch((error: unknown) => {
          setActionError(errorMessage(error));
        });
      }, AUTOSAVE_DELAY_MS);

      pendingEdits.current.set(id, { text, timer });
    },
    [runSegmentPatch, takePendingEdit],
  );

  const handleTextBlur = useCallback(
    (id: string) => {
      const entry = takePendingEdit(id);
      if (!entry) return;
      void runSegmentPatch(id, { text: entry.text }).catch((error: unknown) => {
        setActionError(errorMessage(error));
      });
    },
    [runSegmentPatch, takePendingEdit],
  );

  const handleVoiceChange = useCallback(
    (id: string, voiceId: string) => {
      if (locked) return;
      setProject((current) =>
        current
          ? {
              ...current,
              segments: current.segments.map((segment) =>
                segment.id === id ? { ...segment, voiceId } : segment,
              ),
            }
          : current,
      );
      setDirtyIds((previous) => {
        const next = new Set(previous);
        next.add(id);
        return next;
      });
      setActionError(null);
      void runSegmentPatch(id, { voiceId }).catch((error: unknown) => {
        setActionError(errorMessage(error));
      });
    },
    [locked, runSegmentPatch],
  );

  /** Persist all debounced text edits and wait for the whole save queue. */
  const flushPendingEdits = useCallback(async () => {
    const entries = [...pendingEdits.current.entries()];
    pendingEdits.current.clear();
    const saves = entries.map(([id, entry]) => {
      window.clearTimeout(entry.timer);
      return runSegmentPatch(id, { text: entry.text });
    });
    await Promise.all(saves);
    await saveChain.current;
  }, [runSegmentPatch]);

  const handleGenerate = useCallback(
    async (ids?: string[]) => {
      if (!project) return;
      setActionError(null);
      setBulkGenerating(ids === undefined);
      setGeneratingIds(new Set(ids ?? []));
      setStatus(
        ids && ids.length === 1
          ? `Generating speech for ${ids[0]}…`
          : 'Generating speech for dirty segments…',
      );

      try {
        await flushPendingEdits();
        const response = await api.generateSpeech(ids ? { ids } : {});
        applyView(response);

        const generated = response.results.filter((result) => result.status === 'generated').length;
        const cached = response.results.filter((result) => result.status === 'cached').length;
        const failures = response.results.filter((result) => result.status === 'error');

        if (failures.length > 0) {
          setActionError(
            `Speech failed for ${failures.length} segment(s): ${failures
              .map((failure) => failure.error ?? failure.segmentId)
              .join('; ')}`,
          );
        }
        if (response.results.length === 0) {
          setStatus('No dirty segments to generate.');
        } else {
          setStatus(
            `Speech: ${generated} generated, ${cached} cached${failures.length ? `, ${failures.length} failed` : ''}.`,
          );
        }
      } catch (error) {
        setActionError(errorMessage(error));
        setStatus('Speech generation failed.');
      } finally {
        setBulkGenerating(false);
        setGeneratingIds(new Set());
      }
    },
    [applyView, flushPendingEdits, project],
  );

  const handleAdd = useCallback(
    async (afterId?: string) => {
      if (locked) return;
      setMutating(true);
      setActionError(null);
      try {
        await flushPendingEdits();
        const response = await api.addSegment({ text: '', afterId });
        applyView(response);
        setSelection({ type: 'segment', id: response.segment.id });
        setStatus('Segment added. Write some text, then generate speech.');
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        setMutating(false);
      }
    },
    [applyView, flushPendingEdits, locked],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      if (locked) return;
      const target = project?.segments.find((segment) => segment.id === id);
      if (target && target.text.trim() && !window.confirm('Delete this segment?')) return;
      setMutating(true);
      setActionError(null);
      try {
        await flushPendingEdits();
        const response = await api.deleteSegment(id);
        applyView(response);
        setSelection((current) =>
          current?.type === 'segment' && current.id === id ? null : current,
        );
        setStatus('Segment deleted.');
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        setMutating(false);
      }
    },
    [applyView, flushPendingEdits, locked, project],
  );

  const handleMove = useCallback(
    async (id: string, direction: 'up' | 'down') => {
      if (locked) return;
      setMutating(true);
      setActionError(null);
      try {
        await flushPendingEdits();
        const response = await api.moveSegment(id, direction);
        applyView(response);
        setStatus('Segment order updated — timeline recalculated.');
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        setMutating(false);
      }
    },
    [applyView, flushPendingEdits, locked],
  );

  const commitTitle = useCallback(async () => {
    if (locked || !project) return;
    const trimmed = titleDraft.trim();
    if (!trimmed) {
      setTitleDraft(project.title);
      return;
    }
    if (trimmed === project.title) {
      setTitleDraft(project.title);
      return;
    }
    setMutating(true);
    setActionError(null);
    try {
      await flushPendingEdits();
      const response = await api.updateProject({ title: trimmed });
      applyView(response);
      setTitleDraft(response.project.title);
      setStatus('Title saved.');
    } catch (error) {
      setActionError(errorMessage(error));
      setTitleDraft(project.title);
    } finally {
      setMutating(false);
    }
  }, [applyView, flushPendingEdits, locked, project, titleDraft]);

  const handleFpsChange = useCallback(
    async (fps: number) => {
      if (locked) return;
      setMutating(true);
      setActionError(null);
      try {
        await flushPendingEdits();
        const response = await api.updateProject({ fps });
        applyView(response);
        setStatus(`Project fps set to ${response.project.fps} — timeline frames recalculated.`);
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        setMutating(false);
      }
    },
    [applyView, flushPendingEdits, locked],
  );

  const handleReload = useCallback(async () => {
    if (locked) return;
    setMutating(true);
    setActionError(null);
    try {
      await flushPendingEdits();
      await load();
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setMutating(false);
    }
  }, [flushPendingEdits, load, locked]);

  const handleSelect = useCallback((next: Selection) => {
    setSelection((current) => {
      if (current && current.type === next.type && current.id === next.id) return current;
      return next;
    });
  }, []);

  const handleSeek = useCallback(
    (frame: number) => {
      if (!timeline) return;
      const max = Math.max(0, timeline.totalFrames - 1);
      const next = clampNumber(Math.round(frame), 0, max);
      setCurrentFrame(next);
      playerRef.current?.seekTo(next);
    },
    [timeline],
  );

  const handleFrameChange = useCallback(
    (frame: number) => {
      if (!timeline) return;
      const max = Math.max(0, timeline.totalFrames - 1);
      setCurrentFrame(clampNumber(frame, 0, max));
    },
    [timeline],
  );

  const handleUpdateClip = useCallback(
    async (id: string, patch: ClipPatch) => {
      if (locked) return;
      setMutating(true);
      setActionError(null);
      try {
        await flushPendingEdits();
        const response = await api.updateClip(id, patch);
        applyView(response);
        setStatus('Clip updated.');
      } catch (error) {
        setActionError(errorMessage(error));
        setStatus('Clip update failed.');
      } finally {
        setMutating(false);
      }
    },
    [applyView, flushPendingEdits, locked],
  );

  const handleDeleteClip = useCallback(
    async (id: string) => {
      if (locked) return;
      setMutating(true);
      setActionError(null);
      try {
        await flushPendingEdits();
        const response = await api.deleteClip(id);
        applyView(response);
        setSelection((current) =>
          current?.type === 'clip' && current.id === id ? null : current,
        );
        setStatus('Clip removed from timeline.');
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        setMutating(false);
      }
    },
    [applyView, flushPendingEdits, locked],
  );

  const handleUploadFiles = useCallback(
    async (files: File[], options?: { startSeconds?: number; track?: number }) => {
      if (locked || !timeline || files.length === 0) return;
      setMutating(true);
      setActionError(null);

      const track = options?.track === 0 || options?.track === 1 ? options.track : uploadTrack;
      const trackNumber = track === 1 ? 1 : 0;
      let cursor = options?.startSeconds ?? currentFrame / timeline.fps;
      let added = 0;
      let lastClip: VisualClip | null = null;
      const warnings: string[] = [];

      try {
        await flushPendingEdits();
        for (const file of files) {
          setStatus(`Uploading ${file.name}…`);
          const { media } = await api.uploadMedia(file);

          let duration = DEFAULT_IMAGE_DURATION;
          if (media.kind === 'video') {
            const probed = await probeVideoDuration(file);
            if (probed !== null && Number.isFinite(probed) && probed > 0) {
              duration = probed;
            } else {
              warnings.push(
                `Could not read duration for ${file.name}; using ${DEFAULT_IMAGE_DURATION}s.`,
              );
            }
          }

          const start = clampNumber(roundSeconds(cursor), 0, MAX_CLIP_SECONDS);
          const safeDuration = clampNumber(roundSeconds(duration), 0.2, MAX_CLIP_SECONDS);
          const response = await api.addClip({
            kind: media.kind,
            name: media.name,
            src: media.src,
            start,
            duration: safeDuration,
            sourceStart: 0,
            track: trackNumber,
            fit: 'cover',
            muted: true,
            volume: 1,
          });
          applyView(response);
          lastClip = response.clip;
          added += 1;
          cursor = start + safeDuration;
        }

        if (lastClip) {
          setSelection({ type: 'clip', id: lastClip.id });
          setStatus(
            `Added ${added} clip${added === 1 ? '' : 's'} to V${trackNumber === 1 ? '2' : '1'}${
              warnings.length > 0 ? ` — ${warnings.join(' ')}` : '.'
            }`,
          );
        }
      } catch (error) {
        setActionError(errorMessage(error));
        setStatus(added > 0 ? `Upload stopped after ${added} clip(s).` : 'Media upload failed.');
      } finally {
        setMutating(false);
      }
    },
    [applyView, currentFrame, flushPendingEdits, locked, timeline, uploadTrack],
  );

  const dirtyCount = useMemo(() => {
    if (!project) return 0;
    return project.segments.filter(
      (segment) => dirtyIds.has(segment.id) && segment.text.trim().length > 0,
    ).length;
  }, [dirtyIds, project]);

  const renderBody = () => {
    if (loadError) {
      return (
        <div className="fatal">
          <h1>Could not load the project</h1>
          <p>{loadError}</p>
          <button type="button" className="primary" onClick={() => void load()}>
            Retry
          </button>
        </div>
      );
    }

    if (!config || !project || !timeline) {
      return <div className="fatal">Loading project…</div>;
    }

    const studioUrl = `${window.location.protocol}//${window.location.hostname}:3000`;
    const fpsOptions = Array.from(new Set([24, 30, 60, project.fps])).sort((a, b) => a - b);
    const selectedSegment =
      selection?.type === 'segment'
        ? project.segments.find((segment) => segment.id === selection.id)
        : undefined;
    const selectedGenerating = selectedSegment
      ? generatingIds.has(selectedSegment.id) ||
        (bulkGenerating &&
          dirtyIds.has(selectedSegment.id) &&
          selectedSegment.text.trim().length > 0)
      : false;

    return (
      <>
        <header className="topbar">
          <div className="brand">
            essay<span>://</span>timeline
          </div>
          <input
            className="title-input"
            value={titleDraft}
            disabled={locked}
            aria-label="Project title"
            onChange={(event) => setTitleDraft(event.target.value)}
            onBlur={() => void commitTitle()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
          />
          <div className="topbar-meta">
            <span className="pill" title={config.providerLabel}>
              {config.provider}
            </span>
            <label className="fps-picker">
              fps
              <select
                value={project.fps}
                disabled={locked}
                onChange={(event) => void handleFpsChange(Number(event.target.value))}
              >
                {fpsOptions.map((fps) => (
                  <option key={fps} value={fps}>
                    {fps}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="topbar-actions">
            <button type="button" onClick={() => void handleReload()} disabled={locked}>
              Reload
            </button>
            <a className="link-button" href={studioUrl} target="_blank" rel="noreferrer">
              Studio ↗
            </a>
          </div>
        </header>

        {actionError && (
          <div className="error-banner" role="alert">
            <span>{actionError}</span>
            <button type="button" onClick={() => setActionError(null)}>
              Dismiss
            </button>
          </div>
        )}

        <main className="workspace">
          <section className="script-pane" aria-label="Essay script">
            <div className="pane-header">
              <div className="pane-summary">
                <strong>{project.segments.length}</strong> segment
                {project.segments.length === 1 ? '' : 's'} · <strong>{dirtyIds.size}</strong> dirty
              </div>
              <button
                type="button"
                className="primary"
                disabled={locked || dirtyCount === 0}
                onClick={() => void handleGenerate()}
              >
                {bulkGenerating ? 'Generating…' : `Generate dirty (${dirtyCount})`}
              </button>
            </div>

            <div className="segment-list">
              {project.segments.length === 0 && (
                <div className="empty-state">
                  No segments yet. Add one to start writing your essay.
                </div>
              )}
              {project.segments.map((segment, index) => {
                const dirty = dirtyIds.has(segment.id);
                const generating =
                  generatingIds.has(segment.id) ||
                  (bulkGenerating && dirty && segment.text.trim().length > 0);
                return (
                  <SegmentCard
                    key={segment.id}
                    segment={segment}
                    index={index}
                    total={project.segments.length}
                    config={config}
                    dirty={dirty}
                    generating={generating}
                    locked={locked}
                    selected={selection?.type === 'segment' && selection.id === segment.id}
                    onSelect={() => handleSelect({ type: 'segment', id: segment.id })}
                    onTextChange={handleTextChange}
                    onTextBlur={handleTextBlur}
                    onVoiceChange={handleVoiceChange}
                    onGenerate={() => void handleGenerate([segment.id])}
                    onMove={(direction) => void handleMove(segment.id, direction)}
                    onInsertBelow={() => void handleAdd(segment.id)}
                    onDelete={() => void handleDelete(segment.id)}
                  />
                );
              })}
              <button
                type="button"
                className="add-segment"
                disabled={locked}
                onClick={() => void handleAdd()}
              >
                + Add segment
              </button>
            </div>
          </section>

          <section className="stage-pane" aria-label="Preview">
            <PreviewPanel
              project={project}
              timeline={timeline}
              currentFrame={currentFrame}
              onFrameChange={handleFrameChange}
              playerRef={playerRef}
            />
          </section>

          <aside className="inspector-pane" aria-label="Inspector">
            <Inspector
              project={project}
              timeline={timeline}
              config={config}
              selection={selection}
              dirtyIds={dirtyIds}
              locked={locked}
              generating={selectedGenerating}
              onUpdateClip={handleUpdateClip}
              onDeleteClip={(id) => void handleDeleteClip(id)}
              onVoiceChange={handleVoiceChange}
              onGenerateSegment={(id) => void handleGenerate([id])}
              onDeleteSegment={(id) => void handleDelete(id)}
              onSeek={handleSeek}
            />
          </aside>
        </main>

        <Timeline
          timeline={timeline}
          selection={selection}
          currentFrame={currentFrame}
          dirtyIds={dirtyIds}
          locked={locked}
          uploadTrack={uploadTrack}
          onUploadTrackChange={setUploadTrack}
          onSelect={handleSelect}
          onSeek={handleSeek}
          onUpdateClip={handleUpdateClip}
          onUploadFiles={handleUploadFiles}
        />

        <footer className="statusbar">
          <span className="status-message">{status}</span>
          <span>
            {saving
              ? 'Saving…'
              : `${dirtyIds.size} dirty · ${project.segments.length} segments · ${project.clips.length} clips · ${timeline.totalFrames} frames`}
          </span>
        </footer>
      </>
    );
  };

  return <div className="app-shell">{renderBody()}</div>;
};
