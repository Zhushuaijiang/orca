---
name: dfhis-vte-workbench-score-authority
description: 修改、评审或排障 df-web-vte VTE 评估工作台顶部卡片/量表页签/左侧时间线/摘要栏的分值与风险等级显示、节点卡评估单固定顺序、同一次时机评估多量表共用记录与单模块删除（含禁忌删除残留清理）、多量表节点模块文书与签名状态隔离（防 liveScaleResults 覆盖）、同节点重存/切量表防 detailRevisions 缓存串分、多量表并行编辑部分保存刷新时间轴并保留其余草稿、评估保存/删除后通知宿主刷新文书、0分空项保存与同tick实时门禁、数值型条目取消勾选落库、保存清智能评估提示、同意书稳定排序、切回工作台及重激活患者事件提醒四通道轻刷新、编辑态新增确认、工作台字典复用刷新、以及模板评分结果分层配置（pingfenjg / risk_bands_source）时使用。覆盖历史修订回显、已签评估、字典升级后分值变化、applyRevisionDetail 回填答案被误当成本地编辑、liveScaleResults 实时重算覆盖服务端权威结果、pendingScaleCodes 按量表未保存编辑、explicitNewDraft 新增草稿、scaleTabStates 的 live||saved 合并、docResult = savedResult||result 与 singleModuleRevision 隔离防多量表禁忌签名丢失、极高危/非高危/自定义颜色全链路展示、布尔出血模板（SURGERY_BLEEDING）与区间模板区分、bands 保存空 min/max 清理与 enabled 多形态解析、getContraDisplay 三端统一禁忌展示、targetAssessmentId 同节点共用记录与回读免误拒、moduleId 单模块删除与 clearDeletedRevisionState 清禁忌勾选与详情缓存、activeDetailCacheKey 含 moduleId 防量表切换缓存串分、CATEGORY_ORDER 节点卡评估单固定顺序、lastSavedAssessmentId 保护首次保存刷新不丢其余量表草稿、notifyHostDocumentChanged 发射 vteDocumentChanged 通知宿主刷新文书、canSaveEmptyUnassessed 0分保存与 draft.disabledReason 实时门禁、numericItemAnswer 未填/取消勾选按 no 落库、flushPendingEdits 清 suggestStateByScale、buildConsentCards 按 CONSENT_KINDS 排序、refreshEventsOnReturn 四通道（reused/changeActiveCaiDan/IntersectionObserver/activated）事件刷新与 1500ms 防抖、dirtyGuard 编辑态新增三按钮确认、reuseDictionaries 刷新跳过静态字典。触发词：VTE 工作台分值、历史评估分数变了、已签评估高危变待核实、字典变更后分数不对、liveScaleResults、scaleTabStates、applyRevisionDetail、pendingScaleCodes、未保存编辑、禁忌卡片显示未评、有禁忌、无禁忌、getContraDisplay、isContraResult、新增草稿卡片残留历史分值、新增后仍显示 HIS 已签名徽标、多量表节点禁忌签名、禁忌卡片签名状态消失、docResult、singleModuleRevision、hasOwnDoc、effectiveDocSignature、评估分层、评分结果分层、pingfenjg、risk_bands_source、configuredBandInfo、parseRiskBandsLegend、isBandEnabled、normalizeBands、极高危、非高危、自定义颜色、SURGERY_BLEEDING、评分分组、分组单选、分组多选、单选分组不互斥、selectMode、pingfenfz、scale_groups_source、禁忌卡片勾选数量、条目自动/手工来源标识、自动标识、手工标识、xuanzefs、zidongxzsm、修订重存丢失自动来源、重存后自动变手工、templateItemId 读回对不上、数值条目来源、年龄自动来源没变成手工、数值项改数仍存自动、数值项取消勾选、numericItemAnswer、daZt no、suggestStateByScale、智能评估提示未清除、buildConsentCards、CONSENT_KINDS、同意书顺序互换、vte-risk-band、时间线节点卡、同评估时机新增分卡、独立评估链、独立成卡、节点卡被吞、previousAssessmentId、节点卡选中隔离、同时机两张卡、data-assessment-ids、timeline-one-card-per-timing、互斥分卡、Caprini/Padua 分卡、同大类量表不并卡、节点卡评估单顺序、CATEGORY_ORDER、rowCategoryRank、同节点共用评估记录、targetAssessmentId、单张删除、单模块删除、moduleId、assessment-delete、activeAssessmentDeletable、禁忌删除残留、clearDeletedRevisionState、detailRevisions、activeDetailCacheKey、activeSummaryModuleId、量表切换缓存串分、notifyHostDocumentChanged、vteDocumentChanged、通知文书刷新、refreshEventsOnReturn、registerEventsRefreshHandler、切回工作台事件提醒不刷新、重激活患者事件不刷新、changeActiveCaiDan、IntersectionObserver、0分保存、无异常保存、canSaveEmptyUnassessed、DRAFT_NOT_SAVEABLE、draft.disabledReason、liveSaveReason、ensureDraftMode、编辑态新增确认、dirtyGuard、request-create、openCreateDialog、reuseDictionaries、readWorkbench、切量表保存清理、切量表残留待保存、默认 Caprini 切 Padua、clearLocalScaleDraft、OTHER_SCALE_PENDING、多量表部分保存、保存后退回未评、lastSavedAssessmentId、先扣本次量表再清同大类、量表编码规范化、长条目换行、dd55f0f、d0f3aaa、64eb707、48c74b0、3e6f951、02e26fb、8f56f02、9c17e03、6956a0a、affe4ed、bac738a、08b4577、b344e7f、e007382、9284b0d、a0b7e45、062e6d3、5c293e9、df-web-vte。
---

# VTE 评估工作台分值/等级的权威口径

## 场景

df-web-vte `src/views/workbench/AssessmentTabs.vue` 的 `liveScaleResults` 与 `src/views/workbench/v25-model.mjs` 的 `scaleTabStates`（`const result = live || savedResult`）共同决定顶部量表页签/卡片的分值与等级。打开历史修订时，`applyRevisionDetail` 会把服务端保存的答案回填进 `answersByScale`。

## 错误做法

把 `answersByScale` 里有答案就当成「用户正在编辑」，用**当前最新字典**本地重算并覆盖服务端结果。后果：字典升级（条目分值、版本、`risk_bands_source` 变化）后，历史修订显示的分值/等级被静默改写——服务端 5 分高危会显示成 1 分「待核实」，已签修订和只读浏览同样中招；医生看到的是一份从未保存过的结论。

## 正确做法

`liveScaleResults` 只在同时满足以下条件时返回该量表的 live 结果，否则返回空，让 `scaleTabStates` 使用服务端 `savedResult`/revision：

1. 宿主非只读：`context.readOnly === false`，且草稿未锁定（`!draftLocked`）。
2. 属于本轮新增草稿（`explicitNewDraft || draftMode === 'new'`）**或**该量表确有未保存编辑（`pendingScaleCodes.includes(scaleCode)`）。二者都没有时，`applyRevisionDetail` 的回填只是回显，不是编辑。
3. 非新增草稿时，该修订未被医生签名锁定（`isRevisionLockedByDoctor(revisionForScale(currentTimingRevisions, scale))` 为假；函数在 `display.mjs`）。
4. 确有本地答案内容或待保存编辑（`hasLocal` / `hasPendingScaleEdit`）；无任何作答且无待保存编辑时不生成 live 结果。

`pendingScaleCodes` 必须按量表粒度维护：`markDirty(scaleCode)` 追加；保存成功或草稿 dirty=false 只扣减当前量表（其他量表仍保持未保存保护）；`resetLocalAnswers` 才全清。不要改回单一全局 dirty 标志——多量表页签可以并行编辑，一个量表保存不能清掉另一个量表的未保存态。唯一的例外是同评估大类的互斥量表（如 Caprini 与 Padua）：保存其中一个时，另一个的本地草稿一并清掉，见下文「切量表保存后清掉同大类其它量表的本地草稿」。

## 回归判据

`tests/unit/vte-issues-6-18-regressions.test.mjs` 的「Review ④ P1」（约 775 行起）覆盖四态：已签历史修订、宿主只读、未签历史修订回显、真实编辑。判定要点：

- 回显阶段（`pendingScaleCodes=[]`）顶部卡片保持服务端 5 分/高危；
- 用户真正勾选新条目后 `pendingScaleCodes=['CAPRINI']`，才允许 live 重算显示新分值；
- 已签/只读修订永远不产生 `liveScaleResults`。

## 模板评分结果分层（`pingfenjg` / `risk_bands_source`）全链路展示与保存口径（2026-11-25，`5c293e9`）

### 场景

管理员在「评分模版维护」（`MaintConfigEditor.vue`）为量表配置「评分结果分层」（落库 `vte_pingfenmb.pingfenjg`，工作台条目透传为 `risk_bands_source`）：既有分值区间型（如 Caprini 新增「极高危」+ 自定义色 `#722ed1`、Padua 仅「低危/高危」、Wells「低度可能/高度可能」），也有无 `min`/`max` 的布尔判定型（如 `SURGERY_BLEEDING` 的 `HIGH_RISK`「高危」/ `NON_HIGH_RISK`「非高危」）。`#39`（`062e6d3`）首轮仅接通部分文案，`#40`（`5c293e9`）二轮修复极高危/自定义色、停用档位、布尔出血实时判定及配置保存误判。

### 错误做法

1. **展示层直接把冻结三档枚举（`riskCode: high/mid/low`）硬译成「高危/中危/低危」**：患者表冻结枚举只有三档，Caprini 13/16 分的「极高危」与自定义色会被抹平回「高危」，或只改了卡片/图例漏掉摘要条、左侧时间轴，导致四处展示不一致。
2. **保存配置时把表单清空后的 `min`/`max`（`""` 或纯空白）原样提交或直接 `Number("")`**：`<df-input type="number">` 清空后绑定为 `""`；JS 中 `Number("") === 0`，直接转数字或保留空串会让布尔判定模板（如 `SURGERY_BLEEDING`）被服务端或前端误判为区间规则。
3. **用 `Boolean(band.enabled)` 或 `Number(band.enabled) === 0` 判启停，或未先滤掉停用档位**：`Boolean("false") === true`、`Number("") === 0`、`Number("false")` 为 `NaN`，与后端 `isEnabled` 不对齐；未先过滤停用档（如 `{ min: 0, max: 99, enabled: 0 }`）还会破坏区间连续性校验或抢占分值命中。
4. **布尔/区间两态边界处理不当**：`frozenRiskFromLevel` 先判「高危」会把「非高危」误判成 `high`；区间型量表 `score === null` 强转成 `0` 会误标「低危」；布尔型量表实时态漏传 `selectedCount` 会导致 0 项勾选无法命中「非高危」，已保存回显无 `selectedCount` 时不回落 `riskCode` 会把已存高危误标成「非高危」。

