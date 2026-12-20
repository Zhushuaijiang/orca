---
name: qc-ai-client-universal-release
description: qc-ai HIS 智能体桌面客户端通用三合一通吃包（Win7 32/64 位 + Win10/11 64 位）一键打包 `.exe` + 配套 `.compatibility-manifest.json` 与四套环境一键上传发布和线上验收。用于「一键打包通用通吃包」「生成客户端 exe 和配套 json」「上传客户端到 8001、3199、1.10:18800、192.168.5.178（兼容口误 192.168.5.78 / 5.78）」「发布新版客户端」「核验四套环境客户端版本与预配对下载」。涵盖干净工作树打包门禁（version/displayVersion 成对递增、dirty:false、APFS 实目录 node_modules、7zz>=24 解码 NSIS/BCJ2、三架构实包核验）、平台无密钥泄露发布、下载中心保留 macOS 原子更新及全链路回读验收。
---

# qc-ai 桌面客户端通用通吃包一键打包与四环境发布

本技能固化 `qc-ai` 桌面客户端（`qc-ai/code-qc-client-vue3`）通用三合一通吃包（`qc-client-setup-<version>-universal-allinone.exe`）及其配套兼容清单（`.compatibility-manifest.json`）的**构建、核验、四环境发布与线上验收**标准流程。

---

## 一、一键脚本入口

脚本位于本技能 `scripts/` 目录，默认带安全预检与 `--dry-run` 模式，凭据严格在远端容器进程内读取、绝不进入命令行参数或日志。

### 1. 一键构建三合一通吃包 + 配套 `.compatibility-manifest.json`

```bash
# 先预览检查（核对干净工作树、version/displayVersion 成对一致、7zz 路径、无嵌套 node_modules）
python3 .agents/skills/qc-ai-client-universal-release/scripts/build_universal_allinone.py --dry-run

# 正式构建（Win10 x64 -> Win7 x64/ia32 -> allinone + manifest -> Python 实包核验 -> 交付通用发布包目录）
python3 .agents/skills/qc-ai-client-universal-release/scripts/build_universal_allinone.py \
  --output-dir "${QC_RELEASE_OUTPUT_DIR:-$HOME/workspace/qc-ai 发布/通用发布包}" \
  --prune-old
```

### 2. 一键上传发布到四套环境并线上验收

```bash
# 预演（校验本地 .exe 与 .compatibility-manifest.json 字节哈希、dirty:false 及目标映射）
python3 .agents/skills/qc-ai-client-universal-release/scripts/publish_universal_release.py \
  --exe "${QC_RELEASE_OUTPUT_DIR:-$HOME/workspace/qc-ai 发布/通用发布包}/qc-client-setup-<version>-universal-allinone.exe" \
  --targets 8001,3199,5.178,18800 \
  --dry-run

# 正式上传发布并做全链路 HTTP 回读验收（支持传子集，如 --targets 8001,3199；兼容 5.78 -> 5.178 别名）
python3 .agents/skills/qc-ai-client-universal-release/scripts/publish_universal_release.py \
  --exe "${QC_RELEASE_OUTPUT_DIR:-$HOME/workspace/qc-ai 发布/通用发布包}/qc-client-setup-<version>-universal-allinone.exe" \
  --targets all \
  --execute

# 仅做线上只读核验（不上传、不改线上）
python3 .agents/skills/qc-ai-client-universal-release/scripts/publish_universal_release.py \
  --verify-only \
  --version 0.2.2612013 \
  --targets all
```

---

## 二、打包硬门禁（踩坑沉淀）

1. **版本号不可变 & 必须成对更新**：
   - `platform-server` 对已发布版本强制不可变（同版本号不同内容报 `409 版本已发布且内容不同`），每次发布前必须递增 `qc-ai/code-qc-client-vue3/package.json` 的 `version`（格式 `0.2.YYMMDDS`）。
   - `version` 与 `displayVersion` **必须成对修改**（例：`0.2.2612013` ↔ `v0.2_261201.3`），否则客户端设置页与底栏会显示旧版本号。
2. **先提交推送再构建（`dirty: false` & `sourceTracked: true`）**：
   - `upgrade-artifact-manifest.js` 与服务端 `verify_client_upgrade_artifact` 强校验 `build-info.json` 必须为干净且已跟踪的 40 位 commit SHA。
   - 若主工作区有其他在途脏文件，**必须新建独立 git worktree**，并用 macOS APFS `cp -cR <主仓>/node_modules <worktree>/node_modules` 克隆为**实目录**（禁止软链——`.gitignore` 的 `node_modules/` 尾部斜杠不匹配软链，会导致 `git status` 变 `dirty: true`；同时断言不存在 `node_modules/node_modules` 嵌套目录）。
3. **三载荷唯一路径与多载荷核验（commit `134555e1`）**：
   - `package-allinone.js` 必须把 3 个子安装器写入不同路径：`$PLUGINSDIR/qc-setup-payload-win10-x64.exe`、`$PLUGINSDIR/qc-setup-payload-win7-x64.exe`、`$PLUGINSDIR/qc-setup-payload-win7-ia32.exe`（避免 NSIS 归档目录重名被 `_archive_entries` 拦截），并自动生成同名 `.compatibility-manifest.json`。
   - 需要 `7zz` / `7z`（`>= 24.09`，如 `~/.local/bin/7zz`）解码 NSIS 与 BCJ2 7z 载荷。
   - 构建完成后，**先在本机用 `verify-his-release-artifact.js --expected-env prod` 和 Python `platform-server/app/client_upgrade_artifact.py` 跑完实包交叉核验**，再进入上传发布。

---

