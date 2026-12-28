"""Import the six-folder Chinese interview archive without executing its HTML or JS."""

from __future__ import annotations

import html
import json
import math
import os
import re
import shutil
import stat
import sys
from datetime import date
from pathlib import Path
from urllib.parse import parse_qs, unquote

from .incremental import Store, _distinct, apply_edit, digest, file_hash
from .ingest import _STAMP, _seconds, read_transcript
from .sources import resolve_video
from .legacy_pages import BoardParser, References

CATEGORIES = dict(K="fundamentals", P="projects", A="coding", S="scenarios", H="behavioral")
SNAPSHOT = "legacy-original"
INDEX = "01-sources/legacy-files.json"
BLOCK = re.compile(
    r"""<script\b[^>]*\bid=["']knowledge["'][^>]*>(.*?)</script\s*>""", re.I | re.S)
_BRACKET = re.compile(r"\\[^\r\n]|[\[\]\r\n]")
_ESCAPE = re.compile(r"\\([!-/:-@[-`{-~])")


def _fail(text):
    raise ValueError("Legacy archive: " + text)


def _safe(path: Path):
    if path.is_symlink() or getattr(path.lstat(), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        _fail("linked paths and reparse points are not supported.")


def _file(root: Path, relative: str, suffix: str):
    # Treat both path separators the same regardless of the host OS.
    if not isinstance(relative, str) or ":" in relative or "\x00" in relative:
        _fail("invalid local path.")
    pieces = relative.replace("\\", "/").split("/")
    if any(not part or part.endswith((" ", ".")) for part in pieces):
        _fail("a path escapes the source folder.")
    target = root
    for part in pieces:
        target = target / part
        _safe(target)
    if target.suffix.lower() != suffix or not target.is_file():
        _fail("missing or incompatible source file.")
    return target


def _walk(root, copier=None):
    def fail(error):
        raise error

    records = []
    _safe(root)
    for here, dirs, files in os.walk(root, topdown=True, onerror=fail, followlinks=False):
        for name in dirs:
            entry = Path(here) / name
            _safe(entry)
            if copier:
                copier(entry, entry.relative_to(root).as_posix(), True)
        for name in files:
            entry = Path(here) / name
            _safe(entry)
            if not entry.is_file():
                _fail("special file in archive.")
            rel = entry.relative_to(root).as_posix()
            if copier:
                copier(entry, rel, False)
            records.append(dict(path=rel, size=entry.stat().st_size, sha256=file_hash(entry)))
    return sorted(records, key=lambda r: r["path"])


def verify(root: Path, source: Path | None = None):
    """Compare the complete private snapshot with its inventory and optionally the originals."""
    manifest = json.loads(_file(root, INDEX, ".json").read_text(encoding="utf-8"),
                          object_pairs_hook=_distinct)
    original = root / SNAPSHOT
    if not isinstance(manifest, list) or not manifest or not original.is_dir():
        _fail("incomplete backup inventory.")
    if _walk(original) != manifest:
        _fail("a preserved file was added, lost or changed.")
    if source and _walk(source) != manifest:
        _fail("the current original folder differs from the migration inventory.")
    return len(manifest)


def _transcript_matches(path, segments):
    """Compare the available cue text and times, allowing for legacy precision."""
    def near(a, b):
        return math.isclose(a, b, rel_tol=0, abs_tol=0.0005)

    def clock_matches(clock, seconds):
        # The old TXT writer truncates both endpoints to whole seconds.
        value = _seconds(clock)
        return near(value, seconds) if "." in clock or "," in clock else value == int(seconds)

    if path.suffix.lower() == ".txt":
        lines = [line.strip() for line in path.read_text(encoding="utf-8-sig").splitlines()
                 if line.strip()]
        if len(lines) != len(segments):
            return False
        for line, cue in zip(lines, segments):
            stamp = _STAMP.fullmatch(line)
            if stamp:
                if not (clock_matches(stamp[1], cue["start"]) and clock_matches(stamp[2], cue["end"])):
                    return False
                line = stamp[3]
            if line.split() != cue["text"].split():
                return False
        return True
    rows = read_transcript(path)
    return len(rows) == len(segments) and all(
        near(a["start"], b["start"]) and near(a["end"], b["end"])
        and a["text"].split() == b["text"].split() for a, b in zip(rows, segments))


def _transcript_checks(root, sessions):
    # Differences can be intentional. Never overwrite an attachment or discard
    # a manual edit merely because the independent transcripts disagree.
    checks = {}
    for session in sessions:
        if session.get("legacyId") is None:
            continue
        result = checks[session["id"]] = {}
        for kind, field in (("txt", "plain"), ("srt", "transcript")):
            try:
                path = _file(root, session[field], "." + kind)
                matched = _transcript_matches(path, session["segments"])
                result[kind] = "matched" if matched else "different"
            except (OSError, ValueError, OverflowError):
                result[kind] = "unreadable"
    return checks


def _report_checks(indexes, checks):
    print("Legacy question indexes at migration: " +
          ("matched." if indexes == "matched" else "not recorded."))
    if not checks:
        print("Warning: reader transcript checks unavailable.", file=sys.stderr)
        return
    for kind in ("txt", "srt"):
        values = [result[kind] for result in checks.values()]
        print(f"Reader vs {kind.upper()}: {values.count('matched')} matched, "
              f"{values.count('different')} different, {values.count('unreadable')} unreadable.")
    if any(status != "matched" for result in checks.values() for status in result.values()):
        print("Warning: review the transcript attachments. The reader uses library.js cues. "
              "Original file verification is separate.", file=sys.stderr)


def check_reader(root):
    """Recheck the current reader's attachments independently of the backup."""
    try:
        page = _file(root, "index.html", ".html").read_text(encoding="utf-8")
        marker = '<script type="application/json" id="atlas">'
        raw = page.split(marker, 1)[1].split("</script>", 1)[0]
        data = json.loads(raw, object_pairs_hook=_distinct)
        checks = _transcript_checks(root, data["sessions"])
        indexes = data["legacy"].get("indexes")
    except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError, OverflowError):
        indexes, checks = None, {}
    _report_checks(indexes, checks)


