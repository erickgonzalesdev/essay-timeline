# Essay Timeline (Remotion prototype)

Write/edit a video essay as discrete text segments; speech is generated per
segment, and the video timeline is driven by those audio durations. No
AI-generated images or video — only TTS audio and slots for your own
footage/images/graphics.

The source of truth is [`data/project.json`](data/project.json). Generated audio
is cached content-addressed in `public/audio/` by a hash of `(provider, voiceId, text)`.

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
pnpm check        # TypeScript check
pnpm test         # Vitest unit + API integration tests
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

Segments without generated audio take zero frames and are left off the timeline
until speech exists. Editing text does not delete the old audio; it stays on the
timeline (marked `stale`) until you regenerate, then updates in place.

## Architecture

```
data/project.json        single source of truth (Project/Segment model)
public/audio/            cached generated audio files (content-addressed)
public/visuals/          put your own images/footage here
server/
  project-store.ts       JSON read + serialized, atomic writes
  audio-cache.ts         hash(text, voiceId, provider), dirty detection
  audio-duration.ts      MP3 frame / WAV header duration measurement
  speech-service.ts      generate/cache/measure + update only audio fields
  api.ts                 /api/* middleware used by Vite dev + preview
  runtime.ts             env -> store/provider/publicDir
  tts/
    types.ts             TtsProvider interface
    edge.ts              Microsoft Edge TTS (default, online)
    tone.ts              offline beep placeholder (not speech)
    index.ts             provider registry
src/shared/timeline.ts   buildTimeline(): speech durations -> frames
src/remotion/
  Root.tsx               Composition with calculateMetadata from project.json
  EssayVideo.tsx         <Sequence> per segment + <Audio> + VisualSlot
  VisualSlot.tsx         ← put your own footage/images/graphics here
src/editor/              React editor + Remotion <Player> live preview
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

## Adding visuals

Open [`src/remotion/VisualSlot.tsx`](src/remotion/VisualSlot.tsx). Each segment
renders its slot component inside that segment's speech `<Sequence>`, so
anything you place there is automatically timed to the narration. Replace the
placeholder with `<Img>` / `<OffthreadVideo>` using files from
`public/visuals/` (or branch by `segment.id` / `index`). No AI image/video
generation is involved anywhere.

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
- **Timeline quantization**: sequence boundaries are rounded from cumulative
  seconds (not summed per-segment rounded frames), so rounding never
  accumulates drift. Total frames = `round(totalSeconds × fps)`.
- **Concurrency**: speech generation for a batch runs sequentially (simple,
  safe JSON updates); each segment result is persisted as it completes.
- **UI**: intentionally minimal terminal-flavoured editor (inspired by the
  shell conventions of `suite` / `bitmagnet-ui`) rather than a full design
  system; core functionality came first.
- **Auto-generated audio caching**: `public/audio/` is a cache, but the sample
  project's generated audio is kept in the workspace so the demo plays
  immediately after checkout.
