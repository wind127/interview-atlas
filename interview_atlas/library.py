"""Read a local data assignment as JSON and update only the offline reader."""

from __future__ import annotations

from contextlib import ExitStack
import json
import os
from pathlib import Path
import re
import stat
import tempfile
from uuid import uuid4

from .incremental import _distinct, read_checkpoint
from .static_board import static_board

LOADER = '<script src="data/library.js" id="master-loader"></script>'
_MARKER = '<script type="application/json" id="atlas">'
_PREFIX = "globalThis.atlasDataText="


def library_script(payload: dict) -> str:
    """Match the browser's JSON string wrapper and LF terminator on every OS."""
    text = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    return _PREFIX + json.dumps(text, ensure_ascii=False).replace("<", r"\u003c") + ";\n"


def _check(path: Path, *, directory=False):
    info = path.lstat()
    linked = getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    expected = stat.S_ISDIR if directory else stat.S_ISREG
    if linked or not expected(info.st_mode):
        raise ValueError("Use a regular archive without links or special files.")


def _directory(path: Path):
    path.mkdir(mode=0o700, exist_ok=True)
    _check(path, directory=True)


def _invalid_number(_):
    raise ValueError("Invalid number in the library.")


def _payload(text: str) -> dict:
    data = json.loads(text, object_pairs_hook=_distinct, parse_constant=_invalid_number)
    if not isinstance(data, dict) or not isinstance(data.get("sessions"), list) or not data["sessions"]:
        raise ValueError("Expected Interview Atlas sessions.")
    ids = set()
    for s in data["sessions"]:
        if (not isinstance(s, dict) or not isinstance(s.get("id"), str)
                or not re.fullmatch(r"[a-f0-9]{12}", s["id"]) or s["id"] in ids
                or not isinstance(s.get("name"), str)
                or not isinstance(s.get("segments"), list) or not isinstance(s.get("cards"), list)
                or not all(isinstance(row, dict) for rows in (s["segments"], s["cards"]) for row in rows)):
            raise ValueError("Invalid or duplicate session in the library.")
        ids.add(s["id"])
    return data


def _check_inventory(root: Path, payload: dict):
    """An accidentally swapped data file must not redirect reviews to other sessions."""
    folder = root / "01-sources"
    if not os.path.lexists(folder):
        return
    _check(folder, directory=True)
    manifest = folder / "manifest.json"
    if not os.path.lexists(manifest):
        return
    _check(manifest)
    rows = json.loads(manifest.read_text(encoding="utf-8-sig"), object_pairs_hook=_distinct)
    revisions = {s["id"]: s.get("revision") for s in payload["sessions"]}
    if (not isinstance(rows, list) or len(rows) != len(revisions)
            or not all(isinstance(row, dict) and isinstance(row.get("id"), str) for row in rows)
            or {row["id"] for row in rows} != revisions.keys()):
        raise ValueError("The library does not match this archive's session inventory.")

    # IDs follow input names. Two different recordings may share the same stem.
    # Older manifests omitted revisions, but their checkpoints can confirm them.
    versioned = any("revision" in row for row in rows)
    state = folder / "state"
    if not versioned:
        if not os.path.lexists(state):
            return
        _check(state, directory=True)
    for row in rows:
        uid = row["id"]
        if versioned:
            expected = row.get("revision")
        else:
            path = state / f"{uid}.json"
            if not os.path.lexists(path):
                continue
            _check(path)
            expected = read_checkpoint(path, uid).get("revision")
        if (not isinstance(expected, str) or not re.fullmatch("[a-f0-9]{64}", expected)
                or revisions[uid] != expected):
            raise ValueError(f"Stale edit or mismatched source revision for {uid}. "
                             "Restore the matching reader and library from the same archive.")


