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

## Screen OCR

Use a dedicated folder of recordings. Choose one of these commands and a new output folder. All recognition runs locally. Install FFmpeg or the `audio` extra, plus one local OCR engine. A silent video needs only the first option.

请把录屏放在单独的本机目录。以下命令任选一条，输出到新目录。先装 FFmpeg 或项目的 `audio` 扩展，再准备一种本机 OCR 引擎。无音轨录屏可直接使用第一条命令。

```sh
python -m interview_atlas build ../recordings -o ../screen-bank --screen-only --screen-interval 2
python -m interview_atlas build ../recordings -o ../full-bank --screen --offline
python -m interview_atlas migrate ../old-archive -o ../screen-migration --screen --video-root ../recordings
```

- **Screen only / 只读画面**. `--screen-only` skips new audio extraction and speech recognition. Matching transcripts are still read. Without one, the transcript shows a single status line. For a mix of audio-only and video files use `--screen`.
  只读画面时仍会使用同名转写。没有转写时，逐字稿只显示一行处理说明。输入包含纯音频文件时，请用 `--screen`。
- **Audio and screen / 音频与画面**. `--screen` adds visual exercises after the usual transcript, model or reviewed cards. Without paired text, install the speech extra and prepare a local Whisper model before using `--offline`. OCR text stays out of model requests.
  普通建库时，画面题会补入原有问答和手工复盘。没有同名文字时，离线运行需要预装语音依赖并备好本地模型。OCR 文字不会发给语音模型或 Ollama。
- **Migration / 迁移**. Original recordings must still exist. Only local video links inside the legacy folder or the additional `--video-root` directory are scanned. A skipped count includes missing and out-of-scope links. This option does not search by filename. Historical files and counts keep their original meaning. Include the full `--add` set on subsequent migrations.
  迁移时默认只识别旧档案目录内的视频链接。若旧库指向外部录屏，用 `--video-root` 指定允许扫描的目录。缺失、超出范围的链接会跳过并计数，不按文件名猜测。原始快照、历史统计与旧音频不变，再次迁移时带上完整的 `--add` 目录。

| Option · 选项 | Behavior · 行为 |
| --- | --- |
| `--screen-interval 2` | Sample every two seconds. Default 5, range 0.1–3600. For brief pages try 1 second. Sampling can miss short prompts. · 每两秒取样一次，默认五秒。短暂出现的题目可能漏掉，可缩短为一秒。 |
| `--screen-crop 40,80,900,600` | Limit OCR to a rectangle in source pixels, left, top, width, height. It must fit every scanned recording. · 裁剪范围依次为距左、距上、宽、高，单位为像素。应适合每个视频，优先排除聊天栏。 |
| `--ocr-engine auto` | Tries Windows OCR first, then Tesseract on startup failure. Force `windows` or `tesseract` for repeatable results. · 优先尝试 Windows OCR，启动失败再尝试 Tesseract，可显式指定。 |
| `--ocr-language chi_sim+eng` | Windows PowerShell with an installed Windows OCR pack uses the first available requested language. Tesseract on PATH needs all requested packs. Check `tesseract --list-langs`. · Windows 选择首个可用的指定语言，Tesseract 需要所有指定语言包。默认自动选择，英文录屏可单独指定 `eng`。 |

**Review the result / 核对结果**

A synthetic slide reading “Given a list of cube sizes, return the total volume” becomes a coding card with the visible example and sample time. An instruction to use an AI assistant to build a garden planner becomes an AI Coding card. In **Question bank → Coding**, filter by the OCR tag. **View screen** links to the original file at the sampled time. Seeking depends on the browser and video codec. The question remains searchable without that file. Unanswered screen tasks count toward question frequency and stay out of answer rewrites until you add an answer.

例如，给出一组立方体边长、要求计算总体积的题面会生成算法题卡。要求用 AI 编程助手实现园艺规划器的题面会生成 AI Coding 题卡。进入 **题库 → 算法与编码**，按 OCR 标签筛选。点击 **看画面** 回到取样时间。跳转精度取决于浏览器和视频编码，原视频移走后仍能搜索题干。未作答的画面题计入题频，补入回答后才参与回答改写。

Drafts use rules for Chinese and English prompts. Check signs, bounds, symbols, examples and the distinction between requirements and actual output. A nearby spoken instruction can inform classification. This does not recover every problem or prove that code ran. Frames pass through memory. The archive, edits and checkpoints contain private text and may include unrelated on-screen content. Crop before processing, review before sharing and keep all generated data outside repositories.

