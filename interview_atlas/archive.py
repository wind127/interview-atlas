"""Build an offline reader and editable files using relative links throughout."""

from __future__ import annotations

from collections import defaultdict
import csv
import io
import html
import json
from pathlib import Path
import re
from statistics import median
from urllib.parse import quote

from .review import CATEGORIES
from .library import LOADER, write_library
from .screens import unanswered
from .anchors import bind_sources, source_suffix
from .static_board import static_board
from .analysis import analyze, enrich, replay_seconds, session_review


_CATEGORIES_ZH = dict(fundamentals="基础知识", projects="项目经历", coding="算法与编码",
                      scenarios="场景设计", behavioral="行为面试")
_REPORT_KEYS = ("frequency", "gaps", "expression", "timeline")


def _write(path: Path, content: str):
    path.write_text(content.rstrip() + "\n", encoding="utf-8", newline="\n")


def _json(data) -> str:
    return json.dumps(data, ensure_ascii=False, allow_nan=False, indent=2)


def _md(value: str) -> str:
    # Remove Markdown syntax from user content, including embedded image links.
    clean = html.escape(" ".join(value.split()), quote=False)
    return re.sub(r"([\\\x60*_\[\]{}()#+.!|~$-])", r"\\\1", clean)


def _card_text(value, prefix, heading=None):
    if "\n" not in value and "\r" not in value:
        return prefix + _md(value)
    # A preformatted block keeps indentation, lists and empty lines literal.
    body = html.escape(value.replace("\r\n", "\n").replace("\r", "\n"), quote=False)
    return (heading or prefix.rstrip()) + "\n\n<pre>" + body.replace("](", "&#93;(") + "</pre>"


def _time(t: float, ms=False):
    seconds, frac = divmod(round(t * 1000) if ms else int(t) * 1000, 1000)
    minutes, sec = divmod(seconds, 60)
    hours, minute = divmod(minutes, 60)
    base = f"{hours:02d}:{minute:02d}:{sec:02d}"
    return f"{base},{frac:03d}" if ms else base


def _link(s, t, card=None):
    suffix = ""
    if card is not None:
        index = next(i for i, row in enumerate(s["cards"]) if row is card)
        suffix = f"&card={index}" + source_suffix(card)
    seconds = replay_seconds(t)
    label = _time(t) + seconds.lstrip("0123456789") if t or s["segments"][0]["end"] else "Transcript"
    return f"[{label}](../index.html#id={s['id']}&t={seconds}{suffix})"


def _source(s, c):
    return f"[{_md(s['name'])}](../04-reviews/{s['id']}.md) · {_link(s, c['t'], c)}"


def _card(s, c):
    lines = [_card_text(c["q"], "### ", "### Question · 问题"), _source(s, c),
             _card_text(c["a"], "**Answer · 当时回答**  \n")]
    if c.get("tag"):
        lines.insert(2, "**Tag · 原始标签**  " + _md(c["tag"]))
    if c.get("mastery") and c["mastery"] != "unknown":
        lines.append("**Self-assessment · 掌握情况** · " + c["mastery"])
    if c["note"]:
        lines.append(_card_text(c["note"], "**Practice · 复练建议**  \n"))
    return "\n\n".join(lines)