def _snapshot(source: Path, out: Path):
    backup = out / SNAPSHOT
    backup.mkdir(mode=0o700)
    copies = {}

    def copy(entry, rel, directory):
        target = backup / rel
        if directory:
            target.mkdir()
            return
        st = entry.stat()
        identity = st.st_dev, st.st_ino
        # Preserve duplicated hard links inside the snapshot only. Never link
        # a writable destination to anything in the user's original directory.
        if st.st_ino and identity in copies:
            try:
                os.link(copies[identity], target)
                return
            except OSError:
                pass
        shutil.copy2(entry, target)
        copies[identity] = target

    inventory = _walk(source, copy)
    (out / INDEX).write_text(json.dumps(inventory, ensure_ascii=False, indent=2), encoding="utf-8")
    return verify(out)


def _load(root: Path, entry: str):
    page = _file(root, entry, ".html").read_text(encoding="utf-8-sig")
    blocks = BLOCK.findall(page)
    if len(blocks) != 1:
        _fail("expected one embedded knowledge data block.")
    data = json.loads(blocks[0], object_pairs_hook=_distinct)
    js = _file(root, "library.js", ".js").read_text(encoding="utf-8-sig")
    assignment = re.fullmatch(r"\s*window\.LIBRARY\s*=\s*(\{.*\})\s*;?\s*", js, re.S)
    if not assignment:
        _fail("expected a JSON assignment in library.js.")
    library = json.loads(assignment[1], object_pairs_hook=_distinct)
    return data, library["items"], page


def session_ids(source, entry):
    """Read the planned legacy IDs without doing any media work."""
    try:
        _, items, _ = _load(source, entry)
        return {digest(["legacy", item["id"]])[:12] for item in items}
    except (KeyError, TypeError, IndexError) as error:
        raise ValueError("Invalid legacy session list.") from error


