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
- Write one utterance per line in UTF-8 TXT. Optional timing looks like `[00:00:05–00:00:09] Q: What changed?`. For SRT and VTT, keep a blank line between cues. Untimed text has no precise seek point. Labelled pairs must be adjacent. Category guesses are simple keyword rules.
- TXT 用 UTF-8 编码，每行一次发言，也支持上面的时间范围。SRT 和 VTT 各段之间留空行。无时间文字无法精确跳转。问答标签需相邻，自动分类仅依据关键词。

## Review · 复盘校订

Use [sample.review.json](../examples/sample.review.json) as a template. A review file overrides all automatic methods, even when `cards` is empty. A generated empty `.draft.json` is ignored until filled in and renamed to `.review.json`.

以[中文样例](../examples/sample.review.json)为模板。正式复盘文件优先级最高，哪怕 `cards` 为空也会跳过自动提取。未识别出问答时生成的 `.draft.json` 仅作模板，填写后改为 `.review.json` 才会生效。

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
- A failed batch does not publish a partial archive. Check the progress line, ambiguous stems, UTF-8 encoding, audio track and disk space. Retry with a small input directory first.
- 失败的批次不会生成半成品档案。请检查进度提示、重名、UTF-8 编码、音轨和磁盘空间，先用小目录重试。
- If playback fails, open `index.html` in a browser with local AAC support and keep `02-audio` next to the page. A Markdown viewer may block links to local HTML.
- 回听失败时，用支持本地 AAC 的浏览器打开 `index.html`，确认 `02-audio` 与页面同级。部分 Markdown 阅读器会阻止打开本地 HTML。
