# 契约状态机规范（Requirement Contract Status Machine）

> 适用范围：`yunxiao-requirement-archiver` 产出的 `PRD_AND_CODE_ANALYSIS.md`
> 目的：把原本隐含、靠约定俗成的状态取值，变成**唯一写法 + 唯一词汇表**
> 状态：已并入技能包并随 `SKILL.md` 引用（2026-09-23 P0-4）
> 修订：2026-09-23 第四轮（A1~A4），依据 `delivery-workflow.md` 第 5 条 + P3① 实测裁决

---

## 0. 为什么需要这份规范（实测出来的三个缺陷）

### 缺陷 1：模板枚举不全

`templates/prd_code_analysis.md` 定义的枚举只有 5 个：

```
needs_clarification / ready_to_build / missing_repo / blocked / ready_to_verify
```

但实测 412 份 PRD 中：

| 状态 | 实际使用次数 | 模板是否定义 |
|---|---:|---|
| `ready_to_verify` | 300 | ✅ |
| `ready_to_build` | 39 | ✅ |
| **`code_pushed_pending_release_validation`** | **19** | ❌ **未定义** |
| `needs_clarification` | 11 | ✅ |
| **`delivered`** | **11** | ❌ **未定义** |
| `blocked` | 2 | ✅ |
| **`missing_repo`** | **0** | ✅ **定义了但从未使用** |

更矛盾的是：`references/delivery-workflow.md` 第 5 条**明确要求**使用
`code_pushed_pending_release_validation` —— **规范文档要求用的状态，模板枚举里没有。**

> 结论：枚举必须补齐 `code_pushed_pending_release_validation` 与 `delivered`。
>
> **注意枚举有两处副本，改一处不够**（实测踩过）：
> 1. `templates/prd_code_analysis.md` §1 的 `- Status:` 行
> 2. `SKILL.md` 里 Intake 第 4 步的 ```yaml``` 示例块
>
> 只改模板会留下 SKILL.md 的旧枚举，agent 读到哪一处是随机的。

#### 裁决：`missing_repo` 保留为正式态

`missing_repo` 实测 0 次使用，但**不删除**，理由：

- 它与模板 §2 的 `Current conclusion` 取值 `需补仓库` 语义一致，是既有设计
- 它对应一个真实的门控：§5.7「缺失或外部仓库」表非空时，改动点无法定位
- 0 使用更可能是**该情况被写进了 `blocked` 或直接补齐了仓库**，而不是这个态不存在

**加固方式**（避免继续 0 使用）：§5.7 表非空时**必须**置 `missing_repo`，
不许在 §5.7 有内容的同时把状态写成 `ready_to_build`。

### 缺陷 2：字段名同名异义（最严重）

`- Status:` 这个字段名在**同一份文档的两个 section** 里承载**完全不同的概念**：

| 位置 | 含义 | 词汇表 | 实测样例 |
|---|---|---|---|
| `## 1. Requirement Contract` | **契约状态**（Agent 对需求的判断） | 5~7 个英文枚举 | `- Status: \`ready_to_verify\`` |
| `### 3.1 Yunxiao Metadata` | **云效平台工作项状态**（从云效抄来的快照） | 中文自由值 | `- Status: 开发测试（2026-08-12 21:48 CST 更新后回读验证）` |

实测后果：任何"取第一处 `- Status:`"的脚本都会在两套词汇表间随机取值。
213 份 PRD 的 §3.1 存在中文平台状态（待开发 105 / 待修复 47 / 新 30 / 待测试 11 / 开发测试 8）。
把它们混进契约状态统计，就会得出"状态取值有 25~41 种"的**伪结论**。

> 结论：§3.1 的字段必须改名，与契约状态**显式区分**。

### 缺陷 3：§3.1 快照从不回写，不可用于任何判断

§3.1 的 `- Status:` 是**归档那一刻的入参快照**，写入后**从不刷新**。
甚至同一份文档内部就会自相矛盾 —— 实测 4 例铁证：

