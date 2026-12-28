"""Evidence-led practice notes from the archive. No external model or service."""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import date
from dataclasses import dataclass
from decimal import Decimal
from functools import cached_property
from statistics import median
import html
import re

from .coaching import SLOTS, drill
from .anchors import source_suffix
from .screens import unanswered


def replay_seconds(value):
    """Preserve fractional cue times as plain decimals for both reader and Markdown."""
    return str(int(value)) if value == int(value) else format(Decimal(str(value)), "f")


def _plain(value):
    return " ".join(str(value or "").split())


def _md(value):
    # User text never supplies Markdown syntax, HTML, or link targets.
    text = html.escape(_plain(value), quote=False)
    text = re.sub(r"([\\\x60*_\[\]{}()#+!|~$])", r"\\\1", text)
    return re.sub(r"(?:https?|ftp):|www\.|@", lambda m: m[0][:-1] + f"&#{ord(m[0][-1])};", text, flags=re.I)


def _short(value, limit=132):
    text = _plain(value)
    return text[:limit].rstrip() + "…" if len(text) > limit else text


def _zh(text):
    return len(re.findall(r"[\u3400-\u9fff]", text)) > len(re.findall(r"[a-zA-Z]+", text))


def _norm(value):
    return "".join(re.findall(r"\w+", value.casefold()))


_INTRO = re.compile(r"自我介绍|介绍.{0,5}(自己|你自己)|tell (?:me|us) about yourself|introduce yourself", re.I)
_EN_STOP = {"a", "an", "the", "did", "do", "you", "your", "would", "could", "can", "we",
            "how", "what", "is", "are", "was", "were", "to", "of", "in", "please", "for"}


def _topic_key(row):
    """Keep curated topics apart. Only fold question-derived labels conservatively."""
    if row.topic and _norm(row.topic) != _norm(row.q):
        return ("topic", row.topic)
    if _plain(row.card.get("group")):
        return ("topic", _plain(row.card["group"]))
    if _INTRO.search(row.q):
        return ("intro",)
    value = row.q.casefold()
    if _zh(value):
        value = re.sub(r"^(?:请问|请|能不能|能否|可以|谈谈|说说|讲讲|你们?|您|会|是|如何|怎样|怎么|[，, ])+", "", value)
        value = re.sub(r"防止|避免|预防", "防止", value)
        value = re.sub(r"的?[呢吗]?[。？?]?$", "", value)
        value = _norm(value)
        if len(value) >= 4:
            return "question", value
    else:
        words = [w for w in re.findall(r"[a-z0-9+#]+", value) if w not in _EN_STOP]
        words = ["prevent" if w in {"avoid", "prevent"} else w for w in words]
        if len(words) >= 2:
            return "question", tuple(words)
    return ("literal", row.topic or row.q)


