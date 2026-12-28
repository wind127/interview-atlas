"""Extract reviewable coding prompts from local OCR, without generating answers."""

import re
from collections.abc import Iterable
from dataclasses import dataclass


# The recognizer only keeps statements and their associated sections. This
# reduces noise in local drafts; it is not a redaction or anonymization tool.
_PRIVATE = re.compile(
    r"@|https?://|[a-z]:[\\/]|"
    r"\b(?:e-?mail|user(?:name)?|name|password|passcode|p\s*i\s*n|contact|slack|"
    r"api[_ -]?key|token|phone|meeting id)\s*[:：=]|"
    r"验证码|账号|密码|手机号|会议号|会议\s*ID|联系方式|私聊|(?:通知|聊天|消息|姓名|邮箱|电话)\s*[:：]|"
    r"^(?:notification|chat|participants?|meeting|file edit|press escape|unmute|screen share|"
    r"mute|screen sharing|view / chat|leave meeting|new message|signed in|welcome back)\b|"
    r"^(?:zoom meeting|new notification|project assets|run tests|time elapsed|elapsed time)\b|"
    r"^(?:close window|join audio|recording in progress|alt[-+]f4)\b|[(（](?:co-)?host[)）]|"
    r"^(?:file|edit|view|tools|help|settings|文件|编辑|帮助|静音)$|"
    r"^(?:微信|钉钉|飞书|消息通知|系统通知|共享屏幕|退出会议|解除静音|用户名|当前用户|麦克风|录制中)", re.I
)
_BOUNDARY = re.compile(r"^(?:terminal|console|debug console)\b|^(?:控制台|终端)", re.I)
_MESSAGES = re.compile(r"^(?:chat|new message|private chat|新消息|私聊|聊天)\s*[:：]?$", re.I)
_LONG_NUMBER = re.compile(r"(?<!\d)\d{11,}(?!\d)")
_RANGE = re.compile(r"^(?:限制|约束|数据范围|constraints?|limits?)|[≤≥<>]", re.I)
_EXAMPLE = re.compile(r"^(?:inputs?|outputs?|samples?|examples?)\b|^(?:输入|输出|样例|示例)", re.I)
_STOP = re.compile(
    r"^(?:def\s+\w+\(|class\s+\w+\s*[:{]|(?:console\.log|print|printf|System\.out\.print\w*)\s*\(|"
    r"return\s+(?:.*;|[\w.]+\()|(?:public|private|static)\s+.*[{;])|"
    r"^(?:solution|answer|run result|test results?|execution result|"
    r"your output|actual output|submitted code)\b|^(?:题解|解答|参考答案|运行结果|实际输出|提交记录)", re.I
)
_HEAD = re.compile(
    r"^(?:第\s*[一二三四五六七八九十\d]+\s*题|(?:算法|编程|上机|手写)题|题目|题干|问题描述|"
    r"algorithm(?=\s*[:：])|(?:algorithm\s+)?(?:problem|question|challenge|task|exercise|coding test)\b|"
    r"ai[ -]*coding(?![a-z])|算法挑战)\s*(?:#?\d+)?\s*[:：.、\-]?\s*", re.I
)
_SECTION = re.compile(
    r"^(?:examples?|samples?|(?:sample |expected )?(?:inputs?|outputs?)|constraints?|requirements?|"
    r"acceptance criteria|time limit|space limit|follow[- ]up|limits?|test cases?)\b|"
    r"^(?:样例|示例|例子|输入(?!法)|输出(?!设备)|要求|限制|约束|验收|进阶|提示|数据范围|时间复杂度|空间复杂度)", re.I
)
_AI = re.compile(
    r"(?<![a-z])(?:ai|llms?|cursor|copilot|chatgpt|claude\s*code|codex)(?![a-z])|"
    r"大语言模型|大模型|智能编程助手|智能体|人工智能", re.I
)
_BAN = re.compile(
    # Scope the ban to the tool. "Use AI without a database" is an AI exercise.
    r"(?:(?:禁止|请勿|不得|切勿|不允许|禁用|不(?:可|能|要)?)(?:使用|借助|依赖|调用|用)?(?:任何|外部)?|"
    r"\b(?:do not|don['’]t|must not|cannot|without|avoid|no)\s+(?:(?:use|using)\s+)?"
    r"(?:(?:an?|any|external)\s+)?)"
    rf"\s*(?:{_AI.pattern})|"
    rf"(?:{_AI.pattern})(?:\s+coding)?(?:\s+(?:tools?|assistants?))?(?:\s+(?:is|are))?"
    r"\s+(?:forbidden|banned|prohibited|not allowed)\b", re.I
)
_GIVEN = re.compile(r"\bgiven\b|给定|给出|给你|已知|现有|输入[:：]", re.I)
_DO = re.compile(
    r"\b(?:return|compute|calculate|count|find|determine|print|output|sort|reverse|merge|remove|"
    r"maximize|minimize|check|detect|generate|convert|parse|extract|group|validate|sum)\b|"
    r"\blist\s+(?:all|each|the)\b|第\s*\w+\s*个.{0,8}元素是什么|"
    r"返回|计算|统计|(?<![要需])求|找出|找到|判断|输出|打印|生成|转换|提取|去重|合并|排序|请写出", re.I
)
_BUILD = re.compile(
    r"\b(?:implement|write|create|build|design|develop|refactor|debug|fix|complete|prototype)\b|"
    r"实现|编写|手写|设计|搭建|构建|开发|创建|完成|修复|重构|编程实现|做一个|做出|部署", re.I
)
_DATA = re.compile(
    r"\b(?:arrays?|lists?|strings?|sets?|integers?|numbers?|digits?|matri(?:x|ces)|graphs?|nodes?|"
    r"trees?|intervals?|pairs?|coordinates?|values?|sequences?|functions?|algorithms?|programs?|classes|methods?)\b|"
    r"数组|列表|字符|矩阵|链表|整数|区间|二叉树|序列|集合|坐标|节点|数字|算法|函数|程序|方法|队列|栈|缓存|线程", re.I
)
_DIALOGUE = re.compile(
    r"^(?:i|we|our|how (?:did|do|would) you|have you|did you|do you|what did|what is|"
    r"what .+ do you|tell me|describe your)\b|"
    r"^(?:我|你用过|你是怎么|你之前|什么是|介绍一下|上个项目|之前的项目|在我的项目|候选人|面试者)|"
    r"^(?:系统设计[:：]\s*)?(?:请问|请说明)?(?:你.{0,16}?)?(?:如何|怎么)|"
    r"^you can .*(?:implement|build) this[.!]?$", re.I
)
_AI_CUE = re.compile(r"\b(?:use|using|with|via)\b|用|借助|通过|辅助|ai[ -]*coding", re.I)
_CJK = r"[\u3400-\u9fff]"
_SCROLLED = 90  # seconds to attach a page with examples but no task statement