### 正确做法

1. **配置保存清理空上下限（`src/views/maintenance/config-forms.mjs` `normalizeBands`）**：`typeof next.min === 'string' && next.min.trim() === ''` 时 `delete next.min`（`max` 同理），不写回 `""` 也不转成 `0`；仅对非空有限值转 `Number`。
2. **统一解析上下限与启停态（`src/views/workbench/evaluation/scoring.mjs`）**：
   - `parseBandBound`：接受数字及数字字符串（如 `'7'`/`'60'`），空串/空白/`null`/`undefined` 一律返回 `null`（绝不转 `0`）。
   - `isBandEnabled`：`undefined`/`null`/`""` 视为启用；`boolean` 按原值；`number` 按 `!== 0`；字符串 trim 小写后仅 `'0'`、`'false'` 为停用（与后端 `isEnabled` 对齐）。`riskRuleFromBands` 与 `parseRiskBandsLegend` 必须先 `.filter(isBandEnabled)`，图例另过滤 `code === 'PENDING_CONFIRMATION'`。
   - `frozenRiskFromLevel`：映射冻结枚举 `high`/`mid`/`low` 时，**「非高危」必须在「高危」之前判断**；「极高危」→ `high`、「极低危」→ `low`；Wells/PESI「高度/中度/低度可能」单独显式映射。
3. **解析完整档位信息（`configuredBandInfo(source, { score, selectedCount, riskCode })`）**：
   - 区间型（所有启用档至少有 `min` 或 `max`）：`score` 为 `null`/`undefined`/`""` 或非有限数时直接返回 `null`；否则按 `[min, max]`（缺省一端表示无界）匹配并返回 `{ code, label, tone, min, max, color }`。
   - 布尔判定型（无 `min`/`max`）：实时态传入有限数字 `selectedCount`（`> 0` 命中 `HIGH_RISK`，`0` 命中 `NON_HIGH_RISK`）；已保存回显缺 `selectedCount` 时按 `riskCode` 回落（`high` → `HIGH_RISK`，`low`/`mid` → `NON_HIGH_RISK`）。
4. **工作台四处展示全链路透传 `{ label, color }`（只改展示文案与色标，不改写历史修订的权威分值）**：
   - 顶部量表页签：`AssessmentTabs.vue` `scaleTabs`（`enrichResult`）与 `liveScaleResults` → `v25-model.mjs` `scaleTabStates` 透传 `riskLabel`/`riskColor`；
   - 当前量表摘要条：`AssessmentTabs.vue` `activeSelectedItemCount` → `activeScoreBandInfo` / `activeScoreBandLabel` / `activeScoreBandColor`；
   - 工具栏「级别标识」图例：`AssessmentTabs.vue` `activeScoreLegend`（经 `parseRiskBandsLegend`）；
   - 左侧时间轴结果行：`AssessmentTimeline.vue` `riskDisplay`。

### 回归判据

`tests/unit/vte-issues-27-35-regressions.test.mjs` 的 `#39`（225–292 行）与 `#40`（294–460 行）：

- Caprini 配「极高危」（字符串边界 `min: '7', max: '60'`、`color: '#722ed1'`）+ 停用重叠旧档（`enabled: 0`）：`parseRiskBandsLegend` 不含停用档，`riskRuleFromBands` 正常，`AssessmentTabs` 摘要条与顶栏卡片、以及 `AssessmentTimeline.riskDisplay` 均显示「极高危」+ `#722ed1`；
- `SURGERY_BLEEDING` 实时 0 项勾选命中「非高危」（`#52c41a`）、1 项勾选命中「高危」（`#ff4d4f`），已保存高危无 `selectedCount` 时按 `riskCode` 命中高危；区间型 `score: null` 返回 `null`；
- `configPayloadFromForm('scale-template', form)` 对纯空白 `min`/`max` 不输出 `min`/`max` 键；`isBandEnabled` 对 `enabled: ''` 保持启用、对 `enabled: 'false'` 停用。

## 评分分组（`pingfenfz` / `scale_groups_source`）的单选/多选口径（2026-11-24，#20 → #37/#38）

### 场景

「评分模版维护」的「评分分组」落库 `vte_pingfenmb.pingfenfz`（JSON：`[{ code, name, sortNo, selectMode, enabled }]`），经量表条目的 `scale_groups_source` 透传到工作台，由 `src/views/workbench/evaluation/scoring.mjs` 的 `parseScaleGroups` / `groupItemsByConfig` 解析、`src/views/workbench/evaluation/ScoreItems.vue` 渲染。测试两轮打回：#20（`a0b7e45`）修了分组顺序与单选/多选解析，#37/#38（`062e6d3`）又打回「单选组看不出、选一项不清同组其他项」「下拉能自由输入」。

### 错误做法

1. **选择方式下拉带 `allow-create`**：能敲出 `single` 这类自定义值，落库后工作台不认识，单选组按多选渲染。
2. **一轮只做解析和按序渲染**：解析出 `exclusive` 却不落到交互（互斥清同组、视觉标识），下一轮按交互验收照样打回。配置驱动的缺陷一轮打通「录入约束 → 读侧归一 → 展示 → 交互」，与上文 `#39 → #40` 是同一种返工。

### 正确做法

- **录入端**（`src/views/maintenance/MaintConfigEditor.vue`）：`selectMode` 下拉只有「多选」「单选」两个固定选项，不加 `allow-create`；新增分组默认 `'多选'`。
- **读侧归一**（`src/views/maintenance/config-forms.mjs` `configFormFromDetail` 内 `normalizeGroupList`）：`'单选'` 或 `'radio'`（不分大小写）→ `'单选'`；其余（含历史 `single`、空串）一律归一为 `'多选'`。历史 `single` 不按单选处理。
- **工作台解析**（`parseScaleGroups`）：兼容 JSON 字符串、对象、数组；丢弃 `enabled === 0` 的组；按 `sortNo` 升序（并列按原序）；`exclusive` 仅当 `selectMode === '单选'` 或小写后为 `'radio'`。模板未配分组时回落按分值分列（`groupItemsByWeight`）；条目 `group_code` 不在配置里的进附加组（不互斥），无分组的进「未分组」。
- **工作台交互**（`ScoreItems.vue`）：单选组加 `is-exclusive-group`、标题「单选」标签（`vte-group-mode-tag`）、圆形勾选框；选中一项时清掉同组其他条目的答案和数值答案。

### 回归判据

`tests/unit/vte-issues-19-23.test.mjs`「Issue 20」、`tests/unit/vte-issues-27-35-regressions.test.mjs`「#37」「#38」。

## 禁忌评估三端统一展示口径：`getContraDisplay`（2026-11-24 #31 → 2026-11-26 #15，`8f56f02`）

**场景**：顶部量表页签（`v25-model.mjs` `scaleTabStates`）、量表摘要栏（`AssessmentTabs.vue`）、左侧时间线卡片（`AssessmentTimeline.vue`）三处都需要展示禁忌评估结果。禁忌模块的 `moduleResults.score` / `riskCode` 本来就是 `null`。

**错误做法**：只在 `scaleTabStates` 里为 `CONTRAINDICATIONS` 单独写分支，左侧时间线和摘要栏仍按分值/等级解析——结果顶部卡片正常，时间线与摘要栏却把已选或已保存的禁忌评估显示成「未评估」。

**正确做法**（`8f56f02`）：三处统一调用 `src/views/workbench/v25-model.mjs` 的 `isContraResult(result)` 与 `getContraDisplay({ result, revision, live })`（`AssessmentTabs.vue:2009`、`AssessmentTimeline.vue:615,658`）。

- 判定是否已评估：`hasLiveContra = Boolean(live && (live.assessed || (live.contraCount ?? 0) > 0))`；`hasSavedContra = Boolean(revision?.assessmentId || savedContraList.length > 0 || (result && result.riskCode !== 'unknown' && (result.selectedCount !== undefined || (result.score !== null && result.score !== undefined))))`。
- 勾选数优先级：`hasLiveContra` 取 `Number(live.contraCount ?? 0)`；否则若有 `revision.contraindications` 取 `selected === 1` 的条数；再回落 `Number(result?.selectedCount ?? result?.score ?? 0)`。
- 展示输出：`scoreText = '${count}项'`、`label = count > 0 ? '有禁忌' : '无禁忌'`、`className = count > 0 ? 'risk-high' : 'risk-low'`；未评估时输出 `—` / `未评估` / `risk-unassessed`。

**回归判据**：`tests/unit/vte-issues-27-35-regressions.test.mjs`「#31」、`tests/unit/workbench-timeline-grouping.test.mjs:372`「问题15」。

## 条目「自动/手工」来源标识与修订重存保留 `xuanzefs`/`zidongxzsm`（2026-11-26，`e007382`）

**场景**：`src/views/workbench/evaluation/ScoreItems.vue`（条目区）与同目录 `draft-form.mjs`（评估载荷与读回核对）。已勾选条目（`xuanzebz=1`）按 `vte_huanzhepgxm.xuanzefs`（2=自动、1=手工）显示「自动/手工」小标识，悬浮显示 `zidongxzsm`（自动选择说明）；未勾选条目不显示。

**错误做法**：

- 按 2026-11-17「条目区不需要人工/自动标识」把标识删掉。那条口径针对的是按「有没有作答」判定的旧徽标；HEAD 的标识按「勾选 + 选择方式」判定，只对未勾选条目成立。
- 修订重存时把没有本次来源的条目一律写成手工（1）且原因为空，上一版的「自动 + 原因」被冲掉；新智能建议没有原修订行，也必须存成自动。
- 用读回行的 `itemId` 找原条目。它是每次落库的随机行主键（`huanzhepgxmid`），与载荷 `pingFenXmId`（模板条目主键）不是同一标识，重存后必然对不上。

**正确做法**：

- 标识：`isChecked(item)` 为真才渲染 `vte-score-item-source`（`data-testid=score-item-source`、`data-source=automatic|manual`）；来源取 `answerSources[item_id]`，自动的标题取 `automaticReasons[item_id]`（缺省「自动评分」），手工为「手工评分」。
- 载荷逐条目判定：`unchanged = (raw.templateItemId || raw.itemId) === item.item_id && raw.xuanzebz === answered.xuanzebz`（`raw` 取自 `editor.rawAnswers`）；`preserveRaw = unchanged && !source`。选择方式：本次自动 → 2；`preserveRaw` → 沿用 `raw.selectionMode`；否则 1。自动原因：本次自动依次取 `editor.automaticReasons[item_id]`、`unchanged` 且原为自动时的 `raw.autoReason`、兜底「qc-ai 智能评估建议」；`preserveRaw` 原样带 `raw.autoReason`；其余 `null`。
- 勾选和取消都由条目组件向宿主发 `answer-source-change`，宿主记为人工。取消时不能回落到旧的「自动」，否则「否」会被当成智能建议保存。
- 读回核对 `inspectItems` 按 `templateItemId`（`pingfenxmid`）比对；选择方式只在前端显式给出时核对，`null` 由服务端推导（选中手工/未选中自动）。