_MARKERS = {
    "outcome": r"结果|交付|完成|落地|上线|节省|提升|降低|反馈|\b(?:outcome|delivered|shipped|feedback|result|improved|saved)\b",
    "owner": r"\b(?:i|my|mine)\b|我(?!们)|本人|个人负责",
    "reason": r"因为|所以|代价|替代|权衡|相比|而非|优缺点|原因|取舍|\b(?:because|trade.?off|instead|rather|cost|chose|versus)\b",
    "check": r"验证|比对|对比|回放|压测|测试|监控|复现|观测|核对|\b(?:test\w*|measur\w*|benchmark\w*|replay\w*|verif\w*|compared|monitored)\b",
    "boundary": r"边界|为空|异常|回滚|失败|超时|重试|冲突|降级|兜底|越界|重复请求|\b(?:empty|error|fails?|failure|timeout|retry|lost|rollback|edge case|duplicate)\b",
    "example": r"例如|举例|比如|举个例子|场景|\b(?:for example|for instance|such as|example)\b",
    "edge": r"边界|越界|空输入|单元素|为空|\b(?:empty|edge case|singleton|single.element)\b",
    "cost": r"复杂度|线性时间|常数空间|\b(?:complexity|linear time|constant space|quadratic|O\s*\()",
    "measure": r"\d\s*(?:%|％|毫秒|秒|倍|小时|天|ms\b|seconds?\b|qps|rps|requests?\b|users?\b)",
    "uncertain": r"不清楚|不太?确定|不太?知道|不太?了解|忘了|忘记了|没想好|记不清|说不上来|好像|\b(?:not sure|unsure|don.t know|can.t remember|no idea|uncertain)\b",
}
_MARKERS = {k: re.compile(v, re.I) for k, v in _MARKERS.items()}
_NAMES = {
    "owner": ("个人职责", "personal role"), "reason": ("选择理由", "rationale"),
    "check": ("验证方法", "verification"), "boundary": ("边界或故障", "failure case"),
    "example": ("具体例子", "worked example"), "cost": ("复杂度", "complexity"), "measure": ("量化结果", "measurements"),
    "edge": ("边界输入", "edge input"),
    "baseline": ("可比的前后值", "before and after values"),
}
_FILLER = re.compile(r"就是说|然后呢|怎么说呢|嗯+|呃+|就是|然后|\b(?:um+|uh+|you know|basically|like I said)\b", re.I)
_LEAD = re.compile(r"^(?:(?:就是说|然后呢|怎么说呢|嗯+|呃+|就是|然后|um+|uh+|you know|basically)[,，、\s]+)+", re.I)
_PREFACE = re.compile(r"^(?:(?:那个|好的|请问一下|我想问一下|okay|well|so)[,，、\s]+)+", re.I)
_AUTO_NOTE = ("[Auto draft · 待核实] Check speaker turns and the answer boundary. "
              "请核对说话人和回答范围。")
_PRACTICE_NOTE = "[Practice draft · 复练草稿]"

# Only an explicit pair within a single answer can yield a derived percentage.
_UNIT = r"毫秒|分钟|秒|小时|(?:(?:ms|seconds?|minutes?|hours?|qps|rps|s)\b)"
_CHANGE = re.compile(
    rf"(?<![\w.+-])(\d{{1,10}}(?:\.\d{{1,5}})?)\s*({_UNIT})?\s*"
    rf"(?:to|→|->|(?:减少|降低|下降|降|升|提高|缩短|提升|增加)?[至到])\s*"
    rf"(\d{{1,10}}(?:\.\d{{1,5}})?)\s*({_UNIT})", re.I
)


_NEGATED = re.compile(
    r"(?:没有|没能|未能|并非|并不|不是|未曾|并未|没[降提升减增]|未[降提升减增]|不曾|尚未|不一定|不属实)"
    r"|\b(?:not|never|no|without|neither|false|incorrect|unverified|hypothetical)\b|n['’]t\b", re.I)


def _changes(answer, zh):
    # A preceding Han character can be the end of 从/由 etc.
    text = re.sub(r"(?<=[\u3400-\u9fff])(?=\d)", " ", answer)
    for match in _CHANGE.finditer(text):
        before, first, after, unit = match.groups()
        if (first and first.lower() != unit.lower()) or not float(before):
            continue
        prefix = re.split(r"[。！？!?;；]|\.\s", text[:match.start()])[-1]
        trailing = re.split(r"[。！？!?;；]|\.\s", text[match.end():])[0]
        if _NEGATED.search(prefix + " " + trailing):
            continue
        if re.search(r"预计|预期|目标|预算|区间|范围|假设|如果|计划|\b(?:goal|target|plan|range|between|budget|if|would|suppose)\b", prefix, re.I):
            continue
        if not re.search(r"(?:from|从|由)\s*$", prefix, re.I) and not re.search(r"降|升|减少|增加|缩短|→|->", match[0]):
            continue
        percent = 100 * (float(after) - float(before)) / float(before)
        direction = ("下降" if percent < 0 else "上升") if zh else ("down " if percent < 0 else "up ")
        delta = f"{abs(percent):.1f}".removesuffix(".0")
        if delta != "0":
            names = r"p(?:50|90|95|99)(?!\d)|median|mean|average|中位数|平均值|平均|吞吐量|QPS"
            labels = re.findall(names, prefix, flags=re.I) or re.findall(names, trailing, flags=re.I)
            metric = labels[-1] + " " if labels else ""
            yield f"{metric}{before} → {after} {unit} ({direction}{delta}%)"


