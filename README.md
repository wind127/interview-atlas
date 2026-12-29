[English](README.md) · [简体中文](README.zh-CN.md)

# Interview Atlas

Job seekers with a folder of interview recordings can find a recurring question, compare how they answered across rounds and jump back to the original audio in one offline archive.

![Overview of three fictional interviews with a practice prompt comparing median and p95 search latency.](docs/demo.png)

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

Expect `3 sessions, 12 cards`. Open `../atlas-demo/index.html`. The overview highlights **Search latency**. Was the improvement 40% or 60%? Open **Suggested rewrite** or **Compare answers** and check which percentile the speaker meant. Practice before revealing your earlier answer.

Use **中文** or **English** in the navigation bar. Readers built from the current source remember the language locally when the browser allows storage. Only the language code is saved. Without a saved choice, new archives open in English and imported legacy archives in Chinese. You can still switch languages when storage is blocked.

The demo is fictional and text-only. Timestamps show the transcript. With a recording they also seek the audio. Review one session, rate your own cards or open the four reports to check recurring questions, practice priorities, answer rewrites and progress. Ratings reflect your input. Analysis uses local rules and can be wrong.

## Keep one library across upgrades

In v0.4.7, choose **Internship** for January through June or **Fall recruiting** from July 1 through December. Undated sessions have a separate filter. The selection applies to the session list, search, comparison and practice. Reports and the review board cover the full archive.

To keep the same bookmark after updating the software, convert the fictional demo from Quick Start once and open the same `../atlas-demo/index.html` again.

```sh
python -m interview_atlas upgrade ../atlas-demo
```

