"""Reconstruct a small six-folder archive from invented data only."""

import io
import json
import os
from pathlib import Path
import re
import tempfile
import unittest
from contextlib import redirect_stdout, redirect_stderr

from interview_atlas.__main__ import main


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(data, encoding="utf-8")


def fictional(root):
    name = "Meadow"
    row = dict(t=2, q="How do I reserve a plot?", a="I check the remaining plots.",
               note="Explain concurrency.", tag="availability")
    lib = dict(id="42", name=name, date="2025-01-03", source="", duration=19.5,
               audio="media/example.flac", srt="subs/one.srt", txt="subs/one.txt",
               segments=[[2, 4, row["q"]], [5, 11.125, row["a"]]], cards=[row], summary="Check races.")
    save(root / "library.js", "window.LIBRARY=" + json.dumps({"items": [lib]}) + ";")
    save(root / lib["audio"], "synthetic audio fixture")
    save(root / lib["srt"], "1\n00:00:02,000 --> 00:00:04,000\n" + row["q"])
    save(root / lib["txt"], "A verbatim text file.")
    save(root / "more" / "original.md", "Preserve even unindexed documents.")
    save(root / "garden.mp4", "synthetic video fixture")
    docs = {}
    for key in ["review42", "report0", "report1", "report2", "report3"]:
        docs[key] = [key, "<p>inert markup</p>", f"notes/{key}.md"]
        save(root / docs[key][2], "# " + key + "\n[Listen](../player.html#id=42&t=2)\n"
             "Original evidence. </script><img src=x>")
    db = dict(reviews=[dict(id="42", n=name, count=1, src="garden.mp4")],
              groups={"S9": "Reservations"}, reports=["a", "b", "c", "d"], docs=docs,
              rows=[dict(row, i="42", k="42.1", g="S9", cat="S", no=1)])
    return db


def payload(folder):
    page = (folder / "index.html").read_text(encoding="utf-8")
    return json.loads(re.search(r'<script type="application/json" id="atlas">(.*?)</script>', page, re.S)[1])


