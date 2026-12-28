"""Read local recording metadata without copying or launching the original video."""

from __future__ import annotations

import math
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
from urllib.parse import unquote
import wave

from .ingest import _ffmpeg


_VIDEO = {".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi", ".wmv"}
_AUDIO = {".m4a", ".flac", ".wav", ".mp3", ".ogg", ".aac", ".opus"}
_DEVICE = re.compile(r"(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(\.|$)", re.I)


def _local_drive(anchor: str) -> bool:
    if os.name != "nt":
        return True
    # Mapped network shares may look like ordinary drive-letter paths.
    import ctypes
    return ctypes.windll.kernel32.GetDriveTypeW(anchor) in {2, 3, 5, 6}


def _regular(path: Path) -> bool:
    """Check each component before descending into a possible link or junction."""
    if not _local_drive(path.anchor):
        return False
    current = Path(path.anchor)
    for name in path.parts[1:]:
        current /= name
        info = current.lstat()
        if (stat.S_ISLNK(info.st_mode) or
                getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
            return False
    return stat.S_ISREG(info.st_mode)


def _unsafe_header(path: Path) -> bool:
    # A suffix alone should not make an obvious program or playlist a video.
    with path.open("rb") as stream:
        header = stream.read(512)
    if header.startswith((b"MZ", b"\x7fELF", b"#!")):
        return True
    text = header.removeprefix(b"\xef\xbb\xbf").lstrip().lower()
    return text.startswith((b"#extm3u", b"[playlist]", b"ffconcat ", b"<", b"[internetshortcut]",
                            b"http://", b"https://", b"file://", b"rtsp://", b"\\\\"))


def _file(value: str, base: Path, extensions: set[str]) -> Path | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        if value[:8].lower() == "file:///":
            # Decode only URI syntax, once. A plain filename can contain a literal %23.
            value = unquote(value[7:], errors="strict")
            if os.name == "nt":
                if not re.match(r"^/[a-zA-Z]:/", value):
                    return None
                value = value[1:]
        value = value.replace("\\", "/")
        # Reject URLs, UNC, device namespaces, drive-relative paths and NTFS streams
        # before any filesystem lookup, including lookups on a supplied base path.
        if value.startswith("//") or re.search(r'[\x00-\x1f\x7f?*"<>|]', value):
            return None
        plain = re.sub(r"^[a-zA-Z]:/", "", value) if os.name == "nt" else value
        if ":" in plain or (os.name == "nt" and value.startswith("/")):
            return None
        path = Path(value)
        if path.suffix.lower() not in extensions:
            return None
        if not path.is_absolute():
            path = base / path
        if path.as_posix().replace("\\", "/").startswith("//"):
            return None
        path = Path(os.path.abspath(path))
        if (path.drive and not re.fullmatch("[a-zA-Z]:", path.drive)) or any(
            _DEVICE.match(name) or name.endswith((" ", ".")) or ":" in name
            for name in path.parts[1:]
        ):
            return None
        if _regular(path) and not _unsafe_header(path):
            return path
    except (OSError, ValueError):
        pass
    return None


def resolve_video(value: str, base: Path) -> Path | None:
    """Resolve an existing local video path relative to a directory or from a file URI."""
    return _file(value, base, _VIDEO)


def _boxes(stream, start, limit):
    """Walk ISO media boxes by seeking over payloads, including large mdat boxes."""
    for _ in range(4096):
        if start + 8 > limit:
            return
        stream.seek(start)
        head = stream.read(8)
        length, kind = int.from_bytes(head[:4], "big"), head[4:]
        if length == 1:
            length = int.from_bytes(stream.read(8), "big")
        elif length == 0:
            length = limit - start
        start += length
        if not stream.tell() <= start <= limit:
            return
        yield kind, stream.tell(), start


def _movie_seconds(stream) -> float:
    for kind, start, end in _boxes(stream, 0, stream.seek(0, os.SEEK_END)):
        if kind != b"moov":
            continue
        for tag, pos, stop in _boxes(stream, start, end):
            if tag != b"mvhd":
                continue
            data = stream.read(min(32, stop - pos))
            if not data or data[0] not in (0, 1):
                break
            width = 8 if data[0] else 4
            offset = 4 + width * 2
            scale = int.from_bytes(data[offset:offset + 4], "big")
            duration = data[offset + 4:offset + 4 + width]
            if scale and len(duration) == width and duration != b"\xff" * width:
                return int.from_bytes(duration, "big") / scale
    return 0.0


def _header_seconds(path: Path) -> float:
    suffix = path.suffix.lower()
    if suffix == ".wav":
        with wave.open(str(path), "rb") as audio:
            rate = audio.getframerate()
            return audio.getnframes() / rate if rate else 0.0
    with path.open("rb") as stream:
        if suffix in {".m4a", ".m4v", ".mp4", ".mov"}:
            return _movie_seconds(stream)
        if suffix == ".flac":
            header = stream.read(42)
            # FLAC STREAMINFO packs a 20-bit rate and 36-bit sample count together.
            if (len(header) == 42 and header[:4] == b"fLaC" and (header[4] & 127) == 0
                    and header[5:8] == b"\x00\x00\x22"):
                info = int.from_bytes(header[18:26], "big")
                rate = info >> 44
                if rate:
                    return (info & ((1 << 36) - 1)) / rate
    return 0.0


def _seconds(path: Path) -> float:
    try:
        duration = _header_seconds(path)
        if duration:
            return duration
    except (EOFError, OSError, RuntimeError, struct.error, wave.Error):
        pass
    try:
        # With no output specified FFmpeg prints metadata and exits before transcoding.
        probe = subprocess.run(
            [_ffmpeg(), "-nostdin", "-hide_banner", "-protocol_whitelist", "file",
             "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,asf,"
                                  "wav,mp3,flac,ogg,aac",
             "-i", str(path)],
            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=5,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        match = re.search(rb"^  Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)", probe.stderr, re.M)
        if match:
            hours, minutes, seconds = map(float, match.groups())
            return hours * 3600 + minutes * 60 + seconds
    except (OSError, RuntimeError, subprocess.TimeoutExpired):
        pass
    return 0.0


def source_info(media: Path | None, audio: Path | None, segments: list[dict]) -> dict:
    """Return a local video URI, duration in seconds and original media size in bytes."""
    source = _file(str(media), Path(), _VIDEO | _AUDIO) if media else None
    track = _file(str(audio), Path(), _AUDIO) if audio else None
    video = source.as_uri() if source and source.suffix.lower() in _VIDEO else None
    try:
        size = (source or track).stat().st_size if source or track else 0
    except OSError:
        size = 0
    for path in dict.fromkeys((track, source)):
        if path:
            duration = _seconds(path)
            if duration > 0 and math.isfinite(duration):
                return {"video": video, "duration": duration, "size": size}
    ends = (float(row.get("end") or 0) for row in segments)
    duration = max((end for end in ends if math.isfinite(end) and end > 0), default=0.0)
    return {"video": video, "duration": duration, "size": size}