| 需求 | §3.1 快照 | 同一文档的 `Current conclusion` |
|---|---|---|
| DFHIS-31681 | `待开发` | 「…云效字段回填和评论；**云效状态已流转到待测试**」 |
| DFHIS-31779 | `待开发` | 「已实现、已推送、**云效已流转待测试**；业务联调待 QA」 |
| DFHIS-31877 | `待修复` | 「…已推送并**回写云效待测试**…」 |
| DFHIS-31904 | `待修复` | 「…已验证构建并**回写云效**，待现场升级包后 QA 复测」 |

> 结论：**本地归档无法反映云效当前状态。** 要判断云效状态只能实时读取。
> §3.1 的该字段必须标注为「归档时点快照，不保证最新」，并禁止被任何统计/告警逻辑消费。

---

## 1. 规范状态机（7 态）

```text
                          ┌─────────────────────┐
                          │ needs_clarification │  有阻断问题待答
                          └──────────┬──────────┘
                                     │ 决策账本记录答复
                          ┌──────────▼──────────┐
        ┌─────────────────│    ready_to_build   │  可开发
        │                 └──────────┬──────────┘
        │ 缺仓库                     │ 代码实现 + 本地验证
┌───────▼───────┐        ┌──────────▼──────────┐
│  missing_repo │        │   ready_to_verify   │  代码已实现，待验证
└───────────────┘        └──────────┬──────────┘
                                    │ 推送分支 + 回写云效
                     ┌──────────────▼──────────────┐
                     │ code_pushed_pending_release │  已推送，待发布后验证
                     └──────────────┬──────────────┘
                                    │ 发布后验证通过
                          ┌─────────▼─────────┐
                          │     delivered     │  已交付
                          └───────────────────┘

  任意状态 ──(外部依赖未决 / 环境不可达)──▶ blocked
```

### 1.1 状态定义与进入条件

| 状态 | 含义 | 进入条件 | 退出到 |
|---|---|---|---|
| `needs_clarification` | 需求本身不明确，答案会改变实现/验收 | §1.1 阻塞问题表非空 | `ready_to_build`（答复入决策账本后） |
| `ready_to_build` | 可实现，计划已定 | 阻塞问题为空、受影响仓库齐备、实现方案已写 | `ready_to_verify` |
| `missing_repo` | 引用的服务/API 本地缺失，无法定位改动点 | §5.7 非空 | `ready_to_build`（补齐仓库后） |
| `blocked` | 被外部依赖/环境阻塞，Agent 无法推进 | 有明确的阻塞方与解除条件 | 视解除结果回流 |
| `ready_to_verify` | 代码已实现，验证证据待收集 | 本地 build/test 证据齐备 | `code_pushed_*`（默认）或 `delivered`（见下） |
| `code_pushed_pending_release_validation` | 分支已推送、云效已回写，**最终验收待发布后** | `git status -sb` 确认上游跟踪、云效回读通过 | `delivered` |
| `delivered` | 交付闭环完成（**发布后**验收通过） | **必须同时具备**：① 发布已发生（发布单 / 部署记录 / 目标环境版本号）② 发布后对该版本的验证记录 | —（终态） |

#### A2 硬规则：`delivered` 必须带发布后证据

依据 `references/delivery-workflow.md` 第 5 条：

> Keep final acceptance separate from delivery.
> **Before release use `code_pushed_pending_release_validation`;** after release verify the deployed child bundle and UI.

因此：

- **「已推送 + 已回写云效 + 流转开发测试」= `code_pushed_pending_release_validation`**，
  既不是 `ready_to_verify`，**也不是** `delivered`。
- 只要**没有"发布已发生"的证据**，一律 `code_pushed_pending_release_validation`，
  无论作者写的是 `delivered`、`delivered_*` 还是"已交付到开发测试"。
- **必须分两支处理**（实测必需 —— 否则会把"完全无证据"的文档误判为"已推送"）：

  | 情形 | 处理 | 实测 |
  |---|---|---|
  | 有推送/交付证据，**无发布后证据** | → `code_pushed_pending_release_validation` | DFHIS-31831 / 31797 / 31915 |
  | 契约位周边**完全无证据** | 保留声明值，标注 **`delivered`（未证实）**，不得当作已终态统计 | DFHIS-31990 / 32021 / 32300 |