_LINK_TITLE = re.compile(
    r"""[ \t]*(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|\([^()\r\n]*\))?[ \t]*\)""")


def _destinations(text):
    """Scan one-line inline links. Balance nested labels before parsing the path."""
    pos = 0
    openings = []
    while match := _BRACKET.search(text, pos):
        pos = match.end()
        if match[0] == "[":
            openings.append(match.start())
            continue
        if match[0] in "\r\n":
            openings.clear()
        if match[0] != "]" or not openings:
            continue
        start = openings.pop()
        if not text.startswith("(", pos):
            continue
        # A link may have nested brackets, but cannot contain another link.
        openings.clear()
        label = _ESCAPE.sub(r"\1", text[start + 1:match.start()])
        pos += 1
        depth, target = 1, []
        # An angle-delimited path may contain unmatched parentheses. A
        # Markdown link title is metadata and is never part of its path.
        angle = text[pos:pos+1] == "<"
        while pos < len(text) and text[pos] not in "\r\n":
            char = text[pos]
            pos += 1
            if char == "\\" and pos < len(text) and text[pos] in r"\()[]<>":
                char = text[pos]
                pos += 1
            elif angle:
                if char == ">":
                    angle = False
            elif depth == 1 and char in " \t" and target:
                title = _LINK_TITLE.match(text, pos - 1)
                if title:
                    depth = 0
                    pos = title.end()
                    break
                while pos < len(text) and text[pos] in " \t":
                    target.append(char)
                    char = text[pos]
                    pos += 1
            elif char == "(":
                depth += 1
            elif char == ")":
                depth -= 1
                if not depth:
                    break
            target.append(char)
        value = "".join(target)
        if value.startswith("<") and value.endswith(">"):
            value = value[1:-1]
        yield start, pos, label, None if depth or not label.strip() else html.unescape(value)


def _links(text, ids, stats, relative=''):
    def inert(raw):
        # Preserve readable Markdown while neutralizing HTML, image and reference links.
        return (html.escape(raw, quote=False).replace("[", "&#91;")
                .replace("]", "&#93;").replace("!", "&#33;"))

    def replace(label, target):
        # A single normalized representation works both in the reader and
        # in downloaded Markdown, including labels inside table cells.
        label = inert(html.unescape(label)).replace("|", "&#124;").replace("\\", "&#92;")
        fragment = target.partition("#")[2]
        values = parse_qs(fragment)
        if "id" not in values:
            refs = stats.get("_refs")
            url = refs.add(target, relative) if refs else None
            if url:
                stats["resources"] = stats.get("resources", 0) + 1
                return f"[{label}]({url})"
            stats["inert"] = stats.get("inert", 0) + 1
            return label
        old = values["id"][0]
        if old not in ids:
            _fail("unknown session in a replay link.")
        if "t" not in values:
            stats["sessionLinks"] = stats.get("sessionLinks", 0) + 1
            return f"[{label}](../index.html#id={ids[old]})"
        second = values["t"][0]
        if not re.fullmatch(r"\d+(?:\.\d+)?", second):
            _fail("invalid replay time.")
        if "t" in values:
            stats["timestamps"] += 1
        if not math.isfinite(float(second)):
            _fail("invalid replay time.")
        return f"[{label}](../index.html#id={ids[old]}&t={second})"
    parts, start = [], 0
    for begin, end, label, target in _destinations(text):
        parts.append(inert(text[start:begin]))
        if target is None:
            stats["inert"] = stats.get("inert", 0) + 1
            parts.append(inert(text[begin:end]))
        else:
            parts.append(replace(label, target))
        start = end
    content = "".join(parts) + inert(text[start:])
    # Restore Markdown block quotes only at a line boundary. HTML stays escaped.
    return re.sub(r"(?m)^&gt;(?=\s|$)", ">", content)


