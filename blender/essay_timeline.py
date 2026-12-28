"""
Essay Timeline for Blender's Video Sequence Editor.

This is a small Blender add-on rather than a custom editor: Blender provides
the full NLE UI, while the script segments and cached speech stay in
data/project.json and the existing local TTS HTTP API.

Workflow:
  * Run `pnpm api` (or `pnpm dev`) in the essay-timeline repository.
  * Open Blender, switch to the Video Sequencer, open the Sidebar (N) and use
    the "Essay" tab to refresh segments, edit text, and generate speech.
  * Generated speech is placed on a locked, managed narration channel (32).
    Visuals are added normally on any other channel.
  * When a segment's duration changes, all non-managed strips (visuals,
    extra audio, etc.) after the changed segment are shifted downstream so
    they stay in sync.

Compatibility: written for Blender 4.5 LTS and 5.x. Blender 5.1 renamed the
VSE strip time properties; the helpers below use the new properties when
available and fall back to the old ones.
"""

import json
import math
import os
import textwrap
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable

bpy: Any = None
try:  # Allow importing the pure planning/API helpers in tests without Blender.
    import bpy as _bpy  # type: ignore[import-not-found]
    bpy = _bpy
except ImportError:  # pragma: no cover - exercised only outside Blender
    bpy = None

bl_info = {
    "name": "Essay Timeline (Script -> TTS -> VSE)",
    "author": "Essay Timeline",
    "version": (0, 1, 0),
    "blender": (4, 5, 0),
    "location": "Video Sequencer > Sidebar (N) > Essay",
    "description": "Edit essay segments, generate cached TTS speech, and ripple narration strips in the VSE",
    "category": "Sequencer",
}

DEFAULT_API_URL = "http://127.0.0.1:5173"
BASE_FRAME = 1
SPEECH_CHANNEL = 32
STATE_KEY = "essay_timeline_state"


class EssayError(RuntimeError):
    """A user-facing error from the API client or VSE sync."""


# ---------------------------------------------------------------------------
# Pure timeline planning (no bpy required)
# ---------------------------------------------------------------------------


def frame_round(value: float) -> int:
    """Match JavaScript Math.round for non-negative numbers (half away from 0)."""
    return int(math.floor(float(value) + 0.5))


def segment_has_usable_audio(segment: dict[str, Any]) -> bool:
    audio_path = segment.get("audioPath")
    duration = segment.get("duration")
    return (
        isinstance(audio_path, str)
        and len(audio_path) > 0
        and isinstance(duration, (int, float))
        and not isinstance(duration, bool)
        and math.isfinite(float(duration))
        and float(duration) > 0
    )


def build_segment_plan(project: dict[str, Any], base_frame: int = BASE_FRAME) -> dict[str, Any]:
    """Build cumulative narration timing from segment audio durations.

    Boundaries are rounded once from cumulative seconds, matching the
    Remotion timeline's quantization so frames never accumulate rounding drift.
    Segments without usable audio take zero frames but are still represented
    so ripple matching can detect when they gain audio later.
    """
    fps_value = project.get("fps", 30)
    if isinstance(fps_value, bool) or not isinstance(fps_value, (int, float)):
        fps_value = 30
    fps = int(frame_round(float(fps_value)))
    if fps <= 0:
        fps = 30

    cursor_seconds = 0.0
    entries: list[dict[str, Any]] = []

    for index, segment in enumerate(project.get("segments") or []):
        if not isinstance(segment, dict):
            continue
        segment_id = str(segment.get("id", f"seg-{index}"))
        text = str(segment.get("text", ""))
        if segment_has_usable_audio(segment):
            duration = float(segment["duration"])
            audio_path = str(segment["audioPath"])
            start_seconds = cursor_seconds
            end_seconds = start_seconds + duration
            start_frame = base_frame + frame_round(start_seconds * fps)
            end_frame = base_frame + frame_round(end_seconds * fps)
            if end_frame <= start_frame:
                end_frame = start_frame + 1
            cursor_seconds = end_seconds
            entries.append(
                {
                    "id": segment_id,
                    "index": index,
                    "text": text,
                    "has_audio": True,
                    "audio_path": audio_path,
                    "duration": duration,
                    "start_frame": start_frame,
                    "end_frame": end_frame,
                    "start_seconds": start_seconds,
                    "end_seconds": end_seconds,
                }
            )
        else:
            boundary = base_frame + frame_round(cursor_seconds * fps)
            entries.append(
                {
                    "id": segment_id,
                    "index": index,
                    "text": text,
                    "has_audio": False,
                    "audio_path": None,
                    "duration": None,
                    "start_frame": boundary,
                    "end_frame": boundary,
                    "start_seconds": cursor_seconds,
                    "end_seconds": cursor_seconds,
                }
            )

    total_seconds = cursor_seconds
    total_frames = frame_round(total_seconds * fps)
    return {
        "fps": fps,
        "base_frame": base_frame,
        "segments": entries,
        "total_seconds": total_seconds,
        "total_frames": total_frames,
        "total_end_frame": base_frame + total_frames,
    }