提取器用中英文规则识别题干，结合邻近口述辅助分类。请校对正负号、边界、样例和运行结果。系统可能漏题或误判，无法据此确认代码已通过。画面通过内存传递。题库、修改文件和缓存仍可能包含私人文字或无关屏幕内容，建议先裁剪，再核对，并把所有输出留在仓库之外。

For another run, keep the same screen flags and add `--reuse ../screen-bank` or use a dedicated build cache from the start. Export edits JSON after manual changes and pass it with `--edits`. A matching scan reuses even a zero-result review. Changed sampling settings trigger a fresh scan. An edited session keeps its corrections and skips previously seen wording. OCR variants can still produce new drafts. After changing an installed engine or language pack under the same name, start a fresh output without reuse to reassess unedited sessions.

重复运行时保留原有画面选项，增加 `--reuse ../screen-bank`，或从第一次建库起使用独立缓存。手工修改后请导出修改 JSON 并用 `--edits` 导入。扫描条件一致时，零结果也可复用。修改取样参数会重新扫描。已编辑的场次保留校订并跳过见过的题干，识别文字变化仍可能产生新草稿。原地替换同名 OCR 引擎或语言包后，若要重扫未编辑的场次，请在全新目录中构建并省略复用选项。

## Review · 复盘校订

Use [sample.review.json](../examples/sample.review.json) as a template. A review file overrides automatic transcript extraction, even when `cards` is empty. A matching browser edit can explicitly replace its cards and summary. A generated empty `.draft.json` is ignored until filled in and renamed to `.review.json`.

以[中文样例](../examples/sample.review.json)为模板。正式复盘文件会覆盖从逐字稿自动提取的问答，哪怕 `cards` 为空。来源匹配的网页修改可以替换其中的卡片和摘要。未识别出问答时生成的 `.draft.json` 仅作模板，填写后改为 `.review.json` 才会生效。

| Field | Meaning · 含义 |
| --- | --- |
| `name`, `date`, `summary` | Optional title, ISO date and review summary · 可选标题、日期和总结 |
| `cards` | Required array · 必填数组 |
| `t` | Start in seconds within the video or transcript, 0 for untimed text alone · 视频或逐字稿内的起点秒数，只有无时间文本时填 0 |
| `q`, `a` | Question and answer · 问题和回答 |
| `topic` | Exact cross-session grouping label · 跨场归组需完全相同 |
| `category` | `fundamentals` / `projects` / `coding` / `scenarios` / `behavioral` |
| `screenTime` | When a spoken turn matches an exercise, its audio keeps its own time. This optional field links to the screen sample. · 口述和画面匹配时，保留原回听时间，另存取样秒数。 |
| `screenKind` | Optional OCR provenance, `algorithm` or `ai-coding` · 可选画面题来源类型 |
| `note` | Optional practice suggestion · 可选复练建议 |
| `mastery` | Optional self-rating of `unknown`, `practice` or `confident` · 可选掌握情况 |

For playback after editing, find the ID in `01-sources/manifest.json`. Copy its exported transcript and review to a new private folder with the recording. Give all three the same original stem as in the example above. Omit any duplicate subtitle. This avoids retranscribing and retains the audio link. Rebuild to a new output, keeping the older version until you have verified the new one.

若校订后还要回听，先查 `01-sources/manifest.json` 内编号对应的原文件。把导出的字幕、复盘文件与原录屏副本放入新的私有目录，按上方目录示例统一主文件名，保留一种字幕即可。这样能复用转写并重新建立音频链接。用新输出目录生成，核对无误前保留旧档。

## Library

Choose a stable folder name outside the checkout. Open the same `index.html` after installing each new version. Use either the first command for a new library or the second for an existing **standard Interview Atlas output**. Keep a separate copy of customized pages. Upgrading replaces the reader, including any manual changes to its code.

请在仓库外选一个固定目录。新建时用第一条命令，已有 **Interview Atlas 标准输出目录** 用第二条命令。更新程序后仍可打开原来的 `index.html`。自定义页面请另行备份，升级会替换阅读器代码。

```sh
python -m interview_atlas build ../my-interviews -o ../InterviewAtlas --library
python -m interview_atlas upgrade ../InterviewAtlas
```