@dataclass
class _Answer:
    session: dict
    card: dict
    index: int

    @property
    def sid(self):
        return self.session["id"]

    @cached_property
    def day(self):
        try:
            return date.fromisoformat(self.session.get("date") or "").isoformat()
        except (ValueError, TypeError):
            return ""

    @property
    def q(self):
        return _plain(self.card.get("q"))

    @property
    def a(self):
        return _plain(self.card.get("a"))

    @property
    def topic(self):
        return _plain(self.card.get("topic") or self.card.get("group")) or self.q

    @property
    def note(self):
        value = _plain(self.card.get("note"))
        if self.session.get("method") in ("auto", "labels") and value.startswith((_AUTO_NOTE, _PRACTICE_NOTE)):
            return ""
        return value

    @cached_property
    def signals(self):
        present = {name for name, marker in _MARKERS.items() if marker.search(self.a)}
        if next(_changes(self.a, True), None):
            present.add("baseline")
        return present

    @cached_property
    def fillers(self):
        return Counter(word.lower() for word in _FILLER.findall(self.a))

    @cached_property
    def issue(self):
        present = self.signals
        kind = self.card.get("category")
        if "uncertain" in present:
            return "uncertain"
        if "measure" in present and "baseline" not in present and not _NEGATED.search(self.a) and re.search(
                r"[%％倍]|降|升|优化|提[高升]|\b(?:cut|faster|improv\w*|fell|increase\w*)\b", self.a, re.I):
            return "baseline"
        if kind == "fundamentals" and "example" not in present:
            return "example"
        if kind == "coding" and "cost" not in present:
            return "cost"
        if kind in ("projects", "behavioral") and "owner" not in present:
            return "owner"
        if kind == "scenarios" and "boundary" not in present:
            return "boundary"
        if kind in ("projects", "scenarios", "coding") and "check" not in present:
            return "check"
        if "reason" not in present and "baseline" not in present:
            return "reason"
        return "probe"

    def link(self, zh):
        ts = self.card.get("t", 0)
        timed = ts or any(r.get("end") for r in self.session.get("segments", ()))
        fraction = replay_seconds(ts).lstrip("0123456789")
        label = f"{int(ts)//60:02d}:{int(ts)%60:02d}{fraction}" if timed else ("原文" if zh else "Text")
        return dict(id=self.sid, t=ts, card=self.index,
                    label=f"{_short(self.session.get('name') or self.sid, 36)} · {label}")

    def ref(self, zh):
        link = self.link(zh)
        if not re.fullmatch("[0-9a-f]{12}", self.sid):
            return _md(link["label"])
        return (f"[{_md(link['label'])}](../index.html#id={self.sid}&t={replay_seconds(link['t'])}"
                f"&card={self.index}{source_suffix(self.card)})")


