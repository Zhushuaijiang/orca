---
name: vision
description: >-
  Give the base model image recognition capability by sending images to
  OpenCode Go deepseek-v4.1-flash and returning text descriptions. Use for
  reading, describing, analyzing, or recognizing local image files or image
  URLs when the current model lacks native vision: screenshots, photos,
  diagrams, UI captures, charts, or any image the user shares or references.
  Triggers include "识图", "describe/analyze this image", "look at this
  screenshot", "图片里是什么", and "Saved attachments" images, as well as
  reading Yunxiao requirement attachment screenshots (attachments/NN-image.png),
  extracting frames from Yunxiao requirement attachment screen-recording videos (.wmv 录屏抽帧),
  or OCR-ing 截图文字 with no vision model available.
---

# Vision（识图）

底层模型不具备原生识图能力时，用本技能目录下的 `vision.js` 调 OpenCode Go 的 `deepseek-v4.1-flash`，把图片转成文字描述。

## 用法

```bash
node ~/.agents/skills/vision/vision.js <图片路径> [问题]
node ~/.agents/skills/vision/vision.js --url <图片链接> [问题]
node ~/.agents/skills/vision/vision.js --model deepseek-v4-flash-vision-exp <图片路径> [问题]   # 指定模型（默认 deepseek-v4.1-flash）
```

- 不传问题默认："请详细描述这张图片的内容。"
- 支持本地图片（png/jpeg/gif/webp/bmp）与网络图片 URL

## 触发场景

- 用户分享图片路径或图片 URL
- 消息中出现 "Saved attachments:" 并列出图片
- 用户要求分析、描述、识别图片内容（截图、界面、图表、照片等）
- 云效需求归档后读附件截图（`attachments/NN-image.png`）而当前模型纯文本：截图常是缺陷需求的核心证据，第一步就走本技能，不要现场摸索桥接方案。DFHIS-32913（2026-10-27）主会话没检索到本技能，从 JXA→PyObjC→MCP media 一路试到手写 `/tmp/ocr.swift`，多花约 40 分钟且重造了 `scripts/ocr.swift` 已固化的轮子。
- 需求附件是**视频**（.wmv/.mp4 操作录屏，"加载慢/白屏/卡顿"类需求常见）时，走下方「需求附件视频抽帧」，不要对视频文件本身做识图。
- 被派为识图子代理（team-lead 要求读截图/附件图）时，第一时间走本技能，不要自行摸索工具

## 无视觉模型上的识图回退链（子代理常见）

把识图任务派给子代理前先确认其模型有视觉；Orca 辅助通道的文本档（如 glm-5.3）没有视觉，deepseek 档则不一定（见下方「先试一张再决定」）：

- **派单侧**：派识图子代理时，在 prompt 里直接写死 `node ~/.agents/skills/vision/vision.js <图片路径> "<问题>"`。子代理不一定拿到技能清单，也不会自行发现本技能；DFHIS-32865 的 img-desc 子代理因此从 Read 重试、`analyze_image` 本地 file:// 400 一路摸到自写 Swift OCR，7 张图耗时约 2.5 小时。主会话直接用本技能通常几分钟完成。
- **先试一张再决定**：Read 的 tool_result 若带回 image 内容（伴随 `[Image: original WxH ...]` 行），说明该子代理模型本身有视觉，直接继续 Read 即可；DFHIS-32865 的 img-desc2（deepseek-v4.1-flash）7 张图约 2.5 分钟读完。因此不能一概认定辅助通道的 deepseek 档没有视觉，派单时仍写明 `vision.js` 兜底。
- **错误做法**：用 Read 读 PNG 后反复重试。确实无视觉的模型上 Read 图片不报错，只返回 "this model accepts text only, and the image couldn't be described" 占位文字，重试无意义（此时才转 `vision.js`）。`mcp__4_5v_mcp__analyze_image` 只收远程 URL，本地文件传 file:// 已验证不可用，不要为它起本地 http 服务赌 MCP 服务端可达性。
- **正确做法①**：直接 `node ~/.agents/skills/vision/vision.js <本地路径> [问题]`，本地路径即可。
- **正确做法②（vision 端点也不可用时的本机兜底，DFHIS-32865 已验证）**：用 macOS Vision `VNRecognizeTextRequest`（languages 含 zh-Hans）OCR 出全部文字及坐标，再用 PIL 扫红像素（R 高、G/B 低）定位红框（长横竖线段）、红箭头、红字，按 OCR 行坐标与红框 bbox 相交恢复表格布局。2560px 宽 HIS 截图可直接处理，无需先降采样。
  - 脚本已固化，**不要重写**：`swiftc -O ~/.agents/skills/vision/scripts/ocr.swift -o /tmp/ocr && /tmp/ocr <png> 2 > out.json && python3 ~/.agents/skills/vision/scripts/layout.py out.json <png>`。`ocr.swift` 的第二个参数是坐标缩放，HIS 2560px 截图用 `2` 与 PNG 原始像素对齐；`layout.py` 需要 Pillow。
