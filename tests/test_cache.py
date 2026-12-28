"""Resumable speech recognition, cache isolation and source changes."""

import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from interview_atlas import __main__ as cli


def fake_media(source, audio, *, transcribe, **settings):
    audio.write_bytes(b"encoded " + source.read_bytes())
    if transcribe:
        return [{"start": 0, "end": 3, "text": "How did you test it?"},
                {"start": 3.5, "end": 8, "text": "We replayed a fixed workload."}]
    return []


class Cache(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.src = self.base / "in"
        self.src.mkdir()
        self.cache = self.base / "cache"
        self.recording = self.src / "a.mp4"
        self.recording.write_bytes(b"sample A")
        media = patch.object(cli, "prepare_media", side_effect=fake_media)
        self.media = media.start()
        self.addCleanup(media.stop)

    def build(self, name, *flags, fails=False, cache=True):
        output = self.base / name
        args = ["build", str(self.src), "-o", str(output), *map(str, flags)]
        if cache:
            args.extend(["--cache", str(self.cache)])
        messages = io.StringIO()
        with redirect_stdout(messages), redirect_stderr(messages):
            result = cli.main(args)
        self.assertEqual(result, int(fails), messages.getvalue())
        self.assertEqual(output.exists(), not fails)
        return output

    def test_resume_after_a_later_session_fails(self):
        later = self.src / "b.srt"
        later.write_text("broken", encoding="utf-8")
        self.build("failed", fails=True)
        self.media.assert_called_once()
        later.write_text("1\n00:00:05,000 --> 00:00:09,000\nQ: What?\nA: Tea.", encoding="utf-8")
        out = self.build("recovered")
        self.media.assert_called_once()
        self.assertEqual(len(list(out.glob("04-reviews/*.md"))), 2)
        self.assertEqual(next(out.glob("02-audio/*.m4a")).read_bytes(), b"encoded sample A")

    def test_only_recognize_again_if_speech_settings_change(self):
        first = self.build("first", "--language", "en")
        audio = next(first.glob("02-audio/*.m4a"))
        rows = [dict(start=0, end=3, text="修改后的转写。")]
        with patch.object(cli, "transcribe_audio", return_value=rows) as speech:
            second = self.build("second", "--language", "zh")
            speech.assert_called_once()
            self.assertIn(rows[0]["text"], (second / "index.html").read_text(encoding="utf-8"))
            self.build("third", "--language", "zh", "--offline")
            speech.assert_called_once()
        self.media.assert_called_once()
        next(second.glob("02-audio/*.m4a")).write_bytes(b"edited copy")
        self.assertEqual(audio.read_bytes(), b"encoded sample A")

    def test_paired_transcript_replaces_speech_without_reencoding(self):
        self.build("first")
        self.recording.with_suffix(".txt").write_text("Q: Why?\nA: A manual correction.", encoding="utf-8")
        second = self.build("second")
        self.media.assert_called_once()
        self.assertIn("manual correction", (second / "index.html").read_text(encoding="utf-8"))
        self.recording.write_bytes(b"sample B")
        third = self.build("third")
        self.assertEqual(self.media.call_count, 2)
        self.assertFalse(self.media.call_args.kwargs["transcribe"])
        self.assertEqual(next(third.glob("02-audio/*.m4a")).read_bytes(), b"encoded sample B")

    def test_damaged_audio_is_reextracted_but_transcription_is_reused(self):
        first = self.build("first")
        next(first.glob("02-audio/*.m4a")).write_bytes(b"damaged")
        result = self.build("second", "--reuse", first, cache=False)
        self.assertEqual(self.media.call_count, 2)
        self.assertFalse(self.media.call_args.kwargs["transcribe"])
        self.assertEqual(next(result.glob("02-audio/*.m4a")).read_bytes(), b"encoded sample A")

    def test_reject_damaged_state_and_foreign_cache(self):
        first = self.build("first")
        state = next(first.glob("01-sources/state/*.json"))
        data = json.loads(state.read_text(encoding="utf-8"))
        data["segments"][0]["text"] = "different"
        state.write_text(json.dumps(data), encoding="utf-8")
        self.build("second", "--reuse", first, cache=False, fails=True)
        self.src = self.base / "other"
        self.src.mkdir()
        (self.src / "a.mp4").write_bytes(b"sample A")
        self.build("other-out", fails=True)

    def test_reject_overlap_and_unrelated_files(self):
        self.cache.mkdir()
        marker = self.cache / "keep.txt"
        marker.write_text("existing", encoding="utf-8")
        self.build("first", fails=True)
        self.assertEqual(marker.read_text(encoding="utf-8"), "existing")
        self.cache = self.src / "unsafe"
        self.build("second", fails=True)
        self.media.assert_not_called()