- **Reader.** The default output still embeds data in a single HTML file. A library keeps the editable sessions in `data/library.js`, with a separate script-free snapshot in `atlas-board.html`. Only open trusted copies. Keep the folder together, including media and `01-sources`.
- **Save.** Finish editing a card or summary, then choose **Export → Save to library**. Select the folder containing `index.html` and grant write access. The reader checks the previous contents, writes and verifies a backup, then checks the saved file. Export a copy first if the folder has changed or the browser cannot write it. Board notes, answers and practice drafts are separate.
- **Recover.** Reader backups are `data/backups/index-*.html.bak`. Data backups are `data/backups/library-*.js`. With the page closed, make a separate copy, then restore the relevant file under its original name. A backup in the same folder cannot protect against disk failure.
- **Source revisions.** Upgrade and library reuse compare the data with the original manifest, even if two recordings have the same filename. If the revisions differ, restore the matching files from one archive. Older archives without revision fields use available checkpoints. Without either record, only session IDs can be compared.
- **Rebuild.** To add interviews or regenerate Markdown and report snapshots, use a new output directory with `--library --reuse ../InterviewAtlas` and the complete input collection. Saved edits follow matching source revisions. Explicit `--edits` takes priority for each included session. Keep older outputs until you verify the new result. Upgrade does not import additional inputs or synchronize separate archives.

- **阅读器**　默认仍生成内嵌数据的单页。独立主库使用 `data/library.js` 保存题卡、逐字稿和总结，`atlas-board.html` 保留无脚本概览快照。只打开可信来源的文件，备份整个目录，包括媒体和 `01-sources`。
- **保存**　编辑题卡或总结后，点「导出 → 保存到主库」，选择包含 `index.html` 的目录并允许写入。页面先比对原数据并校验备份，再写入并核对结果。若出现冲突或浏览器不支持写入，请先导出副本。复练概览批注、答题记录和复练草稿单独处理。
- **恢复**　阅读器和数据的备份分别是 `data/backups/index-*.html.bak` 和 `data/backups/library-*.js`。关闭网页，另存当前目录后再将需要的备份恢复到原路径。同目录备份无法防范磁盘故障。
- **来源版本**　升级和复用主库时会核对原始清单中的来源版本，即使两份录音的文件名相同也能区分。版本不符时，请从同一份档案恢复匹配的文件。旧清单未记录版本时会查找对应的检查点，两者都缺少版本依据时只能核对场次编号。
- **重建**　新增面试或更新 Markdown 和报告快照时，保留完整输入集，指定新的输出目录和 `--library --reuse ../InterviewAtlas`。来源版本匹配时自动继承主库中的人工修改。若另传 `--edits`，同场以显式导入的内容为准。核实新结果之前保留旧版。升级阅读器不会新增面试或自动同步多个独立目录。

## Incremental

### Browser edits · 网页校订

The pencil edits a single card. In Sessions, add a card, edit the summary or open the transcript and start a card from a selected line. Time is measured in seconds from the recording start, including fractions. Untimed text without video uses zero. You can remove a card after confirmation without removing the underlying transcript.

点击铅笔可修改一张卡片。进入“场次”可新增卡片、编辑总结，或打开转写并用选中的一行建卡。时间从录制开始按秒计算，支持小数。没有视频且无时间戳时固定为零。删除卡片需要再次确认，原始转写会保留。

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

- Use one strategy per run. `--reuse` reads a previous 0.2, 0.3 or 0.4 archive. Use `migrate` when reusing a migrated archive. `--cache` creates or updates a dedicated private folder bound to one input directory. An interrupted run can reuse finished sessions on retry. Use an empty or new cache, keep it separate from the inputs and output, and run only one writer per cache.
- 每次二选一。`--reuse` 读取已有的 0.2、0.3 或 0.4 档案。复用迁移过的档案时，请使用 `migrate`。`--cache` 在独立私有目录中按场次保存进度，绑定一个输入目录。若中断，可在重试时复用已完成的场次。首次使用空目录或新目录，缓存、输入和输出互相分开，同一个缓存不要同时写入。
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

The frequency detail in Markdown counts exact topics by distinct session and then card count. The offline reader also groups some automatically derived question variants. Same-session follow-ups add cards without adding sessions. Session reviews include a timeline and selected answers to check. The four reports link back to individual turns. Practice priorities use wording such as uncertainty, numerical claims and missing baselines. Suggested rewrites reuse original statements, with prompts in brackets for missing evidence. The length appendix ignores whitespace. The timeline requires two different known dates for a chronological comparison. Check any calculated changes against the original metric, unit and workload.

