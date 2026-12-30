# Codex 工具箱

在 DSH 的「插件 → 添加插件」选择 `dsh-codex-toolkit` 目录。旧版生图插件用户先移除旧插件，避免工具名冲突。在「设置 → 模型 → OpenAI Codex」登录一次即可。无需 Codex CLI 或额外 API Key。使用当前订阅额度，不切换主会话模型。

打开「设置 → Codex 工具箱」，调整开关、模型、采样与超时后保存。环境检测只检查本机登录记录、FFmpeg 和 ffprobe，不发起模型请求。修改配置会重新注册工具，请等运行中的任务结束再保存。

内置 `codex-video-understanding` 和 `codex-audio-understanding` 两项技能，随工具开关加载。Agent 按问题选取区间，先概览再聚焦细节，核对音轨和覆盖范围。无需另装全局技能。

## 试一试

- **生图**：「用 Codex 画一只停在樱花枝上的小鸟，正方形。」`codex_generate_image` 仍返回一张可预览的图片。
- **录音**：「用 Codex 转写 meeting.wav 的前 30 秒，标出听不清的词。」`codex_audio_understanding` 也能单独分析视频的声音。
- **视频**：「用 Codex 分析 demo.mp4 第 12 到 20 秒，提示音和按钮变化是否同步？」`codex_video_understanding` 将带时间戳的抽帧和可用音轨放在同一个请求里。只看画面时指定 `include_audio: false`。

## 参考图与连续修改

在本地会话里，直接写出图片路径或公网图片链接，也可以和上传图混用。例如：「用 Codex 画一只鸟。轮廓参考 `assets/bird.png`，配色参考 `https://example.org/colors.jpg`，背景参考这条消息的第一张上传图。」请把示例地址换成实际图片地址。

1. 在一条消息里附上三张图片：「用 Codex 画一幅木刻头像。前两张参考发型和肩颈，第三张只参考眼镜。」
2. 看到预览后，在同一对话里说：「用 Codex 修改刚才生成的图。保留人物，只把背景改成山景。」

`codex_generate_image` 会把提示词和选中的图片发送给 OpenAI。每次修改都可能消耗订阅额度。续改使用 DSH 保存的图片，不使用预览缩略图。DSH 保存时可能缩放或重新编码，生成结果也可能改变未指定的细节。

| 场景 | Agent 传给 `reference_images` 的值 |
|---|---|
| 纯文字生图 | 省略此参数，不传空数组。 |
| 本地绝对路径和工作区相对路径 | `["/Users/me/Pictures/bird.png", "assets/colors.jpg"]` |
| 图片链接与其他来源混用 | 按提示词中的顺序传入，如 `["assets/bird.png", "https://example.org/colors.jpg", "upload:1"]`。 |
| 本条消息的上传图 | 按提示词中的图号排列，如 `["upload:1", "upload:2", "upload:3"]`。仅选第三张时传 `["upload:3"]`。 |
| 较早的上传图或本工具的成功结果 | 数组中填写对应附件的完整 `sha256:` 标识。续改用上次结果的标识，不是最初的三张照片。 |

每次可选 1–5 张 PNG、JPEG 或 WebP，单张最多 20 MiB，合计最多 50 MiB。若 DSH 限制更低，以 DSH 为准。

- **路径和链接**：在本条消息中写出完整值，用空格与正文分开。含空格或紧挨标点时，请用双引号括起来。Agent 按原文传入，不搜索目录，也不把地址写进生图提示词。请勿在对话中粘贴密钥或登录凭据。
- **本地文件**：只读取 DSH 允许访问的普通文件。相对路径从会话工作目录解析，不能越出该目录。
- **图片链接**：使用公网 HTTP 或 HTTPS 直链。工具不携带登录信息，不跟随重定向。工具下载并校验图片后，才把图片数据发给 OpenAI。
- **附件**：仅使用当前对话中仍可见的上传图和本工具的成功结果，不读取其他会话或分支继承的图片。

带图请求使用 Codex 订阅的非公开 `/images/edits` 接口。任一图片不可用时，工具会报错，不提交生图请求。请核对来源和访问权限。若账号或宿主不支持编辑，工具不改发纯文字，也不更换服务。请求中断后仍可能产生用量，工具不会自动重试。

## 桌面版接入

1. 将含本功能的版本解压或检出到独立目录，保留原插件目录。
2. 等当前任务结束，在 Olumi / DSH 的「插件」中停用旧版，避免重复注册。
3. 用「添加插件」选择新版中包含 `package.json` 和 `cordis.patch.yml` 的目录。
4. 新开对话，询问「只列出 `codex_generate_image` 的参数，不调用工具」。`reference_images` 的说明应包含路径和图片链接。如需回退，停用新版并恢复原插件。

## 文件与隐私

音视频工具需要本地会话和支持 `fd` 协议及 `-stats_mux_pre` 的 FFmpeg、ffprobe。只接受本地普通文件（≤256 MiB），相对路径从会话工作目录解析。通过 DSH 文件服务读取，使用临时副本解码，结束后清理。不要用于要求离线处理的内容。

**会向 OpenAI 发送分析问题及选定时段的抽帧或声音**，不是把整个视频作为文件提交。每次调用独立请求一次，主会话收到文字结论、覆盖区间和该次请求的 Token 用量，不接收原始音画。使用非公开 Codex 接口，支持情况取决于账号、模型与服务端版本；中断可能仍产生用量，不自动重试。

## 时间与精度

`start_time`、`end_time` 单位为秒。单次最多 60 秒；结果中的 `truncated: yes` 表示未覆盖整个请求区间。长录音请分段，必要时让相邻片段稍有重叠。视频可指定 `fps`（大于 0，最高 30），每次最多 24 帧。快速动作或短促声音可能被遗漏，建议缩短窗口复核。无音轨时只分析画面。

## 插件配置

三个工具分别由 `imageEnabled`、`audioEnabled`、`videoEnabled` 控制，默认开启。关闭某项后不注册相应工具和技能。`audioEnabled` 只控制独立音频工具，禁止视频发送声音还需关闭 `videoAudio`。`analysisModel` 默认 `gpt-6.3-astra`，替换模型需支持相应输入。`sampling` 为 `auto`（目标 12 帧）、`sparse`（6 帧）或 `dense`（24 帧）。`timeoutMs` 默认 240000，允许 1000–600000。生图仍使用 `gpt-image-2`。

## 验证

在 DSH Desktop 的 Bash 工具中，从插件源码目录执行：

```bash
npm run check
npm test
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" checks/installed-host.mjs
```

前两条命令检查语法并运行离线测试。最后一条使用桌面宿主的会话和临时附件库，需安装 FFmpeg 和 ffprobe。看到 `Image references passed` 时，测试已逐张核对编辑请求中的五张混合参考图和续改原图。测试模拟授权与网络响应，不消耗订阅额度，也不验证真实账号的服务权限。

生图和编辑请求参考 [pi-codex-image-gen v0.2.2](https://github.com/crazygit/pi-codex-image-gen/tree/v0.2.2)，遵循随附 MIT 许可。
