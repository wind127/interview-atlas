"""Black-box checks of the CLI, private output boundaries and portable links."""

import html
import io
import json
import re
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from interview_atlas.__main__ import main


class Archive(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.src = self.base / "input"
        self.src.mkdir()
        self.out = self.base / "output"

    def cli(self, *args, code=0):
        stream = io.StringIO()
        with redirect_stdout(stream), redirect_stderr(stream):
            status = main([str(a) for a in args])
        self.assertEqual(status, code, stream.getvalue())
        return stream.getvalue()

    def generate(self, *flags, code=0):
        return self.cli("build", self.src, "-o", self.out, *flags, code=code)

    def data(self):
        page = (self.out / "index.html").read_text(encoding="utf-8")
        block = re.search(r'<script type="application/json" id="atlas">(.*?)</script>', page, re.S)
        return json.loads(block[1])["sessions"]

    def test_demo_and_all_markdown_links(self):
        self.assertIn("3 sessions, 12 cards", self.cli("demo", "-o", self.out))
        self.assertEqual(len(self.data()), 3)
        self.assertEqual(len(list(self.out.glob("05-question-bank/*.md"))), 5)
        self.assertEqual(len(list(self.out.glob("06-analysis/*.md"))), 4)
        for path in self.out.glob("*/*.md"):
            for href in re.findall(r"\]\((.*?)\)", path.read_text(encoding="utf-8")):
                dest = (path.parent / href.partition("#")[0]).resolve()
                self.assertTrue(dest.is_file() and self.out.resolve() in dest.parents, href)
        self.cli("build", self.out / "03-transcripts", "-o", self.base / "edited")

    def test_category_links_include_chapters_reviews_and_navigation(self):
        self.cli("demo", "-o", self.out)
        sessions = self.data()
        for path in self.out.glob("05-question-bank/*.md"):
            groups = {}
            for session in sessions:
                for i, card in enumerate(session["cards"]):
                    if card["category"] != path.stem:
                        continue
                    link = f"../index.html#id={session['id']}&t={card['t']:g}&card={i}"
                    review = f"../04-reviews/{session['id']}.md"
                    groups.setdefault(card["topic"], []).append((review, link))
            expected = ["../index.html#" + key for key in ("home", "report0", "practice")]
            expected.extend(rows[0][1] for rows in groups.values())
            for rows in groups.values():
                for pair in rows:
                    expected.extend(pair)
            self.assertEqual(re.findall(r"\]\((.*?)\)", path.read_text(encoding="utf-8")), expected)

    def test_identical_names_untimed_and_count_by_session(self):
        for name in ("a", "b"):
            p = self.src / name
            p.mkdir()
            (p / "例.txt").write_text("问：项目？\n答：一次。\n问：项目？\n答：两次。", encoding="utf-8")
        self.generate()
        self.assertEqual(len({s["id"] for s in self.data()}), 2)
        freq = (self.out / "06-analysis/frequency.md").read_text(encoding="utf-8")
        self.assertIn("| 项目 | 2 | 4 |", freq)
        bank = (self.out / "05-question-bank/projects.md").read_text(encoding="utf-8")
        self.assertIn("&t=0&card=1", bank)

    def test_equal_cards_and_unsorted_times_have_stable_links(self):
        text = ("[00:08–00:09] Q: Why?\n[00:09–00:10] A: Yes.\n"
                "[00:01–00:02] Q: Why?\n[00:02–00:03] A: Yes.\n"
                "[00:01–00:02] Q: Why?\n[00:02–00:03] A: Yes.")
        (self.src / "example.txt").write_text(text, encoding="utf-8")
        self.generate()
        self.assertEqual([c["t"] for c in self.data()[0]["cards"]], [1, 1, 8])
        new = self.base / "second"
        self.cli("build", self.src, "-o", new, "--reuse", self.out)
        path = "05-question-bank/fundamentals.md"
        bank = (self.out / path).read_text(encoding="utf-8")
        self.assertIn("&t=1&card=1", bank)
        self.assertEqual(bank, (new / path).read_text(encoding="utf-8"))

    def test_multiline_fields_and_fractional_cues_survive_disk_exports(self):
        (self.src / "sample.txt").write_text("[00:00–00:06] Example", encoding="utf-8")
        row = dict(q="Review this code\n    if ready:", a="First line\n\n- next\n    if x < 4:\n"
                   "        send(items[0])\n\treturn\n</pre><img src=x> [link](file:fake)",
                   note="Check the output\n\n1. Repeat\n2. Confirm", topic="Debug", category="coding",
                   t=0.75001234567)
        (self.src / "sample.review.json").write_text(json.dumps(dict(cards=[row])), encoding="utf-8")
        self.generate()
        uid = self.data()[0]["id"]
        for name in ("05-question-bank/coding.md", "分类题库.md", f"04-reviews/{uid}.md"):
            body = (self.out / name).read_text(encoding="utf-8")
            blocks = re.findall(r"<pre>(.*?)</pre>", body, re.S)
            self.assertEqual(list(map(html.unescape, blocks)), [row[k] for k in ("q", "a", "note")])
            self.assertNotIn("<img", body)
            self.assertNotIn("](file:fake)", body)
        for doc in self.out.rglob("*.md"):
            for t in re.findall(r"&t=([^&]+)&card=0\)", doc.read_text(encoding="utf-8")):
                self.assertEqual(t, str(row["t"]), doc)

    def test_standalone_indexes_fall_back_to_the_reader(self):
        self.cli("demo", "-o", self.out)
        for name in ("分类题库", "面试知识库", "我的面试档案"):
            body = (self.out / f"{name}.md").read_text(encoding="utf-8")
            self.assertIn("](index.html#bank)", body)
            self.assertNotIn("](面试检索与回听.html)", body)
            self.assertNotIn("06-analysis/original/", body)
            if name != "分类题库":
                self.assertIn("](index.html#overview)", body)

    def test_no_guessed_speakers_or_embedded_code(self):
        attack = "</script><img src=x onerror=alert(1)>"
        path = self.src / "example.txt"
        path.write_text(attack, encoding="utf-8")
        self.assertIn("0 cards", self.generate())
        page = (self.out / "index.html").read_text(encoding="utf-8")
        self.assertNotIn(attack, page)
        self.assertNotIn(str(self.src), page)
        self.assertEqual(self.data()[0]["segments"][0]["text"], attack)
        self.assertEqual(path.read_text(encoding="utf-8"), attack)

    def test_empty_automatic_draft_does_not_mask_subsequent_edits(self):
        (self.src / "a.txt").write_text("Unlabelled", encoding="utf-8")
        self.generate()
        exported = self.out / "03-transcripts"
        self.assertEqual(len(list(exported.glob("*.draft.json"))), 1)
        next(exported.glob("*.txt")).write_text("Q: New?\nA: Yes.", encoding="utf-8")
        result = self.cli("build", exported, "-o", self.base / "second")
        self.assertIn("1 session, 1 card", result)

    def test_missing_ambiguous_and_unpaired_inputs_fail_cleanly(self):
        self.generate(code=1)
        (self.src / "one.review.json").write_text("{}", encoding="utf-8")
        self.generate(code=1)
        for ext in (".txt", ".srt"):
            (self.src / ("one" + ext)).write_text("sample", encoding="utf-8")
        self.assertIn("Multiple text", self.generate(code=1))
        self.assertFalse(self.out.exists())

    def test_never_overwrite_or_build_inside_input(self):
        (self.src / "a.txt").write_text("Hello", encoding="utf-8")
        self.cli("build", self.src, "-o", self.src / "sub", code=1)
        self.out.mkdir()
        keep = self.out / "existing.txt"
        keep.write_text("unchanged", encoding="utf-8")
        self.generate(code=1)
        self.assertEqual(keep.read_text(encoding="utf-8"), "unchanged")

    @patch("interview_atlas.__main__.model_review")
    @patch("interview_atlas.__main__.prepare_media")
    def test_sidecar_and_existing_text_take_precedence(self, media, model):
        (self.src / "a.mp4").write_bytes(b"fiction")
        (self.src / "a.txt").write_text("Q: Test?\nA: OK", encoding="utf-8")
        (self.src / "a.review.json").write_text('{"cards":[]}', encoding="utf-8")
        media.side_effect = lambda src, dest, **kw: dest.write_bytes(b"fictional audio")
        self.generate("--ollama", "sample")
        self.assertFalse(media.call_args.kwargs["transcribe"])
        model.assert_not_called()
        self.assertEqual(self.data()[0]["cards"], [])

    def test_chinese_fixture(self):
        example = Path(__file__).resolve().parents[1] / "examples"
        self.cli("build", example, "-o", self.out)
        session, = self.data()
        self.assertEqual(session["date"], "2026-04-05")
        self.assertEqual(session["cards"][1]["topic"], "请求幂等")
