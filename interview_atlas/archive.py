"""Build an offline reader and editable files using relative links throughout."""

from __future__ import annotations

from collections import defaultdict
import html
import json
from pathlib import Path
import re
from statistics import median

from .review import CATEGORIES
from .analysis import analyze, enrich, session_review


def _write(path: Path, content: str):
    path.write_text(content.rstrip() + "\n", encoding="utf-8", newline="\n")


def _json(data) -> str:
    return json.dumps(data, ensure_ascii=False, allow_nan=False, indent=2)


def _md(value: str) -> str:
    # Remove Markdown syntax from user content, including embedded image links.
    clean = html.escape(" ".join(value.split()), quote=False)
    return re.sub(r"([\\\x60*_\[\]{}()#+.!|~$-])", r"\\\1", clean)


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
        suffix = f"&card={index}"
    label = _time(t) if t or s["segments"][0]["end"] else "Transcript"
    seconds = format(t, ".9f").rstrip("0").rstrip(".")
    return f"[{label}](../index.html#id={s['id']}&t={seconds}{suffix})"


def _source(s, c):
    return f"[{_md(s['name'])}](../04-reviews/{s['id']}.md) · {_link(s, c['t'], c)}"


def _card(s, c):
    lines = [f"### {_md(c['q'])}", _source(s, c), f"**Answer**  \n{_md(c['a'])}"]
    if c.get("mastery") and c["mastery"] != "unknown":
        lines.append("**Self-assessment** · " + c["mastery"])
    if c["note"]:
        lines.append(f"**Practice**  \n{_md(c['note'])}")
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
    review["cards"] = [{k: c[k] for k in ("t", "topic", "q", "a", "category", "note", "mastery") if k in c}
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
        sizes = [len("".join(c["a"].split())) for c in s["cards"]]
        longest = s["cards"][sizes.index(max(sizes))]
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
        dated = [(s, c) for s, c in pairs if s["date"]]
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


def _question_bank(key, pairs, history=None):
    """Keep one chapter shortcut per topic and both source links per card."""
    content = [f"# {key.title()}"]
    description = (history or {}).get("categoryDescriptions", {}).get(key)
    if description:
        content.append(_md(description))
    content.append("[Home](../index.html#home) · [Topic frequency](../index.html#report0) · "
                   "[Practice](../index.html#practice)")
    chapters = defaultdict(list)
    for s, card in pairs:
        chapters[card["topic"]].append((s, card))
    if not chapters:
        content.append("No cards in this category yet.")
    else:
        links = []
        for topic, rows in chapters.items():
            s, card = rows[0]
            links.append(f"- {_md(topic)} · {_link(s, card['t'], card)}")
        content.append("## Topics\n\n" + "\n".join(links))
        for topic, rows in chapters.items():
            content.append("## " + _md(topic))
            content.extend(_card(s, card) for s, card in rows)
    return "\n\n".join(content)


def export(root: Path, sessions: list[dict], history=None):
    for directory in ("01-sources", "02-audio", "03-transcripts", "04-reviews",
                      "05-question-bank", "06-analysis"):
        (root / directory).mkdir(exist_ok=True)
    manifest, groups, banks = [], defaultdict(list), defaultdict(list)
    for s in sessions:
        enrich(s)
        uid = s["id"]
        name = _transcript(root / "03-transcripts", s)
        manifest.append({k: s.get(k) for k in ("id", "source", "method", "audio", "video",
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
        for key, report in zip(("frequency", "gaps", "expression", "timeline"), history["reports"]):
            _write(originals / f"{key}.md", report["text"].replace("](../index.html#", "](../../index.html#"))
    template = Path(__file__).with_name("app.html").read_text(encoding="utf-8")
    for suffix in ("css", "js"):
        asset = Path(__file__).with_name("overview." + suffix).read_text(encoding="utf-8")
        template = template.replace("/*__BOARD_" + suffix.upper() + "__*/", asset)
    data = [{k: v for k, v in s.items() if k not in {"source", "method"}} for s in sessions]
    payload = _json({"sessions": data, "insights": insights, "legacy": history}).replace("<", r"\u003c")
    if template.count("__ATLAS_DATA__") != 1:
        raise RuntimeError("Reader template is missing or ambiguous.")
    _write(root / "index.html", template.replace("__ATLAS_DATA__", payload))
    if history:
        for page in history["pages"]:
            target = "#overview" if page == "面试复练概览.html" else (
                "#bank" if page == "面试检索与回听.html" else "#home")
            _write(root / page, '<!doctype html><meta charset="utf-8"><title>Interview Atlas</title>'
                   '<a href="index.html' + target + '">Interview Atlas</a>'
                   '<script>location.replace("index.html"+(location.hash||"' + target + '"))</script>')
        if history.get("overview"):
            _write(root / "transfer-notes.html",
                   Path(__file__).with_name("transfer.html").read_text(encoding="utf-8"))
