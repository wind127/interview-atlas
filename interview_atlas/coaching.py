"""Offline drills. A question determines a practice task, never facts about the answer."""

import re


# Ordered evidence to look for, an answer outline and a follow-up to try.
_DRILLS = {
    "intro": (
        ("owner", "outcome"),
        ("挑一段与岗位相关的经历，讲清个人贡献和结果。",
         "Pick one relevant experience. Connect your own work to its outcome."),
        ("录一段 30 秒自我介绍，删去一句与目标岗位无关的背景。",
         "Record a 30-second introduction. Cut one detail unrelated to the role.")),
    "measurement": (
        ("measure", "check"),
        ("先说指标与变化，再交代基准、负载和测量方法。",
         "Lead with the metric and change. Explain the baseline, workload and measurement method."),
        ("把两次测量并排写下，指出哪一个条件变化会让比较失效。",
         "Place both measurements side by side. Name a change that would invalidate the comparison.")),
    "choice": (
        ("reason", "example"),
        ("说明约束，比较备选方案，再解释选择的代价。",
         "State the constraint, compare alternatives and explain the cost of your choice."),
        ("反过来为备选方案辩护，给出一个足以改变决定的条件。",
         "Defend the alternative. Give one condition that would reverse the decision.")),
    "verification": (
        ("check", "example"),
        ("从待验证的结论说起，给出测试条件、预期和实测现象。",
         "Name the claim, test conditions, expected outcome and actual observation."),
        ("设计一个应当失败的对照用例，说明它会暴露什么问题。",
         "Design a negative control. Explain what defect it would expose.")),
    "incident": (
        ("boundary", "check"),
        ("按首次异常、定位证据、处置和恢复信号讲清经过。",
         "Trace the first symptom, diagnostic evidence, mitigation and recovery signal."),
        ("假设首个判断出错，说明下一条要查的记录，以及何时回滚。",
         "Assume the first diagnosis was wrong. Name the next record to inspect and when to roll back.")),
    "behavioral": (
        ("owner", "outcome"),
        ("交代分歧或困难，区分自己和同伴的行动，再说结果。",
         "Describe the challenge, distinguish your action from the team's and give the outcome."),
        ("换到同伴的立场复述一次，再说哪条反馈会改变你的做法。",
         "Retell the case from a teammate’s perspective. What feedback would change your approach?")),
    "projects": (
        ("owner", "check"),
        ("先界定自己负责的部分，再用一项交付和验证结果说明贡献。",
         "Define your responsibility. Show what you delivered and how you checked it."),
        ("画出一次交付的分工，指出自己做的决定和交给同伴的工作。",
         "Sketch the handoff for one deliverable. Identify your decision and a teammate’s contribution.")),
    "coding": (
        ("cost", "edge"),
        ("明确输入输出，手算关键步骤，再推导时间和空间开销。",
         "Define inputs and outputs, trace the key step and derive time and space costs."),
        ("用空输入和一个最小非空输入各走一遍，指出循环或递归在哪里结束。",
         "Trace empty and minimal nonempty inputs. Show where iteration or recursion stops.")),
    "scenarios": (
        ("boundary", "check"),
        ("先讲目标与正常流程，再说明失败时如何恢复和验证。",
         "Describe the goal and normal path, then explain recovery and verification."),
        ("假设关键步骤超时，逐步说明重试会改变哪些状态，怎样发现异常。",
         "Assume the key step times out. Trace the state changes on retry and how to detect errors.")),
    "fundamentals": (
        ("example", "reason"),
        ("用一句话解释原理，给一个例子，再说适用条件。",
         "Explain the principle in one sentence. Give an example and state when it applies."),
        ("构造一对只差一个条件的例子，分别预测结果并解释差异。",
         "Change one condition in a pair of examples. Predict both outcomes and explain the difference.")),
}

_QUESTIONS = (
    ("choice", r"为什么|为何|选型|取舍|区别|优缺点|差异|\b(?:why|trade.?offs?|compare|versus|difference)\b"),
    ("measurement", r"指标|提升了多少|快了多少|性能测试|优化|\b(?:metric\w*|how much|speedup|performance test|faster)\b"),
    ("verification", r"怎么验证|如何验证|如何测试|怎么测试|\b(?:verif\w*|measur\w*|test\w*)\b"),
    ("incident", r"排查|宕机|故障|\b(?:outage|incident|troubleshoot\w*)\b"),
    ("scenarios", r"幂等|重试|重复请求|并发|\b(?:idempoten\w*|retries|retry|concurren\w*|duplicate)\b"),
)


def drill(question, category, intro, zh):
    """Prefer the prompt's explicit intent over a broad inferred category."""
    kind = "intro" if intro else next(
        (key for key, pattern in _QUESTIONS if re.search(pattern, question, re.I)), category)
    evidence, outline, task = _DRILLS.get(kind, _DRILLS["fundamentals"])
    index = 0 if zh else 1
    return evidence, outline[index], task[index]


# Leave the candidate's missing facts blank. These fragments are read aloud after
# the candidate's own sentences, so no suggestion is attributed to the speaker.
SLOTS = {
    "uncertain": ("下一步我会用〔验证方法〕核实〔不确定的部分〕。",
                  "I would use 〔test〕 to check 〔open question〕."),
    "baseline": ("同一〔条件〕下，〔指标〕从〔原值〕变为〔新值〕。",
                 "Under 〔conditions〕, 〔metric〕 changed from 〔baseline〕 to 〔new value〕."),
    "comparison": ("两次测量采用〔负载、时间窗与指标定义〕。",
                   "The two runs used 〔workload, time window and metric definition〕."),
    "measure": ("可以核实的结果是〔指标、数值和单位〕。", "The recorded result was 〔metric, value and unit〕."),
    "example": ("举个例子，〔输入或场景〕会得到〔结果〕。", "For example, 〔input or scenario〕 gives 〔result〕."),
    "cost": ("主要开销在〔步骤〕，时间是〔推导〕，额外空间是〔推导〕。",
             "The dominant step is 〔step〕. Time is 〔derivation〕 and extra space is 〔derivation〕."),
    "owner": ("其中我负责〔实际交付的部分〕。", "My part was 〔specific deliverable〕."),
    "outcome": ("这项工作的结果是〔可核对的结果或反馈〕。", "The outcome was 〔verifiable result or feedback〕."),
    "edge": ("对〔最小或极端输入〕，终止条件是〔条件〕，输出为〔结果〕。",
             "For 〔minimal or extreme input〕, stop at 〔condition〕 and return 〔result〕."),
    "boundary": ("遇到〔失败条件〕时，我会〔恢复步骤〕。", "If 〔failure〕 occurs, I would 〔recovery step〕."),
    "check": ("我会用〔用例〕检查〔预期现象〕。", "I would use 〔test case〕 to check for 〔expected behavior〕."),
    "reason": ("与〔备选方案〕相比，关键取舍是〔约束与代价〕。",
               "Compared with 〔alternative〕, the trade-off is 〔constraint and cost〕."),
    "probe": ("如果〔前提改变〕，结论会变为〔待验证的结果〕。",
              "If 〔assumption changes〕, my prediction is 〔outcome to verify〕."),
}
