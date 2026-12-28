[English](README.md) · [简体中文](README.zh-CN.md)

# Interview Atlas · 个人面试知识库

面试录屏攒了一文件夹，想知道同一道题几轮下来答得怎么样？一次整理成离线知识库，就能搜索问题、并排对照历次回答，点时间戳回听原声。

![三场虚构面试的同题对照，区分搜索耗时的中位数和 P95。](docs/demo.png)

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

看到 `3 sessions, 12 cards` 后，用浏览器打开 `../atlas-demo/index.html`。首屏 **Search latency** 并排列出两次回答，点击 **Compare** 可以换入第三次。究竟快了 40% 还是 60%？看看两次说的分别是哪一个指标。点击 **Practice topic**，先自己回答再看原答案。练习输入只保留在当前页面里。

导航栏可切换简体中文和英文。演示全部虚构，只含文字，点击时间戳可查看上下文。导入录屏后还可以定位到原声。

## 处理自己的资料

请在仓库外准备单独的本地输入目录，只放可信且需要处理的资料。程序递归读取子目录，每次需指定**尚不存在的输出目录**，原文件保留在原处。

| 输入 | 处理方式 |
| --- | --- |
| UTF-8 编码的 TXT、SRT 或 VTT | 可检索全文。相邻的 `问：` / `答：` 或 `Q:` / `A:` 行还会生成问答卡。 |
| 录屏和同名转写 | 用 FFmpeg 提取音频，复用已有文字。 |
| 只有录屏 | 提取音频并用 faster-whisper 本地转写。即使无法识别问答，全文仍可检索。 |
| 同名 `.review.json` | 使用手工提供的卡片、摘要和主题，保留校订结果。 |

先试试[中文字幕](examples/sample.srt)和[复盘样例](examples/sample.review.json)。第一条命令会生成 1 场、2 张卡片。处理自己的转写时，将 `../my-interviews` 换成实际输入目录。

```sh
python -m interview_atlas build examples -o ../atlas-example
python -m interview_atlas build ../my-interviews -o ../atlas-notes
```

处理录屏建议在虚拟环境中执行下方命令。语音依赖包含备用 FFmpeg。首次按名称加载模型可能下载权重。完全离线使用时，请预装依赖，并用 `--offline --model ../models/whisper-small` 指向已有的 faster-whisper 模型目录。

```sh
python -m pip install ".[speech]"
python -m interview_atlas build ../recordings -o ../atlas-audio --language zh
```

默认使用 CPU，去掉 `--language` 可自动识别语言。已有同名转写时，系统 FFmpeg 或 `python -m pip install ".[audio]"` 即可。详见[输入格式、校订与排错](docs/guide.md)。

## 从逐字稿到个人题库

1. **核对问答边界。** 本工具的语音识别不区分说话人。默认只配对有明确标签的相邻问答。也可选用[本机 Ollama 模式](docs/guide.md#ollama)为无标签的转写生成草稿，逐条回听确认。
2. **统一同题名称。** 不同问法填写完全相同的 `topic` 即可对照。文件名以 `YYYY-MM-DD` 开头，或在复盘文件里写入日期，成长轨迹只比较有日期的场次。
3. **校订后重新生成。** 将输出中的 `03-transcripts` 复制到私有工作目录，编辑同名复盘文件，以该目录为输入生成新版本。需要保留回听功能时，参照指南把校订文件、原始媒体和字幕按同一主文件名配对。

### 档案目录

| 目录 | 内容 |
| --- | --- |
| `01-sources` | 相对来源标识和处理方式 |
| `02-audio` | 从媒体提取的单声道 M4A |
| `03-transcripts` | 文本或字幕，以及可编辑的复盘 JSON |
| `04-reviews` | 每场一份 Markdown 复盘，附原文定位链接 |
| `05-question-bank` | 基础知识、项目深挖、算法手写、场景设计、行为面试 |
| `06-analysis` | 按不同场次统计的高频主题、待复练清单、回答长度、同题时间线 |

[使用指南](docs/guide.md)说明了统计口径。工具不会自动判定事实真伪或给出录用评分。迁移档案时，请将六个目录和 `index.html` 一起保留。

## 隐私与贡献

档案包含**未加密的面试内容**，HTML 内也嵌入了文字。请私下保存，避开共享或同步目录。只处理获准使用的素材，不要在 Issue 中上传真实逐字稿、个人录屏或生成的页面。阅读器从本机打开，无需联网。可选模型的安装和本机服务另有要求。

[贡献说明](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