def make_timeline_state(plan: dict[str, Any]) -> dict[str, Any]:
    """Serializable snapshot used to compute ripple shifts on the next sync."""
    return {
        "version": 1,
        "fps": int(plan["fps"]),
        "base_frame": int(plan["base_frame"]),
        "total_end_frame": int(plan["total_end_frame"]),
        "segments": [
            {
                "id": entry["id"],
                "start_frame": int(entry["start_frame"]),
                "end_frame": int(entry["end_frame"]),
                "has_audio": bool(entry["has_audio"]),
            }
            for entry in plan["segments"]
        ],
    }


def parse_scene_state(scene: Any) -> dict[str, Any] | None:
    try:
        raw = scene.get(STATE_KEY)
    except Exception:
        raw = getattr(scene, STATE_KEY, None)
    if not raw:
        return None
    if isinstance(raw, dict):
        data = raw
    else:
        try:
            data = json.loads(str(raw))
        except (TypeError, ValueError):
            return None
    if not isinstance(data, dict) or not isinstance(data.get("segments"), list):
        return None
    return data


def compute_visual_shift(
    old_state: dict[str, Any],
    new_plan: dict[str, Any],
    old_frame: int,
) -> int:
    """Return how many frames a non-managed strip at old_frame should move.

    The old timeline's segment-end boundaries are mapped to the new timeline.
    A strip that starts at or after an old boundary moves to the corresponding
    new boundary, so:
      * changing a segment's duration shifts everything after that segment;
      * inserting a segment shifts everything after the insertion point;
      * deleting a segment pulls everything after the deleted segment earlier;
      * strips before / inside an edited segment keep their position, and a
        strip starting exactly at the edited segment's end is downstream.

    In ambiguous reorder cases, the next old segment that still exists in the
    new order anchors the boundary; users can adjust rare edge cases manually.
    """
    old_segments = old_state.get("segments") or []
    if not old_segments:
        return 0

    new_by_id = {entry["id"]: entry for entry in new_plan.get("segments") or []}
    new_total_end = int(new_plan.get("total_end_frame", 0))

    last_index: int | None = None
    for index, old_segment in enumerate(old_segments):
        end_frame = int(old_segment.get("end_frame", 0))
        if end_frame <= old_frame:
            last_index = index
        else:
            break

    if last_index is None:
        return 0

    old_boundary = int(old_segments[last_index].get("end_frame", 0))
    mapped_boundary = new_total_end
    for next_old in old_segments[last_index + 1 :]:
        next_new = new_by_id.get(next_old.get("id"))
        if next_new is not None:
            mapped_boundary = int(next_new.get("start_frame", mapped_boundary))
            break
    return mapped_boundary - old_boundary


# ---------------------------------------------------------------------------
# Blender VSE strip compatibility helpers
# ---------------------------------------------------------------------------


def _strip_get(strip: Any, key: str, default: Any = None) -> Any:
    try:
        getter = getattr(strip, "get", None)
        if callable(getter):
            value = getter(key, default)
            return default if value is None else value
    except Exception:
        pass
    try:
        value = strip[key]
        return default if value is None else value
    except Exception:
        return default


def is_managed_strip(strip: Any) -> bool:
    return bool(_strip_get(strip, "essay_managed", False))


def managed_segment_id(strip: Any) -> str:
    return str(_strip_get(strip, "essay_segment_id", "") or "")


def get_strip_start(strip: Any) -> int:
    """Displayed start frame of a strip on the timeline."""
    if hasattr(strip, "left_handle"):
        return int(round(float(strip.left_handle)))
    if hasattr(strip, "frame_final_start"):
        return int(round(float(strip.frame_final_start)))
    return int(round(float(strip.frame_start)))


def get_strip_end(strip: Any) -> int:
    """First frame after a strip's displayed end."""
    if hasattr(strip, "right_handle"):
        return int(round(float(strip.right_handle)))
    if hasattr(strip, "frame_final_end"):
        return int(round(float(strip.frame_final_end)))
    if hasattr(strip, "frame_final_start") and hasattr(strip, "frame_final_duration"):
        return int(round(float(strip.frame_final_start) + float(strip.frame_final_duration)))
    if hasattr(strip, "frame_start") and hasattr(strip, "frame_final_duration"):
        return int(round(float(strip.frame_start) + float(strip.frame_final_duration)))
    return get_strip_start(strip)


def set_strip_start(strip: Any, frame: int) -> None:
    """Move a strip as a whole so its content starts at frame."""
    target = int(round(frame))
    # Blender 5.1+: frame_start was renamed content_start.
    if hasattr(strip, "content_start"):
        try:
            strip.content_start = target
            return
        except Exception:
            pass
    if hasattr(strip, "frame_start"):
        strip.frame_start = target
        return
    raise EssayError("Unsupported Blender strip API: cannot set a strip start frame")


