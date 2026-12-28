"""Synthetic source-span fixtures for local extraction. No recording or model required."""

import unittest

from interview_atlas.review import infer_review, validate_review


def rows(*texts):
    return [dict(text=text, start=i * 4 + 0.25, end=i * 4 + 3) for i, text in enumerate(texts)]


# Inputs and manually specified question/answer spans, including follow-ups.
# Positions are zero-based. Each pair lists the first line of each turn.
POSITIVES = (
    (("How did you measure the change?", "I replayed a fixed workload.", "I compared p95 latency.",
      "What happened next?", "I rolled back the slow build."), ((0, 1), (3, 4))),
    (("如何避免重复预约", "我会给请求分配唯一编号。", "数据库再加唯一约束。", "如果响应丢了呢？",
      "用同一编号重试。"), ((0, 1), (3, 4))),
    (("Please describe the migration.", "I used shadow reads.", "I checked mismatches."),
     ((0, 1),)),
    (("请讲讲你负责的项目。", "我负责调度服务。", "为什么要用队列？", "它可以吸收峰值。"),
     ((0, 1), (2, 3))),
    (("Walk me through the busiest day", "We added a second worker."), ((0, 1),)),
    (("说说你是怎么和团队沟通的", "我安排了一次评审。"), ((0, 1),)),
    (("How are you measuring performance?", "By replaying the same workload."), ((0, 1),)),
)

NEGATIVES = (
    ("Hello!", "How are you?", "Great, thanks."),
    ("Can you hear me?", "Loud and clear."),
    ("可以听到我的声音吗？", "可以的。"),
    ("You saw the diagram.", "I had a question earlier."),
    ("Why this approach?",),
    ("介绍一下你的项目。", "嗯。"),
    ("Do you have any questions for us?", "What is the team working on?", "We are hiring."),
    ("你还有什么想问的吗？", "团队平时做什么？", "我们开发工具。"),
    ("Speaker 1: Why use batching?", "Speaker 1: It helps throughput."),
    ("面试官：为什么要分区？", "候选人：您是指存储吗？"),
    ("I wrote the code.", "I tested two options.", "Thank you."),
    ("What is the goal?", "Thank you for your time."),
    ("你能听见我说话吗", "很清楚。"),
    ("What do you mean?", "The index."),
    ("[Speaker 1] Why use an index?", "speaker_1: Because it helps."),
    ("你的策略是什么？", "。"),
    ("How did you choose?", "I..."),
)


