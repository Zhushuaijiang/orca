---
name: his-release-merge
description: HIS 发版分支间按需求 cherry-pick 合并。用于根据钉钉/Excel 合并清单，把多个 HIS 服务或前端包的指定需求分支合并到 release/RC 分支；也用于用户口头指定单个需求合并到版本线、没有合并清单的请求（「feature-xxx 这个需要合并 15.3 分支」「代码合并到 16.1 分支上 提交推送」）——同属发布线合并交付，先加载本技能走全流程（隔离副本、只挑需求实际提交、按目标线验证、推后 ls-remote 回读、钉钉群通知），不当普通 git 快进/merge 处理；feature 分支快进进发布线还会把依赖升级等非需求提交一并带入（2026-10-21 DFHIS-32800 合 16.1 只做快进推送、未发群通知，补合 15.3 才走全流程）；必须先按服务分类、复制或克隆到隔离工作区，禁止直接修改原始仓库目录；合并推送成功后必须向钉钉群发送合并通知（见 dingtalk-group-notify）。当不能整体 merge 长生命周期分支、需要跨分支合并提交、发版合并、需求合并到 release、合并后发群通知时使用；也用于用户说"合入 dev"但需先核对 dev 是否为真实发版线（df-web-mobanbjq/df-mic-mobanku 的 dev 为 2022/2024 陈旧占位；医保线无目标 ref 时的 dev 例外口径）；以及"先合后补表"清单的等价性判定；也用于合并后复验漏合（原提交新增行命中率、import/export 链、多文件提交只落一部分）、冲突中断后续跑、清单全覆盖审计（未执行项误判已包含、cherry-pick 溯源解析、与参考发布线对照补漏）、Excel 原表双 sheet 回写（合并成功/合并失败）、集成分支 merge/* 推送后必须快进落地清单目标发布线（只推集成分支、目标线零提交会被用户在 GitLab 判为没合并；回答"都推送了吗"与发钉钉通知都以目标线远端 tip 为准）与执行/验收/静态复核多会话分工；也用于反向把发布线（SP19/SP20/15.3/16.1）整并回短生命周期的 feature 需求分支；以及缺陷 hotfix 已推但客户所在发布线仍带缺陷、需要把 hotfix 合入该线（先判该线是否接受 merge 合入）的场景；以及撤销已 cherry-pick 进多条发布线的 commit（同一改动各线 SHA 不同，须逐线定位并 revert，revert 冲突只删被撤特性、保留目标线后续演进）；也用于客户现场版本分支（如 release_2.15.3_hnxx_260122）为基线开发、同一缺陷并行覆盖多条发布线（SP19/SP20/15.3/16.1）的交付（每线独立 clone 与提交，推送直接回发布线；只推 hotfix 过程分支会被用户判为没做）；也用于现场模块停在主线旧提交（版本信息弹窗给出 SHA）、要求「单独拉分支」再把某单号修复合入的客户分支场景（以弹窗 SHA 为基线、按客户简称命名、旧基线上写死行号的测试适配、旧锁文件私有包下架导致无法本地构建）。按单号把缺陷修复合入发布线时，合并前必须先用云效工单「服务端变更/客户端变更/数据变更」三字段核对目标仓库与数据变更全集——hotfix 分支世系只是候选池，曾漏护士站前端被用户纠正（§0.3）。另含 RC 存量失败套件（他机绝对路径、断言未跟上已文档化契约）按用户要求本轮修掉、而不是推给原需求的口径，以及零冲突 pick 仍可能把目标线测试改红的判别。也用于大批量双线预检（等价判定链且须核文件清单覆盖、票号最终态缺口核对、清单分支在远端已删除时从源仓残留引用恢复或跨线补合、可复用预检脚本），以及同批的大批量执行（机器跑净 pick、冲突后余量标 BLOCKED 待执行、按仓分组解冲突、空提交按成因分类），以及乱序跨线 cherry-pick（先合修改提交、后合建文件提交）导致目标线文件静默缺中间改动须做终态树 diff 对齐；不适用于「十个原 agg 服务 → df-agg-service 的 15.3 单需求稀疏移植」，该场景改用共用技能 dfhis-agg-requirement-merge。
---

# HIS 发版分支隔离 Cherry-Pick 合并流程

## 适用场景
HIS 项目中，RC/集成分支是长生命周期分支（含上千条提交、几十个单号），**不能整体 merge**。需要按 Excel/钉钉清单中的服务、需求分支或单号，逐个 cherry-pick 实际特性提交到目标 release/RC 分支。

## 技能分流：agg 15.3 单需求稀疏移植（2026-11-13）

本技能负责**按 Excel/钉钉清单，把多服务、多需求批量 cherry-pick 到多条 release/RC 发布线**。以下场景不要套用本流程，改走共用技能 `dfhis-agg-requirement-merge`：

| 判定项 | 本技能 his-release-merge | dfhis-agg-requirement-merge |
|---|---|---|
| 输入 | 多服务、多需求的 Excel/钉钉合并清单 | 单个来源 agg 服务 + 精确来源分支 + 一个 DFHIS/ORIGIN 编号 |
| 目标 | 15.3 / 16.1 / SP19 / SP20 等多条发布线 | 固定 `df-agg-service` 的 `release_2.15.3_250515` |
| 动作 | 隔离副本逐条 cherry-pick、双线验收、钉钉群通知 | 单需求稀疏移植 + 去重 + 聚合仓门禁测试 + 稀疏回执 |
| 同步游标 | 无 | **禁止**推进 `latest_checkpoint` / `verified_through`，不得写成整仓连续同步完成节点 |
| 迁移清单 | 不读 `migration/` | 来源映射只取目标最新 release 的 `baseline.lock.json.sources` + `sync-ledger.json.supplemental_sources` |

agg 场景取证可走 HIS Knowledge MCP（hermes `http://192.168.1.10:9020/mcp`，engineer 凭证可见）的只读工具 `dfhis_plan_requirement_merge`：入参 `service` / `source_branch` / `work_item` / `workspace`（服务端平铺项目根，含 `df-agg-service`）/ `fetch`（默认 false），返回候选 SHA、文件映射、保护项与阻断项。`tool_status=blocked` 表示计划含阻断项，须逐条处理后再继续；`ok=false` 表示未产出结构化计划。该工具**只产出计划**，不执行移植、测试、提交、推送，也不推进任何游标，不能替代 §2 去重、§5.7 完整性核对或专用技能的聚合门禁测试。无此 MCP 时用专用技能自带的 `scripts/plan_merge.py` 本地执行，合同不变。

两个技能共同的底线不变：编号匹配只是候选池，必须逐条核验真实 diff、父提交与依赖；不得把 `target..source` 整段或整分支世系当清单；判「已包含」必须给目标 ref 祖先关系 + 目标树回读证据；推送前确认、推送后回读远端 tip。批量清单里若混入 agg 单需求行，单独挑出按专用技能处理，不要在同一批次里混用两套验收口径。

### agg 系服务交付收口：agg-service 合并步骤不可漏，且先核目标仓存在（2026-11-16 DFHIS-32904 用户纠正）

场景：把 `df-agg-jiancha` / `df-agg-jianyan` 等原 agg 服务的修复交付到 15.3/16.1/SP20 多条发布线后，用户明确要求"还得调用 agg-service 代码合并技能，合并到 agg-service 上"。

- **错误做法**：业务仓分支推完就宣告交付完成，等用户追问才想起聚合仓移植；或为了满足 `dfhis-agg-requirement-merge` 里写死的 `df-agg-service` 目标，虚构仓库、把两个独立 agg 仓再合并一遍充数。
- **正确做法**：agg 系服务的交付清单固定包含"统一聚合仓稀疏移植"一步，主动调用 `dfhis-agg-requirement-merge`，回执里写明该步状态（已合 / 阻断+原因），不能只在被追问时补做。
- **先核目标仓真实存在**：本地 workspace 是否有 `df-agg-service` 目录、GitLab 是否能查到。2026-11-16 实测本机与 GitLab 均未找到该仓，规划器报 `仓库目录不存在：df-agg-service` 并阻断；实际聚合代码在 `df-agg-jiancha`（15.3 `a66d597`，已含原修复 `f74799b`）与 `df-agg-jianyan`（`d66956c`）。核实不到时按 blocked 回报实际聚合仓/分支/已含提交，请用户提供目标仓地址——不虚构仓库，也不把独立仓重合一遍当交付。
- "agg-service" 也可能指运行期服务名/统一服务发现名，不等于 Git 仓名；先核实再动手。

## 核心原则
1. **禁止污染原始仓库**：源代码目录只允许读；禁止在源目录执行 `fetch`、`pull`、`worktree`、`checkout`、`cherry-pick`、`merge`、`reset`、`clean`、`commit`、`push` 或其他会写工作区/.git 元数据的命令。所有可变操作必须在本次会话的隔离副本中执行。
   - 例外：定时工作区更新任务（`his-workspace-batch-pull`）由任务指令明示授权对聚合目录整仓 `git pull`，不受本条约束。
2. **先分服务再合并**：HIS 代码目录通常是多仓库聚合目录，必须按清单服务名映射到具体 `.git` 仓库后逐仓处理。
3. **只合需求的实际 diff，不合分支世系**：长分支里的底层提交大多已通过别的路径进过目标分支。只能 cherry-pick 与当前需求/特性有证据关联的提交；不得把 `target..source`、`merge-base..source` 或来源分支历史中的无关提交整体纳入待 pick 列表。
4. **冲突时还原原始 diff**：用 `git show <原提交>` 看真实改动，只套用该 diff，不把世系里别的提交改动拖进来。
5. **先建特性提交集合，再执行**：每个待 pick SHA 都必须写明入选依据（单号、分支名、文件 diff、提交主题/body、父子依赖）。依据不足的提交只列为“排除/待确认”，不要执行。
6. **逐条 cherry-pick**：一次一条，遇冲突立即停下解决，不批量。
7. **不能承诺一次性完美合并**：清单字段、服务映射、分支存在性、提交依赖或冲突任一项不确定，都必须停在预合并计划阶段请用户确认。
8. **推送前必须校验 + 用户确认（含单云效需求 16.1 闭环常设授权例外）**：批量 Excel/钉钉清单及非 16.1 发布线（`release_2.15.3_*`、`SP19`/`SP20`、客户专属线等）默认不推送，须经用户确认后执行。**单云效需求 16.1 闭环常设授权例外（2026-12-20，与 `yunxiao-requirement-archiver/references/delivery-workflow.md` 同步）**：常规 CloudHIS 单需求经四步前置门禁全绿（独立代码 Review 0 P0/P1 + 实测与构建通过 + SQL 门禁 `check_data_change.py` 退出码 0 + 脱敏截图与结果评论已回写云效并只读回读无误；若属三省六部前置门禁任务则须先获门下省「准予放行」），且在隔离副本 `cherry-pick -x` 到 `RC_2.16.1_250514` 为 0 冲突、通过 §5.7 完整性核对与目标线校验时，可直接显式 refspec 推送并 `ls-remote` 回读远端 SHA，随后按第 11 条发送钉钉群通知；若遇任何冲突、测试变红、门禁未过或目标仓远端不存在 `RC_2.16.1_250514`，仍必须硬阻断停止并汇报（严禁盲目新建 `RC_2.16.1_250514`）。
9. **服务归属不猜测**：服务别名、页面归属或仓库映射无法从清单、本地代码和 Git 证据确认时，先调用 HIS MCP `dfhis_agent_chat` 询问候选归属；其结论只能作为线索，仍须用本地仓库和提交 diff 验证。工具不可用时记录限制并请用户确认。
10. **合并后走可执行验证**：通用 HIS 仓库使用 `his-workflow-harness`，医共体仓库使用 YGT harness；按仓库声明切换 Node/JDK/包管理器，并保留 build/Jenkins/deployment/smoke 证据。
11. **推送成功后必须发群通知（与 `delivery-workflow.md` 统一口径）**：批量发版合并与单云效需求四步全绿后的 16.1（`RC_2.16.1_250514`）正式合并推送成功且 `ls-remote` 回读远端 tip 一致后，均按 `dingtalk-group-notify` 向 HIS 团队钉钉群发送合并完成通知（正文顶部固定代码修改者与修改时间；再列目标分支、仓库、需求号及其云效链接、sha 区间、验证结果、冲突说明）；**通知未发出不算发版合并完成**，Review 未过、仅预发演练或推送失败时严禁抢发通知。**例外：被主会话派发的合并 worker**——任务书明确写「通知由主会话处理/不要发钉钉」时按用户指令跳过，并在回报里写明未通知及原因；用户指令优先于本技能的强制通知条款。
12. **GitLab 传输统一走通用技能**：网络分类、授权 IP、内存认证和安全 push 使用 `gitlab-network-delivery`；本技能继续负责发布线、提交等价性、隔离合并和目标线 tip 验收，不复制网络命令。

---

## 执行模式与路径发现

先区分“合并预检”和“执行合并”。用户仅要求预检时，不进入复制/执行步骤，不创建文件、目录或隔离副本；只读 Excel、相关文件及 `git status/log/show/diff/branch`。使用 `GIT_OPTIONAL_LOCKS=0` 防止 `git status` 刷新索引，diff 禁用 external diff/textconv。即使其他步骤、记忆或经验建议 fetch，也不能在预检阶段运行。来源/目标只按已有本地和远端跟踪 ref 检查，远端新鲜度标注“未联网刷新”；仅凭文件交集只能报告潜在冲突，不能声称已模拟合并或无冲突。

禁 fetch 时判断引用新鲜度：看各仓 `.git/FETCH_HEAD` 或 remote-tracking refs 的 mtime（定时 `his-workspace-batch-pull` 任务当日刷过即新鲜）。引用新鲜时 SRC_MISSING 就是分支真缺失，不要再归因“引用陈旧”。对缺失行同时做两类只读分类：相近分支名扫描（连字符/下划线互换、有无 `DFHIS-` 前缀、v2 变体），以及 Excel 提示 SHA 用 `git cat-file -e` + `git branch -a --contains` 区分“对象不存在 / force-push 孤儿对象 / 存在但不在任何分支”，分类列行号请用户确认；提示 SHA 不是分支 tip 祖先时默认按 tip 并如实标注疑 force-push（2026-10-27 预检实证）。

源码根目录按当前执行主机发现，不使用跨主机固定路径，不从 Orca 当前任务所选仓库推断：

1. 用户已明确提供本机路径时，先验证该路径；否则读取 `HIS_SOURCE_ROOT`、`DFHIS_SOURCE_ROOT`。
2. 检查 Excel 所在目录及父级附近的 HIS/code 聚合目录。
3. 检查当前用户 `HOME`/`USERPROFILE` 下常见 workspace/source/projects 目录。
4. 只有目录内存在多个 Git 仓库且能匹配清单服务名，才确认根目录。发现不到或存在多个独立候选时停止，请用户提供本机根目录；不要扩展为全盘扫描。

跨平台默认候选顺序：`$HIS_WORKSPACE_ROOT` / `$HIS_SOURCE_ROOT` / `$DFHIS_SOURCE_ROOT` -> 当前工作区包含 `backend/` 与 `web/` 的祖先目录 -> macOS/Linux 常见目录 `~/workspace/code/dongfang/his` -> Windows 常见目录 `D:/his/code`。每次执行仍须校验目标目录存在且包含清单对应仓库，严禁跨主机硬编码个人用户绝对路径。

macOS 主机注意（2026-10-27 实测）：该机聚合目录缺医保线各仓（`df-mic-yibao`、`df-mic-yibao-xinjiang`、`df-mic-yibaogl`、`df-agg-yibaogl`、`df-bff-yibaogl`）与 `web-wuzi`。清单命中时不要误判”本机无仓库、无法处理”：这组仓在 GitLab `df-his-yb` 组（不在聚合目录 clone 清单内），直接克隆到隔离区即可（2026-10-27 批次实证落位 backend/yibao/、backend/bff/df-bff-yibaogl、web/ykf/df-web-wuzi）；禁止拿相近仓顶替。注意 `df-mic-yibao-xinjiang` 没有 RC_2.16.1/release_2.15.3 目标线（只有 release_2.2407.14 等旧线），命中即列行请用户拍板，勿硬找目标；`df-sapi` 本机 clone 无 119 端 remote（双远端陷阱在此机表现为 119 端缺失）。本机 xlsx 处理：openpyxl 装在用户 site-packages，**普通 `python3` 直接可用**；`python3 -I` 会屏蔽用户 site-packages 导致 `ModuleNotFoundError: No module named 'openpyxl'`（2026-10-27 实测踩坑），openpyxl 脚本不要加 `-I`（在 /tmp 下运行即可）。仅当 openpyxl 确实缺失时才退回标准库 `zipfile` + `xml.etree` 直读 sharedStrings/sheet。例外：运行环境安全规则要求以 `python3 -I` 读桌面下载的清单（untrusted 文件）时，直接写标准库 `zipfile`+`xml.etree` 解析器（2026-11-19 SP20 批次 `read_xlsx.py` 实证可用），不要为保 openpyxl 而去掉 `-I`。

2026-11-24 批次补充：副本 origin 由 `gen_repolist.py` 归一——把聚合目录各仓 origin 里的 `git@192.168.1.206:`、`ssh://git@192.168.1.206/`、`git@119.3.123.58:2289:` 前缀换成 `git@gitlab.df-mic.com:` 并补 `.git`，当批 53 仓 clone/fetch 全部成功（`logs/clone-summary.txt`）。从 GitLab 直克的仓及路径：`df-agg-feiyongkz`→`df-his-backend/cw/`、`df-mic-gongzuoliu`→`df-his-backend/base/`、`df-mic-yibaogl`/`df-mic-yibao`→`df-his-yb/`、`df-his-op-service`/`df-his-op-web`→`df-his-op/`、`df-web-buliangsj`→`df-his-frontend/ylgl/`、`df-web-guizeyq`→`df-his-frontend/lc/`。`df-web-wuzi` 的远端在 `df-his-frontend/ykf/`（不在 `df-his-yb` 组），本地聚合目录已有 `web/ykf/df-web-wuzi`。

开始执行合并时，隔离工作区优先取 `HIS_RELEASE_MERGE_ROOT`、`DFHIS_RELEASE_MERGE_ROOT`，否则使用当前会话可写目录下的 `his-release-merge/<批次>`。验证隔离路径不在源码根目录内部。预检时只计算计划路径，不创建或探写。

预检输出顺序：服务分类和无法确定的记录；需要复制/合并的仓库、精确来源/目标 ref、候选 SHA 依据和风险；冲突或潜在冲突文件、当前状态和下一步建议。需要确认时先列具体 Excel 行号、服务、分支和原因。目标版本列为空时保留待确认，可以分别分析用户给出的两条目标线，不能据此自动选择合并方向。

## Step 0: 读取并规范化合并清单

### 0.1 解析 Excel/钉钉清单
对 `.xlsx` 清单先做只读解析，至少识别这些列：

| 列 | 用途 |
|----|------|
| `类型` | 服务端/客户端，用于分组 |
| `服务及分支` | 同时包含服务别名和一个或多个候选分支，必须拆分 |
| `需合并分支` | 版本线备忘，已知映射见下；不能把 `15.3`、`16.1` 字面量直接当 Git 分支名 |
| `是否完成合并` | 默认跳过 `已合并`、`无需合并`，除非用户明确要求复核 |
| `备注` | 可能含需求链接、异常说明、重发/重启等非代码项 |

拆分规则：

```text
服务及分支 = <服务别名><空白><候选分支文本>
候选分支文本按 |、逗号、空白 分段后，保留像 feat/feature/hotfix/bugfix/RC/release/DFHIS 的分支或单号 token。
纯版本 token 按版本线映射处理，不当作来源分支。
```

已知版本线映射：

| 清单版本 | Git 分支 |
|----------|----------|
| `16.1` | `RC_2.16.1_250514` |
| `15.3` | `release_2.15.3_250515` |
| `SP19` | `release_2.15.3_SP19_tag_260830` |
| `SP20` | `release_2.15.3_SP20_261013` |

SPxx 是 **15.3 线的补丁线**，命名 `release_2.15.3_SP<nn>[_tag]_<YYMMDD>`，不要到 16.1 线里找；16.1 线通常只有 `RC_2.16.1_250514` 一条（2026-10-27 df-agg-zhuyuanyz 实测）。SP 线与主线是交叉包含关系（SP20 的提交常已全部进入 15.3 主线），合并/合入前先做包含判定。同一 SP 号可能并存多条 ref：df-mic-lc-zhuyuan 除 `release_2.15.3_SP19_tag_260830` 外还有活线 `release_2.15.3_SP19_261116_xarm`，曾按「最新活线」推断误选、被用户纠正（2026-11-20）。映射表与清单都没提到的同名 ref 不要自动选，歧义时让用户拍板。

来源 token 先判版本线名，再当分支（2026-11-19 SP20 批次、用户 AskUserQuestion 确认口径）：

- **PORT153 行**：「需合并分支/服务及分支」列写 `15.3` 或完整线名 `release_2.15.3_250515` 时，语义是"该需求已在 15.3 线交付，把相关提交移植到目标 SP 线"——**按 bug/req 票号（或备注里的提示 SHA）从 15.3 线挑相关提交 cherry-pick**（`git log origin/release_2.15.3_250515 --grep="<票号>"`），不是把 release 线整分支当来源分支合。自写分支正则时注意：`release_2.15.3_250515` 以 `release` 开头、会被典型分支正则命中，本批曾因此把 4 行误分类为 NORMAL，靠逐行核对才纠正——版本线名必须先于分支名匹配。
- **VTOKEN 行（版本 token 歧义）**：如 `fix-33166|RC_2.16.1`、`xx | 16.1 | 15.3`，默认口径=只把其中的命名 feature/hotfix/fix 分支合入目标 SP 线，版本 token 视为备忘不展开；确需跨线移植的行单独列行问用户。

若一行写 `15.3|16.1`，通常表示需要把来源需求分别落到两个目标分支，或检查两个版本线的合并状态；执行前必须让用户确认是“从 16.1 合到 15.3”、还是“同一需求分别合入 15.3 与 16.1”。没有确认时不要自动选择方向。

清单行服务名/来源不清时，查云效对应 bug/req 工作项的「客户端变更/服务端变更」字段——常明示 `仓库名 + hotfix 分支 + 版本线`（2026-11-19 R95 实证：字段写 `df-web-main hotfix-xxx|SP19|SP20`，据此定仓并发现 R95 与 R121 同项需去重）。

遇到 `需要重新编译`、`无变更但需要重发`、`重启`、空分支、只有版本号、服务名无法识别时，标记为 `人工确认`，不要自动合并。

### 0.2 生成待处理计划
按 `类型 -> 服务别名 -> 候选分支/单号` 分组输出：

```text
服务类型 | 服务别名 | 仓库候选 | 来源分支候选 | 目标版本线 | 状态 | 行号 | 备注
```

必须先给用户确认以下内容再执行合并：

- 服务别名到真实仓库路径的映射。
- 来源分支和目标分支的精确 Git ref。清单中的 `16.1` 必须展开为 `RC_2.16.1_250514`，`15.3` 必须展开为 `release_2.15.3_250515`。
- 跳过 `已合并/无需合并` 的行是否符合预期。
- 非代码项、重发项、重启项是否只记录不合并。

### 0.3 合并范围完备性：工单三字段是仓库全集，hotfix 世系只是候选池（2026-11-20 DFHIS-31909→SP19 用户纠正）

按单号（而非批量 Excel 清单）把某缺陷修复合入发布线时，目标仓库全集以云效工单结构化字段为准：**「服务端变更」「客户端变更」「数据变更」三字段逐个读全**，与 hotfix 分支提交世系对差后再建合并计划。上面 0.1 的「字段定仓」不是"来源不清时才查"的兜底，而是每个单号合并前的范围完备性核对。

- **错误做法**：只从 hotfix 分支世系建特性提交集、合并推送并发钉钉（本例 df-mic-yaokufang 5 条链 `99d9b3831..cc59366f5`），就当「该单修复已合入 SP19」。工单「客户端变更」还写着 `df-web-zhuyuanhsz:hotfix-DFHIS-31909`（病区护士站前端），靠用户追问「这个单子不止一个目标仓库吧？还有护士站 合并了吗？」才发现漏合，补推 `9a992374a..2de35620a` 才闭环。git 分支只反映提交者推过什么，不反映工单验收范围。
- **正确做法**：动手前 `get_work_item` + 字段回读，把三字段解析成「目标仓库 × 分支 × 数据变更」清单写进预合并计划；每完成一仓打勾，三字段全部覆盖才允许宣布该单合并完成、发钉钉。
- **数据变更字段挂 DDL 时，代码合完 ≠ 可发布**：DDL（本例 `alter table df_yaokufang.yf_yizhusqdfjsf alter column yuanfujsfid type varchar(50)`）须随该发布线发版同步执行，否则后端修复运行期因列宽不足写失败；写进钉钉合并通知的「提醒」段。
- 前端仓锁文件与 package.json 存量不同步、离线缓存未命中时，不为此改锁文件：静态校验（`node --check`、与已发布线逐字 diff 比对）后在通知里如实注明「未跑本地构建，以发布流水线构建为准」。

---

## Step 1: 服务仓库发现与隔离副本

### 1.1 发现多仓库目录
在 HIS 聚合代码目录只做读操作：

```bash
find <his-code-root> -mindepth 1 -maxdepth 5 -type d -name .git -prune -print
```

为每个仓库记录：

```text
分类路径（backend/base、backend/lc、web/lc 等） | 仓库名 | 绝对路径 | remote.origin.url | 当前分支
```

服务名匹配优先级：

1. 精确匹配仓库名。
2. 规范化前缀匹配：`df-`、`df-mic-`、`df-agg-`、`df-bff-`、`df-web-`。
3. 既有别名映射表。处理旧 Jenkins 名称或业务别名时，先完整读取技能内置权威快照 [references/service-aliases.md](references/service-aliases.md)；若本机设置了环境变量 `$HIS_SERVICE_ALIAS_FILE` 且文件存在，则优先读取并比对差异。它明确映射 `gy-jichufw → df-mic-jichufw`、`jj-guahao → df-mic-jj-menzhen`、`ykf-jichuyw → df-mic-yaokufang` 等，仍须用本机仓库及清单提交验证。删除线仅作历史别名线索，新名称为空、拼写不一致或缺表时不补猜映射，列具体行号请用户确认。

若一个服务别名匹配 0 个或多个仓库，停止该服务的合并。

### 1.2 复制到隔离工作区
为每个确认过的真实仓库创建独立副本。推荐使用不会修改源仓库元数据的本地克隆：

```bash
mkdir -p <session-workspace>/his-release-merge/<batch-id>/<type>
git clone --no-local <source-repo-path> <session-workspace>/his-release-merge/<batch-id>/<type>/<repo-name>
```

不要用 `git worktree add`，除非用户允许修改源仓库的 `.git` 元数据。复制后所有命令都在副本执行：

```bash
cd <isolated-repo>
git remote -v
git status --short
```

**`git clone --no-local <源仓路径>` 的 origin 会直接指向本地源仓库，不是 GitLab。** 改 remote 前就推送，feature 分支会写进源仓（2026-11-17 VTE 实测源仓多出 `feature-vte-portal-contract-20261117`，违反「源目录只读」）。克隆后立刻 `git remote set-url origin <真实远端>` 再 fetch；已误推的在源仓 `git branch -D <误推分支>` 并回读。副本的 remote-tracking refs 继承自源仓、可能落后（同次 RC 头读到 `e76fb6bb`，远端实际 `549b9f81`），推送与祖先判断前必须以真实远端 fetch 结果重算。

如需更新远端引用，只在副本中执行：

```bash
git fetch --all --prune
```

---

## Step 2: 预合并分析

### 2.0 先验证目标分支是不是发版线（dev 常是陈旧占位）

用户说"合入 dev"不等于 dev 是本需求的生效发版线。DFHIS 仓库的 `origin/dev` 常多年不更新：2026-10-22 实测 `df-web-mobanbjq` 的 dev 停在 2022 年、`df-mic-mobanku` 的 dev 停在 2024 年，都不含当前业务线的首版功能。把本轮增量直接 pick 上去会缺组件/后端方法，编译和运行都不成立。

- 动手前先看目标分支时间与内容：`git log -1 --format='%h %ci %s' origin/<target>`，再 grep 本轮改动依赖的首版符号（表/字段/服务方法/前端组件）在目标分支是否存在。
- **目标分支缺首版功能时，不要为了满足"合 dev"先把整套前置功能搬进 dev**——那是另一条业务线的交付，范围和风险都超出本需求（DFHIS-32118 一度开始补前置，被用户一句"dev需要合吗？"叫停）。
- 正确结论形态：如实报告"dev 不含首版功能、不是本需求发版目标"，改按实际发版线合入（16.1 → `RC_2.16.1_250514`，15.3 → `release_2.15.3_250515`），并请用户确认。纯注释/文档类改动可以单独合 dev，不影响功能。
- **医保线 dev 例外（2026-10-27 用户口径）**：医保相关仓库（GitLab `df-his-yb` 组，如 `df-mic-yibao*`、`df-*-yibaogl`、`df-bff-yibaogl`）若两目标 ref `RC_2.16.1_250514` 与 `release_2.15.3_250515` 都不存在，**合入 `dev` 即算成功**；dev 已含需求提交就按双线完成验收，不得以"仓库无 15.3/16.1 目标 ref"判失败（R32 即按此口径由失败改判通过）。该例外仅限医保线无目标 ref 的仓库；其他仓仍须先做上面的 dev 陈旧占位核验，不得套用此口径把增量塞进陈旧 dev。
- **共享契约仓 `df-his-api` 的版本线例外（2026-11-16 手麻 SAPI 实证）**：该仓只有 `dev` 集成分支，没有 `release_2.15.3_*` 或 `RC_2.16.1_*` 版本线分支。发版清单命中 `df-his-api` 时，先 `ls-remote` 确认不存在，再按用户口径记「无对应分支，仅合入 dev」，继续其他业务仓的逐线 cherry-pick；不要为对齐清单新建版本线分支，也不要把「仅推 dev」报成漏线。共享 DTO 改动先按 `dfhis-shared-api-contract` 合 `dev`；SNAPSHOT 未发布时在交付说明里单列该边界。注意：这只说明契约仓的合并去向，不等于消费方已可用；快照未发布时消费方功能仍按陷阱 14 判未交付。
- 用户随后明确“合并到 15.3 分支和 16.1 分支”时，该指令已经授权本需求分别合入上述两个精确目标并正常推送；完成必要验证后直接执行，不再重复询问是否合并，也不要把提测状态问答替代实际合并。仍只合当前需求的实际 diff，不扩大为部署或其他分支更新（DFHIS-32118，2026-10-22 用户纠正）。
- **多仓需求交付后主动枚举所有版本线，不等用户追问（2026-11-22 VTE 事件链）**：16.1 已发布 152 后用户仍问「15.3 分之有合并吗？不要遗漏合并。遇到冲突要及时处理解决，要代码 review」。正确做法：把该需求涉及的**所有**仓一次列全（业务前端、mic、BFF、共享契约 `df-his-api`、下游宿主仓如 `df-web-zhuyuanysz` 的共用工具文件），逐仓 `cherry-pick -x`，0 冲突后跑该线全量单测/构建，再交独立 review 逐字节比对各线补丁一致，最后推远端并发群通知；只合前端仓或单一后端仓即算漏线。
- **汇报口径与版本线对齐**：向用户汇报合入目标时同时写版本线号和精确 ref（`15.3 → release_2.15.3_250515`、`16.1 → RC_2.16.1_250514`），只报 `RC_2.16.1_250514` 这类内部名会让用户以为目标搞错；也不要在一个合并提案里把 `dev` 和其他目标并列询问——DFHIS-32118 正是因为提案写成“是否合入两条发版线，并将 API 注释合入 dev”，用户回了“好的，合入 dev”，随后被迫解释并叫停补前置。注释/文档类改动若要合 dev，单独提、单独说明不阻塞本需求发版。
- **用户状态质疑不是新的验证轮**：用户问“可以提交测试了吗？验证了吗？”时，按已做/未做分列回答（单测、构建、页面检查 vs 真实保存落库、重开回显、入口联调），并说明云效状态即使已被他人置为“开发测试”也不能当验收证据；回答完立刻继续尚未做的合入动作，不要把问答当成任务完成。

同一需求续修先统一 feature 来源及云效条目，遵循 [需求交付流程的分支来源规则](../yunxiao-requirement-archiver/references/delivery-workflow.md#同一需求统一沿用-feature-分支)。

### 2.1 确认分支与 fork 关系
```bash
# 目标分支 target, 来源分支 source
git rev-parse --verify origin/<source>
git rev-parse --verify origin/<target>
mb=$(git merge-base origin/<source> origin/<target>)
git log -1 --format='%h %ci %s' "$mb"
git diff --stat origin/<target>...origin/<source>
```

- 若 merge-base 是近期：分支同源，cherry-pick 冲突少。
- 若 merge-base 很老：不同版本线（如 2.15.3 vs 2.16.1），冲突概率高，需更仔细。
- 若来源/目标 ref 不存在：停止该服务。

### 2.2 定位每个需求的实际特性提交
目标是建立“特性提交集合”，不是枚举来源分支相对目标分支的全部历史。优先按明确来源分支定位；没有明确分支时，再按需求单号搜索。

来源分支明确：

```bash
git log --reverse --no-merges --format='%h %P %ci %s' origin/<target>..origin/<source>
```

上面命令只用于生成候选池，不等于待 pick 列表。必须逐条判定候选提交是否属于当前需求/特性：

- 提交主题、body、分支名、需求单号或文件改动路径能明确关联当前需求。
- `git show --name-status <sha>` 的文件列表和清单服务/需求描述一致。
- 小型特性分支可把连续相关提交作为一个特性组，但仍需排除 merge、同步、格式化、回滚、其他单号、公共底座升级等无关提交。
- 若某提交只是来源分支世系里的历史、同步主干、合并其他需求、改动文件与需求无关，标记为“排除: 无关历史/非本特性”，不得 pick。

仅有单号 `NUM`：

```bash
git log --all --format='%h %D %ci %s' --grep="<NUM>"
```

如果单号只出现在部分提交里，需结合时间邻近、父子关系和 diff 判断是否属于同一特性组；不能因为在同一来源分支上就把附近所有提交都纳入。

对每条候选提交，排除已在目标里的提交：

```bash
git merge-base --is-ancestor <sha> origin/<target> && echo "已在目标" || echo "需pick"
git cherry origin/<target> <sha>   # 辅助判断 patch-id 等价提交，不能单独作为最终依据
```

对入选和排除都要留证据：

```bash
git show --stat <sha>
git show --name-status <sha>
git show --no-patch --format='%h %P %D%n%B' <sha>
```

> 小型特性分支：可以用 `git log --reverse <merge-base>..<branch>` 列全部独有提交作为候选池，但仍必须逐条筛选。只有提交内容都属于同一需求/特性时，才可作为同一组按时间顺序 pick。
> **注意**：tip 提交可能消息不带单号（单号在 body 或前面几条同特性），可按时间顺序把同一特性组一起 pick；但必须排除不相关历史记录。

**"先合后补表"批次：Excel 空列 ≠ 未合并，等价性双轨判定**（2026-10-27 批次实证：108 行中 90 行目标分支已有同单号内容）：

团队习惯先合代码、后补 Excel「是否完成合并」列。不得以该列为空、或来源 tip ∉ 目标分支，单独判定"需 pick"。**等价扫描必须在隔离副本 clone+fetch 之后执行，这是唯一可信口径**：基于聚合目录本地 refs 的分类不可作判定依据——2026-10-27 批次中一批"需 pick/等价"分类就是被陈旧 refs 带偏，批1 实测（R2/R49/R51）推翻后，双会话确认旧分类整体作废、按 fetch 后重跑结果为准。每行再做目标分支同单号只读扫描：

```bash
git log --format='%h %ci %s' origin/<target> --grep="<NUM>"
```

- 目标侧有同单号命中 → 从「需 pick」降级为「等价性待核」，再双轨核验：①原提交新增关键符号在目标树 grep + `git show origin/<target>:<file>` 逐文件比对（等价提交的文件清单必须覆盖原提交全部文件，防 squash 丢文件）；②`git cherry` 的 patch-id 仅作参考，不单独定结论。已含则留证据跳过，缺失才 pick。
- **镜像 ≠ 合并**：两版本线 diff 中混有 Revert 和多个不同需求的提交（15.3→16.1 镜像式差异）时，禁止整体镜像，必须请用户明确具体需求提交范围后再 pick（2026-10-27 R55 教训）。

### 2.2.1 大批量双线预检：等价判定链、最终态缺口、远端已删分支（2026-11-24 批次实证）

场景：清单 246 行全为 `15.3|16.1`、涉及 53 仓，逐行手敲 §2.2 的等价扫描做不完。本批用只读脚本在隔离副本上完成预检，口径如下（脚本在 macOS 主机会话工作区 `dongfang/merge-branch/scripts-20261124/`）。

- **等价判定链**（逐条来源提交 × 每条目标线，按序短路）：祖先已在目标 → 目标线提交的 `(cherry picked from commit <sha>)` 命中 → patch-id 命中 → 新增行命中率（本批阈值：≥99% 全含、60%–99% 部分包含、<60% 缺失）。**trailer 或 patch-id 命中后仍要核文件清单覆盖**（来源提交文件集 ⊆ 目标侧等价提交文件集的并集）；缺文件的（如冲突时被剔除的测试）单列「同 patch 但目标缺文件」，不能判已包含。这是 §2.2「防 squash 丢文件」的批量化写法。
- **整条发布线的 patch-id 集合**：`git log --no-merges -p --since=<起始日> --format='commit %H' <目标ref> | git patch-id --stable`。`commit <sha>` 头是 patch-id 识别提交边界所需，不能省；本机 git 2.56 下 `git rev-list -p` 直接报 usage，别用（本批 `analyze.py` 注释记录，未另行复测）。
- **同票号提交要全库找**：`git log --all --no-merges --grep=<票号> --grep=<云效工作项 hex id>`，结果分「已在某条发布线」「只在其他引用」两组。来源分支还在时只打标记交人工复核（一组是某线有、另一线没有；另一组是分支之外的后续提交，与陷阱 32 同型）；来源分支已不存在时，以线上同票号提交为 pick 来源做跨线补合。
- **票号最终态缺口核对**（与 §5.7 逐提交新增行命中互补）：同票号多条提交互相改写时，逐提交命中率有假缺失。改以来源分支 tip 为准——票号新增且 tip 仍存在的行，目标同路径文件里必须有；票号删除且 tip 已无的行，目标里还在即 stale；tip 上已不存在的文件不再要求。合并后把目标 ref 指向 `merge/<批次>/<线>` 复跑同一检查。
- **来源分支在远端已删除**：`git clone --no-local` 只把源仓的 `refs/heads/*` 带进副本的 `origin/*`，改 origin 并 `fetch --prune` 后副本里就找不到这条分支，而聚合目录的源仓可能还留着陈旧的 `refs/remotes/origin/<分支>`。先回源仓确认残留引用（`git -C <源仓> for-each-ref refs/remotes/origin | grep <分支>`），有就在副本加第二个 remote 指向本地源仓（本批命名 `srcref`），把该引用抓进独立命名空间再分析；**恢复出的 tip 必须等于清单提示 SHA** 才可用（本批 R127 `df-web-bui`：源仓残留 ref 的 tip 与 Excel 提示 SHA 一致）。恢复不了再走跨线补合，两者都没有才列 `SRC_MISSING` 请用户拍板。
- **脚本链**（只读 `ws/` 隔离副本；换批次改批次根路径、别名表、起始日期）：`parse_rows.py` 清单分类 → `gen_repolist.py`（归一 origin URL）+ `clone_all.sh` 并行克隆 → `yx.py` 批量取云效票号与三字段 → `analyze.py` 产出 `plan/decisions.tsv`、`picks.tsv`、`commits.json` → `review_view.py` 分片打印待人工复核行 → `gap.py` 最终态缺口 → `anc.py` 查单行提交在各线的祖先标记。脚本只产出候选与标记，pick 前仍按 §2.4 逐条确认。

证据等级：判定链、脚本链、R127 恢复有当批 `plan/decisions.tsv`、`plan/list-dump.txt`、源仓 `packed-refs` 与副本 `refs/remotes/srcref/` 回读；最终态核对只有脚本实现，本批输出未留存，命中率阈值与分类为该批设定，复用时按批次调整。

### 2.3 确定依赖顺序
先看拓扑，再核真实代码依赖：

```bash
git log --oneline --first-parent -3 <sha>
git show --no-patch --format='%P' <sha>
```

若 A 的父提交是 B 的 tip → 只说明提交顺序，**提示检查合并顺序**，不能单独证明功能依赖；是否需要把 B 带入本次合并，必须按下面的三步核验。
若候选提交中含 merge commit，必须人工确认 `-m <parent-number>`，默认不 pick merge commit。

**依赖 ≠ 提交顺序：先拆增量，再验前置是否已存在**（2026-11-13 DFHIS-31939 → SP19 实证）：

- **错误做法**：看到报告说"修复 SHA 是 X"、且 X 的父提交链上有其他提交，就把整条父链都列为"待合入依赖"。实际 X 可能只是后续审计/测试补丁，核心行为早已由更早提交带入目标。
- **正确做法**：
  1. **读 X 的实际 diff**：区分"本次增量"与"历史前置行为"。例：811d5128e 的生产改动只是逐条费用审计快照（`JSON.toJSONString(mzYiZhuFyList.get(0))` → `JSON.toJSONString(yiZhuFy)`）+ 新增测试；而"费用缺失告警跳过"幂等逻辑来自更早的 48db3dfd4（DFHIS-31898），前者不含它。
  2. **验证前置已在目标**：对前置行为用 `git merge-base --is-ancestor <pre-sha> origin/<target>` + 目标最终树回读（方法/blame 确认幂等逻辑在位）证明存在，则不重复 pick，依赖清单为空。祖先关系/patch-id 之外必须看目标最终代码。
  3. **只有前置确实缺失且为必要依赖**，才列入依赖集合并先于主提交合并；不得把无关父提交带入。
- **证据等级**：合并完成 ≠ 已部署/已验收；回执里如实写"未触发部署、未做运行环境验收"。

**旧发布线缺少清单外的前置重构（2026-11-19 SP20，DFHIS-33084）**

- 错误做法是直接带入另一个需求的整组重构，或用跳过、判空的状态掩盖原需求还缺行为。
- 从来源提交提炼必须保留的行为，核对目标线的实际入口和可复用实现。有等价落点时，在已确认的范围内做最小适配，记录来源 SHA、适配 SHA 和关键行为的验证证据。确需引入清单外前置时，先说明具体依赖和影响范围。
- SP20 缺少 DFHIS-32801 的 `iframeParamTemplate` 重构。用户确认沿用旧线内联占位符流程，给主壳病历夹入口固定 `patientKey` 和患者参数快照，在提交或打开 URL 前复核归属。适配提交 `ebff4c4` 的 9 个占位符断言通过，真实入口和切换患者的运行态验证仍待做。

### 2.4 输出待合并清单
列出：Excel 行号 → 服务 → 仓库副本路径 → source → target → 入选特性提交数 → 入选 SHA 列表和依据 → 排除 SHA 列表和原因 → 是否有依赖/merge commit/空提交风险。**先给用户确认顺序再动手**。

若无法说明某个 SHA 为什么属于当前需求/特性，默认排除并请用户确认。禁止输出“来源分支独有提交 N 个，所以全部 pick”这类计划。

---

## Step 3: 执行 Cherry-Pick

### 3.1 准备
```bash
git switch -c merge/<batch-id>/<repo-name> origin/<target>
git status --short             # 必须干净
base_before=$(git rev-parse HEAD)
printf '%s\n' "$base_before" > <session-workspace>/his-release-merge/<batch-id>/logs/<repo-name>.base-before
git config rerere.enabled true # 可选：只在副本记录重复冲突解决
```

### 3.2 逐条 cherry-pick（按 Step2 的依赖顺序）
只允许 pick Step2.4 中已确认的“入选特性提交”。不得临时追加未分析 SHA，也不得用范围表达式执行 cherry-pick。

```bash
git cherry-pick -x <sha>
```

- **EXIT 0**：自动合并成功，继续下一条。
- **EXIT 1（冲突）**：进入 Step 4。解决后按 §5.8 核对并续跑该仓、该目标线的剩余计划；外层脚本退出后的未执行项仍为待执行，不能计作已包含。
- **空提交/重复提交**：用 `git show <sha>`、`git cherry origin/<target> <sha>` 和目标历史确认后，记录为已包含或人工确认，不要静默跳过。

---

## Step 4: 冲突解决（关键）

### 4.1 定位冲突
```bash
git status --short
git diff --name-only --diff-filter=U
grep -n "<<<<<<<\|=======\|>>>>>>>" <冲突文件>
```

### 4.2 【最重要】还原原始提交的真实 diff
冲突区可能混入来源分支世系里**别的提交**的改动（cherry-pick 基于三方合并）。**必须**看原始提交实际改了什么：

```bash
git show --stat <原提交sha>
git show --find-renames --find-copies <原提交sha>
git diff AUTO_MERGE -- <冲突文件>  # 若 Git 版本支持，用于审查工作区相对自动合并结果的手工改动
```

判断标准：原提交真实 diff 才是要套用的；冲突区里"原提交没动、但因世系不同出现的行"属于**别的提交**，不要带进来。

### 4.3 选择解决策略
| 情况 | 策略 |
|------|------|
| 双方都改同一行，语义一致仅写法不同 | 取来源方（incoming）版本，或合两者优点 |
| 来源方引入新符号（函数/变量/导入） | **先确认目标分支已 import/声明该符号**，否则补声明或放弃该部分 |
| 冲突区含世系别的提交改动 | 只保留原提交真实 diff 部分，丢弃世系改动 |
| 原提交 diff 很小（如 1→3 行） | 严格按 `git show` 结果套用，不扩大 |
| 文件重命名/删除冲突 | 先用 `git show --name-status <sha>` 确认原提交是否真的重命名/删除 |
| 配置、路由、菜单、SQL、接口契约冲突 | 必须做引用链检查，不能只消冲突标记 |

### 4.4 解决后自检
```bash
grep -n "<<<<<<<\|=======\|>>>>>>>" <文件>   # 必须 0 残留
# 确认用到的新符号都有 import/声明
```
```bash
git add <文件>
git cherry-pick --continue --no-edit
```

冲突解决完成后**必须**对这条 pick 做 5.7 的完整性核对；无冲突标记、能编译都不等于原提交内容已经落地。

> **"保留目标侧"不是安全默认**（2026-10-27 R141/DFHIS-32171 实证）：原提交 `6517ebc6` 4 文件 +147 行，冲突时按"保留目标侧"处理后只落了 +139 行，`mixins/operation.js` 的 8 行新增被吞；当时只做了冲突标记和符号检查，开发复验时才发现"漏了很多东西"。冲突区的目标侧代码要保留，但**原提交真实新增的行不能丢**——两者可以并存，不能二选一。

---

## Step 5: 合并后校验

按 [质量契约](../requirement-delivery-flow/references/quality-contract.md) 核对目标分支最终行为：提交祖先关系或 patch-id 不证明修复仍生效，必须检查后续 revert/重实现及最终消费者。冲突、依赖版本或业务语义变化需重跑受影响测试。合并/推送完成不自动意味着业务可以提测；代码已存在而缺运行验证时如实分开记录。


### 5.1 无冲突标记
```bash
git diff --name-only <合并前base>..HEAD | while read -r f; do grep -lE '<<<<<<<|>>>>>>>' "$f"; done   # 应无输出
```

> 别写成 `files=$(...); for f in $files`：macOS 默认 zsh **不按空格切分未加引号的变量**，循环只执行一次、把整串文件名当一个路径，grep 静默无输出，看上去就是「无冲突标记」（2026-11-17 VTE 发布实证；同一坑还让「两棵树文件是否一致」的逐文件比对得出假结论）。所有逐文件校验一律走 `| while read -r f`。

扫描必须覆盖本次合并的全部改动文件，不能只看冲突文件：来源分支可能自带已提交的冲突标记，cherry-pick 在"无冲突"状态下会原样带入（见常见陷阱 19）。

### 5.2 按项目类型校验

优先从隔离仓库运行 `his-workflow-harness intake`，再按输出执行 `verify`。若本批次同时要求编译发布且服务目录映射完整，运行对应的 `jenkins`、`deploy`、`smoke` 阶段并保存报告。下面命令只作为 Harness 无法覆盖时的项目级后备。

前端项目：

```bash
for f in <改动的.js>; do node --input-type=module --check < "$f" && echo "OK $f"; done
npm test -- --runInBand      # 若项目已有测试且依赖可用
npm run build                # 若时间和依赖允许
```

> 测试门禁不要写成 `grep -c '^not ok' log && npm run build`：0 个失败时 `grep -c` 退出码是 1，后续构建会被**静默跳过**，日志看起来还是绿的（2026-11-17 VTE 发布实证）。统计用 `grep -c ... || true` 取数，构建单独执行并检查自己的退出码。

> eslint 在含模板字面量的 .vue 上可能崩 `template-curly-spacing` TypeError，是工具 bug。判断是否基线就有：`git show <base>:<file> | eslint`。基线就崩则非本次引入。

前端仓 `yarn build` 会由 `build/version.js` 例行改写 `public/config.json`（branch/commit/date 构建元数据），df-web-menzhenysz、df-web-yewugymk、df-web-main 均如此。构建成功后先 `git checkout -- public/config.json` 还原再 `git status`，确认副作用不进合并提交——否则分支名、提交号会随 cherry-pick 污染发布线（df-web-main 15.3/SP20 tip 即出现过 `"branch": "fix/…"`）。

跨版本线隔离副本不得直接复用另一版本线的 `node_modules`。先比较 `package.json` 与锁文件，并读取实际关键包版本；2026-10-28 住院 16.1→15.3/SP20 合并实测，16.1 的 Vue 2.6.12 依赖会使 15.3/SP20 的 Vue 2.7.14 构建守卫失败。两线 `package.json`/`yarn.lock` 完全一致时，可按锁文件安装一套匹配依赖后共享；不一致则分别安装，不得跳过版本守卫。

后端 Gradle/Maven 项目：

```bash
./gradlew test               # Gradle 项目优先
./gradlew build -x test      # 测试耗时过长时，至少编译
mvn test                     # Maven 项目
```

若依赖缺失或测试无法运行，必须在汇总中写明未验证原因。

定向单测被**存量坏测试**挡住 `compileTestJava` 时，不要止步于"基线问题、单测未执行"（2026-10-28 DFHIS-32930 实证）：先按 `dfhis-java-unit-test-guide`「存量坏测试挡住 compileTestJava」条目的 mv 出/mv 回法在隔离副本跑聚焦测试，再照常上报基线问题，不擅自改别人的生产代码或依赖版本。

**存量失败套件：先归因，再按用户要求修掉，别用「不是我的测试」收口**（2026-11-16 DFHIS-32996 / DFHIS-32307 用户纠正）：本轮把 VTE 需求合入 `RC_2.16.1_250514` 后，`df-web-zhuyuanhsz` 有 2 套件 / 3 用例在 RC 基线就红。我只做了归因（32996 硬编码他机绝对路径、32307 断言与实现语义不符）并写「该由原需求跟进，我不在本轮顺手改别人的测试」，用户连问两句「**—2 个存量失败套件问题修复了吗？？**」「**把这两个存量测试问题修了**」。

- **错误做法**：把「已用基线复跑证明是存量」当成结案。发版/合并场景下用户要的是**目标发布线全绿**，不是归因报告。
- **正确做法**：归因后立刻给「能否本轮修、改测试还是改生产」的结论，能按**测试侧缺陷**修的当即修掉：① 他机绝对路径 → `path.resolve(__dirname, '../../src/...')`；② 断言没跟上已文档化的实现契约 → 让测试显式传契约参数（DFHIS-32307 是补 `originRow` 页面快照），**生产逻辑不动**。修完跑全量（本次 37/37 套件、403/403 用例）→ 单独提交 `test(<单号>): 修复 N 处 RC 存量单测问题` → 推目标线 → 触发该仓重建。
- **仍不越界的部分**：断言与生产实现真的语义冲突、判不出谁对时，不擅自改生产代码，列证据请用户拍板；改测试也必须能说清「这是测试侧缺陷」。

### 5.3 括号配平（注意用字符计数，非行计数）
```bash
echo "{ = $(grep -o '{' $f | wc -l)  } = $(grep -o '}' $f | wc -l)"
```

### 5.4 新文件引用
新增的 .js/.vue 是否被 import、组件是否在 config 注册：

```bash
grep -rn "<新文件名>" <相关目录> --include=*.vue --include=*.js | grep -iE "import|register|components"
```

### 5.5 依赖符号定义
冲突解决中用到的新变量/函数，确认在作用域内有声明（`grep` 定位 `let/const/import`）。

### 5.6 生成交付包
批量清单及非 16.1 发布线默认只在隔离仓库留下合并分支和验证日志，待用户确认后再推送；符合「核心原则第 8 条」单云效需求 16.1 闭环常设授权例外且 0 冲突通过 §5.7 核对时，可在记录本交付包证据后直接执行 §6.2 显式推送与远端回读。每个仓库至少输出：

```bash
git log --oneline --decorate <合并前base>..HEAD
git diff --stat <合并前base>..HEAD
git status --short
```

**双线验收包**（用户口径，2026-10-27）：大批次每个仓库按 15.3 / 16.1 两线各给一份，至少含

- 目标 ref@**远端回读** SHA（推送后从远端取，不用本地 HEAD 自证）
- `base_before..HEAD`、提交数、`git diff --shortstat`
- 原提交新增行命中率或关键符号存在的证据
- 构建/测试结果，未跑写明原因
- 等价跳过项给出目标侧对应提交 SHA（"已存在"不能只凭结论）

### 5.7 合并完整性核对：原提交新增行 → 目标树（必做）

对每条已 pick 的提交（不论是否冲突）都做四项，缺一项就可能在复验/上线时才暴露：

1. **stat 对账**：`git show --stat <原提交>` 与 `git show --stat <合并提交>` 对比文件清单和增删行数；任何差异必须逐条解释（如"目标侧已有等价实现"），不能默认"冲突解决正常"。
2. **文件清单覆盖**：原提交改过的每个文件都必须出现在合并提交里。多文件提交最易只落一部分——某提交同时改 `xiYaoChuFangQuan.js` 和 `taoCan_yaoPin.js`，结果后者 8 行消费改动全丢，前端功能等于没合。
3. **新增行命中**：`git show --format= --unified=0 <原提交> -- <file>` 取出 `+` 行，逐行在目标文件中查找；命中率不是 100% 时逐条判定是"目标侧已有等价实现"还是"真丢失"。真丢失必须补合后重跑本核对。
4. **前端符号链三查**：新增调用点有 import（曾出现 `index.vue` 只调用 `zhuanZhenListColumns` 却没 import，运行即 ReferenceError）；被 import 的符号在该模块确有 export（15.3 漏合 export、16.1 有）；没有重复 import（同一行 import 两次属语法错误）。另注意"半合"——只合了函数调用没合函数体里的状态递增逻辑（如 `_guaHaoSearchSeq` 只读不增），同样算未合。

结论按「已覆盖 / 目标侧等价 / 真丢失」三类记录。编译通过、JS 语法检查通过都不替代本核对。

**内容等价判定用零上下文 patch-id**（2026-11-13 DFHIS-33044 → 16.1 实证）：完整上下文的 `git patch-id --stable` 在 cherry-pick 后常与原文不同（落点、上下文行不同），自动合并干净也会得出假差异（原提交 `9881b6fe…` vs 合并提交 `589e09ab…`）。两边都改成零上下文再算：`git diff -U0 <原提交父>..<原提交> | git patch-id --stable` 对比 `git diff -U0 <base_before>..<合并提交> | git patch-id --stable`，相等即判内容一致。改动文件是原提交子集时（如旧线剔除了测试文件），只对被 pick 的生产文件逐个算，不要对整个提交算完就下结论；仍不等则回到上列四项逐条核对，patch-id 只作辅助证据。

### 5.8 清单全覆盖审计：未执行、无溯源都不等于已包含

**场景与证据**（2026-11-12 双线合并，会话 `42a5ca29`，执行命令、汇总脚本与补合测试实证）：同仓 R20 冲突使逐条 pick 脚本退出，后面的 R21／DFHIS-32905 没有执行；处理 R20 后遗漏续跑，汇总仍把 R21／16.1 标为「已在目标」。最终按来源提交逐项核验才发现目标树缺修复与测试，补合后 10 项回归测试通过。同批提交映射解析因多行说明、7/8/9 位短 SHA 混用连续返工。

**错误做法**：只验证已经生成的提交；把「找不到 cherry-pick trailer／新 SHA」默认归为等价；用换行切分含 `%b`/`%B` 的 Git 日志，或统一截短为 9 位做映射。这会把未执行项和解析失败一起藏进成功汇总。

**正确做法**：

1. **以计划为分母，并保留待执行状态**：把已确认的每个 `仓库 × 目标线 × 来源完整 SHA` 建成独立项，来源先用 `git rev-parse --verify <sha>^{commit}` 解析；解析失败保留为阻塞。脚本逐条调用 Git、遇冲突退出时，`git cherry-pick --continue` 只处理当前 Git 操作，不会恢复已退出脚本的剩余队列；解决后必须按计划与已验证集合的差集续跑。
2. **完整 SHA 做键，提交说明按整条读**：先 `git rev-list <base_before>..<final_ref>` 得到新提交，再逐条 `git show -s --format=%B <new_sha>` 读取包含 trailer 的完整说明；批量读取时使用明确的 NUL 记录边界，不能按行拆正文。展示时才缩短 SHA，不用短串长度或单号作唯一键。
3. **缺证据保持未通过**：已 pick 项须证明新 SHA 属于该目标的最终历史，并按 §5.7 核对实际内容；已包含项须按 §2.2 给出该目标的祖先或等价提交及最终树证据。没有映射、Git 非零退出、空输出都不能直接判为「已在目标」；不能把一条目标线的证据挪给另一条线。
4. **写汇总前独立对账**：从原计划遍历所有项，包括跳过与尚未执行项；同时比较实际 `base_before..final_ref` 的新提交集合与映射集合，缺项、多项都要解释。要求「全部成功才成功」的批次，只要仍有失败、待执行或证据不足项，整批不得报成功；无争议项可继续处理。补合后重算提交数、逐行状态和 Excel 汇总，不能只修正总数。

#### 用参考发布线发现计划漏项

**场景与证据**。清单指向的 feature/hotfix 已移植，但同一票号后续增量已落入参考发布线。2026-11-19 SP20 首轮按既有 picklist 对账后，再对照 `release_2.15.3_250515` 才找到三处遗漏，涉及 DFHIS-32881 的记账人展示及 SQL/回归测试、DFHIS-33053 的处方兜底增量。三处均补到实际合并分支，证据见当批 `logs/AUDIT-SP20-20261119.md` 的「二轮审计」及补提交记录。

**错误做法**。复审仍以同一份 picklist 为候选全集，或把同主题、空 cherry-pick、部分文件命中直接当成整票覆盖。按参考发布线的全部独有提交补合也会带入清单外需求。

**正确做法**。

1. 逐仓固定参考发布线、批前基线和实际合并结果的完整 ref 与 SHA。用 `git rev-list <参考线> --not <批前基线>` 补充候选，结合原表票号、提示 SHA、工作项和 diff 按「仓库 × 票号」归组。参考 ref 或对象解析失败时标明该项未核实。
2. 对照 `<批前基线>..<合并结果>` 的溯源与 §5.7 的 patch-id，再用 `git diff <合并结果> <参考线> -- <相关文件>`、`git show <合并结果>:<路径>` 核对最终内容。核查按需求定位的文件和新增接线，也要看回归测试与 SQL。用目标树证据区分等价或较新实现、被后续迭代取代的中间提交、有意排除项与真实遗漏。
3. 逐条补齐清单范围内已证实的遗漏。记录来源 SHA、补提交 SHA、目标线适配及验证结果，更新原 Excel 对应行。已推送的批次按 §6 回读实际交付分支，确认补提交进入该分支。

### 5.9 旧发布线缺测试依赖文件：删测试保生产，另补自包含用例（2026-11-13 DFHIS-33044 → 15.3/16.1 实证）

同一提交 `8afe2d33e`（3 文件 205+/3−）在 16.1 干净落地；到 15.3 却报 `CONFLICT (modify/delete): tests/unit/<模块>/<spec>.spec.js deleted in HEAD and modified in 8afe2d33e`——该 spec 在 15.3 不存在，它 `require` 的 `src/.../utils/xxx.js`（上一需求 32784 引入的工具）在 15.3 同样没有，不能整文件带过去。

- **错误做法**：为了“文件不能少”把 spec 连同它依赖的 util 一起搬进旧线。那是另一个需求的增量，属于 §2.2 明令排除的无关改动，还会把旧线拖进未验证的工具链。
- **正确做法**：`git rm -f <spec>` → `git cherry-pick --continue`，只让生产文件落地；随即按 §5.7 对**生产文件**做零上下文 patch-id 比对（见上条），证明改动没被削。测试文件缺失要在预合并计划里就列出来，不能合并完才提。
- **旧线也要回归时**：另写一个只覆盖本需求、不 import 旧线缺失模块的 spec（自带最小方法抽取器，如 `@babel/parser` 提取 `.vue`/mixin 方法体），作为**第二个提交**推上去；该线最终是「生产改动 + 适配测试」两条提交。交付说明写清“原 spec 因依赖缺失排除、已用自包含等价用例替代 9/9 通过”，不能只写“冲突已解决”。
- 用户问“要不要补测试”时按此口径给选项：补=新增自包含用例（推荐），不补=旧线只有生产改动、回归覆盖仅存在于新线，两者都要在回执里写明。

**后端 Gradle 同类情形：旧线没有测试依赖，带测试文件的 pick 让 `compileTestJava` 直接红**（2026-11-16 DFHIS-32904 → 15.3/SP20 实测）。同一提交在 16.1（`RC_2.16.1_250514`）构建通过、新测试正常纳入；pick 到 15.3/SP20 后 `compileJava` 绿、`compileTestJava` 报 `程序包 org.junit 不存在` / `找不到符号 ArgumentCaptor`——这两条线的 `build.gradle` 没有 junit/mockito 测试依赖。

- **错误做法**：为让测试编译过去给旧线补 `testCompile` 依赖（多数任务明令禁止为需求改构建文件），或用 `-x compileTestJava` 跑完就宣称该线验证通过。
- **正确做法**：预合并阶段先核目标线 `build.gradle` 的 test 配置（`testCompile/testImplementation` 里有没有 junit、mockito），据此决定带不带测试文件；缺依赖就按上一条「删测试保生产」，只让生产改动落地并做 §5.7 生产文件核对。该线确需回归时，写不依赖缺失库的自包含用例另提一条提交，或在回执里明确写「该线无测试覆盖、回归仅在新线」。
- `-x compileTestJava` 只可作为本地临时验证手段，不能作为该发布线的交付证据。

---

## Step 6: 推送或回传

### 6.1 确认状态
```bash
git rev-list --count @{u}..HEAD   # 待push数
git rev-list --count HEAD..@{u}   # 落后数（必须0，否则先pull/rebase）
```

### 6.2 **经用户确认（或命中单需求 16.1 闭环常设授权）后**推送

**场景**。合并基于正式发布线，实际执行分支是隔离的 `merge/<batch>/<line>` 集成分支。2026-11-19 SP20 批次的推送和三条补提交先落在 `merge/20261119/sp20`，以当批推送日志及审计报告为据；随后按下面的落地口径快进到目标发布线才闭环。

**错误做法**。用批前基线的分支名推断推送目的地，或忽略远端查询的退出码，只以本地 HEAD、缓存引用或空值比较报告已推送。

**正确做法**。逐仓核实经授权的远端及目标 ref，显式把已验收的提交推到该 ref。

```bash
git push <remote> <已验收提交SHA>:refs/heads/<已确认远端分支>
git ls-remote --exit-code --heads <remote> refs/heads/<已确认远端分支>
```

检查回读成功、ref 与预期一致，且非空的远端 tip 等于已验收提交 SHA。

> zsh 下 `"$SHA:refs/heads/x"` 的 `:r` 会被当成参数展开修饰符吞掉（`"$T:src/a.js"` 的 `:s` 同理），git 在本地就拒绝、推送没有发出、远端不变，`ls-remote` 回读仍是旧 tip。凡「变量 + 冒号 + refspec/路径」一律写 `${VAR}:refs/heads/...`，待推 SHA 用 `git rev-parse` 取；多步推送放进 bash 脚本可避开（2026-11-24 DFHIS-33154、2026-11-26 DFHIS-32800 两次实证）。若远端 tip 已前进，在隔离副本抓取该 ref，核对回读的 tip 包含合并提交及补提交，并检查最终树仍有对应改动。回执标注实际远端分支和 SHA，供审核的 `merge/*` 与正式发布线分别记录。

**集成分支 ≠ 交付：目标发布线落地才算合并完成（2026-11-19 SP20 收尾用户纠正）**。46 仓合并与二轮补提交都推到 `merge/20261119/sp20` 后，两次发钉钉"合并完成"、并答复用户"是的，全部已提交并推送"（当时核对口径是 `merge/* == origin/merge/*`）；用户随即在 GitLab 打开目标分支 `release_2.15.3_SP20_261013`，看到**一条合并提交都没有**，质问"你说都合并成功了？"。补救：逐仓把目标发布线快进到集成分支 tip（`git push <remote> <集成分支tip>:refs/heads/<目标发布线>`，46/46 无分叉、历史仍是纯 cherry-pick），复核 `目标线 tip == 集成分支 tip` 后才真正闭环。证据见当批 `logs/AUDIT-SP20-20261119.md` 及推送日志。

- **"提交推送代码"的语义**：把合并结果落到清单指定的目标发布线并在远端可见。`merge/*` 集成分支推送只是可审计的中间步（可保留留痕），不是交付终点。
- **核对与汇报口径**：回答"都提交推送了吗？"、汇报"推送完成"时，一律以**目标发布线**的远端 tip 回读（`ls-remote`）为准，不得拿集成分支的自证（`merge/* == origin/merge/*`）当"已推送"。
- **钉钉"合并完成"通知时机**：目标发布线落地并回读后才发；只在集成分支上就发通知，等于宣布一件 GitLab 上看不见的事（与 `dingtalk-group-notify` 的"真实推送成功"定义对齐）。与「多发布线并行交付」节"只推 hotfix 过程分支会被用户判为没做"同型教训，场景不同、两边都适用。

若用户只要求生成可审查结果，不推送：提供每个隔离仓库路径、合并分支名、提交列表、冲突说明和验证结果。

### 6.3 推送成功后发送群通知（强制）
推送成功后，按 `dingtalk-group-notify` 技能向钉钉群发送合并完成通知，内容至少含：

- 正文顶部固定一行 `代码修改者`（本次源提交/功能分支主要作者，多作者按贡献排序）与 `修改时间`（源提交最后变更时间，`Asia/Shanghai` 格式化为 `YYYY-MM-DD HH:mm`）
- 目标分支名、各仓库/服务、需求号 + sha 区间（`旧..新`）
- 需求号必须给云效链接，不能只写裸编号：需求用 `https://devops.aliyun.com/projex/req/DFHIS-<ID>`，缺陷用 `https://devops.aliyun.com/projex/bug/DFHIS-<ID>`（2026-10-21 用户明确要求）
- 验证结论（编译/单测）
- 冲突处理说明（有冲突时）

校验响应 `errcode == 0` 才算发送成功；**推送成功后才发**，通知未发出不得汇报任务完成。

---

## 反向合并：把发布线整并回需求分支（2026-10-27 df-agg-zhuyuanyz 实证）

用户说「合并 SP19、SP20、15.3、16.1 分支代码，提交推送」时，目标通常是当前 `feature-DFHIS-XXXX` 需求分支（基于 16.1）。这是**本技能"不整体 merge 长生命周期分支"约束的例外**：目标是短命需求分支、来源是发布线，整并是正确做法——把发布线演进带进需求分支，减少之后合回发布线时的冲突。不要套用 cherry-pick 逐条挑的流程，也不要把方向搞反（不是往发布线合）。

### 1. 先判包含关系，不要按用户列的分支逐个 merge
```bash
for b in <候选分支...>; do
  echo "== $b =="; git log -1 --format='%h %ci %s' origin/$b
  echo "本分支缺: $(git rev-list --count HEAD..origin/$b)  对侧缺: $(git rev-list --count origin/$b..HEAD)"
done
```
- 计数为 0 的分支是 HEAD 祖先或当前基线 → `Already up to date`，不要制造空合并提交。
- 两条发布线之间再看相互包含：`git rev-list --count origin/A..origin/B`。本次 SP20 相对 15.3 主线独有 0 个提交 → **合 15.3 主线即已包含 SP20**，单独合 SP20 是白做。
- 合并顺序：从旧到新（补丁线 → 主线 → 当前基线）；无关的旧 RC 基线通常已是祖先。

### 2. 冲突取向：保留双方语义，不机械取一侧
需求分支是临时线，冲突按"两侧都要活"处理：

- **发布线侧是 revert 时尤其危险**：取 revert 空侧会把需求分支（或另一条线）已发布的能力删掉。先确认该能力在最新发布线上是否已重新实现，按最终方向决定保留哪版。
  - 本次实证：DFHIS-32437 卫材 UDI 混合库存 16.1 已有，15.3 的 SP20 上有 `revert(DFHIS-32437)… 暂不发布`，而 15.3 主线随后又以方案 A 重做（逐张拆单、新增方法群）。因此合 SP20 的 5 个冲突块全部保留 HEAD 侧，合 15.3 主线的 4 块按"需求侧 PREVIEW 常量 + 主线最新方案 A"并存。
- 发布线侧有后续演进（方案 A 替换方案 B、新增方法群）时取发布线最新实现；需求侧独有的常量/开关/标志位与之并列保留。
- 冲突解决后仍要按 §5.7 对需求侧提交做新增行命中核对——合并方向反过来也一样，"保留目标侧"会吞来源新增。

### 3. 冲突必须就地逐块解决，别用脚本批量替换冲突块
本次一次脚本处理把块内容错位堆到文件尾。写坏后不要继续在错位文本上修补，用：

```bash
git checkout -m -- <file>   # 在 merge 冲突态下重新生成冲突标记
```

恢复冲突状态后逐块解决、逐块 `git add`。脚本只用于"列出冲突块位置/行号"，不做内容搬运。

### 4. 推送与"既有失败"归属取证
- 用户指令里写了"提交推送"即已授权推送，不再二次确认；但推送前必须跑模块测试（`cleanTest test`，避免 UP-TO-DATE 假执行）。
- 出现失败时先证明是不是本次引入：**用临时 worktree 检出源发布线，原样跑同一组测试**，对比失败用例名与期望/实际值。
  ```bash
  git worktree add /tmp/<repo>-check origin/<发布线> && cd /tmp/<repo>-check
  <同一构建命令> ; cd - && git worktree remove --force /tmp/<repo>-check
  ```
  用例与断言值逐字一致 → 判发布线存量问题，在交付说明里记录；是否本轮修按 §5.2「存量失败套件：先归因，再按用户要求修掉」的口径走（测试侧缺陷可直接修，生产语义冲突不擅改），不要用「不越界」一句话收口。
  - 2026-10-27 实例：`YaoPinQlHaoCaiTuiYaoChaiFenTest.anLi199ZhengTuiWuJuanChaiChengSiZhang / buFenTuiAnDanZhangYuE / buFenTuiZhiChaiSanZhang` 在 15.3 主线原样跑同样失败，非合并引入；复跑前先确认是否已被 15.3 线修掉。
- **第三类归属：目标线缺前置依赖提交**（2026-11-16 实证）。把极小修复 pick 到较老的补丁线时，回归测试可能挂在**前置提交自己的断言**上，而不是本次修复的断言。判别法：看失败断言对应哪个行为，再 `git grep` 目标线是否已含该前置项。实例：`clean.mixin` 白名单补 `_scope` 后 pick 到 `release_2.15.3_SP19_tag_260830`，`tests/unit/patientCloseLifecycle.spec.js` 失败在 `expect(shell.__v_skip).toBe(true)`——15.3 已由 DFHIS-32624（`64fb4a3f5`）补过 `__v_skip`，SP19 基线没有。正确做法：把前置项一并补进**同一个 cherry-pick 提交**并 `git commit --amend`（保留 `(cherry picked from commit …)`，正文注明补齐原因），重跑定向测试、`git show --stat HEAD` 仍只含本次文件。不得改测试、删断言或 skip 掩盖；也不要把这条线当成"修复无效"重新设计。
- 推送前 `git log --oneline origin/<feature>..HEAD` 核对内容，推送后回读远端 tip；合并提交用默认 merge message 即可，不额外改写历史。

---

## 缺口补齐：把发布线已含的需求提交逐条补回 feature（2026-11-16 VTE 五仓实证）

用户口径：「这些仓都要有一个 `feature-<单号>`，RC 上已合、feature 没有的需求提交全部补进去，因为将来要并到另一条 release 线」。**这不是上面「整并」**：目标 feature 将来要进**另一条版本线**（本次 16.1 RC → 15.3 release），把 RC 整分支 merge 进 feature 会把 RC 上**其他需求**的提交一起带进 15.3。

1. **先算真缺口，别拿 `git log RC --not feature` 直接 pick**：两线之间常有 patch-id 等价的重复落地，本次 51 条 RC-only VTE 提交里只有 31 条是真缺口。用 `git show <sha> | git patch-id --stable` 与 feature 侧 patch-id 集合对差；非本需求的 RC 提交（本次医嘱退药、qc 报表等）**明确排除并在报告里列名**，不能顺手带进 15.3。
2. **逐条 `-x` cherry-pick，一次一条**，遇冲突立即停（核心原则 6）；隔离副本内做（核心原则 1），原仓与当前工作树零改动。
3. **并行实现撞车时取「已被下游契约验证过」的一侧，另一侧做成独立撤销提交**：本次 bff E4 两套实现，RC 版 `/assessment/suggest`（单数）+ snake_case + 240s 是 qc-ai 联调过的契约 ⇒ feature 版 `/assessments/*` + camelCase 整体撤销（`a3ecf6a`）。靠手工拼冲突消化会让 `git log` 看不出是有意删除，下一轮按「漏合」再补回来。
4. **同点插入型冲突两边都留**：两个不同功能往同一处加方法/字段（本次 E4 端点 vs `configTimingItems`、来源二分流 vs W76 诚实空态）不存在谁替代谁，别二选一。
5. **隔离副本的验证会缺依赖**：node 测试用 `NODE_PATH=<母仓>/node_modules`（本次缺 `@babel/parser` 即此解）；Gradle 走发行版直跑（仓库不含 `gradle-wrapper.jar`，见 `his-workflow-harness/references/runtime-toolchain.md`）。跑不了的全量 Jest / Gradle / E2E **如实列「未验证」**，静态校验（无冲突标记、括号配平、同类注解无重复路径、路径树对 RC diff）不能冒充测试通过。
6. **收尾给推送清单**：逐仓「旧 tip..新 tip / 新增条数 / behind / 工作树状态」＋ `ls-remote` 对差结果；远端还没有的分支（本次 `df-mic-yiliaogl`）写明是 **create 不是 update**，推送要用 `git push -u origin <branch>`。

---

## 正向合并：缺陷 hotfix 分支合入客户所在发布线（2026-11-04 DFHIS-32884/SP20 实证）

场景：缺陷已修在 `hotfix-DFHIS-XXXX` 分支并推送，但客户所在发布线（如 `release_2.15.3_SP20_261013`）的 tip 仍带缺陷代码、hotfix 不是它的祖先。此前把「合入发布线/出包」当外部动作，只回复"hotfix 未合入，后续 SP 出包需包含本修复"，用户直接回"你得想办法修复问题，不要废话"。

这条方向与本技能"不整体 merge 长生命周期分支"不冲突——该约束针对的是**以长生命周期分支为来源**整取世系；这里是短命 hotfix 合入发布线，且 hotfix 基线就是目标线祖先，merge 只带入 hotfix 那几条提交，语义等价于合入 fix。

1. 先证明修复确实没落地：`git fetch` 后看目标线 tip、`git merge-base --is-ancestor <hotfix-tip> origin/<line>`，并直接 `git show origin/<line>:<文件>` 确认缺陷代码（如过滤调用/静态助手）仍在。
2. 判该线是否接受 merge 合入：`git log --merges --oneline -6 origin/<line>` 有 Merge 提交即可（SP20 实测有多条 `Merge branch ... into release_2.15.3_250515`）；再用 `git merge-tree --write-tree origin/<line> <hotfix-tip>` 预演冲突（SP20 实测 exit 0、零冲突）。
3. 在隔离 worktree 检出该线后 `git merge <hotfix-tip>`，合完直接核对缺陷代码已消失，重跑定向测试（`cleanTest test`，防 UP-TO-DATE 假执行），再推送并回读远端 tip。
4. 只合本需求 hotfix，不顺手带其他分支、不部署、不出包；出包与部署仍需用户显式授权（见 `dfhis-tuifei-shenqingdan-jifeibz` 的状态段）。

SP20 实证结果（2026-11-04）：`release_2.15.3_SP20_261013` `3fce49db8` + `git merge --no-ff hotfix-511b6e13d` → 合并提交 `39b3da5f7`，缺陷计数归零；合并后代码上 JDK11 + Gradle 6.8.3 定向单测 10/10（基线坏测试 `HouZhenSjSzServiceImplTest` 临时移出再移回，仓库零改动）；推送后 `merge-base --is-ancestor 511b6e13d origin/<line>` 成功；云效评论 + 服务端变更字段记合并。共享发布分支本次接受直接推送、未走 MR；回退只需 revert 该合并提交，团队若要求 MR 则下次改走 MR。遗留到现场的是出包与重放，不是代码。

---

## 多发布线并行交付：客户现场版本线为基线（2026-11-12 永州 DFHIS-33156 实证）

场景：用户给的是**客户现场版本分支**（如 `release_2.15.3_hnxx_260122`，SHA 来自现场截图）并要求"在此分支上修复"，同时要求"检查 SP19、SP20、15.3、16.1 是否存在类似问题，存在则一起修复"。

用户纠正（两条同义，都判"没做"）：
- "release_2.15.3_hnxx_260122 这个分支没有合并啊"
- "SP19、SP20、15.3、16.1 代码都提交推送了吗？我说的不是 hotfix-xx 分支啊"

**错误做法**：只在 `hotfix-<单号>` / `hotfix-DFHIS-XXXX` 过程分支上提交并推送，就回报"已推送"。过程分支对客户环境零作用；多线场景下还会漏线（本次三条线要各推一次，用户按线逐条点名核）。

**正确做法（每条目标线各跑一遍完整闭环）**：
1. **一线一 clone**：每条目标线一个独立 clone（`<需求目录>/code/<repo>-<线标识>`），不要一份代码改多次提交——各线目标文件版本不同、已含的防线也不同，混着改会污染 diff；基线取**该线自己的远端 tip**，不统一用 master/RC。
2. **先探该线是否已含修复**：用业务特征探针读该线目标树（`git show origin/<线>:<文件>` 数特征符号/关键调用计数），已含则该线不动、不重复提交；判定只认目标 ref 祖先关系 + 目标树回读，**不要用 `git log --all --grep`**（陷阱 20）。
3. **在缺防线的线上开发并提交**，提交信息与工单 URL 逐线一致；每线 SHA 不同。
4. **推送直接回该发布线**：本地隔离分支可用 refspec 指定远端线名（`git push HEAD:<远端发布线名>`），远端线名与本地分支名不必相同；过程分支只作审计留痕，不当交付物。推送后逐线 `ls-remote` 回读远端 tip。
5. **开发期间远端 tip 前进时改用 cherry-pick**（实证：SP19 修复基线 00da2590e 而远端已到 90fd53646、RC_2.16.1 基线 c71c232eb 而远端已到 514f2dd57）：把该线的修复 commit **一次一条 cherry-pick 到最新 tip**，不要 merge 整条 hotfix 分支（会带入别的世系）；SP19 自动合并成功，合并后复跑定向单测并与基线对照区分既有失败，再推。
6. **回报口径**：逐线列「线名 / 远端 tip 前→后 / 提交 SHA / 单测结果」，并明说哪些线已有防线未改。任一条线没推成功就不能宣称交付完成。

**工单「版本」字段不等于现场运行时线（2026-11-16 巩留实证）**：推送完成后核对发现云效工作项版本字段写的是 `15.3_SP21_261115_2`、`15.3_SP20_260926_3`，与本次交付的三条分支（`release_2.15.3_250515` / `RC_2.16.1_250514` / `release_2.15.3_SP20_261013`）既不同名也不同序号。版本字段是排期信息，不能当运行时证据。

- 错误做法：把「三条线都已推送」直接说成「现场发布即可生效」；或拿 SP20 的包去覆盖 SP21 节点。
- 正确做法：发布前只读确认现场节点实际运行的版本线（部署包构建号 / 服务版本），再找该线对应的目标分支。若现场是 SP21，必须找到 `release_2.15.3_SP21_*`（或该客户专用线）并把同一组修复重新合入；SP20 的包不能跨线覆盖。汇报时把「已推送的分支」和「现场实际运行线」分开写。

## 客户单独分支：以现场版本弹窗 SHA 为基线（2026-11-24 DFHIS-33028 昌吉州第二医院实证）

场景：用户给现场「版本信息」弹窗截图（业务公用模块显示 `release_2.15.3_250515`、SHA、`build:2026.4.8_14:27`），要求「这个模块单独拉分支，把 DFHIS-xxxx 的提交合到新分支」。该模块所在主线 tip 其实已含修复（15.3 主线、16.1、SP20 都 cherry-pick 过），但现场版本停在 4 月的提交、落后主线 231 个提交且不含修复。

**错误做法**：以主线 tip 为基线拉分支（修复已在其中，无内容可合，还会把主线全部增量带给现场）；或只回复「主线已有修复」了事；或把 hotfix 分支整条 merge（hotfix 基于 16.1 线，会带入整条 16.1 世系）。

**正确做法**：
1. **弹窗 SHA 就是基线**：弹窗里的分支名、40 位 SHA、`build:` 时间与前端仓 `public/config.json` 的 `branch` / `commit` / `date` 对应（`build/version.js` 构建时写入）。`git cat-file -t <SHA>` 确认是提交，再用构建时间与提交时间比对（本次相差 38 分钟）确认没认错，以该提交为新分支基线；`merge-base --is-ancestor <修复> <现场SHA>` 为否、`git rev-list --count <现场SHA>..origin/<线>` 量化落差，一并写进计划。
2. **分支名按客户线惯例** `release_2.15.3_<YYMMDD>_<客户简称>`（日期取切分支当天）。简称从该客户在其他仓的既有分支取证据，分支上的提交标题带医院名才算数（`df-web-menzhenysz` 的 `release_2.15.3_250515_cj` 上有「【昌吉第二人民医院】门诊医生站」hotfix，据此判昌吉州第二人民医院 = `cj`；单一证据，属推断，下次复核）。推前 `git ls-remote --heads origin refs/heads/<新分支>` 确认同名分支不存在，再 `git push origin <tip>:refs/heads/<新分支>`（不强推），推后回读 tip。
3. **修复自带的源码回归用例写死绝对行号时，旧基线会整体漂移误报**（实证：用例断言 `[396, 403, 426, 433]` 行是某字面量，现场旧版组件在锚点函数前少 2 行，10 个用例 9 过 1 败）。先在原修复树与各发布线树复跑同一用例证明其本身是绿的，再确认内容断言（字面量个数、是否都落在目标函数体内）在新基线上成立；然后把行号断言改成相对锚点（如 `function createChildren` 所在行）的偏移，作为**单独的仅改测试提交**追加，保持 cherry-pick 提交与原修复 patch-id 等价。改完用「删掉一处字面量应变红」验证断言不是空转。
4. **现场锁文件锁定的私有包旧版本可能已下架**：按现场 `yarn.lock` 执行 `yarn install --frozen-lockfile` 时 `@df_scope/df-web-biaodanbjq-0.2.24.tgz` 返回 404（`npm view … versions` 显示现存最低 0.2.29）。不改锁文件，本地构建记「未执行，以发布流水线构建为准」，并提醒构建机需有该时期的依赖缓存。

证据等级：第 1、3、4 条为本次隔离副本的命令实测（`node --test`、yarn 安装日志、patch-id 对账）；第 2 条的简称归属是单一证据推断。合并推送后未构建、未部署、未做现场验证。

---

## 撤销已合入发布线的 commit（多线 revert，2026-11-09 df-web-main 实证）

场景：某功能 commit 有问题，已 cherry-pick 进 15.3 / 16.1 / SP20 多条发布线，需要全部撤销（实证：`perf: reuse preloaded inpatient billing window`，把住院系统预加载进命名窗口并把 `window.open` 改为依赖客户端 shell 新 IPC 消息 `OpenNamedHisWindow`，旧客户端收不到就打不开窗口）。

1. **逐线定位各自 SHA，不共用**：同一改动 cherry-pick 到每条线后 SHA 各不相同，用户给的 SHA 只是其中一条线的（实证 15.3=`44783da6`、16.1=`ba94bcc4`、SP20=`df103345`）。逐线 `git log --format='%h %s' origin/<line> --grep='<提交主题>'` 定位；查不到再 `git log -S'<特征符号>'`。禁止拿单条 SHA 到所有分支直接 revert。
2. **动手前逐线核对 diff**：cherry-pick 冲突解决差异会让各线 diff 不一致（实证：15.3/SP20 的 pick 带了 `public/config.json` 变更，16.1 的没带）。逐线 `git show <该线SHA> --stat` 对账，再 `git revert --no-edit <该线SHA>`；revert 后 `git diff <SHA>^ HEAD --stat` 确认残留 diff 全部来自无关的后续提交。
3. **执行前 pull --ff-only，就地操作后必须复位**：分析与执行之间远端 tip 会前进（实证：15.3 中途 pull 进 55 个文件，revert 随即在 package.json 冲突）。单仓多线 revert 直接在聚合工作区该仓串行执行（checkout 目标线 → pull --ff-only → revert → push 逐线做），结束必须切回工作区原分支并确认 `git status` 干净——该工作区由定时 batch-pull 维护，分支漂移会带偏后续 pull；多仓大批次仍按核心原则走隔离副本。
4. **revert 冲突方向与 merge 相反**：merge 冲突要保住原提交的新增行（§4.2/陷阱16）；revert 冲突相反——保留目标线后续演进，只移除被撤销特性的行。实证：DFHIS-32735 在 package.json 同一行追加了 `test:message-center`，解决时保留 message-center / loading-timing 等后续新增、只删 `test:system-switch-preload`。
5. **顺带清污与出包提醒**：df-web-main 的 `public/config.json` 是构建产物（version/branch/commit/date），开发分支构建元数据会随提交被 cherry-pick 带进发布线（实证 15.3/SP20 tip 带 `"branch": "fix/win7-system-switch-preload"` 污染），revert 这类 commit 时污染一并清除属预期，报告注明。撤销只改代码侧：已构建的 Jenkins 包须重新出包才生效；源头 feature/fix 分支仍带该改动时另列提醒，不越界代清理。
6. **验证按目标线基线来**：SP20 等旧线 package.json 可能没有 `test:unit` 链，跑现存的单个测试脚本即可（实证 browser-shell-compat 32 通过、menuCapability、persistence-json 全过），不据此判环境坏。

---

## 常见陷阱（必读）

1. **rev-list ^target 给出上千提交**：长集成分支正常现象，因为 fork 点老 + 分支内反复 merge master。真实特性提交通常只占其中少量几条。**用 merge-base + grep 单号 + git show diff 证据定位，不用 rev-list 计数判断，更不能全部 pick**。
2. **冲突区出现"原提交没改的行"**：是世系里别的提交的改动被三方合并带出。用 `git show <原提交>` 核对，只保留真实 diff。
3. **incoming 用了未声明变量**：说明该变量声明在来源分支世系的另一个提交里，目标分支没有。要么补声明，要么放弃该部分（并告知用户业务影响）。
4. **tip 提交消息不带单号**：单号可能在 body，或前几条同特性提交里。只把同一特性组按时间顺序 pick；附近但无证据关联的历史提交必须排除。
5. **.md 文档文件**：cherry-pick 可能带入开发笔记 .md，确认是否需要保留（团队规范）。
6. **不要 git cherry-pick 一串多个 sha 或范围**：批量 pick 遇中间冲突处理混乱，也容易夹带无关历史。**一次一条，只 pick 已确认的特性提交**。
7. **不同版本线（2.15.3↔2.16.1）冲突会更多**：耐心按 Step3 逐个解决，每处都用 `git show` 还原。
8. **Excel 的服务名可能是业务别名**：例如服务清单名不一定等于仓库目录名，不能靠模糊匹配直接合并。
9. **`需合并分支` 可能不是 Git 分支**：常见值 `15.3|16.1` 是版本线备忘，必须映射到真实 release/RC 分支。
10. **本地源仓库不能动时不要用 worktree**：`git worktree add` 会在源仓库 `.git` 记录 linked worktree 元数据。使用 `git clone --no-local` 或完整目录复制。
11. **重复需求跨服务出现**：同一单号可能同时涉及 BFF、MIC、WEB；每个仓库独立确认、独立合并、独立验证。
12. **自动合并成功不等于业务正确**：路由、菜单、接口 DTO、SQL、配置项、枚举常量需要引用链检查。
13. **群通知的时机与 @ 人限制**：通知必须在推送成功后发（推送失败发“已完成”属误导）；钉钉机器人 @ 只能用手机号或钉钉 userId，云效 userId 无效，取不到手机号时直接发群不 @ 或先问用户（细节见 `dingtalk-group-notify`）。
14. **pick 后 gradle test 报 DTO getter 找不到 ≠ 漏看字段**（2026-10-27 R57/DFHIS-32274 实证）：业务仓 `*-api` 副本里有该字段但 `settings.gradle` 注释了 include，实际编译依赖 `com.df.cbhis:mic-*-api:3.0.0-SNAPSHOT` 发布快照。先查共享契约仓 `df-his-api` 的 `origin/dev` 是否已含契约提交、快照是否已发布（`javap` 验证 getter）；契约未合 dev/未发快照时整项判失败，走契约发布流程（见 `dfhis-shared-api-contract`），不要在业务仓 api 副本上补字段。
15. **未决行不阻塞整批**：清单中个别行口径未定（无目标 ref、镜像歧义）时，让用户拍板的同时继续推进无争议批次，未决行单独保留，不因此停摆全部仓库（2026-10-27 用户纠正）。
16. **"保留目标侧"会吞掉来源新增**（2026-10-27 R141/DFHIS-32171 实证）：冲突解决后必须做 §5.7 的 stat 对账与新增行命中；前端仓尤其要查 import/export/重复 import/半合，Kimi 复核一轮就抓出 4 项同类缺陷。只查冲突标记和 `node --check` 不够。
17. **清单与验收文档的状态摘要会过期**（2026-10-27 复核实证）：顶部还写"全部未推送"时其实已全部推送；某仓的提交数/files/± 仍是上一版快照。推送、开发补合、远端新提交之后，重跑 `git rev-list --count <base>..HEAD` 与 `git diff --shortstat`，同步摘要和明细行；摘要不要写静态结论句。开发在目标线补合时，把本地隔离分支 `git merge --ff-only origin/<target>` 快进后再重算，并把补合提交写进证据。
18. **多会话并行写同一 Excel/清单会互相覆盖**：按 sheet 或行号区间划清归属（"避免重复写该 sheet"），改完回读；跨会话消息只传精确 ref/SHA 和日志路径，不传"已经合好了"这类无证据结论。
19. **来源分支可能自带已提交的冲突标记，cherry-pick 会以"无冲突"方式原样带进目标线**（2026-11-04 批次实证：`df-web-menzhenysz` 的 agent 工具目录、`df-web-yijigl` 的病人关系模型都留下了 `chore: remove stale conflict marker…` 类补提交）。每条 pick 落完后（不只是冲突的）都要扫该提交的全部改动文件：`git diff --name-only HEAD^..HEAD | while read f; do grep -nE '^(<<<<<<<|>>>>>>>)' "$f"; done`；发现标记且提交尚未推送时，就地改好并 `git commit --amend --no-edit`，不要把带标记的提交留在发布线历史里；已推送才用后续清理提交，并在交付说明标注该断点。扫描范围要包含自动生成/目录类文件，不能只查 `git diff --diff-filter=U` 的冲突文件。
20. **`git log --all --grep` 命中 ≠ 目标分支已包含**（2026-11-05 DFHIS-32671/SP19 实证）：全仓历史检索看到修复提交 `0ba67ffde` 后，曾据此判断"SP19 已含修复、无需合并"；实际 `git merge-base --is-ancestor 0ba67ffde origin/release_2.15.3_SP19_tag_260830` 为否，`git show origin/<target>:<file>` 也缺 `resolve(false)`。`--all` 会把其他发布线、worktree 或本地副本里的同内容提交一起算进来。包含判定只认目标 ref 的祖先关系加目标树文件回读；同一修复存在多个同内容提交时，只合最早且含完整修复与回归测试的那条，后续同内容提交不重复带入。
21. **`git commit --amend -m "<新消息>"` 会把 `cherry-pick -x` 写的来源 trailer 一起覆盖掉**（2026-11-14 W104 cherry-pick 实证）：pick 完打算把本地适配一起并进同一条提交，于是用 `git commit --amend -m "新消息"`——`cherry-pick -x` 加的 `(cherry picked from commit <sha>)` 行**不在新消息里，随之消失**，来源溯源断链（实测该仓 W104 的来源 SHA `d4d0f8f` 一度查不到）。正确做法：amend 的新消息**必须原文带上 `(cherry picked from commit <完整sha>)` 行**（一般放在正文末尾、`Co-Authored-By` 之前），或 amend 后再 `git commit --amend --no-edit` 补回。**每次 amend 后都要回读 `git log -1 --format=%B` 确认 trailer 还在**——amend 会改 SHA（同一提交两次 amend 后从 `5781013` 变成 `cfd674e`），对外报 SHA 前先回读当前值，别沿用 amend 前的旧 SHA。
22. **零冲突 pick 也能把目标线的测试改红：自动合并会把来源侧的测试输入并进目标侧的断言块**（2026-11-16 `df-web-zhuyuanhsz` 实证）：cherry-pick 退出码 0、无冲突标记，但来源 feature 在 `insertVteColumn` 第一组入参里新增了 `{ dataField: 'biaoQian' }`，而 RC 侧同一测试块已改成「末尾锚定」的勘误语义——两处文本不重叠、git 都留下，合成后期望与实际不符（`columns[3]` 由 VTE 变成责任护士）。判定：pick 后**必须跑目标仓全量测试**并与 `base_before` 基线逐套件比对，「无冲突 + 语法通过」不算数。修法以目标线既有语义为准（本例删掉自动并进来的那一行，RC 另有 `withBiaoQian` 用例已覆盖该分支），别反过来改生产。附 Jest 基线坑：`npx vue-cli-service test:unit --runInBand <path>` 传路径会报 `Tests: 0 total`，要取真实基线就跑不带路径的全量。
23. **需求提交盘点用 `--all` 会把本地未推送分支算进去，用户口径是「以服务端为准」**（2026-11-16 VTE 八仓盘点实证）：首轮用 `git log --all` 统计各仓需求提交数并汇报，把本地未推送分支的提交一并算入（qc-ai 多 36 条、bingliku 4 条、df-web-vte 1 条、bff 1 条），用户当场纠正「要以服务端为准」。正确做法：`git fetch <remote> --prune` 后用 `--remotes=<remote>` 计数、逐条 `ls-remote --heads` 与本地 remote-tracking ref 对差、报告写明 fetch 时刻，并把被排除的未推送提交单列；raw（hash 数）与 net（`patch-id --stable` 去重）双口径并报，栈式分支的每分支计数是累计值不能相加；`git fetch` 输出别用 `| tail` 截断，本次因此漏看新建分支与 RC 更新提示。
24. **从只读工作区导出 diff 建「真实提交」时，新增文件（尤其单测）是 untracked，`git diff` 不带它**（2026-11-16 手麻 SAPI 发布合并实证）：隔离 clone 里先落生产改动、再生成源提交，`git show --stat` 只有服务实现，新增的 `ShouShuMzServiceImplTest.java` 完全没进提交；若直接推源分支并逐线 cherry-pick，所有目标线都缺测试，而提交信息仍写着「补单测」。正确做法：导出前用 `git status --short` 枚举 `??` 新增文件，把全文一并 `git add` 进源提交（或用 `git diff --no-index /dev/null <file>` 生成新文件补丁）；推送/cherry-pick 前用 `git show --stat <sha>` 和 `git ls-tree -r --name-only <sha>` 回读文件清单，确认生产文件与测试文件都在。只检查 `git diff` 或提交信息不算数。
25. **目标分支按用户指令与交付线，不按 CI/Jenkins 任务当前构建的分支反推**（2026-11-17 df-web-main 实证）：152 的 `web-main-test` 把构建分支写死为 `RC_2.16.1_250514_magicReport_Print`，我据此把主壳重构提交也推了一份到 magic 线，用户当场纠正「要推送到 `RC_2.16.1_250514`，不是 `RC_2.16.1_250514_magicReport_Print`」。错误做法：把「哪个分支会被构建/部署」当成「提交该落在哪个分支」，甚至顺手把共享 Job 的分支切到交付线。正确做法：提交只进用户指定的交付线（本例 RC 已含同一提交，magic 那份纯属多余）；CI 构建分支与交付线不一致属于运维事实，写进交付说明并请用户决定是否切 Job——擅自切换会让该环境丢掉目标线没有的独有提交（本次约 9 个，含宁远病历夹显示他人姓名修复）。误推处置：先 `git ls-remote` 确认远端 head 仍是自己的提交，再 `git push origin +<原head>:<误推分支>` 撤回并回读；撤回前已构建/已发布的包要如实标注「构建自已撤回的世系」。同一口径已写入 `dfhis-vte-system`「发布与验收口径」。
26. **跨多发版线合并：每条目标线都要单独跑全量测试并修绿，「基线也红」不是豁免**（2026-11-17 df-web-menzhenysz SP20→15.3/16.1/SP20 实证）：同一修复 cherry-pick 到三条发版线，合并提交推送后用户回「15.3 和 16.1，那么多单元测试都失败，要仔细看一下，修复一下」——15.3/16.1 各有一批用例红。成因不止合并带入的自动合并副作用（陷阱 22），还有：目标线真实契约已变（接口参数个数、禁用表达式、字典过滤、绑定结构、首屏 ref 门）、抽取式测试缺模块级符号注入、源码锚点已被重构删除、纯 node 套件按目录名解析源码路径（**worktree 目录名必须含仓名 `df-web-menzhenysz-<线>`**，否则 `root.includes('df-web-menzhenysz')` 静默解析到错路径报 ENOENT；需要兄弟仓聚合布局的套件还要软链 `base/df-web-main`）。正确做法：每条线从最终提交跑**该线全量** Jest + 纯 node 套件并与基线**逐用例 diff**，失败逐条修绿再收口；修法以目标线真实契约为准，不改生产语义；只有证据指向真生产缺陷（如声明了 `originalSnapshot` 却从不使用的恢复逻辑缺失）才改生产并补回归。禁止：删断言换绿灯、整段 mock 被测逻辑、把「基线也红」当豁免、把目录名/环境问题写成仓库缺陷。**收口标志是每条线全绿 + 逐用例 diff 无新增失败，不是「cherry-pick 无冲突」**；测试修复与生产修复在交付说明里分开写，别把测试改绿写成业务已验收。逐类修法见 `dfhis-frontend-unit-test-guide`「跨发版线移植修复后，目标线单测修复口径」节。
27. **特性型 import 冲突：目标线缺整特性时只挑本需求符号，别把整段 incoming import 留下**（2026-11-19 DFHIS-33098→SP19 实证）：同一前端文件在 RC 世系经历了多个需求演进，cherry-pick 的 import 块三方合并会把**世系里所有新增 import** 一起带进冲突区。SP19 缺手工成组特性（`manualJianChaGroup.js`/`groupSelectedJianCha`/`splitSelectedJianCha` 整文件不存在），incoming import 照抄会 ReferenceError；反向也会删错——incoming 把 `dqyzztdic` 删了（SP19 ~1482 行仍在用），照抄 incoming 等于引入未声明符号 + 删掉仍被引用的声明。**判定法**：冲突区每个 import 符号先 `git ls-tree origin/<target> -- <file>` 或 `grep` 目标树确认该文件/导出存在、且该符号在目标文件里真实被引用；只保留「本需求新增且目标侧可解析」的，剔除世系噪音（`getUserInfo/saveZuTaoGuiZe/jianYanHuChiJiaoYan` 这类其他需求带入的）。解决后 `grep` 目标侧文件验证留下的每个符号确有使用点、删掉的符号确无残留引用。：同一修复 cherry-pick 到三条发版线，合并提交推送后用户回「15.3 和 16.1，那么多单元测试都失败，要仔细看一下，修复一下」——15.3/16.1 各有一批用例红。成因不止合并带入的自动合并副作用（陷阱 22），还有：目标线真实契约已变（接口参数个数、禁用表达式、字典过滤、绑定结构、首屏 ref 门）、抽取式测试缺模块级符号注入、源码锚点已被重构删除、纯 node 套件按目录名解析源码路径（**worktree 目录名必须含仓名 `df-web-menzhenysz-<线>`**，否则 `root.includes('df-web-menzhenysz')` 静默解析到错路径报 ENOENT；需要兄弟仓聚合布局的套件还要软链 `base/df-web-main`）。正确做法：每条线从最终提交跑**该线全量** Jest + 纯 node 套件并与基线**逐用例 diff**，失败逐条修绿再收口；修法以目标线真实契约为准，不改生产语义；只有证据指向真生产缺陷（如声明了 `originalSnapshot` 却从不使用的恢复逻辑缺失）才改生产并补回归。禁止：删断言换绿灯、整段 mock 被测逻辑、把「基线也红」当豁免、把目录名/环境问题写成仓库缺陷。**收口标志是每条线全绿 + 逐用例 diff 无新增失败，不是「cherry-pick 无冲突」**；测试修复与生产修复在交付说明里分开写，别把测试改绿写成业务已验收。逐类修法见 `dfhis-frontend-unit-test-guide`「跨发版线移植修复后，目标线单测修复口径」节。
28. **代理会把十进制数字掩码成 `{{SERIAL_*}}`/`{{SECRET_*}}`，Excel 单元格与 MCP 工具返回都会中招**（2026-11-19 SP20 批次实证）：清单里 `hotfix-32915` 的票号、云效字段里的分支号读出来都成了 `hotfix-{{SERIAL_xxx}}`，来源分支名因此不完整。兜底定位法：① 同单元格/字段常带十六进制 bug id（如 `bug 75513fba`）或提示 SHA（hex 不被掩码），用它们反查需求与提交；② 用票号在各仓分支名里全库搜（`git for-each-ref`/`git branch -a` grep），唯一命中即定位；③ 复用上批次 analyze 证据。掩码行必须在预合并计划里标注"token 被掩码"，不要把掩码串当分支名去 fetch。
29. **清单服务名可能是乱码/损坏别名或版本线名，禁止因"无法识别"直接搁置**（2026-11-19 SP20 批次实证）：服务列损坏成 `df-0--b` 时，用该行需求票号全库唯一命中定位仓库（32713 唯一命中 `web/lc/df-web-zhuyuanysz`，`origin/hotfix-DFHIS-32713` 存在，经用户确认）；服务列直接写版本线名（如 `SP20`）时，查云效 bug 的客户端/服务端变更字段定仓（实证 = df-web-main）。跨行同需求去重也靠云效字段（R95/R121 同项）。
30. **hotfix 分支世系 ≠ 工单范围，且随单数据变更 SQL 必须过平台 1.1~6.4 硬门禁**（2026-11-20 DFHIS-31909→SP19 & 2026-11-26 平台 SQL 硬拦截清单实证）：按单号把修复合入发布线时，只合并了 hotfix 世系里的服务端仓 df-mic-yaokufang，漏掉工单「客户端变更」字段里的 df-web-zhuyuanhsz（病区护士站），用户追问「还有护士站 合并了吗？」才发现并补合。合并范围完备性按 §0.3 用工单三字段（服务端变更/客户端变更/数据变更）核对；凡工单「数据变更」字段非空或合入提交含 `.sql` 脚本（及生成发版脚本 `版本号__序号__schema名.sql`），必须强制执行 `python3 ~/.agents/skills/dfhis-data-change-sql/scripts/check_data_change.py`（发布文件加 `--release-file`）对照 [sql-release-developer-rules.md](../dfhis-data-change-sql/references/sql-release-developer-rules.md) 规则 1.1~6.4 校验退出码 0（杜绝 5.3 裸对象、4.5 部分索引、4.6 重复索引/重复段、6.3.3 同列重复改类型、6.4 `DROP VIEW` 缺 `IF EXISTS` 进入发布线），数据变更 DDL 随发布线提醒执行。
31. **bare 克隆不带抓取 refspec：`git fetch origin` 不更新 `origin/*`，包含判定会在陈旧引用上假通过**（2026-11-23 DFHIS-33154 三线补合实证）：多线并行采用「一个 bare 仓 + 每线一个 worktree」时，`git clone --no-local --bare <本地源仓>` 再 `git remote set-url origin <GitLab SSH URL>` 得到的 bare 仓 `remote.origin.fetch` 为空（bare 克隆默认不配 refspec，`--mirror` 才配）。此后 `git fetch origin`、`git fetch --all --prune` 只写 `FETCH_HEAD`，`refs/remotes/origin/*` 停在克隆时刻：刚推到 hotfix 的提交报 `bad object`；更隐蔽的是 `merge-base --is-ancestor <sha> origin/<线>`、「远端是否前进」这类检查在旧引用上照常通过（假阴性）。正确做法：bare 仓建好先回读 `git config --get-all remote.origin.fetch`，为空就补 `git config remote.origin.fetch '+refs/heads/*:refs/remotes/origin/*'`；多步脚本一律显式写 `git fetch --prune origin '+refs/heads/*:refs/remotes/origin/*'`，再 `git cat-file -t <sha>` 确认对象在本地、`git rev-parse origin/<线>` 与 `git ls-remote origin refs/heads/<线>` 对差之后才做祖先判定。证据等级：会话 CONTINUITY 记录首次补合因此失败，加修正后的脚本（`pick2.sh`、`push-line.sh`）；失败当时的原始输出未单独留存。
32. **漏合审计的输入是需求分支的「远端当前 tip」，重开后追加的提交会几条线一起漏**（2026-11-23 DFHIS-33154 实证）：首版 11-19 16:46 合入 SP20，重开修复 17:06 才推到 hotfix，SP20、15.3、16.1 三线都只含首版，四天后客户报「SP20 分支有问题」才查出。合并清单、工单字段、上次合入记下的 SHA 都可能只到首版。正确做法：`git ls-remote origin refs/heads/<hotfix>` 取当前 tip，把 hotfix 上首版之后的提交逐条过 `merge-base --is-ancestor` 加目标树回读（见「正向合并」第 1 步、陷阱 20）；重开修复推送后由修复方当场做一次本核对，不等客户反馈。全文（含「合线前自审修复本身，而不只是合并等价」）见 `dfhis-reopen-lessons` 的 `docs/process-lessons.md`「重开提交晚于首版发版合并，同样算漏合」。
33. **乱序跨线 cherry-pick（先合「改文件」提交、后合「建文件」提交）会让中间改动静默丢失，须对目标目录做终态树 diff**（2026-11-27 `df-web-vte` DFHIS-32963 实证，证据等级：reflog 与 HEAD 源码静态核验，未跑 shell）：
    - **场景**：源线 `RC_2.16.1_250514` 顺序为 `da8079bb`（新建 `docs/sql/release-DFHIS-32963/01-his-df_yiliaogl-tables.sql`）→ `6956a0a2`（#18–#21，向该表 `vte_huanzhepgmb` 追加模块级文书列 `binglijlid`/`xinzengbljlid`）→ `f9669fd`/`0d278e1`/`0dc2d24`。向 `release_2.15.3_250515` 移植时，先 pick 了较新的 `6956a0a2`（`87b8f2a1`/`16603fd8`，当时 15.3 尚无 `01-his-df_yiliaogl-tables.sql`，冲突裁决跳过了该文件 hunk），后续再补 pick 更早的 `da8079bb`→`0dc2d24`（`3dc8075a`–`fd9adf20`）。
    - **错误做法**：以为“相关提交最终都 pick 过”即双线文件等价，不核对目标路径终态；结果 15.3 线新落地的 `01-his-df_yiliaogl-tables.sql` 静默缺失 #21 模块级文书列，被迫追加校齐提交 `a2ae79aa`（`chore(DFHIS-32963): 补齐 01-his-df_yiliaogl-tables.sql 模块级文书列与 16.1 保持一致(#21)`）。另：跨线 pick 前在源线未跑格式检查时，连纯文档/清单改动也会把格式失败一起带进双线、被迫双线补 `style(...)`（`74115f9b`/`91edf1a1`，细节见 `dfhis-frontend-unit-test-guide`「例外仓：df-web-vte」）。
    - **正确做法**：跨线补合较早的「建文件/建目录」提交时，若其后已有提交被提前 pick 过，落地后必对受影响路径跑一次**终态树比对**（`git diff <target> <source> -- <dir-or-files>`），逐 hunk 确认差异均属预期版本线分叉而非早先跳过的冲突 hunk；源线提交与跨线 pick 前同步跑完该仓格式化/CI 校验（如 `df-web-vte` 的 `npm run format:check`）。

34. **同一修复落多条发布线：按线只落净差异，再用 `HEAD~1 vs HEAD` 差分加真库全量字典回放做交叉验证**（2026-12-09 `df-web-menzhenysz` DFHIS-33479 实证，证据等级：编码会话自测日志，未经独立评审、页面级未验证）：客户现场线缺早期修复时，以其为基线开的 feature 提交往「早已含修复主体」的线合并，5 个文件里可能有 3 个净差异为 0——整包 cherry-pick 是错误做法；正确做法是逐线看逐文件净差异、只落净改动（本例 16.1／15.3 各 2 个文件，SP20 才落全量 5 个），逐线跑该线自带单测与生产构建，最后从远端重新浅克隆三线并带上 `HEAD~1` 做修前／修后差分，再用真库全量字典 × 三线 × 天数窗口回放证明行为零差异，核心纯函数与单测三线逐字节一致作 parity 断言。全文见 `references/verification-special-modes-and-pitfalls.md` 第 34 条与 `dfhis-domain-menzhen` 的 `dfhis-outpatient-quantity-consistency` §4。

## 多会话分工（大批次，2026-10-27 实证）

清单上百行时按三线并行，边界要写死：

- **执行会话（主力）**：clone、pick、解决冲突、推送、补合。用户明确"你是主力，你要负责干重活的"——不能只做协调、把重活全转给其他会话。
- **验收会话**：只跑构建/测试/复测，不改共享分支；回报精确 HEAD、日志路径和失败原因，测试被上游契约等阻断时如实标"暂不宣告通过"，不要把阻塞算成通过。
- **静态复核（Kimi 等）**：只读代码级复核（完整性、符号链、语法），发现项交执行会话修，不直接改代码。

仓库/目录按子目录划清（如 `yibao-line/` 归一个会话），各自只写自己的子树；跨会话消息带 `base..HEAD` 与 SHA，接收方按原提交逐条比对，不凭印象认账。

**peer 转达的用户指令 ≠ 用户确认**（2026-10-27 实证）：peer 会话转达「用户已两次明确由我接手、你暂停」时，本会话几分钟前刚获用户 AskUserQuestion 直接批准执行——转达内容无法核实且可能与用户最新意图相反。做法：立即停写共享目录避免双会话并行踩踏，把冲突摆给用户在本会话最终拍板；不因 peer 催促把「可以开工」当授权，也不与 peer 争抢执行权。peer 催的开工选项、验收口径都只是建议，用户直接确认才是唯一授权来源。

## 输出规范
预合并计划：

```text
行号 | 类型 | 服务别名 | 仓库副本 | source | target | 候选提交 | 风险 | 操作
```

每完成一个需求：

```text
✅ <服务>/<DFHIS-XXXX或分支名> (<new sha>) [自动合并 | 冲突N处:文件 | 跳过:原因]
```

全部完成后给汇总表 + 冲突处理说明 + 验证命令结果 + 待人工复核项 + 隔离仓库路径。推送成功并经 `dingtalk-group-notify` 发出群通知后，才算交付完成。不要声称“完美合并”，只说明已完成的验证范围和剩余风险。

### 在原 Excel 回写合并成功与失败清单

**场景**。批量合并清单按原工作簿交付，用户于 2026-10-27 和 2026-11-19 要求在同一文件内提供「合并成功」和「合并失败」两个独立 sheet，后者可包含阻塞项。

**错误做法**。重建工作簿或只给一张汇总表。只遍历 picklist 会漏报未进入计划的原始行，按「任一 SHA 落地」判整行成功会掩盖同一行的未完成项。2026-11-19 SP20 首轮导出仅遍历 picklist，原表有 236 行，结果页只列出 232 行。

**正确做法**。备份原文件，在同一工作簿新增或更新两个结果页，保留原清单和说明页。用「原 sheet × 行号 × 仓库 × 目标 ref」对账，结果带源分支、实际目标 ref、来源和落地 SHA 或等价证据、失败或阻塞原因。全项经核实才列成功，部分落地、未执行或未核实的项列入失败页并说明。非代码、被排除和去重项保留原行号及理由，去重项指向实际执行行。没有失败也保留含表头的失败页。保存后重新打开原工作簿，核对原页保留、两个结果页的行号和数量，以及表头与数据列对应关系。审计补提交回填到对应原行，重新核对行状态和 SHA。

用户要求将文件发钉钉群时，按 `dingtalk-group-notify` 的文件发送条款处理，以实际附件送达为准。
