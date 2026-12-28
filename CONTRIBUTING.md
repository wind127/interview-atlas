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