The command backs up the old reader and moves the embedded data into `data/library.js`. Later upgrades replace only the reader. For a new folder, add `--library` to `demo`, `build` or `migrate`. Choose **Export → Save to library** in a supported browser to back up and save edits. Otherwise use HTML or JSON export. Keep the entire folder private. [Read about backups, conflicts and rebuilds](docs/guide.md#library).

## Review a round in 0.4.7

- **Find the exact moment.** Filter the question bank by session or original tag. Switch between matching cards and transcript lines, then jump to the audio. The density strip shows where speech was transcribed and marks each question. Minimize playback to keep listening while you browse.
- **Rehearse each answer.** Open a session review for the original exchange, an outline, a suggested rewrite and a follow-up for every extracted card. Brackets mark details to supply or verify. Return from practice to your filtered list.
- **Keep a review journal.** Open the five-panel **Review board** to annotate passages, leave comments and copy a summary. Export private notes JSON separately from card edits before changing browsers or rebuilding.

When two questions start together or a transcript has no timestamps, the reader can link a reviewed card to its source line across edits and rebuilds. In **Manage data**, review any TXT or SRT differences reported during migration. Resolve pending comments before closing the tab. See the [guide to links and recovery](docs/guide.md#continuity).

Search from the home page or open search and playback in a new tab. Choose **Read multiple** to scan answers side by side with their sources. Use **Current clip** to bookmark a timestamp. Keep downloaded Markdown beside the reader for working links. The five panels are readable with JavaScript off. New boards print a clean copy by default. Imported boards include attached marks by default. Choose a clean copy before sharing. Panel comments stay off the printout.

When a timestamp falls between two lines, the reader shows the next line without highlighting it early. Read a different passage in the same interview while audio continues, then turn following back on. The transcript view offers 40-line pages, batches of 100 or an entire selected session.

## Extract coding exercises from screen shares

If the interviewer shows a problem without reading it aloud, use local OCR to add the visible prompt, examples and constraints to **Question bank → Coding**. Filter by **OCR · Algorithm** or **OCR · AI Coding**. Each draft links back to the original video. Check the symbols before practicing.

Install Windows OCR with the appropriate language pack, or Tesseract with local language data on PATH. With system FFmpeg you can skip the first command. Use a dedicated folder of videos.

```sh
python -m pip install ".[audio]"
python -m interview_atlas build ../recordings --screen-only -o ../screen-bank
```

Open `../screen-bank/index.html#bankA`. This mode works with silent recordings and skips speech recognition. Use `--screen` with the regular audio workflow or migration to include both sources. No screenshots are saved. Drafts may include private text or miss a short-lived prompt. See [crop, languages, migration and reuse](docs/guide.md#screen-ocr).

## Import a legacy archive

Have a complete six-folder archive with `我的面试档案.html` and `library.js`? Run these commands outside any shared folder. Replace `../old-archive` with the dedicated archive directory. This format is distinct from an Interview Atlas 0.1 or 0.2 export.

```sh
python -m interview_atlas migrate ../old-archive -o ../migrated
python -m interview_atlas verify ../migrated --source ../old-archive
```

When a curated checklist exists, its chapters and replay points stay in `复练清单.md`. New suggestions go to `自动复练清单.md`. In **Review board**, use **Review saved notes** to check notes from older versions at the same path. When a backup differs from local notes you can keep both versions.

Open `../migrated/index.html`. The manual reports and session notes remain separate from the new analysis. The importer verifies a full copy of the old directory, including extra files, and copies its audio into the new reader. Original videos outside that directory remain at their existing paths. Keep them for playback. [Supported format, storage, additional sessions and verification](docs/guide.md#migration).

Old report, review, category and timestamp bookmarks work with the generated entry pages. For notes saved by the original browser, use **Manage data → Local transfer guide**. See [playback, annotation transfer and limits](docs/guide.md#reader).

The migrated directory shows both original tag coverage and topic counts. Opening a different session pauses the previous recording unless you enable continuous playback. On every subsequent migration, pass the entire collection of additions to `--add`, even if nothing is new. A migration that would drop sessions from `--reuse` stops before copying media.

## Use your own material

Use a dedicated, trusted local input folder, separate from the repository. All supported files in subfolders are included. Each run needs a **new output folder**. The original files stay in place.

| Input | What happens |
| --- | --- |
| UTF-8 TXT, SRT or VTT | Search the transcript. Adjacent `Q:` / `A:` or `问：` / `答：` lines also become cards. In VTT, a line like `<v Q>Why?</v>` becomes `Q: Why?`. |
| Recording with a matching transcript | Extract audio with FFmpeg and use the existing text. |
| Recording alone | Extract audio and transcribe locally with faster-whisper. Likely questions and answers become reviewable drafts. All transcripts remain searchable. |
| Matching `.review.json` | Use the supplied cards, summary and topic labels, including deliberate corrections. |

**Try the bundled sample.** From the repository root, build a separate archive from the [Chinese subtitles](examples/sample.srt) and [review](examples/sample.review.json). You can leave your own files untouched.

```sh
python -m interview_atlas build examples -o ../atlas-example
```

Open `../atlas-example/index.html` and check for **1 session and 2 cards**. This smaller archive is separate from the three-session demo.

**Use your own transcripts when ready.** Replace `../my-interviews` with your dedicated input folder. All supported files in its subfolders are included.

```sh
python -m interview_atlas build ../my-interviews -o ../atlas-notes
```

For recordings, run the following in a virtual environment. The speech extra includes an FFmpeg fallback. The first use of a model name may download weights. For offline use, preinstall the dependencies and pass `--offline --model ../models/whisper-small` with an existing faster-whisper model directory.

```sh
python -m pip install ".[speech]"
python -m interview_atlas build ../recordings -o ../atlas-audio --language zh
```

CPU is the default. Omit `--language` for detection. With matching transcripts, system FFmpeg or `python -m pip install ".[audio]"` is enough. See [input formats, editing and troubleshooting](docs/guide.md).

## Review a draft and carry your edits forward

1. **Check the source.** Default `--extract auto` recognizes labelled turns and drafts likely English or Chinese exchanges, including follow-ups and multi-part answers. Inferred cards carry an **Auto draft** note. Check speaker boundaries against the transcript or audio. Use `--extract labels` for strict adjacent labelled pairs. An optional [local Ollama mode](docs/guide.md#ollama) is also available.
2. **Edit in the browser.** Click the pencil beside a question. Correct the wording, timestamp, category, topic or practice note. Use **Sessions** to add a card or edit the summary. Give related questions exactly the same topic to compare them. A `YYYY-MM-DD` filename prefix or review date enables the timeline.
3. **Save before closing.** Applying changes updates the open tab only. **Export → Download edited HTML** saves a new offline page. Put it beside the original `index.html` for audio playback. **Export edits JSON** saves the changed sessions for rebuilding all Markdown and reports. Verify the download before closing. Practice drafts stay out of both exports.

### Add interviews without transcribing everything again

Keep the whole input collection in `../my-interviews`. After the first build above, add new files there. Save the exported JSON as `../interview-atlas-edits.json`. Omit `--edits` if nothing changed in the browser.

```sh
python -m interview_atlas build ../my-interviews -o ../atlas-next --reuse ../atlas-notes --edits ../interview-atlas-edits.json
```

The **Reused** line reports audio, transcripts and reviews separately. Start the following build from `../atlas-next`. Previously imported edits survive when their sources still match. Removed inputs are absent in the next archive. Version 0.1 archives need one fresh build to create the new fingerprints.

For long first runs, use `--cache ../private-cache` instead of `--reuse` from the start. Retry the same command after an interruption to resume from completed sessions. Archives and caches contain private, unencrypted text and audio. See [reuse and conflict handling](docs/guide.md#incremental).

### What you keep

| Folder | Contents |
| --- | --- |
| `01-sources` | Source identifiers, original video links, durations, sizes and private reuse records |
| `02-audio` | Mono M4A files when media is supplied |
| `03-transcripts` | Text or subtitles and editable review JSON |
| `04-reviews` | A Markdown review per session with source links |
| `05-question-bank` | Fundamentals, projects, coding, scenarios and behavioral questions |
| `06-analysis` | Topic frequency by distinct session, practice notes, answer lengths and a dated comparison |

The [guide](docs/guide.md) explains how to interpret the counts. The viewer and manifest can contain absolute local video paths. Keep the entire output private. There is no automatic hiring score or factual verdict. When moving an archive, keep every directory with `index.html`. Links to external videos still depend on their original location.

## Privacy and contribution

An archive contains **unencrypted interview content**, including text embedded in HTML. Store it privately, outside shared or synced folders. Only process material you have permission to use. Never attach real transcripts, personal recordings or exported pages to an issue. The reader works from disk without network requests. Optional model setup and local services have separate requirements.

[Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
