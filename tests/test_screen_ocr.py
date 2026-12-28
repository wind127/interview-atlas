"""Exercise the local screen reader without any interview files or OCR service."""

import base64
from contextlib import contextmanager
import importlib.util
from io import BytesIO
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from interview_atlas import screen_ocr as ocr


class ScreenOCRTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.video = Path(tmp.name) / "synthetic.mp4"
        self.video.write_bytes(b"synthetic video")
        self.options = dict(engine="auto", languages="auto", interval=2)

    def test_reject_unsafe_and_invalid_options(self):
        for key, items in [
            ("interval", [0, -1, 0.099, float("inf"), float("nan"), 3601]),
            ("engine", ["remote", ""]),
            ("languages", ["", "eng +eng", "../eng", "eng;", "eng+", "-eng", "auto+eng", "en\nus"]),
            ("crop", ["0,0,0,1", "0,0,1,0", "1,2", "1,2,3,4;null", "1,2,-1,3", "-1,1,2,3"]),
        ]:
            for item in items:
                with self.subTest(key=key, item=item), self.assertRaises(ValueError):
                    ocr.validate(**{**self.options, key: item})
        ocr.validate(engine="tesseract", languages="chi_sim+eng", interval=0.1, crop="1,2,800,600")

    @patch.object(ocr, "_ffmpeg")
    def test_forbid_urls_and_playlists_before_launch(self, ffmpeg):
        self.video.write_text("#EXTM3U\n", encoding="ascii")
        for value in (self.video, Path("https://example.invalid/video.mp4"), self.video.with_suffix(".wav")):
            with self.assertRaises(ValueError):
                list(ocr.scan(value, **self.options))
        ffmpeg.assert_not_called()

    @patch.object(ocr, "_seconds", return_value=2.23)
    @patch.object(ocr, "_ffmpeg", return_value="ffmpeg")
    @patch.object(ocr.subprocess, "Popen")
    def test_local_only_frame_pipe_and_short_tail(self, popen, *_):
        ff = popen.return_value.__enter__.return_value
        ff.wait.return_value = 0
        ff.stdout = BytesIO(b"P5\n2 2\n255\nabcd" * 3)
        frames = list(ocr._frames(self.video, 2, "0,0,2,2"))
        self.assertEqual([round(f[0], 2) for f in frames], [0, 2, 2.22])
        cmd = popen.call_args.args[0]
        self.assertEqual(cmd[cmd.index("-protocol_whitelist")+1], "file")
        self.assertNotIn("hls", cmd[cmd.index("-format_whitelist")+1])
        self.assertIn("0:V:0", cmd)
        self.assertEqual(cmd[-1], "pipe:1")
        for data, code in [(b"P5\n2 2\n255\na", 0), (b"invalid\n", 0),
                           (b"", 0), (b"P5\n2 2\n255\nabcd", 1)]:
            with self.subTest(code=code, data=data), self.assertRaises(RuntimeError):
                ff.stdout = BytesIO(data)
                ff.wait.return_value = code
                list(ocr._frames(self.video, 2, ""))

    @patch.object(ocr, "_windows", side_effect=RuntimeError("unavailable"))
    @patch.object(ocr, "_tesseract")
    @patch.object(ocr, "_frames")
    def test_changed_frames_fallback_and_cjk_spacing(self, frames, tesseract, windows):
        def synthetic(*_):
            for t, k in enumerate([0, 0, 1, 90, 150, 255]):
                yield t, 30, 10, bytes([k]) * 300

        frames.side_effect = synthetic
        reader = tesseract.return_value
        reader.side_effect = ["算 法 题 ： 排 序\nAI Coding", "算法题：排序\nAI Coding", " ", "算法题：排序\nAI Coding"]
        result = list(ocr.scan(self.video, **self.options))
        self.assertEqual(result, [(0, "算法题：排序\nAI Coding"), (5, "算法题：排序\nAI Coding")])
        self.assertEqual(reader.call_count, 4)
        self.assertTrue(reader.call_args.args[0].startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertEqual(list(self.video.parent.iterdir()), [self.video])
        with self.assertRaisesRegex(RuntimeError, "unavailable"):
            list(ocr.scan(self.video, engine="windows", languages="eng", interval=1))
        tesseract.assert_called_once()

    @patch.object(ocr.shutil, "which", return_value="tesseract")
    @patch.object(ocr.subprocess, "run")
    def test_tesseract_language_selection_and_no_path_or_shell(self, run, _):
        run.return_value.stdout = b"Language data (2):\neng\nchi_sim\n"
        reader = ocr._tesseract("auto")
        run.return_value.stdout = "算法题\n".encode()
        self.assertEqual(reader(b"synthetic image"), "算法题")
        args, kwargs = run.call_args
        self.assertEqual(args[0], ["tesseract", "stdin", "stdout", "-l", "chi_sim+eng", "--psm", "6"])
        self.assertEqual(kwargs["input"], b"synthetic image")
        self.assertFalse(kwargs.get("shell"))
        with self.assertRaisesRegex(RuntimeError, "language"):
            ocr._tesseract("eng")
        run.side_effect = subprocess.TimeoutExpired("synthetic", 60)
        with self.assertRaisesRegex(RuntimeError, "Tesseract"):
            reader(b"synthetic")

    @patch.object(ocr, "os")
    @patch.object(ocr.shutil, "which", return_value="powershell.exe")
    @patch.object(ocr.subprocess, "Popen")
    def test_windows_worker_reused_and_abrupt_exit_rejected(self, popen, _, fake_os):
        fake_os.name = "nt"
        worker = popen.return_value.__enter__.return_value
        worker.stdout = BytesIO(b"READY\r\n" + base64.b64encode("算法题".encode()) + b"\r\n\r\n")
        worker.stdin = BytesIO()
        worker.poll.return_value = None
        with ocr._windows("chi_sim+eng") as recognize:
            self.assertEqual(recognize(b"synthetic"), "算法题")
            self.assertEqual(recognize(b"empty"), "")
            with self.assertRaisesRegex(RuntimeError, "Windows OCR"):
                recognize(b"after failure")
        self.assertEqual(worker.stdin.getvalue().splitlines(), [
            b"chi_sim+eng", base64.b64encode(b"synthetic"),
            base64.b64encode(b"empty"), base64.b64encode(b"after failure")])
        worker.kill.assert_called_once()
        popen.assert_called_once()
        self.assertNotIn("synthetic", " ".join(popen.call_args.args[0]))
        with self.assertRaisesRegex(RuntimeError, "unavailable"):
            with ocr._windows("eng"):
                self.fail("A worker without a READY response must not be used.")

    @patch.object(ocr, "_windows")
    def test_early_exit_releases_reader_and_decoder(self, windows):
        exited = []

        @contextmanager
        def reader(_):
            try:
                yield lambda data: "prompt"
            finally:
                exited.append("reader")

        def frames(*_):
            try:
                yield 0, 1, 1, b"\x00"
                yield 1, 1, 1, b"\xff"
            finally:
                exited.append("decoder")

        windows.side_effect = reader
        with patch.object(ocr, "_frames", side_effect=frames):
            iterator = ocr.scan(self.video, **self.options)
            self.assertEqual(next(iterator), (0, "prompt"))
            iterator.close()
        self.assertEqual(exited, ["decoder", "reader"])

    @patch.object(ocr, "_frames")
    @patch.object(ocr, "_tesseract")
    def test_ocr_failure_does_not_leak_private_diagnostics(self, tesseract, frames):
        frames.return_value = ((0, 1, 1, b"\x00") for _ in range(1))
        tesseract.return_value.side_effect = BrokenPipeError("synthetic private data")
        with self.assertRaises(RuntimeError) as caught:
            list(ocr.scan(self.video, engine="tesseract", languages="eng", interval=1))
        self.assertNotIn("private", str(caught.exception))

    @unittest.skipUnless(os.getenv("ATLAS_REAL_OCR"), "set ATLAS_REAL_OCR=windows or tesseract")
    def test_real_ocr_cli_imports_two_synthetic_tasks(self):
        # Optional end-to-end test. Only Pillow, local fonts and the chosen OCR
        # engine are used, with no image files or recordings in the repository.
        from PIL import Image, ImageDraw, ImageFont

        engine = os.environ["ATLAS_REAL_OCR"]
        self.assertIn(engine, ("windows", "tesseract"))
        font = ImageFont.truetype("arial.ttf" if os.name == "nt" else "DejaVuSans.ttf", 44)
        pages = [
            ["Algorithm: Total volume", "Given a list of cube sizes, return the total volume.",
             "Input: 2 and 3", "Output: 35"],
            ["AI Coding: Garden planner", "Use AI to build a garden planner.",
             "Read a CSV file with plant sizes.", "Return a JSON plan for each garden."],
        ]
        frames = bytearray()
        for lines in pages:
            image = Image.new("L", (1440, 384), 255)
            draw = ImageDraw.Draw(image)
            for i, line in enumerate(lines):
                draw.text((40, 20 + i * 82), line, font=font, fill=0)
            frames.extend(image.tobytes())
        source, output = self.video.parent / "inputs", self.video.parent / "archive"
        source.mkdir()
        subprocess.run([ocr._ffmpeg(), "-nostdin", "-loglevel", "error", "-f", "rawvideo",
                        "-pix_fmt", "gray", "-s", "1440x384", "-r", "1", "-i", "pipe:0",
                        "-c:v", "ffv1", str(source / "tasks.mkv")], input=frames, check=True)
        proc = subprocess.run([sys.executable, "-m", "interview_atlas", "build", str(source),
                               "-o", str(output), "--screen-only", "--screen-interval", "1",
                               "--ocr-engine", engine, "--offline"], capture_output=True, timeout=120)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        review, = (output / "03-transcripts").glob("*.review.json")
        cards = json.loads(review.read_text(encoding="utf-8"))["cards"]
        self.assertEqual([(c["category"], c["screenKind"], c["t"]) for c in cards],
                         [("coding", "algorithm", 0), ("coding", "ai-coding", 1)], cards)
        self.assertIn("35", cards[0]["q"])
        self.assertIn("csv", "".join(cards[1]["q"].lower().split()))
        self.assertFalse(list((output / "02-audio").iterdir()))
        self.assertTrue((output / "index.html").is_file())

    @unittest.skipUnless(shutil.which("ffmpeg") or importlib.util.find_spec("imageio_ffmpeg"),
                         "requires FFmpeg or imageio-ffmpeg")
    def test_real_video_crop_shorter_than_interval_includes_final_image(self):
        # Two tiny frames with opposite brightness halves. No fonts or OCR language data needed.
        dark, light = bytes(32), bytes([255]) * 32
        movie = (dark + light) * 48 + (light + dark) * 48
        self.video = self.video.with_suffix(".mkv")
        subprocess.run([ocr._ffmpeg(), "-nostdin", "-loglevel", "error", "-f", "rawvideo",
                        "-pix_fmt", "gray", "-s", "64x48", "-r", "2", "-i", "pipe:0",
                        "-c:v", "ffv1", str(self.video)], input=movie, check=True)
        result = list(ocr._frames(self.video, 7, "0,0,32,48"))
        self.assertEqual(len(result), 2)
        self.assertEqual(result[0], (0, 32, 48, bytes(32*48)))
        self.assertGreater(result[1][0], 0)
        self.assertLess(result[1][0], 1)
        self.assertEqual(result[1][3], bytes([255]) * (32*48))
        for crop in ("60,0,10,20", "0,40,30,20", "0,0,80,100"):
            with self.subTest(crop=crop), self.assertRaisesRegex(RuntimeError, "crop"):
                list(ocr._frames(self.video, 7, crop))
