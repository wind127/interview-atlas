"""Merge local OCR drafts with reviews, preserving user changes across rebuilds."""

from __future__ import annotations

import re
import sys
from pathlib import Path

from .incremental import digest, file_hash
from .sources import resolve_video

# Change this when an extraction rule or the sampling algorithm changes.
_VERSION = "screen-1"
VIDEO_ONLY = "[Screen only · 仅识别画面，未转写音频]"
NO_ANSWER = "[Screen OCR · 画面识题] No answer inferred. / 未推断现场回答。"


def unanswered(card):
    return card.get("screenKind") and card["a"] == NO_ANSWER


def _normalize(text):
    return re.sub(r"\s+", "", text.casefold()).strip(".。?？")


def _draft(task):
    label = {"algorithm": "Algorithm · 算法题", "ai-coding": "AI Coding"}[task["kind"]]
    return dict(t=task["t"], q=task["q"], a=NO_ANSWER, category="coding", screenKind=task["kind"],
                topic=f"{label} · {task['title']}", note=task["note"])


def _match(card, existing, automatic):
    from .screen_tasks import _core

    core = _core(card["q"].splitlines(), bare=True)
    question = _normalize(card["q"])
    for i, other in enumerate(existing):
        text = _normalize(other["q"])
        if question == text or (automatic and len(core) >= 12 and _normalize(core) == text):
            return i
        # Do not let a short oral question hide the detailed on-screen exercise.
        if len(question) >= 18 and question in text:
            return i
    return None


class Screen:
    def __init__(self, args, legacy_root=None, video_root=None):
        self.only = args.screen_only
        self.enabled = self.only or args.screen
        self.options = dict(engine=args.ocr_engine or "auto", languages=args.ocr_language or "auto",
                            interval=args.screen_interval if args.screen_interval is not None else 5.0,
                            crop=args.screen_crop or "")
        self.roots = [x for x in (legacy_root, video_root) if x]
        self.scanned = self.reused = self.added = self.skipped = 0
        if not self.enabled and any(x is not None for x in (
                args.ocr_engine, args.ocr_language, args.screen_interval, args.screen_crop, video_root)):
            raise ValueError("Choose --screen or --screen-only to enable OCR options.")
        if self.enabled:
            from .screen_ocr import validate
            if args.screen_crop == "" or args.ocr_language == "":
                raise ValueError("Provide a crop rectangle or an OCR language code.")
            validate(**self.options)

    def merge(self, session, old, edit, media_hash=None):
        """Keep checkpoint data private. Do not persist frames or a raw OCR transcript."""
        prior = old if old.get("revision") == session["revision"] else {}
        history = (edit if edit is not None else prior).get("screen", {})
        if not self.enabled and not history:
            return {}
        manual = session["method"] == "edited"
        cards = session["cards"]
        video = resolve_video(session.get("video"), Path()) if self.enabled else None
        if video and "legacyId" in session:
            # resolve_video has already rejected links and reparse points.
            # Expand Windows short names just as _local does for the allowed roots.
            canonical = video.resolve(strict=True)
            video = canonical if any(canonical.is_relative_to(d) for d in self.roots) else None
        if self.enabled and not video and "legacyId" in session:
            self.skipped += 1
        if not video and not history:
            return {}

        if video:
            media_hash = media_hash or file_hash(video)
            if manual and history and history["source"] != media_hash:
                raise ValueError("Video changed since screen edits. Check the original recording.")
            key = digest([_VERSION, media_hash, session["revision"], self.options])
        reuse = not video or key == history.get("key")
        if reuse and video:
            self.reused += 1
        # A reviewed snapshot is authoritative, even when all its cards were removed.
        if reuse and manual:
            session["screen"] = history
            return {"screen": history}

        from .screen_tasks import _core, extract

        # Reconstruct the pre-OCR review before re-applying drafts. A matching
        # spoken turn may have a different timestamp, answer and original category.
        cached = prior.get("screenAuto", {}) if not manual else {}
        if cached:
            restored = []
            for card in cards:
                entry = cached.get(digest(card))
                if entry is None:
                    restored.append(card)
                elif "base" in entry:
                    restored.append(entry["base"])
            cards[:] = restored
        if reuse:
            drafts = []
            for card in prior["review"]["cards"]:
                entry = cached.get(digest(card))
                if entry is not None:
                    drafts.append(entry.get("draft", card))
        else:
            from .screen_ocr import scan
            print(f"Reading screens [{session['id']}]", file=sys.stderr, flush=True)
            drafts = [_draft(t) for t in extract(scan(video, **self.options), session["segments"])]
            self.scanned += 1

        seen = set(history.get("seen", [])) if manual else set()
        generated = {}
        for draft in drafts:
            if draft["t"] > session["duration"]:
                if "legacyId" in session:
                    if draft["t"] > session["duration"] + 0.5:
                        raise ValueError("Screen time exceeds the legacy recording. Check the video link.")
                    draft["t"] = session["duration"]
                else:
                    # Some valid streaming containers have no duration header.
                    session["duration"] = draft["t"]
            identity = digest(_core(draft["q"].splitlines()) or _normalize(draft["q"]))
            if identity in seen:
                continue
            seen.add(identity)
            automatic = session["method"] in ("labels", "auto", "ollama")
            match = _match(draft, cards, automatic)
            entry = {}
            if match is not None:
                base = cards[match]
                if automatic:
                    # Preserve the spoken answer, its cue and any review note.
                    card = dict(base, category="coding", screenKind=draft["screenKind"],
                                screenTime=draft["t"], topic=draft["topic"],
                                note=(base["note"] + "\n" + draft["note"]).strip())
                    if _normalize(draft["q"]) not in _normalize(base["q"]):
                        card["q"] = draft["q"]
                    cards[match] = card
                    entry = {"base": base, "draft": draft}
                elif base["category"] == "coding" or base.get("screenKind"):
                    continue
                else:
                    # Never recategorize someone's curated review.
                    card = draft
                    cards.append(card)
            else:
                card = draft
                cards.append(card)
            if not reuse:
                self.added += 1
            if not manual:
                generated[digest(card)] = entry
        cards.sort(key=lambda c: c["t"])
        session["screen"] = history if reuse else dict(
            key=key, seen=sorted(seen), source=media_hash, span=session["duration"])
        return {"screen": session["screen"], "screenAuto": generated}

    def report(self):
        if self.enabled:
            print(f"Screen OCR: {self.scanned} scanned, {self.reused} reused, "
                  f"{self.added} new coding cards. Check OCR drafts against the recording.")
            if self.skipped:
                print(f"Skipped {self.skipped} missing or out-of-scope legacy video(s). "
                      "Check original links and --video-root.", file=sys.stderr)
