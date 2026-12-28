"""Invented OCR samples. No video, network, OCR engine or model needed."""

import unittest

from interview_atlas.screen_tasks import extract


class ScreenTasks(unittest.TestCase):
    def test_scroll_examples_constraints_and_return_visit(self):
        stem = "Given a list of triangle areas, return the sum of the positive entries."
        first = "Problem 1: Painted triangles\n" + stem + "\nExample 1:\nInput: [-1,2,3]"
        last = "Input: [-1,2,3]\nOutput: 5\nConstraints:\n1 <= length <= 100\nSolution\nreturn 99"
        result = extract(iter([(7.5, first), (10, first), (15, last), (206, stem)]), [])
        self.assertEqual(len(result), 1)
        card = result[0]
        self.assertEqual(card["t"], 7.5)
        self.assertEqual(card["kind"], "algorithm")
        self.assertIn("Painted triangles", card["title"])
        self.assertEqual(card["q"].count(stem), 1)
        self.assertEqual(card["q"].count("Input:"), 1)
        self.assertIn("Output: 5", card["q"])
        self.assertIn("1 <= length <= 100", card["q"])
        self.assertNotIn("99", card["q"])
        self.assertIn("OCR", card["note"])

    def test_split_chinese_glyphs_and_unfinished_sample(self):
        q, = extract([(10, "算 法 题 ： 花 坛 面 积\n给 定 一 个 整 数 数 组 a，"),
                      (17, "请 计 算 所 有 正 数 的 总 和 。\n示 例 ：\n输 入 ：[2, 3, -1]")], [])
        self.assertIn("给定一个整数数组", q["q"])
        self.assertIn("请计算所有正数的总和", q["q"])
        self.assertIn("[2, 3, -1]", q["q"])
        self.assertNotIn("输出", q["q"])
        self.assertEqual(q["t"], 10)

    def test_multiple_tasks_and_mixed_language(self):
        text = ("第 1 题：计算面积\n给定边长数组，返回所有正方形的面积和。\n"
                "第 2 题：A I C o d i n g\n请在 20 分钟内开发一个天气预报页面。\n要求：支持按城市搜索。\n"
                "验收标准：接口超时后允许重新请求。")
        a, b = extract([(20, text)], [])
        self.assertEqual((a["kind"], b["kind"]), ("algorithm", "ai-coding"))
        self.assertNotIn("天气", a["q"])
        self.assertIn("接口超时", b["q"])
        self.assertNotIn("数组", b["q"])

    def test_tool_verb_without_heading_and_multiline_fields(self):
        text = ("Use an AI assistant to build a museum map with a search box.\nRequirements:\n"
                "- Filter by exhibition hall\n- Show an empty state\nTime limit: 25 minutes")
        card, = extract([(3, text)], [])
        self.assertEqual(card["kind"], "ai-coding")
        self.assertIn("Filter by exhibition", card["q"])
        self.assertIn("25 minutes", card["q"])

    def test_generic_title_multiple_tasks_and_minor_typography(self):
        a = "Algorithm challenge\nGiven a list of stones, count weights above 10."
        b = a.replace("10", "11")
        c = "Given a list of stones, count weights below 10."
        results = extract([(3, a), (4, a.replace(",", "，")), (9, b), (12, c), (15, a)], [])
        self.assertEqual([c["t"] for c in results], [3, 9, 12])

    def test_do_not_ingest_notifications_credentials_or_console(self):
        text = ("Chat | Meeting | Camera\nEmail: lab@example.org\n"
                "给定非空整数数组，返回其中所有的奇数。\n通知：请实现另一个排序算法。\n"
                "Username: synthetic\nExample:\nInput: [1,2]\nOutput: [1]\n"
                "Console:\nOutput: 17\n")
        c, = extract([(20, text)], [])
        for junk in ("Chat", "lab", "通知", "synthetic", "Console", "17"):
            self.assertNotIn(junk, c["q"])
        self.assertIn("Output: [1]", c["q"])

    def test_use_nearby_instruction_as_context_not_as_question(self):
        task = "Build a local weather dashboard with a unit switch."
        voice = [dict(start=17, end=22, text="Use an AI coding assistant for this exercise.")]
        card, = extract([(15, task)], voice)
        self.assertEqual(card["kind"], "ai-coding")
        self.assertNotIn("exercise", card["q"])
        self.assertNotIn("exercise", card["note"])
        self.assertFalse(any(t["kind"] == "ai-coding" for t in extract([(240, task)], voice)))
        self.assertEqual(extract([], voice), [])

    def test_discussion_and_outputs_are_not_tasks(self):
        for text in ("AI Coding: Which tools do you use?", "What is an algorithm?",
                     "How did you implement your last project with Copilot?",
                     "我使用 Cursor 实现了这个产品。", "算法题：快速排序",
                     "Output: 15\nExpected output: 15", "return total + 1;", "LLM JSON",
                     "Solution:\nImplement a function to count circles in a list.",
                     "输入法设置：开启\n输出设备：默认", "AI Coding\nTerminal\nRun tests"):
            with self.subTest(text=text):
                self.assertEqual(extract([(1, text)], []), [])

    def test_partial_example_far_from_task(self):
        card, = extract([(0, "Write a function to sort the list of herbs."), (900, "Example: fertilizer")], [])
        self.assertNotIn("fertilizer", card["q"])

    def test_line_breaks_and_literal_math_survive(self):
        q, = extract([(1, "Given an integer n,\nreturn the area of the smallest enclosing circle.\n"
                          "Constraints:\n0 ≤ n ≤ 10⁶")], [])
        self.assertIn("10⁶", q["q"])
        self.assertNotIn("106", q["q"])


    def test_scroll_starting_at_previous_instruction(self):
        first = "算法题：落叶计数\n给定非空整数数组，表示每个区域落叶数量。\n请计算全部区域的落叶总数。"
        last = "请计算全部区域的落叶总数。\n示例：输入 [12,3]，输出 15。\n要求：只遍历一次。"
        card, = extract([(5, first), (10, last), (12, last)], [])
        self.assertEqual(card["q"].count("落叶总数"), 1)
        self.assertIn("只遍历一次", card["q"])

    def test_ocr_english_confusions(self):
        text = "Algorithm: Circle perimeter\nGiven a list of circles, retu rn the total perimeter.\nlnput: []\nOutput: 0"
        card, = extract([(2, text)], [])
        self.assertIn("return", card["q"])
        self.assertIn("Input: []", card["q"])

    def test_two_unlabelled_exercises(self):
        first = "Given an array of integers, find its minimum value."
        second = "Given an array of integers, find its maximum value."
        cards = extract([(2, first + "\n" + second)], [])
        self.assertEqual([c["q"] for c in cards], [first, second])


    def test_noisy_ui_and_uncertain_numbers(self):
        text = ("AI C0ding: Cloud diagram\nUse an AI assistant to build a cloud diagram.\n"
                "File Edit View Tools\nUnmute Leave Meeting\nReturn · 1 if missing.\n"
                "Constraints: O(I) space and O(n)0\nSample: [4]0\nTime limit: 10 minutes.\n0")
        card, = extract([(0, text)], [])
        self.assertEqual(card["title"], "Cloud diagram")
        self.assertIn("· 1", card["q"])
        self.assertIn("O(I)", card["q"])
        self.assertIn("疑似", card["note"])
        self.assertNotIn("File", card["q"])
        self.assertNotIn("Unmute", card["q"])
        self.assertNotIn("O(n)0", card["q"])
        self.assertNotIn("]0", card["q"])
        self.assertFalse(card["q"].endswith("0"))

    def test_literal_rows_include_duplicates_and_zero(self):
        text = "Given a matrix of integers, return its row totals.\nSample input:\n2 3\n2 3\nOutput:\n0"
        card, = extract([(0, text), (4, text)], [])
        self.assertEqual(text, card["q"])

    def test_chinese_compute_prompt_and_english_requirement(self):
        a, b = extract([(3, "给定整数 n，求它的平方。"),
                        (9, "AI Coding: Fountain\nRequirements:\n- Build a programmable fountain simulator.")], [])
        self.assertEqual([a["kind"], b["kind"]], ["algorithm", "ai-coding"])

    def test_code_editor_and_project_discussion(self):
        for text in ("return sum(digits);", "return numbers.size();", "return sorted(array)",
                     "def inspect(items):\n    print(sum(items))", "print(sorted(array))",
                     "AI assistant\n我曾经用 AI 生成了一些内容。", "I implemented sorting in my last project.",
                     "我在上个项目中实现了一个多线程程序。", "你之前是怎么实现这个算法的？"):
            with self.subTest(text=text):
                self.assertEqual(extract([(1, text)], []), [])


    def test_new_prompt_after_chat_is_not_part_of_the_chat(self):
        statement = "Write a function to reverse a list."
        card, = extract([(0, "AI Coding: What is your favorite tool?"), (6, statement)], [])
        self.assertEqual(card["q"], statement)
        self.assertEqual(card["kind"], "algorithm")
        self.assertEqual(card["t"], 6)

    def test_progressive_reveal_and_unrelated_console(self):
        for stem, tail in (("AI Coding: Build a weather widget.", "\nAdd a unit switch."),
                           ("给定正整数数组，求和。\n输入：[1,2]", "\n输出：3")):
            with self.subTest(stem=stem):
                card, = extract([(0, stem), (4, stem + tail), (8, stem)], [])
                self.assertEqual(card["q"], stem + tail)
        stem = "Given a list of stones, return the largest weight."
        card, = extract([(0, stem), (8, "Output: -1\nExpected output: 9\nTime elapsed: 1 min")], [])
        self.assertEqual(card["q"], stem)


    def test_wrapped_output_instruction_and_descriptive_io(self):
        for text in ("Given an integer array,\noutput the number of negative entries.",
                     "给定一个整数数组，\n输出所有奇数。",
                     "题目：面积和\n输入：一个正整数数组\n输出：所有数字的平方和",
                     "输入一个整数数组，输出所有奇数。",
                     "Problem: Totals\nInput: an array of integers\nOutput: the sum of odd entries"):
            with self.subTest(text=text):
                card, = extract([(2, text)], [])
                self.assertEqual(card["q"], text)
                self.assertEqual(card["kind"], "algorithm")

    def test_ai_input_output_contract_with_no_verb_and_agent_synonyms(self):
        for task in ("AI Coding: 天气预报服务\n输入：城市名\n输出：七天预报 JSON",
                     "AI Coding: Weather service\nInput: city\nOutput: daily forecasts",
                     "请用智能体开发最简民宿预订系统，限时 40 分钟。",
                     "AI Coding: 路线规划\n要求：在 30 分钟内完成一个路线图小工具。",
                     "请借助大模型实现文本摘要工具。"):
            with self.subTest(task=task):
                card, = extract([(0, task)], [])
                self.assertEqual((card["kind"], card["q"]), ("ai-coding", task))

    def test_interview_dialogue_is_not_a_command(self):
        for text in ("请问你在实习项目中是如何实现登录的？", "如何实现分布式事务？", "你是如何设计线程池大小的？",
                     "系统设计：如何设计高并发缓存？", "请说明你会如何用 AI 完成这个功能？",
                     "How do you implement an API?", "Our software uses AI to generate customer replies.",
                     "You can use AI to implement this.", "Do you use AI to build test cases?",
                     "Chat\nA: use LLM to implement this.", "Answer:\nUse AI to refactor the function."):
            with self.subTest(text=text):
                self.assertEqual(extract([(1, text)], []), [])

    def test_menus_around_a_problem_and_message_overlay(self):
        prompt = "Given an array of dates, return the first missing month."
        for prefix in ("File", "File Edit View Tools", "Terminal", "Example:"):
            with self.subTest(prefix=prefix):
                text = prefix + "\n" + prompt + "\nClose Window\nAlt-F4\nJoin Audio\nRecording in progress"
                card, = extract([(0, text)], [])
                self.assertEqual(card["q"], prompt)
        for message in ("录制中\n麦克风已开启\n新消息\nPrivateMarker", "Chat\nA: use LLM to implement this."):
            card, = extract([(0, prompt + "\n" + message)], [])
            self.assertEqual(card["q"], prompt)
            self.assertEqual(card["kind"], "algorithm")

    def test_multilingual_side_panel_filtered_in_every_card_field(self):
        panel = ("\nPIN: 1234\n联系方式：测试\n私聊：测试信息\n会议 ID：123\nContact: Example\nPasscode: Example"
                 "\nTest (Host)\nName: Example\nSlack: Example\nphone: 1234\nChat: hello")
        first = "算法题：风力\n给定整数数组，计算最大差值。\n样例：输入 [1,2]，输出 1。"
        last = first + "\n限制：不得排序。"
        other = "AI Coding: Weather\nUse an AI coding assistant to build a wind speed chart."
        cards = extract([(0, panel), (1, first + panel), (2, last + panel), (3, other + panel)], [])
        self.assertEqual([c["q"] for c in cards], [last, other])
        for row in panel.splitlines()[1:]:
            self.assertNotIn(row, str(cards))

    def test_console_resets_sample_context_but_preferences_do_not(self):
        stem = "Given an array of dates, return the first missing month.\nExample: 7."
        for panel in ("Console", "Terminal", "控制台", "Actual output", "运行结果"):
            with self.subTest(panel=panel):
                card, = extract([(0, stem), (5, panel + "\nOutput: -9"), (9, "Output: -9")], [])
                self.assertEqual(card["q"], stem)
        card, = extract([(0, stem), (5, "Preferences"), (10, "Input: 4."), (15, "Input: 4.\nOutput: 1.")], [])
        self.assertEqual(card["q"], stem + "\nInput: 4.\nOutput: 1.")

    def test_sticky_heading_and_scrolled_repeated_examples(self):
        title = "算法题：统计奇数\n给定整数列表"
        stem = "给定整数列表\n返回所有奇数的立方和。"
        one = "\n示例1\n输入：2\n返回：0"
        two = "\n示例2\n输入：3\n返回：27"
        card, = extract([(1, title), (6, stem + one + two), (10, stem + two)], [])
        self.assertEqual(card["q"], "算法题：统计奇数\n" + stem + one + two)

    def test_keep_zero_result_and_long_constraint(self):
        text = "给定整数数组，求所有偶数和。\n约束：1 ≤ n ≤ 10000000000\n示例：\n输入：1 3 7。\n0"
        card, = extract([(0, text)], [])
        self.assertEqual(card["q"], text)

    def test_forbidden_tools_in_speech_or_on_screen(self):
        task = "Given an array of dates, return the first missing month."
        yes = [dict(start=1, end=3, text="Use AI to implement this.")]
        self.assertEqual(extract([(2, task)], yes)[0]["kind"], "ai-coding")
        for ban in ("禁止使用 AI 编程工具。", "Do not use AI here.", "请勿使用 AI 辅助编码。", "AI tools are forbidden."):
            with self.subTest(ban=ban):
                voice = [dict(start=1, end=3, text=ban)]
                for screen, speech in ((task, voice), (ban + "\n" + task, []), (task + "\n限制：" + ban, yes)):
                    card, = extract([(2, screen)], speech)
                    self.assertEqual(card["kind"], "algorithm")

    def test_same_statement_with_different_named_tasks(self):
        a = "题目 A：数字匹配\n给定字符串，判断是否包含数字。"
        b = a.replace("A：数字", "B：字符")
        self.assertEqual([c["q"] for c in extract([(0, a), (8, b)], [])], [a, b])

    def test_other_constraints_do_not_forbid_ai(self):
        for statement in ("AI Coding: Use AI to build a web application without a database.",
                          "AI Coding: 请使用 Copilot 实现一个天气图表，不得联网。",
                          "AI Coding: Use AI to build a calculator. Do not use a database.",
                          "Use AI to implement a CSV reader without libraries.",
                          "请用大模型实现一个命令行工具，禁止联网。"):
            with self.subTest(statement=statement):
                card, = extract([(1, statement)], [])
                self.assertEqual(card["kind"], "ai-coding")
                voice = [dict(start=0, end=3, text=statement)]
                spoken, = extract([(1, "Write a function to sum the list.")], voice)
                self.assertEqual(spoken["kind"], "ai-coding")
