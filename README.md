[English](README.md) · [简体中文](README.zh-CN.md)

# Interview Atlas

Job seekers with a folder of interview recordings can find a recurring question, compare how they answered across rounds and jump back to the original audio in one offline archive.

![Three fictional interviews compared side by side. The candidate separates median and p95 search latency.](docs/demo.png)

## Quick start

```text
Follow the Quick Start at https://github.com/wind127/interview-atlas in a fresh local folder, generate the fictional demo, verify 3 sessions and 12 cards with Search latency in the reader, and return the path to index.html.
```

Use Git and Python 3.10+ (substitute `python3` if needed). The demo uses only the standard library. No account, API key, payment, model or server is required.

```sh
git clone https://github.com/wind127/interview-atlas.git
cd interview-atlas
python -m interview_atlas demo --output ../atlas-demo
```

Expect `3 sessions, 12 cards`. Open `../atlas-demo/index.html` in a browser. **Search latency** compares two answers. Select **Compare** to bring in the third. Was the improvement 40% or 60%? Check which percentile the speaker meant. Try **Practice topic** before revealing the answer. Practice text lives in the current page only.

The demo is fictional and text-only. Timestamps show the transcript. With a recording, they also seek the extracted audio. Switch the interface between English and 简体中文 in the navigation.

## Use your own material

Use a dedicated, trusted local input folder, separate from the repository. All supported files in subfolders are included. Each run needs a **new output folder**. The original files stay in place.

| Input | What happens |
| --- | --- |
| UTF-8 TXT, SRT or VTT | Search the transcript. Adjacent `Q:` / `A:` or `问：` / `答：` lines also become cards. |
| Recording with a matching transcript | Extract audio with FFmpeg and use the existing text. |
| Recording alone | Extract audio and transcribe locally with faster-whisper. Unlabelled speech is searchable even with no cards. |
| Matching `.review.json` | Use the supplied cards, summary and topic labels, including deliberate corrections. |

Try the [Chinese subtitle](examples/sample.srt) and [review](examples/sample.review.json) first. The first command gives one session and two cards. For your own transcripts replace `../my-interviews` with your input folder.

```sh
python -m interview_atlas build examples -o ../atlas-example
python -m interview_atlas build ../my-interviews -o ../atlas-notes
```

For recordings, run the following in a virtual environment. The speech extra includes an FFmpeg fallback. The first use of a model name may download weights. For offline use, preinstall the dependencies and pass `--offline --model ../models/whisper-small` with an existing faster-whisper model directory.

```sh
python -m pip install ".[speech]"
python -m interview_atlas build ../recordings -o ../atlas-audio --language zh
```

CPU is the default. Omit `--language` for detection. With matching transcripts, system FFmpeg or `python -m pip install ".[audio]"` is enough. See [input formats, editing and troubleshooting](docs/guide.md).

## Turn transcripts into a question bank

1. **Check the speaker turns.** Speech recognition does not identify speakers here. The default parser pairs adjacent labelled lines only. An optional [local Ollama mode](docs/guide.md#ollama) can draft cards from unlabelled segments. Verify each draft against the recording.
2. **Unify topics.** Give different questions the same exact `topic` to compare them. Put `YYYY-MM-DD` at the start of the filename or provide a date in the review. The timeline uses dated sessions.
3. **Edit and rebuild.** Copy the generated `03-transcripts` folder to a private working folder. Edit its matching review files and build from that folder to a new output. To retain playback, pair the edited review with the original media and transcript under the same stem as described in the guide.

### What you keep

| Folder | Contents |
| --- | --- |
| `01-sources` | Relative source identifiers and processing methods |
| `02-audio` | Mono M4A files when media is supplied |
| `03-transcripts` | Text or subtitles and editable review JSON |
| `04-reviews` | A Markdown review per session with source links |
| `05-question-bank` | Fundamentals, projects, coding, scenarios and behavioral questions |
| `06-analysis` | Topic frequency by distinct session, practice notes, answer lengths and a dated comparison |

The [guide](docs/guide.md) explains how to interpret the counts. There is no automatic hiring score or factual verdict. Keep all six folders together with `index.html` when moving an archive.

## Privacy and contribution

An archive contains **unencrypted interview content**, including text embedded in HTML. Store it privately, outside shared or synced folders. Only process material you have permission to use. Never attach real transcripts, personal recordings or exported pages to an issue. The reader works from disk without network requests. Optional model setup and local services have separate requirements.

[Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