Markdown 明细按完全一致的主题统计场次和题卡数，离线阅读器还会合并部分自动提取的近似问法。同场追问不增加场次。单场复盘含时间线和待核对的回答。四份报告附有原声定位，复练优先级参考不确定措辞、数字和基准是否明确。改写示例摘选原句，括号内为需要补充的证据。长度明细不计空白字符。成长对照要求至少两个不同且明确的日期。涉及计算的变化量请核对原始指标、单位和负载。

The optional card field `mastery` accepts `unknown`, `practice` or `confident`. The overview counts these self-ratings separately from recommendations. Apply edits and export before closing. Rebuild with the exported JSON to update the report snapshots.

题卡可选字段 `mastery` 分别使用 `unknown`、`practice`、`confident` 表示未自评、待复练、已掌握。首页单独统计本人标记。修改后关闭前请导出，通过 JSON 重建才能更新分析快照。

## Migration

### Before importing · 迁移前

Use a trusted, dedicated local folder. The entry point must contain a JSON data block with ID `knowledge`. Its companion `library.js` must be a JSON assignment to `window.LIBRARY`. Keep the indexed FLAC, TXT, SRT, Markdown session notes and four Markdown reports in place. The importer reads the indexes as data. An isolated HTML file cannot restore the audio or all notes. Use the original source folder if the HTML filename was changed, specifying its file path as the argument to `migrate`.

仅使用本人信任的独立本地目录。入口页须包含 ID 为 `knowledge` 的 JSON 数据块，配套的 `library.js` 使用 `window.LIBRARY` 的 JSON 赋值格式。保留索引对应的 FLAC、TXT、SRT、Markdown 单场复盘和四份报告。导入器按数据读取索引。只有单个 HTML 文件无法恢复全部音频和笔记。如果入口页已改名，可直接将其文件路径传给 `migrate`。

1. Choose a new output outside the input and any shared directory. Allow space for the entire original archive plus an independent audio copy, transcripts and reports. The whole folder is copied, including unindexed files. Hidden files, shortcuts, HTML and indexes may contain sensitive data. External recordings stay in their original locations. The archive only stores links to them. Never open legacy pages or shortcuts from an untrusted source.
2. The importer matches session IDs and checks question counts, original questions, answers, notes, tags and timestamps across the indexes. Broken media references for original video are counted separately. Inconsistent indexes, missing required files, symbolic links and reparse points stop migration. Fix the source in a separate copy, then retry.
3. `legacy-original` holds the unchanged file contents. `01-sources/legacy-files.json` records relative names, sizes and SHA-256 digests. `verify` checks every preserved file. Add `--source` to compare against the original directory as well. Verification covers regular file contents. It excludes access permissions, extended metadata and external videos. Legacy Markdown links in the new reader are converted to local replay actions. Known local files and navigation targets stay clickable. Unrecognized or external links remain plain text. The original formatting remains in the snapshot.
4. Review the migrated dashboard, self-ratings, audio links, historical and current reports. Verify the downloads before closing the page. Keep the original files.

1. 输出目录必须新建在输入目录之外，避免共享目录。预留整个旧档案加一份独立音频、字幕及报告所需空间。旧目录整体复制，包括未被索引的文件。隐藏文件、快捷方式、网页和索引也可能包含隐私。外部视频只有链接，没有额外备份。请勿打开来历不明的旧网页和快捷方式。
2. 迁移按编号对应场次，交叉核对题数、原问题、回答、建议、标签和时间。无法打开的原视频单独计数。索引冲突、必需文件缺失、符号链接或重解析点都会中止迁移。建议在另一份副本中修复后重试。
3. 原始文件内容保存在 `legacy-original`。`01-sources/legacy-files.json` 记录相对路径、大小和 SHA-256 摘要。`verify` 逐个检查副本，指定 `--source` 时还会对比原目录。校验覆盖普通文件内容，不包括访问权限、扩展元数据和外部视频。新阅读器将旧稿时间链接改为本地回听操作，已核验的本地文件和页面跳转可点击，不识别的链接和外部链接以文字展示，原始排版保留在副本中。
4. 请核对首页、掌握情况、回听、历史与新版报告。关闭网页前确认已导出所需修改，并继续保留原件。

### Add new interviews · 合并新面试

