"""Sample local recordings and recognize text without storing screenshots."""

from __future__ import annotations

import base64
import binascii
from contextlib import ExitStack, contextmanager
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
from typing import Iterator
import zlib

from .ingest import _ffmpeg
from .sources import _seconds, resolve_video

_HIDDEN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
_CJK = r"[\u3400-\u9fff\u3000-\u303f，。！？：；（）【】]"
_CONTAINERS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,asf"


def validate(*, engine: str, languages: str, interval: float, crop: str = "") -> None:
    if engine not in {"auto", "windows", "tesseract"}:
        raise ValueError("OCR engine must be auto, windows or tesseract.")
    if (not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*(?:\+[A-Za-z][A-Za-z0-9_-]*)*", languages)
            or re.search(r"[-_](?:[-_+]|$)", languages)
            or (languages != "auto" and "auto" in languages.split("+"))):
        raise ValueError("Expected OCR languages such as auto, eng or chi_sim+eng.")
    if type(interval) not in (int, float) or not 0.1 <= interval <= 3600:
        raise ValueError("The screen interval must be between 0.1 and 3600 seconds.")
    if crop:
        if (not re.fullmatch(r"[0-9]{1,6}(?:,[0-9]{1,6}){3}", crop)
                or min(map(int, crop.split(",")[2:])) == 0):
            raise ValueError("Expected a crop in pixels: x,y,width,height.")


def _filters(interval: float, crop: str) -> str:
    # Keep the first frame even for sub-interval clips. Extend the final frame
    # by one period so it reaches the next sample, then clamp its timestamp.
    filters = [f"tpad=stop_mode=clone:stop_duration={interval:.6f}",
               f"fps=1/{interval:.6f}:round=up:start_time=0"]
    if crop:
        x, y, w, h = map(int, crop.split(","))
        # FFmpeg normally shifts out-of-bounds crops back inside the image.
        # Fail instead of reading pixels the user did not select.
        filters.append(f"crop='if(gte(iw,{x+w}),{w},0)':'if(gte(ih,{y+h}),{h},0)':{x}:{y}:exact=1")
    filters.extend(["scale='min(iw,4096)':'min(ih,4096)':force_original_aspect_ratio=decrease",
                    "format=gray"])
    return ",".join(filters)


def _frames(video: Path, interval: float, crop: str) -> Iterator[tuple[float, int, int, bytes]]:
    duration = _seconds(video)
    cmd = [_ffmpeg(), "-nostdin", "-hide_banner", "-loglevel", "error", "-xerror",
           "-protocol_whitelist", "file", "-format_whitelist", _CONTAINERS,
           "-i", str(video), "-map", "0:V:0", "-an", "-sn", "-dn",
           "-vf", _filters(interval, crop), "-vcodec", "pgm", "-f", "image2pipe", "pipe:1"]
    # Concatenated binary graymaps need no imaging dependency or temporary files.
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          creationflags=_HIDDEN) as ff:
        try:
            count = 0
            while magic := ff.stdout.readline(16):
                size = re.fullmatch(rb"([0-9]+) ([0-9]+)\n", ff.stdout.readline(30))
                if magic != b"P5\n" or not size or ff.stdout.readline(8) != b"255\n":
                    raise RuntimeError("Unexpected frame header from FFmpeg.")
                w, h = map(int, size.groups())
                if not (0 < w <= 4096 and 0 < h <= 4096):
                    raise RuntimeError("Unexpected frame dimensions from FFmpeg.")
                pixels = ff.stdout.read(w*h)
                if len(pixels) != w*h:
                    raise RuntimeError("Truncated video frame from FFmpeg.")
                at = count * interval
                if duration and at >= duration:
                    at = max(0, duration - 0.01)
                count += 1
                yield round(at, 3), w, h, pixels
            if ff.wait() or not count:
                raise RuntimeError("FFmpeg could not read video frames. Check the recording and crop bounds.")
        finally:
            if ff.poll() is None:
                ff.kill()


def _png(w: int, h: int, pixels: bytes) -> bytes:
    """Send the same compact, metadata-free grayscale PNG to either engine."""
    def chunk(kind, payload):
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload))
    header = struct.pack(">IIBBBBB", w, h, 8, 0, 0, 0, 0)
    rows = b"".join(b"\x00" + pixels[i:i+w] for i in range(0, len(pixels), w))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
            + chunk(b"IDAT", zlib.compress(rows, 1)) + chunk(b"IEND", b""))


