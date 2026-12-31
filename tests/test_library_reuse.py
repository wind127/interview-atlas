"""Incremental rebuilds must include the last saved local review, not a stale snapshot."""

import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from interview_atlas.__main__ import main
from interview_atlas.incremental import EDITS
from interview_atlas.library import library_script, load_library
from test_incremental import edit, sessions, snapshot
from test_legacy import fictional, save
from test_screen_build import FRAMES


class LibraryReuse(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.src = self.base / "input"
        self.old = self.base / "old"
        self.data = self.old / "data" / "library.js"
        self.new = self.base / "new"
        self.text = "[00:01–00:03] Q: What did you grow?\n[00:03–00:05] A: Peas."
        save(self.src / "garden.txt", self.text)

    def invoke(self, *args, fails=False):
        log = io.StringIO()
        with redirect_stdout(log), redirect_stderr(log):
            status = main(list(map(str, args)))
        self.assertEqual(status, int(fails), log.getvalue())
        if fails:
            self.assertFalse(self.new.exists())
        return log.getvalue()

    def start(self):
        self.invoke("build", self.src, "--library", "-o", self.old)
        return load_library(self.old)

    def save_library(self, data):
        self.data.write_bytes(library_script(data).encode("utf-8"))

    def rebuild(self, *args, fails=False):
        return self.invoke("build", self.src, "--reuse", self.old, "-o", self.new, *args, fails=fails)

    def test_saved_reviews_propagate_but_generated_content_does_not_override_checkpoints(self):
        save(self.src / "tools.txt", self.text)
        data = self.start()
        by_name = {s["name"]: s for s in data["sessions"]}
        manual, untouched = by_name["garden"], by_name["tools"]
        manual.update(edited=True, summary="Reviewed growth", date="2020-12-23")
        manual["cards"][0].update(a="Yellow peas", mastery="practice", note="Measure yield")
        untouched.update(summary="Untrusted generated value", cards=[])
        self.save_library(data)
        previous = snapshot(self.old)
        self.rebuild("--library")
        rebuilt = {s["name"]: s for s in load_library(self.new)["sessions"]}
        self.assertEqual(rebuilt["garden"]["cards"], manual["cards"])
        self.assertEqual(rebuilt["garden"]["summary"], "Reviewed growth")
        self.assertNotEqual(rebuilt["garden"]["date"], manual["date"])
        self.assertFalse(rebuilt["tools"]["edited"])
        self.assertEqual(rebuilt["tools"]["cards"][0]["a"], "Peas.")
        self.assertNotEqual(rebuilt["tools"]["summary"], untouched["summary"])
        self.assertEqual(snapshot(self.old), previous)
        report = self.new / "04-reviews" / (manual["id"] + ".md")
        self.assertIn("Yellow peas", report.read_text(encoding="utf-8"))

    def test_explicit_edits_win_per_session_and_empty_reviews_survive(self):
        save(self.src / "tools.txt", self.text)
        data = self.start()
        for s in data["sessions"]:
            s.update(edited=True, summary="Saved", cards=[])
        self.save_library(data)
        chosen = data["sessions"][0]
        explicit = self.base / "changes.json"
        save(explicit, json.dumps({"format": EDITS, "reviews": [edit(chosen, summary="Explicit")]}))
        self.rebuild("--edits", explicit)
        for s in sessions(self.new):
            self.assertTrue(s["edited"])
            self.assertEqual(s["summary"], "Explicit" if s["id"] == chosen["id"] else "Saved")
            self.assertEqual(s["cards"], [])

    def test_changed_source_keeps_old_edits_in_previous_archive(self):
        data = self.start()
        data["sessions"][0].update(edited=True, summary="Saved", cards=[])
        self.save_library(data)
        save(self.src / "garden.txt", self.text.replace("Peas", "Beans"))
        self.assertIn("Source changed", self.rebuild())
        result, = sessions(self.new)
        self.assertFalse(result["edited"])
        self.assertEqual(result["cards"][0]["a"], "Beans.")
        self.assertEqual(load_library(self.old), data)

    def test_ocr_corrections_and_deletions_survive_rescan(self):
        (self.src / "waves.mp4").write_bytes(b"synthetic video")
        with (patch("interview_atlas.sources._seconds", return_value=21),
              patch("interview_atlas.__main__._seconds", return_value=21),
              patch("interview_atlas.screen_ocr.scan", return_value=FRAMES) as scan):
            self.invoke("build", self.src, "--screen-only", "--library", "-o", self.old)
            data = load_library(self.old)
            video = next(s for s in data["sessions"] if s.get("screen"))
            video["edited"] = True
            video["cards"] = [dict(video["cards"][-1], q="Reviewed prompt", a="Checked")]
            self.save_library(data)
            self.rebuild("--screen-only", "--screen-interval", "2")
            self.assertEqual(scan.call_count, 2)
        rebuilt = next(s for s in sessions(self.new) if s["id"] == video["id"])
        self.assertEqual(rebuilt["cards"], video["cards"])

    def test_invalid_edits_do_not_publish_or_mutate_previous_library(self):
        data = self.start()
        session, = data["sessions"]
        revision = session["revision"]
        session.update(edited=True, revision="0" * 64)
        self.save_library(data)
        before = snapshot(self.old)
        self.assertIn("Stale edit", self.rebuild(fails=True))
        self.assertEqual(snapshot(self.old), before)
        self.assertEqual(self.data.read_bytes(), library_script(data).encode("utf-8"))
        with self.assertRaisesRegex(ValueError, "revision"):
            load_library(self.old)
        session["revision"] = revision
        session["cards"][0]["t"] = 999
        self.save_library(data)
        self.assertIn("timestamp", self.rebuild(fails=True))
        self.data.write_bytes((library_script(data) + "throw Error('unexpected code');\n").encode())
        self.rebuild(fails=True)

    def test_unrelated_library_cannot_replace_the_reader_or_supply_edits(self):
        self.start()
        other = self.base / "another"
        self.invoke("demo", "--library", "-o", other)
        foreign = load_library(other)
        foreign["sessions"][0].update(edited=True, summary="Other garden")
        self.save_library(foreign)
        before = snapshot(self.old)
        self.assertIn("session inventory", self.rebuild(fails=True))
        self.assertIn("session inventory", self.invoke("upgrade", self.old, fails=True))
        self.assertEqual(before, snapshot(self.old))

    def test_same_stem_cannot_hide_a_swapped_library_even_before_editing(self):
        original = self.start()
        other = self.base / "another"
        save(self.src / "garden.txt", self.text.replace("Peas", "Beans"))
        self.invoke("build", self.src, "--library", "-o", other)
        foreign = load_library(other)
        here, there = original["sessions"][0], foreign["sessions"][0]
        self.assertEqual(here["id"], there["id"])
        self.assertNotEqual(here["revision"], there["revision"])
        manifest = self.old / "01-sources" / "manifest.json"
        rows = json.loads(manifest.read_text(encoding="utf-8"))
        for legacy in (False, True):
            with self.subTest(legacy=legacy):
                if legacy:
                    for row in rows:
                        row.pop("revision", None)
                    save(manifest, json.dumps(rows))
                self.save_library(foreign)
                before = snapshot(self.old)
                self.assertIn("revision", self.invoke("upgrade", self.old, fails=True))
                self.assertIn("revision", self.rebuild(fails=True))
                self.assertEqual(snapshot(self.old), before)
                self.assertFalse((self.old / "data" / "backups").exists())
                self.save_library(original)
                self.assertEqual(load_library(self.old), original)

    def test_legacy_manifest_never_uses_a_corrupt_checkpoint_for_upgrade(self):
        self.start()
        manifest = self.old / "01-sources" / "manifest.json"
        rows = json.loads(manifest.read_text(encoding="utf-8"))
        rows[0].pop("revision")
        save(manifest, json.dumps(rows))
        state = self.old / "01-sources" / "state" / (rows[0]["id"] + ".json")
        checkpoint = json.loads(state.read_text(encoding="utf-8"))
        checkpoint["revision"] = "0" * 64
        save(state, json.dumps(checkpoint))
        before = snapshot(self.old)
        self.assertIn("Corrupt checkpoint", self.invoke("upgrade", self.old, fails=True))
        self.assertEqual(snapshot(self.old), before)

    def test_missing_saved_library_never_falls_back_to_generated_cards(self):
        self.start()
        self.data.rename(self.base / "detached.js")
        self.assertIn("Missing data/library.js", self.rebuild(fails=True))
        self.data.parent.rename(self.base / "detached-data")
        for name in ("index.html", "atlas-board.html"):
            with self.subTest(missing=name):
                part, detached = self.old / name, self.base / name
                part.rename(detached)
                self.assertIn("Missing data/library.js", self.rebuild(fails=True))
                detached.rename(part)

    def test_legacy_and_added_sessions_reuse_edits_without_losing_provenance(self):
        legacy = self.base / "original"
        db = fictional(legacy)
        entry = legacy / "archive.html"
        save(entry, '<script type="application/json" id="knowledge">' + json.dumps(db) + "</script>")
        command = ("migrate", entry, "--add", self.src)
        self.invoke(*command, "--library", "-o", self.old)
        data = load_library(self.old)
        imported = next(s for s in data["sessions"] if s.get("legacyId"))
        added = next(s for s in data["sessions"] if not s.get("legacyId"))
        imported["edited"] = True
        imported["cards"][0].update(q="How do reservations work?", tag="Wrong", group="Wrong")
        added.update(edited=True, summary="Keep this summary.")
        self.save_library(data)
        self.invoke(*command, "--reuse", self.old, "-o", self.new)
        result = {s["id"]: s for s in sessions(self.new)}
        row, = result[imported["id"]]["cards"]
        self.assertEqual(row["q"], "How do reservations work?")
        self.assertEqual((row["tag"], row["group"], row["legacyKey"]),
                         ("availability", "Reservations", "42.1"))
        self.assertEqual(result[added["id"]]["summary"], added["summary"])