```sh
python -m interview_atlas migrate ../old-archive -o ../migrated
python -m interview_atlas verify ../migrated --source ../old-archive
python -m interview_atlas migrate ../old-archive -o ../combined --add ../my-interviews --reuse ../migrated --edits ../interview-atlas-edits.json
```

In the third command, supply the full separate input collection to `--add`. Include all previous additions even on a run without new interviews. Omit this option only when there are no additions to retain. A migration with `--reuse` checks previous session IDs before copying media. If any are missing, check filenames and both input directories. Use `--allow-omissions` only if the smaller output is deliberate. Omit `--edits` when there is no exported JSON. Keep using `migrate` with the same legacy input and `--reuse` the last archive to carry forward compatible edits. The original snapshot is copied and checked on each run. Additional recordings support the usual speech and extraction settings. For earlier Interview Atlas outputs without the six-folder source format, use `build` with the original inputs instead.

第三条命令中，`--add` 指向独立的新面试输入目录，包含希望继续保留的全部新增场次。即使本次没有新增也要包含此前追加的场次。只有不需要保留任何追加场次时才可省略。迁移复用上次档案时会在复制媒体前核对场次标识。若缺少场次，请检查文件名和两个输入目录。仅在有意生成精简档案时使用 `--allow-omissions`。未导出修改时可省略 `--edits`。后续继续使用同一旧档案执行 `migrate`，并用 `--reuse` 指向上一版以继承来源匹配的人工校订。每次都重新复制并校验原件副本。新增录屏沿用常规语音和提取选项。若是早期 Interview Atlas 输出且没有上述六目录旧格式，请对原始输入使用 `build`。

## Continuity

**Source lines.** Start a card from the transcript to select the exact line, particularly when the same question occurs twice. A resolved untimed or same-start line can carry an optional `sourceRef` in exported cards and a `line` parameter in links. These refer to a line number and a check value for the text and time. Leave them unchanged when editing the prompt. Changing the timestamp selects a new source. Rebuild with the matching transcript and the latest edits JSON.

**原文定位。** 相同问题反复出现时，先选中对应的转写行，再从该行建卡。已定位的无时码或同起点题卡可带有 `sourceRef`，链接中有对应的 `line` 参数，用行号和文本、时间的校验值核对原句。改题干时请保留这些值。修改起点会重新定位。重建时请使用匹配的转写和最新修改 JSON。

**Links and history.** Open the edited HTML before downloading documents if you want links to that copy. When an old link has only a time and card number, an edited HTML copy checks the original question order saved before the first edit. An independent rebuild without that snapshot can leave same-time questions ambiguous. Save a fresh link from the correct line. Back and Forward remember the selected question and comparison in the same tab. Reloading discards that private navigation state.

**链接与历史。** 若想让文档指向编辑副本，请先打开该副本，再下载文档。只有时间和题序的旧链接，会在 HTML 副本中按首次编辑前保存的原始顺序定位。独立重建的档案若缺少原序快照，可能无法区分同刻的题，请从正确的原文行重新收藏。当前标签页内前进和后退可恢复选题和对照组，刷新后不再保留这部分私人浏览状态。

**Migration checks.** The CLI lists the original inventory check, the question index result at import, and the comparison of TXT and SRT cues with the reader separately. A text or time difference can reflect an intentional correction. Both versions are kept. Review the affected sessions under Manage data and use `verify` to repeat the attachment comparison. A backup verification alone cannot tell which wording is accurate.

**迁移核对。** 命令行分别报告原件副本校验、迁移时题目索引的核对结果，以及 TXT 和 SRT 与阅读器逐段对照的结果。文字或时间差异可能来自人工校订，两份内容都会保留。在数据管理中查看受影响场次，用 `verify` 可重新比对附件。原件副本一致不能证明转写准确。

**Conflicts.** If another tab edits a comment, resolve each pending draft separately. Save a copy or discard the draft before closing the tab. Session storage can recover drafts after a reload when available. Only saved notes belong in a backup. If a repeated passage has changed, confirm its destination before including the note in a reply.

**评论冲突。** 其他标签页修改同一评论后，可逐条处理未决草稿。关闭标签页前请先另存或放弃。会话存储可用时，刷新后可以恢复草稿。导出的批注备份只包含已保存的内容。遇到同文段落变动时，请核对标注归属后再汇总回复。

## Reader

### Search, listen and rehearse · 检索、回听与复练

