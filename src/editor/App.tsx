import { useCallback, useEffect, useMemo, useRef, useState, type FC } from 'react';
import { api, type ConfigView } from './api';
import { PreviewPanel } from './PreviewPanel';
import { SegmentCard } from './SegmentCard';
import type { Project } from '../shared/types';

type PendingEdit = {
  text: string;
  timer: number;
};

const AUTOSAVE_DELAY_MS = 500;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

  // Debounced text autosave: pending timers, in-flight PATCH ids and a serial
  // queue so a later edit can never be overwritten by an earlier response.
  const pendingEdits = useRef(new Map<string, PendingEdit>());
  const inFlightEdits = useRef(new Set<string>());
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const savingCounter = useRef(0);

  const locked = bulkGenerating || generatingIds.size > 0 || mutating;

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [nextConfig, nextView] = await Promise.all([api.getConfig(), api.getProject()]);
      setConfig(nextConfig);
      setProject(nextView.project);
      setDirtyIds(new Set(nextView.dirtyIds));
      setTitleDraft(nextView.project.title);
      setStatus(`Loaded ${nextView.project.segments.length} segments · provider ${nextConfig.provider}`);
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
    [runSegmentPatch],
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
        setProject(response.project);
        setDirtyIds(new Set(response.dirtyIds));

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
    [flushPendingEdits, project],
  );

  const handleAdd = useCallback(
    async (afterId?: string) => {
      if (locked) return;
      setMutating(true);
      setActionError(null);
      try {
        await flushPendingEdits();
        const response = await api.addSegment({ text: '', afterId });
        setProject(response.project);
        setDirtyIds(new Set(response.dirtyIds));
        setStatus('Segment added. Write some text, then generate speech.');
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        setMutating(false);
      }
    },
    [flushPendingEdits, locked],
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
        setProject(response.project);
        setDirtyIds(new Set(response.dirtyIds));
        setStatus('Segment deleted.');
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        setMutating(false);
      }
    },
    [flushPendingEdits, locked, project],
  );

  const handleMove = useCallback(
    async (id: string, direction: 'up' | 'down') => {
      if (locked) return;
      setMutating(true);
      setActionError(null);
      try {
        await flushPendingEdits();
        const response = await api.moveSegment(id, direction);
        setProject(response.project);
        setDirtyIds(new Set(response.dirtyIds));
        setStatus('Segment order updated — timeline recalculated.');
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        setMutating(false);
      }
    },
    [flushPendingEdits, locked],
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
      setProject(response.project);
      setDirtyIds(new Set(response.dirtyIds));
      setTitleDraft(response.project.title);
      setStatus('Title saved.');
    } catch (error) {
      setActionError(errorMessage(error));
      setTitleDraft(project.title);
    } finally {
      setMutating(false);
    }
  }, [flushPendingEdits, locked, project, titleDraft]);

  const handleFpsChange = useCallback(
    async (fps: number) => {
      if (locked) return;
      setMutating(true);
      setActionError(null);
      try {
        await flushPendingEdits();
        const response = await api.updateProject({ fps });
        setProject(response.project);
        setDirtyIds(new Set(response.dirtyIds));
        setStatus(`Project fps set to ${response.project.fps} — timeline frames recalculated.`);
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        setMutating(false);
      }
    },
    [flushPendingEdits, locked],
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

    if (!config || !project) {
      return <div className="fatal">Loading project…</div>;
    }

    const studioUrl = `${window.location.protocol}//${window.location.hostname}:3000`;
    const fpsOptions = Array.from(new Set([24, 30, 60, project.fps])).sort((a, b) => a - b);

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
          <section className="editor-pane" aria-label="Essay segments">
            <div className="pane-toolbar">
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
                {bulkGenerating ? 'Generating…' : `Generate all dirty (${dirtyCount})`}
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

          <aside className="preview-pane" aria-label="Preview">
            <PreviewPanel project={project} dirtyIds={dirtyIds} />
          </aside>
        </main>

        <footer className="statusbar">
          <span className="status-message">{status}</span>
          <span>
            {saving ? 'Saving…' : `${dirtyIds.size} dirty · ${project.segments.length} segments`}
          </span>
        </footer>
      </>
    );
  };

  return <div className="app-shell">{renderBody()}</div>;
};