def load_library(root: Path) -> dict:
    """Decode only a single string assignment. Never import or execute a script."""
    _check(root, directory=True)
    _check(root / "data", directory=True)
    path = root / "data/library.js"
    _check(path)
    source = path.read_bytes().decode("utf-8")
    if not source.startswith(_PREFIX) or not source.endswith(";\n"):
        raise ValueError("Unrecognized data/library.js format.")
    text = json.loads(source[len(_PREFIX):-2])
    if not isinstance(text, str):
        raise ValueError("Expected a JSON string in data/library.js.")
    payload = _payload(text)
    _check_inventory(root, payload)
    return payload


def _embedded(page: bytes) -> dict | None:
    html = page.decode("utf-8-sig")
    if html.count(_MARKER) != 1 or '<div id="shell"' not in html or "Interview Atlas" not in html:
        raise ValueError("Choose an Interview Atlas archive with its original index.html.")
    text, end, after = html.split(_MARKER, 1)[1].partition("</script>")
    if not end or after.count(LOADER) != (0 if text.strip() else 1):
        raise ValueError("Ambiguous or missing Interview Atlas data.")
    return _payload(text) if text.strip() else None


def read_reader(root: Path) -> dict:
    path = root / "index.html"
    _check(path)
    embedded = _embedded(path.read_bytes())
    if embedded is None:
        return load_library(root)
    _check_inventory(root, embedded)
    return embedded


def _undo_new_file(path, identity, content):
    # Only undo files this invocation created. A replacement or edit wins.
    try:
        _check(path.parent, directory=True)
        _check(path)
        if os.path.samestat(path.lstat(), identity) and path.read_bytes() == content:
            path.unlink()
    except (OSError, ValueError):
        pass


def _create(path: Path, content: bytes, rollback=None):
    with path.open("xb") as stream:
        if rollback is not None:
            rollback.callback(_undo_new_file, path, os.fstat(stream.fileno()), content)
        stream.write(content)
        stream.flush()
        os.fsync(stream.fileno())


def write_library(root: Path, payload: dict, rollback=None):
    """Create the data and no-script snapshot without replacing any existing file."""
    _directory(root / "data")
    source = root / "data/library.js"
    board = root / "atlas-board.html"
    if any(os.path.lexists(p) for p in (source, board)):
        raise ValueError("Existing library or review board would be overwritten.")
    try:
        content = static_board(payload["sessions"], payload.get("insights") or {}, payload.get("legacy"))
    except (AttributeError, KeyError, IndexError, TypeError, RecursionError) as exc:
        raise ValueError("Invalid review board data.") from exc
    header = ('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
              '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; '
              'style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'
              '<title>Interview Atlas · Review board</title>')
    _create(source, library_script(payload).encode("utf-8"), rollback)
    _create(board, (header + content + "\n").encode("utf-8"), rollback)


def upgrade(root: Path, reader: str) -> Path | None:
    """Keep the original page live until its replacement and backup are complete."""
    _check(root, directory=True)
    index = root / "index.html"
    _check(index)
    original = index.read_bytes()
    embedded = _embedded(original)
    replacement = (reader.rstrip() + "\n").encode("utf-8")
    if embedded is not None:
        _check_inventory(root, embedded)
    else:
        if b'href="atlas-board.html"' not in original:
            raise ValueError("Choose a standard Interview Atlas library.")
        _check(root / "atlas-board.html")
        load_library(root)
        if original == replacement:
            return None

    _directory(root / "data")
    backups = root / "data/backups"
    _directory(backups)
    backup = backups / f"index-{uuid4().hex}.html.bak"
    with tempfile.TemporaryDirectory(dir=root, prefix=".atlas-") as tmp, ExitStack() as rollback:
        stage = Path(tmp) / "index.html"
        _create(stage, replacement)
        if embedded is not None:
            write_library(root, embedded, rollback)
        _create(backup, original)
        _check(index)
        if index.read_bytes() != original:
            raise ValueError("The reader changed during upgrade. Review the backup before retrying.")
        os.replace(stage, index)
        rollback.pop_all()
    return backup
