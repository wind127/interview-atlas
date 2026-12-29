"""Read local interview transcripts and extract audio without mandatory dependencies."""

from __future__ import annotations

import re
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path


# SubRip uses a comma for milliseconds. WebVTT allows mm:ss.mmm as well.
_CLOCK = r"(?:[0-9]+:[0-5][0-9]|[0-9]+):[0-5][0-9](?:[.,][0-9]{1,3})?"
_CUE = re.compile(rf"({_CLOCK})\s*-->\s*({_CLOCK})(?:\s+.*)?")
_VOICE = re.compile(r"<v\s+([^<>]+)>(.*?)(?:</v>)?$")
_STAMP = re.compile(rf"^\[\s*({_CLOCK})\s*(?:-->|[-–—])\s*({_CLOCK})\s*\]\s*(.*)$")


def _local_path(path: Path) -> Path:
    # Check before any filesystem access, even if Path normalized https:// to https:/.
    value = path.as_posix().replace("\\", "/")
    if value.startswith("//") or re.match(r"^[A-Za-z][A-Za-z0-9+.-]+:", value):
        raise ValueError("Expected a local file path, not a URL or network share.")
    return path.absolute()


def _seconds(clock: str) -> float:
    minutes, seconds = clock.replace(",", ".").rsplit(":", 1)
    hours, _, minutes = minutes.rpartition(":")
    return int(hours or "0") * 3600 + int(minutes) * 60 + float(seconds)


def _timed(start: str, end: str, text: str) -> dict:
    a, b = _seconds(start), _seconds(end)
    if b < a:
        raise ValueError(f"Transcript range ends before it starts ({start} to {end}).")
    return {"start": a, "end": b, "text": text}


def _subtitles(data: str, *, vtt: bool):
    for number, block in enumerate(re.split(r"\n[ \t]*\n+", data.strip()), 1):
        lines = [line.strip() for line in block.splitlines() if line.strip()]
        if not lines:
            continue
        if vtt:
            if number == 1 and lines[0].split()[0] == "WEBVTT":
                if not any("-->" in line for line in lines):
                    continue
                lines = lines[1:]
            if not lines or lines[0].split()[0] in {"NOTE", "STYLE", "REGION"}:
                continue
        # The optional cue identifier is not necessarily numeric in WebVTT.
        index = 0 if "-->" in lines[0] else 1
        match = _CUE.fullmatch(lines[index]) if index < len(lines) else None
        if not match:
            raise ValueError(f"Invalid subtitle timing in block {number}.")
        body = lines[index + 1:]
        if any(_CUE.fullmatch(line) for line in body):
            raise ValueError(f"Missing blank line between cues in block {number}.")
        if body:
            if vtt:
                body = [_VOICE.sub(r"\1: \2", line) if line.startswith("<v ") else line
                        for line in body]
            yield _timed(*match.groups(), "\n".join(body))


def _plain_text(data: str):
    for line in data.splitlines():
        line = line.strip()
        if not line:
            continue
        match = _STAMP.fullmatch(line)
        if match:
            if match[3]:
                yield _timed(*match.groups())
        else:
            yield {"start": 0.0, "end": 0.0, "text": line}