> 判据只看**契约位周边**（状态备注 + Next action + Current conclusion + §1.3/§1.4），
> 不全文搜索 —— 否则任何文档里出现的"推送"字样都会造成误判。

> 实战反例（必须记住）：DFHIS-31831 状态写 `delivered`，next action 却是
> 「进入云效"开发测试"验证」—— **它连发布都还没发生**。这类"名到实不到"是历史最大污染源。

### 1.2 历史取值映射表（已全部裁决）

15 个实测过的非规范取值。**2026-09-23 第四轮依据文档证据逐条裁决完毕，无一项遗留"待裁决"。**

| 原取值 | 实测次数 | 归一为 | 依据 |
|---|---:|---|---|
| `delivered_to_development_testing` | 1 | `code_pushed_pending_release_validation` | DFHIS-31977「交付到开发测试」，未发布 |
| `delivered_to_development_test` | 1 | `code_pushed_pending_release_validation` | DFHIS-31984 三仓已推送 + 状态回读"开发测试" |
| `delivered_pending_test` | 1 | `code_pushed_pending_release_validation` | DFHIS-31681 分支已推送 + 云效流转待测试 |
| `delivered_pending_release_validation` | 1 | `code_pushed_pending_release_validation` | DFHIS-31920 交付已流转待测试 |
| `delivered_rc_merged` | 1 | `code_pushed_pending_release_validation` | DFHIS-32159 RC 记录 + 状态"开发测试" |
| `code_pushed_pending_runtime_validation` | 1 | `code_pushed_pending_release_validation` | DFHIS-32138 同名同义 |
| `code_pushed_development_testing_pending_release_validation` | 1 | `code_pushed_pending_release_validation` | DFHIS-31961 同名同义 |
| `ready_to_deliver` | 1 | `code_pushed_pending_release_validation` | DFHIS-32111 已推送 2b07c0b + 云效"开发测试" |
| `ready_for_test` | 1 | `code_pushed_pending_release_validation` | DFHIS-32253 三仓已推送 + 云效流转"开发测试" |
| `ready_for_delivery_with_non_blocking_limitations` | 1 | `code_pushed_pending_release_validation` | DFHIS-31848 已推送 + 云效回写"待测试"，**早已越过 `ready_to_verify`** |
| `completed_waiting_qa` | 1 | `code_pushed_pending_release_validation` | DFHIS-31805 hotfix 已推送 + 重新回写云效 |
| `awaiting_test_release_authorization` | 1 | **`blocked`** | DFHIS-31889 待具 Jenkins 权限的账号触发发布 |
| `pending_external_apply` | 1 | **`blocked`** | DFHIS-31802 现场执行依赖外部权限 |
| `reopen_feedback_closed_ready_for_development_test` | 1 | `code_pushed_pending_release_validation` | DFHIS-31945 六仓分支已推送 + 云效回写 |
| `verified_on_152` | 1 | **`ready_to_verify`** | DFHIS-32047 无任何推送证据；自述"代码已交付待验证" |

> **A1 修订点**：上一版把 5 个 `delivered_*` 一律"丢弃 → `delivered`"，**这是错的**。
> 按 A2（`delivered` 需发布后证据），它们全部指向"已推送待验证"，应归
> `code_pushed_pending_release_validation`。同版对
> `ready_for_delivery_with_non_blocking_limitations` 的"宜降级为 `ready_to_verify`"**同样是错的**。

**映射表只用于历史数据归一。** 新归档必须直接使用 §1.1 的 7 态词汇表，不得再产生这些取值。

> ⚠️ **映射表抓不到的一类**：DFHIS-32071 状态是 `ready_to_verify`，
> 括号说明里**没有任何推送信息**，但文档评审记录显示 `mic a6d2621e 已推送`。
> **说明文字不是可靠信号** —— 32 条硬案例里唯一"规则抓不到、必须读文档"的。
> 这类只能靠 A5 的 `state_effective` 人工/证据复核，不能靠正则。

---

## 2. 唯一写法（格式规范）

### 2.1 契约状态：写在 §1 的 YAML 围栏里