**回归判据**：`tests/unit/assessment-suggest-wiring.test.mjs`——已勾选条目渲染「自动 2分」、未勾选条目无「自动/手工」字样；人工勾选与取消都发出 `answer-source-change`，取消后页面不留来源标识。

**二审补丁：数值型条目也要同步来源（同日 `b344e7f`，review fixes）**

- **场景**：PESI 年龄这类数值型条目和选项型条目不是同一段代码。输入框 `onNumericInput`、`toggle` 的数值分支、单选组互斥时清掉的数值型兄弟项，是三处独立的发射点；上文的「勾选和取消」只写了选项型条目。
- **错误做法**：只给选项型条目发 `answer-source-change`。数值项被自动规则填过（来源自动、原因「按患者年龄…」）之后，医生改数或清数，来源仍停在自动，重存时落成自动并带着旧原因。
- **正确做法**：三处都发 `answer-source-change`（`{ itemId, selected }`），宿主 `handleManualAnswerSource`（`AssessmentTabs.vue`）不分勾选还是取消一律记 `manual` 并删掉原因；互斥连带的兄弟项发 `selected: false`。以后改条目级事件或来源判定，按「选项型、数值型、互斥连带」三条路径逐条过，别只测勾选框。

证据等级：HEAD 代码复核＋提交标题，无 transcript；修复前代码未比对，「错误做法」按标题 restore 与 HEAD 发射点反推。未检索到数值型来源同步的专项用例（`tests/unit` 搜 `onNumericInput`、`numeric.*manual` 无命中），测试执行与 152 门户验收未复核。

## 时间线节点卡分组演进与卡内评估单固定顺序（2026-11-26 `affe4ed` → `bac738a` → `08b4577` → `6956a0a` → 2026-11-27 `3e6f951`）

**场景**：`src/views/workbench/node-group.mjs` 的 `buildTimelineGroups(orderedRevisions, moduleResultsOf)` 决定左侧时间线出几张节点卡及卡内每张评估单的展示顺序；`src/views/workbench/AssessmentTimeline.vue` 的 `selectGroup` / `isSelectedGroup` 决定点选与高亮。在已有时机下再点「新增」、调整多量表展示顺序、改节点删除范围或时间线 E2E 判据时用到。

**错误做法**：

- 只按评估时机分组（2026-11-18 的「同一时机必须合成一张节点卡」）。同时机再次新增的同量表记录被并进旧卡，新记录在时间线上看不到；两张卡的 `data-assessment-ids` 混在一起，删节点会连带作废另一条链。
- 选中态只比 `group.timingId === selectedTiming`。同时机两张卡一起高亮，点哪张都一样。
- `affe4ed` 首版按**量表码**（`scaleCode || moduleCode`）判重叠，且按**新→旧**遍历。同日测试反馈 #10/#12 打回（`bac738a`）：①Caprini 与 Padua 量表码不同，被判成不重叠并进同一张卡——两者同属 VTE 评估、互斥，各评一次应是两张卡；②最新的新记录先建卡，旧记录再按「不重叠就并入」归组，旧卡里大类不同的出血/Wells/PESI/禁忌全被新卡吸走，旧卡只剩被重叠的那一项。
- 用原始量表码精确查 `CATEGORY_BY_SCALE`（只登记连字符写法、区分大小写）。同一条量表换成下划线或别的大小写就查不到大类（`08b4577` 修）。
- 卡内 `group.rows` 直接按接口 `moduleResults` 返回顺序渲染 → 补录或重存某个量表后，同一节点卡里各评估单的上下顺序会来回跳动（`3e6f951` 修）。
- E2E 仍按「同一评估时机只渲染一张节点卡」判绿（见下）。

**正确做法**：

- **分组规则（HEAD，`node-group.mjs:102-191`）**：自 `6956a0a` 引入同一次时机评估共用 `targetAssessmentId`（同一 `assessmentId` 承载该次评估的全部模块）后，`buildTimelineGroups` 已收敛为**仅按修订链根 `rootId`（沿 `previousAssessmentId` 追溯）或同 `assessmentId` 归同卡**（`byRoot` / `byAssessmentId`，146–161 行），**不再**跨不同 `assessmentId` 按「同评估时机大类不重叠」并入旧卡（注意文件头注释 97–99 行仍残留旧的大类并卡说明，以实际代码为准）。由此：同一评估会话共用同一 `assessmentId` 的多张量表自然同卡；带 `previousAssessmentId` 的修订归旧卡；显式点击「+ 新增」生成的无父新 `assessmentId` 各自独立成卡。卡键 `${timingId}::${rootId || assessmentId || 序号}`；无 `timingInstanceId` 的旧记录各自成卡。
- **卡内评估单固定展示顺序（2026-11-27，`3e6f951`，`node-group.mjs:71-92, 181`）**：按 `CATEGORY_ORDER = { vte: 0, bleeding: 1, wells: 2, pesi: 3, contra: 4 }` 与 `rowCategoryRank(row)` 对 `group.rows` 升序排序（未登记大类落 `99`），确保同一节点卡内始终按固定顺序展示：**VTE → 出血评估 → Wells → PESI → 禁忌**。大类由 `CATEGORY_BY_SCALE` 写死，`resultCategoryKey` 查表前先 `trim().toUpperCase()` 并同时登记连字符与下划线写法（`HAS-BLED`/`HAS_BLED`、`WELLS-DVT`/`WELLS_DVT`、`WELLS-PE`/`WELLS_PE`）。
- **大类是前端写死的映射，不是配置**：以后新增量表或调整归类必须同步改 `CATEGORY_BY_SCALE`（连字符、下划线两种写法一起登记），否则新量表 `rowCategoryRank` 落入 `99`，在节点卡里会排在禁忌之后。
- **量表码有两种写法，按码查的写死映射都要先定口径**（`08b4577`）：页面与模板编码用连字符（`HAS-BLED`、`WELLS-PE`、`WELLS-DVT`），模块码与 qc-ai 评估目录编码用下划线（`WELLS_PE`；`src/views/workbench/evaluation/assessment-suggest.mjs` 的 `ASSESSMENT_SCALE_ALIASES` 把 `WELLS-PE`→`WELLS_PE` 后发给 qc-ai）。同一个仓里两套写法并存，改别名表、大类表、按码查的字典键时先定：调用方保证写法（逐字匹配），还是读侧规范化后匹配。
- 规范化只覆盖大类判定这一步：卡内行去重键仍取原始 `scaleCode || moduleCode`（173 行），同一张卡里前后两版的量表码写法不同会各留一行；HEAD 如此，未核到真实数据里是否会出现。
- `data-assessment-ids` 只含本卡记录（`groupAssessmentIds(group.revisions)`），「删除节点」门禁 `nodeGroupDeleteGate` 按本卡记录判断。
- 点卡片 `selectGroup` 发 `select-timing`（`group.timingId`, `head.assessmentId`）。`isSelectedGroup`：`selectedAssessmentId` 命中某张卡时只有那张卡算选中，没命中才回落 `timingId === selectedTiming`；新增草稿态（`hasNewDraft`）已有节点卡不高亮。

**回归判据**：`tests/unit/workbench-timeline-grouping.test.mjs`——「同一节点内多张评估单按固定顺序展示：VTE → 出血评估 → Wells → PESI → 禁忌」（`:109-130`，逆序输入 5 个模块断言输出顺序严格为 Caprini → 外科出血 → Wells → PESI → 禁忌）；「同一评估时机下再次新增独立记录（previousAssessmentId 为空）时，时间线各自独立成卡且互不吞并」；首条用例（同 `assessmentId` 下 Caprini + PESI）仍是 1 张卡并显示「2 张评估」；「问题12」与「问题10」分别验证旧卡不被新卡吸走及同时机 Caprini/Padua 独立记录分卡。`08b4577` 的规范化仍缺小写/下划线专项用例，改 `resultCategoryKey` 或 `CATEGORY_BY_SCALE` 前应补测。

**已知不一致**：`tests/e2e/real-shell/focused-workbench-152.cjs:1909-1914` 的 `timeline-one-card-per-timing` 仍以 `duplicateTimingCards === 0` 判 PASS，患者在该时机有独立新增记录时会误报 FAIL；上述单测文件头注释（1–5 行）仍写 11-18 的旧口径。152 E2E 见此项 FAIL，先看两张卡的 `data-assessment-ids` 是否分属两条链，别据此回退分组。`bac738a`、`08b4577` 都没动这段判据（2026-11-26 HEAD 复核仍在 1909–1914 行；两笔已于 18:31 cherry-pick 到 `release_2.15.3_250515`，按分支 reflog 标题，内容未核）；现在同一时机先后评 Caprini、Padua 也会出两张卡，比 `affe4ed` 时更容易误报。

证据等级：HEAD 代码复核＋提交标题＋回归用例文本，无 transcript；修复前代码未比对（提交对象读不了），首版（`affe4ed`）规则取自 15:32 轮读到的同一文件；「大类是写死映射」的提醒按 HEAD 代码推断。未执行测试，152 发布与真实门户验收未核。`08b4577` 的规范化（`node-group.mjs` 53–77 行）是 HEAD 复核；首版是否做过 trim/大小写处理读不到 diff，按 18:10 轮记录只登记了连字符写法；触发这次修复的真实数据形态未核。`affe4ed` 标题里的「修复模板下拉异步刷新」仍未定位到具体改动，未沉淀。

## 切量表保存后清掉同大类其它量表的本地草稿（2026-11-26，#11，`bac738a` → `08b4577` 订正清理顺序）

**场景**：`src/views/workbench/AssessmentTabs.vue` 的 `flushPendingEdits` 保存成功分支。新增时机默认选中 Caprini；医生在 Caprini 上点了几项没保存，改选 Padua（同属 VTE 评估，互斥）填完保存。

**错误做法**：保存成功后只从 `pendingScaleCodes` 里扣掉本次保存的量表。Caprini 的待保存标记和本地作答留着，页签仍显示未保存，下次保存可能被一并带上。`bac738a` 首版还把清理顺序写反（先清同大类草稿、最后才扣本次保存的量表），`08b4577` 调成先扣再清，原因见下。

