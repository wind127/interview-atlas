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

from . import __version__, legacy
from .screens import Screen, VIDEO_ONLY
from .sources import source_info, resolve_video, _VIDEO, _seconds
from .archive import export, library_html
from .library import upgrade
from .analysis import refresh_drafts
from .demo import demo_sessions
from .incremental import Store, apply_edit, digest, file_hash, read_edits, review_limit
from .ingest import prepare_media, read_transcript, transcribe_audio
from .review import infer_review, model_review, read_review, validate_review

MEDIA = {".mp4", ".m4a", ".mov", ".mkv", ".webm", ".avi", ".mp3", ".wav",
         ".flac", ".ogg", ".aac", ".opus", ".m4v", ".wmv"}
TEXT = {".txt", ".srt", ".vtt"}


def _local(value: Path, *, reject_links=False) -> Path:
    normalized = value.as_posix().replace("\\", "/")
    if normalized.startswith("//") or re.match(r"^[a-zA-Z][\w+.-]+:", normalized):
        raise ValueError("Choose a local folder.")
    if reject_links:
        # A Windows 8.3 spelling can resolve to a different string for the
        # very same directory. Inspect the actual components before resolving.
        absolute = value.absolute()
        for part in (*reversed(absolute.parents), absolute):
            info = part.lstat()
            if (stat.S_ISLNK(info.st_mode) or
                    getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
                raise ValueError("Upgrade the original local folder, not a link.")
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


def _fingerprints(files: dict) -> dict:
    return {k: (p.suffix.lower(), file_hash(p)) for k, p in files.items()}


def _load_source(args, files, marks, previous, old, audio, counts):
    media_key = digest(["aac-1", marks["media"]]) if "media" in files else None
    if media_key and not audio and "text" not in files:
        return media_key, digest(["screen-only", media_key]), [
            dict(start=0, end=0, text=VIDEO_ONLY)]
    if "text" in files:
        text_key = digest(["text-1", marks["text"]])
    else:
        text_key = digest(["speech-1", media_key, args.model, args.device, args.language])
    reused = old.get("text_key") == text_key
    segments = old["segments"] if reused else []
    if reused:
        counts["transcripts"] += 1
    elif "text" in files:
        segments = read_transcript(files["text"])
    if audio:
        settings = dict(model=args.model, device=args.device, language=args.language,
                        offline=args.offline)
        if previous and media_key == old.get("media_key") and previous.restore_audio(old, audio):
            counts["audio"] += 1
            if not segments:
                segments = transcribe_audio(audio, **settings)
        else:
            speech = prepare_media(files["media"], audio, transcribe=not segments, **settings)
            if not segments:
                segments = speech
    return media_key, text_key, segments


def _review(args, files, session, old, edits, counts):
    uid, rows = session["id"], session["segments"]
    limit = review_limit(session)
    # A new manual edit or an inherited, source-matched edit wins over automation.
    same = old.get("revision") == session["revision"]
    if uid in edits:
        if "review" in files:
            session.update(read_review(files["review"], rows, media_duration=limit))
        apply_edit(session, edits[uid])
        counts["applied"] += 1
        return
    if not same and old.get("method") == "edited":
        print(f"Source changed for {uid}. Prior edits remain in the earlier archive.",
              file=sys.stderr)
        counts["stale"] += 1
    if same and (old["method"] == "edited" or old["review_key"] == session["review_key"]):
        session.update(validate_review(old["review"], rows, media_duration=limit), method=old["method"],
                       edited=old["method"] == "edited")
        counts["reviews"] += 1
    elif "review" in files:
        session.update(read_review(files["review"], rows, media_duration=limit), method="sidecar")
    elif args.ollama and not (args.screen_only and "text" not in files):
        session.update(validate_review(model_review(rows, args.ollama), rows), method="ollama")
    else:
        session.update(validate_review(infer_review(rows, mode=args.extract), rows))
        draft = any(c["note"].startswith("[Auto draft") for c in session["cards"])
        session["method"] = "auto" if draft else "labels" if session["cards"] else "transcript"


def _record(session, media_key, text_key, audio):
    return dict(
        id=session["id"], revision=session["revision"], media_key=media_key, text_key=text_key,
        audio_hash=file_hash(audio) if audio else None, segments=session["segments"],
        review_key=session.pop("review_key"), method=session["method"],
        review={k: session[k] for k in ("name", "date", "summary", "cards") if session[k]
                or k in {"cards", "summary"}},
    )


def _check_ids(ids, edits):
    if len(set(ids)) != len(ids):
        raise ValueError("Duplicate session identifier. Rename one input.")
    if set(edits).difference(ids):
        raise ValueError("The edits include an unknown session. Check the input folder and stems.")


def input_ids(groups):
    return [hashlib.sha256(key.encode("utf-8")).hexdigest()[:12] for key, _ in groups]


def collect(args, root: Path, out: Path, edits, counts, previous, cache, screen, *, groups=None):
    sessions = []
    groups = discover(root) if groups is None else groups
    ids = input_ids(groups)
    _check_ids(ids, edits)
    archive = Store(out, create=True)
    pending = []
    for i, (uid, (key, files)) in enumerate(zip(ids, groups), 1):
        print(f"Reading session {i}/{len(groups)} [{uid}]", file=sys.stderr, flush=True)
        old = previous.load(uid) if previous else {}
        marks = _fingerprints(files)
        media = files.get("media")
        video = media and media.suffix.lower() in _VIDEO
        if screen.enabled and video and not resolve_video(str(media), root):
            raise ValueError("Screen OCR needs a supported, regular local video.")
        relative = f"02-audio/{uid}.m4a" if media and not (screen.only and video) else None
        audio = out / relative if relative else None
        media_key, text_key, segments = _load_source(
            args, files, marks, previous, old, audio, counts)
        # Model options are hashed here. Never persist a user-supplied model path.
        revision = digest([uid, media_key, segments, marks.get("review")])
        strategy = "sidecar" if "review" in files else args.extract
        session = dict(id=uid, name=key, source=key, date=_date_from(key.rsplit("/", 1)[-1]),
                       segments=segments, audio=relative, edited=False, revision=revision,
                       review_key=digest(["cards-4", strategy, args.ollama, text_key]))
        session.update(source_info(media, audio, segments))
        if video and (screen.enabled or old.get("screen") or uid in edits):
            # A video can outlast its audio and subtitles, or lack a duration header.
            probed = _seconds(media)
            prior = edits.get(uid, old).get("screen", {})
            if not probed and prior.get("source") == marks["media"][1]:
                probed = prior["span"]
            session["duration"] = max(session["duration"], probed)
        _review(args, files, session, old, edits, counts)
        if not args.ollama:
            refresh_drafts(session, strategy, old if old.get("revision") == revision else {})
        metadata = screen.merge(session, old, edits.get(uid), marks["media"][1] if video else None)
        state = _record(session, media_key, text_key, audio)
        state.update(metadata)
        if session.get("autoNotes"):
            state["autoNotes"] = session["autoNotes"]
        archive.save(state)
        if cache:
            # Do not persist a partially validated batch of imported edits.
            if uid in edits:
                pending.append((state, audio))
            else:
                cache.save(state, audio)
        sessions.append(session)
    for state, audio in pending:
        cache.save(state, audio)
    return sorted(sessions, key=lambda s: (not s["date"], s["date"], s["source"]))


def _demo(edits, counts):
    sessions = demo_sessions()
    _check_ids([s["id"] for s in sessions], edits)
    for session in sessions:
        uid = session["id"]
        session.update(revision=digest([uid, session["segments"]]), edited=False)
        session.update(source_info(None, None, session["segments"]))
        if uid in edits:
            apply_edit(session, edits[uid])
            counts["applied"] += 1
    return sessions


def _separate(paths):
    for i, a in enumerate(paths):
        for b in paths[i + 1:]:
            if a == b or a in b.parents or b in a.parents:
                raise ValueError("Use separate, non-overlapping input, output and reuse/cache folders.")


def build(args):
    output = _local(args.output)
    if output.exists() or args.output.is_symlink():
        raise ValueError("Output already exists. Choose a new folder to keep the previous archive.")
    edits = read_edits(_local(args.edits) if args.edits else None)
    root = previous = cache = None
    counts = dict(audio=0, transcripts=0, reviews=0, applied=0, stale=0)
    original = None
    if args.command in {"migrate", "build"}:
        paths = [output]
        if args.command == "migrate":
            old_path = _local(args.legacy)
            original = old_path.parent if old_path.is_file() else old_path
            entry = old_path.name if old_path.is_file() else "我的面试档案.html"
            if not original.is_dir():
                raise ValueError("Provide a complete legacy folder or its HTML entry point.")
            paths.append(original)
        if args.input:
            root = _local(args.input)
            paths.append(root)
        if root and not root.is_dir():
            raise ValueError("Input must be a folder.")
        if args.reuse or args.cache:
            store = _local(args.reuse or args.cache)
            _separate([*paths, store])
            if args.cache:
                cache = Store(store, create=True, owner=digest(["cache", str(root)]))
                previous = cache
            else:
                if args.command == "build" and (store / "01-sources/migration.json").is_file():
                    raise ValueError("Use migrate with --add and --reuse to retain imported interviews.")
                previous = Store(store)
        else:
            _separate(paths)
    groups = discover(root) if root else []
    screen = None
    if args.command != "demo":
        video_root = _local(args.video_root) if getattr(args, "video_root", None) else None
        if video_root and not video_root.is_dir():
            raise ValueError("--video-root must be a local directory.")
        screen = Screen(args, original, video_root)
        if screen.only and any("media" in files and files["media"].suffix.lower() not in _VIDEO
                               for _, files in groups):
            raise ValueError("Use --screen for a folder containing audio-only files.")
    if original and previous:
        # Check IDs, not totals. A rename and a missing input can cancel out.
        # Do this before copying the snapshot or starting transcription.
        planned = set(legacy.session_ids(original, entry)) | set(input_ids(groups))
        prior = {path.stem for path in previous.state.glob("*.json")
                 if re.fullmatch("[0-9a-f]{12}", path.stem)}
        missing = prior - planned
        if missing:
            message = (f"This migration would omit {len(missing)} prior session(s). "
                       "Check OLD and supply the complete --add folder, including earlier additions.")
            if not args.allow_omissions:
                raise ValueError(message + " Use --allow-omissions only for an intentional subset.")
            print("Warning: " + message, file=sys.stderr)
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".atlas-") as tmp:
        stage = Path(tmp) / "archive"
        stage.mkdir(mode=0o700)
        (stage / "02-audio").mkdir()
        history, sessions = None, []
        if original:
            sessions, history = legacy.migrate(original, entry, stage, edits, previous, counts, screen)
            imported = {s["id"] for s in sessions}
            edits = {k: v for k, v in edits.items() if k not in imported}
            if not root:
                _check_ids([], edits)
        if root:
            sessions.extend(collect(args, root, stage, edits, counts, previous, cache, screen, groups=groups))
        if args.command == "demo":
            sessions = _demo(edits, counts)
        _check_ids([s["id"] for s in sessions], {})
        sessions.sort(key=lambda s: (not s["date"], s["date"]))
        export(stage, sessions, history, library=args.library)
        if output.exists() or output.is_symlink():
            raise ValueError("Output was created by another process.")
        stage.rename(output)
    total = sum(len(s["cards"]) for s in sessions)
    unit = "session" if len(sessions) == 1 else "sessions"
    card_unit = "card" if total == 1 else "cards"
    print(f"{len(sessions)} {unit}, {total} {card_unit}")
    if previous:
        print("Reused: {audio} audio, {transcripts} transcripts, {reviews} reviews".format(**counts))
    if screen:
        screen.report()
    if counts["applied"]:
        print("Imported edits for {applied} session(s).".format(**counts))
    if counts["stale"]:
        print("Changed sources with prior edits: {stale}. Verify the new cards.".format(**counts))
    print(output / "index.html")
    missing = sum(not s["cards"] for s in sessions)
    if missing:
        print(f"Sessions without cards: {missing}. Search the transcripts or add a review in the reader.")


