"""Ingestion tests use synthetic data and need neither models nor network access."""

import importlib.util
import math
import shutil
import struct
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from interview_atlas import ingest


class TranscriptTests(unittest.TestCase):
    def read(self, suffix, text):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / ("示例" + suffix)
            path.write_bytes(text.encode("utf-8"))
            return ingest.read_transcript(path)

    def test_srt_bom_crlf_milliseconds_and_multiline(self):
        rows = self.read(
            ".SRT",
            "\ufeff1\r\n00:00:01,005 --> 00:00:03,120\r\nQ: 第一行\r\nA: 第二行\r\n"
            "\r\n2\r\n01:02:03,500 --> 01:02:05,000\r\n最后一行",
        )
        self.assertEqual(rows, [
            {"start": 1.005, "end": 3.12, "text": "Q: 第一行\nA: 第二行"},
            {"start": 3723.5, "end": 3725.0, "text": "最后一行"},
        ])

    def test_vtt_optional_id_settings_and_comment(self):
        rows = self.read(
            ".vtt",
            "WEBVTT - Sample\nKind: captions\n\nNOTE skip this\nignored\n\n"
            "question-1\n00:03.250 --> 00:05.750 align:start position:0%\n为什么？\n\n"
            "00:00:06.000 --> 00:00:08.000\nQ: 哪一项？\nA: 第一项。",
        )
        self.assertEqual(rows, [
            {"start": 3.25, "end": 5.75, "text": "为什么？"},
            {"start": 6.0, "end": 8.0, "text": "Q: 哪一项？\nA: 第一项。"},
        ])

    def test_vtt_voice_labels_are_readable_and_plain_text_is_unchanged(self):
        rows = self.read(".vtt", "WEBVTT\n\n00:01.000 --> 00:03.500\n"
                         "<v Q>Why?</v>\n<v A>Because 2 < 3.\n\n"
                         "00:04.000 --> 00:06.000\n<v 陈老师>下一题。")
        self.assertEqual(rows[0], {"start": 1, "end": 3.5, "text": "Q: Why?\nA: Because 2 < 3."})
        self.assertEqual(rows[1]["text"], "陈老师: 下一题。")
        self.assertEqual(self.read(".txt", "<v A>literal")[0]["text"], "<v A>literal")

    def test_text_untimed_lines_and_timestamp_ranges(self):
        rows = self.read(
            ".txt",
            "  [访谈] 开始\n\n[00:01:02–00:01:08] 示例问题\n"
            "[01:09.50 - 01:11.25] 回答\n未标注",
        )
        self.assertEqual(rows, [
            {"start": 0, "end": 0, "text": "[访谈] 开始"},
            {"start": 62, "end": 68, "text": "示例问题"},
            {"start": 69.5, "end": 71.25, "text": "回答"},
            {"start": 0, "end": 0, "text": "未标注"},
        ])

    def test_bad_input_does_not_create_fake_timestamps(self):
        for suffix, text in [
            (".srt", "1\nbad timing\ntext"),
            (".vtt", "WEBVTT\n\nNOTE just a note"),
            (".txt", "[00:10–00:03] reversed"),
            (".txt", " \n\n"),
            (".csv", "hello"),
        ]:
            with self.subTest(suffix=suffix, text=text), self.assertRaises(ValueError):
                self.read(suffix, text)

    def test_remote_paths_rejected_before_read(self):
        with patch.object(Path, "read_text") as read:
            for path in ("https://example.invalid/record.srt", "//server/share/a.txt"):
                with self.subTest(path=path), self.assertRaises(ValueError):
                    ingest.read_transcript(Path(path))
            read.assert_not_called()


class MediaTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.source = Path(directory.name) / "synthetic input.wav"
        self.audio = Path(directory.name) / "输出.m4a"
        self.source.write_bytes(b"test")
        self.addCleanup(ingest._whisper.cache_clear)

    def prepare(self, **overrides):
        options = dict(
            source=self.source, audio=self.audio, transcribe=False,
            model="small", device="cpu", language="zh", offline=True,
        )
        return ingest.prepare_media(**{**options, **overrides})

    def test_existing_output_is_never_replaced(self):
        self.audio.write_bytes(b"existing")
        with self.assertRaises(FileExistsError):
            self.prepare()
        self.assertEqual(self.audio.read_bytes(), b"existing")

    def test_url_is_not_passed_to_ffmpeg(self):
        with patch.object(ingest, "_ffmpeg") as ffmpeg, self.assertRaises(ValueError):
            self.prepare(source=Path("https://example.invalid/record.mp4"))
        ffmpeg.assert_not_called()

    @patch.object(ingest, "_whisper")
    @patch.object(ingest, "_ffmpeg", return_value="ffmpeg")
    @patch.object(ingest.subprocess, "run")
    def test_extraction_only_forbids_network_protocols(self, run, _ffmpeg, whisper):
        run.side_effect = lambda *args, **kwargs: self.audio.write_bytes(b"output")
        self.assertEqual(self.prepare(), [])
        cmd = run.call_args.args[0]
        self.assertEqual(cmd[cmd.index("-protocol_whitelist") + 1], "file")
        self.assertLess(cmd.index("-protocol_whitelist"), cmd.index("-i"))
        self.assertIn("-n", cmd)
        self.assertEqual(cmd[-1], str(self.audio))
        whisper.assert_not_called()

    @patch.object(ingest, "_extract")
    def test_cpu_model_reused_offline_and_blank_segments_skipped(self, _extract):
        model = Mock()
        model.return_value.transcribe.return_value = ([
            SimpleNamespace(start=0, end=1, text="  "),
            SimpleNamespace(start=1, end=3.5, text=" 回答 "),
        ], None)
        module = SimpleNamespace(WhisperModel=model)
        with patch.dict(sys.modules, {"faster_whisper": module}):
            result = self.prepare(transcribe=True)
            self.prepare(transcribe=True)
        self.assertEqual(result, [{"start": 1.0, "end": 3.5, "text": "回答"}])
        model.assert_called_once_with(
            "small", device="cpu", compute_type="int8", local_files_only=True,
        )
        self.assertEqual(model.return_value.transcribe.call_args.kwargs["language"], "zh")

    @patch.object(ingest, "_extract")
    def test_cuda_auto_language_and_no_speech(self, _extract):
        model = Mock()
        model.return_value.transcribe.return_value = ([], None)
        with patch.dict(sys.modules, {"faster_whisper": SimpleNamespace(WhisperModel=model)}):
            with self.assertRaisesRegex(RuntimeError, "No speech"):
                self.prepare(transcribe=True, device="cuda", language=None, offline=False)
        self.assertEqual(model.call_args.kwargs["device"], "cuda")
        self.assertFalse(model.call_args.kwargs["local_files_only"])
        self.assertIsNone(model.return_value.transcribe.call_args.kwargs["language"])

    @patch.object(ingest, "_extract")
    @patch.object(ingest, "_whisper", side_effect=OSError("model unavailable"))
    def test_offline_error_explains_cache(self, _whisper, _extract):
        with self.assertRaisesRegex(RuntimeError, "cached or local model"):
            self.prepare(transcribe=True)

    @unittest.skipUnless(
        shutil.which("ffmpeg") or importlib.util.find_spec("imageio_ffmpeg"),
        "requires FFmpeg or imageio-ffmpeg",
    )
    def test_extract_synthetic_wav_with_real_ffmpeg(self):
        with wave.open(str(self.source), "wb") as wav:
            wav.setparams((1, 2, 22050, 0, "NONE", "NONE"))
            wav.writeframes(b"".join(
                struct.pack("<h", int(10000 * math.sin(2 * math.pi * 440 * i / 22050)))
                for i in range(22050)
            ))
        original = self.source.read_bytes()
        self.assertEqual(self.prepare(), [])
        self.assertEqual(self.source.read_bytes(), original)
        data = self.audio.read_bytes()
        self.assertEqual(data[4:8], b"ftyp")
        self.assertIn(b"mp4a", data)
        self.assertIn(b"mdat", data)


if __name__ == "__main__":
    unittest.main()