**正确做法**（HEAD，`08b4577` 订正顺序；`flushPendingEdits` 成功分支约 1464–1492 行）：

1. 先扣本次保存的量表。`savedScale` 在 `await` 之前取好（`activeScaleCode`），保存并读回确认后立刻从 `pendingScaleCodes` 过滤掉，`pendingGlobal`、`pendingContra` 置 `false`。
2. 再清同大类草稿。`evaluationTypeForScale(savedScale)` 得到类型，`scalesForType(savedType)` 取同类型的其它量表码，凡在 `pendingScaleCodes` 里或有 `answersByScale`/`numericAnswersByScale` 本地作答的，逐个 `clearLocalScaleDraft(量表码)`。
3. 最后看 `pendingScaleCodes`。其它大类（出血、Wells、PESI）的未保存修改保留，仍有剩余时返回 `OTHER_SCALE_PENDING`（`saved: true`）提示切换后继续，全空才返回 `ok: true`。

只清**同类型**的；禁忌（类型 `contra`）保存不触发这个清理。互斥量表同属一个评估大类，一次评估只落其中一个，切量表是换量表、不是多存一份。

**顺序为什么不能反**：这段里向宿主（`Workbench.vue` 的 `setDraftDirty`，节点切换、新增、审核的放行都看它）发 `dirty` 的只有 `clearLocalScaleDraft` 结尾那一句，发的是当时的 `hasPendingEdits`；扣本次量表的那句赋值不发事件。先扣再清，清同大类时发出的每一次 `dirty` 就都已经不算本次量表。反序对不对，取决于草稿面板保存成功后那句 `dirty=false`（经 `handleDraftDirty(false)` 只扣 `activeScaleCode`）是否先到；常规路径下它先到，两种顺序结果相同。所以这次是去掉一处隐含依赖，反序的实际表现未复现，别当成已证根因。

**回归判据**：`tests/unit/workbench-draft-wiring.test.mjs`「问题11：新增时机默认 Caprini，未保存切换 Padua 并保存后只存 Padua 且不残留 Caprini 待保存」——只发 1 次 `assessment/draft` 且 `pingFenMbId` 是 Padua 模板，`pendingScaleCodes` 为空，`answersByScale.CAPRINI` 为 `undefined`。该用例不断言向宿主发出的 `dirty`；清理顺序写反时它照样通过。

证据等级：HEAD 代码（`AssessmentTabs.vue` 约 1464–1492、1812–1835 行；`AssessmentDraftPanel.vue` 460–490 行；`Workbench.vue` 的 `setDraftDirty`）＋用例文本。`08b4577` 的提交对象读不了 diff：首版顺序取自 18:10 轮读到的 `bac738a` 记录，反序的表现按 HEAD 事件流推断、未复现。未执行测试。

## 长条目文案换行（2026-11-26，#9，`bac738a`）

量表条目（`ScoreItems.vue` 的 `.vte-score-item-check`）与禁忌条目（`ContraindicationZone.vue` 的 `.vte-contra-check`）的 `df-checkbox` 连同 `::v-deep .df-checkbox__label` 设 `white-space: normal`，否则长于卡片宽度的条目文案会溢出。改这两处选择器的样式时别把 `normal` 改回 `nowrap`；回归在 `tests/unit/workbench-timeline-grouping.test.mjs`「问题9」（按 CSS 文本断言）。

## 同一次时机评估多量表共用记录（`targetAssessmentId`）与单模块删除（`moduleId`）（2026-11-26 #18/#21 `9c17e03` → `6956a0a`；2026-11-27 #7 返工 `3e6f951`）

**场景**：在已有评估节点内依次保存不同评估大类（如 Caprini + 出血 + 禁忌）时，需要归属同一条 `vte_huanzhepgjl`；同时未签名评估需要支持在顶栏仅删除当前单张量表/禁忌，不误删同节点其他量表，且删后不残留本地勾选与详情缓存。

**错误做法**：

- 新增保存一律不传 `targetAssessmentId` → 同一次评估里的多个量表落成多条独立 `vte_huanzhepgjl`。
- 透传 `targetAssessmentId` 后，回读核对仍拿本次空 `payload.jinJi` 去比对服务端记录上已有的 `revision.contraindications` → 非禁忌量表追加保存时回读误拒。
- 单张删除只传 `assessmentId` 不传 `moduleId` → 同节点共用记录后，删单张会把整条 `vte_huanzhepgjl` 里的全部量表一起作废。
- 单模块删除（尤其禁忌评估单）成功后只调用 `refreshWorkspace`，未清理 `AssessmentTabs` 的 `detailRevisions` 缓存与本地 `contraAnswers`/`pendingContra`/`pendingGlobal` → 服务端已删但页面禁忌勾选框仍打钩、旧详情仍残留（2026-11-27 #7 返工，`3e6f951` 修）。

**正确做法**：

- **共用评估记录**：`AssessmentTabs.vue:312` 向 `AssessmentDraftPanel` 传 `:target-assessment-id="explicitNewDraft ? '' : currentRevision?.assessmentId || ''"`，经 `AssessmentDraftPanel.vue:325,336` → `draft-form.mjs:69,120-127` → `workbench-draft.mjs:166,171` 透传给后端；只有显式点击「+ 新增」（`explicitNewDraft`）时留空以创建新评估记录。
- **回读免误拒**：`src/views/workbench/evaluation/draft-form.mjs:271-274` 在 `payload.targetAssessmentId && (!Array.isArray(payload.jinJi) || !payload.jinJi.length)` 时跳过 `inspectDecisions(revision.contraindications, payload.jinJi, 'jinJiId')`，允许保留共用记录上既有的禁忌快照。
- **单模块删除**：`AssessmentTabs.vue:817-827` 的 `activeAssessmentDeletable` 要求非新增草稿、宿主非只读、存在 `assessmentId`、未医生签名且未被后续修订通过 `previousAssessmentId` 引用；`requestDelete`（`:1275-1282`）上抛 `{ ...activeRevisionSummary, moduleId: activeModuleResult?.moduleCode || '', scaleCode: activeScaleCode || '' }` → `Workbench.vue:1251-1258` `openSingleAssessmentDelete` 传给 `AssessmentTimeline.openDeleteRecords([revision], moduleId)`（`:493-500,542-547`）→ `Workbench.vue:2781-2787` → `workbench.bff.mjs:1126-1133` `deleteNode` 可选透传 `moduleId`。
- **删后清本地状态与详情缓存（`3e6f951`）**：`Workbench.vue:2807-2815` 在删除确认有 `deleted.length` 时立即调 `tabs.clearDeletedRevisionState({ assessmentIds: deleted, moduleId: payload.moduleId || '', scaleCode: payload.scaleCode || '' })`，并在 `draftDirty && !tabs?.hasPendingEdits` 时同步 `setDraftDirty(false)`。`AssessmentTabs.vue:1283-1325` `clearDeletedRevisionState`：①先从 `detailRevisions` 剔除命中 `idSet.has(keyAssessmentId)` 且满足 `!moduleId || !keyModuleId || keyModuleId === moduleId || (scaleCode && keyScaleCode === scaleCode)` 的缓存；②整节点删除（`!moduleId`）命中当前记录时 `discardPendingEdits({ force: true })`；③单模块删除禁忌（`targetScale === 'CONTRAINDICATIONS' || activeModule === 'CONTRAINDICATIONS'`）清空 `contraAnswers = {}`、`pendingContra = false`、`pendingGlobal = false`、调 `$refs.draft?.reset?.()` 并 `$emit('dirty', hasPendingEdits)`；单模块删除其他量表调 `clearLocalScaleDraft(targetScale)` + `$refs.draft?.reset?.()`。
- **现行实现边界**：`Workbench.vue:1257` `openSingleAssessmentDelete` 与 `AssessmentTimeline.vue:493-547` 当前未把 `scaleCode` 透传进 `delete` 事件（`payload.scaleCode` 实为空串），单模块删除清理依赖 `keyModuleId === moduleId` 匹配缓存和 `scaleCode || this.activeScaleCode` 兜底；后续若允许删除弹窗期间切换页签，必须把 `scaleCode` 一并透传过 `AssessmentTimeline`。

**回归判据**：`tests/unit/workbench-unsigned-delete-perf.test.mjs:10-27`（#18）、`tests/unit/workbench-v7-issues.test.mjs:170-236`（#21）、`tests/unit/workbench-draft-wiring.test.mjs:1261-1299`（#7：单模块删除禁忌后 `contraAnswers` 为 `{}` 且 `detailRevisions` 对应键清除）。

## 同节点重存或切换量表防 `detailRevisions` 缓存串分（2026-11-27，#8，`3e6f951`）

**场景**：同一次评估节点（同一 `assessmentId`）下，同一量表重存或同大类下切换量表后重存（如 Caprini → Padua → Caprini），服务端会生成新的模块记录 ID（`moduleCode`，如 `mod-v1` → `mod-v2`）。

**错误做法**：

- `detailRevisions` 缓存键、详情加载触发键（`activeRevisionKey`）和回显触发键（`restoreKey`）只含 `assessmentId::scaleCode`，不含当前模块记录 ID（`moduleCode`）→ 同 `assessmentId` 产生新 `moduleCode` 后仍命中旧键，回显旧模块的答案和分值（缓存串分）。
- `flushPendingEdits` 保存成功分支只调 `clearLocalScaleDraft(sibling)` 清本地草稿，不清理 `detailRevisions` 中同一 `savedAssessmentId` 下本次保存量表及同大类兄弟量表的详情缓存 → 切回旧量表或刷新前仍读到脏缓存。

**正确做法**（`src/views/workbench/AssessmentTabs.vue`）：

1. 新增 `activeSummaryModuleId`（`:921-925`）：取 `resultForScale(summary.moduleResults || [], this.activeScale)?.moduleCode || ''`。
2. 缓存键与触发键全部纳入 `activeSummaryModuleId`：`activeDetailCacheKey`（`:926-930`）与 `activeRevisionKey`（`:941-943`）均为 `${assessmentId}::${activeScaleCode}::${activeSummaryModuleId}`，`restoreKey`（`:945-947`）为 `${assessmentId}::${activeScaleCode}::${activeSummaryModuleId}::${activeScaleItems.length}`；`loadActiveRevisionDetail`（`:1327-1361`）按 `activeDetailCacheKey` 读写缓存和去重。
3. 保存成功主动失效详情缓存（`flushPendingEdits`，`:1641-1664`）：取 `savedAssessmentId` 及 `invalidatedScales = new Set([savedScale, ...siblingScales])`，删除 `detailRevisions` 中所有 `keyAssessmentId === savedAssessmentId && (!keyScaleCode || invalidatedScales.has(keyScaleCode))` 的缓存项，再清同大类兄弟量表的本地草稿。