def _feature(page, ids):
    # Some archives render their home recommendation from static JS string
    # literals. Recognize that small pattern only, never evaluate source code.
    block = re.search(r'<section class="feature".*?</section>', page, re.S)
    if not block:
        return None
    title = re.search(r"<h2>([^<]+)</h2>", block[0])
    body = re.search(r"<p>([^<]+)</p>", block[0])
    found = re.findall(r"""listen\(['"]([\w-]+)['"],\s*(\d+(?:\.\d+)?),\s*['"]([^'"]+)['"]\)""", block[0])
    if not title or not body:
        return None
    links = [dict(id=ids[i], t=float(t) if "." in t else int(t), label=html.unescape(label))
             for i, t, label in found if i in ids and math.isfinite(float(t))]
    return dict(title=html.unescape(title[1]), body=html.unescape(body[1]), links=links)


def _doc(root, data, key, ids, stats):
    title, _, relative = data["docs"][key]
    path = _file(root, relative, ".md")
    return dict(title=title, text=_links(path.read_text(encoding="utf-8-sig"), ids, stats, relative))


def _shortcut_folders(snapshot):
    # Link to the containing directories, never execute an imported shortcut.
    return sorted({item.parent.relative_to(snapshot).as_posix() for item in snapshot.rglob("*")
                   if item.suffix.lower() == ".lnk" and item.is_file()})


def _worksheet(root, ids, refs, counters=None):
    filename = "复练清单.md"
    if not (root / filename).is_file():
        return None
    raw = _file(root, filename, ".md").read_text(encoding="utf-8-sig")
    # This document lives at the archive root, one level above the reports.
    stats = {"timestamps": 0, "_refs": refs}
    mapped = _links(raw, ids, stats, filename)
    if counters is not None:
        counters["inert"] += stats.get("inert", 0)
    return mapped.replace("](../index.html#", "](index.html#")


def _board(root, ids, refs, counters=None):
    filename = "面试复练概览.html"
    if not (root / filename).is_file():
        return None
    stats = {"timestamps": 0, "_refs": refs}

    def link(label, target):
        if not label or not target or any(x in target for x in "\r\n"):
            return label
        target = target.replace("(", "%28").replace(")", "%29")
        return _links(f"[{label}]({target})", ids, stats, filename)

    parser = BoardParser(link)
    parser.feed(_file(root, filename, ".html").read_text(encoding="utf-8-sig"))
    parser.close()
    if counters is not None:
        counters["inert"] += stats.get("inert", 0)
    return parser.board()


def _directory_metadata(source, data):
    """Keep the original editorial order, independent of interview dates."""
    items = {CATEGORIES[code]: row for code, row in data.get("cats", {}).items()
             if code in CATEGORIES and isinstance(row, list)}

    def field(index):
        return {key: row[index] for key, row in items.items()
                if len(row) > index and isinstance(row[index], str)}

    def read(name):
        if not (source / name).is_file():
            return ""
        return _file(source, name, ".md").read_text(encoding="utf-8-sig")

    tags = {row.get("tag") for row in data["rows"] if row.get("tag")}
    labels = re.findall(r"^##[ \t]+(.+)$", read("分类题库.md"), re.M)
    labels += re.findall(r"^\|([^|]+)\|[ \t]*\d+[ \t]*\|[ \t]*\d+[ \t]*\|[ \t]*$",
                         read("面试知识库.md"), re.M)
    order = list(dict.fromkeys(label.strip() for label in labels if label.strip() in tags))
    guide = None
    for _, _, _, target in _destinations(read("我的面试档案.md")):
        if not target:
            continue
        rel = unquote(target).removeprefix("./").replace("\\", "/")
        if rel.startswith("01-") and Path(rel).suffix.lower() in (".md", ".txt"):
            try:
                _file(source, rel, Path(rel).suffix.lower())
            except (ValueError, OSError):
                continue
            guide = rel
            break
    return dict(categoryTitles=field(0), categoryFocus=field(1), categoryDescriptions=field(2),
                tagOrder=order, sourceGuide=guide)