**推荐写法（新代，字段最全）**：

````markdown
# DFHIS-12345 <标题> PRD And Code Analysis

```yaml
status: ready_to_verify
owner: qa
next_action: <一句可执行的下一步>
intent: <一句业务意图>
blocking_questions: []
```
````

**兼容写法（次代，项目符号 + 反引号）**：

```markdown
## 1. Requirement Contract

- Status: `ready_to_verify`
- Owner: `qa`
```

硬要求：

1. **值必须来自 §1 的 7 态词汇表**，不得自造。
2. **值必须整值放在反引号内**（项目符号写法）。反引号外续写的说明不算状态值。
3. **状态位不得承载说明**（**A3 硬规则**）。要记「为什么 / 何时 / 第几轮 / 依据哪条证据」，
   写进紧随其后的 **`- Status note:`** 行（模板 §1 已定义该可选字段），
   或写进 `- Next action:` / `- Current conclusion:`，**不要追加在状态值后面**。
   —— 实测有 **17 处**把状态和自由文本混写（如 `ready_to_verify`（v3，代码已实现并推送）），
   任何按值精确匹配的逻辑都会漏掉它们。**更狡猾的是这 17 处里有 14 处的真实状态
   已经越过前导 token**（括号说明才是真相），照抄 token 等于系统性错报。
   **该 17 处已于 2026-09-23 一次性回改完毕**（见 §6）。
4. **不得在状态值里写时间戳或环境名**（实测 `verified_on_152` 就是反例）。
5. **一份文档只允许一个契约块**（**A4 硬规则**，详见 §2.3）。
6. **不得用 `delivered` 表达"已交付到开发测试"**（**A2 硬规则**，详见 §1.1）。

### 2.2 云效平台状态：改名为独立字段

把 §3.1 的字段**改名**，从根上消除同名异义：

```markdown
### 3.1 Yunxiao Metadata

- Project: 云HIS项目
- Work item type: 产品类需求
- Yunxiao status (归档时点快照，不保证最新): 待开发
- Assignee: ...
```

迁移方式（两种，任选）：

- **改名法**（推荐）：`- Status:` → `- Yunxiao status (归档时点快照，不保证最新):`
- **标注法**（不改名，只加说明）：保留字段名，在其上方加一行 HTML 注释
  `<!-- 下面这行是归档时点的云效快照，可能已过期，勿用于统计 -->`

无论哪种，都必须满足：**任何统计 / 告警 / 门控逻辑不得消费此字段。**

### 2.3 一份文档只允许一个契约块（A4）

**规则**：一份 `PRD_AND_CODE_ANALYSIS.md` 里，**只能有一个**状态来源。
允许的形态（§1 的 yaml 围栏 或 §1 的项目符号写法），**二选一，不得并存**。

**禁止**：在文末再写一个 `### Contract` / `## Contract` 之类的第二契约块。

**实测反例**：DFHIS-32047 同一文件里有两个契约 ——
§1 写 `- Status: ready_to_verify`，文末 `### Contract` 写 `status: verified_on_152`。

> **为什么"取第一处 / 取最后一处"都不是规则**：两个值不冲突时它是冗余，
> 冲突时它是**静默撒谎**——读取方拿到哪个完全取决于扫描顺序，
> 而作者永远不知道自己的文档被读成了哪一个。这必须用**结构**消除，不能用容错兜住。

**扫描器要求（实现口径，2026-09-23 本轮统一）**：

- **值冲突**（多块且去重后状态值**不一致**）→ **报错退出**（非 0），
  在报告里列出文件与冲突值，交人工处理 —— 不得静默取一。
- **值一致的多块**（格式冗余，如 §1 同时存在 yaml 围栏与项目符号）→ **不报警**。