**回归判据**：`tests/unit/workbench-draft-wiring.test.mjs:1202-1259`（#8：同一 `assessmentId` 模块 ID 从 `mod-v1` 变为 `mod-v2` 时，`activeDetailCacheKey` 切到新键并重新拉取 `mod-v2` 详情，不命中 `mod-v1` 缓存）。

## 未评估量表/禁忌 0 分空项保存（`canSaveEmptyUnassessed`）与同 tick 实时门禁返工（2026-11-26，#19，`6956a0a` → `02e26fb`）

**场景**：未评估量表/禁忌在医生确认无风险项（0 分/无异常、0 项勾选）时允许直接点「保存」；特别覆盖**已有评估会话下切换到另一个未评估量表**后 0 项直接保存。

**错误做法**（`6956a0a` → 24 分钟后 `02e26fb` 返工）：

- 仅依赖 `hasPendingEdits` 放行保存按钮 → 0 项未改时按钮一直禁用，无法落库 0 分/无禁忌结论。
- 放开 `canSaveEmptyUnassessed` 后，`flushPendingEdits` 仍直接用父组件缓存的 `this.draftSaveReason`（来自 `this.draftState?.reason`）拦截提交。在已有会话下切到未评估量表并 0 项直接点保存时，`flushPendingEdits` 刚在同一 tick 调用 `ensureDraftMode()` 启动 `draft.mode = 'new'`，子组件 `AssessmentDraftPanel` 的 `availability` watcher 尚未异步回传新的 `draftState`，父组件 `this.draftSaveReason` 仍停留在旧值（如「请选择新增草稿或修订草稿」），直接报 `DRAFT_NOT_SAVEABLE` 误拦截。

**正确做法**：

- **0 项放行条件**：`AssessmentTabs.vue:802-810` `canSaveEmptyUnassessed` 满足有评估内容、非只读/未锁定、`dictionaryReady`、无 `activeRevisionSummary`（或处于新增草稿）且当前模块条目非空时为 `true`；`saveDisabled`（`:813`）放行；`requestSave()`（`:1263-1269`）在 `!hasPendingEdits && canSaveEmptyUnassessed` 时先 `markDirty(...)` 再 `$emit('save')`。
- **同 tick 实时门禁**（`02e26fb`，`AssessmentTabs.vue:1560-1570`）：在 `ensureDraftMode()` 之后校验是否可保存时，优先读子组件实时的 `draft.disabledReason`，而非父组件可能滞后一拍的 `this.draftSaveReason`：
  `const liveSaveReason = typeof draft.disabledReason === 'string' ? draft.disabledReason : this.draftSaveReason`。
- 通用教训：父组件在同一 tick 调用子组件方法改变子组件状态后，紧接着做门禁判断不得读取依赖子组件 watcher 异步 `$emit` 回传的缓存状态，必须读子组件实时 getter/属性或等待状态同步。

**回归判据**：`tests/unit/workbench-v7-issues.test.mjs:71-145`（两条 `#19` 用例，分别验新建会话 0 项保存与已有会话旧 `draftState.reason` 不误拦截）。

## 编辑态点击「+ 新增」复用三按钮脏数据确认（2026-11-26，#20，`6956a0a`）

**场景**：正在编辑已有评估记录且存在未保存修改（`draftDirty && !draftAvailability?.explicitNew`）时，点击左侧时间线「+ 新增」。

**错误做法**：`AssessmentTimeline` 点击「+ 新增」直接打开评估时机选择弹层，绕过脏数据保护，导致用户选完时机后才被拦住或丢弃未保存编辑。

**正确做法**：`AssessmentTimeline.vue:279,385-391` 新增 `dirtyGuard` prop，为 `true` 时点击「+ 新增」不直接弹窗而是 `$emit('request-create')`；`Workbench.vue:21,1283-1294` 收到后在 `draftDirty && !explicitNew` 时设 `pendingTimingSelection = '__CREATE__'` 复用三按钮脏数据确认框（继续编辑 / 放弃修改并切换 / 保存并切换）；确认放弃（`confirmTimingSwitch`:1491-1494）或保存成功后（`confirmTimingSwitchWithSave`:1506-1509）再调 `$refs.assessmentTimeline?.openCreateDialog?.()` 正式打开新增时机弹层。

**回归判据**：`tests/unit/workbench-v7-issues.test.mjs:147-168`。

## 工作台只读加载与保存后刷新复用静态字典（2026-11-26，#16/#17，`9c17e03`）

`src/adapters/workbench.bff.mjs` 的 `readWorkbench(context, { reuseDictionaries })` 首次加载全量并发请求 6 个只读资源（`assessment/timeline`、`event/tasks` 与 4 项静态字典 `config/scale-item/items`、`config/contra/items`、`config/prevention/items`、`config/timing/items`）；保存/删除后的工作台刷新传入已有 `reuseDictionaries` 跳过 4 项静态字典请求，仅重读 `assessment/timeline` 与 `event/tasks`。改工作台刷新路径时别退化成每次保存都重拉 4 份全量字典；若改了配置需要强刷字典，显式不传 `reuseDictionaries`。回归：`tests/unit/workbench-unsigned-delete-perf.test.mjs:29-75`。

## 多量表并行编辑部分保存后刷新时间轴且保留其余草稿（2026-11-27，`48c74b0`）

**场景**：多量表并行修改（例如同时勾选出血评估 IMPROVE 与 Wells-DVT，或新增草稿首次保存其中一个大类），点击保存/审核/签名时 `flushTabsPending()` 保存当前量表后，因其余大类仍有未保存修改而返回 `{ ok: false, saved: true, code: 'OTHER_SCALE_PENDING' }`。

**错误做法**：① `handleAssessmentSave` / `handleReview` / `handleSign` 在 `!flushed.ok` 分支直接提示返回、跳过 `refreshWorkspace`——因当前量表已被从 `pendingScaleCodes` 扣减（`liveScaleResults` 不再覆盖），而权威时间轴未刷新出新保存模块，顶部该页签会从已算分值立刻退回「未评」，左侧时间轴也不显示新模块；② 只补 `refreshWorkspace` 却不保护 `AssessmentTabs.vue` 的 `currentRevision` watcher——新增草稿首次保存切到新建 `assessmentId` 时，watcher 走到 `resetLocalAnswers()` 把其他量表的未保存草稿整片清空。

**正确做法**（`src/views/Workbench.vue` + `src/views/workbench/AssessmentTabs.vue`）：

1. **三处 `flushTabsPending()` 调用点统一先刷新已落库结果**：`handleAssessmentSave()`（`:1392-1398`）、`handleReview()`（`:1080-1088`）、`handleSign()`（`:1591-1600`，`!flushed.ok && flushed.saved` 分支）——只要 `flushed.saved` 为真，均先取 `savedAssessmentId = flushed.result?.data?.huanZhePgJlId || ''` 更新 `selectedNodeAssessmentId`，调用 `await refreshWorkspace(context, token, { refreshDictionaries: false })` 与 `notifyHostDocumentChanged()`，再处理 `!flushed.ok` 提示并返回（`handleAssessmentSave` 与 `handleReview` 合并在 `if (!flushed.ok)` 之前；`handleSign` 在 `flushed.ok` 时继续执行完整 `refreshWorkspace` 后进签名）。
2. **`lastSavedAssessmentId` 守卫保留其余未保存草稿**：`AssessmentTabs.vue` 新增 `lastSavedAssessmentId: ''`（`:457`），`flushPendingEdits()` 落库确认后写入（`:1653`）；`currentRevision(value, previous)` watcher（`:1240-1246`）在 `nextId && nextId === this.lastSavedAssessmentId && this.pendingScaleCodes.length > 0` 时仅清空 `lastSavedAssessmentId` 并调用 `applyRevisionDetail()` 后直接 `return`，跳过 `selectedScaleByType = {}` 与 `resetLocalAnswers()`，保留其余大类的本地编辑。

**回归判据**：`tests/unit/workbench-draft-wiring.test.mjs:2025-2138`（「多量表并行修改时保存当前量表仍刷新时间轴，顶部页签立即回显已保存分值且不丢其他量表草稿」）。

## 评估保存/删除后通知宿主刷新病历文书（2026-11-27，`3e6f951`；`48c74b0` 统一保存刷新入口）

**场景**：VTE 工作台在医生站/住院站（qiankun 或 iframe 嵌入）保存评估或删除评估单/节点后，后端会同步生成/更新/作废对应病历文书，需要通知宿主刷新文书树/列表。

**错误做法**：只在子应用内部调用 `refreshWorkspace`，不发宿主事件；或在 `OTHER_SCALE_PENDING`（`!flushed.ok && flushed.saved`）场景下漏掉刷新与通知；或只调 `window.globalEvent` 忽略 iframe 嵌入下的 `window.top.globalEvent`、未包 `try/catch` 导致跨域抛错阻断保存/删除主流程。

**正确做法**（`src/views/Workbench.vue:1360-1375`）：

- 封装 `notifyHostDocumentChanged()`，载荷 `{ bingRenZyId: this.context?.encounter?.id || '', source: 'df-web-vte' }`：
  1. 独立 `try/catch` 调用 `window?.globalEvent?.emit?.('vteDocumentChanged', payload)`；
  2. `window?.top && window.top !== window` 时再用独立 `try/catch` 调用 `window.top.globalEvent?.emit?.('vteDocumentChanged', payload)`，跨域或无事件总线静默忽略。
- **四处触发点**（`48c74b0` 统一后）：`handleReview()` 审核前落库刷新后（`:1087`）、`handleAssessmentSave()` `if (flushed.saved)` 刷新后（`:1397`，同时覆盖全保存与 `OTHER_SCALE_PENDING` 部分保存）、`handleSign()` 签名前 `!flushed.ok && flushed.saved` 刷新后（`:1599`）、以及节点/单模块删除有 `deleted.length > 0` 时（`:2835`）。

**验证边界**：截至 2026-11-27 评审，本机 `<his-workspace>/web` 同级前端仓未检出 `vteDocumentChanged` 监听端，且该通知路径暂无单测与 152 宿主联调实证，改宿主侧文书刷新时需确认事件名与载荷契约一致。

## 多量表节点模块文书/签名隔离与防 `liveScaleResults` 覆盖（2026-11-27，#16 返工，`64eb707` → `dd55f0f`）

**场景**：同一次评估节点含多个独立模块（如已签 Caprini + 未签/已签禁忌评估，`revision.moduleResults.length > 1`），`src/views/workbench/v25-model.mjs` 的 `scaleTabStates()` 生成顶部模块卡片的 `hasDocument` / `documentSignature` / `documentSignatureView`；同时 `AssessmentTabs.vue` 的 `liveScaleResults` 会为编辑中的量表或禁忌（`pendingContra` 或 `isNewDraft && positiveContraCodes.length > 0`）产出本地实时结果对象。