# Phrases denote what was (or wasn't) visible in the answer, never a skills score.
_COACH = {
    "outcome": (
        ("补充结果或反馈", "核对交付记录或实际反馈，找出一项能说明个人贡献的结果"),
        ("Make the outcome concrete", "Check your deliverable or feedback for one outcome linked to your contribution")),
    "comparison": (
        ("核对两次测量的可比性", "确认负载、时间窗和指标口径一致，再引用变化幅度"),
        ("Check comparability", "Verify matching workloads, windows and metric definitions before citing the change")),
    "measure": (
        ("核对量化依据", "对照原始记录补充指标名称、数值与单位。找不到记录时保留定性描述"),
        ("Verify the measurement", "Check the metric, value and unit against the record. Keep it qualitative if unavailable")),
    "uncertain": (
        ("原话里有不确定的表述", "先说能确认的条件，再说一个能排除错误猜测的小实验"),
        ("You expressed uncertainty", "Separate the known condition from the guess. Name one test that could disprove it")),
    "baseline": (
        ("提到了变化，需核对基准", "补齐原值、新值、指标名称和同一负载下的测量窗口"),
        ("A change needs a baseline", "Give the before and after values, metric and measurement window under the same load")),
    "example": (
        ("把概念落到实例", "给出最小例子，改变一个条件再解释结果为什么不同"),
        ("Make the concept concrete", "Use a small example. Vary one condition and explain why the outcome changes")),
    "cost": (
        ("需补复杂度推导", "用一个边界输入手算，指出最耗时的步骤和额外空间"),
        ("Check the complexity", "Trace a boundary input. Account for the dominant step and extra space")),
    "owner": (
        ("个人贡献需要讲清", "从团队方案里单独指出你做的一个决定、交付物和协作边界"),
        ("Clarify personal responsibility", "Identify one decision you made, its deliverable and where a teammate took over")),
    "edge": (
        ("验证边界输入", "分别手算空输入、单元素输入和最坏情况，检查终止条件与开销"),
        ("Check edge inputs", "Trace empty, single-element and worst-case inputs. Check termination and cost")),
    "boundary": (
        ("需要验证失败路径", "把两个请求交错执行，指出哪一步可能失败，以及如何恢复"),
        ("Stress the failure path", "Interleave two requests. Show the step that could fail and how to recover")),
    "check": (
        ("补明验证过程", "给出一个测试输入、预期结果，以及实际观测到的信号"),
        ("Show the verification", "Give one test input, the expected result and what you actually observed")),
    "reason": (
        ("展开选择依据", "说出一个替代方案，解释在什么约束下会换选它"),
        ("Explain the choice", "Name one alternative and the constraint that would make you switch")),
    "probe": (
        ("用反例检验结论", "改变一个前提，说出原结论在哪一步不再成立"),
        ("Test the limit of the claim", "Change one assumption and identify which part of the answer breaks")),
}


def _coach(row, zh):
    return _COACH[row.issue][0 if zh else 1]


def _sentences(row):
    phrases = re.split(r"(?<=[。！？!?；])\s*|(?<=\.)\s+", row.a)
    return [s for item in phrases if (s := _LEAD.sub("", item.strip()))]


def _lead(row):
    # Identify the specific claim to repeat. Never combine facts from different answers.
    phrases = _sentences(row)
    key = row.issue
    focus = "measure" if key == "baseline" else "uncertain" if key == "uncertain" else "owner"
    return next((s for s in phrases if _MARKERS[focus].search(s)), row.a)


def _rewrite(row, zh, *, focus=(), slot=None):
    parts = _sentences(row)
    priority = (*focus, "measure", "owner", "check", "reason", "boundary", "cost")
    def rank(value):
        return next((i for i, key in enumerate(priority) if _MARKERS[key].search(value)), len(priority))

    # Limit to real statements. Qualifiers and expressed uncertainty must survive.
    if "uncertain" in row.signals:
        chosen = [_lead(row)]
    else:
        # Choose relevant evidence without reversing steps or cause and effect.
        highlights = set(sorted(dict.fromkeys(parts), key=rank)[:3])
        chosen = [p for p in dict.fromkeys(parts) if p in highlights]
    answer = " ".join(chosen) or row.a
    deltas = [] if "uncertain" in row.signals else list(_changes(answer, zh))[:2]
    draft = _short(answer, 240)
    if "uncertain" in row.signals and not _MARKERS["uncertain"].search(draft):
        # A late qualification must not be cut off, leaving an apparent assertion.
        start = _MARKERS["uncertain"].search(answer).start()
        draft = "…" + _short(answer[max(0, start - 80):], 238)
    if deltas:
        prompt = "核对负载、时间窗和指标口径是否一致" if zh else "Confirm matching workload, window and metric definitions"
        detail = "按这组值计算" if zh else "Calculated from those values"
        draft += f" {detail} · {' / '.join(deltas)}."
    else:
        prompt = _coach(row, zh)[1]
    return f"{draft} " + (slot or f"〔{prompt}〕")


def _count(rows):
    return len({r.sid for r in rows})


def _examples(rows, limit=2):
    first = {}
    for row in rows:
        first.setdefault(row.sid, row)
    selected = list(first.values())
    return selected if len(selected) <= limit else selected[:limit - 1] + selected[-1:]


def _top_issues(groups):
    candidates = []
    weight = {"uncertain": 6, "baseline": 5, "probe": 0}
    for rows in groups:
        gaps = defaultdict(list)
        for row in rows:
            gaps[row.issue].append(row)
        for gap, examples in gaps.items():
            impact = weight.get(gap, 2) + 2 * min(3, _count(examples)) + min(3, _count(rows))
            exemplar = max(examples, key=lambda r: (bool(r.note), r.day, -r.index))
            candidates.append((impact, exemplar, examples, rows))
    return sorted(candidates, key=lambda item: -item[0])


