---
name: skill-memory
description: 经验教训沉淀机制（含三步必做闭环门禁）。在 HIS/DFHIS/医共体(YGT) 等需求交付收尾、bug 修复完成、发生返工/需求重打开/测试打回、用户纠正做法、或发现可复用的业务口径与排障路径时触发；也用于用户要求"吸取教训/记住这个教训/沉淀成技能/更新技能包/同步团队技能池"时。负责判断经验是否值得沉淀、归属哪个技能（更新现有还是新建）、写入 ~/.agents/skills 正本并交叉引用，且任何正式团队技能沉淀必须走完「① 门下省独立审核放行 → ② 提交推送 GitHub 回读远端 SHA → ③ 上传发布 192.168.1.10:18800 并逐文件 SHA-256 回读」三步闭环（本地直写仅算待审草稿）。
---

# Skill Memory — 经验教训自动沉淀机制

把任务中产生的经验教训固化到正确的技能包，而不是散落在聊天记录里。本机制**默认自动执行**，不依赖用户显式指令。

## 自动判断规则（任务收尾时静默执行）

每次需求交付、修复验证通过、或阶段性任务收尾时，自动回顾本次会话，逐项判断：

1. **返工信号**：需求被重打开、测试打回、同一问题修了两轮以上 → 必沉淀（根因 + 错误做法 + 正确做法）。
2. **纠正信号**：用户纠正了 agent 的做法、口径或假设 → 必沉淀。
3. **新知信号**：发现了文档和代码里没写、但下次还会用到的可复用事实——业务口径、表结构、字典位串、环境细节、排障路径、工具链坑 → 沉淀。
4. **过滤**：一次性、不可复用的信息（临时状态、特定某次的数据、个人偏好）→ 不沉淀，不提及。

任一信号命中 → 先按下面流程整理为本机 `~/.agents/skills` 正本的**待审草稿**，并在交付汇报末尾用一行说明去向（写进哪个技能、新建还是更新、待走三步闭环）。全部未命中则什么也不做，也不在汇报中提及本机制。

> **三步必做门禁（2026-12-10 老板硬规则，零例外）**：以后做任何团队技能沉淀，仅修改本机 `~/.agents/skills`（含后台自动技能评审或研发会话直接落盘）**只能视为「待审草稿」，不算沉淀完成**。以下 3 个步骤都是必不可少的，缺一不可：
> 1. **独立审核**：提交门下省（独立审查角色）完成内容准确性、回归防线、凭据/路径/隐私脱敏及单测核验，拿到明确「准予放行」裁决；
> 2. **提交推送 GitHub**：审核通过后，按白名单与仓库边界同步并提交推送至 GitHub（`Zhushuaijiang/dfhis-skills` 及对应 `Zhushuaijiang/orca` 仓），以 `git ls-remote` 回读远端 SHA 确认落地（不混入个人本机技能或已清洗的敏感目录）；
> 3. **上传发布 `192.168.1.10:18800`**：按 [`dfhis-company-environment` 的技能池服务端流程](../dfhis-company-environment/references/skill-pool-server.md) 完成上传、`to-pool`、`promote`、`rebuild-zip`，并对内网 `192.168.1.10:18800` 与外网下载包解包做逐文件 SHA-256 回读验收。
>
> 研发会话日常落盘的待审草稿须由翰林院定期或在用户确认后批量汇总，统一补齐上述 3 步闭环；纯个人本机技能（如 `work-summary`）显式标注仅留本机、不入三端。

用户显式要求（"记住""吸取教训""以后别忘了""沉淀成技能"）时，无论信号强弱都执行。

## 执行流程

### 1. 梳理现有技能

先列出当前全部可用技能并读 description，判断经验归属，不凭记忆新建重复技能。

### 2. 分类路由（决策表）

| 经验类型 | 去向 | 现有技能 |
|---|---|---|
| 云效归档/评论/字段回写/交付流程 | 更新现有流程技能 | `yunxiao-requirement-archiver`、`yunxiao-contacts` |
| SQL/数据变更写法（PG 简洁 DDL/DML、字段内联、附件一致性） | 写入 SQL 专项技能 | `dfhis-data-change-sql` |
| HIS/DFHIS 业务口径（表结构、字典位串、诊断类别、医保、规则引擎、参数） | 匹配到现有业务技能则更新；无匹配且可复用则**新建独立 `dfhis-*` 技能** | `dfhis-reopen-lessons`、`dfhis-yibao-dmdz`、`dfhis-company-environment` |
| 构建/验证/发布/合并流程 | 更新现有流程技能 | `his-workflow-harness`、`his-release-merge` |
| 通用需求交付方法论 | 更新现有技能 | `requirement-delivery-flow` |
| UI 规范 | 更新现有技能 | `ui-spec-review` |
| YGT/医共体 | 更新现有技能 | `ygt` |
| 跨多个技能的通用教训（如重打开自查） | **新建独立技能**，其他技能只放一行指针 | 先例：`dfhis-reopen-lessons` |
| 一次性、不可复用的信息 | 不沉淀 | — |