Search the question bank with space-separated terms, including session names. The session and keyword filters apply to card and transcript results. Category, topic, original tag and rating narrow the cards only. Old Chinese category names also work. A result opens the matching timestamp. The density strip represents characters per interval, not audio volume. Speed stays in effect when switching sessions in the current tab. Use the bottom bar to return to playback or stop it.

题库可输入场次名和多个关键词，以空格分隔。场次与关键词同时作用于题卡和转写，分类、知识点、原始标签和掌握情况只筛选题卡。旧分类名仍可搜。点击命中结果可回到原时间。密度图按各时间段的转写字数计算，不代表音量。同一页面内切换场次会保持倍速，可用底部播放条返回或停止播放。

Choose **Read multiple** to keep several answers open. Selecting transcript results keeps that view as you change keywords or sessions. A new category clears an incompatible topic. Changing sessions clears the original tag and any topic absent from the selected interview. An explicit session stays selected even when a search has no hits. Switch to all interviews to widen it. Transcript results support 40-line pages, batches of 100 or an entire selected session. Open a question or a line silently to read the surrounding text. To read another answer in the same interview while listening, open it silently and turn following back on when ready. Seeking in silence also preserves the resume point. Pause and close the transcript to resume later from the bottom bar in this tab. If playback fails, open the audio file directly or retry.

选择「多题阅读」可同时展开多道题。选择逐条转写后，换词或切换场次仍显示转写。切换分类会清除不适用的知识点，切换场次会清除原始标签及新场次没有的知识点。指定场次后，搜不到内容也会留在该场，需要扩大范围可主动切换到全库。逐条转写可按页阅读，每页 40 条、每批追加 100 条或一次显示整场。点「看原文」或「看上下文」可静默阅读。听音频时查看同场其他答案会暂时停止文字跟随，读完可重新开启。静默拖动进度条也会保留位置。暂停后关闭转写，可从本标签页底部续听。播放失败可直接打开音频文件或重试。

Bookmark a category, topic, session review or report. Searches stay in memory for Back and Forward in the current page and clear on reload. Topic positions can change if you rebuild with different inputs. Place downloaded category, report and session Markdown **next to the HTML reader you downloaded them from**. Leave generated Markdown in its numbered folders. Category files link to the first example in each topic, individual exchanges, session reviews, the home page, frequency report and practice.

可将分类、知识点、单场复盘或报告加入书签。用浏览器前进和后退时可找回当前页面内的搜索词，刷新后搜索词清空。更换输入重建后，知识点的位置可能变化。网页下载的分类、报告、单场复盘 Markdown 要放在**提供下载的 HTML 文件旁**。生成时写入编号目录的 Markdown 请保留原位置。分类文件含各章首题、逐题回听、单场复盘、首页、高频统计和复练入口。

Every newly generated session review covers all extracted cards. Local rules identify possible evidence, select sentences in their original order and suggest exercises. They can miss a negation or a speaker change and cannot reproduce individual editorial judgment. Check dates, numbers, wording, and speaker attribution before using an answer. Changing the question, answer or category flags an untouched automatic suggestion for refresh. Export edits and rebuild for a fresh draft. Manually changed notes take precedence.

新建单场复盘覆盖已提取的所有题卡。本地规则从回答中选取原句，保留先后顺序，给出核实方向和练习。它仍可能漏判否定或说话人切换，精编需要本人复核。使用前请核对日期、数字、表述和说话人。改动问题、回答或分类时，未改过的自动建议会标为待更新。导出题卡修改 JSON 后重建即可刷新，人工改过的备注优先保留。

In a migrated reader, a keyword search from a category or topic starts across all sessions. Select **Keep filters** to narrow it. Explicit session, tag and rating choices take priority. The default transcript view shows the whole selected interview without a query, otherwise batches of 100. You can switch to 40-line pages. The directory counts distinct sessions per original tag separately from topic counts. Downloaded analysis and review links retain fractional seconds.

迁移后，分类或知识点页面输入关键词默认查全库，选择「当前筛选」可缩小范围。明确指定的场次、标签和自评优先。无搜索词时单场默认展示全文，其他情况默认每批 100 条，可切换到每页 40 条。目录按原始标签去重统计覆盖场次，另列知识点统计。分析和复盘导出的回听链接保留小数秒。

### Local files and navigation · 本地文件与导航