def main(argv=None):
    parser = argparse.ArgumentParser(prog="interview-atlas", description=__doc__)
    parser.add_argument("--version", action="version", version=__version__)
    sub = parser.add_subparsers(dest="command", required=True)
    demo = sub.add_parser("demo", help="Build three fictional text interviews.")
    job = sub.add_parser("build", help="Read a dedicated input directory recursively.")
    job.add_argument("input", type=Path)
    migration = sub.add_parser("migrate", help="Preserve a complete legacy folder and import its reviews.")
    migration.add_argument("legacy", type=Path, help="Legacy archive directory or HTML entry file.")
    migration.add_argument("--add", type=Path, dest="input", help="All additions, including previous ones.")
    migration.add_argument("--video-root", type=Path,
                           help="Also allow scanning original video links under this local folder.")
    migration.add_argument("--allow-omissions", action="store_true",
                           help="Allow a migration to exclude sessions present in --reuse.")
    check = sub.add_parser("verify", help="Verify the legacy backup and report reader transcript differences.")
    check.add_argument("archive", type=Path)
    check.add_argument("--source", type=Path, help="Also compare with the original legacy directory.")
    update = sub.add_parser("upgrade", help="Back up and refresh an existing reader in place.")
    update.add_argument("archive", type=Path, help="An Interview Atlas output directory.")
    for p in (job, demo, migration):
        p.add_argument("-o", "--output", required=True, type=Path, help="A new output folder.")
        p.add_argument("--library", action="store_true",
                       help="Keep editable data/library.js separate from the reader.")
        p.add_argument("--edits", type=Path, help="Apply an edits JSON downloaded from the reader.")
    for target in (job, migration):
        _options(target, allow_cache=target is job)
    args = parser.parse_args(argv)
    try:
        if args.command == "upgrade":
            archive = _local(args.archive, reject_links=True)
            backup = upgrade(archive, library_html())
            print(f"Previous reader saved in {backup}" if backup else "Reader already current.")
            print(archive / "index.html")
        elif args.command == "verify":
            archive = _local(args.archive)
            count = legacy.verify(archive, _local(args.source) if args.source else None)
            against = "inventory and source" if args.source else "inventory"
            print(f"Verified {count} original files against the backup {against}.")
            legacy.check_reader(archive)
        else:
            build(args)
    except (ValueError, OSError, RuntimeError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1
    return 0


def _options(job, *, allow_cache):
    reuse = job.add_mutually_exclusive_group()
    reuse.add_argument("--reuse", type=Path, help="Read unchanged sessions from a previous archive.")
    if not allow_cache:
        job.set_defaults(cache=None)
    else:
        reuse.add_argument("--cache", type=Path, help="Checkpoint completed sessions in a private folder.")
    job.add_argument("--model", default="small", help="Whisper model name or local model directory.")
    job.add_argument("--device", default="cpu", choices=("cpu", "cuda", "auto"))
    job.add_argument("--language", help="Speech language code, e.g. zh or en. Default: detect.")
    job.add_argument("--offline", action="store_true", help="Require cached or local Whisper weights.")
    vision = job.add_mutually_exclusive_group()
    vision.add_argument("--screen", action="store_true",
                        help="Add coding tasks from local video frames to the normal review.")
    vision.add_argument("--screen-only", action="store_true",
                        help="Read video frames without extracting new audio or running Whisper.")
    job.add_argument("--screen-interval", type=float, metavar="SECONDS",
                     help="Sample every N seconds (default: 5).")
    job.add_argument("--screen-crop", metavar="X,Y,W,H", help="Read a rectangle in source pixels.")
    job.add_argument("--ocr-engine", choices=("auto", "windows", "tesseract"))
    job.add_argument("--ocr-language", metavar="CODES", help="Local OCR languages, e.g. chi_sim+eng.")
    review = job.add_mutually_exclusive_group()
    review.add_argument("--extract", choices=("auto", "labels"), default="auto",
                        help="Draft likely exchanges or accept strict labelled pairs only.")
    review.add_argument("--ollama", metavar="MODEL", help="Draft cards with a trusted local Ollama server.")


if __name__ == "__main__":
    raise SystemExit(main())