def _clean(line):
    line = " ".join(line.split()).strip(" |•")
    # WinRT may insert spaces between Chinese glyphs. Don't normalize number
    # tokens or use NFKC: superscript exponents must not turn into digits.
    line = re.sub(f"(?<={_CJK}) (?={_CJK}|[，。！？：、])", "", line)
    line = re.sub(r"(?i)(?<![a-z])a\s*[il1][\s-]*c\s*[o0]\s*d\s*i\s*n\s*g(?![a-z])",
                  lambda m: m[0] if m[0].lower() == "ai coding" else "AI Coding", line)
    line = re.sub(r"^[lI]nput\b", "Input", line)
    line = re.sub(r"(?i)\bretu\s+rn\b", "return", line)
    # A Chinese full stop is sometimes read as a zero following a complete
    # complexity expression or array literal. Leave ambiguous digits alone.
    return re.sub(r"(\bO\([a-z0-9+* ^]+\)|\])0$", r"\1", line)


def _key(line):
    # Retain comparisons, signs and punctuation within literal samples.
    return re.sub(r"\s", "", line.casefold().translate(str.maketrans("，。：", ",.:")))


def _action(line):
    return _BUILD.search(line) or _DO.search(line)


def _context(t, segments):
    assisted = False
    for row in segments:
        # Plain text without cue times cannot identify the nearby task.
        if row["end"] > row["start"] and row["start"] - 12 <= t <= row["end"] + 12:
            text = row["text"]
            if _AI.search(text) and not _DIALOGUE.search(text):
                if _BAN.search(text):
                    return False
                if _AI_CUE.search(text):
                    assisted = True
    return assisted