Search while typing on a wide page. Clear the search to return. Switch between **Search all** and **Keep filters** in the bank. The first 40 answers open in multi-card mode. Use the session table to compare rounds. Each audio row has a player. If a local download opens a new tab, use the browser’s **Save link as** command. **Current clip** links retain the session ID, playback time and a line reference when available. This distinguishes overlapping lines with the same start time. They open silently. Viewing context while listening to the same session keeps playback going. Switching sessions pauses by default. Enable **Keep playing across sessions** for continuous playback.

在首页等宽页输入即可检索，清空后返回。题库可切换全库与原筛选范围，多题阅读默认展开前 40 题。单场复盘内可展开场次总览表。音频表每行都能播放，本地下载若打开新标签页，可右键选择「链接另存为」。「当前片段」保留场次、时间和可用的转写行标识，便于区分起点相同的多行。打开时静默定位。同场边听边看原文会继续播放，切场默认暂停，可开启「切场续播」。

Rebuilds write four root Markdown files and a session CSV. With an imported `复练清单.md`, the root copy keeps its order and points to the new reader. A fifth file, `自动复练清单.md`, contains automatic suggestions. Otherwise the default checklist holds the suggestions. Category exports include original tags when available, chapter counts and a link to the original practice checklist if present. The separate practice queue and current worksheet remain available. Local recordings get Windows URL shortcuts and a directory in `01-sources/recordings`. Moving the media can break these links. Treat the entire archive as private. Browser edits require export and rebuild to update files on disk.

重建默认写入四份 Markdown 和场次 CSV。迁移时如有人工稿，根目录的 `复练清单.md` 沿用人工顺序，回听链接指向新版，自动推荐另存为第五份文件 `自动复练清单.md`。没有人工稿时只生成一份复练清单。分类导出含已有的原始标签、各章题数，迁移过人工复练清单时可直达原件。新版复练队列和当前清单仍保留。可访问的本机录屏在 `01-sources/recordings` 有 Windows 快捷方式和索引，移动录屏可能使链接失效。整个输出目录都应私下保管。网页改题后需要导出修改并重建才能更新磁盘文件。

The imported board may include links to the original authors’ GitHub projects in its footer. These open externally only when clicked. Internal links can be copied or opened in a new tab. New tabs read the saved HTML. Export your edits first to see in-memory changes there.

历史概览的页脚可保留原作者的 GitHub 项目链接，点击后才会访问外部站点。站内链接可复制或另开标签。新标签读取磁盘上的网页，若要带上本页尚未保存的题卡修改，请先导出编辑版网页。

### Private annotations · 私人批注

Open **Review board** for the current analysis or the imported panels. Select a theme, comment on a panel, or mark a passage as a suggestion, keeper, question or concern. Copying a reply only prepares text. Nothing is sent. The browser stores notes for this page when permitted. Export notes before moving the archive, clearing storage or switching profiles. Keep the backup private because it can include quoted text. Practice drafts stay in memory. Card edits, board notes and the HTML archive have separate exports.

「复练概览」可以在本次分析和导入的历史面板间切换，可换主题、写面板评论、将段落标为建议、保留、疑问或关注。复制回复只生成文字。浏览器允许时会在本地保存批注，移动目录、清理存储或切换配置前要导出批注 JSON。备份含引用片段，请私下保存。复练输入只在内存里。题卡修改、面板批注、网页副本分别导出。

For older notes at the same path, choose **Review saved notes** and check the source before importing. Current backups check session revisions and can be restored after adding interviews. For a conflict, choose the local version, the backup or both. Reattach quotes that no longer match. Tabs coordinate writes using Web Locks where available. With restricted browser storage or no Web Locks, avoid parallel edits and export a backup.

同一路径升级后，可点「核对旧版批注」预览并确认来源。新版备份按场次校验来源，追加面试后仍可恢复。版本冲突时可选择保留本地、采用导入或两版都保留。已失配的引文可以重新关联。多标签写入使用浏览器的 Web Locks。若浏览器不支持或限制本地存储，请避免并行编辑并及时导出备份。

Panel comments save as you type if browser storage is available. Cancel restores the previous text. New boards default to clean printing. On migrated boards, check the print option before sharing. Attached marks print by default, while panel comments stay private. The original theme resets on reload unless you choose to remember it. Clearing an imported panel comment removes it. Cancel restores it. Disable annotation mode to read without editing. Reply summaries support grouping by panel or by comments and annotations. A legacy transfer without an archive ID cannot prove its origin. Check the destination and preview before accepting. The static five-panel fallback works without JavaScript. Use the path-adjusted source download beside the reader to follow links. Check **Unmatched legacy notes** for entries you can reattach manually. They remain in the notes export.