class Migration(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.source = self.base / "old"
        self.dest = self.base / "new"
        self.db = fictional(self.source)
        self.entry = self.source / "我的面试档案.html"
        self.write_index()

    def write_index(self):
        save(self.entry, '<script type="application/json" id="knowledge">'
             + json.dumps(self.db) + '</script><script>throw Error("never run")</script>'
             + '''<section class="feature"><h2>Book safely</h2><p>Test a retry.</p>'''
             + """'+listen('42',2,'First answer')+'</section>""")

    def invoke(self, *args, fails=False):
        out = io.StringIO()
        with redirect_stdout(out), redirect_stderr(out):
            status = main([str(a) for a in args])
        self.assertEqual(status, int(fails), out.getvalue())
        return out.getvalue()

    def test_sources_original_reports_and_cues_survive(self):
        before = {p.relative_to(self.source): p.read_bytes()
                  for p in self.source.rglob("*") if p.is_file()}
        self.invoke("migrate", self.entry, "-o", self.dest)
        self.invoke("verify", self.dest, "--source", self.source)
        for rel, raw in before.items():
            self.assertEqual((self.source / rel).read_bytes(), raw)
            copy = self.dest / "legacy-original" / rel
            self.assertEqual(copy.read_bytes(), raw)
            self.assertFalse(copy.samefile(self.source / rel))
        data = payload(self.dest)
        s, = data["sessions"]
        self.assertEqual((s["date"], s["duration"]), ("2025-01-03", 19.5))
        self.assertEqual(s["video"], (self.source / "garden.mp4").resolve(strict=True).as_uri())
        self.assertEqual(s["cards"][0]["tag"], "availability")
        self.assertEqual(s["cards"][0]["topic"], "Reservations")
        self.assertEqual(s["segments"][1]["end"], 11.125)
        self.assertEqual(data["legacy"]["timestamps"], 5)
        self.assertEqual(len(data["legacy"]["reports"]), 4)
        self.assertEqual(len(data["insights"]["reports"]), 4)
        self.assertEqual(data["legacy"]["featured"]["links"][0]["id"], s["id"])
        for report in data["legacy"]["reports"]:
            self.assertIn(f"../index.html#id={s['id']}&t=2", report["text"])
        self.assertIn("Original evidence", s["reviewText"])
        self.assertNotIn("<img", s["reviewText"])
        self.assertIn("我的面试档案.html", data["legacy"]["pages"])
        self.assertNotIn("<img src=x>", (self.dest / "index.html").read_text(encoding="utf-8"))
        for key, src in (("plain", "subs/one.txt"), ("transcript", "subs/one.srt"),
                         ("audio", "media/example.flac")):
            self.assertEqual((self.dest / s[key]).read_bytes(), (self.source / src).read_bytes())

    def test_edits_after_last_subtitle_and_fractional_links(self):
        self.db["rows"][0]["t"] = 15.25
        self.db["rows"][0]["k"] = 37
        self.write_index()
        lib = self.source / "library.js"
        save(lib, lib.read_text(encoding="utf-8").replace('"t": 2,', '"t": 15.25,'))
        save(self.source / "notes/review42.md", "[Listen](../player.html#id=42&t=15.25)")
        self.invoke("migrate", self.source, "-o", self.dest)
        session, = payload(self.dest)["sessions"]
        self.assertIn("&t=15.25)", session["reviewText"])
        edit = {k: session[k] for k in ("id", "revision", "cards")}
        edit["summary"] = "Updated summary"
        card, = edit["cards"]
        card.pop("group")
        card.pop("tag")
        self.assertEqual(card["legacyKey"], "37")
        edits = self.base / "edits.json"
        for t, fails in [(15.25, False), (20, True)]:
            card["t"] = t
            save(edits, json.dumps({"format": "interview-atlas-edits-v1", "reviews": [edit]}))
            out = self.base / str(t)
            self.invoke("migrate", self.source, "--edits", edits, "-o", out, fails=fails)
            if not fails:
                result, = payload(out)["sessions"]
                self.assertEqual(result["summary"], edit["summary"])
                self.assertEqual(result["cards"][0]["t"], t)
                self.assertEqual(result["segments"], session["segments"])

    def test_plain_reuse_cannot_silently_drop_imported_interviews(self):
        self.invoke("migrate", self.source, "-o", self.dest)
        more = self.base / "additional"
        save(more / "new.txt", "Another session.")
        out = self.base / "next"
        self.assertIn("migrate", self.invoke("build", more, "--reuse", self.dest, "-o", out, fails=True))
        self.assertFalse(out.exists())

    def test_reuse_checks_identities_even_for_equal_size_replacement(self):
        original, changed = self.base / "all", self.base / "partial"
        for root, names in [(original, ("rose", "oak")), (changed, ("rose", "fern"))]:
            for name in names:
                save(root / (name + ".txt"), "Q: What changed?\nA: We added a queue.")
        args = ("migrate", self.source, "-o", self.dest, "--add", original)
        self.invoke(*args)
        before = payload(self.dest)
        target = self.base / "again"
        rebuild = ("migrate", self.source, "-o", target, "--reuse", self.dest)
        for extra, count in [((), 2), (("--add", changed), 1)]:
            result = self.invoke(*rebuild, *extra, fails=True)
            self.assertIn("--add", result)
            self.assertIn(f"omit {count} ", result)
            self.assertFalse(target.exists())
        self.invoke(*rebuild, "--add", original)
        self.assertEqual(payload(target)["sessions"], before["sessions"])
        smaller = self.base / "smaller"
        self.invoke("migrate", self.source, "-o", smaller, "--reuse", target, "--allow-omissions")
        self.assertEqual(len(payload(smaller)["sessions"]), 1)
        self.assertEqual(payload(self.dest), before)
        self.invoke("verify", target, "--source", self.source)

    def test_nested_structure_in_both_script_free_entries(self):
        save(self.source / "面试复练概览.html",
             '<section class="am-panel" id="panel-A"><h2>Garden</h2>'
             '<ul><li>Outer<ul><li>Inner</li></ul></li></ul>'
             '<blockquote><p>Quote 1</p><p>Quote 2</p></blockquote>'
             '<p>Literal **stars**</p></section>')
        self.invoke("migrate", self.source, "-o", self.dest)
        for page in ["index.html", "面试复练概览.html"]:
            body = (self.dest / page).read_text(encoding="utf-8")
            self.assertIn("<li>Outer<ul><li>Inner</li></ul></li>", body)
            self.assertIn("<blockquote><p>Quote 1</p><p>Quote 2</p></blockquote>", body)
            self.assertIn("<p>Literal **stars**</p>", body)

    def test_balanced_and_escaped_links_survive_without_enabling_unknown_targets(self):
        save(self.source / "more" / "x(1).txt", "fixture")
        save(self.source / "more" / "x(5.txt", "fixture")
        save(self.source / "more" / "x(1(2)).txt", "fixture")
        save(self.source / "notes" / "review42.md",
             r"[one](../more/x(1).txt) [two](../more/x\(1\).txt) "
             r"[three](../more/x(1(2)).txt) [absent](../more/missing(1).txt) "
             r"[web](https://example.org/(1)) [bad](unbalanced(1)")
        save(self.source / "复练清单.md", '[four](more/x(1).txt) [five](more/x(1).txt "hint") '
             '[six](<more/x(5.txt>) [gone](removed(1).txt)')
        save(self.source / "面试复练概览.html",
             '<section class="am-panel" id="panel-A"><p><a href="more/x(1).txt">five</a><a href="absent.txt">gone</a></p></section>')
        self.invoke("migrate", self.source, "-o", self.dest)
        data = payload(self.dest)
        history = data["legacy"]
        doc = data["sessions"][0]["reviewText"]
        keys = re.findall(r"#ref=([0-9a-f]+)", doc)
        self.assertEqual([history["refs"][key]["file"] for key in keys],
                         ["more/x(1).txt", "more/x(1).txt", "more/x(1(2)).txt"])
        self.assertNotIn("https:", doc)
        self.assertEqual(history["inert"], 5)
        self.assertEqual(json.loads((self.dest / "01-sources/migration.json").read_text())["inert"], 5)
        self.assertEqual(history["checklist"].count("#ref=" + keys[0]), 2)
        last = re.findall("#ref=([0-9a-f]+)", history["checklist"])[-1]
        self.assertEqual(history["refs"][last]["file"], "more/x(5.txt")
        self.assertIn("#ref=" + keys[0], history["checklist"])
        self.assertIn("#ref=" + keys[0], history["overview"]["panels"][0]["text"])

    def test_modified_snapshot_or_changed_source_fails_verification(self):
        self.invoke("migrate", self.source, "-o", self.dest)
        save(self.source / "other.txt", "New input")
        self.invoke("verify", self.dest, "--source", self.source, fails=True)
        self.invoke("verify", self.dest)
        save(self.dest / "legacy-original" / "subs" / "one.txt", "Altered backup")
        self.invoke("verify", self.dest, fails=True)

    def test_link_labels_are_balanced_escaped_and_counted_in_all_documents(self):
        save(self.source / "more" / "x[1].txt", "synthetic")
        body = (r"[a\]b](../player.html#id=42&t=2) "
                r'[c[part [2]]](<../more/x[1].txt> "title") '
                r"[d\[tag\]\|cell](../more/x\[1\].txt) "
                r"[no[match]](../missing.md) [unclosed](path(1)" "\n"
                r"\[literal](../player.html#id=42&t=7) [](/unknown)")
        for name in ("review42", "report0"):
            save(self.source / "notes" / (name + ".md"), body)
        save(self.source / "复练清单.md", r"[practice [day 1]](player.html#id=42&t=2)")
        save(self.source / "面试复练概览.html",
             '<section class="am-panel" id="panel-A"><p>'
             '<a href="player.html#id=42&amp;t=2">part [A] &amp; [B]</a></p></section>')
        self.invoke("migrate", self.source, "-o", self.dest)
        data = payload(self.dest)
        session, = data["sessions"]
        info = data["legacy"]
        self.assertEqual(session["reviewText"], info["reports"][0]["text"])
        doc = session["reviewText"]
        self.assertIn(f"[a&#93;b](../index.html#id={session['id']}&t=2)", doc)
        self.assertIn("[c&#91;part &#91;2&#93;&#93;](../index.html#ref=", doc)
        self.assertIn("[d&#91;tag&#93;&#124;cell](../index.html#ref=", doc)
        self.assertIn("[practice &#91;day 1&#93;](index.html#id=", info["checklist"])
        self.assertIn("[part &#91;A&#93; &amp; &#91;B&#93;](../index.html#id=",
                      info["overview"]["panels"][0]["text"])
        self.assertEqual(doc.count("#ref="), 2)
        self.assertEqual(info["inert"], 6)
        self.assertEqual(info["timestamps"], 5)  # one review and four reports
        self.assertIn("&#91;unclosed&#93;(path(1)", doc)
        self.assertNotIn(f"#id={session['id']}&t=7", doc)

    def test_attachment_checks_allow_legacy_clocks_and_recheck_reader_files(self):
        save(self.source / "subs/one.txt", "\ufeff[00:00:02 - 00:00:04] How do I reserve a plot?\n"
             "[00:00:05 - 00:00:11] I check the remaining plots.\n")
        save(self.source / "subs/one.srt", "1\n00:00:02,000 --> 00:00:04,000\nHow do I reserve a plot?\n\n"
             "2\n00:00:05,000 --> 00:00:11,125\nI check the\nremaining plots.\n")
        result = self.invoke("migrate", self.source, "-o", self.dest)
        self.assertIn("Legacy question indexes at migration: matched", result)
        self.assertIn("Reader vs TXT: 1 matched", result)
        self.assertIn("Reader vs SRT: 1 matched", result)
        data = payload(self.dest)
        session, = data["sessions"]
        checks = {session["id"]: dict(txt="matched", srt="matched")}
        self.assertEqual(data["legacy"]["transcriptChecks"], checks)
        summary = json.loads((self.dest / "01-sources/migration.json").read_text())
        self.assertEqual(summary["transcriptChecks"], checks)
        self.assertEqual(summary["indexes"], "matched")
        # The backup still matches the source even when a reader copy has changed.
        save(self.dest / session["plain"], "How do I reserve a plot?\nA revised answer.\n")
        sub = self.dest / session["transcript"]
        save(sub, sub.read_text().replace("11,125", "11,126"))
        result = self.invoke("verify", self.dest, "--source", self.source)
        self.assertIn("original files against the backup inventory and source", result)
        self.assertIn("Reader vs TXT: 0 matched, 1 different", result)
        self.assertIn("Reader vs SRT: 0 matched, 1 different", result)
        self.assertIn("Warning:", result)
        self.assertNotIn("A revised answer", result)

    def test_unreadable_or_changed_attachments_are_nonfatal_and_not_rewritten(self):
        save(self.source / "subs/one.txt", "[00:01 - 00:04] How do I reserve a plot?\n"
             "[00:05 - 00:11] I check the remaining plots.\n")
        save(self.source / "subs/one.srt", "manually edited without timing")
        result = self.invoke("migrate", self.source, "-o", self.dest)
        self.assertIn("Warning:", result)
        data = payload(self.dest)
        session, = data["sessions"]
        self.assertEqual(data["legacy"]["transcriptChecks"][session["id"]],
                         dict(txt="different", srt="unreadable"))
        self.assertEqual((self.dest / session["transcript"]).read_text(), "manually edited without timing")
        self.assertEqual(len(session["segments"]), 2)
        self.assertIn("1 unreadable", self.invoke("verify", self.dest))

    def test_migrated_edits_survive_and_new_inputs_are_incremental(self):
        new = self.base / "more"
        save(new / "new.txt", "Q: What changed?\nA: We added a queue.")
        self.invoke("migrate", self.source, "-o", self.dest, "--add", new)
        imported = next(s for s in payload(self.dest)["sessions"] if s.get("legacyId"))
        edit = {k: imported[k] for k in ("id", "revision", "summary", "cards")}
        c = edit["cards"][0]
        c.pop("group")
        c.pop("tag")
        c["q"] = "Corrected wording"
        c["mastery"] = "practice"
        edits = self.base / "edits.json"
        save(edits, json.dumps({"format": "interview-atlas-edits-v1", "reviews": [edit]}))
        last = self.dest
        for name, opts in [("b", ["--edits", edits]), ("c", [])]:
            result = self.base / name
            self.invoke("migrate", self.source, "-o", result, "--reuse", last, "--add", new, *opts)
            data = payload(result)
            self.assertEqual(len(data["sessions"]), 2)
            migrated = next(s for s in data["sessions"] if s.get("legacyId"))
            self.assertEqual(migrated["cards"][0]["q"], "Corrected wording")
            self.assertEqual(migrated["cards"][0]["tag"], "availability")
            self.assertEqual(migrated["cards"][0]["mastery"], "practice")
            self.assertIn("Original evidence", migrated["reviewText"])
            last = result

    def test_foreign_script_traversal_and_conflicting_cards_are_refused(self):
        self.db["rows"][0]["a"] = "Changed in one index"
        self.write_index()
        self.invoke("migrate", self.source, "-o", self.dest, fails=True)
        self.db = fictional(self.source)
        self.db["docs"]["report0"][2] = "../outside.md"
        save(self.base / "outside.md", "private")
        self.write_index()
        self.invoke("migrate", self.source, "-o", self.dest, fails=True)
        self.db = fictional(self.source)
        self.write_index()
        save(self.source / "library.js", "window.LIBRARY=runCode()")
        self.invoke("migrate", self.source, "-o", self.dest, fails=True)
        self.assertFalse(self.dest.exists())

    def test_missing_video_keeps_audio_and_records_a_warning(self):
        self.db["reviews"][0]["src"] = "missing.mp4"
        self.write_index()
        self.invoke("migrate", self.source, "-o", self.dest)
        data = payload(self.dest)
        self.assertIsNone(data["sessions"][0]["video"])
        self.assertEqual(data["legacy"]["unavailableVideos"], 1)

    def test_rejects_overlapping_output_and_inaccessible_tree(self):
        from unittest.mock import patch
        self.invoke("migrate", self.source, "-o", self.source / "new", fails=True)
        with patch("interview_atlas.legacy.os.walk", side_effect=PermissionError("inaccessible")):
            self.invoke("migrate", self.source, "-o", self.dest, fails=True)
        self.assertFalse(self.dest.exists())

    def test_never_writes_to_source_or_follows_external_links(self):
        self.invoke("migrate", self.source, "-o", self.source / "new", fails=True)
        try:
            os.symlink(self.base, self.source / "outside", target_is_directory=True)
        except OSError:
            self.skipTest("Symlink creation is not available")
        self.invoke("migrate", self.source, "-o", self.dest, fails=True)
        self.assertFalse(self.dest.exists())