def _featured(entry, zh):
    _, row, _, rows = entry
    alt = next((r for r in reversed(rows) if r.sid != row.sid), None)
    title, prompt = _coach(row, zh)
    quote = _short(_lead(row), 92)
    if zh:
        body = f"“{quote}” 同题覆盖 {_count(rows)} 场。{prompt}。"
    else:
        number = _count(rows)
        label = "interview" if number == 1 else "interviews"
        body = f"{number} {label} · “{quote}” {prompt}."
    links = [row.link(zh)]
    rewrite = _rewrite(row, zh)
    if alt:
        links.append(alt.link(zh))
        if row.issue == "baseline" and "baseline" in alt.signals:
            hint = "另一场的原值换算" if zh else "From the other answer"
            body = f"“{quote}” {hint} · {' / '.join(list(_changes(alt.a, zh))[:2])}"
            # Repeat only the supporting statements from that session.
            proof = [s for s in _sentences(alt) if next(_changes(s, zh), None)]
            check = "确认同一负载、时间窗与指标口径" if zh else "Verify matching workloads, time windows and metric definitions"
            rewrite = f"{_short(' '.join(proof) or alt.a, 170)} 〔{check}〕"
    return dict(title=f"{_short(row.topic, 48)} · {title}", body=body, links=links,
                topic=row.topic, rewrite=rewrite)


def _frequency(groups, zh):
    for rows in groups:
        title = _md(rows[0].topic)
        if zh:
            yield f"## {title} · {_count(rows)} 场 / {len(rows)} 次"
        else:
            count = _count(rows)
            yield (f"## {title} · {count} {'interview' if count == 1 else 'interviews'} / "
                   f"{len(rows)} {'question' if len(rows) == 1 else 'questions'}")
        tags = list(dict.fromkeys(_plain(r.card.get("tag")) for r in rows if r.card.get("tag")))
        if tags:
            yield ("标签 · " if zh else "Tags · ") + _md(" / ".join(tags[:6]))
        for row in _examples(rows, 3):
            yield f"- {row.ref(zh)} · {_md(_short(row.q))}"
        if len(rows) > _count(rows):
            extra = len(rows) - _count(rows)
            yield (f"其中 {extra} 次是同场重复或追问。" if zh else
                   f"Within-session repeats or follow-ups · {extra}")


def _gaps(entries, zh):
    seen = set()
    for _, row, examples, _ in entries:
        group = _topic_key(row)
        if group in seen:
            continue
        seen.add(group)
        title, action = _coach(row, zh)
        yield f"## {len(seen)}. {_md(row.topic)} · {title}"
        total = _count(examples)
        yield (f"本项练习来自 {total} 场回答。{action}。" if zh else
               f"Evidence from {total} {'interview' if total == 1 else 'interviews'}. {action}.")
        for example in _examples([row, *examples]):
            yield f"- {example.ref(zh)} · “{_md(_short(_lead(example)))}”"
        if row.note:
            label = "原复盘建议" if zh else "Review note"
            yield f"{label} · {_md(_short(row.note, 190))}"
        if len(seen) == 10:
            break