def _transcript(folder: Path, s: dict):
    rows = s["segments"]
    timed = all(x["end"] > x["start"] for x in rows)
    path = folder / (s["id"] + (".srt" if timed else ".txt"))
    if timed:
        data = "\n\n".join(
            f"{i}\n{_time(r['start'], True)} --> {_time(r['end'], True)}\n{r['text']}"
            for i, r in enumerate(rows, 1)
        )
    else:
        def line(r):
            if r["end"] or r["start"]:
                return f"[{_time(r['start'], True)} – {_time(r['end'], True)}] {r['text']}"
            return r["text"]
        data = "\n".join(line(r) for r in rows)
    if s.get("legacyId") is not None:
        # Migration copied the original SRT verbatim, including its cue precision.
        path = folder / (s["id"] + ".srt")
    else:
        _write(path, data)
    s["transcript"] = "03-transcripts/" + path.name
    if not s.get("plain") and path.suffix == ".srt":
        s["plain"] = f"01-sources/plain/{s['id']}.txt"
        txt = folder.parent / s["plain"]
        txt.parent.mkdir(exist_ok=True)
        _write(txt, "\n".join(f"[{_time(r['start'], True)} – {_time(r['end'], True)}] {r['text']}"
                              for r in rows))
    review = {k: s[k] for k in ("name", "date", "summary", "cards") if s[k]}
    review["cards"] = [{k: c[k] for k in ("t", "topic", "q", "a", "category", "note", "mastery", "sourceRef", "screenKind", "screenTime") if k in c}
                       for c in s["cards"]]
    # An empty automatic draft must not suppress future label parsing or model runs.
    kind = "review" if s["cards"] or s["method"] in {"sidecar", "edited", "legacy"} else "draft"
    _write(folder / f"{s['id']}.{kind}.json", _json(review))
    return path.name


def _reports(out: Path, sessions: list, groups: dict):
    frequency = ["# Topic frequency", "Ranked by distinct sessions, then by number of cards.",
                 "| Topic | Sessions | Cards | Example |\n|---|---:|---:|---|"]
    gaps = ["# Practice queue", "Review notes are prompts to verify, not a score."]
    expression = ["# Answer length", "Character counts exclude whitespace. Compare answers in the "
                  "same language. Length alone says nothing about clarity.",
                  "| Session | Answers | Median characters | Longest answer |\n|---|---:|---:|---|"]
    timeline = ["# Topic timeline", "Compare answers from distinct sessions with known dates. "
                "Undated sessions still count toward frequency."]
    for s in sessions:
        if not s["cards"]:
            gaps.append(f"- [{_md(s['name'])}](../04-reviews/{s['id']}.md) · Check speaker labels.")
            continue
        answered = [c for c in s["cards"] if not unanswered(c)]
        if not answered:
            continue
        sizes = [len("".join(c["a"].split())) for c in answered]
        longest = answered[sizes.index(max(sizes))]
        expression.append(f"| {_md(s['name'])} | {len(sizes)} | {median(sizes):g} | "
                          f"{max(sizes)} · {_link(s, longest['t'], longest)} |")
    rank = sorted(groups, key=lambda k: (-len({s["id"] for s, _ in groups[k]}),
                                         -len(groups[k]), k.casefold()))
    for key in rank:
        topic, pairs = _md(key), groups[key]
        count = len({s["id"] for s, c in pairs})
        frequency.append(f"| {topic} | {count} | {len(pairs)} | {_source(*pairs[0])} |")
        notes = [f"- {_source(s, c)} · {_md(c['note'])}" for s, c in pairs if c["note"]]
        if notes:
            gaps += [f"\n## {topic}\n", *notes]
        dated = [(s, c) for s, c in pairs if s["date"] and not unanswered(c)]
        if len({s["id"] for s, _ in dated}) > 1:
            timeline.append(f"## {topic}")
            for s, c in dated:
                timeline.append(f"**{s['date']}** · {_source(s, c)}\n\n{_md(c['a'])}")
    if len(gaps) == 2:
        gaps.append("No practice notes yet. Add a note to a reviewed card.")
    if len(timeline) == 2:
        timeline.append("Use the same topic in at least two dated sessions to see the answers here.")
    for name, rows in (("frequency", frequency), ("expression", expression)):
        _write(out / f"{name}.md", "\n\n".join(rows[:2]) + "\n\n" + "\n".join(rows[2:]))
    _write(out / "gaps.md", "\n".join(gaps))
    _write(out / "timeline.md", "\n\n".join(timeline))


def _category_title(key, history):
    return _md(history.get("categoryTitles", {}).get(key) or f"{key.title()} · {_CATEGORIES_ZH[key]}")


def _ordered(groups, order):
    """Keep indexed chapters first, then any new ones in first-seen order."""
    return {**{name: groups[name] for name in order if name in groups}, **groups}


