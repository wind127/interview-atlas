"""Offline library and in-place reader upgrades using synthetic records."""

import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from interview_atlas.__main__ import main
from interview_atlas.library import LOADER, library_script, load_library, read_reader
from test_legacy import fictional, save


class Library(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.out = self.base / "InterviewAtlas"
        self.index = self.out / "index.html"
        self.source = self.out / "data/library.js"
        self.board = self.out / "atlas-board.html"

    def cli(self, *args, fails=False):
        stream = io.StringIO()
        with redirect_stderr(stream), redirect_stdout(stream):
            result = main([str(a) for a in args])
        self.assertEqual(result, int(fails), stream.getvalue())
        return stream.getvalue()

    def test_separate_reader_contains_no_session_or_static_snapshot(self):
        src = self.base / "inputs"
        save(src / "2026-07-01.txt", "Q: Plant sunflowers?\nA: Yes, with </script> and 测试.")
        self.cli("build", src, "--library", "-o", self.out)
        html = self.index.read_text(encoding="utf-8")
        self.assertIn('<script type="application/json" id="atlas"></script>\n' + LOADER, html)
        self.assertIn("script-src 'self' 'unsafe-inline'", html)
        self.assertIn('href="atlas-board.html"', html)
        self.assertNotIn("sunflowers", html)
        self.assertIn("staticBoard", self.board.read_text(encoding="utf-8"))
        source = self.source.read_bytes()
        self.assertNotIn(b"<", source)
        self.assertNotIn(b"\r", source)
        data = load_library(self.out)
        self.assertEqual(data, read_reader(self.out))
        self.assertEqual(source, library_script(data).encode("utf-8"))
        session, = data["sessions"]
        self.assertNotIn("source", session)
        self.assertNotIn("method", session)
        self.assertIn("</script> and 测试", session["segments"][-1]["text"])

    def test_upgrade_preserves_inline_contents_and_saves_the_previous_page(self):
        self.cli("demo", "-o", self.out)
        self.assertFalse(self.source.exists())
        before = self.index.read_bytes()
        self.assertNotIn(LOADER.encode(), before)
        self.assertIn(b"script-src 'unsafe-inline'", before)
        expected = read_reader(self.out)
        self.cli("upgrade", self.out)
        self.assertEqual(expected, load_library(self.out))
        backup, = (self.out / "data/backups").glob("index-*.html.bak")
        self.assertEqual(backup.read_bytes(), before)
        self.assertIn("already current", self.cli("upgrade", self.out))
        self.assertEqual(list(backup.parent.iterdir()), [backup])
        self.assertNotIn(b"Orchid", self.index.read_bytes())
        self.assertIn(b"Orchid", self.source.read_bytes())

    def test_inline_upgrade_rejects_a_reader_from_a_different_revision(self):
        src = self.base / "source"
        other = self.base / "other"
        save(src / "same.txt", "Q: What did you grow?\nA: Peas.")
        self.cli("build", src, "-o", self.out)
        save(src / "same.txt", "Q: What did you grow?\nA: Beans.")
        self.cli("build", src, "-o", other)
        swapped = (other / "index.html").read_bytes()
        self.index.write_bytes(swapped)
        self.assertIn("revision", self.cli("upgrade", self.out, fails=True))
        self.assertEqual(self.index.read_bytes(), swapped)
        self.assertFalse((self.out / "data").exists())
        self.assertFalse(self.board.exists())

    def test_refresh_only_the_shell_preserving_saved_edits_and_static_files(self):
        self.cli("demo", "-o", self.out, "--library")
        data = load_library(self.out)
        data["sessions"][0].update(edited=True, summary="A newly saved summary.")
        self.source.write_bytes(library_script(data).encode("utf-8"))
        current = self.index.read_bytes()
        self.index.write_bytes(current + b"<!--older-->\n")
        unchanged = {p: p.read_bytes() for p in self.out.rglob("*") if p.is_file() and p != self.index}
        self.cli("upgrade", self.out)
        self.assertEqual(current, self.index.read_bytes())
        self.assertEqual(unchanged, {p: p.read_bytes() for p in unchanged})
        self.assertEqual(read_reader(self.out), data)

    def test_manifest_revisions_match_by_id_and_older_demos_remain_readable(self):
        self.cli("demo", "-o", self.out, "--library")
        manifest = self.out / "01-sources" / "manifest.json"
        rows = json.loads(manifest.read_text(encoding="utf-8"))
        original = load_library(self.out)
        self.assertGreater(len(rows), 1)
        self.assertEqual({row["id"]: row["revision"] for row in rows},
                         {s["id"]: s["revision"] for s in original["sessions"]})
        rows.reverse()
        save(manifest, json.dumps(rows))
        self.assertEqual(read_reader(self.out), original)
        rows[0].pop("revision")
        save(manifest, json.dumps(rows))
        with self.assertRaisesRegex(ValueError, "revision"):
            load_library(self.out)
        for row in rows:
            row.pop("revision", None)
        save(manifest, json.dumps(rows))
        self.assertIn("already current", self.cli("upgrade", self.out))
        self.assertEqual(read_reader(self.out), original)

    def test_migration_verification_reads_the_separate_data(self):
        old = self.base / "garden"
        db = fictional(old)
        entry = old / "archive.html"
        save(entry, '<script type="application/json" id="knowledge">' + json.dumps(db) + "</script>")
        self.cli("migrate", entry, "--library", "-o", self.out)
        result = self.cli("verify", self.out, "--source", old)
        self.assertIn("Reader vs SRT: 0 matched, 1 different", result)
        self.assertIn("Reader vs TXT: 0 matched, 1 different", result)

    def test_refuse_conflicts_and_unknown_pages(self):
        self.cli("demo", "-o", self.out)
        before = self.index.read_bytes()
        self.board.write_bytes(b"existing board")
        self.cli("upgrade", self.out, fails=True)
        self.assertFalse(self.source.exists())
        self.assertEqual(self.board.read_bytes(), b"existing board")
        self.board.rename(self.base / "retained-board")
        save(self.source, "unrelated data")
        self.cli("upgrade", self.out, fails=True)
        self.assertEqual(self.source.read_bytes(), b"unrelated data")
        self.assertEqual(self.index.read_bytes(), before)
        unrelated = self.base / "other"
        save(unrelated / "index.html", "<title>Different webpage</title>")
        self.cli("upgrade", unrelated, fails=True)
        self.assertFalse((unrelated / "data").exists())

    def test_refuse_broken_data_wrappers_before_replacing_anything(self):
        self.cli("demo", "-o", self.out, "--library")
        before = self.index.read_bytes() + b"<!--old-->"
        self.index.write_bytes(before)
        data = load_library(self.out)
        duplicate = dict(data, sessions=data["sessions"] * 2)
        for text in ["other = {};\n", library_script(data) + "doSomething();\n",
                     "globalThis.atlasDataText={};\n", library_script(duplicate)]:
            with self.subTest(prefix=text[:22]):
                self.source.write_bytes(text.encode())
                self.cli("upgrade", self.out, fails=True)
                self.assertEqual(self.index.read_bytes(), before)
                self.assertEqual(self.source.read_bytes(), text.encode())
        self.assertFalse((self.out / "data/backups").exists())

    def link_directory(self, link, external):
        try:
            link.symlink_to(external, target_is_directory=True)
        except OSError as error:
            if getattr(error, "winerror", None) != 1314:
                self.skipTest(str(error))
            # Non-elevated Windows accounts can still exercise the reparse-point guard.
            import _winapi
            _winapi.CreateJunction(str(external), str(link))

    def test_upgrade_accepts_windows_short_names_and_regular_directories(self):
        self.cli("demo", "-o", self.out)
        path = self.out
        if sys.platform == "win32":
            import ctypes
            buf = ctypes.create_unicode_buffer(32768)
            n = ctypes.windll.kernel32.GetShortPathNameW(str(path), buf, len(buf))
            self.assertTrue(0 < n < len(buf))
            path = Path(buf.value)
            self.assertTrue(path.samefile(self.out))
        self.cli("upgrade", path)
        self.assertTrue(self.source.is_file())

    def test_refuse_linked_ancestor_of_archive(self):
        self.cli("demo", "-o", self.out)
        original = self.index.read_bytes()
        container = self.base / "container"
        container.mkdir()
        self.out.rename(container / "archive")
        link = self.base / "alias"
        self.link_directory(link, container)
        self.cli("upgrade", link / "archive", fails=True)
        self.assertEqual((container / "archive/index.html").read_bytes(), original)
        self.assertFalse((container / "archive/data").exists())

    def test_refuse_linked_data_directories(self):
        self.cli("demo", "-o", self.out)
        external = self.base / "outside"
        external.mkdir()
        self.link_directory(self.out / "data", external)
        original = self.index.read_bytes()
        self.cli("upgrade", self.out, fails=True)
        self.assertEqual(self.index.read_bytes(), original)
        self.assertEqual(list(external.iterdir()), [])

    def test_refuse_a_split_archive_with_a_missing_or_nonstandard_board(self):
        self.cli("demo", "-o", self.out, "--library")
        previous = self.index.read_bytes() + b"<!--older-->\n"
        self.index.write_bytes(previous)
        other = self.base / "other.html"
        self.board.rename(other)
        self.cli("upgrade", self.out, fails=True)
        self.assertEqual(self.index.read_bytes(), previous)
        other.rename(self.board)
        custom = previous.replace(b"atlas-board.html", b"other.html")
        self.index.write_bytes(custom)
        self.cli("upgrade", self.out, fails=True)
        self.assertEqual(self.index.read_bytes(), custom)
        self.assertFalse((self.out / "data/backups").exists())

    def test_failed_page_replacement_preserves_the_original(self):
        self.cli("demo", "-o", self.out)
        original = self.index.read_bytes()
        with patch("interview_atlas.library.os.replace", side_effect=PermissionError("Busy")):
            self.cli("upgrade", self.out, fails=True)
        self.assertEqual(self.index.read_bytes(), original)
        backup, = (self.out / "data/backups").glob("index-*.html.bak")
        self.assertEqual(backup.read_bytes(), original)
        self.assertFalse(self.source.exists())
        self.assertFalse(self.board.exists())
        self.cli("upgrade", self.out)
        self.assertIn(LOADER.encode(), self.index.read_bytes())
