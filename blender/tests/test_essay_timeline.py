"""Tests for the pure planning helpers and the VSE sync logic (no Blender needed).

Run from the repository root:

    pnpm test:blender
    # or: python3 -m unittest discover -s blender/tests -p 'test_*.py' -v
"""

from __future__ import annotations

import importlib.util
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
MODULE_PATH = ROOT / "blender" / "essay_timeline.py"
SPEC = importlib.util.spec_from_file_location("essay_timeline", MODULE_PATH)
assert SPEC is not None and SPEC.loader is not None
essay = importlib.util.module_from_spec(SPEC)
sys.modules["essay_timeline"] = essay
SPEC.loader.exec_module(essay)


# ---------------------------------------------------------------------------
# Fake Blender 4.5 / 5.1 VSE objects
# ---------------------------------------------------------------------------


class BaseFakeStrip(dict):
    def __init__(
        self,
        name: str,
        filepath: str,
        channel: int,
        frame_start: int,
        duration_frames: int,
    ) -> None:
        super().__init__()
        self.name = name
        self.sound_filepath = filepath
        self.channel = channel
        self.duration_frames = int(duration_frames)
        self.lock = False


class FakeStrip45(BaseFakeStrip):
    """Blender 4.5-style frame_start / frame_final_* API."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._frame_start = int(args[3])

    @property
    def frame_start(self) -> int:
        return self._frame_start

    @frame_start.setter
    def frame_start(self, value: int) -> None:
        self._frame_start = int(round(value))

    @property
    def frame_final_start(self) -> int:
        return self._frame_start

    @frame_final_start.setter
    def frame_final_start(self, value: int) -> None:
        self._frame_start = int(round(value))

    @property
    def frame_final_end(self) -> int:
        return self._frame_start + self.duration_frames

    @property
    def frame_final_duration(self) -> int:
        return self.duration_frames


class FakeStrip51(BaseFakeStrip):
    """Blender 5.1-style content_start / left_handle / right_handle API."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._content_start = int(args[3])
        self._content_duration = int(args[4])
        self._left_offset = 0
        self._right_offset = 0

    @property
    def content_start(self) -> int:
        return self._content_start

    @content_start.setter
    def content_start(self, value: int) -> None:
        self._content_start = int(round(value))

    @property
    def left_handle(self) -> int:
        return self._content_start + self._left_offset

    @left_handle.setter
    def left_handle(self, value: int) -> None:
        self._left_offset = int(round(value)) - self._content_start

    @property
    def right_handle(self) -> int:
        return self._content_start + self._content_duration - self._right_offset

    @right_handle.setter
    def right_handle(self, value: int) -> None:
        self._right_offset = self._content_start + self._content_duration - int(round(value))

    @property
    def duration(self) -> int:
        return self.right_handle - self.left_handle


class FakeStripContainer:
    def __init__(self, strip_class: type[BaseFakeStrip] = FakeStrip51, duration_frames: int = 90) -> None:
        self._strips: list[BaseFakeStrip] = []
        self.strip_class = strip_class
        self.duration_frames = duration_frames

    def new_sound(self, name: str, filepath: str, channel: int, frame_start: int) -> BaseFakeStrip:
        strip = self.strip_class(name, filepath, channel, frame_start, self.duration_frames)
        self._strips.append(strip)
        return strip

    def add_visual(
        self,
        name: str,
        channel: int,
        frame_start: int,
        duration_frames: int = 30,
    ) -> BaseFakeStrip:
        strip = self.strip_class(name, f"/visual/{name}", channel, frame_start, duration_frames)
        self._strips.append(strip)
        return strip

    def remove(self, strip: BaseFakeStrip) -> None:
        self._strips.remove(strip)

    def __iter__(self) -> Any:
        return iter(self._strips)

    def __len__(self) -> int:
        return len(self._strips)


class FakeSequenceEditor:
    def __init__(self, strips: FakeStripContainer) -> None:
        self.strips = strips


