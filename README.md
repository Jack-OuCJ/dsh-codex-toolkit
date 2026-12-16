# Codex 工具箱

在 DSH 的「插件 → 添加插件」选择 `dsh-codex-toolkit` 目录。旧版生图插件用户先移除旧插件，避免工具名冲突。在「设置 → 模型 → OpenAI Codex」登录一次即可。无需 Codex CLI 或额外 API Key。使用当前订阅额度，不切换主会话模型。

打开「设置 → Codex 工具箱」，调整开关、模型、采样与超时后保存。环境检测只检查本机登录记录、FFmpeg 和 ffprobe，不发起模型请求。修改配置会重新注册工具，请等运行中的任务结束再保存。

内置 `codex-video-understanding` 和 `codex-audio-understanding` 两项技能，随工具开关加载。Agent 按问题选取区间，先概览再聚焦细节，核对音轨和覆盖范围。无需另装全局技能。

## 试一试

- **生图**：「用 Codex 画一只停在樱花枝上的小鸟，正方形。」`codex_generate_image` 仍返回一张可预览的图片。
- **录音**：「用 Codex 转写 meeting.wav 的前 30 秒，标出听不清的词。」`codex_audio_understanding` 也能单独分析视频的声音。
- **视频**：「用 Codex 分析 demo.mp4 第 12 到 20 秒，提示音和按钮变化是否同步？」`codex_video_understanding` 将带时间戳的抽帧和可用音轨放在同一个请求里。只看画面时指定 `include_audio: false`。

## 文件与隐私

音视频工具需要本地会话和支持 `fd` 协议及 `-stats_mux_pre` 的 FFmpeg、ffprobe。只接受本地普通文件（≤256 MiB），相对路径从会话工作目录解析。通过 DSH 文件服务读取，使用临时副本解码，结束后清理。不要用于要求离线处理的内容。

**会向 OpenAI 发送分析问题及选定时段的抽帧或声音**，不是把整个视频作为文件提交。每次调用独立请求一次，主会话收到文字结论、覆盖区间和该次请求的 Token 用量，不接收原始音画。使用非公开 Codex 接口，支持情况取决于账号、模型与服务端版本；中断可能仍产生用量，不自动重试。

## 时间与精度

`start_time`、`end_time` 单位为秒。单次最多 60 秒；结果中的 `truncated: yes` 表示未覆盖整个请求区间。长录音请分段，必要时让相邻片段稍有重叠。视频可指定 `fps`（大于 0，最高 30），每次最多 24 帧。快速动作或短促声音可能被遗漏，建议缩短窗口复核。无音轨时只分析画面。

## 插件配置

三个工具分别由 `imageEnabled`、`audioEnabled`、`videoEnabled` 控制，默认开启。关闭某项后不注册相应工具和技能。`audioEnabled` 只控制独立音频工具，禁止视频发送声音还需关闭 `videoAudio`。`analysisModel` 默认 `gpt-6.3-astra`，替换模型需支持相应输入。`sampling` 为 `auto`（目标 12 帧）、`sparse`（6 帧）或 `dense`（24 帧）。`timeoutMs` 默认 240000，允许 1000–600000。生图仍使用 `gpt-image-2`。

## 验证

`npm run check` 检查语法，`npm test` 运行离线测试。在 DSH Desktop 的 Bash 工具内从本目录执行 `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" checks/installed-host.mjs` 验证宿主集成。测试使用合成媒体和模拟授权、响应，不消耗订阅额度。

生图请求参考 [pi-codex-image-gen v0.2.2](https://github.com/crazygit/pi-codex-image-gen/tree/v0.2.2)，遵循随附 MIT 许可。
