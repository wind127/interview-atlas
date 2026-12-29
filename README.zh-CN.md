[English](README.md) · [简体中文](README.zh-CN.md)

# Interview Atlas · 个人面试知识库

面试录屏攒了一文件夹，想知道同一道题几轮下来答得怎么样？一次整理成离线知识库，就能搜索问题、并排对照历次回答，点时间戳回听原声。

![三场虚构面试的首页概览，推荐复练如何区分搜索耗时的中位数和 P95。](docs/demo.png)

## 快速开始

```text
请按 https://github.com/wind127/interview-atlas 的 Quick Start 在本机新目录生成虚构演示，验证共 3 场、12 张卡片且页面显示 Search latency，并返回 index.html 的路径。
```

需要 Git 和 Python 3.10 以上版本（含 3.10，命令也可用 `python3`）。演示只用标准库，无需账号、密钥、付费服务、模型或服务器。

```sh
git clone https://github.com/wind127/interview-atlas.git
cd interview-atlas
python -m interview_atlas demo --output ../atlas-demo
```

看到 `3 sessions, 12 cards` 后，用浏览器打开 `../atlas-demo/index.html`。首页用 **Search latency** 演示一个常见问题。同一项优化，究竟快了 40% 还是 60%？展开 **Suggested rewrite** 或点击 **Compare answers**，核对两次回答说的分别是哪个指标。复练时可以先作答，再看上次的回答。

点导航栏的「中文」或「English」切换语言。用当前源码生成的阅读页会在浏览器允许时记住选择，本地只保存语言代码。没有已保存的选择时，新档案默认英文，迁移的旧档案默认中文。即使浏览器限制本地存储，也能在当前页面切换语言。

演示全部虚构，只含文字，时间戳可查看上下文，导入录屏后还可定位原声。可以按场复盘、给题卡自评，或在本地查看高频问题、优先复练、表达改写和成长轨迹四份报告。掌握情况由本人标注，自动分析采用本地规则，需要回听核实。

## 升级后继续使用同一份主库

v0.4.7 支持按招聘阶段筛选。1 至 6 月归为实习，7 月 1 日至 12 月归为秋招，缺少有效日期的场次单列为「待核实」。场次列表、检索、同题对比和复练会跟随选择。综合报告与复练概览仍覆盖全库。

想保留同一个书签，可以先用快速开始生成的虚构演示试一次。执行下面的命令后，重新打开原来的 `../atlas-demo/index.html`。

```sh
python -m interview_atlas upgrade ../atlas-demo
```

