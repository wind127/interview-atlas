"""Synthetic regression cases for the offline practice reports."""

from copy import deepcopy
import json
import re
import unittest

from interview_atlas.analysis import analyze, session_review
from interview_atlas.demo import demo_sessions


def card(q, a, topic=None, **changes):
    return dict(dict(t=5, q=q, a=a, topic=topic or q.rstrip("?？"), category="projects", note=""), **changes)


def session(n, *cards, day="", name=None):
    return dict(id=f"{n:012x}", name=name or f"Session {n}", date=day, cards=list(cards))


def reports(result):
    return {item["key"]: item["text"] for item in result["reports"]}


class PracticeReports(unittest.TestCase):
    def test_demo_grounded_comparison_and_links(self):
        sessions = demo_sessions()
        original = deepcopy(sessions)
        result = analyze(sessions)
        view = result["featured"]
        self.assertEqual(view["topic"], "Search latency")
        self.assertIn("60%", view["body"])
        self.assertIn("40%", view["body"])
        self.assertIn("p95", view["rewrite"].lower())
        self.assertEqual([link["id"] for link in view["links"]], [sessions[i]["id"] for i in (0, 2)])
        text = reports(result)
        self.assertEqual(set(text), {"frequency", "expression", "gaps", "timeline"})
        self.assertIn("Search latency · 3 interviews / 3 questions", text["frequency"])
        self.assertIn("verification", text["timeline"])
        self.assertIn("30s", text["expression"])
        self.assertIn("90s", text["expression"])
        self.assertIn("Median", text["expression"])
        self.assertIn("Was that a median", text["gaps"])
        for s in sessions:
            self.assertIn(s["id"], text["expression"])
        self.assertEqual(sessions, original)
        self.assertEqual(result, analyze(sessions))
        json.dumps(result, allow_nan=False)

    def test_rephrasing_counts_sessions_not_followups(self):
        first = card("如何避免重复预约？", "我不知道。", note="用相同预约编号试两次。")
        last = card("你会怎么防止重复预约？", "我设置唯一约束，并用同一个编号验证两次。")
        data = [
            session(1, last, day="2026-03-04"),
            session(2, first, deepcopy(first), day="2026-03-01"),
            session(3, card("如何防止重复预约？", "短时缓存。")),
        ]
        result = analyze(data)
        text = reports(result)
        self.assertIn("3 场 / 4 次", text["frequency"])
        self.assertIn("重复预约", text["timeline"])
        self.assertIn("后一次新提及", text["timeline"])
        self.assertIn("验证方法", text["timeline"])
        self.assertIn("日期未知", text["timeline"])
        self.assertNotIn("短时缓存", text["timeline"])
        self.assertIn("原复盘建议", text["gaps"])
        self.assertIn("用相同预约编号试两次", text["gaps"])
        self.assertIn("我不知道", result["featured"]["body"])
        self.assertIn("30 秒", text["expression"])
        self.assertIn("90 秒", text["expression"])
        self.assertIn("t=5&card=0", text["expression"])

    def test_review_and_analysis_keep_decimal_cues_even_within_one_second(self):
        times = ["0.000000125", "0.25", "0.75", "3.75001234567", "5"]
        source = session(1, *(card(f"Question {i}?", "I checked.", t=float(t))
                              for i, t in enumerate(times)), day="2025-01-03")
        review = session_review(source)
        for i, value in enumerate(times):
            self.assertIn(f"&t={value}&card={i})", review)
        self.assertIn("00:00.75]", review)
        for doc in (review, *reports(analyze([source])).values()):
            for t, i in re.findall(r"&t=([^&]+)&card=(\d+)\)", doc):
                self.assertEqual(t, times[int(i)])

    def test_english_rephrasing_and_preserving_custom_labels(self):
        data = [
            session(1, card("How do you avoid duplicate bookings?", "I check the request ID.")),
            session(2, card("How would you prevent duplicate bookings?", "I retry with one key.")),
            session(3, card("How do you avoid duplicate bookings?", "One insert.", "Writes"),
                    card("How do you avoid duplicate bookings?", "One update.", "Updates")),
        ]
        body = reports(analyze(data))["frequency"]
        self.assertIn("2 interviews / 2 questions", body)
        self.assertIn("## Writes", body)
        self.assertIn("## Updates", body)

    def test_no_invented_timeline_or_mixed_unit_derivations(self):
        for answer in ("Latency fell from 20 ms to 2 seconds.", "Latency changed from 0 ms to 3 ms.",
                       "Our budget is 100 ms to 200 ms.", "It changed from 10% to 20%."):
            first = card("What did you measure?", answer)
            result = analyze([session(1, first, day="2026-04-01"), session(2, first, day="2026-04-01")])
            self.assertNotIn("Calculated", result["featured"]["rewrite"])
            self.assertIn("two different dates", reports(result)["timeline"])

    def test_personal_rehearsal_preserves_evidence_and_marks_slots(self):
        answer = "嗯，然后，我负责订单查询。响应时间从200毫秒降至100毫秒。"
        other = "我选择了不相关的模拟项目。"
        rows = [session(1, card("请做个自我介绍。", answer)),
                session(2, card("你做了什么？", other))]
        text = reports(analyze(rows))["expression"]
        intro = text.split("## Session 1")[0]
        self.assertIn("我负责订单查询", intro)
        self.assertNotIn(other, intro)
        self.assertIn("〔", intro)
        self.assertIn("下降50%", text)
        self.assertIn("出现", text)

    def test_empty_archives_and_missing_dates(self):
        for sessions in ([], [session(1)]):
            result = analyze(sessions)
            self.assertIsNone(result["featured"])
            self.assertEqual(len(result["reports"]), 4)
            self.assertTrue(all(item["text"].strip() for item in result["reports"]))
        r = analyze([session(1, card("Why?", "I checked.", t=0))])
        self.assertIn("Undated interviews", reports(r)["timeline"])
        self.assertIn("Text", r["featured"]["links"][0]["label"])

    def test_markdown_uses_only_generated_source_destinations(self):
        payload = "![click](https://invalid.example/img) <img> [x](file:secret)\n## added"
        data = [session(1, card(payload, payload, topic=payload, note=payload), name=payload)]
        text = "\n".join(reports(analyze(data)).values())
        self.assertNotIn("<img>", text)
        self.assertNotIn("![click]", text)
        self.assertNotIn("\n## added", text)
        self.assertNotIn("https://", text)
        destinations = re.findall(r"(?<!\\)\]\(([^)]+)\)", text)
        self.assertTrue(destinations)
        self.assertEqual(set(destinations), {"../index.html#id=000000000001&t=5&card=0"})