def _kind(statement, assisted, forbidden):
    body = _HEAD.sub("", statement).strip()
    if len(_key(body)) < 6 or _DIALOGUE.search(body) or _STOP.match(body):
        return None
    if not forbidden and (assisted or _AI.search(statement)) and _action(statement):
        return "ai-coding"
    if _BUILD.search(statement) and (_DATA.search(statement) or _HEAD.search(statement)
                                    or re.search(r"\bimplement\b|实现|手写", statement, re.I)):
        return "algorithm"
    if _DO.search(statement) and (_GIVEN.search(statement) or _DATA.search(statement) or _HEAD.search(statement)):
        return "algorithm"
    return None


def _blocks(text):
    """Split explicit exercise boundaries, retaining wrapped task text."""
    lines = []
    for raw in text.splitlines():
        line = _clean(raw)
        if _MESSAGES.match(line) or _STOP.match(line) or _BOUNDARY.match(line):
            if lines:
                yield lines
                lines = []
            # A console or answer invalidates the previous sample context.
            # A terminal menu can also precede a fresh problem in this frame.
            yield None
            if not _BOUNDARY.match(line):
                break
            continue
        if not line or _PRIVATE.search(line) or _DIALOGUE.match(line) or re.match(r"^A[:：]\s", line):
            continue
        if _LONG_NUMBER.search(line) and not _RANGE.search(line):
            continue
        if (line == "0" and lines and lines[-1].endswith((".", "。", "．"))
                and not _EXAMPLE.match(lines[-1])):
            continue
        new_given = _GIVEN.match(line) and not _SECTION.match(line)
        if lines and (_HEAD.match(line) or new_given and (
                _SECTION.match(lines[0]) or _GIVEN.match(lines[0]) and _action(" ".join(lines)))):
            yield lines
            lines = []
        if lines or any(pattern.search(line) for pattern in (_HEAD, _SECTION, _GIVEN, _DO, _BUILD, _AI)):
            lines.append(line)
    if lines:
        yield lines


def _statement(lines):
    for i, line in enumerate(lines):
        if not _SECTION.match(line) or re.match(r"^要求|^requirements?\b", line, re.I):
            continue
        # “Output the ...” may complete a wrapped imperative. A problem
        # specified only by its input/output types also needs both lines.
        if re.match(r"^(?:inputs?\b|outputs?\b|输入|输出)", line, re.I):
            head = " ".join(lines[:i+1])
            if (_DATA.search(head) or _AI.search(head)) and not _action(" ".join(lines[:i])):
                continue
        return lines[:i]
    return lines


def _core(lines, *, bare=False):
    statement = _statement(lines)
    if bare and len(statement) > 1 and _HEAD.match(statement[0]) and _GIVEN.search(statement[1]):
        statement = statement[1:]
    return _key("".join(statement))


def _append(lines, page):
    """Keep one copy of overlapped text when a statement scrolls."""
    existing = [_key(s) for s in lines]
    incoming = [_key(s) for s in page]
    # Scrolling can retain a sticky heading while skipping the first example.
    overlap = 0
    for key in existing:
        if incoming[overlap] == key:
            overlap += 1
            if overlap == len(page):
                return
    # Do not deduplicate individual values or braces within a literal example.
    lines.extend(page[overlap:])