def _tesseract(languages: str):
    executable = shutil.which("tesseract")
    if not executable:
        raise RuntimeError("Install Tesseract OCR on PATH and its language data, or use Windows OCR.")

    def run(args, image=None):
        try:
            result = subprocess.run([executable, *args], input=image, stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, timeout=60, check=True, creationflags=_HIDDEN)
            return result.stdout.decode("utf-8").strip()
        except (OSError, subprocess.SubprocessError, UnicodeError) as error:
            raise RuntimeError("Tesseract OCR failed. Check the executable and language data.") from error

    installed = set(run(["--list-langs"]).splitlines())
    if languages == "auto":
        languages = "+".join(lang for lang in ("chi_sim", "chi_tra", "eng") if lang in installed)
    if not languages or not set(languages.split("+")).issubset(installed):
        raise RuntimeError("Missing OCR language data. Check tesseract --list-langs.")
    return lambda image: run(["stdin", "stdout", "-l", languages, "--psm", "6"], image)


# Reuse one Windows PowerShell process per recording. Both languages and images
# travel as data over stdin and are never interpolated into PowerShell code.
_WINDOWS = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation'+[char]96+'1'
} | Select-Object -First 1
function Wait-Ocr ($Operation, $Type) {
    $task = $asTask.MakeGenericMethod($Type).Invoke($null, @($Operation))
    if (-not $task.Wait(30000)) { throw 'OCR timed out.' }
    return $task.GetAwaiter().GetResult()
}
$available = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages
$aliases = @{ eng = 'en'; chi_sim = 'zh-Hans'; chi_tra = 'zh-Hant' }
$codes = [Console]::ReadLine()
if ($codes -eq 'auto') { $codes = 'chi_sim+chi_tra+eng+' + $available[0].LanguageTag }
foreach ($code in $codes.Split('+')) {
    $tag = if ($aliases[$code]) { $aliases[$code] } else { $code }
    $language = $available | Where-Object {
        $_.LanguageTag -eq $tag -or $_.LanguageTag -like "$tag-*"
    } | Select-Object -First 1
    if ($language) { break }
}
if (-not $language) { exit 1 }
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
if (-not $engine) { exit 1 }
[Console]::WriteLine('READY')
while ($null -ne ($line = [Console]::ReadLine())) {
    $bytes = [Convert]::FromBase64String($line)
    $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream([IO.MemoryStream]::new($bytes))
    $decoder = Wait-Ocr ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Wait-Ocr ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Wait-Ocr ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $text = ($result.Lines | ForEach-Object { $_.Text }) -join [char]10
    [Console]::WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)))
    $bitmap.Dispose()
    $stream.Dispose()
}
"""


@contextmanager
def _windows(languages: str):
    executable = shutil.which("powershell.exe") if os.name == "nt" else None
    if not executable:
        raise RuntimeError("Windows OCR requires Windows PowerShell and an OCR language pack.")
    with subprocess.Popen([executable, "-NoProfile", "-NonInteractive", "-Command", _WINDOWS],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          creationflags=_HIDDEN) as ps:
        def exchange(data: bytes) -> bytes:
            ps.stdin.write(data + b"\n")
            ps.stdin.flush()
            return ps.stdout.readline()

        def recognize(image: bytes) -> str:
            reply = exchange(base64.b64encode(image))
            if not reply:
                raise RuntimeError("Windows OCR failed while reading a frame.")
            return base64.b64decode(reply.strip(), validate=True).decode("utf-8")

        try:
            if exchange(languages.encode("ascii")).strip() != b"READY":
                raise RuntimeError("Windows OCR unavailable. Check installed OCR languages.")
            yield recognize
        finally:
            if ps.poll() is None:
                ps.kill()


def _similar(previous: bytes, current: bytes) -> bool:
    if previous == current:
        return True
    if len(previous) != len(current):
        return False
    # Ignore small compression fluctuations, but reprocess even a small edit.
    changes = 0
    for a, b in zip(previous[::7], current[::7]):
        if abs(a - b) > 18:
            changes += 1
            if changes > 3:
                return False
    return True


def scan(video: Path, *, engine: str, languages: str, interval: float,
         crop: str = "") -> Iterator[tuple[float, str]]:
    """Yield changed, nonempty OCR results at approximate recording times."""
    validate(engine=engine, languages=languages, interval=interval, crop=crop)
    source = resolve_video(str(video), Path.cwd())
    if not source:
        raise ValueError("Screen OCR requires a supported local video file.")
    with ExitStack() as stack:
        recognize = None
        if engine in ("auto", "windows"):
            try:
                recognize = stack.enter_context(_windows(languages))
            except (RuntimeError, OSError):
                if engine == "windows":
                    raise
        if recognize is None:
            recognize = _tesseract(languages)
        previous = None
        last_text = ""
        frames = _frames(source, interval, crop)
        stack.callback(frames.close)
        for at, w, h, pixels in frames:
            if previous and previous[:2] == (w, h) and _similar(previous[2], pixels):
                continue
            previous = (w, h, pixels)
            try:
                text = recognize(_png(w, h, pixels)).strip()
            except (binascii.Error, OSError, UnicodeError) as error:
                raise RuntimeError("Could not read the local OCR engine's response.") from error
            text = re.sub(rf"(?<={_CJK})[ \t]+(?={_CJK})", "", text)
            if text and text != last_text:
                yield at, text
            last_text = text