路由原则：

- **通用流程归通用流程技能**：云效流程只写进 `yunxiao-requirement-archiver`，不掺业务内容。
- **HIS 业务归独立业务技能**：业务口径教训优先新建独立 `dfhis-*` 技能，不塞进流程技能或环境资料文件。
- **同类流程合并**：与现有技能主题相同的，更新现有技能，不新建。
- **跨领域才新建通用技能**：任何单一技能都装不下的，新建独立技能并互相放指针。

### 3. 写入规则

- **单一来源**：一条经验只写在一个技能里，其他技能用一行指针引用，禁止复制内容重复维护。
- **专题必须进母技能索引并双端同步（2026-12-12 实证）**：在 `dfhis-*` 领域母技能的 `references/` 下新建专题后，同一步必须 ① 在该母技能 `SKILL.md` 的索引表加一行（含触发词）并在 frontmatter `description` 补触发词——只落 `references/` 不进索引，按渐进式披露读不到，等于没沉淀；② 把新增/修改的 `SKILL.md` 与专题文件逐字复制到 `~/.gemini/antigravity/skills/<同名技能>/` 对应路径，复制含占位符形态标识符的正文后用 `\{\{` 计数 0 复核占位符未原样落盘。实证：DFHIS-33554 临时转科专题已落正本却未进索引、未同步 gemini，由评审轮补齐；同目录另有 2 个既有专题与 1 行旧文案同样只缺 gemini 副本。
- **带事故证据**：写明来源和证据等级；未证实的原因标假设，条件反例不能升级为线上根因。纠正结论时同步修订旧教训，不能只追加新规则留下矛盾。
- **可操作**：写成"交付前/操作时要做什么"的检查项或规则，不是感想。
- **来源编号以会话首条任务消息为准**：工单号、分支名、提交号这类标识符，写入技能或记忆前回读会话首条任务消息（claim 的 URL、标题）或工作项接口核对，不采信会话中后段的摘要、压缩标题、模型自写记忆或既有技能里的编号。2026-11 实证（DFHIS-33154）：编码会话 11-19 的压缩标题与自写记忆把工单号写成 DFHIS-33273，后续评审照抄，错误编号扩散到 4 个技能 5 个文件，11-24 才发现并由评审补正。
- **frontmatter 完整**：新技能必须有 name 和带触发关键词的 description，保证能被检索触发。
- **交叉引用**：新技能列出关联技能；被引用的技能在合适位置加一行指针。
- **全体 agent 与跨机器目录规范**：新建或更新跨 agent 技能时，以当前机器 `<his-workspace>/.agents/skills`（DFHIS 通用技能正本）与 `~/.agents/skills`（本机全局目录）保持同步，并用 `<his-workspace>/.agents/setup_portable_skills.py` 将 `<yunxiao-workspace>/.agents/skills` 软链（macOS/Linux symlink，Windows 免管理员 `mklink /J`）指向 `<his-workspace>/.agents/skills`；禁止写入具体个人主机路径（如 `/Users/<username>/...`、`C:\Users\<username>\...`、`<drive>:\<personal-dir>\...`）。不要只写单工具私有目录（如 `.grok/skills`），同一技能不要在多处各维护一份分叉正文。
- **Claude Code 入口副本会落后于正本**：Claude Code 会话实际加载 `~/.claude/skills/<name>/SKILL.md`，跨 agent 正本在 `~/.agents/skills`。**错误做法**：只更新正本，或只读当前加载的副本，就认为所有 agent 已获得新规则。2026-11-10 DFHIS-32963 B23 工位实证——`.claude` 副本的 `dfhis-frontend-unit-test-guide` 缺正本已有的「例外仓：df-web-zhuyuanhsz 只读工位自检」节，工位重演 `npx vue-cli-service test:unit` 从 `~/.npm/_npx` 拉起、报 `Cannot find module '@vue/cli-plugin-babel'`（worktree 无 node_modules）；正本早已写明 `NODE_PATH=<sibling>/node_modules` + 显式 Node 18 的只读跑法。**正确做法**：更新正本后同步 `.claude` 入口；发现技能缺已知小节时先读 `~/.agents/skills/<name>/SKILL.md` 核对；本机写 `.claude/skills` 会被判 sensitive 拒绝（2026-11-10 实测），此时把结论写进正本与 `~/.agents/memory/MEMORY.md`，并在会话中显式读正本路径。

