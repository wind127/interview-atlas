"""Synthetic recordings and local path checks for original-file links."""

import stat
import subprocess
import tempfile
import unittest
import wave
from pathlib import Path, PureWindowsPath
from types import SimpleNamespace
from unittest.mock import patch

from interview_atlas import sources


def box(kind, payload, *, extended=False):
    if extended:
        return b"\0\0\0\1" + kind + (16 + len(payload)).to_bytes(8, "big") + payload
    return (8 + len(payload)).to_bytes(4, "big") + kind + payload


def movie(seconds, version=0):
    width = 8 if version else 4
    header = bytes([version]) + bytes(3 + width * 2) + (1000).to_bytes(4, "big")
    header += round(seconds * 1000).to_bytes(width, "big")
    return (box(b"ftyp", b"isom") + box(b"mdat", bytes(1024), extended=True)
            + box(b"moov", box(b"mvhd", header)))


class RecordingSources(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.video = self.root / "虚构 演示 #1 %23 %.MP4"
        self.video.write_bytes(b"sample A")

    def test_local_paths_are_round_trippable_without_decoding_plain_percent_signs(self):
        folder = self.root / "nested"
        folder.mkdir()
        for value in (str(self.video), self.video.as_uri(), "../" + self.video.name):
            with self.subTest(value=value):
                self.assertEqual(sources.resolve_video(value, folder), self.video)
        with patch.object(sources, "_ffmpeg", side_effect=RuntimeError):
            result = sources.source_info(self.video, None, [{"end": 2}])
        self.assertEqual(result["video"], self.video.as_uri())
        self.assertEqual(result["size"], self.video.stat().st_size)
        self.assertEqual(sources.resolve_video(result["video"], self.root), self.video)

    def test_reject_remote_paths_devices_and_streams_before_lookup(self):
        share = "//example.invalid/share/clip.mp4"
        values = (
            "file://example.invalid/share/test.mp4", "file:////example.invalid/test.mp4",
            "file:///%2Fexample.invalid/test.mp4", "file:///%5C%5Cserver/share/test.mp4",
            "https://example.invalid/test.mp4", "javascript:hello.mp4", "ftp:clip.mp4",
            share, str(PureWindowsPath(share)), r"\\?\UNC\example.invalid\share\clip.mp4",
            r"\\.\pipe\clip.mp4", r"C:clip.mp4", "other.txt:stream.mp4",
            "NUL.mp4", "COM1.mp4", "aux.txt.mp4", "CONIN$.mp4", "clip\0.mp4",
            "video.mp4?arg=x.mp4", "video.mp4.exe", "movie.m3u8", "sound.wav",
        )
        with patch.object(sources, "_regular", return_value=False) as check:
            for value in values:
                with self.subTest(value=value):
                    self.assertIsNone(sources.resolve_video(value, self.root))
            check.assert_not_called()

    def test_reject_unavailable_files_links_and_mapped_drives(self):
        (self.root / "folder.mp4").mkdir()
        for name in ("folder.mp4", "gone.mp4", ""):
            self.assertIsNone(sources.resolve_video(name, self.root))
        with patch.object(sources, "_local_drive", return_value=False):
            self.assertIsNone(sources.resolve_video(self.video.name, self.root))
        for info in (SimpleNamespace(st_mode=stat.S_IFLNK),
                     SimpleNamespace(st_mode=stat.S_IFDIR,
                                     st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT)):
            with patch.object(Path, "lstat", return_value=info) as check:
                self.assertIsNone(sources.resolve_video(self.video.name, self.root))
                check.assert_called_once()

    def test_reject_obvious_playlists_and_executables_even_with_a_video_suffix(self):
        for content in (b"MZ\x90\0", b"#!/bin/sh", b"\x7fELF", b"\xef\xbb\xbf#EXTM3U\n",
                        b"[playlist]\n", b"ffconcat version 1.0\n", b"<ASX>", b"https://x"):
            with self.subTest(header=content), patch.object(sources, "_ffmpeg") as probe:
                self.video.write_bytes(content)
                self.assertIsNone(sources.resolve_video(self.video.name, self.root))
                self.assertIsNone(sources.source_info(self.video, None, [])["video"])
                probe.assert_not_called()

    @patch.object(sources, "_ffmpeg")
    def test_m4a_header_wins_over_transcript_and_original_media(self, probe):
        self.video.write_bytes(movie(200))
        audio = self.root / "track.m4a"
        for version in (0, 1):
            with self.subTest(version=version):
                audio.write_bytes(movie(12.345, version))
                result = sources.source_info(self.video, audio, [{"end": 2.0}])
                self.assertEqual(result, {"video": self.video.as_uri(), "duration": 12.345,
                                          "size": self.video.stat().st_size})
        self.assertEqual(sources.source_info(self.video, None, [])["duration"], 200.0)
        probe.assert_not_called()

    @patch.object(sources, "_ffmpeg")
    def test_flac_and_wave_do_not_need_ffmpeg_or_create_video_links(self, probe):
        audio = self.root / "track.flac"
        info = (16000 << 44) | (15 << 36) | 40000
        audio.write_bytes(b"fLaC\x80\0\0\x22" + bytes(10) + info.to_bytes(8, "big") + bytes(16))
        result = sources.source_info(None, audio, [])
        self.assertEqual(result, {"video": None, "duration": 2.5, "size": audio.stat().st_size})
        audio = self.root / "track.wav"
        with wave.open(str(audio), "wb") as wav:
            wav.setparams((1, 2, 8000, 0, "NONE", "NONE"))
            wav.writeframes(bytes(20000))
        self.assertEqual(sources.source_info(audio, None, []),
                         {"video": None, "duration": 1.25, "size": audio.stat().st_size})
        probe.assert_not_called()

    @patch.object(sources, "_ffmpeg", side_effect=RuntimeError)
    def test_malformed_wave_metadata_uses_transcript_if_probe_is_unavailable(self, probe):
        audio = self.root / "bad.wav"
        with wave.open(str(audio), "wb") as wav:
            wav.setparams((1, 2, 8000, 0, "NONE", "NONE"))
            wav.writeframes(bytes(200))
        header = bytearray(audio.read_bytes())
        header[24:28] = bytes(4)  # Invalid sampling rate.
        audio.write_bytes(header)
        result = sources.source_info(None, audio, [{"end": 3.5}])
        self.assertEqual(result["duration"], 3.5)
        probe.assert_called_once()

    @patch.object(sources, "_ffmpeg", return_value="ffmpeg")
    @patch.object(sources.subprocess, "run")
    def test_probe_reads_metadata_only_and_limits_protocols_and_time(self, run, _ffmpeg):
        run.return_value = SimpleNamespace(stderr=b"  Duration: 01:02:03.25, start: 0.0\n")
        result = sources.source_info(self.video, None, [])
        self.assertEqual(result["duration"], 3723.25)
        cmd = run.call_args.args[0]
        self.assertEqual(cmd[cmd.index("-protocol_whitelist") + 1], "file")
        self.assertNotIn("concat", cmd[cmd.index("-format_whitelist") + 1])
        self.assertEqual(cmd[-2:], ["-i", str(self.video)])
        self.assertFalse(run.call_args.kwargs.get("shell"))
        self.assertGreater(run.call_args.kwargs["timeout"], 0)
        self.assertLessEqual(run.call_args.kwargs["timeout"], 10)

    @patch.object(sources, "_ffmpeg", return_value="ffmpeg")
    @patch.object(sources.subprocess, "run")
    def test_incomplete_metadata_falls_back_to_latest_segment(self, run, _ffmpeg):
        self.video.write_bytes(box(b"moov", box(b"mvhd", b"")))
        segments = [{"end": 4.125}, {"end": 1.0}]
        for failure in (subprocess.TimeoutExpired("ffmpeg", 5), OSError()):
            run.side_effect = failure
            self.assertEqual(sources.source_info(self.video, None, segments)["duration"], 4.125)
        self.assertEqual(sources.source_info(None, None, []),
                         {"video": None, "duration": 0.0, "size": 0})
        self.assertEqual(sources.source_info(None, None, segments)["duration"], 4.125)


if __name__ == "__main__":
    unittest.main()
