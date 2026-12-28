# Working with a private archive · 私有档案使用指南

[English overview](../README.md) · [中文概览](../README.zh-CN.md)

## Input · 输入

Start with a dedicated folder containing only the sessions you want to process. Hidden dot folders, symbolic links and Windows reparse points inside it are skipped. Use ordinary files on local storage. Do not point the tool at a whole drive, a synced directory or a previous archive.

只放待处理的资料。目录内以点开头的文件和文件夹、符号链接及 Windows 重解析点会被跳过。请使用本地普通文件，不要把整块硬盘、同步目录或整个旧档案作为输入。

```text
my-interviews/
  spring/
    2026-04-05-garden.mp4
    2026-04-05-garden.srt
    2026-04-05-garden.review.json
  summer/
    design.txt
```

- Pair by folder and exact stem, including case. One recording, one transcript and one review at most per stem. Different subfolders may reuse a stem. IDs derive from relative stems, so renaming changes the ID. Dates come from the review or a filename prefix, never file modification time.
- 同目录下主文件名完全一致（含大小写）才会配对。每场最多一份录音或录屏、一份转写、一份复盘。子目录间允许重名。编号取决于相对路径和主文件名，改名会改变编号。日期优先取复盘字段，其次取文件名前缀。
- Media extensions include `mp4 m4a mov mkv webm avi mp3 wav flac ogg aac opus m4v wmv`. FFmpeg selects the first audio stream only. If participants are on different tracks, prepare a combined track first. The extracted mono AAC is for playback. Keep the original for screen content and backups.
- 支持以上扩展名，具体解码取决于 FFmpeg。仅提取第一条音轨。若双方声音分轨，请先混音。单声道 AAC 供回听，原录屏还保留画面和备份价值。
- Write one utterance per line in UTF-8 TXT. Optional timing looks like `[00:00:05–00:00:09] Q: What changed?`. For SRT and VTT, keep a blank line between cues. Untimed text has no precise seek point. Strict label mode pairs adjacent lines only. Automatic extraction uses question cues, speaker changes and pauses. It can miss exchanges or assign a turn to the wrong person. Categories are keyword guesses.
- TXT 用 UTF-8 编码，每行一次发言，也支持上面的时间范围。SRT 和 VTT 各段之间留空行。无时间文字无法精确跳转。严格模式要求问答标签相邻。自动模式结合问句、说话人和停顿推断边界，可能遗漏或误认发言者。自动分类仅依据关键词。

## Review · 复盘校订

Use [sample.review.json](../examples/sample.review.json) as a template. A review file overrides automatic extraction, even when `cards` is empty. A matching browser edit can explicitly replace its cards and summary. A generated empty `.draft.json` is ignored until filled in and renamed to `.review.json`.

以[中文样例](../examples/sample.review.json)为模板。正式复盘文件会覆盖自动提取，哪怕 `cards` 为空。来源匹配的网页修改可以替换其中的卡片和摘要。未识别出问答时生成的 `.draft.json` 仅作模板，填写后改为 `.review.json` 才会生效。

| Field | Meaning · 含义 |
| --- | --- |
| `name`, `date`, `summary` | Optional title, ISO date and review summary · 可选标题、日期和总结 |
| `cards` | Required array · 必填数组 |
| `t` | Question start in seconds within the transcript, 0 for untimed text · 问题起点秒数，无时间填 0 |
| `q`, `a` | Question and answer · 问题和回答 |
| `topic` | Exact cross-session grouping label · 跨场归组需完全相同 |
| `category` | `fundamentals` / `projects` / `coding` / `scenarios` / `behavioral` |
| `note` | Optional practice suggestion · 可选复练建议 |

For playback after editing, find the ID in `01-sources/manifest.json`. Copy its exported transcript and review to a new private folder with the recording. Give all three the same original stem as in the example above. Omit any duplicate subtitle. This avoids retranscribing and retains the audio link. Rebuild to a new output, keeping the older version until you have verified the new one.

