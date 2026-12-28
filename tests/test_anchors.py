"""Source identity must outlive an edit, including in an untimed session."""

import unittest

from interview_atlas.anchors import bind_sources, cue_ref
from interview_atlas.archive import _link
from interview_atlas.analysis import session_review
from interview_atlas.review import validate_review


class PreservedCues(unittest.TestCase):
    def setUp(self):
        self.lines = [dict(start=0, end=0, text=line)
                      for line in ["Q: Why?", "A: Early.", "Q: Why?", "A: Late."]]
        self.cards = [dict(t=0, q="Why?", a=a, topic="Timing", category="coding")
                      for a in ["Early.", "Late."]]
        self.s = dict(cards=self.cards, segments=self.lines, name="History", id="a"*12,
                      date="2025-01-01", summary="")

    def test_second_occurrence_survives_rename_delete_and_export(self):
        bind_sources(self.s)
        self.cards.pop(0)
        self.cards[0]["q"] = "What changed?"
        result = validate_review({"cards": self.cards}, self.lines)
        self.s["cards"] = result["cards"]
        bind_sources(self.s)
        ref = cue_ref(2, self.lines[2])
        suffix = "&card=0&line=" + ref
        self.assertEqual(result["cards"][0]["sourceRef"], ref)
        self.assertIn(suffix, _link(self.s, 0, result["cards"][0]))
        self.assertIn(suffix, session_review(self.s))

    def test_shorter_question_prefers_whole_line_over_a_longer_prefix_match(self):
        for t in [0, 2.125]:
            rows = [dict(start=t, end=2*t, text=q) for q in ("Why now and how?", "Q: Why now?")]
            cards = [dict(self.cards[0], t=t, q=q) for q in ("Why now and how?", "Why now?")]
            bind_sources(dict(cards=cards, segments=rows))
            self.assertEqual([c["sourceRef"] for c in cards], [cue_ref(i, r) for i, r in enumerate(rows)])

    def test_answers_and_case_do_not_shift_repeated_questions(self):
        self.lines[1]["text"] = "A: Why now? We need to follow up."
        self.cards[1]["q"] = "WHY？"
        bind_sources(self.s)
        self.assertEqual(self.cards[1]["sourceRef"], cue_ref(2, self.lines[2]))

    def test_invalid_refs_do_not_silently_reattach(self):
        for bad in ("2.invalid", None, False, [], cue_ref(1, self.lines[0]), "5.abcd"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                validate_review({"cards": [dict(self.cards[0], sourceRef=bad)]}, self.lines)
        self.lines[2].update(start=5, end=6)
        with self.assertRaises(ValueError):
            validate_review({"cards": [dict(self.cards[0], sourceRef=cue_ref(2, self.lines[2]))]}, self.lines)

    def test_old_cards_keep_timed_links_and_same_second_rows_are_distinct(self):
        for x in self.lines:
            x.update(start=0.125, end=1)
        for c in self.cards:
            c["t"] = 0.125
        bind_sources(self.s)
        self.assertEqual([cue_ref(i, self.lines[i]) for i in (0, 2)],
                         [c["sourceRef"] for c in self.cards])
        sample = dict(self.s, cards=[dict(self.cards[0])], segments=[self.lines[0]])
        del sample["cards"][0]["sourceRef"]
        bind_sources(sample)
        self.assertNotIn("sourceRef", sample["cards"][0])
