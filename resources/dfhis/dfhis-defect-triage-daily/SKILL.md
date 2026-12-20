---
name: dfhis-defect-triage-daily
description: DFHIS 缺陷定位分析每日定时任务。用于云效"待测试"缺陷（DFHIS 缺陷定位分析）的每日分析：检索当天新缺陷、拉取云效详情与历史评论、克隆仓库定位代码、按问题代码引入时间与触发场景判定结论（新产生/历史遗留/证据不足）、把证据评论发布回云效并打标签；也用于每日/手动运行钉钉定时任务-缺陷分析-每日、历史遗留缺陷判定、缺陷证据评论回写云效、processed 去重重跑。包根通过 DEFECT_TRIAGE_HOME 指定（运行前先读包内 TASK.md）。
---

# DFHIS 缺陷定位分析每日定时任务

将云效"待测试"缺陷按天归类为 **新产生 / 历史遗留 / 证据不足**，定位代码并把手动复现证据作为评论回写云效、打上结论标签。

## 适用场景

- 用户说"DFHIS缺陷定位分析-每日 手动调用 / 统计当天的数据 / 每日定时任务"
- 用户要求分析某个云效缺陷是否历史遗留、能否复现、证据评论回写云效
- 定时任务注册/修改（当前：每天 23:00 执行）
- 需要补发历史遗留缺陷的证据评论

## 包位置与环境

- 包根：`${DEFECT_TRIAGE_HOME}`（Windows 示例 `D:\his\钉钉定时任务-缺陷分析-每日\钉钉定时任务-缺陷分析-每日`，macOS/Linux 按本地部署路径设置环境变量 `DEFECT_TRIAGE_HOME`）
- **运行前必须先读包内 `TASK.md`**：它是每次运行的权威指令（判定规则、Step 0-6 细节），本技能只给摘要与速查，二者冲突以 TASK.md 为准
- Python：优先用包内虚拟环境（Windows `scripts/.venv/Scripts/python.exe` 或 `.venv/Scripts/python.exe`；macOS/Linux `.venv/bin/python`），前缀 `PYTHONIOENCODING=utf-8` 防中文乱码
- 关键文件：
  - `scripts/collect_defects.py` 检索云效当天缺陷
  - `scripts/dump_defect.py` 拉取单条缺陷详情与历史评论
  - `scripts/clone_repos.py` 仓库获取：本地代码池优先（`${HIS_REPO_POOL}`，如 macOS/Linux `~/workspace/code/dongfang/his`、Windows `D:\his\his-daima`，命中即 fetch 同步）+ 未命中按需浅克隆
  - `scripts/post_comment.py` 评论回写云效 + 打标签
  - `scripts/tag_defect.py` 打标签
  - `scripts/common.py` 公共函数，含 `load_gitlab_token()`（token 从 `config.local.env` 的 `GITLAB_TOKEN` 读，**严禁打印/写入报告/评论/日志**）
  - `aliases.json` 仓库短名 → GitLab 完整路径映射
  - `run_daily.bat` 定时入口（GBK 编码，Read 工具会拒绝，用 `iconv -f GBK -t UTF-8` 读）
  - `yunxiao/yunxiao_comments.py` 云效评论客户端（个人令牌）
- 云效评论令牌为杜萍(duping)，评论/标签以她名义发出

## 判定规则摘要（详见 TASK.md）

- 判据 = 问题代码引入时间 + 触发场景 + 测试口径（**不做版本复现验证**：不 fetch/比对已发布版本线，省 token）
- 逻辑由近期需求/提交引入、触发场景为本次新开发 → **新产生**
- 逻辑老、场景老，测试口径确认与近期需求无关（历史数据/环境/配置差异）→ **历史遗留**
- 无法定位或证据不足 → **证据不足**
- 结论必须落三种之一：`新产生 / 历史遗留 / 证据不足`，每条结论要有引入时间/场景/评论证据

## 执行步骤（命令速查）

前置：`cd "${DEFECT_TRIAGE_HOME}"`；`PY` 指向包内 `.venv` Python（Windows `.venv/Scripts/python.exe`，macOS/Linux `.venv/bin/python`，用前先确认路径存在）

