---
name: dfhis-agg-requirement-merge
description: 将十个原agg服务中指定服务、来源分支和DFHIS或ORIGIN工作项的代码，按实际需求差异移植到df-agg-service的release_2.15.3_250515并测试。用于agg的15.3单需求追补，不用于整仓连续同步、整分支merge或部署。
metadata:
  version: "1.1.0"
---

# agg 15.3 单需求合入

同事只需提供：**来源agg服务、来源分支、需求/缺陷编号**。从本机项目定位仓库；只有找不到项目或输入确实有歧义时才补问。读目标仓和父目录的`AGENTS.md`，以当前用户授权和仓库规则为准。

目标固定为`df-agg-service/release_2.15.3_250515`。`15.3`是版本线别名，不是Git ref；不能使用历史`feature-DFHIS-32694`或自动改成SP/RC分支。来源按用户指定的精确分支读取，不自动将RC、dev或master当15.3。

用户对来源也只说“15.3”时，按同一版本线映射展开为`release_2.15.3_250515`并核实远端；不是把字面`15.3`当ref。明确指定其他来源分支时保留其选择，标明跨版本依赖风险，不暗中换分支。

这是**单需求稀疏移植**，不是整仓同步。不可将来源tip写成连续同步完成节点，也不可合入这个分支的全部增量。完整约束、保护项及回执规则见[合入合同](references/merge-contract.md)，实际移植前必须读完。

## 1. 取得当前代码和候选提交

- 确认来源仓、目标仓、origin URL、工作区状态、当前/跟踪分支和精确远端SHA。只fetch来源指定ref及目标release，不切换或清理来源工作区。
- 来源映射必须来自**目标最新release**内的`migration/baseline.lock.json.sources`加`migration/sync-ledger.json.supplemental_sources`及其清单。包括申请单，共十仓；不存在/未完成迁入时先报具体缺口，不凭服务简称猜目录。
- 可运行本技能的只读规划器（路径由已安装技能位置取得，不用个人电脑绝对路径）：

  ```text
  python scripts/plan_merge.py --workspace <HIS项目根> --service <来源服务> --source-branch <来源分支> --work-item <真实编号> --fetch --output <仓外的新证据文件.json>
  ```

  规划器只产生候选与风险，不自动合并、判定已合或推进游标。`--fetch`会更新指定远端跟踪引用，不改业务文件；无此参数时结果不是“远端最新”证据。

- 环境已连 HIS Knowledge MCP（hermes `http://192.168.1.10:9020/mcp`，engineer 及以上凭证）时，可改用同名只读工具取得**同一份规划**，不必在本机找技能路径：

  ```text
  dfhis_plan_requirement_merge(
    service="df-agg-jiancha",
    source_branch="release_2.15.3_250515",
    work_item="DFHIS-32972",
    workspace="<服务端平铺项目根>",     # 其下须有 df-agg-service 与各来源 agg 仓
    fetch=false                        # 默认 false；true 只更新两个指定远端跟踪 ref
  )
  ```

  工具直接执行共用技能自带的 `scripts/plan_merge.py`，返回 `plan`（候选 SHA、来源/目标文件映射、保护项、阻断项）、`tool_status`、`blockers`、`candidate_count`、`planner.sha256` 与限制说明。语义要点：`tool_status=blocked` 是**计划含阻断项**（规划器退出码 2），不是工具失败；只有 `ok=false` 才表示未产出结构化计划，此时按 `error` 修复入参或环境，不要自行编造候选。workspace 必须在服务端允许的根目录内且含 `df-agg-service`，不满足会明确报错；服务器当前尚未准备平铺项目根时，用 `DFHIS_AGG_MERGE_WORKSPACE` 指定或改用上面的本地规划器。

  工具**只读**：不写证据文件、不改业务仓、不合并/测试/提交/推送、不推进 `verified_through`；它只替代 §1 的取证动作，§2 去重移植、§3 测试、§4 交付与[合入合同](references/merge-contract.md)的全部约束照旧。没有该 MCP 或工具不可见时，按本地规划器命令执行，不得因此跳过取证。

- 在指定来源ref中匹配提交主题和body的完整编号，逐条看父提交、真实diff及文件路径。编号搜索只是候选池：补充漏编号但有明确证据的同需求提交，排除其他需求、同步/merge和格式化历史；不能把`target..source`整段当清单。两个仓库没有共同Git祖先是正常情况。
- 列出入选SHA/理由、已包含项、排除项及依赖。需求类型据工作项或用户明确说明核实。没有某个依赖不代表允许夹带另一个需求；列具体符号/行为缺口请用户决定。

## 2. 去重并按聚合结构移植

