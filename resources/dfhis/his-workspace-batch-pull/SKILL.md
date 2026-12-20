---
name: his-workspace-batch-pull
description: HIS 多仓聚合工作区定时批量 git pull 更新（batch-pull-repos.sh）。用于执行 "Every run, update the HIS multi-repository workspace" 类定时任务、更新 dongfang/his 聚合代码目录、跑 his代码拉取 脚本、解读 Summary ok/failed/skipped/total 计数、定位失败仓库、处理 couldn't find remote ref 陈旧分支失败时使用。
---

# HIS 聚合工作区批量 pull（定时更新任务）

## 场景
定时/自动化任务：执行 `batch-pull-repos.sh` 更新 `${HIS_WORKSPACE_ROOT:-$HOME/workspace/code/dongfang/his}` 多仓聚合工作区，报告最终 Summary 行和失败仓库名；脚本非零退出时只定位失败原因即停，不自动修复。

## 关键事实（脚本位置与行为，2026-10-17 实测）
- **脚本不在工作区根目录**，实际在 `his代码拉取/` 子目录：`${HIS_WORKSPACE_ROOT:-$HOME/workspace/code/dongfang/his}/his代码拉取/batch-pull-repos.sh`（同目录还有 clone-all-repos.sh、pull-his.sh）。任务提示写 "./batch-pull-repos.sh ... from .../his"，照抄会直接找不到文件。
- 脚本用 `find <root> -type d -name .git` 递归发现全部仓库，逐仓执行 `git pull --ff-only --autostash origin <当前分支>`。**仓库数不固定**（2026-10-17 约 85 → 2026-10-24 为 87）：`find` 会连带扫进嵌套检出目录，除 `.worktrees/*` 外还有 `qc-ai/artifacts/<run>/repos/*`——QC 流水线每次产出新检出 total 就变大，别把 total 当常量比对。
- 输出格式：每仓一个 `==> <相对路径>` 头 + git 原始输出；结尾一行 `Summary: ok=N failed=N skipped=N total=N`；failed>0 时退出码 1。**不写任何日志文件**。

## 正确做法
1. 全量输出必超工具截断限制，必须重定向到文件再解析（重复执行安全，已更新的仓库是 no-op）：
   ```bash
   "${HIS_WORKSPACE_ROOT:-$HOME/workspace/code/dongfang/his}/his代码拉取/batch-pull-repos.sh" \
     "${HIS_WORKSPACE_ROOT:-$HOME/workspace/code/dongfang/his}" > "${TMPDIR:-/tmp}/batch-pull.log" 2>&1; echo exit=$?
   ```
2. 失败仓识别：Summary 行不含仓库名，失败仓只出现在 `==> <repo>` 块内的报错下方：
   ```bash
   grep '^Summary:' "${TMPDIR:-/tmp}/batch-pull.log"
   awk '/^==> /{repo=$2} /fatal:|error:|fail:|CONFLICT/{print repo" -> "$0}' "${TMPDIR:-/tmp}/batch-pull.log"
   ```
3. 报告 = Summary 行 + 失败仓名 + 一行原因，然后停止（任务约定不自动修复）。

## 解析口径（坑）
- **输出里有 `fatal:` ≠ 该仓失败**。实例：df-his-api 打出 `fatal: The remote end hung up unexpectedly`（瞬时网络抖动）后仍计 ok。Summary 基于每仓 pull 退出码，是唯一权威；grep 到可疑仓先 `git -C <repo> status` / `git -C <repo> log -1` 核实再报告，否则会虚报失败数。
- **陈旧分支检出会常驻失败，但具体实例会换，别把仓名写死在结论里**：任何被 `find` 扫到的嵌套检出（`.worktrees/*`、`qc-ai/artifacts/<run>/repos/*`）留在远端已删除的分支上，每次运行必报 `fatal: couldn't find remote ref <branch>`。属预期噪音，报告注明原因即可；根治需删掉该检出目录或重指现存远端分支（需用户确认）。当前失败实例以项目 auto-memory `batch-pull-repos-script-location` 记录为准（该仓的 MEMORY.md 每次会话加载），报告前先对照，已知噪音不必当新故障排查。
  - 已修复实例（勿再引用为现行失败）：`.worktrees/lc-zhuyuan-build-merge`、`backend/lc/df-mic-lh-zhuyuan`，2026-10-21 以服务端为准修复（删陈旧本地分支重指现存远端分支 / reset 到服务端 tip 并留 `backup/*` 本地备份分支），2026-10-24 复测未复发。
  - 新常客模式：QC 产物检出 `qc-ai/artifacts/<run>/repos/*` 钉在 fix 分支上，fix 合并后远端即删，检出从此每次必败（2026-10-24 首现：`qc-document-pending-20261023` 的 df-web-menzhenysz / df-web-zhuyuanysz）。QC 每跑一轮都可能再添一对。

## 错误做法回顾
- 照任务提示在工作区根目录找 `./batch-pull-repos.sh` → 不存在，浪费一轮搜索。
- 直接前台跑脚本依赖工具回显 → 输出被截断，Summary 和失败仓信息全部丢失，只能重跑。
- 把输出中的 fatal 行当失败清单 → 把瞬时网络抖动误报为失败仓。

## 关联技能
- `his-release-merge`：其"原始仓库只读、禁止 pull"原则针对发版合并操作；本技能的整仓 pull 是定时任务明示授权的维护例外，两者不冲突。