def get_strip_container(scene: Any) -> Any:
    sequence_editor = getattr(scene, "sequence_editor", None)
    if sequence_editor is None:
        create = getattr(scene, "sequence_editor_create", None)
        if callable(create):
            create()
        sequence_editor = getattr(scene, "sequence_editor", None)
    if sequence_editor is None:
        raise EssayError(
            "Could not create a Video Sequence Editor. Open the Video Sequencer workspace first."
        )
    # Blender 5.0 renamed sequences -> strips.
    if hasattr(sequence_editor, "strips"):
        return sequence_editor.strips
    if hasattr(sequence_editor, "sequences"):
        return sequence_editor.sequences
    raise EssayError("Unsupported Blender version: sequence editor has neither strips nor sequences")


def configure_scene_defaults(scene: Any, project: dict[str, Any], fps: int) -> None:
    """Apply sensible VSE/MP4 defaults when creating a fresh essay timeline."""
    render = getattr(scene, "render", None)
    if render is None:
        return
    try:
        render.resolution_x = 1920
        render.resolution_y = 1080
        render.resolution_percentage = 100
    except Exception:
        pass
    try:
        render.fps = int(fps)
        render.fps_base = 1.0
    except Exception:
        pass
    try:
        render.use_sequencer = True
    except Exception:
        pass
    try:
        render.image_settings.file_format = "FFMPEG"
        ffmpeg = render.ffmpeg
        ffmpeg.format = "MPEG4"
        ffmpeg.codec = "H264"
        ffmpeg.constant_rate_factor = "HIGH"
        ffmpeg.audio_codec = "AAC"
        ffmpeg.audio_bitrate = 192
        ffmpeg.audio_mixrate = 48000
    except Exception:
        # Render settings vary slightly across Blender builds; timing sync
        # should never fail just because an output preset could not be set.
        pass
    try:
        if not render.filepath or render.filepath in ("/tmp/", "//"):
            render.filepath = "//out/essay_blender.mp4"
    except Exception:
        pass


def sync_timeline(
    scene: Any,
    project: dict[str, Any],
    resolve_audio_path: Callable[[str], str],
    *,
    base_frame: int = BASE_FRAME,
    speech_channel: int = SPEECH_CHANNEL,
    configure_render: bool = True,
) -> dict[str, Any]:
    """Create/update managed speech strips and ripple user strips.

    .blend owns visuals; project JSON owns script/speech. Managed narration
    strips are identified by custom properties rather than names, placed on a
    reserved channel, and locked against accidental moves.
    """
    plan = build_segment_plan(project, base_frame)
    fps = int(plan["fps"])
    render = getattr(scene, "render", None)
    if render is not None:
        try:
            render.fps = fps
            render.fps_base = 1.0
        except Exception:
            pass

    old_state = parse_scene_state(scene)
    strips = get_strip_container(scene)
    initial_strip_list = list(strips)
    first_setup = old_state is None and not initial_strip_list

    # Preflight all audio paths before mutating the scene.
    resolved_paths: dict[str, str] = {}
    for entry in plan["segments"]:
        if entry["has_audio"]:
            resolved_paths[entry["id"]] = resolve_audio_path(entry["audio_path"])

    managed_by_id: dict[str, Any] = {}
    orphan_managed: list[Any] = []
    for strip in initial_strip_list:
        if not is_managed_strip(strip):
            continue
        segment_id = managed_segment_id(strip)
        if not segment_id or segment_id in managed_by_id:
            orphan_managed.append(strip)
            continue
        managed_by_id[segment_id] = strip

    targets = {entry["id"]: entry for entry in plan["segments"] if entry["has_audio"]}
    removed = 0
    for segment_id, strip in list(managed_by_id.items()):
        entry = targets.get(segment_id)
        stored_audio = str(_strip_get(strip, "essay_audio_path", "") or "")
        if entry is None or stored_audio != entry["audio_path"]:
            strips.remove(strip)
            del managed_by_id[segment_id]
            removed += 1
    for strip in orphan_managed:
        strips.remove(strip)
        removed += 1

    # Ripple non-managed strips before inserting/moving managed strips.
    shifted = 0
    if old_state is not None and int(old_state.get("fps", -1)) == fps:
        for strip in list(strips):
            if is_managed_strip(strip):
                continue
            try:
                start = get_strip_start(strip)
            except Exception:
                continue
            delta = compute_visual_shift(old_state, plan, start)
            if delta:
                set_strip_start(strip, max(base_frame, start + delta))
                shifted += 1

    created = 0
    updated = 0
    for entry in plan["segments"]:
        if not entry["has_audio"]:
            continue
        segment_id = entry["id"]
        absolute_path = resolved_paths[segment_id]
        strip = managed_by_id.get(segment_id)
        if strip is None:
            try:
                strip = strips.new_sound(
                    f"Speech: {segment_id}",
                    absolute_path,
                    speech_channel,
                    int(entry["start_frame"]),
                )
            except Exception as exc:
                raise EssayError(
                    f"Could not add speech strip for {segment_id} ({absolute_path}): {exc}"
                ) from exc
            created += 1
        else:
            updated += 1
            set_strip_start(strip, int(entry["start_frame"]))
        try:
            strip.channel = speech_channel
        except Exception:
            pass
        try:
            strip.lock = True
        except Exception:
            pass
        strip["essay_managed"] = True
        strip["essay_segment_id"] = segment_id
        strip["essay_audio_path"] = entry["audio_path"]
        managed_by_id[segment_id] = strip

    max_end = int(plan["total_end_frame"])
    final_strip_list = list(strips)
    for strip in final_strip_list:
        try:
            strip_end = get_strip_end(strip)
        except Exception:
            continue
        if strip_end > max_end:
            max_end = strip_end
    try:
        scene.frame_start = int(base_frame)
        scene.frame_end = max(int(base_frame), int(max_end) - 1)
    except Exception:
        pass

    if first_setup and configure_render:
        configure_scene_defaults(scene, project, fps)

    try:
        scene[STATE_KEY] = json.dumps(make_timeline_state(plan))
    except Exception as exc:
        raise EssayError(f"Could not save timeline sync state on the scene: {exc}") from exc

    return {
        "plan": plan,
        "created": created,
        "updated": updated,
        "removed": removed,
        "shifted": shifted,
        "total_strips": len(final_strip_list),
    }