> **为什么允许值一致的多块**：它是**冗余**，不是歧义 —— 无论按什么顺序读，得到的都是同一个状态。
> 实测全库 **57 份**文档存在多契约块，其中**只有 1 份**值冲突（DFHIS-32594）。
> 若对冗余也报错，守卫会被 57 条噪声淹没，真正那 1 条反而看不见。
>
> ⚠️ **因此两个指标必须分开读，不可合并**：
>
> | 指标 | 含义 | 处置 |
> |---|---|---|
> | `多契约块(值冲突)` | 同一文档内两个状态值打架 | **违规，必须处置** |
> | `多契约块(值一致)` | 同一状态写了两遍（格式冗余） | 仅统计，不报警 |
>
> **「多块冲突 0」≠「全库每个文档只有一个契约块」** —— 后者从不成立，也不应作为目标。

> 实现见 `tools/prd_status_scan.py`：判据为 `len(set(vals)) > 1`。
> 本文档此前只写了"只允许一个契约块"，未写明该取舍 —— 属文档口径缺口，本轮补齐。

> 注：这与 §3.1 同名异义同源。三个变体合起来构成一条统一原则 ——
> **同一字段名在同一文档里至多承担一种含义，且该含义至多出现一次。**

---

## 3. 数据现状基线（2026-09-23 第四轮实测，412 份 PRD）

> 需求在持续新增：第八轮复测总数 **416**、可提取 **394**。分母会变，口径不变。

| 指标 | 值 |
|---|---|
| PRD 总数 | 412 |
| 可提取契约状态 | **390** (94.7%) |
| 完全无契约状态字段 | 22（均为老代归档：11 无已知结构 + 9 §DocumentStatus 代 + 1 中文表格代 + 1 §Source 代） |
| 状态值混入自由文本（脏值） | 17 |
| 需人工/分类器裁决的取值 | 8（全为单例） |
| 格式代际 | `yaml围栏` 251 / `§1项目符号` 133 |

### 规范态分布

**声明口径（归档文件里写的值，未修正）**

| 规范态 | 数量 | 占比 |
|---|---:|---:|
| `ready_to_verify` | 300 | 76.9% |
| `ready_to_build` | 39 | 10.0% |
| `code_pushed_pending_release_validation` | 19 | 4.9% |
| `needs_clarification` | 11 | 2.8% |
| `delivered` | 11 | 2.8% |
| `blocked` | 2 | 0.5% |
| 待裁决 | 8 | 2.1% |

**修正口径（按 §1.1/§1.2 规则重判后，A5 扫描器实测 `state_effective`）**

| 规范态 | 数量 | 占比 | 声明口径 | Δ |
|---|---:|---:|---:|---:|
| `ready_to_verify` | **287** | 73.6% | 301 | −14 |
| `code_pushed_pending_release_validation` | **46** | 11.8% | 29 | **+17** |
| `ready_to_build` | 39 | 10.0% | 39 | — |
| `needs_clarification` | 11 | 2.8% | 11 | — |
| `blocked` | **4** | 1.0% | 4 | — |
| `delivered` | **3** | 0.8% | 6 | −3 |
| `delivered`（未证实，存疑保留） | 3 | 0.8% | — | — |
| 待裁决 | **0** | 0% | 0 | — |
| （无状态字段） | 22 | — | 22 | — |

> **卡在发布前的需求：声明 330（84.6%）→ 修正 333（85.4%）**
> = 287 条"实现了但还没推送" + 46 条"已推送、等发布验证"。
>
> 说明：声明口径的 330 是**A1 归一后**的数字（`delivered_*` 家族与 8 个单例长尾已按 §1.2 映射到
> `code_pushed_*`）。P3① 报告当时的"声明 319"是**归一前**的口径，两者不可直接比。
>
> `delivered`（未证实）3 条：DFHIS-31990 / 32021 / 32300 —— 契约位周边无任何证据，
> 保留声明值但**不视为终态**。

---

## 4. 复现与校验命令

```bash
# 全量扫描（只读，不写任何 PRD）；state_effective 由**证据规则**算出
python3 tools/prd_status_scan.py --root ~/workspace/yunxiao --out ./prd-status

# 叠加逐条人工裁决（推荐用于出数：规则抓不到的那 1 条会被裁决表补上）
python3 tools/prd_status_scan.py --root ~/workspace/yunxiao \
  --adjudication p3-labelset/adjudication.json --out ./prd-status

# A4 门控：发现多契约块冲突即以非 0 退出（供提交前钩子使用）
python3 tools/prd_status_scan.py --root ~/workspace/yunxiao --strict

# 机器可读
python3 tools/prd_status_scan.py --root ~/workspace/yunxiao --format json
```