def _introduction(rows, zh):
    # A single source prevents unrelated jobs, projects or roles from being spliced together.
    personal = [r for r in rows if _INTRO.search(r.q) or "owner" in r.signals]
    yield "## 30 秒与 90 秒自我介绍练习" if zh else "## 30s and 90s introduction practice"
    source = None
    if personal:
        source = max(personal, key=lambda r: (bool(_INTRO.search(r.q)), r.card.get("category") == "projects",
                                               "measure" in r.signals, r.day))
        yield ("取材于 " if zh else "Rehearse from ") + source.ref(zh)
    statements = _sentences(source) if source else []
    def take(signal, default):
        for i, s in enumerate(statements):
            if _MARKERS[signal].search(s):
                return _md(_short(statements.pop(i), 110))
        return f"〔{default}〕"
    role = take("owner", "你实际负责的一项工作" if zh else "One responsibility you personally owned")
    result = take("measure", "你能证实的结果" if zh else "A result you can verify")
    reason = take("reason", "当时的约束和备选方案" if zh else "One constraint and an alternative")
    proof = take("check", "实际怎么验证" if zh else "How you checked the outcome")
    if zh:
        yield f"30 秒 · 0–8 秒说目标岗位，8–22 秒讲贡献 · {role} 22–30 秒给证据 · {result}"
        yield f"90 秒 · 前 20 秒保留贡献，20–50 秒解释选择 · {reason} 50–75 秒讲验证 · {proof} 最后 15 秒说与岗位的关联。"
    else:
        yield f"30s · 0–8s target role. 8–22s contribution — {role} 22–30s evidence — {result}"
        yield f"90s · Keep the contribution in the first 20s. 20–50s trade-off — {reason} 50–75s verification — {proof} Finish with 15s on the role fit."


def _expression(rows, zh):
    yield from _introduction(rows, zh)
    by_session = defaultdict(list)
    for row in rows:
        by_session[row.sid].append(row)
    for items in by_session.values():
        sizes = [len("".join(r.a.split())) for r in items]
        sample = max(items, key=lambda r: (sum(r.fillers.values()), "baseline" in r.signals,
                                           "measure" in r.signals, len(r.a)))
        yield f"## {_md(sample.session.get('name') or sample.sid)}"
        if zh:
            yield f"{len(items)} 个回答，去空白后长度中位数 {median(sizes):g} 字符，最长 {max(sizes)} 字符。"
        else:
            yield f"{len(items)} answers · Median {median(sizes):g} characters · Longest {max(sizes)} excluding whitespace."
        yield f"- {sample.ref(zh)} · {_md(_short(sample.q))}"
        yield ("- 原答 · " if zh else "- Original · ") + _md(_short(sample.a, 240))
        if sample.fillers:
            token, count = sample.fillers.most_common(1)[0]
            yield (f"- “{_md(token)}”出现 {count} 次。尝试用停顿替代，再听是否更清楚。" if zh else
                   f"- “{_md(token)}” × {count}. Try pausing there and compare the two versions.")
        yield ("- 复述示例 · " if zh else "- Rehearse · ") + _md(_rewrite(sample, zh))


def _timeline(groups, zh):
    paired = 0
    unknown = {}
    for rows in groups:
        dated = []
        for row in rows:
            if row.day:
                dated.append(row)
            else:
                unknown.setdefault(row.sid, row)
        if len({r.day for r in dated}) < 2:
            continue
        paired += 1
        first, last = dated[0], dated[-1]
        yield "## " + _md(first.topic)
        for row in (first, last):
            yield f"- {row.day} · {row.ref(zh)} · “{_md(_short(row.a, 200))}”"
        for current, other, label in [
            (last, first, "后一次新提及" if zh else "New in the later answer"),
            (first, last, "后一次未再提及" if zh else "Not repeated in the later answer"),
        ]:
            labels = [names[0 if zh else 1] for k, names in _NAMES.items()
                      if k in current.signals - other.signals]
            if labels:
                yield label + " · " + ("、" if zh else ", ").join(labels)
        if "uncertain" in first.signals - last.signals:
            yield ("后一次没有直接表达不确定，仍需用例子验证。" if zh else
                   "The later answer no longer expresses uncertainty. Verify it with an example.")
        if first.a == last.a:
            yield ("两次原答文字相同。换一个约束再练一次。" if zh else
                   "The wording is unchanged. Try answering under a new constraint.")
        else:
            yield ("下一次 · " if zh else "Next attempt · ") + _coach(last, zh)[1]
    if not paired:
        yield ("同题至少需要两个不同日期的回答才能按先后对照。" if zh else
               "Add answers on two different dates for the same topic to compare them.")
    if unknown:
        yield "## 日期未知" if zh else "## Undated interviews"
        yield ("以下记录保留在频次统计中，不推断先后。" if zh else
               "These sessions count toward frequency. Their chronological order is unknown.")
        for row in unknown.values():
            yield "- " + row.ref(zh)