def _cards(data, item, review):
    rows = [row for row in data["rows"] if row["i"] == item["id"]]
    if len(rows) != len(item["cards"]) or len(rows) != review["count"]:
        _fail("question counts differ between the two indexes.")
    result = []
    for row, original in zip(rows, item["cards"]):
        fields = ("t", "q", "a", "note", "tag")
        if any(original[k] != row[k] for k in fields):
            _fail("conflicting answers in the question bank and library.js.")
        if not math.isfinite(row["t"]) or not 0 <= row["t"] <= item["duration"]:
            _fail("card timestamp out of range.")
        group = data["groups"][row["g"]]
        card = {k: row[k] for k in fields}
        card.update(topic=group, group=group, category=CATEGORIES[row["cat"]],
                    legacyKey=str(row["k"]))
        result.append(card)
    return result


def _legacy_edit(s, edit):
    """Validate edits with the normal schema, preserving original card provenance."""
    if not isinstance(edit["cards"], list):
        _fail("edited cards must be a list.")
    originals = {c["legacyKey"]: c for c in s["cards"]}
    clean, keys = [], []
    for card in edit["cards"]:
        if not isinstance(card, dict):
            _fail("invalid edited card.")
        card = dict(card)
        key = card.pop("legacyKey", None)
        if key is not None and (not isinstance(key, str) or key not in originals or key in keys):
            _fail("invalid or duplicate original card identifier.")
        keys.append(key)
        clean.append(card)
    apply_edit(s, dict(edit, cards=clean))
    ordered = sorted(range(len(clean)), key=lambda i: clean[i]["t"])
    for index, card in zip(ordered, s["cards"]):
        if keys[index] is not None:
            old = originals[keys[index]]
            card.update({k: old[k] for k in ("legacyKey", "group", "tag")})


def _session(item, review, root, out, data, ids, stats):
    old_id = item["id"]
    uid = ids[old_id]
    if item["name"] != review["n"] or not isinstance(item["summary"], str):
        _fail("inconsistent session metadata.")
    if date.fromisoformat(item["date"]).isoformat() != item["date"]:
        _fail("expected ISO interview dates.")
    duration = float(item["duration"])
    if not math.isfinite(duration) or duration <= 0:
        _fail("invalid media duration.")
    segments = []
    for start, end, text in item["segments"]:
        if not (0 <= start <= end and math.isfinite(end) and isinstance(text, str)):
            _fail("invalid transcript cue.")
        segments.append(dict(start=start, end=end, text=text))
    if not segments:
        _fail("empty transcript.")
    cards = _cards(data, item, review)
    audio = _file(root, item["audio"], ".flac")
    relative = f"02-audio/{uid}.flac"
    shutil.copyfile(audio, out / relative)
    audio_hash = file_hash(audio)
    if file_hash(out / relative) != audio_hash:
        _fail("audio copy failed verification.")
    plain = f"01-sources/plain/{uid}.txt"
    sub = f"03-transcripts/{uid}.srt"
    for key, dest in (("txt", plain), ("srt", sub)):
        src = _file(root, item[key], "." + key)
        (out / dest).parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(src, out / dest)
        if file_hash(out / dest) != file_hash(src):
            _fail("transcript copy failed verification.")
    video = resolve_video(review["src"], root)
    if not video:
        stats["unavailableVideos"] += 1
    notes = _doc(root, data, "review" + old_id, ids, stats)
    return dict(id=uid, name=item["name"], date=item["date"], duration=duration,
                summary=item["summary"], source=item["name"], legacyId=old_id,
                video=video.as_uri() if video else None, size=video.stat().st_size if video else 0,
                audio=relative, plain=plain, transcript=sub, reviewText=notes["text"],
                segments=segments, cards=cards, edited=False, method="legacy",
                revision=digest([uid, item["name"], item["date"], item["summary"],
                                 segments, audio_hash, cards]))