class AutomaticTurns(unittest.TestCase):
    def test_unlabelled_spans_and_followups(self):
        for texts, pairs in POSITIVES:
            with self.subTest(question=texts[0]):
                segments = rows(*texts)
                review = infer_review(segments)
                self.assertEqual(len(review["cards"]), len(pairs))
                for n, (q, a) in enumerate(pairs):
                    end = pairs[n + 1][0] if n + 1 < len(pairs) else len(texts)
                    card = review["cards"][n]
                    self.assertEqual(card["q"], texts[q])
                    self.assertEqual(card["a"], " ".join(texts[a:end]))
                    self.assertEqual(card["t"], segments[q]["start"])
                    self.assertIn("待核实", card["note"])
                self.assertEqual(validate_review(review, segments), review)
                self.assertEqual(infer_review(segments, mode="labels")["cards"], [])

    def test_skip_social_incomplete_and_reversed_dialogue(self):
        for texts in NEGATIVES:
            with self.subTest(texts=texts):
                self.assertEqual(infer_review(rows(*texts))["cards"], [])

    def test_combined_asr_cue_requires_one_direct_question_and_a_first_person_reply(self):
        for question, answer in (
            ("你负责了什么？", "我负责数据导入。"),
            ("你是怎么做的？", "我们给任务加了队列。"),
            ("What did you change?", "We switched to a bounded queue."),
            ("How did you test it?", "I replayed a known workload."),
        ):
            with self.subTest(question=question):
                text = question + (" " if question.endswith("?") else "") + answer
                card, = infer_review(rows("First topic.", text))["cards"]
                self.assertEqual((card["q"], card["a"], card["t"]), (question, answer, 4.25))
                self.assertIn("待核实", card["note"])
        for text in (
            "你负责什么？为什么这么做？我负责配置。",
            "Which service? Which team? We own ingestion.",
            "What did you change? The team did it.",
            "I wondered what failed? I was thinking aloud.",
            "他问我负责了什么？我做了说明。",
            "你负责了什么？我想问的是后端吗？",
            "Who owns this? I asked the group.",
        ):
            with self.subTest(text=text):
                self.assertEqual(infer_review(rows(text, "An unrelated remark."))["cards"], [])

    def test_labels_and_speaker_boundaries(self):
        segments = rows(
            "Speaker 1: What failed?", "Speaker 2: One worker crashed.", "Speaker 2: We restarted it.",
            "Speaker 1: Thanks.", "说话人 1：如何恢复？", "说话人 2：重放事件。",
            "Interviewer: How did you test it?", "Interviewee: With a small fixture.",
            "考官：请介绍下团队。", "求职者：我们有三个人。", "问：怎么分工？答：按模块分工。",
        )
        cards = infer_review(segments)["cards"]
        self.assertEqual([c["a"] for c in cards], [
            "One worker crashed. We restarted it.", "重放事件。", "With a small fixture.",
            "我们有三个人。", "按模块分工。",
        ])
        self.assertEqual([bool(c["note"]) for c in cards], [True, True, False, False, False])

    def test_prompt_wrap_and_silent_gap(self):
        segments = rows("How did you", "identify the bottleneck?", "I read a trace.",
                        "How did you release it?", "A different conversation.")
        segments[-1].update(start=80, end=85)
        cards = infer_review(segments)["cards"]
        self.assertEqual(len(cards), 1)
        self.assertEqual(cards[0]["q"], "How did you identify the bottleneck?")
        self.assertEqual(cards[0]["t"], 0.25)
        self.assertEqual(cards[0]["a"], "I read a trace.")

    def test_mandarin_asr_comma_before_first_person_reply(self):
        question = "你是怎么解决重复预约问题的"
        first = "我会给每个请求分配一个唯一编号。"
        second = "如果请求超时，客户端就使用相同的编号重试。"
        for punctuation in (",", "，", "。"):
            segments = rows(question + punctuation + first, second)
            card, = infer_review(segments)["cards"]
            self.assertEqual(card["q"], question)
            self.assertEqual(card["a"], first + " " + second)
            self.assertEqual(card["t"], segments[0]["start"])
            self.assertIn("待核实", card["note"])
        for text in ("我想知道你是怎么做的，我当时并不清楚。",
                     "你是怎么评估的，我想问的是准确率。", "你负责项目，我负责测试。"):
            self.assertEqual(infer_review(rows(text))["cards"], [])

    def test_labels_mode_preserves_strict_pairing(self):
        segments = rows("Q: Test?", "A: Yes.", "More detail.", "How is it built?", "By hand.")
        strict = infer_review(segments, mode="labels")["cards"]
        self.assertEqual(len(strict), 1)
        self.assertEqual(strict[0]["a"], "Yes.")
        auto = infer_review(segments)["cards"]
        self.assertEqual(auto[0]["a"], "Yes. More detail.")
        self.assertIn("待核实", auto[0]["note"])
        with self.assertRaises(ValueError):
            infer_review(segments, mode="invalid")

    def test_browser_review_is_normalized_without_mutation(self):
        review = {"cards": [dict(t=0, q=" Why? ", a=" To learn. ", category="behavioral", topic="Goals")]}
        normalized = validate_review(review, rows("Why?", "To learn."))
        self.assertEqual(normalized["cards"][0]["q"], "Why?")
        self.assertEqual(normalized["cards"][0]["note"], "")
        self.assertEqual(review["cards"][0]["q"], " Why? ")
        self.assertNotIn("note", review["cards"][0])
        with self.assertRaises(ValueError):
            validate_review(dict(review, revision="unexpected"), rows("Example."))


if __name__ == "__main__":
    unittest.main()