def _question_bank(key, pairs, history=None):
    """Keep one chapter shortcut per topic and both source links per card."""
    history = history or {}
    content = ["# " + _category_title(key, history)]
    description = history.get("categoryDescriptions", {}).get(key)
    if description:
        content.append(_md(description))
    checklist = any(entry["name"] == "复练清单.md" for entry in history.get("catalog", []))
    practice = ("[Curated checklist · 人工复练清单](../legacy-original/复练清单.md)" if checklist
                else "[Practice · 开始复练](../index.html#practice)")
    content.append("[Home · 首页](../index.html#home) · [Topic frequency · 高频问题](../index.html#report0) · "
                   + practice)
    chapters = defaultdict(list)
    for s, card in pairs:
        chapters[card["topic"]].append((s, card))
    chapters = _ordered(chapters, history.get("groupsByCode", {}).values())
    if not chapters:
        content.append("No cards in this category yet. · 本分类暂无题卡。")
    else:
        links = ["| Topic · 方向 | Cards · 问答 | First example · 首条回听 |", "|---|---:|---|"]
        for topic, rows in chapters.items():
            s, card = rows[0]
            links.append(f"| {_md(topic)} | {len(rows)} | {_link(s, card['t'], card)} |")
        content.append("## Topics · 方向\n\n" + "\n".join(links))
        for topic, rows in chapters.items():
            content.append("## " + _md(topic))
            content.extend(_card(s, card) for s, card in rows)
    return "\n\n".join(content)


def _coverage(title, groups):
    rows = [f"| {title} | Sessions · 覆盖场次 | Q&A · 问答 |", "|---|---:|---:|"]
    for name, pairs in groups.items():
        count = len({s["id"] for s, _ in pairs})
        rows.append(f"| {_md(name)} | {count} | {len(pairs)} |")
    return "\n".join(rows)


def _reports_index(history):
    sections = []
    if history.get("reports"):
        original = []
        for i, (key, report) in enumerate(zip(_REPORT_KEYS, history["reports"])):
            link = (f"- [{_md(report['title'])}](06-analysis/original/{key}.md) · "
                    f"[Reader · 网页阅读](index.html#report{i})")
            if report.get("description"):
                link += " · " + _md(report["description"])
            original.append(link)
        sections.extend(["## Original reports · 历史报告", "\n".join(original)])
    titles = ("Recurring questions · 高频问题", "Practice priorities · 优先复练",
              "Answer rehearsal · 表达与改写", "Topic timeline · 同题成长轨迹")
    sections.extend(["## Current analysis · 当前分析", " · ".join(
        f"[{title}](06-analysis/{key}.md)" for key, title in zip(_REPORT_KEYS, titles))])
    return sections