class FakeScene(dict):
    def __init__(self, container: FakeStripContainer) -> None:
        super().__init__()
        self.sequence_editor = FakeSequenceEditor(container)
        self.frame_start = 1
        self.frame_end = 250
        self.render = SimpleNamespace(
            fps=24,
            fps_base=1.0,
            resolution_x=1920,
            resolution_y=1080,
            resolution_percentage=100,
            use_sequencer=True,
            filepath="/tmp/",
            image_settings=SimpleNamespace(file_format="PNG"),
            ffmpeg=SimpleNamespace(
                format="MPEG4",
                codec="H264",
                constant_rate_factor="HIGH",
                audio_codec="AAC",
                audio_bitrate=192,
                audio_mixrate=48000,
            ),
        )

    def sequence_editor_create(self) -> None:
        return None


def seg(
    segment_id: str,
    duration: float = 1.0,
    audio: str | None = None,
    text: str | None = None,
) -> dict[str, Any]:
    if audio is None:
        audio = f"audio/{segment_id}.mp3"
    return {
        "id": segment_id,
        "text": text if text is not None else f"Text for {segment_id}",
        "audioPath": audio,
        "duration": duration,
        "voiceId": "voice-test",
    }


def make_project(segments: list[dict[str, Any]], fps: int = 30) -> dict[str, Any]:
    return {
        "id": "project-test",
        "title": "Test essay",
        "segments": segments,
        "clips": [],
        "fps": fps,
    }


def fake_resolve(audio_path: str) -> str:
    return f"/fake/repo/public/{audio_path}"


def audio_segments(container: FakeStripContainer) -> list[BaseFakeStrip]:
    return [strip for strip in container if strip.get("essay_managed")]


def visual_segments(container: FakeStripContainer) -> list[BaseFakeStrip]:
    return [strip for strip in container if not strip.get("essay_managed")]


# ---------------------------------------------------------------------------
# Pure tests
# ---------------------------------------------------------------------------


class PlanTests(unittest.TestCase):
    def test_cumulative_frames_match_remotion_quantization(self) -> None:
        project = make_project(
            [
                seg("a", 7.128),
                seg("b", 7.392),
                seg("c", 6.6),
            ]
        )
        plan = essay.build_segment_plan(project)
        self.assertEqual(plan["fps"], 30)
        self.assertEqual(plan["base_frame"], 1)
        self.assertEqual([entry["start_frame"] for entry in plan["segments"]], [1, 215, 437])
        self.assertEqual([entry["end_frame"] for entry in plan["segments"]], [215, 437, 635])
        self.assertEqual(plan["total_end_frame"], 635)
        self.assertAlmostEqual(plan["total_seconds"], 21.12)
        self.assertEqual(plan["segments"][2]["audio_path"], "audio/c.mp3")

    def test_segments_without_audio_take_zero_frames(self) -> None:
        empty = {"id": "empty", "text": "not generated"}
        project = make_project(
            [seg("a", 1.0), empty, seg("c", 1.0)],
            fps=10,
        )
        plan = essay.build_segment_plan(project)
        entries = plan["segments"]
        self.assertEqual([(entry["start_frame"], entry["end_frame"]) for entry in entries], [(1, 11), (11, 11), (11, 21)])
        self.assertFalse(entries[1]["has_audio"])
        self.assertTrue(entries[0]["has_audio"])
        self.assertEqual(plan["total_end_frame"], 21)

    def test_rounding_is_half_away_from_zero(self) -> None:
        self.assertEqual(essay.frame_round(0.5), 1)
        self.assertEqual(essay.frame_round(1.5), 2)
        self.assertEqual(essay.frame_round(2.5), 3)
        self.assertEqual(essay.frame_round(2.499), 2)

    def test_zero_and_negative_durations_are_not_usable_audio(self) -> None:
        self.assertFalse(essay.segment_has_usable_audio({"audioPath": "audio/x.mp3", "duration": 0}))
        self.assertFalse(essay.segment_has_usable_audio({"audioPath": "audio/x.mp3", "duration": -1}))
        self.assertFalse(essay.segment_has_usable_audio({"audioPath": "", "duration": 1}))
        self.assertFalse(essay.segment_has_usable_audio({"audioPath": "audio/x.mp3"}))
        self.assertTrue(essay.segment_has_usable_audio({"audioPath": "audio/x.mp3", "duration": 0.1}))