**错误做法（两轮返工）**：

1. **`64eb707` 前无条件回落主记录**：多模块节点下某模块（如未签禁忌评估）无自身已签回读时，直接借用 `revision.documentSignature`（如 Caprini 已签），导致未签禁忌评估卡片误显示「已签」。
2. **首轮修复（`64eb707`，16:56，#16）误用 `result`（`live || savedResult`）判定 `hasOwnDoc` 与 `effectiveDocSignature`**：本地 `live` 对象只含实时分值/勾选数，**不含** `documentId`/`documentVersionId`/`documentSignature`。在单模块修订下因 `singleModuleRevision === true` 回落 `revision.documentSignature` 掩盖了缺陷；但在多量表节点（`singleModuleRevision === false`）下，`live` 直接覆盖 `savedResult` 导致禁忌评估卡片的文书绑定与签名状态（无论 `UNSIGNED` 还是 `RECORDED`）全部消失，30 分钟后以 `dd55f0f`（17:26）返工修复。

**正确做法**（`src/views/workbench/v25-model.mjs:157,200-231`）：

1. 分值与风险等级展示继续走 `const result = live || savedResult`；**文书绑定与签名事实必须单独取自服务端已保存记录** `const docResult = savedResult || result`，不得被本地 `live` 覆盖丢失。
2. 仅单模块修订（`singleModuleRevision = !Array.isArray(revision?.moduleResults) || revision.moduleResults.length <= 1`）才允许在 `!hasOwnDoc`（`docResult` 缺 `documentId`/`documentVersionId`/`documentSignature`）时回落主记录 `revision.documentSignature` / `revision.documentId` / `revision.documentVersionId`；多模块节点下各模块只能读自身 `docResult` 的文书与签名状态。

**回归判据**：`tests/unit/workbench-v25.test.mjs:264-344`（同时覆写 `#16` 多模块节点已签 Caprini + 未签禁忌不借签，及多量表节点传入不含 `documentSignature` 的 `liveResults` 时禁忌卡片 `UNSIGNED`/`RECORDED` 均不丢失）。

**观察边界**：`src/views/workbench/AssessmentTabs.vue:1093-1106` 的 `signatureState` 仍写 `moduleResult.documentSignature || summary.documentSignature`（仅当 `moduleResult.documentSignature` 为 falsy 时会回落主记录，非本次改动点；后续改多模块操作区签名按钮锁定时需核对一致性）。

## 数值项取消勾选落库、保存清智能评估提示与同意书稳定排序（2026-11-27，`64eb707`）

- **数值型条目取消勾选/未填按 `no` 落库**（`src/views/workbench/evaluation/draft-form.mjs:49-59`、`src/views/workbench/evaluation/ScoreItems.vue:226-255`）：场景＝PESI 年龄等 `kind: 'numeric'` 条目被取消勾选或未填数值。错误做法＝提交 `daZt: 'unknown'` → 服务端将其按未决条目处理并阻塞风险分级（落成「待核实」）。正确做法＝`numericItemAnswer()` 在 `numeric === null` 时返回 `{ xuanzebz: 0, daZt: 'no', shuZhi: null }` 按未选中落库，不阻塞风险分级；注意本地算分 `computeModuleScore` 未填时仍记 `unknownCount: 1`（`tests/unit/vte-scale-save-contra-numeric.test.mjs:185-198`），且 `draft-form.mjs:47` 旧注释尚未同步更新，改动时别按旧注释改回 `'unknown'`。回归：`tests/unit/vte-scale-save-contra-numeric.test.mjs:169-175`。
- **保存成功后同步清智能评估提示条**（`src/views/workbench/AssessmentTabs.vue:1661-1673`，#20）：场景＝智能评估填充建议后点击保存。错误做法＝`flushPendingEdits()` 只清 `detailRevisions` 与同大类兄弟草稿，不动 `suggestStateByScale` → 「智能评估完成…建议尚未保存，请逐项核对」提示条在落库后继续残留。正确做法＝保存成功后按 `invalidatedScales`（`savedScale` + 同大类 `siblingScales`）删除 `this.suggestStateByScale` 对应键。
- **同意书卡片固定顺序防生成后互换**（`src/views/workbench/evaluation/consent.mjs:211-234`，#10）：场景＝服务端返回非空同意书列表或生成单份同意书后刷新。错误做法＝非空分支直接按服务端数组顺序渲染 → 生成其中一份后服务端顺序变化，界面上两张同意书卡片上下位置互换。正确做法＝`buildConsentCards()` 去重后始终按 `CONSENT_KINDS`（`['PREVENTION', 'THROMBOLYSIS']`）排序，保持预防在前、抗凝/溶栓在后。回归：`tests/unit/workbench-p13-consent.test.mjs:163-175`。
- **时间线色带铺满整列**（`src/views/workbench/AssessmentTimeline.vue:751-769`）：`.vte-timeline-list` 保留 `flex: 0 0 auto; min-height: 100%`，确保 `position: absolute; top: 0; bottom: 0` 的 `.vte-risk-band` 在列表滚动溢出或卡片较少时均铺满高度。

## 切回工作台及重激活患者时事件提醒四通道轻刷新（2026-11-27，`d0f3aaa`）

**场景**：VTE 工作台以 qiankun 微应用嵌入医生站，医生从「VTE防治管理」切到「诊断信息」新增高危诊断，或切走后重激活已缓存患者页签，再切回 VTE 工作台时右侧事件提醒列表未即时刷新。

**错误做法**：

1. 只在 `mounted()` / `loadWorkspace()` 拉取事件 → 宿主切页签常复用已挂载 DOM（`display:none` / `element.hidden` 或 `<keep-alive>`），重激活同患者走 `his-portal.mjs` 的 `pages.get(key)` 缓存复用，均不重新挂载。
2. 只挂 Vue `activated()` → 宿主不用 `<keep-alive>` 而改容器显隐或发总线 `changeActiveCaiDan` 时不触发。
3. 切回时触发整页 `refreshWorkspace()` 或缺少防抖/代际守卫 → 干扰未保存草稿、多通道同时触发造成并发重复请求，或切患者后迟到回包污染新患者事件列表。

**正确做法**（`src/core/controller.mjs:101-115`、`src/integrations/his-portal.mjs:269,301,334-339`、`src/views/Workbench.vue:908-983`）：

1. **四通道触发覆盖全部宿主切回路径**：
   - `his-portal.mjs:269,301`：复用缓存患者页签（`reused === true`）恢复可见后调 `page.controller.refreshEvents?.()`；
   - `his-portal.mjs:334-339`：监听宿主总线 `changeActiveCaiDan`，当 `String(value?.xiTongId || '') === String(app.xiTongId) && activeKey` 时调 `pages.get(activeKey)?.controller?.refreshEvents?.()`；
   - `Workbench.vue:915-929`：`IntersectionObserver` 监听 `this.$el`，仅在**不可见→可见**翻转（`_wasHidden` 由 `true` 变 `false`）时触发 `refreshEventsOnReturn()`，避免首次初始化重复请求；`beforeDestroy` 断开观察器并反注册回调；
   - `Workbench.vue:931-934`：Vue `activated()` 兜底 `<keep-alive>` 场景。
2. **控制器桥接隔离异常**：`controller.mjs:101-115` 提供 `registerEventsRefreshHandler(handler)` / `refreshEvents()`，内部 `try/catch` 避免后台刷新异常影响主工作台。
3. **局部轻刷新 + 1500ms 防抖 + 代际守卫**（`Workbench.vue:951-983`）：仅调 `bff.readEvents(context)` 局部替换 `this.workspace = { ...this.workspace, events: result.data.events }`（不碰草稿/评估/字典）；缺 `encounter.id`、`_eventsRefreshing` 在途、`readState.status === LOADING`、dev-debug 模式或距 `_lastReturnRefreshAt < 1500ms` 直接跳过（自动合并多通道同时触发）；请求前后校验 `token === this.readToken && context === this.context`，异常静默保留当前列表。

**验证边界**：截至 2026-11-27 评审，该四通道刷新链路在 `tests/unit/` 尚无专项回归单测，且未在 152 门户真机复验。

## 医生站打开/保存/删除 VTE 稳定卡 9 秒：事件同步死等与冷却失效（DFHIS-33464，2026-12-08 十段候选已出件（含 `frontend-s3-ok`、`backend-s3a-fix`、`backend-s3b1`、`backend-s3b2-fix`），门下 L2 前置把关已放行，未推送）

**场景**：巩留医共体（工单属云HIS项目，不走 YGT），现场跑 `RC_2.16.1_250514`。打开工作台、保存评估/措施、删除节点、审核、签名都稳定多等约 9 秒。以下依据工单目录 `CONTINUITY.md` 与云效调查评论转述，候选分 7 段流水线交付，进度见文末「候选与评审状态」，落地推送后须回填。

- **先排除的方向**：HIS 库与 `df-yiliaogl` 慢查（SQL 0～1ms、下游接口约 3ms），不必再往数据库查。
- **三层叠加**：①上游 qc-ai 的 E5 事件求值（`POST /api/v1/vte-qc/events/evaluate`）慢，开 `auto_refresh=true` 后 P50 约 13.5 秒；②HIS 后端 `VteWorkbenchForwardService`（`POST /lc-vte/event/tasks`，工单 CONTINUITY 记仓为 `df-bff-binglizk`，调查评论写作 `winbff-binglizk`，以仓为准未核）第 2ms 就查完既有事件，却因 `d5f2ad2`/`7aba446` 去掉了 `hasNoEventItems(existing)` 判断而每次 `syncFuture.get(9000ms)` 死等，超时后吞异常返回旧结果；冷却默认 3 秒且按同步**开始**时刻记账，E5 超过 3 秒冷却就失效；线程池 `vte-event-sync` 用 `DiscardPolicy`，满队时在途标记永久残留 `syncing=true`；③前端 `df-web-vte` 的 `readWorkbench` 用 `Promise.all` 把 `event/tasks` 与主区绑在一起，19 处 `refreshWorkspace` 写后刷新全部重拉 `event/tasks`——上面「只读加载与保存后刷新复用静态字典」一节只省了 4 份字典，没省 `event/tasks`。
- **错误做法**：看到 9 秒整就去查 SQL；只调大超时；冷却按开始时刻记账；满队静默丢弃而不清在途标记。
- **正确做法（方案口径）**：默认 `waitMs=0` 立即返回既有事件并带 `syncing=true`，显式 `waitMs>0` 且本地无事件才等待；冷却改 15 秒并按**完成**时刻记账，E5 失败或 0 规则写短退避；满队与所有早退分支都清在途标记；临床事件同步（`syncTargetedTimingsForClinicalEvent`）改独立线程池异步执行；前端主读只请求 `timeline`＋字典，事件读独立并支持 `skipSync=true`，`syncing=true` 时按 3/5/6/8 秒最多静默补拉 4 次，写后刷新不再发 `event/tasks`。
- **验证坑**：该仓全量 `compileTestJava` 被 4 个存量 aiqc 测试使用 Java 11 API 挡住，用定向 `--tests` 加 init.gradle 跑；红测用例是「5 秒内第二次请求应命中冷却」，基线 3 秒冷却下必红。