- 先核对目标当前实现、历史、最新保护清单及`migration/requirement-merges/`逐需求记录。源SHA不在目标历史不代表漏合；patch-id等价也要排除后续回退和遗漏依赖。已完整包含则只报告核验结果，不重复改代码或制造空提交。
- 目标从最新origin/release开始，保留他人改动；当前正式checkout干净且符合仓库约定时可以复用，不擅自再建历史feature分支。否则使用产品提供的隔离工作树/已授权独立clone；不stash、reset、clean或覆盖他人的工作。
- 按所选提交的原始diff、文件/测试映射做最小移植，逐条留来源；不要把源整个文件、build.gradle、启动类或bootstrap盖回聚合仓。需要时先在仓外生成候选patch检查，再按当前编辑工具/仓库规则落地。
- 已知迁移差异（本地门面、事务/上下文、队列名、Bean名、测试重定位）可按现有实现适配并补测；业务语义冲突、混单hunk归属不清、依赖/契约未就绪时，先列文件、双方改动、具体影响和建议，待确认后继续。禁止整块选择ours/theirs或以“无文本冲突”宣称安全。
- 不顺手修其他历史问题。涉及共享API时先查实际发布来源；`df-his-api`只在dev，不能修废弃本地API或本地发布假包来过编译。发包另需授权。

## 3. 完成可执行测试

按仓库现有工具链，当前基线为Java 8、Spring Boot 2.2、Gradle 6.8.x、JUnit 4。使用本机已有安装/项目wrapper；不硬编码另一台电脑的JDK或Gradle路径。可用已安装的HIS harness发现工具链，无此技能时直接查仓库与环境变量。

1. 迁入源测试；原测试不适用聚合实现时保留原测试意图，并补目标回归。覆盖本次改动的正常、空值/边界、失败分支及被触及的本地调用/监听适配。
2. 先运行相关模块及回归，再在目标执行聚合全量验证。按现仓任务存在性核验，当前命令为：

   ```text
   <gradle> --no-daemon --console=plain "-Dorg.gradle.jvmargs=-Xms128m -Xmx1536m -XX:MaxMetaspaceSize=384m -Dfile.encoding=UTF-8" --max-workers=1 --rerun-tasks check :agg-service:bootJar :agg-service:resolvedRuntime
   ```

3. 保存命令、JDK/Gradle实际版本、日志、JUnit XML/真实数量、独立守卫结果和退出码。数量从本次实际结果获取，不把历史459项当永久阈值；失败/条件跳过均解释，不能删测试、`-x test`或关闭授权绕过。
4. 检查最终JAR的唯一入口、迁入业务模块、Git信息、现有dev引导/日志/驱动及实际starter版本/摘要；沿用仓库`verifyRuntimePackage`等守卫。若提交，提交后再生成干净HEAD包，核对分支/commit/dirty=false和嵌套模块与已测输出一致。

若依赖、工具链或授权阻断，保留修改与证据，明确“未通过/未完成”，给出具体恢复动作，不声称部署可用。完整启动、实库/MQ、医院业务E2E不由单测或打包替代；本技能默认不启动服务、不操作环境。

## 4. 记录、提交与可控交付

- 按[合入合同的稀疏回执](references/merge-contract.md#逐需求记录与连续同步)记录本次移植，不更新`latest_checkpoint`、`verified_through`、原始baseline/inventory或整仓同步标签。后续整仓同步要读这些记录，再对实际diff复核，不能盲目跳SHA。
- 同一需求本批次在目标尽量一个提交；记录全部来源SHA及实际适配。用**本次真实编号**，不是统一套DFHIS-32694：`DFHIS-真实编号：需求-中文说明`或`DFHIS-真实编号：bug-中文说明`，提交后`git log -1 --format=%B`复核。已共享历史不得为压缩提交而强推。
- 默认执行已授权的本地合入/测试。未获提交或推送授权时停在相应交付阶段；明确要求“测试后推送”则在通过后执行，不再重复询问。安装或调用技能不是永久的推送、发包、部署或云效写入授权。
- 推送前fetch并比对目标远端SHA；被同事更新则在新目标上重新整合、复测受影响和聚合门禁，再正常快进推送。禁止force和用测试前旧结果硬推。按仓库本工作流跳过CI：提交`[skip ci]`、GitLab推送`-o ci.skip`，目标ref明确；推后回读远端commit。分支保护要求MR时按实际团队规则交付，不能绕过。
- 回复：来源服务/分支/入选SHA、目标release/commit、实际移植/已含/未合项、测试及打包结果、是否已推送、稀疏记录与证据路径、真实未验证项。未推送不能说服务器已同步；未部署不能说上线完成。

## 调用例子

```text
使用 $dfhis-agg-requirement-merge，
来源服务 df-agg-jiancha，来源分支 release_2.15.3_250515，
缺陷 DFHIS-32972，合入 agg-service 的15.3并完成测试。
```

这个真实历史示例可能已被包含，应先去重而不是重复迁移。若希望推送，调用者另加“测试通过后提交推送，跳过CI”。
