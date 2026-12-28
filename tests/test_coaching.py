"""Local rehearsal must stay attributable to one card, including after export and reuse."""

from copy import deepcopy
from pathlib import Path
import json
import re
import tempfile
import unittest
from unittest.mock import patch

from interview_atlas.__main__ import main
from interview_atlas.analysis import analyze, enrich, session_review
from interview_atlas.review import infer_review, validate_review


PAIRS = [
    ("请做个自我介绍。", "嗯，我负责温室预约。"),
    ("你是怎么优化搜索的？", "我增加了索引。p95 从 250 毫秒降到 150 毫秒。"),
    ("为什么换成队列？", "我们有两种方案。"),
    ("如何避免重复请求？", "我不确定。"),
    ("How would you sort visits?", "I would sort by start time."),
]


def example(pairs=PAIRS, timed=True):
    segments = [dict(start=i * 3 if timed else 0, end=i * 3 + 2 if timed else 0, text=text)
                for i, text in enumerate(x for q, a in pairs for x in ("Q: " + q, "A: " + a))]
    return dict(id="0123456789ab", name="Greenhouse", method="labels", segments=segments,
                **infer_review(segments))


class Coaching(unittest.TestCase):
    def test_all_questions_keep_evidence_local_and_link_to_the_right_card(self):
        s = example()
        before = deepcopy(s)
        reports = analyze([s])
        enrich(s)
        self.assertEqual(analyze([s]), reports)
        self.assertEqual(validate_review({"cards": s["cards"]}, s["segments"])["cards"], s["cards"])
        text = session_review(s)
        self.assertIn("场次总览", text)
        self.assertIn("面试时间线", text)
        sections = text.split("\n### ")[1:]
        self.assertEqual(len(sections), len(PAIRS))
        for i, (q, a) in enumerate(PAIRS):
            card = s["cards"][i]
            self.assertEqual(dict(card, note=""), before["cards"][i])
            self.assertIn(q, sections[i])
            self.assertIn(a, sections[i])
            self.assertIn(f"&t={6 * i}&card={i}", sections[i])
            self.assertIn("〔", card["note"])
            self.assertIn("〔", sections[i])
            self.assertNotIn("Practice draft", sections[i])
        notes = [c["note"] for c in s["cards"]]
        self.assertIn("自我介绍", notes[0])
        self.assertIn("下降40%", notes[1])
        self.assertIn("备选方案", notes[2])
        self.assertIn("我不确定", notes[3])
        self.assertIn("Next drill", sections[4])
        self.assertIn("extra space", notes[4])
        self.assertNotIn("温室预约", sections[1])
        self.assertNotIn("p95", sections[2])
        self.assertNotIn("250", notes[4])
        original = deepcopy(s)
        enrich(s)
        self.assertEqual(original, s)

    def test_inferred_turns_keep_warning_and_guesses_are_not_measurements(self):
        segments = [dict(start=0, end=0, text=t) for t in
                    ("What changed?", "I am not sure. It fell from 100 to 50 ms.")]
        s = dict(id="0123456789ab", name="Trial", method="auto", **infer_review(segments))
        warning = s["cards"][0]["note"]
        enrich(s)
        note = s["cards"][0]["note"]
        self.assertTrue(note.startswith(warning))
        self.assertIn("not sure", note)
        self.assertNotIn("50%", note)
        self.assertIn("Text]", session_review(s))
        self.assertNotIn("50%", session_review(s))

    def test_disputed_metrics_and_edge_inputs(self):
        pairs = [("How did latency change?", "Latency did not drop from 200ms to 50ms."),
                 ("耗时变化如何？", "我们没有把平均延迟从100毫秒降到50毫秒。"),
                 ("What is the time complexity?", "Linear time and constant space.")]
        s = example(pairs)
        enrich(s)
        text = session_review(s)
        for value in ("75%", "50%", "Interleave two requests", "recovery step"):
            self.assertNotIn(value, text)
        self.assertIn("edge input", text)
        self.assertIn("did not drop", text)
        self.assertIn("没有把", text)

    def test_discussion_of_a_test_is_part_of_the_answer(self):
        cues = [dict(start=i, end=i+1, text=x) for i, x in enumerate((
            "如何测试缓存一致性？", "我会先模拟两个并发写入。", "再核对数据库和缓存是否相同。",
            "为什么选择 Redis？", "因为需要过期策略。"))]
        cards = infer_review(cues)["cards"]
        self.assertEqual(len(cards), 2)
        self.assertIn("是否相同", cards[0]["a"])
        s = dict(method="auto", cards=cards)
        enrich(s)
        note = s["cards"][0]["note"]
        self.assertLess(note.index("先模拟"), note.index("再核对"))

    def test_edit_replaces_obsolete_generated_suggestions_only(self):
        from interview_atlas.analysis import refresh_drafts
        s = example()
        enrich(s)
        s["method"] = "edited"
        changed, personal = s["cards"][:2]
        changed["a"] = "我负责仓储规划。"
        personal["note"] += " Keep my update"
        before = personal["note"]
        refresh_drafts(s, "auto", {})
        self.assertNotIn("温室预约", changed["note"])
        self.assertIn("仓储规划", changed["note"])
        self.assertEqual(before, personal["note"])

    def test_protected_sources_and_notes(self):
        for change in (dict(edited=True), dict(method="sidecar"), dict(method="legacy"),
                       dict(method="edited"), dict(method="ollama"), dict(legacyId=0),
                       dict(method="fictional"), dict(reviewText="Original review")):
            s = example() | change
            original = deepcopy(s)
            enrich(s)
            self.assertEqual(original, s)
        s = example()
        s["cards"][1]["note"] = "[Auto draft] My own correction"
        enrich(s)
        self.assertEqual(s["cards"][1]["note"], "[Auto draft] My own correction")
        self.assertIn("My own correction", session_review(s))

    def test_plain_text_prompts_and_markdown_safety(self):
        question = "Why did you change the queue?"
        payload = "![x](https://invalid.example/x) <img> [open](file:secret)"
        s = example([(question, "It improved by 60%."), ("What next?", payload)], timed=False)
        enrich(s)
        self.assertIn("〔baseline〕", s["cards"][0]["note"])
        text = session_review(s)
        self.assertNotIn("<img>", text)
        self.assertNotIn("https://", text)
        self.assertNotIn("](file:", text)
        self.assertIn("Text]", text)
        self.assertIn("&t=0&card=1", text)
        self.assertNotIn("00:00", text)

    def test_cleaned_heading_and_late_qualifier_survive_shortening(self):
        question = "嗯，那个，请问一下，你如何优化性能？"
        answer = "计划反复测试" * 60 + "，但我不确定能否达到目标。"
        s = example([(question, answer)])
        enrich(s)
        note = s["cards"][0]["note"]
        self.assertIn("我不确定", note)
        self.assertNotIn("请问一下", note)
        text = session_review(s)
        self.assertIn("### 1. 你如何优化性能？", text)
        self.assertIn(question, text)
        self.assertIn(answer, text)

    @patch("interview_atlas.__main__.prepare_media")
    def test_recording_and_transcript_reach_the_reader_and_editable_files(self, media):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            src, output = base / "input", base / "archive"
            src.mkdir()
            (src / "mock.mp4").write_bytes(b"mock")
            (src / "sample.txt").write_text("问：你负责什么？\n答：我负责排期。", encoding="utf-8")

            def transcribe(source, destination, **options):
                destination.write_bytes(b"mock")
                return example()["segments"]

            media.side_effect = transcribe
            self.assertEqual(main(["build", str(src), "-o", str(output)]), 0)
            html = (output / "index.html").read_text(encoding="utf-8")
            block = re.search(r'<script type="application/json" id="atlas">(.*?)</script>', html, re.S)
            sessions = json.loads(block[1])["sessions"]
            self.assertEqual(sorted(len(s["cards"]) for s in sessions), [1, 5])
            for s in sessions:
                self.assertEqual(s["reviewText"].count("\n### "), len(s["cards"]))
                path = output / "03-transcripts" / (s["id"] + ".review.json")
                saved = json.loads(path.read_text(encoding="utf-8"))
                for i, card in enumerate(s["cards"]):
                    self.assertIn("〔", card["note"])
                    self.assertEqual(card["note"], saved["cards"][i]["note"])