- **副本落后是系统性的，判定必须读正文、不能信安装清单 hash（2026-11-11 技能库整理实证）**：同一正本在 `~/.claude/skills`、`~/.codex/skills`、`~/.config/agents/skills` 三个 provider 目录都有同名副本。2026-11-11 核对 `dfhis-frontend-unit-test-guide` 时，三处副本**都**缺正本已有的「例外仓：df-web-vte」节（正本该节含 2026-11-10/11 的 df-web-vte、df-web-zhuyuanysz 存量失败等实证）；`.claude` 目录里带 2026-11 内容的只有 `.orca-dfhis-workflow-pack.json`、`dfhis-e2e-reuse`（scripts/references）与 `dfhis-company-environment`，正本同目录则有 29 个文件含 2026-11-10/11 内容 → 落后是整树现象，不是个别文件漂移。根因指向 Orca 技能包安装器：各 provider 目录下的 `.orca-dfhis-workflow-pack.json`（`providerTarget` 分别为 `claude` 与 `agent-skills`，`packageHash` 相同、`installedAt` 同为 2026-11-11T01:29:58Z）写入的是**打包时快照**，正本此后的本地修订不会回灌。**该清单的 `skillHashes` 不能当内容指纹**：同一技能在两份清单里 hash 相同而正文不同（`dfhis-frontend-unit-test-guide`），另有 `dfhis-reopen-lessons`/`dfhis-yizhu-kaili` 等 10 个技能 hash 不同 → 判断副本是否落后只能直接读正文比对（找正本新增小节），不要凭 hash 下结论。**正确做法**：正本更新后要跨 agent 生效时按既定口径同步副本（`cp ~/.agents/skills/<name>/SKILL.md <provider>/skills/<name>/SKILL.md`），不在副本上二次维护内容；本机对 `~/.claude/skills` 的写入仍会被 harness 权限拦下（2026-11-11 本次实测被拒），只能把结论写进正本与 `~/.agents/memory/MEMORY.md`，并在会话中显式读正本路径。**已做的缓解**：2026-11-11 已在 27 处 provider 副本（除被权限拒绝的 `~/.claude/skills` 外全部在范围内的可写目录）的 `dfhis-frontend-unit-test-guide/SKILL.md` H1 下插入「本副本为旧快照，已并入正本 `~/.agents/skills/dfhis-frontend-unit-test-guide`（2026-11-11 技能库整理）」抬头；这只是最高频技能的定点标注，**其余技能的副本仍是旧快照**，命中别的技能时同样要读正本路径。

### 4. 校验与汇报

- 检查新/改技能的 description 触发词能覆盖今后的自然表述（如"重打开""吸取教训"）。
- 确认无内容重复：同一教训在全部技能中只出现一份正文。新技能正文在当前主机选定的正本目录。同名入口先检查解析路径与内容；有分歧时备份并迁移正文唯一改进，再把兼容入口转向正本，不静默覆盖独有内容。
- 用一行汇报：经验分到哪类、写进哪个技能、新建还是更新、指针加在哪。

### 5. 技能包交付验证（跨机器/团队分发）

**场景**：把更新后的技能交给另一台机器或同事（打包 ZIP）。**错误做法**：只报"技能已更新"，或只在原地目录跑测试就宣布包可用。**正确做法**（2026-10-30 `qc-ai-199-preprod` 两站发布流程包实证）：

- **冷装验证**：把 ZIP 解到全新空目录，在解包后的副本上跑技能自带测试（`python3 -m unittest discover -s <解包>/tests -p 'test_*.py'`）；原地测试证明不了包内容完整。
- **摘要随包交付**：每个文件的 SHA-256 清单 + ZIP 的 SHA-256 一并给出（回报里写整包 SHA）；`gzip -t` 与解包回读确认归档未损坏。
- **包内容白名单**：只含 `SKILL.md`、`references/`、`scripts/`、`tests/` 与 `agents/` 元数据；排除环境快照、连接文件、数据库备份、私钥、运行产物和 `__pycache__`。
- **兄弟技能加路由行**：流程从某技能迁移走后，在被取代的技能里写一行"这类请求改走 X"，否则下次会话仍按旧脚本执行（本次 `qc-deploy`、`his-ai-release` 各加"3199 / 192.168.5.178 走 qc-ai-199-preprod"；`dfai-deploy` 属 DFAI 的 `/opt/build.sh`，不需要）。
- **证据等级如实标注**：新写的参数化执行器只做过故障模拟、未真实二次切换时，必须在流程正文写明"尚未据此再次切换生产"，不能声称它完成过线上发布。

## 团队共享与三端发布闭环

本技能随 Orca 的 DFHIS workflow pack 分发给全队。**2026-12-10 起严格执行「三步必做」沉淀发布闭环**：所有纳入团队共享的新建/更新技能，必须在 `~/.agents/skills` 正本整理脱敏后，依次完成 **① 门下省独立审核放行 → ② 提交推送 GitHub（`Zhushuaijiang/dfhis-skills` 与对应 `Zhushuaijiang/orca` `resources/dfhis/`）并回读远端 SHA → ③ 上传发布至 `192.168.1.10:18800`（`to-pool` + `promote` + `rebuild-zip`）并做双端 ZIP 逐文件 SHA-256 回读**，三步全部核验通过方可宣告沉淀完成。

不得把本地落盘、定时贡献上传、入池、收录正式包或 ZIP 重建混为一谈；同步服务端与团队技能池的具体操作与回读验收按 [`dfhis-company-environment` 的技能池服务端流程](../dfhis-company-environment/references/skill-pool-server.md) 执行，上传前必须排除凭据、患者数据、个人主机路径与 `__pycache__`/`.pyc` 等一次性运行产物。
