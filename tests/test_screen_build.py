"""End-to-end screen review cases with synthetic inputs and deterministic OCR."""

import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from interview_atlas import __main__ as cli
from interview_atlas.incremental import EDITS, Store
from interview_atlas.screens import NO_ANSWER
from test_cache import fake_media
from test_legacy import fictional, payload, save


ALG = "Algorithm: High tide\nGiven a list of wave heights, return the largest drop.\nExample: [7, 3] -> 4"
AI = "AI Coding: Rain chart\nUse AI to build a daily rain chart from a CSV file.\nRequirements: test empty days."
FRAMES = [(0, "Meeting controls"), (2.5, ALG), (3, ALG), (16.5, AI)]


class ScreenBuild(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.src = self.base / "input"
        self.src.mkdir()
        self.video = self.src / "Waves.mp4"
        self.video.write_bytes(b"synthetic source")
        self.media = self.mock("interview_atlas.__main__.prepare_media", side_effect=fake_media)
        self.scan = self.mock("interview_atlas.screen_ocr.scan", return_value=FRAMES)
        self.mock("interview_atlas.sources._seconds", return_value=21)
        self.mock("interview_atlas.__main__._seconds", return_value=21)

    def mock(self, name, **kwargs):
        stub = patch(name, **kwargs)
        self.addCleanup(stub.stop)
        return stub.start()

    def build(self, name, *flags, legacy=None, fail=False):
        out = self.base / name
        command = ["migrate", legacy] if legacy else ["build", self.src]
        log = io.StringIO()
        with redirect_stderr(log), redirect_stdout(log):
            result = cli.main(list(map(str, [*command, "-o", out, *flags])))
        self.assertEqual(result, int(fail), log.getvalue())
        self.assertEqual(out.exists(), not fail)
        self.assertNotIn("High tide", log.getvalue())
        self.assertEqual(self.video.read_bytes(), b"synthetic source")
        return out

    def edits(self, s):
        path = self.base / "corrections.json"
        item = {k: s[k] for k in ("id", "revision", "summary", "screen", "cards")}
        for card in item["cards"]:
            for key in ("tag", "group"):
                card.pop(key, None)
        save(path, json.dumps(dict(format=EDITS, reviews=[item])))
        return path

    def test_default_unchanged_and_augmented_audio_reuse(self):
        first = self.build("first")
        self.scan.assert_not_called()
        old = payload(first)["sessions"][0]
        self.assertNotIn("screen", old)
        out = self.build("combined", "--reuse", first, "--screen", "--screen-crop", "2,3,100,120")
        self.assertEqual(self.media.call_count, 1)
        self.assertEqual(self.scan.call_args.kwargs["crop"], "2,3,100,120")
        session = payload(out)["sessions"][0]
        self.assertEqual(session["segments"], old["segments"])
        self.assertEqual(session["cards"][0]["a"], old["cards"][0]["a"])
        self.assertEqual([c["t"] for c in session["cards"]], [0, 2.5, 16.5])
        self.assertEqual((out / session["audio"]).read_bytes(), (first / old["audio"]).read_bytes())
        self.assertNotIn(NO_ANSWER, (out / "06-analysis/expression.md").read_text("utf-8"))

    def test_silent_screen_html_markdown_json_and_privacy(self):
        out = self.build("silent", "--screen-only", "--offline")
        self.media.assert_not_called()
        data = payload(out)
        s = data["sessions"][0]
        self.assertIsNone(s["audio"])
        self.assertIsNone(data["insights"]["featured"])
        self.assertEqual([c["q"] for c in s["cards"]], [ALG, AI])
        self.assertEqual([c["screenKind"] for c in s["cards"]], ["algorithm", "ai-coding"])
        self.assertTrue(all(c["category"] == "coding" and c["a"] == NO_ANSWER for c in s["cards"]))
        self.assertTrue(all(c["tag"].startswith("OCR") for c in s["cards"]))
        self.assertEqual(len(Store(out).load(s["id"])["review"]["cards"]), 2)
        sidecar = json.loads(next((out / "03-transcripts").glob("*.review.json")).read_text("utf-8"))
        self.assertEqual(sidecar["cards"][1]["screenKind"], "ai-coding")
        bank = (out / "05-question-bank/coding.md").read_text("utf-8")
        self.assertIn("High tide", bank)
        self.assertIn("Rain chart", bank)
        self.assertIn("&t=16.5", bank)
        for f in out.rglob("*"):
            if f.is_file():
                self.assertNotIn(f.suffix, (".png", ".jpg", ".mp4"))
                self.assertNotIn(b"Meeting controls", f.read_bytes())

    def test_reuse_settings_and_transcript_strategy(self):
        first = self.build("first", "--screen")
        second = self.build("second", "--screen", "--extract", "labels", "--reuse", first)
        self.assertEqual(self.scan.call_count, 1)
        self.assertEqual([c["q"] for c in payload(second)["sessions"][0]["cards"]], [ALG, AI])
        self.scan.return_value = [(7, AI)]
        third = self.build("third", "--screen", "--extract", "labels", "--reuse", second,
                           "--screen-interval", "2")
        self.assertEqual(self.scan.call_count, 2)
        self.assertEqual([c["t"] for c in payload(third)["sessions"][0]["cards"]], [7])
        self.build("fourth", "--screen", "--reuse", third, "--ocr-language", "eng")
        self.assertEqual(self.scan.call_count, 3)

    def test_manual_corrections_and_deletions_survive_rescan(self):
        first = self.build("first", "--screen-only")
        s = payload(first)["sessions"][0]
        del s["cards"][0]
        s["cards"][0].update(q="Corrected rain prompt", a="Reviewed", mastery="confident")
        edits = self.edits(s)
        second = self.build("second", "--screen-only", "--edits", edits)
        self.assertEqual(self.scan.call_count, 1)
        self.scan.return_value = [*FRAMES, (18, "Given an array of integers, find the median.")]
        third = self.build("third", "--reuse", second, "--screen-only", "--screen-interval", "2")
        fourth = self.build("fourth", "--screen-only", "--screen-interval", "2", "--reuse", third)
        self.assertEqual(self.scan.call_count, 2)
        for out in (third, fourth):
            a, b = payload(out)["sessions"][0]["cards"]
            self.assertEqual((a["q"], a["a"], a["mastery"]), ("Corrected rain prompt", "Reviewed", "confident"))
            self.assertIn("median", b["q"])

    def test_time_after_paired_transcript_and_empty_edited_set(self):
        save(self.src / "Waves.srt", "1\n00:00:00,000 --> 00:00:01,000\nStart")
        first = self.build("first", "--screen")
        second = self.build("second", "--screen", "--reuse", first)
        s = payload(second)["sessions"][0]
        self.assertEqual(s["cards"][-1]["t"], 16.5)
        s["cards"] = []
        third = self.build("third", "--screen", "--reuse", second, "--edits", self.edits(s))
        self.assertEqual(payload(third)["sessions"][0]["cards"], [])
        self.assertEqual(self.scan.call_count, 1)

    def test_cache_zero_results_then_changed_source(self):
        flags = ("--screen-only", "--cache", self.base / "checkpoint")
        self.scan.return_value = []
        self.build("one", *flags)
        self.build("two", *flags)
        self.assertEqual(self.scan.call_count, 1)
        save(self.src / "Waves.txt", "Revised transcript")
        self.scan.return_value = FRAMES
        out = self.build("three", *flags)
        self.assertEqual(self.scan.call_count, 2)
        self.assertEqual(len(payload(out)["sessions"][0]["cards"]), 2)

    def test_curated_duplicate_is_kept(self):
        save(self.src / "Waves.review.json", json.dumps(dict(cards=[
            dict(q=ALG, a="My verified answer", category="coding", t=1, topic="Waves")])))
        out = self.build("first", "--screen-only")
        a, b = payload(out)["sessions"][0]["cards"]
        self.assertEqual(a["a"], "My verified answer")
        self.assertEqual(b["q"], AI)

    def test_failure_preserves_prior_archive_and_no_partial_build(self):
        first = self.build("first", "--screen-only")
        original = (first / "index.html").read_bytes()
        self.scan.side_effect = RuntimeError("Unable to start OCR")
        self.build("failed", "--screen-only", "--reuse", first, "--ocr-engine", "windows", fail=True)
        self.assertEqual((first / "index.html").read_bytes(), original)
        self.assertFalse(list(self.base.glob(".atlas-*")))

    def test_invalid_flags_and_edited_metadata(self):
        for flags in (("--screen-interval", "1"), ("--screen", "--screen-interval", "nan"),
                      ("--screen", "--ocr-language", ""), ("--screen-only", "--screen-crop", "0,0,0,1")):
            self.build("bad", *flags, fail=True)
        self.media.assert_not_called()
        self.scan.assert_not_called()
        s = payload(self.build("good", "--screen-only"))["sessions"][0]
        s["screen"]["seen"] = ["invalid"]
        self.build("wrong", "--screen-only", "--edits", self.edits(s), fail=True)

    def test_mixed_folder_skips_nonvideo(self):
        save(self.src / "poem.txt", "An observation.")
        save(self.src / "bird.wav", "synthetic track")
        self.build("bad", "--screen-only", fail=True)
        out = self.build("mixed", "--screen")
        self.assertEqual(self.scan.call_count, 1)
        self.assertEqual(len(payload(out)["sessions"]), 3)

    def test_legacy_additions_reuse_and_original_snapshot(self):
        legacy = self.base / "old"
        db = fictional(legacy)
        save(legacy / "我的面试档案.html", '<script type="application/json" id="knowledge">'
             + json.dumps(db) + "</script>")
        first = self.build("first", "--add", self.src, "--screen-only", legacy=legacy)
        second = self.build("second", "--reuse", first, "--add", self.src, "--screen-only", legacy=legacy)
        self.assertEqual(self.scan.call_count, 2)
        for archive in (first, second):
            data = payload(archive)
            self.assertEqual(data["legacy"]["cards"], 1)
            s = next(s for s in data["sessions"] if s.get("legacyId"))
            self.assertEqual(len(s["cards"]), 3)
            self.assertEqual(s["cards"][0]["legacyKey"], "42.1")
            self.assertEqual(s["cards"][-1]["t"], 16.5)
            self.assertTrue(cli.legacy.verify(archive, legacy))
        edits = self.edits(s)
        third = self.build("third", "--screen-only", "--edits", edits, legacy=legacy)
        self.assertEqual(self.scan.call_count, 2)
        self.assertEqual(len(payload(third)["sessions"][0]["cards"]), 3)

    def test_external_legacy_video_requires_explicit_root(self):
        legacy = self.base / "old"
        db = fictional(legacy)
        db["reviews"][0]["src"] = self.video.as_uri()
        save(legacy / "我的面试档案.html", '<script type="application/json" id="knowledge">'
             + json.dumps(db) + "</script>")
        self.build("first", "--screen", legacy=legacy)
        self.scan.assert_not_called()
        self.build("second", "--screen", "--video-root", self.src, legacy=legacy)
        self.scan.assert_called_once()

    def test_legacy_scope_compares_canonical_paths_in_both_directions(self):
        legacy = self.base / "old"
        db = fictional(legacy)
        db["reviews"][0]["src"] = self.video.as_uri()
        save(legacy / "我的面试档案.html", '<script type="application/json" id="knowledge">'
             + json.dumps(db) + "</script>")
        # Model alternate spellings after the regular-file and URI checks.
        # Windows TEMP can have a short alias for an ancestor of both roots.
        sibling = self.base / "sibling"
        sibling.mkdir()
        alias = sibling / ".." / self.src.name / self.video.name
        with patch("interview_atlas.screens.resolve_video", return_value=alias):
            self.build("inside", "--screen", "--video-root", self.src, legacy=legacy)
            self.scan.assert_called_once()
        self.scan.reset_mock()
        outside = self.src / ".." / sibling.name / self.video.name
        outside.write_bytes(b"unrelated synthetic video")
        with patch("interview_atlas.screens.resolve_video", return_value=outside):
            self.build("outside", "--screen", "--video-root", self.src, legacy=legacy)
            self.scan.assert_not_called()

    def test_unknown_duration_still_reuses_screen_times_and_exports(self):
        with patch("interview_atlas.sources._seconds", return_value=0), \
                patch("interview_atlas.__main__._seconds", return_value=0):
            first = self.build("unknown", "--screen-only")
            s = payload(first)["sessions"][0]
            self.assertEqual(s["duration"], 16.5)
            for name, args in (("reread", ("--reuse", first)), ("edits", ("--edits", self.edits(s)))):
                out = self.build(name, "--screen-only", *args)
                self.assertEqual(payload(out)["sessions"][0]["cards"][-1]["t"], 16.5)
            self.scan.assert_called_once()

    def test_exact_spoken_match_keeps_both_clocks_and_real_answer(self):
        alg = "Given an array of integers, return the smallest difference."
        ai = "Use AI to build a line chart of next week's temperatures."
        save(self.src / "Waves.txt", f"Q: {alg}\nA: I sorted the numbers.\nQ: {ai}\nA: I drew a chart.")
        self.scan.return_value = [(3, alg), (12, ai)]
        first = self.build("match", "--screen-only")
        second = self.build("again", "--screen-only", "--reuse", first)
        for out in (first, second):
            a, b = payload(out)["sessions"][0]["cards"]
            self.assertEqual((a["category"], b["category"]), ("coding", "coding"))
            self.assertEqual((a["screenKind"], b["screenKind"]), ("algorithm", "ai-coding"))
            self.assertEqual((a["t"], a["screenTime"], b["screenTime"]), (0, 3, 12))
            self.assertEqual((a["a"], b["a"]), ("I sorted the numbers.", "I drew a chart."))
        self.scan.return_value = [(4, alg + "\nExample: [1,3] -> 2")]
        result = self.build("new", "--screen-only", "--screen-interval", "1", "--reuse", second)
        a, b = payload(result)["sessions"][0]["cards"]
        self.assertIn("Example", a["q"])
        self.assertEqual(a["screenTime"], 4)
        self.assertEqual(a["a"], "I sorted the numbers.")
        self.assertNotIn("screenKind", b)
        self.assertEqual(b["a"], "I drew a chart.")

    def test_scroll_changes_do_not_resurrect_corrected_or_deleted_cards(self):
        stem = "Given integers, return the sum of their squares."
        self.scan.return_value = [(4, stem)]
        first = self.build("first", "--screen-only")
        s = payload(first)["sessions"][0]
        s["cards"][0]["q"] = "Corrected prompt."
        self.scan.return_value = [(3, stem + "\nExample: [3, 4] -> 25")]
        for name in ("corrected", "deleted"):
            out = self.build(name, "--screen-only", "--screen-interval", "1", "--edits", self.edits(s))
            self.assertEqual([c["q"] for c in payload(out)["sessions"][0]["cards"]],
                             [c["q"] for c in s["cards"]])
            s["cards"] = []

    def test_changed_legacy_video_rejects_stale_edits(self):
        legacy = self.base / "old"
        db = fictional(legacy)
        save(legacy / "我的面试档案.html", '<script type="application/json" id="knowledge">'
             + json.dumps(db) + "</script>")
        first = self.build("first", "--screen", legacy=legacy)
        edits = self.edits(payload(first)["sessions"][0])
        save(legacy / "garden.mp4", "replacement video")
        self.build("changed", "--screen", "--edits", edits, legacy=legacy, fail=True)
        self.scan.assert_called_once()