def directory_files(root: Path, sessions: list, history=None) -> dict[str, str]:
    """Regenerate offline indexes from the current sessions, including additions."""
    history = history or {}
    pages = history.get("pages", [])
    search = "面试检索与回听.html" if "面试检索与回听.html" in pages else "index.html#bank"
    board = "面试复练概览.html" if "面试复练概览.html" in pages else "index.html#overview"
    home = "我的面试档案.html" if "我的面试档案.html" in pages else "index.html#home"
    reader = (f"[Reader · 网页档案]({home}) · [Search · 检索与回听]({search}) · "
              f"[Review board · 复练概览]({board})")
    index = "[Index · 面试知识库](面试知识库.md)"
    if home != "index.html#home":
        reader = "[Home · 新版首页](index.html#home) · " + reader
    seconds = sum(s.get("duration") or 0 for s in sessions)
    totals = (f"Sessions · {len(sessions)} 场面试 · Known duration · 已知时长 {_time(seconds) if seconds else '—'}"
              f" · Q&A · {sum(len(s['cards']) for s in sessions)} 组问答")
    overview = ["# Interview Atlas · 我的面试档案", reader + " · " + index, totals]
    manual = history.get("checklist")
    auto = "自动复练清单" if manual is not None else "复练清单"
    practice = f"[Automatic checklist · 自动复练清单]({auto}.md)"
    if manual is not None:
        practice = "[Curated checklist · 人工复练清单](复练清单.md) · " + practice
    overview.append(practice)
    featured = history.get("featured") or {}
    if featured.get("links"):
        overview.extend(["## " + _md(featured["title"]), _md(featured["body"]), " · ".join(
            f"[{_md(item['label'])}](index.html#id={item['id']}&t={replay_seconds(item['t'])})"
            for item in featured["links"])])
    guide = ["# Interview index · 面试知识库", reader + " · [Markdown · 我的面试档案](我的面试档案.md)",
             "[All cards · 分类题库](分类题库.md) · "
             + practice + " · [Sessions · 场次清单](场次清单.csv)", totals]
    questions = ["# Questions by tag · 分类题库",
                 f"{index} · [Search · 检索与回听]({search}) · [Home · 首页](index.html#home)"]
    worksheet = ["# Automatic checklist · 自动复练清单", "[Practice · 开始复练](index.html#practice)"]
    tags, untagged = defaultdict(list), defaultdict(list)
    topics, banks = defaultdict(list), defaultdict(list)
    output = {}
    shortcuts = []
    csv_text = io.StringIO()
    writer = csv.writer(csv_text, lineterminator="\n")
    writer.writerow(["文件修改日", "场次", "时长", "转写段数", "问答组数", "原视频 MiB", "音频 MiB"])
    rows = ["| Date · 日期 | Session · 场次 | Duration · 时长 | Q&A · 问答 | Files · 材料 |",
            "|---|---|---:|---:|---|"]
    for s in sessions:
        uid, name = s["id"], _md(s["name"])
        day, duration = s.get("date") or "", _time(s.get("duration") or 0)
        size = s.get("size") or 0
        # Spreadsheet programs may evaluate a session label as a formula.
        label = " ".join(s["name"].split())
        if label.startswith(("=", "+", "-", "@")):
            label = "'" + label
        audio = root / s["audio"] if s.get("audio") else None
        audio_size = audio.stat().st_size if audio and audio.is_file() else 0
        writer.writerow([day, label, duration, len(s["segments"]), len(s["cards"]),
                         f"{size / 1048576:.2f}", f"{audio_size / 1048576:.2f}"])
        links = [f"[Review · 复盘](04-reviews/{uid}.md)", f"[Read · 对照文字](index.html#id={uid}&t=0)"]
        for field, title in (("audio", "Audio · 音频"), ("plain", "TXT"), ("transcript", "Transcript · 转写")):
            if s.get(field):
                links.append(f"[{title}]({s[field]})")
        if s.get("video"):
            # Use only the previously resolved local URI. Never execute or copy an old shortcut.
            video = s["video"]
            if video.startswith("file:///") and not any(c in video for c in "\r\n"):
                links.append(f"[Video · 录屏]({video})")
                output[f"01-sources/recordings/{uid}.url"] = "[InternetShortcut]\nURL=" + video
                shortcuts.append(f"- [{name}]({uid}.url) · [Video · 录屏]({video})")
        rows.append(f"| {day} | [{name}](index.html#id={uid}) | {duration} | {len(s['cards'])} | "
                    + " · ".join(links) + " |")
        for card in s["cards"]:
            if card.get("tag"):
                tags[card["tag"]].append((s, card))
            else:
                untagged[card["category"]].append((s, card))
            topics[card["topic"]].append((s, card))
            banks[card["category"]].append((s, card))
    tags = _ordered(tags, history.get("tagOrder", []))
    topics = _ordered(topics, history.get("groupsByCode", {}).values())
    reports = _reports_index(history)
    table = "\n".join(rows)
    overview.extend(["## 05 · Question bank · 分类题库",
                     "| Category · 专题 | Q&A · 问答 | Sessions · 覆盖场次 | Focus · 练习重点 |\n"
                     "|---|---:|---:|---|"])
    for key in CATEGORIES:
        pairs = banks[key]
        desc = history.get("categoryFocus", {}).get(key) or history.get("categoryDescriptions", {}).get(key, "")
        overview[-1] += (f"\n| [{_category_title(key, history)}](05-question-bank/{key}.md) | {len(pairs)} | "
                         f"{len({s['id'] for s, _ in pairs})} | {_md(desc)} |")
    sources = ["[01 Sources · 原始清单](01-sources/manifest.json)"]
    if history.get("sourceGuide"):
        sources.append(f"[01 Original guide · 原始说明](legacy-original/{quote(history['sourceGuide'])})")
    if shortcuts or history.get("shortcutFolders"):
        sources.append("[01 Recordings · 录屏说明](01-sources/recordings/README.md)")
    sources.extend(["[02 Audio · 音频](02-audio/)", "[03 Transcripts · 文字转写](03-transcripts/)",
                    "[04 Reviews · 单场复盘](04-reviews/)"])
    overview.extend([*reports, "## Materials · 场次资料", " · ".join(sources), table])
    guide.extend([*reports, "## Sessions · 面试场次", table])
    if tags:
        guide.extend(["## Original tags · 原始标签", _coverage("Tag · 原始标签", tags)])
    guide.extend(["## Topics · 细分方向", _coverage("Topic · 主题", topics)])
    for topic, pairs in topics.items():
        s, card = min(pairs, key=lambda pair: (pair[1].get("mastery") != "practice",
                                               not pair[1].get("note")))
        cue = _link(s, card["t"], card).replace("](../", "](")
        prompt = _md(card.get("note") or card["q"])
        worksheet.append(f"- [ ] **{_md(topic)}** · {cue} · {prompt}")
    for tag, pairs in tags.items():
        questions.append(f"## {_md(tag)} · {len(pairs)}")
        questions.extend(_card(s, c).replace("](../", "](") for s, c in pairs)
    for key, pairs in untagged.items():
        questions.append(f"## {_category_title(key, history)} · {len(pairs)}")
        questions.extend(_card(s, c).replace("](../", "](") for s, c in pairs)
    for key, lines in (("我的面试档案", overview), ("面试知识库", guide),
                       ("分类题库", questions), (auto, worksheet)):
        output[key + ".md"] = "\n\n".join(lines)
    if manual is not None:
        output["复练清单.md"] = (manual.rstrip() + "\n\n---\n\n"
                             "[Original · 人工原稿](legacy-original/复练清单.md) · "
                             "[Automatic checklist · 自动复练清单](自动复练清单.md)")
    folders = history.get("shortcutFolders", [])
    for i, folder in enumerate(folders, 1):
        relative = quote(folder) + "/" if folder != "." else ""
        shortcuts.append(f"- [Original shortcuts · 旧版快捷方式 {i}](../../legacy-original/{relative})")
    if shortcuts:
        output["01-sources/recordings/README.md"] = (
            "# Original recordings · 原始录屏\n\n"
            "These shortcuts only reference local files. Keep the recordings in place.\n\n"
            "这些快捷方式指向本机文件。请保留录屏原件及其位置。\n\n" + "\n".join(shortcuts))
    output["场次清单.csv"] = "\ufeff" + csv_text.getvalue()
    return output


