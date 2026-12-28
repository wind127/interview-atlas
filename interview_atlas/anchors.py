"""Stable transcript references shared by the offline reader and Markdown."""

from __future__ import annotations

from collections import Counter, defaultdict
from decimal import Decimal
import re


def _number(value):
    # Match Number.toString() in the reader for cue times, including tiny values.
    if 0 < value < 1e-6:
        return str(value).replace("e-0", "e-")
    return str(int(value)) if value == int(value) else format(Decimal(str(value)), "f")


def cue_ref(index, line):
    """Reuse the reader's compact line marker without putting transcript text in URLs."""
    code = 0x811C9DC5
    for ch in f"{_number(line['start'])}|{_number(line['end'])}|{line['text']}":
        code = ((code ^ ord(ch)) * 0x01000193) & 0xFFFFFFFF
    suffix = ""
    while code:
        code, digit = divmod(code, 36)
        suffix = "0123456789abcdefghijklmnopqrstuvwxyz"[digit] + suffix
    return f"{index}.{suffix or '0'}"


def valid_source(ref, t, segments):
    if not isinstance(ref, str) or not re.fullmatch(r"[0-9]{1,10}\.[0-9a-z]{1,7}", ref):
        return False
    i = int(ref.split(".")[0])
    return (i < len(segments) and segments[i]["start"] == t
            and ref == cue_ref(i, segments[i]))


def _normalize(value):
    value = re.sub(r"^(?:q|question|问|问题|interviewer|面试官)\s*[:：]\s*", "", value.strip(), flags=re.I)
    return re.sub(r"[\s.?,!。？！，:：]", "", value.lower())


def bind_sources(session):
    """Resolve ambiguous cues before any edits can change their question order."""
    rows = session["segments"]
    candidates = defaultdict(list)
    for index, line in enumerate(rows):
        candidates[line["start"]].append(index)
    occurrences = Counter()
    normalized = {}
    for card in session["cards"]:
        t, question = card["t"], card["q"]
        key = _normalize(question)
        nth = occurrences[t, key]
        occurrences[t, key] += 1
        group = candidates[t]
        if "sourceRef" in card or not group or (len(group) == 1 and (t or rows[group[0]]["end"])):
            continue

        if t not in normalized:
            normalized[t] = [(i, _normalize(rows[i]["text"])) for i in group]
        exact, partial = [], []
        for i, body in normalized[t]:
            if key and key in body:
                (exact if key == body else partial).append(i)
        hits = exact + partial
        if nth < len(hits):
            i = hits[nth]
            card["sourceRef"] = cue_ref(i, rows[i])


def source_suffix(card):
    return "&line=" + card["sourceRef"] if card.get("sourceRef") else ""
