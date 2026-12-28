"""Command-line entry point. The input folder is always read-only."""

from __future__ import annotations

import argparse
import hashlib
import os
import re
import stat
import sys
import tempfile
from datetime import date
from pathlib import Path

from . import __version__
from .archive import export
from .demo import demo_sessions
from .ingest import prepare_media, read_transcript
from .review import infer_review, model_review, read_review

MEDIA = {".mp4", ".m4a", ".mov", ".mkv", ".webm", ".avi", ".mp3", ".wav",
         ".flac", ".ogg", ".aac", ".opus", ".m4v", ".wmv"}
TEXT = {".txt", ".srt", ".vtt"}


def _local(value: Path) -> Path:
    if value.as_posix().startswith("//") or re.match(r"^[a-zA-Z][\w+.-]+:", value.as_posix()):
        raise ValueError("Choose a local folder.")
    return value.resolve()


def _regular(path: Path) -> bool:
    if path.name.startswith(".") or path.is_symlink():
        return False
    attrs = getattr(path.lstat(), "st_file_attributes", 0)
    return not attrs & stat.FILE_ATTRIBUTE_REPARSE_POINT


def _walk_error(error):
    raise error


def discover(root: Path) -> list[tuple[str, dict]]:
    """Pair inputs within a directory. Ambiguous stems require an explicit choice."""
    groups = {}
    for parent, dirs, names in os.walk(root, onerror=_walk_error):
        here = Path(parent)
        dirs[:] = [name for name in dirs if _regular(here / name)]
        for name in names:
            p = here / name
            if not _regular(p) or not p.is_file():
                continue
            ext = p.suffix.lower()
            if name.lower().endswith(".review.json"):
                role, stem = "review", name[:-12]
            elif ext in MEDIA | TEXT:
                role, stem = ("media" if ext in MEDIA else "text"), p.stem
            else:
                continue
            if not stem or stem in {".", ".."}:
                raise ValueError("Each input needs a file stem.")
            key = (here.relative_to(root) / stem).as_posix()
            group = groups.setdefault(key, {})
            if role in group:
                raise ValueError(f"Multiple {role} files for {key!r}. Keep one per session.")
            group[role] = p
    if not groups:
        raise ValueError("No supported recordings or transcripts found.")
    for key, group in groups.items():
        if not {"text", "media"} & group.keys():
            raise ValueError(f"No transcript or recording for review {key!r}.")
    return sorted(groups.items())


def _date_from(stem: str) -> str:
    try:
        return date.fromisoformat(stem[:10]).isoformat()
    except ValueError:
        return ""


def collect(args, root: Path, out: Path):
    sessions = []
    used = set()
    groups = discover(root)
    for i, (key, files) in enumerate(groups, 1):
        print(f"Reading session {i}/{len(groups)}", file=sys.stderr, flush=True)
        uid = hashlib.sha256(key.encode("utf-8")).hexdigest()[:12]
        if uid in used:
            raise ValueError("Duplicate session identifier. Rename one input.")
        used.add(uid)
        audio = None
        segments = read_transcript(files["text"]) if "text" in files else []
        if "media" in files:
            audio = f"02-audio/{uid}.m4a"
            speech = prepare_media(files["media"], out / audio, transcribe=not segments,
                                   model=args.model, device=args.device,
                                   language=args.language, offline=args.offline)
            if not segments:
                segments = speech
        if "review" in files:
            review = read_review(files["review"], segments)
            method = "sidecar"
        elif args.ollama:
            review = model_review(segments, args.ollama)
            method = "ollama"
        else:
            review = infer_review(segments)
            method = "labels" if review["cards"] else "transcript"
        stem = key.rsplit("/", 1)[-1]
        sessions.append(dict(
            id=uid, name=review.get("name", key), date=review.get("date", _date_from(stem)),
            summary=review["summary"], cards=review["cards"], method=method,
            audio=audio, segments=segments, source=key,
        ))
    return sorted(sessions, key=lambda s: (not s["date"], s["date"], s["source"]))


def build(args):
    output = _local(args.output)
    if output.exists() or args.output.is_symlink():
        raise ValueError("Output already exists. Choose a new folder to keep the previous archive.")
    root = _local(args.input) if args.command == "build" else None
    if root and not root.is_dir():
        raise ValueError("Input must be a folder.")
    if root and (root == output or root in output.parents or output in root.parents):
        raise ValueError("Use separate input and output folders.")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".atlas-") as tmp:
        stage = Path(tmp) / "archive"
        stage.mkdir(mode=0o700)
        (stage / "02-audio").mkdir()
        sessions = collect(args, root, stage) if root else demo_sessions()
        export(stage, sessions)
        if output.exists() or output.is_symlink():
            raise ValueError("Output was created by another process.")
        stage.rename(output)
    total = sum(len(s["cards"]) for s in sessions)
    unit = "session" if len(sessions) == 1 else "sessions"
    card_unit = "card" if total == 1 else "cards"
    print(f"{len(sessions)} {unit}, {total} {card_unit}")
    print(output / "index.html")
    missing = sum(not s["cards"] for s in sessions)
    if missing:
        print(f"Sessions without cards: {missing}. Search the transcripts or add .review.json files.")


def main(argv=None):
    parser = argparse.ArgumentParser(prog="interview-atlas", description=__doc__)
    parser.add_argument("--version", action="version", version=__version__)
    sub = parser.add_subparsers(dest="command", required=True)
    demo = sub.add_parser("demo", help="Build three fictional text interviews.")
    job = sub.add_parser("build", help="Read a dedicated input directory recursively.")
    job.add_argument("input", type=Path)
    for p in (job, demo):
        p.add_argument("-o", "--output", required=True, type=Path, help="A new output folder.")
    job.add_argument("--model", default="small", help="Whisper model name or local model directory.")
    job.add_argument("--device", default="cpu", choices=("cpu", "cuda", "auto"))
    job.add_argument("--language", help="Speech language code, e.g. zh or en. Default: detect.")
    job.add_argument("--offline", action="store_true", help="Require cached or local Whisper weights.")
    job.add_argument("--ollama", metavar="MODEL", help="Draft cards with a trusted local Ollama server.")
    args = parser.parse_args(argv)
    try:
        build(args)
    except (ValueError, OSError, RuntimeError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