def read_transcript(path: Path) -> list[dict]:
    """Read UTF-8 (BOM optional). Untimed TXT lines use 0 for both timestamps."""
    path = _local_path(path)
    suffix = path.suffix.lower()
    if suffix not in {".txt", ".srt", ".vtt"}:
        raise ValueError("Expected a .txt, .srt or .vtt transcript.")
    try:
        data = path.read_text(encoding="utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ValueError("Save the transcript as UTF-8 and try again.") from exc
    if suffix == ".txt":
        rows = list(_plain_text(data))
    else:
        rows = list(_subtitles(data, vtt=suffix == ".vtt"))
    if not rows:
        raise ValueError("No text found in transcript.")
    return rows


def _ffmpeg() -> str:
    executable = shutil.which("ffmpeg")
    if executable:
        return executable
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except (ImportError, RuntimeError, OSError) as exc:
        raise RuntimeError("Install FFmpeg on PATH or pip install imageio-ffmpeg.") from exc


def _extract(source: Path, audio: Path) -> None:
    if not source.is_file():
        raise FileNotFoundError(f"Media file not found: {source.name}")
    if audio.suffix.lower() != ".m4a":
        raise ValueError("The audio output must be an .m4a file.")
    if audio.exists() or audio.is_symlink():
        raise FileExistsError(f"Refusing to overwrite existing audio: {audio.name}")
    # Accept local media containers only. Disallow streaming and playlist protocols
    # even if a file with a media extension contains a playlist or external URL.
    cmd = [
        _ffmpeg(), "-nostdin", "-hide_banner", "-loglevel", "error", "-n",
        "-protocol_whitelist", "file",
        "-format_whitelist",
        "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,asf,flv,mpeg,mpegts,"
        "wav,mp3,flac,ogg,aac,aiff,amr,caf,mpc,wv",
        "-i", str(source), "-map", "0:a:0", "-vn",
        "-map_metadata", "-1", "-map_chapters", "-1",
        "-af", "aresample=async=1:first_pts=0",
        "-ac", "1", "-ar", "16000", "-c:a", "aac", "-b:a", "48k",
        "-movflags", "+faststart", str(audio),
    ]
    try:
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    except subprocess.CalledProcessError as exc:
        # FFmpeg diagnostics can include private paths, metadata and embedded URLs.
        raise RuntimeError(
            f"FFmpeg failed (exit {exc.returncode}). Check for a supported local "
            "recording with an audio stream and a writable output directory."
        ) from exc
    except OSError as exc:
        raise RuntimeError("Unable to launch FFmpeg. Check the FFmpeg installation.") from exc
    if not audio.is_file() or not audio.stat().st_size:
        raise RuntimeError("FFmpeg produced no audio. Check the input audio stream.")


@lru_cache(maxsize=1)
def _whisper(model: str, device: str, offline: bool):
    # Reuse one loaded model while processing multiple recordings in a batch.
    try:
        from faster_whisper import WhisperModel
    except (ImportError, OSError) as exc:
        raise RuntimeError("Transcription requires faster-whisper. Check its installation.") from exc
    return WhisperModel(
        model,
        device=device,
        compute_type="int8" if device == "cpu" else "auto",
        local_files_only=offline,
    )


def prepare_media(
    source: Path,
    audio: Path,
    *,
    transcribe: bool,
    model: str,
    device: str,
    language: str | None,
    offline: bool,
) -> list[dict]:
    """Extract the first audio stream; optionally transcribe with local inference.

    The destination must be new. If transcription fails, the extracted audio
    remains available. Offline mode also prohibits downloading model weights.
    """
    source, audio = _local_path(source), _local_path(audio)
    if transcribe and device not in {"cpu", "cuda", "auto"}:
        raise ValueError("Choose cpu, cuda or auto for transcription.")
    _extract(source, audio)
    if not transcribe:
        return []
    return transcribe_audio(audio, model=model, device=device, language=language, offline=offline)


def transcribe_audio(audio: Path, *, model: str, device: str, language: str | None,
                     offline: bool) -> list[dict]:
    """Recognize existing audio when only speech settings changed."""
    try:
        engine = _whisper(model, device, offline)
        segments, _ = engine.transcribe(
            str(audio),
            language=None if language in {"", "auto"} else language,
            vad_filter=True,
            condition_on_previous_text=False,
        )
        rows = [
            {"start": float(s.start), "end": float(s.end), "text": s.text.strip()}
            for s in segments if s.text.strip()
        ]
    except Exception as exc:
        hint = "Offline mode requires a cached or local model. " if offline else ""
        raise RuntimeError(
            f"Local transcription failed ({type(exc).__name__}). {hint}"
            "Check faster-whisper, the selected model, language and device. "
            "Try a paired transcript to skip recognition."
        ) from exc
    if not rows:
        raise RuntimeError("No speech recognized. Check the audio stream and language.")
    return rows