class RippleTests(unittest.TestCase):
    def setUp(self) -> None:
        self.old_project = make_project([seg("a", 1.0), seg("b", 1.0), seg("c", 1.0)])
        self.old_plan = essay.build_segment_plan(self.old_project)
        self.old_state = essay.make_timeline_state(self.old_plan)

    def test_changing_a_duration_shifts_only_downstream(self) -> None:
        new_project = make_project([seg("a", 1.0), seg("b", 1.5), seg("c", 1.0)])
        new_plan = essay.build_segment_plan(new_project)
        self.assertEqual(new_plan["segments"][2]["start_frame"], 76)

        # a: 1..31, b: 31..76, c: 76..106 (old c started at 61).
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 1), 0)
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 20), 0)
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 31), 0)
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 45), 0)
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 61), 15)
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 90), 15)
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 200), 15)

    def test_inserting_a_segment_shifts_later_strips(self) -> None:
        new_project = make_project([seg("a", 1.0), seg("inserted", 0.5), seg("b", 1.0), seg("c", 1.0)])
        new_plan = essay.build_segment_plan(new_project)
        self.assertEqual(new_plan["segments"][2]["start_frame"], 46)
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 31), 15)
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 45), 15)
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 61), 15)
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 20), 0)

    def test_deleting_a_segment_pulls_following_strips_earlier(self) -> None:
        new_project = make_project([seg("a", 1.0), seg("c", 1.0)])
        new_plan = essay.build_segment_plan(new_project)
        self.assertEqual(new_plan["segments"][1]["start_frame"], 31)
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 20), 0)
        # A strip that was at the start of old b stays at the boundary because
        # old b was deleted; strips downstream of old b move earlier.
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 31), 0)
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 61), -30)
        self.assertEqual(essay.compute_visual_shift(self.old_state, new_plan, 90), -30)

    def test_empty_state_never_shifts(self) -> None:
        new_plan = essay.build_segment_plan(self.old_project)
        self.assertEqual(essay.compute_visual_shift({"segments": []}, new_plan, 500), 0)


# ---------------------------------------------------------------------------
# VSE sync tests (fake scene/container)
# ---------------------------------------------------------------------------