**候选与评审状态（2026-12-08 复核，未跑 shell）**：

- **仓名以 `delivery.json` 为准**：后端段 `backend-s1` 记为 `df-bff-binglizk`（不是调查评论写的 `winbff-binglizk`），前端段 `frontend-s1a` 为 `df-web-vte`。两段各出 1 份 `evidence/<rev>/delivery.json`，但工单顶层只有 `menxia-pregate-request.md`，无 `code/`、无 `delivery-comment*`，CONTINUITY 头部仍 `ready_to_build` ⇒ 候选未落地、未推送、未做页面复验。
- **后端 R1 首轮 `fix`（可复用的返工点）**：编译与既有 VTE 套件全绿仍被 k3.1-pro 打回，理由是日志没覆盖两类交错——①**草稿写入与冷却写入交错**：旧在途同步回写冷却不得覆盖更新的草稿失效（对应上面防反例「旧在途同步覆盖新草稿失效」）；②**Redis 租约部分获取失败**：Redis 异常或重启后 fail-open 降级本机并用 Lua CAS 释租约，不能让非阻塞在途治理永久失效。补齐两类用例后 R1/R2 `pass`。**正确做法**：以后改这类「冷却记账／在途标记／分布式租约」的逻辑，交付前自备这两类用例（一个交错时序、一个依赖故障），不要只交 happy path 的既有套件日志。
- **终审定点修复（`backend-s2-fix`，2026-12-08 新增段，可复用返工点）**：`backend-s2` 的 R1／R2 已 `pass`，全仓业务终审仍查出 6 处违反上面「防反例」的缺陷，按「修订计划回走 his-deliver」追加增量段（输入版本＝`backend-s2` 候选 `ea43d7c0…`，候选 `3bcd658d…`；`compileJava`＋全套 VTE 单测 exit 0，risk／R1／R2 均 `pass`、无 `fix`）。以下据该段 `delivery.json` 的 `source`／`entry`／`given`／`counterexample` 转述，未读 diff：①`triggerTargetedEventsSync` 在**非 Hystrix 线程**调用 `syncTargetedTimingsForClinicalEvent` 时抛 `IllegalStateException` 并泄漏租约／map——推断是原逻辑默认当前线程已初始化 Hystrix 上下文就直接读请求头，异常抛在 `finally` 之前；②线程池改 `AbortPolicy` 后满队抛 `RejectedExecutionException` 直接穿透、阻断待办提示，须捕获并 fail-open；③`acquiredToken` 只在真正拿到租约时赋值，清理时按它精确释放；④冷却键的就诊维度统一取 `scope.visitId`；⑤冷却毫秒 ≤0 时短路不写 Redis；⑥失效时刻 map 到上限淘汰时要同步淘汰 `cooldownInvalidationSeq`，`clearEventSyncCooldown` 不得丢当前 key 的失效序号，否则乱序保护失效或 map 无界增长。**错误做法**：补过「交错时序＋依赖故障」两类用例、双审通过，就认为冷却记账／在途标记／租约逻辑已覆盖。**正确做法**：再自备「调用方不是 Hystrix 线程」「线程池拒绝」「冷却配置为 0」「失效 map 达上限」四个边界的用例；把按 Hystrix 线程写的上下文读取代码挪到独立线程池路径时，先判 `HystrixRequestContext.isCurrentThreadInitialized()`，租约、在途标记、失效序号的清理全部放进 `finally`；终审逐条把合同防反例对到具体断言。
- **后续段进度（2026-12-08 午后复核，未跑 shell；同日 12:41 轮起已被上一条更新：`delivery.json` 增为 6 份，`backend-s3` 已无 dispatch 记录，`frontend-s3` 推进到 dispatch 8 仍在途）**：当时已出件 5 段——`backend-s2`（dispatch 5、6 `pass`，无 `fix`）、`frontend-s2`（dispatch 7、8 `pass`）；在途 2 段 `backend-s3`（dispatch 8 编码路由失败后 `resume`，留有两路 `glm-5.4` 思考样本）、`frontend-s3`（dispatch 2 同为 `resume`），均无 `delivery.json`。
- **前端 R1 `fix`（`frontend-s1b` dispatch 10，可复用的返工点）**：三项检查全绿、diff 也只在约定的 3 个测试文件内，仍被打回两处断言水分——①`readEvents` 的 `syncing` 映射用 `?? false` 兜底后再比较，响应缺字段也能过，须直接严格断言；②「主读失败保留事件读取态」只看了事件列表，没把失败后的事件读取状态与工作台状态做深度相等断言。补齐后 dispatch 13、14 `pass`（候选版本 `09826db2…`，`web-adapter-tests`／`web-lint`／`web-format` exit 0）。**正确做法**：给「保留／透传状态」类改动写测试时，断言目标字段本身并做深度相等，不用默认值兜底；终审时逐条把验收条目对到具体断言。
- **门下省 L2 前置把关已放行**（`HANDOFF_TARGET.json`：`preGateApproved=true`，回执 `msg_1572d1672b80`）：按 `L2_PRE_GATE_PLAN.md` 执行，双仓（`df-bff-binglizk`、`df-web-vte`）基于 `origin/RC_2.16.1_250514` 在隔离 worktree 切 `feature-DFHIS-33464`，各仓 squash 为 1 条提交；禁改 `df-his-api`／`df-mic-yiliaogl`／qc-ai，无 SQL 变更；推完需求分支后暂停云效回写与改派、不发钉钉，先送 L2 终审。工单顶层另见 `staging/df-web-vte`；`delivery-comment*` 未出现，CONTINUITY 头部仍 `ready_to_build`。
- `delivery.json` 的哈希键名（2026-12-08 已核）：顶层 `versions.<仓>`＝该段候选提交，各回执的 `input_versions.<仓>`＝该段输入（implement 段的输入即上一段候选，评审段的输入即本段候选）。已判明：`backend-s2` 候选＝`ea43d7c0…`（＝`backend-s2-fix` 的输入），`backend-s2-fix` 候选＝`3bcd658d…`；`backend-s1` 的 `3656fdbb…`／`212a55ea…`／`7fc087df…` 与 `frontend-s1a` 的 `114f2b1e…`／`b726497d…` 仍未逐个判归属，交付时再核。
- **前端终审定点段 `frontend-s3-final` R1 `fix`（dispatch 7，2026-12-08 晚轮，返修在途；`delivery.json` 仍 6 份、该段未出件）**：定点任务只授权「唯一精确修改」——把 `tests/unit/workbench-events-async-decouple.test.mjs` 里写后刷新的运行时资源断言改正则（`/this\.refreshWorkspace\(/g`）、切片方式与 16／1／15 及空 offenders 的计数。候选除修好这部分外，还把「写后刷新资源集合必须严格等于 `['assessment/timeline']`」的原断言改成先 `refreshed.filter((resource) => !resource.startsWith('config/'))` 再比较——所有额外的 `config/*` 请求都被忽略，属于验收条目明列的「弱化断言」；七项专项测试、962 项全量测试、lint、format、build 全绿也不能证明该放宽合理。**错误做法**：定点修复时顺手放宽原有的精确断言，或拿全量测试绿当证据。**正确做法**：任务只让改哪一处就只改哪一处，原有严格断言（集合 deepEqual）原样保留；发现它与新实现冲突时单列出来请示，不在候选里悄悄放宽。**后续（同日晚轮）**：dispatch 7 的返修未在该段继续，另起 `frontend-s3-ok` 段（`plan-frontend-s3-ok.json` / `snapshot-frontend-s3-ok.md`）——以 `frontend-s3-final` 已通过 961/962 且**保留严格 `['assessment/timeline']` 断言**的候选 `440a5dd4` 为基础，只给第 223 行「写后刷新仅发 assessment/timeline」用例的 `mountWorkbench` 传入非空 `config/scale-item/items`、`config/timing/items` 首读夹具（改测试夹具、不动断言），目标 962/962 + k3.1-pro 两轮评审。**已出件（同日晚轮复核）**：仓 `df-web-vte`，输入 `440a5dd4…`，候选 `08eeabfe…`；`web-s3-single`／`web-test-all`／`web-lint`／`web-format`／`web-build` 均 exit 0，R1／R2 `pass`（`delivery.json` 增为 7 份）。
- **后端测试定点段 `backend-s3a-fix`（2026-12-08 晚轮新增，同日晚轮后已出件：仓 `df-bff-binglizk`，implement 输入 `794d4134…`，候选 `a7c16df0…`，`bff-s3a-test` 与 `bff-vte-tests`（两次）exit 0，risk／R1／R2 `pass`；`backend-s3a` 本身 dispatch 10 仍在途；以下据 `snapshot-backend-s3a-fix.md` 转述，未读 diff）**：`backend-s3a` 是只产出 `VteWorkbenchEventSyncAsyncCooldownTest.java` 的测试段（`workbuddy/glm-5.4`，候选 `794d413`）。其 `stubEventTasks` 用 `new ResponseMessage<JsonNode>()` ＋ `setReturnData(root)` 打桩，**没设 `returnCode = 1`，且多次调用复用同一个可变信封**——而 `VteWorkbenchForwardService.attachSyncing` 只在 `returnCode == 1` 时才注入 `syncing`，结果 4 个用例全部拿到 `syncing == null`。修法：`thenAnswer(invocation -> ResponseMessage.success(root.deepCopy()))`，每次返回独立的成功信封；`awaitRelease` 捕获 `InterruptedException` 后恢复中断标志再返回空规则，避免 `shutdownNow()` 往 stderr 打未捕获 `Error` 栈。**错误做法**：给「只在成功码下才附加字段」的接口打桩时手拼响应对象、共用一个实例。**正确做法**：用成功构造器（`ResponseMessage.success(...)`）并在 `thenAnswer` 里每次 `deepCopy` 新实例；断言附加字段（如 `syncing`）的用例，先确认桩数据能走到注入分支，否则用例空转。
- **后端 `backend-s3b2-fix` 段已出件（2026-12-08 晚轮后新增）**：仓 `df-bff-binglizk`，source「L2 方案 §5 & §7.1 P1-2 & R1 chatcmpl-XU4eucMwOdycC9cIR6exk3kp」，候选 `ab343097…`，`bff-s3b2-test` 与 `bff-vte-tests`（两次）exit 0，risk／R1／R2 `pass`；回执链三次 implement，输入依次 `2f4494b2…` → `e6671231…` → `b4e7c7fe…`。**R1 `fix` 理由（2026-12-08 本轮取到：源段 `stages/backend-s3b2/dispatch/13/result.json`，k3.1-pro，检查项 `bff-s3b2-test`，回执 `chatcmpl-XU4eucMwOdycC9cIR6exk3kp` 与本段 source 同一个）**：`bff-s3b2-test` 与 `bff-vte-tests` 均 exit 0 仍被打回，三条——①**非 Hystrix 线程子用例**：未初始化 `HystrixRequestContext` 时定向任务未提交，或工作线程在调六参 E5 前抛 `IllegalStateException` 被异步链路吞掉；候选第一个 `@Test` 在 ZY-302 调用后只断言主线程耗时 <1000ms、返回提示项与 `reminderMode`，既没验证 E5 是否真的在 `clinicalEventSyncExecutor` 异步执行，也没捕获工作线程异常，而 E5 次数验证放在已初始化父 Hystrix 上下文的第二个 `@Test` 里，所以非 Hystrix 回归可以全绿。②**Hystrix 上下文透传子用例**：生产代码没向异步工作线程透传 `RequestHeaders`；测试在 `setUp` 里匿名覆写 `headers()` 无条件返回同一个 `hdrs`，工作线程又调 `service.headers()` 再 `assertSame(hdrs, headersInWorker.get())`——断言与线程、生产透传逻辑都无关，永远为真。③**文件规模**：要求只含 2 个紧凑 `@Test`、总长约 130–160 行，候选新文件 295 行（diff hunk `@@ -0,0 +1,295 @@`），接近上限两倍。**错误做法**：异步／线程池路径的测试用「主线程耗时＋返回值」代替「工作线程确实执行且无异常」的断言；用「被测对象自己返回的值」和「测试自己塞进去的同一个对象」做 `assertSame` 来证明透传。**正确做法**：异步用例要在工作线程里采集执行证据（调用计数、异常捕获）并断言，且把「未初始化上下文」与「已初始化上下文」两种前提分开各写一条；透传类断言要走真实请求头读取链路，断言工作线程读到的是生产代码传进来的值，而不是测试桩自己返回的同一个实例；测试文件行数是硬约束时按约束写，超了就精简而不是堆。diff 未读；`delivery.json` 仍 9 份。
- **后端 `backend-s3b1` 已出件，R2 曾判 `fix`（2026-12-08 后续复核）**：仓 `df-bff-binglizk`，候选 `d53cce91927e99dfb37b00ebbe9cb00d176e7159`，`bff-s3b1-test` 与全套 `bff-vte-tests` exit 0，最终 R1／R2 `pass`。返工点是 `workbenchDraft_invalidationRulesAndOutOfOrderProtection` 场景 (c)「非 MEASURES 草稿保存失败应保留冷却」只写 `thenReturn(new ResponseMessage<JsonNode>())`，没显式设 `returnCode=0`，靠构造器默认值过断言；生产代码只对 `returnCode=1` 清冷却，未设值与 0 都能变绿。补为显式 `setReturnCode(0)` 后才闭合。**正确做法**：失败／成功响应都显式设 `returnCode`，并断言依赖该码的分支效果，不让桩默认值替合同取值。该段还用闩锁保证先启动的旧同步在草稿保存后才完成，并在固定时钟不推进时验证立即重同步；`WRITE_COOLDOWN=0` 时本机冷却也不得写入。异步乱序测试必须控制完成顺序，只按真实时间等待或只验证「保存成功清冷却」会漏掉同时间戳旧任务覆盖。