def _question(row):
    return _PREFACE.sub("", _LEAD.sub("", row.q)) or row.q


def _practice(row, zh):
    focus, outline, task = drill(row.q, row.card.get("category"), _INTRO.search(row.q), zh)
    issue = row.issue
    if issue != "uncertain" and "baseline" in row.signals:
        issue = "comparison"
    elif issue not in ("uncertain", "baseline"):
        issue = next((key for key in focus if key not in row.signals), "probe")
    reason, check = _COACH[issue][0 if zh else 1]
    rewrite = _rewrite(row, zh, focus=focus, slot=SLOTS[issue][0 if zh else 1])
    return outline, reason, check, rewrite, task


def enrich(session: dict) -> None:
    """Add editable local prompts at export, leaving source, cache and curated notes intact."""
    if (session.get("method") not in {"labels", "auto"} or session.get("edited")
            or session.get("legacyId") is not None or session.get("reviewText")):
        return
    for index, card in enumerate(session["cards"]):
        note = card.get("note", "")
        if note not in ("", _AUTO_NOTE):
            continue
        row = _Answer(session, card, index)
        zh = _zh(row.q + " " + row.a)
        _, reason, _, rewrite, task = _practice(row, zh)
        prefix = note or _PRACTICE_NOTE
        topic = _short(_question(row), 58)
        card["note"] = (f"{prefix} {topic} · {reason}。试着这样答 · {rewrite} 练习 · {task}" if zh else
                        f"{prefix} {topic} · {reason}. Try saying · {rewrite} Practice · {task}")


        session.setdefault("autoNotes", []).append(card["note"])


_REFRESH = "[Refresh draft · 请重建以更新自动建议]"


def refresh_drafts(session, strategy, prior):
    """Only replace system notes. A manual change to the note always wins."""
    if session.get("method") != "edited" or strategy not in ("labels", "auto"):
        return
    cards = session["cards"]
    if not any(c.get("note", "").startswith((_REFRESH, _AUTO_NOTE, _PRACTICE_NOTE)) for c in cards):
        return
    from .review import infer_review

    # Earlier exports can include unchanged suggestions attached to a new answer.
    # Compare exact, reproducible drafts rather than trusting a prefix alone.
    base = dict(method=strategy, **infer_review(session["segments"], mode=strategy))
    enrich(base)
    known = set(base.get("autoNotes", [])) | set(prior.get("autoNotes", []))
    for card in cards:
        note = card.get("note", "")
        if note != _REFRESH and note not in known:
            continue
        copy = dict(card, note=_AUTO_NOTE if note.startswith(_AUTO_NOTE) else "")
        enrich(dict(method="auto", cards=[copy]))
        card["note"] = copy["note"]
        session.setdefault("autoNotes", []).append(card["note"])


def session_review(session: dict) -> str:
    """A navigable review grounded in the wording and timestamps of one session."""
    rows = [_Answer(session, c, i) for i, c in enumerate(session["cards"])]
    zh = _zh(" ".join(r.q + " " + r.a for r in rows) or session["name"])
    lines = ["# " + _md(session["name"]), _md(session.get("summary"))]
    if not rows:
        lines.append("暂未提取完整问答，请对照逐字稿补录。" if zh else
                     "No complete turns found. Add cards from the transcript.")
        return "\n\n".join(lines)
    priority = min(rows, key=lambda r: (r.card.get("mastery") != "practice",
                                         r.issue not in ("uncertain", "baseline"),
                                         r.card.get("mastery") == "confident", r.index))
    lines.append("## 场次总览" if zh else "## Session overview")
    topics = len({_topic_key(row) for row in rows})
    lines.append((f"本场提取 {len(rows)} 组问答，涉及 {topics} 个主题。建议先复练第 {priority.index + 1} 题" if zh else
                  f"Question pairs · {len(rows)}. Topics · {topics}. Start with question {priority.index + 1}")
                 + " · " + priority.ref(zh) + " · " + _md(_short(priority.q)))
    lines.append("## 面试时间线" if zh else "## Interview timeline")
    for row in rows:
        lines.append(f"- {row.index + 1}. " + row.ref(zh) + " · " + _md(_short(row.q)))
    lines.append("## 逐题复盘" if zh else "## Question-by-question review")
    lines.append("以下建议来自本地文本规则。改写摘选、重排本题原句，〔〕内是待核实或补充的内容。请对照原文核实说话人和回答范围。"
                 if zh else "Local rules select and reorder statements from each answer. Verify or fill in the "
                 "〔prompts〕. Check speaker turns and answer boundaries against the source.")
    for row in rows:
        local_zh = _zh(row.q + " " + row.a)
        outline, reason, check, rewrite, task = _practice(row, local_zh)
        lines.append(f"### {row.index + 1}. {_md(_short(_question(row)))}")
        topic = " · " + _md(row.topic) if _norm(row.topic) != _norm(row.q) else ""
        lines.append(row.ref(local_zh) + topic)
        if unanswered(row.card):
            lines += [_md(row.q), _md(row.a), _md(row.note)]
            continue
        fields = [("原问", "Original question", row.q), ("原答", "Original answer", row.a),
                  ("题意与答题顺序", "Focus and outline", outline), ("复练重点", "Practice focus", reason),
                  ("核实建议", "What to verify", check), ("试着这样答", "Try saying", rewrite),
                  ("下一步练习", "Next drill", task)]
        if row.note:
            fields.append(("原复盘建议", "Review note", row.note))
        for cn, en, value in fields:
            lines.append(f"**{cn if local_zh else en}** " + _md(value))
    return "\n\n".join(lines)


