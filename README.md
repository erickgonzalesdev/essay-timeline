# Essay Timeline (Remotion prototype)

Write/edit a video essay as discrete text segments; speech is generated per
segment, and the narration timeline is driven by those audio durations. The
same editor is also a small non-linear video timeline: drop your own footage
and images onto V1/V2, trim and move clips, and layer the generated speech
underneath. No AI-generated images or video — only TTS audio and user-supplied
media.

The source of truth is [`data/project.json`](data/project.json). Generated audio
is cached content-addressed in `public/audio/` by a hash of `(provider, voiceId, text)`;
uploaded footage/images live in `public/media/` and are referenced from the project file.

## Quick start

Requires Node 22 and pnpm.

```sh
pnpm install
pnpm dev          # editor + live Remotion Player preview at http://localhost:5173
```

In a second terminal, optionally open Remotion Studio (renders the same
composition reading `data/project.json`):

```sh
pnpm studio       # http://localhost:3000
```

Other commands:

```sh
pnpm tts          # generate speech for all dirty segments from the CLI
pnpm tts --force  # re-synthesize everything (ignores cache)
pnpm render       # generate dirty speech, then render out/essay.mp4
pnpm api          # standalone JSON+TTS API server (no Vite UI), default 127.0.0.1:5173
pnpm check        # TypeScript check
pnpm test         # Vitest unit + API integration tests
pnpm test:blender # Blender add-on unit tests (needs Python 3.10+, stdlib only)
pnpm build        # typecheck + Vite production build
```

### NixOS

NixOS cannot execute the generic dynamically-linked binaries that pnpm
(normally) downloads for its `packageManager` pin and that Remotion ships for
Chrome/FFmpeg. Two affordances are included:

- `pnpm-workspace.yaml` sets `pmOnFail: ignore`, so `pnpm install` and
  `pnpm dev` work in your normal shell using the nixpkgs-provided pnpm instead
  of downloading pnpm's own binary.
- `flake.nix` / `shell.nix` provide a `buildFHSEnv` dev shell with Node 22,
  pnpm and the libraries Chromium/Remotion's shipped binaries need. Use it for
  `pnpm studio` and `pnpm render` (or for everything):

```sh
nix develop       # or: nix-shell
pnpm install
pnpm dev
pnpm render
```

Remotion downloads its own Chrome Headless Shell on first render into
`node_modules/.remotion/`; inside the FHS shell it runs normally. If your
system already sets `programs.nix-ld.enable = true`, the plain shell works too.

## Core loop

1. **Edit** a segment in the editor. Edits autosave to `data/project.json`
   (debounced + on blur) and the segment is marked `dirty` because its stored
   audio path no longer matches the hash of its text + voice.
2. **Generate speech** for that segment, or “Generate all dirty”. Only dirty
   segments call the TTS provider; cached audio for unchanged text is reused
   without a network request.
3. The generated file is written to `public/audio/<hash>.<ext>`, its duration is
   measured from the audio bytes and stored on the segment, and the Remotion
   `<Sequence>` start frames are recalculated.
4. Segments after the edited one keep their audio but shift to new start frames;
   the live `<Player>` preview and Remotion Studio/CLI reflect the new timeline.
5. **Play** per-segment audio in each card, or scrub the live preview.
6. **Edit visuals on the timeline**: use **+ Add media** or drop video/image
   files onto V1 (base) or V2 (overlay). Clips land at the playhead (or the
   drop position), and can be dragged to move, trimmed from either edge, or
   adjusted precisely in the Inspector (start, duration, source in, track, fit,
   mute, volume). Edges snap to the playhead, speech boundaries, and other clip
   edges.
7. **Click an A1 speech block** on the timeline to jump to that segment in the
   script panel and edit its text/voice. Regenerating speech recalculates the
   downstream narration timing while visual clips stay at their absolute times.

Segments without generated audio take zero frames and are left off the narration
track until speech exists. Editing text does not delete the old audio; it stays
on the timeline (marked `dirty`/dashed) until you regenerate, then updates in
place. The composition is as long as the longer of the narration or the visual
clips, so you can add B-roll or images before or after the spoken essay.

## Architecture

