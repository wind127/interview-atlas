# Contributing

Use invented examples in code, screenshots, issue reports and tests. Keep all inputs and outputs outside your clone. Check staged content carefully, including images, filenames, commit identity and metadata.

仅使用虚构示例。请在仓库外保存输入与输出。提交前核对图片、文件名、署名、元数据和实际暂存内容。

```sh
python -m unittest discover -s tests -v
python -m interview_atlas demo -o ../atlas-check
python -m interview_atlas build examples -o ../atlas-check-zh
```

The FFmpeg integration test skips if neither system FFmpeg nor imageio-ffmpeg is available. Speech and local chat tests use doubles. For UI changes, check both languages, small screens, transcript-only sessions, practice mode and an audio deep link using synthetic material. Keep both READMEs aligned.

未安装 FFmpeg 或 imageio-ffmpeg 时会跳过音频集成测试。转写与对话模型的单元测试使用模拟结果。界面修改请检查中英切换、窄屏、纯转写、复练、合成音频定位，并同步更新两版首页。

Run the editor round trip with Node.js, Playwright and Chromium. Set `ATLAS_BROWSER` to a local Chrome or Edge binary to skip the browser download. Set `PYTHON` if your Python command has another name. This test generates fictional transcripts, edits cards, downloads both formats and uses the exported JSON to rebuild the archive.

网页端到端测试需要 Node.js、Playwright 和 Chromium。已有 Chrome 或 Edge 时可将 `ATLAS_BROWSER` 设为浏览器可执行文件路径，跳过浏览器下载。若 Python 命令不同，请设置 `PYTHON`。测试会生成虚构转写、修改卡片，下载两种格式，并用导出的 JSON 重建档案。

```sh
npm install --no-save --ignore-scripts playwright@1.62.1
npx playwright install chromium
node tests/browser.cjs
node tests/reader.cjs
node tests/overview.cjs
node tests/compat.cjs
node tests/search.cjs
node tests/playback.cjs
node tests/parity.cjs
node tests/scope.cjs
node tests/notes.cjs
```