def analyze(sessions: list[dict]) -> dict:
    """Return four portable reports and a suggested practice topic with source links."""
    rows = [_Answer(session, card, i) for session in sessions for i, card in enumerate(session["cards"])]
    zh = (_zh(" ".join(r.q + " " + r.a for r in rows)) if rows else
          _zh(" ".join(_plain(s.get("name")) + " " + " ".join(_plain(x.get("text"))
                       for x in s.get("segments", [])[:3]) for s in sessions)))
    rows.sort(key=lambda r: (not r.day, r.day))
    groups = defaultdict(list)
    for row in rows:
        groups[_topic_key(row)].append(row)
    ranked = sorted(groups.values(), key=lambda g: (-_count(g), -len(g)))
    # Count visible questions, but never treat an OCR placeholder as an answer.
    answered = [r for r in rows if not unanswered(r.card)]
    answered_groups = [[r for r in group if not unanswered(r.card)] for group in ranked]
    answered_groups = [group for group in answered_groups if group]
    issues = _top_issues(answered_groups)
    reports = []

    def add(key, title, description, lines):
        empty = "尚无问答卡片。先核对逐字稿并补录问答。" if zh else "No cards yet. Review the transcript and add a question and answer."
        if key != "frequency" and rows and not answered:
            lines = ["请先为画面题补充回答。" if zh else "Add answers to the screen exercises first."]
        reports.append(dict(key=key, title=title, description=description, text="\n\n".join(lines) if rows else empty))

    add("frequency", "高频问题" if zh else "Recurring questions",
        "按覆盖场次排序，同场追问只增加次数。相近问法归组，保留手工主题。" if zh else
        "Ranked by distinct interviews. Similar automatically derived questions can share a topic. Curated topics stay intact.",
        _frequency(ranked, zh))
    add("gaps", "优先复练" if zh else "Practice priorities",
        "优先复核明确表示不确定、有数字待核实或多次出现的回答。线索来自文字，请回听确认。" if zh else
        "Prioritize expressed uncertainty, numbers to verify and recurring gaps. Check these textual cues against the recording.",
        _gaps(issues, zh))
    add("expression", "表达与改写" if zh else "Answer rehearsal",
        "复述示例摘选、重排原句。〔〕内是待补内容，计时仅供练习。" if zh else
        "Examples select and reorder your own sentences. Fill the 〔prompts〕 with verified details. Timings are practice targets.",
        _expression(answered, zh))
    add("timeline", "同题成长轨迹" if zh else "How answers changed",
        "比较同题最早与最近的有日期回答。新增内容需要回听核实。" if zh else
        "Compare the first and last dated answers. Check new details against the source.",
        _timeline(answered_groups, zh))
    return dict(featured=_featured(issues[0], zh) if issues else None, reports=reports)
