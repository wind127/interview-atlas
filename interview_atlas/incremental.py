"""Private checkpoints for incremental builds and validated browser edits."""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import stat
import tempfile
from pathlib import Path

from .review import validate_review

FORMAT = "interview-atlas-state-v1"
EDITS = "interview-atlas-edits-v1"


def digest(data) -> str:
    encoded = json.dumps(data, ensure_ascii=False, sort_keys=True, allow_nan=False,
                         separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def file_hash(path: Path) -> str:
    result = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            result.update(chunk)
    return result.hexdigest()


def _distinct(items):
    data = dict(items)
    if len(data) != len(items):
        raise ValueError("Duplicate JSON key in imported data.")
    return data


def read_edits(path: Path | None) -> dict:
    if path is None:
        return {}
    data = json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=_distinct)
    if (not isinstance(data, dict) or set(data) != {"format", "reviews"}
            or data["format"] != EDITS or not isinstance(data["reviews"], list)):
        raise ValueError("Choose the edits JSON exported by Interview Atlas.")
    return _index_edits(data["reviews"])


def _index_edits(items: list[dict]) -> dict:
    reviews = {}
    for item in items:
        if not isinstance(item, dict) or set(item) - {"screen"} != {"id", "revision", "summary", "cards"}:
            raise ValueError("Invalid edited review fields.")
        uid = item["id"]
        if (not isinstance(uid, str) or not re.fullmatch("[a-f0-9]{12}", uid)
                or uid in reviews or not isinstance(item["revision"], str)
                or not re.fullmatch("[a-f0-9]{64}", item["revision"])):
            raise ValueError("Invalid or duplicate session identifier or revision.")
        if "screen" in item:
            meta = item["screen"]
            if (not isinstance(meta, dict) or set(meta) != {"key", "seen", "source", "span"}
                    or type(meta["span"]) not in (int, float)
                    or not 0 <= meta["span"] < math.inf
                    or not isinstance(meta["seen"], list)
                    or not all(isinstance(x, str) and re.fullmatch("[a-f0-9]{64}", x)
                               for x in [meta["key"], meta["source"], *meta["seen"]])):
                raise ValueError("Invalid screen review metadata.")
        reviews[uid] = item
    return reviews


def review_limit(session):
    """Only media-backed reviews may refer to the tail after the last subtitle."""
    if "legacyId" in session:
        return session["duration"]
    if session.get("video"):
        return max(session["duration"], max(r["end"] for r in session["segments"]))
    return None


def apply_edit(session: dict, edit: dict):
    if session["revision"] != edit["revision"]:
        raise ValueError(f"Stale edit for {session['id']}. Check the recording, transcript and review.")
    # Old cards can point into the audio tail after the final subtitle.
    reviewed = validate_review(
        {k: edit[k] for k in ("summary", "cards")}, session["segments"],
        media_duration=review_limit(session),
    )
    session.update(reviewed, method="edited", edited=True)