```
data/project.json        single source of truth (Project/Segment/VisualClip model)
public/audio/            cached generated audio files (content-addressed)
public/media/            uploaded footage/images referenced by visual clips
blender/
  essay_timeline.py      optional Blender VSE add-on (script panel + timeline sync)
  tests/                 pure planning/ripple + fake-Blender 4.5/5.1 VSE tests
server/
  project-store.ts       JSON read + serialized, atomic writes
  audio-cache.ts         hash(text, voiceId, provider), dirty detection
  audio-duration.ts      MP3 frame / WAV header duration measurement
  speech-service.ts      generate/cache/measure + update only audio fields
  api.ts                 /api/* middleware used by Vite dev + preview (incl. media uploads)
  runtime.ts             env -> store/provider/publicDir
  tts/
    types.ts             TtsProvider interface
    edge.ts              Microsoft Edge TTS (default, online)
    tone.ts              offline beep placeholder (not speech)
    index.ts             provider registry
src/shared/
  timeline.ts            buildTimeline(): speech durations + absolute visual clips -> frames
  types.ts               Project / Segment / VisualClip models
src/remotion/
  Root.tsx               Composition with calculateMetadata from project.json
  EssayVideo.tsx         <Sequence> per visual clip + narration <Audio>
src/editor/
  App.tsx                state, autosave, speech + media + clip actions
  SegmentCard.tsx        script segment editor
  PreviewPanel.tsx       Remotion <Player> program monitor + transport controls
  Timeline.tsx           ruler, V2/V1/A1 tracks, scrubbing, drag/trim/snap, drop upload
  Inspector.tsx          selected clip/segment properties and actions
  media.ts               browser-side video duration probing for new uploads
  api.ts / types.ts / styles.css
scripts/api-server.ts    standalone HTTP server for the same API (Blender/headless use)
scripts/generate.ts      CLI speech generation (used by pnpm tts/render)
tests/                   Vitest: timeline, durations, cache, service, API
```

### API (served by Vite dev/preview middleware)

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/config` | active provider, voices, default voice |
| GET | `/api/project` | project + `dirtyIds` |
| PATCH | `/api/project` | update `{ title?, fps? }` |
| POST | `/api/segments` | add `{ text?, afterId? }` |
| PATCH | `/api/segments/:id` | update `{ text?, voiceId? }` |
| DELETE | `/api/segments/:id` | remove segment |
| POST | `/api/segments/:id/move` | `{ direction: 'up' \| 'down' }` |
| POST | `/api/speech` | generate `{ ids?, force? }`; omit `ids` for all dirty |
| POST | `/api/media?filename=...` | raw binary upload (video/image), returns `{ media }` in `public/media/` |
| POST | `/api/clips` | add a visual clip `{ kind, name, src, duration, start?, sourceStart?, track?, fit?, muted?, volume? }` |
| PATCH | `/api/clips/:id` | update clip properties (`name`, `start`, `duration`, `sourceStart`, `track`, `fit`, `muted`, `volume`) |
| DELETE | `/api/clips/:id` | remove a visual clip |

## Swapping TTS providers

The default provider is **Edge TTS** via `node-edge-tts` (requires network).
Set environment variables before starting the editor/CLI:

| Variable | Default | Purpose |
| --- | --- | --- |
| `TTS_PROVIDER` | `edge` | `edge` or `tone` (offline placeholder beep — not speech) |
| `TTS_VOICE` | provider default (`en-US-AriaNeural`) | default voice for new segments/CLI |
| `TTS_TIMEOUT_MS` | `120000` | Edge TTS request timeout |
| `PROJECT_FILE` | `data/project.json` | alternate project path |
| `PUBLIC_DIR` | `public` | alternate public dir for audio files |
| `REMOTION_BROWSER_EXECUTABLE` | Remotion-managed | use an existing Chrome/Chromium for render |

To add a provider (ElevenLabs, local model, etc.): implement `TtsProvider` in
`server/tts/`, register it in `server/tts/index.ts`, and select it with
`TTS_PROVIDER`. Since cache keys include provider id + voice + text, switching
providers marks existing segments dirty rather than reusing incompatible audio.

Example offline smoke test:

```sh
TTS_PROVIDER=tone pnpm tts
TTS_PROVIDER=tone pnpm dev
```

## Adding visuals on the timeline

No code or slot file is needed for normal footage/images. In the editor:

1. Click **+ Add media** (pick V1 or V2 first) or drag video/image files from
   your file manager and drop them onto the V1 or V2 track. Files upload to
   `public/media/`, their duration is probed in the browser (images default to
   5s), and a `VisualClip` is appended to `data/project.json`.
2. Drag a clip horizontally to move it between absolute timeline times; drag
   its left/right edge to trim. Trim-start on a video also advances its source
   in-point. Snapping uses the playhead, speech segment boundaries, and other
   clip edges.
3. Select a clip to edit exact values in the Inspector: start, duration,
   source in, track (V1 base / V2 overlay), fit (cover/contain), mute and
   volume. Select Remove clip (or delete via the Inspector) to drop it from the
   timeline — the uploaded file stays in `public/media/`.
4. Click an A1 narration block or a script card to open that segment in the
   Inspector; edit text in the script panel, change voice, and generate /
   regenerate speech. The document timeline and the Remotion composition update
   immediately.

Supported upload formats: MP4/WebM/MOV/OGV video and PNG/JPEG/WebP/GIF/AVIF/SVG
images (up to 300 MB per file). In the Remotion composition, V1 clips render
first, V2 overlays render on top, and generated narration is layered as `<Audio>`
sequences at cumulative speech start frames. Because clips reference files under
`public/`, `pnpm render` includes the edited visuals and narration directly.
No AI image/video generation is involved anywhere.

## Optional Blender VSE add-on

The repo also includes an optional Blender Video Sequence Editor add-on
(`blender/essay_timeline.py`, Blender 4.5+ / 5.x) for people who want a
full NLE for B-roll while keeping the essay script, cached TTS, and
duration-driven narration timing as the source of truth. Blender is not
required for the browser editor or Remotion render.

1. Start the API server (the Vite dev server already includes it, or run the
   standalone server):

   ```sh
   pnpm dev                         # UI + API on http://127.0.0.1:5173
   # or, without the browser editor:
   API_PORT=5173 pnpm api          # standalone API server
   ```

2. In Blender: **Edit → Preferences → Add-ons → Install from Disk…**, pick
   `blender/essay_timeline.py`, and enable **Essay Timeline**.
3. In the Video Sequencer, open the sidebar (**N**) and choose the **Essay**
   tab. Set **Project Root** to this repo checkout (the folder containing
   `data/project.json` and `public/`; the API server must serve the same
   project). **API URL** defaults to `http://127.0.0.1:5173`; change it if you
   set `API_PORT`/`PORT`.