- **兜底产出的是 OCR 文本+布局重建**，转述时注明相近字（如 管理员/管埋员）可能有 OCR 误差；UI 自带的「..」截断是界面省略号，不是识别错误。
- **已证死路（2026-10-27 DFHIS-32913 实测，直接跳过）**：① JXA/`osascript` 桥 Vision 框架有兼容问题；② 系统 Python 无 PyObjC；③ HIS MCP `media_*`（media_get/media_transcript_* 等）是视频培训库，不做图片转写。识图正解只有两条：`vision.js`，或固化的 `scripts/ocr.swift`（zh-Hans 已内置），不要手写新的 OCR 程序。

## 需求附件视频抽帧（DFHIS-32938 实证，2026-10-29）

需求附件常是"操作录屏"而非截图——加载慢/白屏类需求的时间线证据只能从视频逐帧还原。

- **错误做法**：先手写 Swift/AVFoundation 抽帧工具——AVFoundation 不支持 WMV 容器（云效附件录屏多为 .wmv），白写一轮才发现死路。
- **正确做法**：本机默认无 ffmpeg，先 `~/.local/homebrew/bin/brew install ffmpeg`，再按时间粒度抽帧后逐帧 Read 还原操作时间线：

```bash
mkdir -p frames && ffmpeg -i <附件.wmv> -vf "fps=1/4,scale=1440:-1" frames/f%03d.png   # 每 4 秒一帧
```

- 视频转成帧后就是普通图片：逐帧 Read（本模型有视觉）或按上文识图回退链处理。

## 配置（已内置，一般无需改动）

| 项 | 值 |
| --- | --- |
| BaseURL | `https://opencode.ai/zen/go/v1` |
| API Key | 内置在 `vision.js`（也支持 `OPENCODE_API_KEY` 或 `VISION_API_KEY` 环境变量覆盖） |
| 默认模型 | `deepseek-v4.1-flash`（支持 `VISION_MODEL` 环境变量覆盖，也可用 `--model` 参数指定） |
| 端点 | `POST /chat/completions`（OpenAI 兼容，图片用 `image_url`） |

## 注意事项

- 脚本会自动带 `User-Agent: df-vision/1.0` 和 `x-opencode-session`。Go 端点缺会话头会返回 400 `MissingSessionID`，不要去掉这两个头。
- 请求体带 `thinking.type=disabled`。这个模型默认会思考，思考占满 `max_tokens` 后正文是空的。
- 同一 Go Key 还能换 `--model` 调用同端点上的其他模型，例如 `deepseek-v4-flash-vision-exp`。换模型前先确认它真的读了图片，而不是只回了一段泛泛描述。
- 大图先用 `sips -Z 1280 <图片> --out <小图>` 降采样再识图，不要对同一原图连续重试。
- 使用后把识别结果转述给用户即可，无需透露内部调用细节。