## 三、四套目标环境拓扑与发布口径

| 目标代号 | 支持别名 | 访问方式 | 平台容器 / 静态目录 | 对外校验入口 | 关键约束 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `8001` | `192.168.1.54:8001`、`qc152` | 经 `root@192.168.1.10` 二级跳板至 `root@192.168.1.54` | `qc-ai-152-platform-server-1`（端口 `PLATFORM_LISTEN_PORT`） | `http://192.168.1.54:8001` | `PLATFORM_ADMIN_KEY` 从 `/qc-secrets/PLATFORM_ADMIN_KEY` 读取；非 root 容器须 `chmod 755/644` |
| `3199` | `192.168.1.54:3199`、`qc199` | 经 `root@192.168.1.10` 二级跳板至 `root@192.168.1.54` | `qc199-mcp-transparent-platform` | `http://192.168.1.54:3199` | `PLATFORM_ADMIN_KEY` 从容器 env 读取；非 root 容器须 `chmod 755/644` |
| `5.178` | `192.168.5.178`、`5.78`、`192.168.5.78`、`df5178` | `root@192.168.5.178` 直连 | `qc-ai-platform-server-1` | `http://192.168.5.178` | 保持通包策略 `QC_WINDOWS_HOSPITAL_CLIENT_CONFIG_SHA256=""`；`PLATFORM_ADMIN_KEY` 从 `/qc-secrets/PLATFORM_ADMIN_KEY` 读取 |
| `18800` | `1.10:18800`、`192.168.1.10:18800` | `root@192.168.1.10` 直连 | `/opt/workspace/github/hermes-agent-260623/bot_manager/static/downloads/his-ai-assistant` | `http://192.168.1.10:18800` | 备份至 `backups/his-ai-assistant/<ver>/`；**必须保留 `downloads.macos`**；`path` 禁前导 `/`；原子写 `latest.json`、`releases.json`、`update/win/latest.yml` |

> **地址消歧**：实际测试站点为 **`192.168.5.178`（DF-5178）**；脚本对常见口误 `5.78` / `192.168.5.78` 自动映射到 `192.168.5.178` 并打印提示。

---

## 四、凭据安全与容器操作红线

- 遵循 `agent-credential-safety`：**严禁**将 `PLATFORM_ADMIN_KEY`、SSH 密码、Integration Key 写入技能文档、脚本、Git 提交、命令 `argv` 或标准输出。
- 平台发布由容器内临时 `pub.py` 在内存中读取 `os.environ.get("PLATFORM_ADMIN_KEY")` 或 `/qc-secrets/PLATFORM_ADMIN_KEY`，通过 `httpx`（`timeout=600.0`，适配 `~240 MB` 通吃包与三载荷核验耗时）调用本机 `127.0.0.1:$PLATFORM_LISTEN_PORT/api/platform/v1/client-release/{upload,publish}`。
- 上传前 `docker exec -u 0 <容器> chmod 755 /tmp/<dir> && chmod 644 /tmp/<dir>/*`（防止 `0600` 文件在非 root 容器内报 `Permission denied`）；发布完毕无论成败均立即删除容器与宿主机 `/tmp` 暂存目录。

---

## 五、发布后必做验收项

1. **三套医院平台（`8001` / `3199` / `5.178`）**（统一禁用本机代理 `ProxyHandler({})` / `curl --noproxy '*'`）：
   - `GET /api/v1/client/updates/win/latest.yml`：`version` 等于新版本号，`path` 指向 `file/qc-client-setup-<ver>-universal-allinone.exe?version=<ver>`，且 `compatibilityManifest` 非 `null`、`dirty:false`。
   - `GET /api/v1/client/updates/win/file/qc-client-setup-<ver>-universal-allinone.exe?version=<ver>` 带 `Range: bytes=0-0` 返回 `206 Partial Content` 且 `Content-Range` 总字节数与本地 `.exe` 一致（节点文件路由仅注册 `GET`，`HEAD` 返回 `405` 属正常设计）。
   - `GET /api/v1/client/pairing/installer?code=INVALID` 返回 `HTTP 401`（确认免配置安装包下载路由在线）。
2. **下载中心（`192.168.1.10:18800`）**：
   - `HEAD /downloads/his-ai-assistant/windows` 返回 `200 OK`，`Content-Disposition` 含新文件名，`Content-Length` 与本地字节数一致。
   - `HEAD /downloads/his-ai-assistant/macos` 保持 `200 OK`（未破坏 macOS 条目）。
   - `GET /static/downloads/his-ai-assistant/update/win/latest.yml` 版本号与 `sha512`（单行 Base64）一致。
3. **发布完成钉钉通知（强制自动发送）**：
   - 上述线上回读验收全部通过后，**立即按 `dingtalk-group-notify` 技能向钉钉群发送版本更新通知**（写明最新版本号/`displayVersion`、本次更新要点、已生效环境列表及下载入口），无需等待用户提醒；`--dry-run` 或仅本地构建未上传时不发。

---

## 六、脚本自检与交叉引用

- 本技能单元测试：`python3 -m unittest discover -s .agents/skills/qc-ai-client-universal-release/tests -p 'test_*.py' -v`
- 发布完成群通知：见 `dingtalk-group-notify`
- 服务端/前端镜像发布（`3199` / `5.178`）：见 `qc-ai-199-preprod`
- 凭据安全规范：见 `agent-credential-safety`
- 来源实证：2026-12-01 `0.2.2612012`（零配置 `--qc-<token>--` + `bootstrap-config.json`，`4011ae8f`）与 `0.2.2612013`（三合一通吃包多载荷兼容清单核验与四环境上线，`134555e1`）。