def migrate(source, entry, out, edits, previous, counts, screen=None):
    try:
        data, items, page = _load(source, entry)
        ids = {item["id"]: digest(["legacy", item["id"]])[:12] for item in items}
        reviews = {r["id"]: r for r in data["reviews"]}
        if (not ids or len(ids) != len(items) or len(reviews) != len(data["reviews"])
                or ids.keys() != reviews.keys() or len(set(ids.values())) != len(ids)):
            _fail("missing, duplicate or inconsistent session identifiers.")
        if len(data["reports"]) != 4:
            _fail("the legacy format requires four reports.")
        refs = References(source, data, items, ids, _file)
        stats = dict(timestamps=0, unavailableVideos=0, sessionLinks=0, resources=0, inert=0, _refs=refs)
        reports = [_doc(source, data, f"report{i}", ids, stats) for i in range(4)]
        for report, description in zip(reports, data.get("desc", [])):
            if isinstance(description, str):
                report["description"] = description
        store = Store(out, create=True)
        sessions = [_session(item, reviews[item["id"]], source, out, data, ids, stats)
                    for item in items]
        if (sum(len(s["cards"]) for s in sessions) != len(data["rows"])
                or len(set(str(r["k"]) for r in data["rows"])) != len(data["rows"])):
            _fail("unassigned or duplicate question identifiers.")
        for s in sessions:
            uid = s["id"]
            old = previous.load(uid) if previous else {}
            if uid in edits:
                _legacy_edit(s, edits[uid])
                counts["applied"] += 1
            elif old.get("method") == "edited":
                if old["revision"] != s["revision"]:
                    _fail("legacy sources changed since manual edits. Check the prior archive.")
                _legacy_edit(s, dict(old["review"], revision=old["revision"]))
                counts["reviews"] += 1
            metadata = screen.merge(s, old, edits.get(uid)) if screen else {}
            review = {"summary": s["summary"], "cards": [
                {k: v for k, v in c.items() if k not in ("group", "tag")} for c in s["cards"]]}
            store.save(dict(id=uid, revision=s["revision"], method=s["method"], review_key="legacy",
                            segments=s["segments"], review=review, **metadata))
        stats.pop("_refs")
        board = _board(source, ids, refs, stats)
        checklist = _worksheet(source, ids, refs, stats)
        if board:
            stats["panels"] = len(board["panels"])
        catalog = []
        for path in sorted(source.iterdir()):
            if path.suffix.lower() in {".md", ".csv"} and path.is_file():
                url = refs.add(path.name, "index.html")
                if url:
                    catalog.append(dict(name=path.name, ref=url.split("=")[-1]))
        stats.update(sessions=len(items), cards=len(data["rows"]),
                     segments=sum(len(s["segments"]) for s in sessions),
                     reports=len(reports), groups=len(data["groups"]),
                     indexes="matched", transcriptChecks=_transcript_checks(out, sessions))
        stats["files"] = _snapshot(source, out)
        stats["pages"] = [name for name in ("我的面试档案.html", "面试检索与回听.html", "面试复练概览.html")
                          if (out / SNAPSHOT / name).is_file()]
        (out / "01-sources" / "migration.json").write_text(
            json.dumps(stats, indent=2), encoding="utf-8")
        print(f"Verified {stats['files']} original files against the backup inventory.")
        _report_checks(stats["indexes"], stats["transcriptChecks"])
        print(f"Imported {stats['segments']} transcript cues, {stats['timestamps']} replay links. "
              f"Inert links: {stats['inert']}. Unavailable videos: {stats['unavailableVideos']}.")
        return sessions, {**stats, "reports": reports, "featured": _feature(page, ids),
                          **_directory_metadata(source, data), "checklist": checklist,
                          "groupsByCode": data["groups"], "overview": board,
                          "refs": refs.targets, "catalog": catalog,
                          "shortcutFolders": _shortcut_folders(out / SNAPSHOT)}
    except (KeyError, TypeError, IndexError, AttributeError, OverflowError) as error:
        raise ValueError("Incomplete or incompatible legacy archive.") from error