1. **读 TASK.md** 确认本次口径
2. **检索当天缺陷**：`PYTHONIOENCODING=utf-8 $PY scripts/collect_defects.py` → 无缺陷则写报告结束
3. **拉详情与历史评论**：`PYTHONIOENCODING=utf-8 $PY scripts/dump_defect.py <缺陷号>`（如 DFHIS-32094）→ 读完整历史评论再分析，避免重复结论
4. **获取仓库**：`PYTHONIOENCODING=utf-8 $PY scripts/clone_repos.py`（或按缺陷涉及仓库）
   - 本地代码池 `${HIS_REPO_POOL}`（全量克隆、SSH remote，默认按系统查找 `~/workspace/code/dongfang/his` 或 Windows 本地代码池）优先：命中即 `git fetch origin --prune` 同步最新；未命中才 HTTP 浅克隆到 `work/<时间戳>/repos/`
   - 实际仓库路径以 `work/<时间戳>/repos_usage.json` 为准（完整路径 → 本地绝对路径）
5. **代码定位**：
   - 修复 diff：`git show <fix-commit> -- <file>`
   - 逻辑定位：`git grep` / `git log -S <symbol> --oneline -- <file>`
   - 引入溯源：`git blame <file> -L <start>,<end>`
   - **不做版本复现验证**：不 fetch/比对已发布版本线（`release_*_SP*`），省 token
6. **写结论**：在包内草稿文件（如 `comment.txt`）写明证据，**结论行必须精确写 `结论：历史遗留` / `结论：新产生` / `结论：证据不足`**
7. **发布**：`PYTHONIOENCODING=utf-8 $PY scripts/post_comment.py <缺陷号>`；重跑加 `--force`（`processed.json` 去重，防止重复评论）
   - 评论分发策略：**新产生 / 历史遗留 → 发证据评论 + 打标签**；**证据不足 → 只打标签**
8. **写报告**：`logs/<时间戳>.md`，记录检索数、判定结论、评论 id；报告不含任何令牌

## 环境坑（必须遵守）

- **GitLab API 经 Python urllib 走坏代理会失败**（Privoxy 500 / SSL EOF）：改用 `git -c http.extraHeader=PRIVATE-TOKEN:<token> <git cmd>` 或 `curl -H "PRIVATE-TOKEN: <token>"`；token 只从 `scripts/common.py` 的 `load_gitlab_token()` 读取
- **本地代码池 `${HIS_REPO_POOL}`**：约 55 个仓库的全量克隆（无 shallow），remote 为 SSH `git@gitlab.df-mic.com:<namespace>/<repo>.git`；任务运行会自动 `fetch origin --prune` 同步最新（仅同步本次涉及仓库，不是全池）。SSH key 失效时脚本打印警告并降级用池内已有代码，不中断。池内未克隆的仓库（如 df-ygt/*、df-web-zhushujugl 等）仍走 HTTP 浅克隆，需要 `load_gitlab_token()` 的 token 可用
- **仓库短名 ≠ GitLab 完整路径**：必须走 `aliases.json` 映射（如 `df-mic-bingrenzsy` → `df-his-backend/base/...`、`df-web-menzhenysz` → `df-his-frontend/lc/...`）；新仓库对不上就补映射
- **`run_daily.bat` 是 GBK 编码**：Read 工具拒绝，用 `iconv -f GBK -t UTF-8 run_daily.bat`；Git Bash 中文输出乱码时 `| iconv -f GBK -t UTF-8` 回译
- **中文计划任务名**：cmd/schtasks 在 chcp 65001 下解析中文路径失败（exit 3），**必须用 PowerShell `Register-ScheduledTask`** 注册（ps1 脚本需 UTF-8 BOM，PowerShell 5.1 无 BOM 按 ANSI 读会乱码）；验证用 `Get-ScheduledTask -TaskName <名>`
- **令牌纪律**：GITLAB_TOKEN 与云效令牌严禁出现在评论、报告、日志、聊天中

## 维护要点

- 新仓库对不上 GitLab 路径 → 补 `aliases.json` 映射
- 评论分发策略调整（如"证据不足也发评论"）→ 同步改 `scripts/post_comment.py` 与 TASK.md
- 定时任务时间变更（当前每天 23:00，任务名「DFHIS缺陷定位分析-每日」）→ 用 PowerShell `Set-ScheduledTask`，并同步 `install.bat`
- `processed.json` 记录已处理缺陷，重复跑用 `--force`；需重发某条时先删/改 processed 记录再跑

## 参考

- 判定规则全文、Step 0-6 细节：包内 `TASK.md`
- 环境与平台经验（数据库/Redis/Jenkins/发布验证）：技能 `dfhis-company-environment`
- HIS 通用工作流与发布合并：技能 `his-workflow-harness`、`his-release-merge`