4. Click **Refresh** to load segments. Select a segment to edit its text, then
   **Save & Generate** to regenerate only that segment's speech and update its
   timing. **Generate Dirty Speech** regenerates all dirty segments. Add,
   delete, and reorder segments from the panel as well.
5. **Sync Timeline** inserts/updates managed narration strips on locked
   **channel 32**, sets each strip's duration from the measured audio, and
   ripples visual strips on other channels when downstream narration timing
   changes. Clicking a narration strip selects its segment (click Refresh to
   reload the panel if the script text is edited in the browser).

Narration strips are tagged and locked; add your own footage, images, and
graphics on other channels. On NixOS, `nix shell nixpkgs#blender` gives you a
Blender build to try the add-on with.

Speech files come from the same cached TTS API
used by the web editor (`data/project.json` + `public/audio/`). The add-on does
not require external Python packages. Its pure planning/ripple logic and both
Blender 4.5 (strips) and Blender 5.x (strips/sequences) APIs are covered by
`pnpm test:blender`; interactive Blender smoke testing is still recommended
before relying on it for a production edit.

## Design notes / trade-offs

- **Single package, Vite middleware API**: keeps the prototype fast to run with
  one dev server and no separate backend process. The same handler also runs
  under `vite preview`.
- **Source of truth is the JSON file**: easy to edit externally; `project-store`
  reads fresh from disk, serializes mutations, and writes atomically. Remotion
  Studio/CLI read the file at bundle time, so external/editor changes trigger a
  Studio refresh; the embedded `<Player>` updates instantaneously from React
  state.
- **Dirty = hash mismatch**: `audioPath` itself encodes the cache key
  (`audio/<hash>.<ext>`), so no extra fields are needed in the `Segment` model.
  Provider id is included in the hash to keep provider outputs separate.
- **Timeline quantization**: narration sequence boundaries are rounded from
  cumulative seconds (not summed per-segment rounded frames), so rounding never
  accumulates drift. Visual clips independently map absolute seconds to frames.
  Total seconds = max(narration end, visual clip ends); total frames =
  `max(1, round(totalSeconds × fps))`.
- **Independent tracks**: speech is sequential and duration-driven; visual clips
  are absolute-positioned, so adding/trimming footage does not disturb speech
  timing and regenerating speech does not move the visuals.
- **Media storage**: uploads are written directly to `public/media/` by the Vite
  middleware API and served at `/media/...` in the editor; the Remotion CLI uses
  `staticFile()` so the same project JSON renders standalone.
- **Concurrency**: speech generation for a batch runs sequentially (simple,
  safe JSON updates); each segment result is persisted as it completes.
- **UI**: intentionally minimal terminal-flavoured editor (inspired by the
  shell conventions of `suite` / `bitmagnet-ui`) rather than a full design
  system; core functionality came first.
- **Auto-generated audio caching**: `public/audio/` is a cache, but the sample
  project's generated audio is kept in the workspace so the demo plays
  immediately after checkout.