若校订后还要回听，先查 `01-sources/manifest.json` 内编号对应的原文件。把导出的字幕、复盘文件与原录屏副本放入新的私有目录，按上方目录示例统一主文件名，保留一种字幕即可。这样能复用转写并重新建立音频链接。用新输出目录生成，核对无误前保留旧档。

## Incremental

### Browser edits · 网页校订

The pencil edits a single card. In Sessions, add a card, edit the summary or open the transcript and start a card from a selected line. Time is measured in seconds from the recording start, including fractions. A transcript without timestamps uses zero. You can remove a card after confirmation without removing the underlying transcript.

点击铅笔可修改一张卡片。进入“场次”可新增卡片、编辑总结，或打开转写并用选中的一行建卡。时间从录制开始按秒计算，支持小数。无时间戳时固定为零。删除卡片需要再次确认，原始转写会保留。

Applying a change updates the page in memory. Export before closing or refreshing. The edited HTML carries all sessions, including transcripts and prior manual edits. It uses the existing relative audio links. The edits JSON carries each edited session's complete summary and card list, including intentional empty lists. It does not include the audio or full transcript. Both files can contain sensitive material.

保存到当前页后，刷新或关闭前请先导出。编辑版 HTML 包含所有场次的转写和校订记录，沿用原有音频相对路径。修改 JSON 保存每个已编辑场次的完整总结与全部卡片，包括主动清空的列表，不附带音频和完整逐字稿。两种文件都可能含敏感资料。

Practice on the fictional demo first. Edit the demo, export its JSON to the parent directory, then run the command below. Try opening a generated review under `04-reviews` to verify the changed text.

可先在虚构演示里编辑，导出 JSON 到上一级目录后执行下方命令，再打开 `04-reviews` 里的单场复盘核对改动。

```sh
python -m interview_atlas demo -o ../edited-demo --edits ../interview-atlas-edits.json
```

### Snapshots and retries · 新版本与断点续跑

```sh
python -m interview_atlas build ../my-interviews -o ../round-1 --cache ../private-cache
python -m interview_atlas build ../my-interviews -o ../round-2 --cache ../private-cache
python -m interview_atlas build ../my-interviews -o ../round-3 --reuse ../round-2 --edits ../interview-atlas-edits.json
```

- Use one strategy per run. `--reuse` reads a previous 0.2 archive. `--cache` creates or updates a dedicated private folder bound to one input directory. An interrupted run can reuse finished sessions on retry. Use an empty or new cache, keep it separate from the inputs and output, and run only one writer per cache.
- 每次二选一。`--reuse` 读取旧版 0.2 档案。`--cache` 在独立私有目录中按场次保存进度，绑定一个输入目录。若中断，可在重试时复用已完成的场次。首次使用空目录或新目录，缓存、输入和输出互相分开，同一个缓存不要同时写入。
- File contents are hashed, even when sizes and timestamps are unchanged. The same recording reuses a verified copy of its audio. An updated transcript or a change to speech model name, device or language can trigger new recognition or card processing. A changed review alone does not rerun transcription. Keep the same speech options on later runs. For a model replaced under the same name, rebuild without reuse.
- 即使文件大小和修改时间没变，也会核对文件内容。未变录屏会复用校验过的音频副本。更换字幕、模型名、设备或语言可能触发重新识别或提取。只改复盘不会重跑语音识别。增量时请沿用原语音参数，若模型同名但实际权重已更换，请完整重建。
- Every output is independent. Audio copies use additional disk space. The tool always regenerates the browser, Markdown and reports from the current input set. It leaves removed sessions in older snapshots or caches. Editing an old output file by hand will not update reuse records. Put changes in the input sidecar or export JSON from the browser.
- 每个输出目录都能独立使用，复制音频会额外占空间。每次都按当前输入重建网页、Markdown 和统计。移出的场次可能仍留在旧档案或缓存。直接改旧输出文件不会更新复用记录，请修改输入目录中的复盘文件，或在网页导出修改 JSON。
- Use the latest JSON from the same collection. The import checks session IDs and source revisions. Foreign, duplicate, outdated or invalid edits stop the build. An explicitly imported session replaces its previous manual version in full. Without `--edits`, existing edits carry forward only for matching sources. After a source change, the tool warns and regenerates the affected review. Compare the earlier version and apply corrections again.
- 请选用同一批面试最新导出的 JSON。导入时会校验场次编号和来源版本，遇到未知、重复、过期或非法修改将停止。显式导入按整场替换已有人工版本。未传 `--edits` 时，仅来源一致的人工修改会沿用。来源改变时，程序会提示并重新生成受影响的复盘，请与旧版对照后再校订。