def _check_path(path: Path):
    # Cache paths are constructed from known subfolders and generated hex IDs.
    if path.is_symlink() or (path.exists() and
            getattr(path.lstat(), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise ValueError("A checkpoint path is a link or reparse point. Choose a regular folder.")


def _library_edits(root: Path) -> dict:
    """Read saved browser reviews, never the reader's generated text or source metadata."""
    from .library import LOADER, load_library

    folder = root / "data"
    path = folder / "library.js"
    _check_path(folder)
    _check_path(path)
    if not path.exists():
        # Either part can survive an incomplete copy. Do not silently restore
        # stale cards from checkpoints when the editable library is missing.
        page = root / "index.html"
        _check_path(page)
        split = (root / "atlas-board.html").exists()
        if not split and page.is_file():
            marker = LOADER.encode()
            with page.open("rb") as reader:
                tail = b""
                for chunk in iter(lambda: reader.read(65536), b""):
                    if marker in tail + chunk:
                        split = True
                        break
                    tail = chunk[-len(marker):]
        if split:
            raise ValueError("Missing data/library.js. Restore the saved library before reuse.")
        return {}

    items = []
    for session in load_library(root)["sessions"]:
        if session.get("edited") is not True:
            continue
        if not isinstance(session.get("summary"), str):
            raise ValueError("Invalid review in the saved library.")
        # Original tags and groups are restored by the importer. Never accept
        # user-supplied replacements for them, even on an otherwise valid card.
        clean = [{k: v for k, v in c.items() if k not in {"group", "tag"}} for c in session["cards"]]
        items.append(dict(id=session["id"], revision=session.get("revision"),
                          summary=session["summary"], cards=clean))
    return _index_edits(items)


def _replace(target: Path, *, text: str | None = None, source: Path | None = None):
    """Publish only complete checkpoint files, even if a batch is interrupted."""
    _check_path(target)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        stage = Path(tmp) / "new"
        if source is not None:
            shutil.copyfile(source, stage)
        else:
            stage.write_text(text, encoding="utf-8")
        os.replace(stage, target)


def read_checkpoint(path: Path, uid: str) -> dict:
    """Validate a single checkpoint without loading any browser edits."""
    obj = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=_distinct)
    if not isinstance(obj, dict):
        raise ValueError("Invalid checkpoint. Rebuild without reuse.")
    checksum = obj.pop("checksum", None)
    if (checksum != digest(obj) or obj.get("id") != uid or obj.get("format") != FORMAT
            or not isinstance(obj.get("segments"), list) or not obj["segments"]
            or not isinstance(obj.get("review"), dict)):
        raise ValueError(f"Corrupt checkpoint for {uid}. Rebuild without reuse.")
    return obj


class Store:
    """A read-only prior snapshot or a dedicated, resumable work cache."""

    def __init__(self, root: Path, *, create=False, owner="archive"):
        self.state = root / "01-sources" / "state"
        self.audio = root / "02-audio"
        marker = self.state / "format"
        for path in (root, self.state.parent, self.state, self.audio, marker):
            _check_path(path)
        expected = FORMAT + "\n" + owner
        if create and not marker.exists():
            if root.exists() and any(root.iterdir()) and owner != "archive":
                raise ValueError("Cache folder is not empty. Choose a new, dedicated cache folder.")
            root.mkdir(mode=0o700, exist_ok=True, parents=True)
            self.state.mkdir(parents=True, exist_ok=True)
            self.audio.mkdir(exist_ok=True)
            with marker.open("x", encoding="utf-8") as stream:
                stream.write(expected)
        if not marker.is_file() or marker.read_text(encoding="utf-8") != expected:
            raise ValueError("Incompatible archive or cache. Build once with this version in a new folder.")
        self.edits = _library_edits(root) if not create and owner == "archive" else {}
        if create:
            self.audio.mkdir(exist_ok=True)

    def load(self, uid: str) -> dict:
        path = self.state / f"{uid}.json"
        _check_path(path)
        edit = self.edits.get(uid)
        if not path.exists():
            if edit is not None:
                raise ValueError(f"Missing checkpoint for saved edits to {uid}.")
            return {}
        obj = read_checkpoint(path, uid)
        if edit is not None:
            if edit["revision"] != obj.get("revision"):
                raise ValueError(f"Stale edit for {uid}. Check the saved library and checkpoint.")
            # Reuse the normal inherited-edit path, including timestamp and
            # source checks. Explicit --edits still wins on a per-session basis.
            obj["review"].update(summary=edit["summary"], cards=edit["cards"])
            obj["method"] = "edited"
        return obj

    def restore_audio(self, state: dict, dest: Path) -> bool:
        src = self.audio / dest.name
        _check_path(src)
        if not src.is_file() or file_hash(src) != state["audio_hash"]:
            return False
        # Independent copies keep later edits to a new archive out of earlier ones.
        shutil.copyfile(src, dest)
        return True

    def save(self, state: dict, audio: Path | None = None):
        record = {**state, "format": FORMAT}
        record["checksum"] = digest(record)
        path = self.state / (record["id"] + ".json")
        if audio is not None:
            target = self.audio / audio.name
            _check_path(target)
            if not target.is_file() or file_hash(target) != record["audio_hash"]:
                _replace(target, source=audio)
        _replace(path, text=json.dumps(record, ensure_ascii=False, allow_nan=False))