浏览器允许本地存储时，面板评论随输入保存，取消可恢复原文。新建概览默认打印净稿。迁移的旧概览默认打印已关联的标注，面板评论始终不打印。对外提供前请选择净稿。旧概览默认使用原主题，可选择记住设置。清空旧面板评论即移除，取消可恢复。可关闭标注模式专心阅读。回复可按面板或按评论与标注分组。旧包缺少档案标识时无法自动判断归属，请核对目标和预览再确认。未匹配的条目可手动关联，导出时也会保留。禁用 JavaScript 仍能阅读静态五面板。要在根目录使用源稿中的链接，请选补全路径版并与网页同级保存。

New backups identify imported panels by their original IDs. Check uncertain older positions before using them. Unmatched passages are kept for reattachment and excluded from the classic reply. Some legacy templates also contain selectable answers, TeX source, code lines and diagrams. The importer retains answer choices and can transfer saved selections. Only basic SVG shapes and labels are rendered. Scripts, external images and custom styling are not imported. Use the original files for the exact appearance. Check the preview before replacing answers.

新版备份按旧面板的稳定 ID 关联批注。仅有旧序号时，请核对归属。失配标注保留待重挂，旧版格式回复会排除失配项。部分旧模板还有选择题、公式原文、代码块与图表。可随批注迁移答题记录，导入前请核对预览。图表只读取基本 SVG 图形和文字，不引入脚本、外部图片和自定义样式。精确排版以保留的原件为准。

1. If you saved notes on the earlier six-folder review board, open **Manage data → Local transfer guide**. Drag the green link to your bookmarks bar. Open the original board at its original location in the same browser profile. Activate that bookmark on the local page and save the notes file privately.
2. Open **Review board** in the new archive and import the JSON. Confirm the import after reviewing the prompt. Verify your comments and marks. Remove the temporary bookmark. The exporter reads only the current board’s two note entries. It leaves the originals untouched and cannot recover cleared storage.
3. For future moves, export the board’s own JSON, then import it into an archive containing the original sessions. Recheck references after changing the source material.

1. 如果在六目录旧版的复练概览里存过批注，先打开「数据管理 → 打开本地迁移工具」。把绿色链接拖到书签栏。在原浏览器配置中打开原位置的旧概览，点击刚才保存的书签，将批注文件保存在私人目录。
2. 在新版「复练概览」导入 JSON，阅读提示并确认。核实评论和标注后移除临时书签。导出工具仅读取这一旧页面的两项批注记录，保留旧记录，无法找回已清空的浏览器存储。
3. 此后迁移请使用概览自带的批注 JSON 导出功能，导入目标需包含原有场次。原材料有变化时需核实引用。

The generated compatibility pages forward legacy URLs to the new reader. The original URLs still open the old archive. To use an existing bookmark with the new reader, point it at the matching filename in the new folder while preserving the fragment. An original video outside the folder still requires its original local path.

新目录中的同名兼容入口会将旧地址转到新版。旧目录里的书签仍会打开旧页面。使用新版时，将书签路径指向新目录下同名文件并保留井号后的内容。外部原视频仍需留在原位置。

## Troubleshooting · 排错

- If model loading fails offline, point `--model` to an existing converted faster-whisper directory. If CUDA is unavailable, use `--device cpu`. For media already paired with text, install only FFmpeg.
- 离线加载失败时将 `--model` 指向已有的 faster-whisper 模型目录，CUDA 不可用时选 `--device cpu`。已有配对文字时仅需要 FFmpeg。
- A failed batch does not publish a partial archive. A configured work cache retains completed sessions. Check the progress line, ambiguous stems, UTF-8 encoding, audio track and disk space. Retry with a small input directory first.
- 失败的批次不会生成半成品档案。已指定的工作缓存会保留完成的场次。请检查进度提示、重名、UTF-8 编码、音轨和磁盘空间，先用小目录重试。
- If playback fails, open `index.html` in a browser with local AAC support and keep `02-audio` next to the page. A Markdown viewer may block links to local HTML.
- 回听失败时，用支持本地 AAC 的浏览器打开 `index.html`，确认 `02-audio` 与页面同级。部分 Markdown 阅读器会阻止打开本地 HTML。