def _reader_template():
    template = Path(__file__).with_name("app.html").read_text(encoding="utf-8")
    extras = Path(__file__).with_name("board_extras.js").read_text(encoding="utf-8")
    template = template.replace("/*__BOARD_EXTRAS__*/", extras)
    for suffix in ("css", "js"):
        asset = Path(__file__).with_name("overview." + suffix).read_text(encoding="utf-8")
        template = template.replace("/*__BOARD_" + suffix.upper() + "__*/", asset)
    if template.count("__ATLAS_DATA__") != 1 or template.count("<!--STATIC_BOARD-->") != 1:
        raise RuntimeError("Reader template is missing or ambiguous.")
    return template.split("__ATLAS_DATA__")


def _reader_data(sessions, insights, history):
    data = [{k: v for k, v in s.items() if k not in {"source", "method"}} for s in sessions]
    return {"sessions": data, "insights": insights, "legacy": history}


def reader_html(sessions, insights, history):
    before, after = _reader_template()
    data = _reader_data(sessions, insights, history)
    payload = _json(data).replace("<", r"\u003c")
    board = static_board(data["sessions"], insights, history)
    return before.replace("<!--STATIC_BOARD-->", board) + payload + after


def library_html():
    """Keep even the no-script snapshot outside the replaceable reader."""
    before, after = _reader_template()
    before = before.replace("script-src 'unsafe-inline'", "script-src 'self' 'unsafe-inline'")
    fallback = '<a href="atlas-board.html">Review board · 复练概览</a>'
    return before.replace("<!--STATIC_BOARD-->", fallback) + after.replace(
        "</script>", "</script>\n" + LOADER, 1)