## 关联

- 自动 SQL 提取建议的异步代际守卫见 `dfhis-frontend-async-loading` 的「VTE 工作台自动提取建议」节；建议落地只有答案/来源/自动原因**实际变化**才 `markDirty`（与草稿全等的回包 `changed=false` 不标脏，见同技能「VTE 配置版本冲突重试和重复智能评估」节，`6a314ff`），真实变化才是真实编辑，live 重算合理。
- 签名后临床提示文案双红线（去开发术语/逐份刷屏且不把关窗说成成功，`d577611`）与工位角色签名锁定见 `dfhis-ca-signature-chain`。
- 宿主页签保活复用背景见 `dfhis-cross-app-patient-context`。
- 本主题原应归 `dfhis-vte-system`；该技能在本机 `~/.agents/skills/dfhis-vte-system/SKILL.md` 当前只剩 `placeholder`，无法补丁，故先独立成技能。恢复原技能后应把本节并回，并在原技能留一行指针。

## 证据

- df-web-vte commit `9284b0d`（2026-11-22）：restrict liveScaleResults override to new draft or scales with pending unsaved edits。
- df-web-vte commit `062e6d3`（2026-11-24，#39）→ `5c293e9`（2026-11-25，#40，DFHIS-32963）：修复#40评估分层按模板配置展示与极高危/出血判定全链路生效。其后 HEAD 依次为 `b344e7f`（2026-11-26，`e007382` 的二审补丁）、`affe4ed`（同日，时间线同时机独立新增分卡与选中隔离）、`bac738a`（同日 17:59，测试反馈 #9–#12：分组改按评估大类与旧→新归组、切量表保存清理、长条目换行）、`08b4577`（同日 18:08，`bac738a` 的补丁）、`8f56f02`（同日 21:24，#15 `getContraDisplay` 禁忌三端统一）、`9c17e03`（同日 22:00，#16/#17/#18 单张删除与 `reuseDictionaries` 性能优化）、`6956a0a`（同日 23:31，#18/#19/#20/#21 `targetAssessmentId` 共用记录 + 0 分保存 + 编辑态新增确认 + `moduleId` 单模块删除）、`02e26fb`（同日 23:55，#19/#21 返工补修：同 tick `ensureDraftMode()` 后优先读 `draft.disabledReason` 实时门禁；`6956a0a` 与 `02e26fb` 已 cherry-pick 到 `release_2.15.3_250515` 为 `16603fd`/`c633fd8`）、`3e6f951`（2026-11-27 12:18，节点卡评估单固定顺序 `CATEGORY_ORDER` + #7 禁忌单模块删除残留清理 `clearDeletedRevisionState` + #8 `detailRevisions` 三段键含 `moduleId` 与保存清同大类缓存防串分 + `notifyHostDocumentChanged` 发射 `vteDocumentChanged` 通知文书刷新）、`48c74b0`（2026-11-27 15:50，多量表并行编辑部分保存后刷新工作台时间轴并借 `lastSavedAssessmentId` 保留其余未保存草稿）、`64eb707`（2026-11-27 16:56，同意书固定顺序 `CONSENT_KINDS` + #16 多量表禁忌签名隔离 + 时间线色带满高 + #20 保存清智能评估提示 `suggestStateByScale` + 数值项取消勾选按 `daZt: 'no'` 落库）、`d0f3aaa`（2026-11-27 17:23，切回工作台及重激活患者事件提醒四通道轻刷新 `refreshEventsOnReturn`）、`dd55f0f`（2026-11-27 17:26，#16 返工修复：多量表节点禁忌卡片签名状态改为从 `docResult = savedResult || result` 读取，防止被本地 `liveScaleResults` 覆盖消失）。
- df-web-vte commit `a0b7e45`（2026-11-24，#20）→ `062e6d3`（同日，#37/#38、#31）：评分分组单选/多选两轮返工与禁忌页签状态；同样未执行测试、未做 152 门户验收。同批的护士站签名状态口径（`d89a80f`、#23/#29/#30）与签名后临床提示精简（`d577611`，2026-11-27 16:06）在 `dfhis-ca-signature-chain`。
- 代码位置：`src/views/workbench/evaluation/scoring.mjs`（`parseBandBound`/`isBandEnabled`/`riskRuleFromBands`/`frozenRiskFromLevel`/`parseRiskBandsLegend`/`configuredBandInfo`）、`src/views/maintenance/config-forms.mjs`（`normalizeBands`）、`src/views/workbench/node-group.mjs`（`CATEGORY_BY_SCALE`/`CATEGORY_ORDER`/`rowCategoryRank`/`buildTimelineGroups`）、`src/views/workbench/AssessmentTabs.vue`（`scaleTabs`/`liveScaleResults`/`activeScoreLegend`/`activeScoreBandInfo`/`canSaveEmptyUnassessed`/`activeAssessmentDeletable`/`activeSummaryModuleId`/`activeDetailCacheKey`/`activeRevisionKey`/`restoreKey`/`lastSavedAssessmentId`/`currentRevision`/`requestSave`/`requestDelete`/`clearDeletedRevisionState`/`flushPendingEdits`/`suggestStateByScale`）、`src/views/workbench/v25-model.mjs`（`scaleTabStates`/`docResult`/`singleModuleRevision`/`isContraResult`/`getContraDisplay`）、`src/views/workbench/AssessmentTimeline.vue`（`riskDisplay`/`dirtyGuard`/`openCreateDialog`/`openDeleteRecords`/`.vte-timeline-list`/`.vte-risk-band`）、`src/views/Workbench.vue`（`openSingleAssessmentDelete`/`requestTimelineCreate`/`confirmTimingSwitch`/`confirmTimingSwitchWithSave`/`notifyHostDocumentChanged`/`refreshEventsOnReturn`/`handleAssessmentSave`/`handleReview`/`handleSign`）、`src/views/workbench/evaluation/draft-form.mjs`（`numericItemAnswer`/`targetAssessmentId` 构造与回读禁忌放行）、`src/views/workbench/evaluation/ScoreItems.vue`（`toggle` 数值项取消勾选）、`src/views/workbench/evaluation/consent.mjs`（`CONSENT_KINDS`/`buildConsentCards`）、`src/core/controller.mjs`（`registerEventsRefreshHandler`/`refreshEvents`）、`src/integrations/his-portal.mjs`（`reused`/`changeActiveCaiDan` 触发 `refreshEvents`）、`src/adapters/workbench-draft.mjs`、`src/adapters/workbench.bff.mjs`（`readWorkbench`/`deleteNode`）。
- 证据等级：降级线索（无 transcript），依据 `.git/logs/HEAD`、`.git/COMMIT_EDITMSG`、HEAD 源码复核与回归单测文本；本次评审未执行测试（无 shell）、未核对后端 `targetAssessmentId`/`moduleId` 及宿主 `vteDocumentChanged` 监听端实现，未做 152 门户验收。