def _time(t):
    m, s = divmod(int(t), 60)
    return f"{m // 60:02}:{m % 60:02}:{s:02}"


@dataclass
class _Draft:
    t: float
    last: float
    lines: list[str]

    def continuation(self, t, page):
        if t - self.last > _SCROLLED:
            return False
        # Updates to the same full statement may reveal an additional line.
        same_start = _key(self.lines[0]) == _key(page[0])
        if same_start and _action(page[0]) and not _SECTION.match(page[0]):
            a, b = _statement(self.lines), _statement(page)
            if all(_key(x) == _key(y) for x, y in zip(a, b)):
                return True
        if _HEAD.match(page[0]):
            return False
        if _SECTION.match(page[0]):
            # An unlabelled console result is not evidence of expected output.
            if re.match(r"^(?:output\b|输出)", page[0], re.I):
                return any(_SECTION.match(s) for s in self.lines)
            return True
        # A scrolled page can start at an existing instruction, not just at an
        # example. Do not merge different prompts sharing a "Given ..." prefix.
        key = _key(page[0])
        if (not _GIVEN.match(page[0]) and len(key) >= 8
                and any(key == _key(line) for line in self.lines)):
            return True
        # A heading or half a sentence may precede the actual task.
        title = self.lines[0]
        if (_GIVEN.match(page[0]) and _key(self.lines[-1]) == key
                and not _action(page[0]) and _HEAD.match(title)):
            return True
        if _action(" ".join(self.lines)) or re.search(r"[?？]|\btools?\b", title, re.I):
            return False
        if len(self.lines) == 1 and _HEAD.match(title) and not _GIVEN.search(title):
            return True
        return (any(_GIVEN.search(s) for s in self.lines)
                and (not _GIVEN.match(page[0]) or _key(self.lines[-1]) == _key(page[0])))

    def as_task(self, segments):
        statement = " ".join(_statement(self.lines))
        forbidden = any(_AI.search(line) and _BAN.search(line) for line in self.lines)
        assisted = not forbidden and not _AI.search(statement) and _context(self.t, segments)
        kind = _kind(statement, assisted, forbidden)
        if not kind:
            return None
        title = _HEAD.sub("", self.lines[0]).strip() or statement
        note = f"[OCR · 待核实] {_time(self.t)}"
        if self.last > self.t:
            note += f" – {_time(self.last)}"
        if assisted:
            note += " · AI Coding suggested by nearby speech / 据邻近语音分类"
        note += "\nVerify wording, signs, digits and samples in the video. 请回看录屏核对题干、正负号、数字和样例。"
        if re.search(r"[·•]\s*\d|O\s*\([Il]\)|丨|[A-Za-z]0[A-Za-z]", " ".join(self.lines)):
            note += "\nPossible OCR errors in symbols or digits. 疑似符号或数字误识别，已保留原读数。"
        return dict(t=self.t, kind=kind, title=title[:64], q="\n".join(self.lines), note=note)


def extract(frames: Iterable[tuple[float, str]], segments: list[dict]) -> list[dict]:
    """Read timestamp-ordered OCR frames once. Never copy speech into questions."""
    drafts = []
    seen = {}
    active = None
    for t, text in frames:
        for page in _blocks(text):
            if page is None:
                active = None
                continue
            key = _core(page)
            if key and key in seen:
                active = seen[key]
            elif not active or not active.continuation(t, page):
                if not key:
                    continue
                active = _Draft(t, t, [])
                drafts.append(active)
            _append(active.lines, page)
            active.last = t
            key = _core(active.lines)
            if key:
                seen[key] = active
                seen[_core(active.lines, bare=True)] = active
    return [task for draft in drafts if (task := draft.as_task(segments))]