def alias_html(target, fallback=""):
    return ('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
            '<title>Interview Atlas</title><a href="index.html' + target + '">Interview Atlas</a>'
            '<noscript>' + fallback + '</noscript>'
            '<script>location.replace("index.html"+(location.hash||"' + target + '"))</script>')


def export(root: Path, sessions: list[dict], history=None, *, library=False):
    for directory in ("01-sources", "02-audio", "03-transcripts", "04-reviews",
                      "05-question-bank", "06-analysis"):
        (root / directory).mkdir(exist_ok=True)
    manifest, groups, banks = [], defaultdict(list), defaultdict(list)
    for s in sessions:
        for card in s["cards"]:
            if card.get("screenKind") and "legacyKey" not in card:
                kind = "AI Coding" if card["screenKind"] == "ai-coding" else "Algorithm · 算法题"
                card["tag"] = "OCR · " + kind
        bind_sources(s)
        enrich(s)
        uid = s["id"]
        name = _transcript(root / "03-transcripts", s)
        manifest.append({k: s.get(k) for k in ("id", "revision", "source", "method", "audio", "video",
                                                "size", "duration", "transcript", "plain")})
        header = [f"# {_md(s['name'])}", f"{s['date'] or 'Undated'} · {s['method']} · "
                  f"[Transcript](../03-transcripts/{name}) · {_link(s, 0)}", _md(s["summary"])]
        if s["audio"]:
            header.append(f"[Audio](../{s['audio']})")
        if s.get("video"):
            header.append(f"[Original video]({s['video']})")
        if s.get("reviewText"):
            header.extend(["## Original review", s["reviewText"], "## Current question bank"])
        else:
            s["reviewText"] = session_review(s)
            header.extend([s["reviewText"], "## Current question bank"])
        for c in s["cards"]:
            groups[c["topic"]].append((s, c))
            text = _card(s, c)
            header += [f"## {_md(c['topic'])} · {c['category']}", text]
            banks[c["category"]].append((s, c))
        if not s["cards"]:
            header.append("No cards yet. Review the transcript and add speaker labels or a sidecar.")
        _write(root / "04-reviews" / f"{uid}.md", "\n\n".join(header))
    _write(root / "01-sources" / "manifest.json", _json(manifest))
    for key in CATEGORIES:
        _write(root / "05-question-bank" / f"{key}.md", _question_bank(key, banks[key], history))
    _reports(root / "06-analysis", sessions, groups)
    insights = analyze(sessions)
    for report in insights["reports"]:
        path = root / "06-analysis" / (report["key"] + ".md")
        _write(path, path.read_text(encoding="utf-8") + "\n---\n\n" + report["text"])
    if history:
        originals = root / "06-analysis" / "original"
        originals.mkdir()
        for key, report in zip(_REPORT_KEYS, history["reports"]):
            _write(originals / f"{key}.md", report["text"].replace("](../index.html#", "](../../index.html#"))
    for name, body in directory_files(root, sessions, history).items():
        dest = root / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        _write(dest, body)
    if library:
        write_library(root, _reader_data(sessions, insights, history))
        _write(root / "index.html", library_html())
    else:
        _write(root / "index.html", reader_html(sessions, insights, history))
    if history:
        for page in history["pages"]:
            target = "#overview" if page == "面试复练概览.html" else (
                "#bank" if page == "面试检索与回听.html" else "#home")
            fallback = static_board(sessions, insights, history) if target == "#overview" else ""
            _write(root / page, alias_html(target, fallback))
        if history.get("overview"):
            _write(root / "transfer-notes.html",
                   Path(__file__).with_name("transfer.html").read_text(encoding="utf-8"))