首次升级会备份原入口，将内嵌数据分离到 `data/library.js`。以后升级只更新阅读器。新建时可给 `demo`、`build` 或 `migrate` 加上 `--library`。支持本地写入的浏览器可用「导出 → 保存到主库」，自动备份后写入修改。其他浏览器仍可导出 HTML 或 JSON。请将整份目录仅保存在本机。[查看备份、冲突和重建说明](docs/guide.md#library)。

## 用 0.4.7 复盘一场面试

- **找回原话。** 在题库按场次或原始标签筛选，切换题卡和逐条转写，点击结果回听。密度图标出转写分布与问题位置，收起播放器后可边听边浏览。
- **逐题练习。** 单场复盘保留每道题的原问原答，另列回答思路、改写草稿和追问练习。括号内的事实需要本人补充或核实。复练后可返回原来的筛选列表。
- **记录反馈。** 在五个面板的「复练概览」中标注段落、写评论、复制汇总。换浏览器或重建前，请单独导出私人批注 JSON。题卡修改另行导出。

当多道题起点相同或逐字稿没有时码时，阅读器会将已定位的题卡与原文行关联，改题和重建后仍可追溯。迁移后可在「数据管理」核对 TXT、SRT 与网页转写的差异。关闭标签页前请先处理冲突草稿。详见[定位与恢复说明](docs/guide.md#continuity)。

可在首页直接搜索，也可另开标签页检索与回听。选择「多题阅读」可同时展开多道题，点「当前片段」可收藏时间点。下载的 Markdown 请放在网页旁边，方便打开文中的来源链接。关闭 JavaScript 后仍能阅读概览的五个面板。新建概览默认打印净稿，旧版迁移的概览默认带上已关联的标注。对外提供前请选净稿。面板评论不打印。

时间点落在两句话之间时，页面会滚到下一句，等读到那句再高亮。听同场录音时可查看另一题原文，再恢复跟随。逐条转写可选每页 40 条、每批追加 100 条或一次显示整场。

## 从录屏提取算法题和 AI Coding 题

面试官只在屏幕上展示题目时，可用本机 OCR 提取题干、样例和约束，自动归入 **题库 → 算法与编码**。通过 **OCR · Algorithm · 算法题** 或 **OCR · AI Coding** 标签筛选，点击 **看画面** 回到原视频核对符号。

准备好 Windows OCR 对应语言包，或将装有语言数据的 Tesseract 加入 PATH。系统已有 FFmpeg 时可省略第一条命令。输入目录只放要处理的录屏。

```sh
python -m pip install ".[audio]"
python -m interview_atlas build ../recordings --screen-only -o ../screen-bank
```

打开 `../screen-bank/index.html#bankA` 查看结果。这个模式适用于静音视频，不运行语音识别。完整建库或迁移时加 `--screen`，可同时保留音频、转写与画面题。程序不保存截图，但草稿可能含私人文字，也可能漏掉短暂出现的题面。详见[裁剪、语言、迁移与增量处理](docs/guide.md#screen-ocr)。

## 迁移旧档案

如果你有包含 `我的面试档案.html`、`library.js` 和六个资料目录的完整旧档案，请将下方 `../old-archive` 换成旧目录，输出选在非共享位置。这一格式与 Interview Atlas 0.1、0.2 版的输出不同。

```sh
python -m interview_atlas migrate ../old-archive -o ../migrated
python -m interview_atlas verify ../migrated --source ../old-archive
```

有人工清单时，`复练清单.md` 保留原分节与选点，自动推荐单列在 `自动复练清单.md`。同一路径升级后，可在「复练概览」点「核对旧版批注」。导入备份遇到版本冲突时可保留两版。

打开 `../migrated/index.html` 即可使用。人工报告及单场复盘原文与新版分析分开保留。迁移会完整复制并校验旧目录的所有文件，另复制一份音频供新版回听。旧目录之外的原录屏仍按本机路径引用，请保留原件。详见[格式、空间要求、追加面试与校验](docs/guide.md#migration)。

生成的兼容入口支持旧报告、复盘、分类和时间戳书签。旧浏览器中保存过评论或标注时，请打开「数据管理 → 打开本地迁移工具」。详见[回听、批注迁移和限制](docs/guide.md#reader)。

迁移后的总目录同时列出原始标签覆盖场次和各知识点题量。切到另一场时，播放器默认暂停上一场，可主动打开「切场续播」。每次重新迁移都要用 `--add` 提供此前追加的全部资料，即使本轮没有新增。若本次输入缺少 `--reuse` 中的场次，迁移会在复制媒体前停止。

## 处理自己的资料

请在仓库外准备单独的本地输入目录，只放可信且需要处理的资料。程序递归读取子目录，每次需指定**尚不存在的输出目录**，原文件保留在原处。

| 输入 | 处理方式 |
| --- | --- |
| UTF-8 编码的 TXT、SRT 或 VTT | 可检索全文。相邻的 `问：` / `答：` 或 `Q:` / `A:` 行还会生成问答卡。VTT 中的 `<v Q>Why?</v>` 会转成 `Q: Why?`。 |
| 录屏和同名转写 | 用 FFmpeg 提取音频，复用已有文字。 |
| 只有录屏 | 提取音频并用 faster-whisper 本地转写。即使无法识别问答，全文仍可检索。 |
| 同名 `.review.json` | 使用手工提供的卡片、摘要和主题，保留校订结果。 |

**先试内置样例。** 在仓库根目录运行下方命令，只用[中文字幕](examples/sample.srt)和[复盘样例](examples/sample.review.json)生成独立档案，无需准备个人资料。

```sh
python -m interview_atlas build examples -o ../atlas-example
```

打开 `../atlas-example/index.html`，核对是否有 **1 场面试、2 张卡片**。这份小档案与快速开始里包含 3 场面试的演示相互独立。

**需要处理自己的转写时**，再将 `../my-interviews` 换成专用输入目录。程序会一并读取子目录中所有支持的文件。

```sh
python -m interview_atlas build ../my-interviews -o ../atlas-notes
```

处理录屏建议在虚拟环境中执行下方命令。语音依赖包含备用 FFmpeg。首次按名称加载模型可能下载权重。完全离线使用时，请预装依赖，并用 `--offline --model ../models/whisper-small` 指向已有的 faster-whisper 模型目录。

```sh
python -m pip install ".[speech]"
python -m interview_atlas build ../recordings -o ../atlas-audio --language zh
```

默认使用 CPU，去掉 `--language` 可自动识别语言。已有同名转写时，系统 FFmpeg 或 `python -m pip install ".[audio]"` 即可。详见[输入格式、校订与排错](docs/guide.md)。

## 校对问答并保留修改

1. **回到原文核对。** 默认 `--extract auto` 会识别中英文标签、无标签问答、追问和跨段回答。自动推断的卡片带有“待核实”提示，请对照原文或回听确认说话人和答案边界。使用 `--extract labels` 可只提取严格相邻的带标签问答。也可选用[本机 Ollama 模式](docs/guide.md#ollama)。
2. **在网页里改。** 点击问题旁的铅笔，修改提问、回答、时间、分类、主题和复练建议。进入“场次”可新增卡片或编辑总结。相同主题名的卡片可以跨场对照。文件名以 `YYYY-MM-DD` 开头或在复盘文件中填写日期，即可纳入时间线。
3. **关闭前导出。** “保存到当前页”仅更新当前标签页。点击“导出 → 下载编辑版 HTML”，将副本与原 `index.html` 放在同一目录即可继续回听。选择“导出修改 JSON”可以在重建时同步更新 Markdown、题库和统计。请确认文件下载完成再关闭页面。两种导出均不包含复练输入的草稿。

### 新增面试时复用旧结果

保留 `../my-interviews` 中需要继续归档的所有输入文件。按上文完成首次建库后，将新面试放入同一目录，把导出的 JSON 存为 `../interview-atlas-edits.json`。未在网页修改时可省略 `--edits` 及其文件名。

```sh
python -m interview_atlas build ../my-interviews -o ../atlas-next --reuse ../atlas-notes --edits ../interview-atlas-edits.json
```

`Reused` 一行分别显示复用的音频、转写和复盘数量。下次以 `../atlas-next` 为旧版，来源匹配时会继承已导入的人工修改。移出输入目录的场次不会出现在新版本中。0.1 版档案需要先完整构建一次，生成新版记录。

第一次处理大批录屏时，可从一开始就使用 `--cache ../private-cache` 代替 `--reuse`。中断后重试同一命令，已完成的场次可以复用。缓存和档案都有未加密的文字和音频，请私下保存。详见[增量与冲突处理](docs/guide.md#incremental)。

### 档案目录

| 目录 | 内容 |
| --- | --- |
| `01-sources` | 来源标识、原视频入口、时长、大小及增量复用记录 |
| `02-audio` | 从媒体提取的单声道 M4A |
| `03-transcripts` | 文本或字幕，以及可编辑的复盘 JSON |
| `04-reviews` | 每场一份 Markdown 复盘，附原文定位链接 |
| `05-question-bank` | 基础知识、项目深挖、算法手写、场景设计、行为面试 |
| `06-analysis` | 按不同场次统计的高频主题、待复练清单、回答长度、同题时间线 |

[使用指南](docs/guide.md)说明了统计口径。工具不会自动判定事实真伪或给出录用评分。网页和清单可包含本机原视频的绝对路径，请私下保存。迁移时保留所有目录与 `index.html`，外部视频链接仍依赖原位置。

## 隐私与贡献

档案包含**未加密的面试内容**，HTML 内也嵌入了文字。请私下保存，避开共享或同步目录。只处理获准使用的素材，不要在 Issue 中上传真实逐字稿、个人录屏或生成的页面。阅读器从本机打开，无需联网。可选模型的安装和本机服务另有要求。

[贡献说明](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