**验收标准**

| 检查 | 阈值 | 2026-09-23 实测 |
|---|---|---|
| 提取到契约状态 / PRD 总数 | ≥ 95% | **394/416 = 94.7%**（22 份为老代归档，确无该字段；第八轮复测）|
| 同名异义污染 | = 0 | **0** |
| 待裁决取值（单例长尾） | = 0 | **0** |
| 多契约块**冲突**（A4，值不一致） | = 0（逐个裁决） | **1**（DFHIS-32594，见 `prd-status/PRD_STATUS_REPORT.md` §2.6）|
| 多契约块（**值一致**冗余，不报警） | 仅统计 | **56** |
| 规则-only 与裁决口径的差 | 尽量收敛 | **1 条**（DFHIS-32071，规则不可见）|

---

## 5. 落盘记录（2026-09-23 已执行）

| 改动 | 目标路径 | 状态 |
|---|---|---|
| 本规范 | `references/contract-status-machine.md` | ✅ 已安装 |
| 引用本规范 | `SKILL.md` Intake 第 4 步 yaml 块之后 | ✅ 已加指针 |
| 枚举补齐（模板） | `templates/prd_code_analysis.md` §1 Status 行 | ✅ 5 态 → 7 态 |
| 枚举补齐（SKILL.md） | `SKILL.md` Intake 第 4 步 yaml 示例 | ✅ 同步补齐 |
| §3.1 改名（模板） | `templates/prd_code_analysis.md` §3.1 | ✅ `- Status:` → `- Yunxiao status (归档时点快照，不保证最新——不得用于统计或门控):` |
| 横切层显式引用 | `SKILL.md` 新增 `## Cross-cutting Overlays` | ✅ 指向 3 个横切技能 |
| 横切层显式引用 | `his-workflow-harness/SKILL.md` `## Safety` | ✅ 增加 3 条 `Use ...` |
| **A1** `delivered_*` 归并目标修正 | 本文件 §1.2 | ✅ 5 个 `delivered_*` → `code_pushed_pending_release_validation` |
| **A2** `delivered` 进入条件加发布后证据 | 本文件 §1.1 + `templates/prd_code_analysis.md` §1 | ✅ |
| **A3** 状态位不得承载说明（硬规则 + 存量回改） | 本文件 §2.1 第 3 条 + 17 份存量 PRD | ✅ |
| **A4** 一份文档只允许一个契约块 | 本文件 §2.3 + 扫描器多块报错 | ✅ |
| **A5** 扫描器 `state_effective` 并列输出 | `tools/prd_status_scan.py` | ✅ |
| **A4-口径统一** 值冲突 vs 值一致冗余 两个指标分开 | 本文件 §2.3 + `tools/prd_status_scan.py` | ✅ 第八轮 |
| **A4-指标落地** 摘要/报告新增「值一致冗余」计数 | `tools/prd_status_scan.py` | ✅ 第八轮 |
| **A4-基线对齐** §4 验收表 `12` → `1 冲突 / 56 冗余` | 本文件 §4 | ✅ 第八轮 |

**备份**：`~/.agents/backups/p0-<时间戳>/{yunxiao-requirement-archiver,his-workflow-harness}.tar.gz`
**回滚**：`tar -xzf <备份> -C ~/.agents/skills/`

**§3.1 存量数据**：412 份历史 PRD 的 §3.1 字段**未回改**（保留归档原貌）。
因此扫描脚本的 section-aware 逻辑与容错映射**必须长期保留**，
不能因为"模板改了"就删掉。但 **A3 涉及的 17 处 §1 状态位脏值已回改**（见 §6）。

**未做（家目录分发）**：本次改动只在 `~/.agents/skills`（唯一源），
6 个 agent 家目录里的旧副本未同步 —— 需要时跑：
```bash
python3 tools/skill_sync.py --only yunxiao-requirement-archiver --apply
python3 tools/skill_sync.py --only his-workflow-harness --apply
```
