"""Black-box regression tests for rebuilding and reviewing fictional archives."""

import io
import json
import os
import re
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from interview_atlas import __main__ as cli


def snapshot(root):
    """A previous archive must remain byte-for-byte intact."""
    return {p.relative_to(root): p.read_bytes() for p in root.rglob("*") if p.is_file()}


def read(root, relative):
    return (root / relative).read_text(encoding="utf-8")


def sessions(root):
    html = read(root, "index.html")
    match = re.search(r'<script\b[^>]*\bid="atlas"[^>]*>(.*?)</script>', html, re.S)
    if not match:
        raise AssertionError("Missing embedded archive")
    return json.loads(match[1])["sessions"]


def edit(session, *, cards=None, summary="Checked against the script"):
    return {
        "id": session["id"], "revision": session["revision"], "summary": summary,
        "cards": session["cards"] if cards is None else cards,
    }


class IncrementalBuild(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.src = self.base / "interviews"
        self.src.mkdir()
        self.first = self.base / "first"
        self.second = self.base / "second"
        self.third = self.base / "third"

    def transcript(self, name="Orchard", answer="Mint"):
        path = self.src / (name + ".txt")
        path.write_text(
            "[00:00:01–00:00:03] Q: Which herb?\n"
            f"[00:00:04–00:00:08] A: {answer}\n",
            encoding="utf-8",
        )
        return path

    def edits(self, *reviews):
        data = {"format": "interview-atlas-edits-v1", "reviews": reviews}
        path = self.base / "browser edits.json"
        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        return path

    def invoke(self, output, *flags, demo=False, fails=False):
        command = ["demo"] if demo else ["build", str(self.src)]
        stream = io.StringIO()
        with redirect_stdout(stream), redirect_stderr(stream):
            code = cli.main([*command, "-o", str(output), *map(str, flags)])
        self.assertEqual(code, 1 if fails else 0, stream.getvalue())
        return stream.getvalue()

    def test_only_new_sessions_are_inferred_and_removed_sessions_stay_out(self):
        self.transcript()
        moved = self.transcript("Retired", "Saffron")
        self.invoke(self.first)
        original = snapshot(self.first)
        before = {s["name"]: s for s in sessions(self.first)}
        moved.rename(self.base / moved.name)
        self.transcript("New", "Tarragon")

        with patch.object(cli, "infer_review", wraps=cli.infer_review) as infer:
            self.invoke(self.second, "--reuse", self.first)
        infer.assert_called_once()
        after = {s["name"]: s for s in sessions(self.second)}
        self.assertEqual(set(after), {"Orchard", "New"})
        self.assertEqual(after["New"]["cards"][0]["a"], "Tarragon")
        for field in ("id", "revision", "cards", "segments"):
            self.assertEqual(after["Orchard"][field], before["Orchard"][field])
        published = b"".join(snapshot(self.second).values())
        self.assertNotIn(b"Saffron", published)
        self.assertNotIn(before["Retired"]["id"].encode(), published)
        self.assertEqual(snapshot(self.first), original)

    def test_unchanged_build_never_repeats_extraction(self):
        self.transcript()
        self.invoke(self.first, "--extract", "auto")
        session, = sessions(self.first)
        self.assertRegex(session["id"], r"^[0-9a-f]{12}$")
        self.assertRegex(session["revision"], r"^[0-9a-f]{64}$")
        self.assertIs(session["edited"], False)
        with patch.object(cli, "infer_review", wraps=cli.infer_review) as infer:
            self.invoke(self.second, "--reuse", self.first, "--extract", "auto")
        infer.assert_not_called()
        reused, = sessions(self.second)
        self.assertEqual(reused["cards"], session["cards"])
        self.assertEqual(len(reused["cards"]), 1)
        self.assertEqual(reused["revision"], session["revision"])

    def test_same_size_and_mtime_do_not_hide_a_content_change(self):
        path = self.transcript(answer="Mint")
        self.invoke(self.first)
        old, = sessions(self.first)
        stat = path.stat()
        self.transcript(answer="Dill")
        os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
        self.assertEqual(stat.st_size, path.stat().st_size)
        self.assertEqual(stat.st_mtime_ns, path.stat().st_mtime_ns)
        with patch.object(cli, "infer_review", wraps=cli.infer_review) as infer:
            self.invoke(self.second, "--reuse", self.first)
        infer.assert_called_once()
        new, = sessions(self.second)
        self.assertEqual(new["id"], old["id"])
        self.assertNotEqual(new["revision"], old["revision"])
        self.assertEqual(new["cards"][0]["a"], "Dill")
        self.assertIn("Dill", new["segments"][-1]["text"])
        self.assertNotIn("Mint", read(self.second, f"04-reviews/{new['id']}.md"))

    def test_switching_to_labels_invalidates_automatic_extraction(self):
        (self.src / "Orchard.txt").write_text(
            "Which herb did you choose?\nI planted mint in the shade.", encoding="utf-8",
        )
        self.invoke(self.first, "--extract", "auto")
        automatic, = sessions(self.first)
        self.assertEqual(len(automatic["cards"]), 1)
        with patch.object(cli, "infer_review", wraps=cli.infer_review) as infer:
            self.invoke(self.second, "--reuse", self.first, "--extract", "labels")
        infer.assert_called_once()
        session, = sessions(self.second)
        self.assertEqual(session["cards"], [])
        with patch.object(cli, "infer_review", wraps=cli.infer_review) as infer:
            self.invoke(self.third, "--reuse", self.second, "--extract", "labels")
        infer.assert_not_called()
        self.assertEqual(sessions(self.third)[0]["cards"], [])

    def test_sidecar_changes_are_not_masked_by_reuse(self):
        self.transcript()
        self.invoke(self.first)
        old, = sessions(self.first)
        sidecar = self.src / "Orchard.review.json"
        for previous, output, summary in (
            (self.first, self.second, "Sunlight checked"),
            (self.second, self.third, "Watering checked"),
        ):
            sidecar.write_text(json.dumps({"summary": summary, "cards": []}), encoding="utf-8")
            self.invoke(output, "--reuse", previous)
            updated, = sessions(output)
            self.assertEqual(updated["summary"], summary)
            self.assertEqual(updated["cards"], [])
            self.assertEqual(updated["segments"], old["segments"])
            self.assertNotEqual(updated["revision"], old["revision"])
            old = updated

    def test_invalid_new_input_and_existing_destination_preserve_older_archive(self):
        self.transcript()
        self.invoke(self.first)
        original = snapshot(self.first)
        self.second.mkdir()
        marker = self.second / "keep.txt"
        marker.write_text("do not replace", encoding="utf-8")
        self.invoke(self.second, "--reuse", self.first, fails=True)
        self.assertEqual(snapshot(self.second), {Path("keep.txt"): b"do not replace"})
        (self.src / "broken.srt").write_bytes(b"1\nwrong timing\nQuestion\n")
        self.invoke(self.third, "--reuse", self.first, fails=True)
        self.assertFalse(self.third.exists())
        self.assertEqual(snapshot(self.first), original)

    def test_overlapping_or_damaged_previous_archive_cannot_publish_a_build(self):
        self.transcript()
        self.invoke(self.first)
        original = snapshot(self.first)
        nested = self.first / "next"
        self.invoke(nested, "--reuse", self.first, fails=True)
        self.assertFalse(nested.exists())
        self.assertEqual(snapshot(self.first), original)

        session, = sessions(self.first)
        state = self.first / "01-sources" / "state" / f"{session['id']}.json"
        checkpoint = json.loads(state.read_text(encoding="utf-8"))
        checkpoint["review"]["summary"] = "Not the saved review"
        state.write_text(json.dumps(checkpoint), encoding="utf-8")
        damaged = snapshot(self.first)
        self.invoke(self.second, "--reuse", self.first, fails=True)
        self.assertFalse(self.second.exists())
        self.assertEqual(snapshot(self.first), damaged)

    def test_edits_replace_cards_in_reader_markdown_and_counts_then_survive_reuse(self):
        self.transcript()
        self.invoke(self.first)
        old, = sessions(self.first)
        original = snapshot(self.first)
        cards = [
            dict(t=1, q="Which seedling?", a="Peppermint", topic="Herbs",
                 category="projects", note="Explain the choice"),
            dict(t=4, q="Which bed?", a="North", topic="Herbs",
                 category="projects", note="Check the light"),
        ]
        review = edit(old, cards=cards, summary="已核对种植计划")
        self.invoke(self.second, "--reuse", self.first, "--edits", self.edits(review))
        self.invoke(self.third, "--reuse", self.second)
        for output in (self.second, self.third):
            with self.subTest(archive=output.name):
                updated, = sessions(output)
                self.assertIs(updated["edited"], True)
                self.assertEqual(updated["cards"], cards)
                self.assertEqual(updated["summary"], review["summary"])
                self.assertEqual(updated["segments"], old["segments"])
                report = read(output, f"04-reviews/{old['id']}.md")
                self.assertIn(review["summary"], report)
                self.assertNotIn("Which herb?", report)
                bank = read(output, "05-question-bank/projects.md")
                for c in cards:
                    for field in ("q", "a", "note"):
                        self.assertIn(c[field], report)
                        self.assertIn(c[field], bank)
                freq = read(output, "06-analysis/frequency.md")
                self.assertIn("| Herbs | 1 | 2 |", freq)
                self.assertNotIn("Which herb", freq)
                self.assertIn("Check the light", read(output, "06-analysis/gaps.md"))
        self.assertEqual(snapshot(self.first), original)

    def test_removing_all_cards_is_an_explicit_edit(self):
        self.transcript()
        self.invoke(self.first)
        old, = sessions(self.first)
        review = edit(old, cards=[], summary="Only keep the transcript")
        self.invoke(self.second, "--edits", self.edits(review))
        self.invoke(self.third, "--reuse", self.second)
        for output in (self.second, self.third):
            with self.subTest(archive=output.name):
                session, = sessions(output)
                self.assertIs(session["edited"], True)
                self.assertEqual(session["cards"], [])
                self.assertEqual(session["segments"], old["segments"])
                report = read(output, f"04-reviews/{old['id']}.md")
                self.assertIn(review["summary"], report)
                self.assertNotIn("Which herb?", report)
                self.assertNotIn("Which herb", read(output, "06-analysis/frequency.md"))
                self.assertNotIn("Which herb", read(output, "05-question-bank/fundamentals.md"))

    def test_partial_edits_merge_without_losing_an_earlier_manual_review(self):
        self.transcript("East")
        self.transcript("West", "Tarragon")
        self.invoke(self.first)
        by_name = {s["name"]: s for s in sessions(self.first)}
        east = edit(by_name["East"], summary="Keep transcript only", cards=[])
        west = edit(by_name["West"], summary="Reviewed the second plot")
        self.invoke(self.second, "--edits", self.edits(east))
        with patch.object(cli, "infer_review", wraps=cli.infer_review) as infer:
            self.invoke(self.third, "--reuse", self.second, "--edits", self.edits(west))
        infer.assert_not_called()
        final = {s["id"]: s for s in sessions(self.third)}
        for review in (east, west):
            session = final[review["id"]]
            self.assertIs(session["edited"], True)
            self.assertEqual(session["summary"], review["summary"])
            self.assertEqual(session["cards"], review["cards"])
            sidecar = json.loads(read(self.third, f"03-transcripts/{review['id']}.review.json"))
            self.assertEqual(sidecar["cards"], review["cards"])
            self.assertEqual(sidecar["summary"], review["summary"])

    def test_changed_source_warns_and_stops_inheriting_manual_edits(self):
        self.transcript()
        self.invoke(self.first)
        session, = sessions(self.first)
        review = edit(session, cards=[], summary="Only relevant to mint")
        self.invoke(self.second, "--edits", self.edits(review))
        previous = snapshot(self.second)
        self.transcript(answer="Dill")
        log = self.invoke(self.third, "--reuse", self.second)
        self.assertIn("prior edits", log.lower())
        rebuilt, = sessions(self.third)
        self.assertIs(rebuilt["edited"], False)
        self.assertNotEqual(rebuilt["revision"], review["revision"])
        self.assertEqual(rebuilt["cards"][0]["a"], "Dill")
        self.assertNotIn(review["summary"].encode(), b"".join(snapshot(self.third).values()))
        self.assertEqual(snapshot(self.second), previous)

    def test_stale_edit_rejected_even_when_session_name_is_unchanged(self):
        self.transcript(answer="Mint")
        self.invoke(self.first)
        old, = sessions(self.first)
        original = snapshot(self.first)
        path = self.edits(edit(old))
        self.transcript(answer="Dill")
        for options in ((), ("--reuse", self.first)):
            with self.subTest(reuse=bool(options)):
                self.invoke(self.second, *options, "--edits", path, fails=True)
                self.assertFalse(self.second.exists())
                self.assertEqual(snapshot(self.first), original)

    def test_unknown_or_duplicate_review_id_rejects_the_whole_file(self):
        self.transcript()
        self.invoke(self.first)
        session, = sessions(self.first)
        valid = edit(session)
        unknown = dict(valid, id="0" * 12 if valid["id"] != "0" * 12 else "1" * 12)
        for extra in (unknown, valid):
            with self.subTest(id=extra["id"]):
                self.invoke(self.second, "--edits", self.edits(valid, extra), fails=True)
                self.assertFalse(self.second.exists())

    def test_reject_invalid_card_times(self):
        self.transcript()
        self.invoke(self.first)
        session, = sessions(self.first)
        for time in (-1, 8.01, "1", True, None):
            with self.subTest(time=time):
                review = edit(session, cards=[dict(session["cards"][0], t=time)])
                self.invoke(self.second, "--edits", self.edits(review), fails=True)
                self.assertFalse(self.second.exists())

    def test_demo_accepts_partial_browser_edits(self):
        self.invoke(self.first, demo=True)
        first, *others = sessions(self.first)
        review = edit(first, cards=[], summary="Synthetic review only")
        self.invoke(self.second, "--edits", self.edits(review), demo=True)
        updated, *rest = sessions(self.second)
        self.assertEqual(updated["cards"], [])
        self.assertIs(updated["edited"], True)
        self.assertEqual(rest, others)
        self.assertIn(review["summary"], read(self.second, f"04-reviews/{first['id']}.md"))


if __name__ == "__main__":
    unittest.main()