# ---------------------------------------------------------------------------
# Local TTS server client
# ---------------------------------------------------------------------------


class EssayApiClient:
    def __init__(self, base_url: str, timeout: float = 20.0) -> None:
        self.base_url = (base_url or DEFAULT_API_URL).rstrip("/")
        self.timeout = timeout

    def _request(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        timeout: float | None = None,
    ) -> dict[str, Any]:
        url = self.base_url + path
        data = None
        headers = {"Accept": "application/json"}
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=timeout or self.timeout) as response:
                raw = response.read()
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                payload = json.loads(exc.read().decode("utf-8"))
                detail = str(payload.get("error") or "")
            except Exception:
                detail = ""
            message = f"TTS API {method} {path} failed ({exc.code})"
            if detail:
                message += f": {detail}"
            raise EssayError(message) from exc
        except urllib.error.URLError as exc:
            raise EssayError(
                f"Cannot reach the local TTS server at {self.base_url} ({exc.reason}). "
                "Run `pnpm api` (or `pnpm dev`) in the essay-timeline repository."
            ) from exc
        except TimeoutError as exc:
            raise EssayError(f"TTS API {method} {path} timed out.") from exc
        try:
            payload = json.loads(raw.decode("utf-8")) if raw else {}
        except ValueError as exc:
            raise EssayError(f"TTS API {method} {path} returned invalid JSON.") from exc
        if not isinstance(payload, dict):
            raise EssayError(f"TTS API {method} {path} returned an unexpected payload.")
        return payload

    def get_project(self) -> dict[str, Any]:
        return self._request("GET", "/api/project")

    def patch_segment(self, segment_id: str, fields: dict[str, Any]) -> dict[str, Any]:
        quoted = urllib.parse.quote(segment_id, safe="")
        return self._request("PATCH", f"/api/segments/{quoted}", fields)

    def create_segment(self, text: str = "", after_id: str | None = None) -> dict[str, Any]:
        body: dict[str, Any] = {"text": text}
        if after_id:
            body["afterId"] = after_id
        return self._request("POST", "/api/segments", body)

    def delete_segment(self, segment_id: str) -> dict[str, Any]:
        quoted = urllib.parse.quote(segment_id, safe="")
        return self._request("DELETE", f"/api/segments/{quoted}")

    def move_segment(self, segment_id: str, direction: str) -> dict[str, Any]:
        quoted = urllib.parse.quote(segment_id, safe="")
        return self._request("POST", f"/api/segments/{quoted}/move", {"direction": direction})

    def generate_speech(
        self,
        ids: list[str] | None = None,
        force: bool = False,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {"force": force}
        if ids is not None:
            body["ids"] = ids
        # Edge TTS can legitimately take a minute or more for a batch.
        return self._request("POST", "/api/speech", body, timeout=600.0)


# ---------------------------------------------------------------------------
# Add-on state, path resolution, and UI (Blender only)
# ---------------------------------------------------------------------------


def load_cache(scene: Any) -> dict[str, Any]:
    raw = getattr(scene, "essay_segments_json", "") or ""
    if not raw:
        return {"project": None, "dirtyIds": []}
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return {"project": None, "dirtyIds": []}
    if not isinstance(data, dict):
        return {"project": None, "dirtyIds": []}
    project = data.get("project")
    if not isinstance(project, dict):
        project = None
    dirty_ids = data.get("dirtyIds")
    if not isinstance(dirty_ids, list):
        dirty_ids = []
    return {"project": project, "dirtyIds": dirty_ids}


def cache_response(
    scene: Any,
    response: dict[str, Any],
    *,
    selected_id: str | None = None,
) -> dict[str, Any]:
    project = response.get("project")
    if not isinstance(project, dict):
        project = {"segments": []}
    dirty_ids = response.get("dirtyIds")
    if not isinstance(dirty_ids, list):
        dirty_ids = []
    payload = {"project": project, "dirtyIds": dirty_ids}
    try:
        scene.essay_segments_json = json.dumps(payload)
    except Exception:
        pass

    segments = project.get("segments") or []
    chosen = selected_id
    if not chosen:
        chosen = str(getattr(scene, "essay_selected_id", "") or "")
    if not any(isinstance(seg, dict) and seg.get("id") == chosen for seg in segments):
        chosen = str(segments[0].get("id", "")) if segments and isinstance(segments[0], dict) else ""
    try:
        scene.essay_selected_id = chosen or ""
        selected = next(
            (
                seg
                for seg in segments
                if isinstance(seg, dict) and seg.get("id") == scene.essay_selected_id
            ),
            None,
        )
        scene.essay_edit_text = str(selected.get("text", "")) if selected else ""
    except Exception:
        pass
    return payload


def find_selected_segment(scene: Any) -> dict[str, Any] | None:
    cache = load_cache(scene)
    project = cache.get("project") or {}
    selected_id = str(getattr(scene, "essay_selected_id", "") or "")
    if not selected_id:
        return None
    for segment in project.get("segments") or []:
        if isinstance(segment, dict) and segment.get("id") == selected_id:
            return segment
    return None


def detect_project_root(scene: Any) -> str | None:
    explicit = str(getattr(scene, "essay_project_root", "") or "").strip()
    if explicit:
        return os.path.abspath(os.path.expanduser(explicit))

    candidates: list[str] = []
    if bpy is not None:
        try:
            if bpy.data.filepath:
                candidates.append(os.path.dirname(os.path.abspath(bpy.data.filepath)))
        except Exception:
            pass
    try:
        candidates.append(os.getcwd())
    except Exception:
        pass
    for candidate in candidates:
        if os.path.isdir(os.path.join(candidate, "public")):
            return os.path.abspath(candidate)
    return None


def make_audio_resolver(scene: Any) -> Callable[[str], str]:
    root = detect_project_root(scene)
    if root and not str(getattr(scene, "essay_project_root", "") or "").strip():
        try:
            scene.essay_project_root = root
        except Exception:
            pass

    def resolve(audio_path: str) -> str:
        if not root:
            raise EssayError(
                "Project root is not set. Set it to your essay-timeline checkout folder "
                "(the folder containing public/audio), then click Sync Timeline."
            )
        public_dir = os.path.abspath(os.path.join(root, "public"))
        relative = str(audio_path).replace("\\", "/").lstrip("/")
        target = os.path.abspath(os.path.join(public_dir, relative))
        if not (target == public_dir or target.startswith(public_dir + os.sep)):
            raise EssayError(f"Audio path escapes public/: {audio_path}")
        if not os.path.isfile(target):
            raise EssayError(
                f"Audio file not found: {target}. Generate speech first and make sure "
                "Project root points to the repository."
            )
        return target

    return resolve


def summarize_speech_results(results: list[dict[str, Any]]) -> str:
    if not results:
        return "Nothing to generate - speech is already up to date."
    generated = sum(1 for result in results if result.get("status") == "generated")
    cached = sum(1 for result in results if result.get("status") == "cached")
    errors = [result for result in results if result.get("status") == "error"]
    summary = f"Speech: {generated} generated, {cached} cached"
    if errors:
        first_error = errors[0].get("error") or "unknown error"
        summary += f", {len(errors)} failed ({first_error})"
    return summary


if bpy is not None:

    def _report_error(operator: Any, scene: Any, message: str) -> set[str]:
        scene.essay_status = f"Error: {message}"
        operator.report({"ERROR"}, message)
        return {"CANCELLED"}

    def _apply_project(scene: Any, project: dict[str, Any]) -> dict[str, Any]:
        resolver = make_audio_resolver(scene)
        return sync_timeline(
            scene,
            project,
            resolver,
            base_frame=BASE_FRAME,
            speech_channel=SPEECH_CHANNEL,
            configure_render=True,
        )

    def _sync_status(summary: dict[str, Any]) -> str:
        return (
            f"Timeline: {summary['created']} added, {summary['updated']} updated, "
            f"{summary['removed']} removed, {summary['shifted']} shifted."
        )

    class ESSAY_OT_refresh(bpy.types.Operator):
        bl_idname = "essay.refresh"
        bl_label = "Refresh Segments"
        bl_description = "Reload segments and dirty state from the local TTS server"

        def execute(self, context: Any) -> set[str]:
            scene = context.scene
            client = EssayApiClient(scene.essay_api_url)
            try:
                response = client.get_project()
                payload = cache_response(scene, response)
                count = len((payload.get("project") or {}).get("segments") or [])
                scene.essay_status = f"Loaded {count} segment(s)."
            except EssayError as exc:
                return _report_error(self, scene, str(exc))
            return {"FINISHED"}

    class ESSAY_OT_sync_timeline(bpy.types.Operator):
        bl_idname = "essay.sync_timeline"
        bl_label = "Sync Timeline from Script"
        bl_description = (
            "Reload project JSON and add/update narration strips, shifting downstream visuals"
        )

        def execute(self, context: Any) -> set[str]:
            scene = context.scene
            client = EssayApiClient(scene.essay_api_url)
            try:
                response = client.get_project()
                cache_response(scene, response)
                summary = _apply_project(scene, response.get("project") or {})
                scene.essay_status = _sync_status(summary)
            except EssayError as exc:
                return _report_error(self, scene, str(exc))
            return {"FINISHED"}

    class ESSAY_OT_select_segment(bpy.types.Operator):
        bl_idname = "essay.select_segment"
        bl_label = "Select Segment"
        bl_description = "Select this segment for editing"

        segment_id: bpy.props.StringProperty()  # type: ignore[valid-type]

        def execute(self, context: Any) -> set[str]:
            scene = context.scene
            cache = load_cache(scene)
            project = cache.get("project") or {}
            found = None
            for segment in project.get("segments") or []:
                if isinstance(segment, dict) and segment.get("id") == self.segment_id:
                    found = segment
                    break
            if found is None:
                self.report({"WARNING"}, "Segment is not in the current cache. Refresh first.")
                return {"CANCELLED"}
            scene.essay_selected_id = self.segment_id
            scene.essay_edit_text = str(found.get("text", ""))
            return {"FINISHED"}

    class ESSAY_OT_save_text(bpy.types.Operator):
        bl_idname = "essay.save_text"
        bl_label = "Save Text"
        bl_description = "Save the edited segment text to project JSON (marks it dirty)"

        def execute(self, context: Any) -> set[str]:
            scene = context.scene
            selected = find_selected_segment(scene)
            if selected is None:
                return _report_error(self, scene, "No segment selected. Click Refresh or select one.")
            segment_id = str(selected.get("id", ""))
            edited = str(getattr(scene, "essay_edit_text", "") or "")
            if edited == str(selected.get("text", "")):
                scene.essay_status = "No text changes to save."
                return {"FINISHED"}
            client = EssayApiClient(scene.essay_api_url)
            try:
                response = client.patch_segment(segment_id, {"text": edited})
                cache_response(scene, response)
                scene.essay_status = (
                    f"Saved text for {segment_id}. Generate speech to update audio and timing."
                )
            except EssayError as exc:
                return _report_error(self, scene, str(exc))
            return {"FINISHED"}

    class ESSAY_OT_generate_selected(bpy.types.Operator):
        bl_idname = "essay.generate_selected"
        bl_label = "Save & Generate Speech"
        bl_description = "Save segment text, generate only this segment's speech, and sync timing"

        def execute(self, context: Any) -> set[str]:
            scene = context.scene
            selected = find_selected_segment(scene)
            if selected is None:
                return _report_error(self, scene, "No segment selected. Click Refresh or select one.")
            segment_id = str(selected.get("id", ""))
            edited = str(getattr(scene, "essay_edit_text", "") or "")
            local_changed = edited != str(selected.get("text", ""))
            client = EssayApiClient(scene.essay_api_url)
            try:
                if local_changed:
                    response = client.patch_segment(segment_id, {"text": edited})
                    cache_response(scene, response)
                result = client.generate_speech(ids=[segment_id])
                cache_response(scene, result)
                summary = _apply_project(scene, result.get("project") or {})
                scene.essay_status = (
                    summarize_speech_results(result.get("results") or [])
                    + " "
                    + _sync_status(summary)
                )
                if any(
                    isinstance(item, dict) and item.get("status") == "error"
                    for item in result.get("results") or []
                ):
                    self.report({"WARNING"}, scene.essay_status)
            except EssayError as exc:
                return _report_error(self, scene, str(exc))
            return {"FINISHED"}

    class ESSAY_OT_generate_dirty(bpy.types.Operator):
        bl_idname = "essay.generate_dirty"
        bl_label = "Generate Dirty Speech"
        bl_description = "Save any selected text edit, generate all dirty segments, and sync timing"

        def execute(self, context: Any) -> set[str]:
            scene = context.scene
            selected = find_selected_segment(scene)
            client = EssayApiClient(scene.essay_api_url)
            try:
                if selected is not None:
                    edited = str(getattr(scene, "essay_edit_text", "") or "")
                    if edited != str(selected.get("text", "")):
                        response = client.patch_segment(str(selected.get("id", "")), {"text": edited})
                        cache_response(scene, response)
                result = client.generate_speech()
                cache_response(scene, result)
                summary = _apply_project(scene, result.get("project") or {})
                scene.essay_status = (
                    summarize_speech_results(result.get("results") or [])
                    + " "
                    + _sync_status(summary)
                )
                if any(
                    isinstance(item, dict) and item.get("status") == "error"
                    for item in result.get("results") or []
                ):
                    self.report({"WARNING"}, scene.essay_status)
            except EssayError as exc:
                return _report_error(self, scene, str(exc))
            return {"FINISHED"}

    class ESSAY_OT_add_segment(bpy.types.Operator):
        bl_idname = "essay.add_segment"
        bl_label = "Add Segment"
        bl_description = "Add a new empty segment after the selected segment"

        def execute(self, context: Any) -> set[str]:
            scene = context.scene
            selected_id = str(getattr(scene, "essay_selected_id", "") or "") or None
            client = EssayApiClient(scene.essay_api_url)
            try:
                result = client.create_segment(text="", after_id=selected_id)
                new_segment = result.get("segment") or {}
                new_id = str(new_segment.get("id", "")) or None
                cache_response(scene, result, selected_id=new_id)
                summary = _apply_project(scene, result.get("project") or {})
                scene.essay_status = (
                    "Segment added. Write text and click Save & Generate Speech. "
                    + _sync_status(summary)
                )
            except EssayError as exc:
                return _report_error(self, scene, str(exc))
            return {"FINISHED"}

    class ESSAY_OT_delete_segment(bpy.types.Operator):
        bl_idname = "essay.delete_segment"
        bl_label = "Delete Segment"
        bl_description = "Delete the selected segment (shifts downstream visuals earlier)"

        def invoke(self, context: Any, event: Any) -> set[str]:
            confirm = getattr(context.window_manager, "invoke_confirm", None)
            if callable(confirm):
                result = confirm(self, event)
                if isinstance(result, set):
                    return {str(item) for item in result}
                return {"CANCELLED"}
            return _delete_selected(self, context)

        def execute(self, context: Any) -> set[str]:
            return _delete_selected(self, context)

    def _delete_selected(operator: Any, context: Any) -> set[str]:
        scene = context.scene
        selected = find_selected_segment(scene)
        if selected is None:
            return _report_error(operator, scene, "No segment selected.")
        segment_id = str(selected.get("id", ""))
        client = EssayApiClient(scene.essay_api_url)
        try:
            response = client.delete_segment(segment_id)
            cache_response(scene, response)
            summary = _apply_project(scene, response.get("project") or {})
            scene.essay_status = f"Deleted {segment_id}. " + _sync_status(summary)
        except EssayError as exc:
            return _report_error(operator, scene, str(exc))
        return {"FINISHED"}

    def _move_selected(operator: Any, context: Any, direction: str) -> set[str]:
        scene = context.scene
        selected = find_selected_segment(scene)
        if selected is None:
            return _report_error(operator, scene, "No segment selected.")
        segment_id = str(selected.get("id", ""))
        client = EssayApiClient(scene.essay_api_url)
        try:
            response = client.move_segment(segment_id, direction)
            cache_response(scene, response, selected_id=segment_id)
            summary = _apply_project(scene, response.get("project") or {})
            scene.essay_status = f"Moved {segment_id} {direction}. " + _sync_status(summary)
        except EssayError as exc:
            return _report_error(operator, scene, str(exc))
        return {"FINISHED"}

    class ESSAY_OT_move_segment_up(bpy.types.Operator):
        bl_idname = "essay.move_segment_up"
        bl_label = "Move Segment Up"
        bl_description = "Move the selected segment earlier and re-sync the timeline"

        def execute(self, context: Any) -> set[str]:
            return _move_selected(self, context, "up")

    class ESSAY_OT_move_segment_down(bpy.types.Operator):
        bl_idname = "essay.move_segment_down"
        bl_label = "Move Segment Down"
        bl_description = "Move the selected segment later and re-sync the timeline"

        def execute(self, context: Any) -> set[str]:
            return _move_selected(self, context, "down")

    class ESSAY_PT_main_panel(bpy.types.Panel):
        bl_idname = "ESSAY_PT_main_panel"
        bl_label = "Essay Script / Speech"
        bl_space_type = "SEQUENCE_EDITOR"
        bl_region_type = "UI"
        bl_category = "Essay"

        def draw(self, context: Any) -> None:
            layout = self.layout
            scene = context.scene

            layout.prop(scene, "essay_api_url", text="API URL")
            layout.prop(scene, "essay_project_root", text="Project Root")
            row = layout.row(align=True)
            row.operator("essay.refresh", icon="FILE_REFRESH", text="Refresh")
            row.operator("essay.sync_timeline", icon="PLAY", text="Sync Timeline")
            layout.operator("essay.generate_dirty", icon="SOUND", text="Generate Dirty Speech")

            status = str(getattr(scene, "essay_status", "") or "")
            if status:
                box = layout.box()
                lines = textwrap.wrap(status, width=44) or [status]
                for index, line in enumerate(lines[:6]):
                    if index == 0:
                        box.label(text=line, icon="INFO")
                    else:
                        box.label(text=line)

            cache = load_cache(scene)
            project = cache.get("project")
            if not project:
                box = layout.box()
                box.label(text="No segments loaded.", icon="INFO")
                box.label(text="Run: pnpm api (or pnpm dev)")
                box.label(text="Then click Refresh.")
                return

            segments = [seg for seg in project.get("segments") or [] if isinstance(seg, dict)]
            dirty_ids = set(cache.get("dirtyIds") or [])
            layout.label(text=str(project.get("title") or "Untitled"))
            selected = find_selected_segment(scene)

            if selected is not None:
                box = layout.box()
                segment_id = str(selected.get("id", ""))
                duration = selected.get("duration")
                info_parts = [segment_id]
                if isinstance(duration, (int, float)) and not isinstance(duration, bool) and duration > 0:
                    info_parts.append(f"{float(duration):.2f}s")
                info_parts.append("dirty" if segment_id in dirty_ids else "clean")
                box.label(text=" · ".join(info_parts), icon="TEXT")

                box.prop(scene, "essay_edit_text", text="")
                edited = str(getattr(scene, "essay_edit_text", "") or "")
                if edited != str(selected.get("text", "")):
                    box.label(text="Unsaved edit - use Save & Generate.", icon="ERROR")

                row = box.row(align=True)
                row.operator("essay.generate_selected", icon="SOUND", text="Save & Generate")
                row.operator("essay.save_text", icon="FILE_TICK", text="Save Text")

                row = box.row(align=True)
                row.operator("essay.move_segment_up", icon="TRIA_UP", text="Up")
                row.operator("essay.move_segment_down", icon="TRIA_DOWN", text="Down")
                row.operator("essay.add_segment", icon="ADD", text="Add After")
                row.operator("essay.delete_segment", icon="REMOVE", text="Delete")
            else:
                layout.operator("essay.add_segment", icon="ADD", text="Add Segment")

            layout.label(text="Segments")
            for segment in segments:
                segment_id = str(segment.get("id", ""))
                is_selected = segment_id == str(getattr(scene, "essay_selected_id", "") or "")
                box = layout.box()
                row = box.row(align=True)
                label = ("▶ " if is_selected else "") + segment_id
                select = row.operator("essay.select_segment", text=label, icon="TEXT")
                select.segment_id = segment_id
                meta_parts: list[str] = []
                seg_duration = segment.get("duration")
                if (
                    isinstance(seg_duration, (int, float))
                    and not isinstance(seg_duration, bool)
                    and seg_duration > 0
                ):
                    meta_parts.append(f"{float(seg_duration):.2f}s")
                else:
                    meta_parts.append("no audio")
                if segment_id in dirty_ids:
                    meta_parts.append("dirty")
                row.label(text=" · ".join(meta_parts))

                segment_text = str(segment.get("text", "")).strip() or "(empty)"
                preview_lines = textwrap.wrap(segment_text, width=42) or [segment_text]
                if len(preview_lines) > 2:
                    preview_lines = preview_lines[:2]
                    preview_lines[1] = preview_lines[1][:37] + "..."
                for line in preview_lines:
                    box.label(text=line)

            layout.separator()
            layout.label(text="Narration: locked channel 32.", icon="INFO")
            layout.label(text="Add visuals on other channels.")

    CLASSES = (
        ESSAY_OT_refresh,
        ESSAY_OT_sync_timeline,
        ESSAY_OT_select_segment,
        ESSAY_OT_save_text,
        ESSAY_OT_generate_selected,
        ESSAY_OT_generate_dirty,
        ESSAY_OT_add_segment,
        ESSAY_OT_delete_segment,
        ESSAY_OT_move_segment_up,
        ESSAY_OT_move_segment_down,
        ESSAY_PT_main_panel,
    )

    SCENE_PROPS = (
        "essay_api_url",
        "essay_project_root",
        "essay_selected_id",
        "essay_edit_text",
        "essay_segments_json",
        "essay_status",
    )

    def register() -> None:
        bpy.types.Scene.essay_api_url = bpy.props.StringProperty(
            name="API URL",
            description="Local TTS server base URL",
            default=DEFAULT_API_URL,
        )
        bpy.types.Scene.essay_project_root = bpy.props.StringProperty(
            name="Project Root",
            description="Folder containing public/audio and data/project.json",
            subtype="DIR_PATH",
            default="",
        )
        bpy.types.Scene.essay_selected_id = bpy.props.StringProperty(
            name="Selected Segment",
            default="",
        )
        bpy.types.Scene.essay_edit_text = bpy.props.StringProperty(
            name="Segment Text",
            description="Text for the selected segment; click Save & Generate to apply",
            default="",
        )
        bpy.types.Scene.essay_segments_json = bpy.props.StringProperty(
            name="Cached Project",
            default="",
        )
        bpy.types.Scene.essay_status = bpy.props.StringProperty(
            name="Status",
            default="",
        )
        for cls in CLASSES:
            bpy.utils.register_class(cls)

    def unregister() -> None:
        for cls in reversed(CLASSES):
            try:
                bpy.utils.unregister_class(cls)
            except Exception:
                pass
        for prop in SCENE_PROPS:
            if hasattr(bpy.types.Scene, prop):
                try:
                    delattr(bpy.types.Scene, prop)
                except Exception:
                    pass

    if __name__ == "__main__":
        register()