## Ollama

Optional and experimental. Only use a trusted local server on loopback port 11434 with a locally installed model. [Disable cloud features](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features) using `OLLAMA_NO_CLOUD=1` on the server, then restart it. The client checks [cloud status](https://github.com/ollama/ollama/blob/main/api/client.go) and model metadata before submitting transcript segments. A missing or incompatible status endpoint stops the run. No redirects or configured HTTP proxies are used. Select a model you already have, replacing `llama3.2` below.

可选实验功能。仅使用自己信任的本机 Ollama 服务和已安装的本地模型。服务端设置 `OLLAMA_NO_CLOUD=1` 并重启。程序会先检查云功能是否关闭和模型信息，仅向本机回环地址的 11434 端口提交转写片段。若服务不支持状态检查则停止。请将下方示例模型换成本机实际模型。

```sh
python -m interview_atlas build ../my-interviews -o ../atlas-drafts --offline --ollama llama3.2
```

The model selects spans across separate question and answer segments. The tool copies the words from those spans. Boundaries, coverage, topics and suggestions can be wrong. Split long text into natural turns, each under 3,490 characters. Check drafts before relying on them. `--offline` prevents Whisper weight downloads. It does not turn off an explicitly requested local model call.

模型选择分属不同转写段的问答范围，文字从对应原文提取。边界、覆盖范围、主题和建议都可能有误，请回听核对。长段落请按发言切分，每段控制在 3490 字符以内。`--offline` 用于禁止下载 Whisper 权重，显式指定的本机模型仍会收到转写。

## Interpretation · 如何看统计

Frequency first counts distinct interviews per exact topic, then cards. Follow-ups within a single interview do not increase the session count. The practice queue collects notes and flags sessions without cards. The length report counts non-whitespace characters. The timeline lists answers for topics in at least two dated sessions. Verify metrics, causes and personal contributions yourself.

高频主题先按覆盖场次排名，再按卡片数排序，同场追问不增加场次。待复练清单汇集已有建议并列出缺少卡片的场次。表达分析只统计去掉空白后的字符数。同一主题在至少两场有日期的面试中出现才会列入时间线。具体数字、因果关系和个人贡献需自行核实。

## Troubleshooting · 排错

- If model loading fails offline, point `--model` to an existing converted faster-whisper directory. If CUDA is unavailable, use `--device cpu`. For media already paired with text, install only FFmpeg.
- 离线加载失败时将 `--model` 指向已有的 faster-whisper 模型目录，CUDA 不可用时选 `--device cpu`。已有配对文字时仅需要 FFmpeg。
- A failed batch does not publish a partial archive. A configured work cache retains completed sessions. Check the progress line, ambiguous stems, UTF-8 encoding, audio track and disk space. Retry with a small input directory first.
- 失败的批次不会生成半成品档案。已指定的工作缓存会保留完成的场次。请检查进度提示、重名、UTF-8 编码、音轨和磁盘空间，先用小目录重试。
- If playback fails, open `index.html` in a browser with local AAC support and keep `02-audio` next to the page. A Markdown viewer may block links to local HTML.
- 回听失败时，用支持本地 AAC 的浏览器打开 `index.html`，确认 `02-audio` 与页面同级。部分 Markdown 阅读器会阻止打开本地 HTML。
