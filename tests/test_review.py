import json
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from interview_atlas.review import infer_review, model_review, read_review


def lines(*texts):
    return [dict(text=text, start=i + 0.25, end=i + 1) for i, text in enumerate(texts)]


class ManualReview(unittest.TestCase):
    def setUp(self):
        self.path = Mock(spec=Path)
        self.segments = lines("How does it work?", "In stages.")
        self.card = dict(t=0.25, q="How?", a="In stages.", category="projects", topic="Stages")

    def load(self, **data):
        self.path.read_text.return_value = json.dumps(data)
        return read_review(self.path, self.segments)

    def test_manual_notes_have_defaults_and_are_sorted(self):
        review = self.load(name="Notes", date="2024-02-29", cards=[dict(self.card, t=1), self.card])
        self.assertEqual(review["summary"], "")
        self.assertEqual(review["cards"][0], dict(self.card, note=""))
        self.assertEqual(review["date"], "2024-02-29")
        self.assertEqual(self.load(cards=[])["cards"], [])

    def test_reject_invalid_and_duplicate_fields(self):
        for changes in (dict(date="2025-02-29"), dict(date="20250120"), dict(summary=1),
                        dict(name=" "), dict(audio="custom"), dict(cards=None)):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.load(**({"cards": [self.card]} | changes))
        self.path.read_text.return_value = '{"cards":[],"cards":[]}'
        with self.assertRaises(ValueError):
            read_review(self.path, self.segments)

    def test_reject_invalid_cards(self):
        for changes in (dict(category="fiction"), dict(topic=""), dict(q=1), dict(a=None),
                        dict(note=False), dict(extra=""), dict(t=-1), dict(t=True),
                        dict(t=float("nan")), dict(t=float("inf")), dict(t=2.1)):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.load(cards=[self.card | changes])
        self.segments = [dict(text="Untimed", start=0, end=0)]
        with self.assertRaises(ValueError):
            self.load(cards=[self.card])
        self.assertEqual(self.load(cards=[dict(self.card, t=0)])["cards"][0]["t"], 0)


class LabelledPairs(unittest.TestCase):
    def test_english_and_chinese_labels(self):
        review = infer_review(lines("问：项目如何落地？", "答：小规模试验。",
                                    "Interviewer: How do you sort?", "Candidate: Merge sort.",
                                    "Q: What is a queue?\nA: A FIFO collection.",
                                    "面试官：说说团队分歧", "候选人：先对齐目标。",
                                    "问题：如何设计服务？", "回答：先确定负载。"))
        cards = review["cards"]
        self.assertEqual([c["category"] for c in cards],
                         ["projects", "coding", "fundamentals", "behavioral", "scenarios"])
        self.assertEqual(cards[0]["topic"], "项目如何落地")
        self.assertEqual(cards[1]["t"], 2.25)
        self.assertEqual(cards[2]["a"], "A FIFO collection.")
        self.assertEqual(cards[3]["note"], "")

    def test_ignore_unlabelled_and_ambiguous_turns(self):
        review = infer_review(lines("Q:   ", "A:   ", "Why?", "Because.", "Q: Lost?", "other remarks", "A: Yes.",
                                    "面试官：您好", "候选人：你好", "问：没有回答？"))
        self.assertEqual(review["cards"], [])


_LOCAL = {"cloud": {"disabled": True}}
_MODEL = {"model_info": {"family": "mock"}}
_DRAFT = dict(question_start=1, answer_start=2, answer_end=3,
              topic="Queue", category="fundamentals", note="Try a toy example.")


def response(*cards):
    return {"done": True, "message": {"content": json.dumps({"cards": cards})}}


class LocalDrafts(unittest.TestCase):
    def setUp(self):
        self.segments = lines("Opening", "Queue?", "First in,", "first out.")

    @patch("interview_atlas.review._request")
    def test_quotes_source_and_rejects_extra_model_fields(self, request):
        request.side_effect = [_LOCAL, _MODEL, response(_DRAFT)]
        cards = model_review(self.segments, "test:tiny")["cards"]
        self.assertEqual(len(cards), 1)
        self.assertEqual((cards[0]["t"], cards[0]["q"], cards[0]["a"]),
                         (1.25, "Queue?", "First in, first out."))
        self.assertIn("AI draft", cards[0]["note"])
        self.assertEqual([c.args[0] for c in request.call_args_list],
                         ["/api/status", "/api/show", "/api/chat"])
        for bad in (dict(question_start=-1), dict(answer_start=True), dict(answer_end=4),
                    dict(question_start=3), dict(category="x"), dict(a="alternate")):
            request.side_effect = [_LOCAL, _MODEL, response(_DRAFT | bad)]
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                model_review(self.segments, "test")

    @patch("interview_atlas.review._request")
    def test_never_send_transcript_to_unverified_service(self, request):
        with self.assertRaises(ValueError):
            model_review(self.segments, "test:cloud")
        request.assert_not_called()
        for replies in ([{}], [{"cloud": {"disabled": False}}], [_LOCAL, {}],
                        [_LOCAL, dict(_MODEL, remote_model="remote")],
                        [_LOCAL, dict(_MODEL, remote_host="remote")]):
            request.reset_mock()
            request.side_effect = replies
            with self.subTest(replies=replies), self.assertRaises(RuntimeError):
                model_review(self.segments, "test")
            self.assertNotIn("/api/chat", [c.args[0] for c in request.call_args_list])

    @patch("interview_atlas.review._request")
    def test_overlap_and_invalid_json(self, request):
        draft = dict(_DRAFT, question_start=2, answer_start=3, answer_end=4)
        request.side_effect = [_LOCAL, _MODEL, response(dict(draft, answer_end=3)), response(draft)]
        self.segments = lines("x" * 3430, "Opening", "Queue?", "First in,", "first out.")
        self.assertEqual(model_review(self.segments, "test")["cards"][0]["a"], "First in, first out.")
        request.side_effect = [_LOCAL, _MODEL, {"done": True, "message": {"content": "bad"}}]
        with self.assertRaises(ValueError):
            model_review(self.segments, "test")

    @patch("interview_atlas.review.HTTPConnection")
    def test_no_redirect(self, connection):
        client = connection.return_value
        client.getresponse.return_value.status = 307
        with self.assertRaises(RuntimeError):
            model_review(self.segments, "test")
        connection.assert_called_once_with("127.0.0.1", 11434, timeout=300)
        client.request.assert_called_once_with("GET", "/api/status")
        client.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
