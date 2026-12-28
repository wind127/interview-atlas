"""Build an offline reader and editable files using relative links throughout."""

from __future__ import annotations

from collections import defaultdict
import html
import json
from pathlib import Path
import re
from statistics import median

from .review import CATEGORIES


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
    return f"[{label}](../index.html#id={s['id']}&t={int(t)}{suffix})"


def _source(s, c):
    return f"[{_md(s['name'])}](../04-reviews/{s['id']}.md) · {_link(s, c['t'], c)}"


def _card(s, c):
    lines = [f"### {_md(c['q'])}", _source(s, c), f"**Answer**  \n{_md(c['a'])}"]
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
    _write(path, data)
    review = {k: s[k] for k in ("name", "date", "summary", "cards") if s[k]}
    review.setdefault("cards", [])
    # An empty automatic draft must not suppress future label parsing or model runs.
    kind = "review" if s["cards"] or s["method"] in {"sidecar", "edited"} else "draft"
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


def export(root: Path, sessions: list[dict]):
    for directory in ("01-sources", "02-audio", "03-transcripts", "04-reviews",
                      "05-question-bank", "06-analysis"):
        (root / directory).mkdir(exist_ok=True)
    manifest, groups, banks = [], defaultdict(list), defaultdict(list)
    for s in sessions:
        uid = s["id"]
        name = _transcript(root / "03-transcripts", s)
        manifest.append({k: s[k] for k in ("id", "source", "method", "audio")})
        header = [f"# {_md(s['name'])}", f"{s['date'] or 'Undated'} · {s['method']} · "
                  f"[Transcript](../03-transcripts/{name}) · {_link(s, 0)}", _md(s["summary"])]
        if s["audio"]:
            header.append(f"[Audio](../{s['audio']})")
        for c in s["cards"]:
            groups[c["topic"]].append((s, c))
            text = _card(s, c)
            header += [f"## {_md(c['topic'])} · {c['category']}", text]
            banks[c["category"]].append(f"## {_md(c['topic'])}\n\n{text}")
        if not s["cards"]:
            header.append("No cards yet. Review the transcript and add speaker labels or a sidecar.")
        _write(root / "04-reviews" / f"{uid}.md", "\n\n".join(header))
    _write(root / "01-sources" / "manifest.json", _json(manifest))
    for key in CATEGORIES:
        cards = banks.get(key, ["No cards in this category yet."])
        _write(root / "05-question-bank" / f"{key}.md", "\n\n".join([f"# {key.title()}", *cards]))
    _reports(root / "06-analysis", sessions, groups)
    template = Path(__file__).with_name("app.html").read_text(encoding="utf-8")
    data = [{k: v for k, v in s.items() if k not in {"source", "method"}} for s in sessions]
    payload = _json({"sessions": data}).replace("<", r"\u003c")
    if template.count("__ATLAS_DATA__") != 1:
        raise RuntimeError("Reader template is missing or ambiguous.")
    _write(root / "index.html", template.replace("__ATLAS_DATA__", payload))