class SyncTests(unittest.TestCase):
    def setUp(self) -> None:
        self.project = make_project(
            [
                seg("a", 7.128),
                seg("b", 7.392),
                seg("c", 6.6),
            ]
        )

    def make_scene(
        self,
        strip_class: type[BaseFakeStrip] = FakeStrip51,
        duration_frames: int = 100,
    ) -> tuple[FakeScene, FakeStripContainer]:
        container = FakeStripContainer(strip_class, duration_frames=duration_frames)
        return FakeScene(container), container

    def test_initial_sync_creates_managed_speech_strips(self) -> None:
        scene, container = self.make_scene()
        summary = essay.sync_timeline(
            scene,
            self.project,
            fake_resolve,
            configure_render=False,
        )
        strips = list(container)
        self.assertEqual(summary["created"], 3)
        self.assertEqual(summary["updated"], 0)
        self.assertEqual(summary["removed"], 0)
        self.assertEqual(len(strips), 3)
        self.assertEqual([essay.get_strip_start(strip) for strip in strips], [1, 215, 437])
        self.assertEqual(
            [strip["essay_segment_id"] for strip in strips],
            ["a", "b", "c"],
        )
        self.assertEqual(
            [strip["essay_audio_path"] for strip in strips],
            ["audio/a.mp3", "audio/b.mp3", "audio/c.mp3"],
        )
        self.assertEqual(
            [strip.sound_filepath for strip in strips],
            [
                "/fake/repo/public/audio/a.mp3",
                "/fake/repo/public/audio/b.mp3",
                "/fake/repo/public/audio/c.mp3",
            ],
        )
        for strip in strips:
            self.assertTrue(strip["essay_managed"])
            self.assertEqual(strip.channel, 32)
            self.assertTrue(strip.lock)
        self.assertEqual(scene.frame_start, 1)
        self.assertEqual(scene.frame_end, 634)
        state = essay.parse_scene_state(scene)
        self.assertIsNotNone(state)
        assert state is not None
        self.assertEqual(state["total_end_frame"], 635)
        self.assertEqual([entry["id"] for entry in state["segments"]], ["a", "b", "c"])

    def test_second_sync_is_idempotent(self) -> None:
        scene, container = self.make_scene()
        essay.sync_timeline(scene, self.project, fake_resolve, configure_render=False)
        before = list(container)
        summary = essay.sync_timeline(scene, self.project, fake_resolve, configure_render=False)
        after = list(container)
        self.assertEqual(summary["created"], 0)
        self.assertEqual(summary["updated"], 3)
        self.assertEqual(summary["removed"], 0)
        self.assertEqual(len(after), 3)
        for old_strip, new_strip in zip(before, after):
            self.assertIs(old_strip, new_strip)

    def test_audio_regeneration_replaces_only_that_segment_strip(self) -> None:
        scene, container = self.make_scene()
        essay.sync_timeline(scene, self.project, fake_resolve, configure_render=False)
        a_strip, b_strip, c_strip = list(container)
        visual = container.add_visual("broll", 2, 500)

        changed = make_project(
            [
                seg("a", 7.128),
                seg("b", 7.392, audio="audio/seg-b-v2.mp3"),
                seg("c", 6.6),
            ]
        )
        summary = essay.sync_timeline(scene, changed, fake_resolve, configure_render=False)
        managed = audio_segments(container)
        managed_by_id = {strip["essay_segment_id"]: strip for strip in managed}
        self.assertEqual(summary["created"], 1)
        self.assertEqual(summary["removed"], 1)
        self.assertEqual(summary["updated"], 2)
        self.assertEqual(len(managed), 3)
        self.assertIs(managed_by_id["a"], a_strip)
        self.assertIs(managed_by_id["c"], c_strip)
        self.assertIsNot(managed_by_id["b"], b_strip)
        self.assertEqual(managed_by_id["b"]["essay_audio_path"], "audio/seg-b-v2.mp3")
        self.assertEqual(managed_by_id["b"].sound_filepath, "/fake/repo/public/audio/seg-b-v2.mp3")
        self.assertEqual(essay.get_strip_start(managed_by_id["b"]), 215)
        self.assertEqual(essay.get_strip_start(visual), 500)

    def test_visual_ripple_on_duration_change_both_blender_apis(self) -> None:
        for strip_class in (FakeStrip51, FakeStrip45):
            with self.subTest(strip_class=strip_class.__name__):
                scene, container = self.make_scene(strip_class)
                essay.sync_timeline(scene, self.project, fake_resolve, configure_render=False)
                inside_segment = container.add_visual("inside-b", 2, 300)
                at_segment_end = container.add_visual("at-b-end", 2, 437)
                after_end = container.add_visual("after", 2, 500)
                early = container.add_visual("early", 1, 10)

                changed = make_project(
                    [
                        seg("a", 7.128),
                        seg("b", 7.892),  # +0.5s => +15 frames
                        seg("c", 6.6),
                    ]
                )
                summary = essay.sync_timeline(scene, changed, fake_resolve, configure_render=False)
                self.assertEqual(summary["created"], 0)
                self.assertEqual(summary["updated"], 3)
                self.assertEqual(summary["removed"], 0)
                self.assertEqual(summary["shifted"], 2)
                self.assertEqual(essay.get_strip_start(early), 10)
                self.assertEqual(essay.get_strip_start(inside_segment), 300)
                self.assertEqual(essay.get_strip_start(at_segment_end), 452)
                self.assertEqual(essay.get_strip_start(after_end), 515)
                managed = audio_segments(container)
                managed_by_id = {strip["essay_segment_id"]: strip for strip in managed}
                self.assertEqual(
                    [essay.get_strip_start(managed_by_id[segment_id]) for segment_id in ("a", "b", "c")],
                    [1, 215, 452],
                )

    def test_visual_ripple_on_segment_deletion(self) -> None:
        scene, container = self.make_scene(FakeStrip45)
        essay.sync_timeline(scene, self.project, fake_resolve, configure_render=False)
        early = container.add_visual("early", 1, 10)
        after_b = container.add_visual("after-b", 2, 500)
        after_all = container.add_visual("after-all", 2, 700)

        changed = make_project([seg("a", 7.128), seg("c", 6.6)])
        summary = essay.sync_timeline(scene, changed, fake_resolve, configure_render=False)
        self.assertEqual(summary["removed"], 1)
        self.assertEqual(len(audio_segments(container)), 2)
        self.assertEqual(essay.get_strip_start(early), 10)
        # b was 7.392s = 222 frames; c moves from 437 to 215, so strips after
        # old b move earlier by 222 frames.
        self.assertEqual(essay.get_strip_start(after_b), 278)
        # Old last segment c was removed from state? c still exists, old end
        # 635 maps to new total end 413 -> also -222.
        self.assertEqual(essay.get_strip_start(after_all), 478)

    def test_missing_audio_preflight_leaves_timeline_untouched(self) -> None:
        scene, container = self.make_scene()
        essay.sync_timeline(scene, self.project, fake_resolve, configure_render=False)
        before = list(container)
        state_before = scene.get(essay.STATE_KEY)

        changed = make_project([seg("a", 7.128), seg("b", 7.392, audio="audio/missing.mp3")])

        def failing_resolve(audio_path: str) -> str:
            if "missing" in audio_path:
                raise essay.EssayError("Audio file not found")
            return fake_resolve(audio_path)

        with self.assertRaises(essay.EssayError):
            essay.sync_timeline(scene, changed, failing_resolve, configure_render=False)
        self.assertEqual(list(container), before)
        self.assertEqual(scene.get(essay.STATE_KEY), state_before)

    def test_empty_project_resets_state(self) -> None:
        scene, container = self.make_scene()
        essay.sync_timeline(scene, self.project, fake_resolve, configure_render=False)
        summary = essay.sync_timeline(
            scene,
            make_project([]),
            fake_resolve,
            configure_render=False,
        )
        self.assertEqual(summary["removed"], 3)
        self.assertEqual(len(container), 0)
        self.assertEqual(scene.frame_start, 1)
        self.assertEqual(scene.frame_end, 1)
        state = essay.parse_scene_state(scene)
        assert state is not None
        self.assertEqual(state["total_end_frame"], 1)
        self.assertEqual(state["segments"], [])

    def test_first_setup_applies_render_defaults(self) -> None:
        scene, _container = self.make_scene()
        scene.render.fps = 24
        scene.render.filepath = "/tmp/"
        essay.sync_timeline(scene, self.project, fake_resolve, configure_render=True)
        self.assertEqual(scene.render.fps, 30)
        self.assertEqual(scene.render.fps_base, 1.0)
        self.assertEqual(scene.render.resolution_x, 1920)
        self.assertEqual(scene.render.resolution_y, 1080)
        self.assertTrue(scene.render.use_sequencer)
        self.assertEqual(scene.render.filepath, "//out/essay_blender.mp4")
        self.assertEqual(scene.render.image_settings.file_format, "FFMPEG")
        self.assertEqual(scene.render.ffmpeg.codec, "H264")
        self.assertEqual(scene.render.ffmpeg.audio_codec, "AAC")

    def test_scene_range_includes_trailing_visual_strip(self) -> None:
        scene, container = self.make_scene()
        essay.sync_timeline(scene, self.project, fake_resolve, configure_render=False)
        container.add_visual("outro", 2, 700, duration_frames=120)
        essay.sync_timeline(scene, self.project, fake_resolve, configure_render=False)
        self.assertEqual(scene.frame_end, 819)

    def test_state_round_trips_as_json(self) -> None:
        plan = essay.build_segment_plan(self.project)
        state = essay.make_timeline_state(plan)
        parsed = json.loads(json.dumps(state))
        self.assertEqual(parsed["fps"], 30)
        self.assertEqual(parsed["total_end_frame"], 635)


if __name__ == "__main__":
    unittest.main()
