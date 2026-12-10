---
name: dfhis-huli-jilu-edit-save-chain
description: DFHIS 病区护士站护理记录单（df-web-zhuyuanhsz / hu-li-ji-lu-dan-table）单元格编辑→同步→保存→回读显示链路口径与陷阱，以及打印链拓扑（DFHIS-33248 调查中已证：handlePrint→$yewugymk.print→df-rui-lang-pdf 双路 Launcher DLL/oss 转发、YBHLJLD、查普文版本号语义、152 /apps/12 旧构建）。用于护理记录单下拉/单选/多选/评分/血压等字段改选后保存还原、editInfo.items 残留旧值、ziFuZhi1/shuZhi1 提交旧值、getEditorOptions 提前将 value/label 对象压成 label、getCellValue 显示语义、jsonValue 清理误删、空串清空后旧数值回填、后端 getProcessedHuLiJlNew 透传与打印证据边界、护理表单特殊字符（°、×）打印/留存电子档乱码等需求或排障；也覆盖 DFHIS-32963 J06 VTE 腿围字段挂点（模板驱动数值字段、单位、保存链复用、双下肢腿围差非阻断提示与阈值参数）。来源 DFHIS-DFHIS-32996（2026-11-02，项目1132 皮肤温度 value '-','+','++' ↔ label 正常/稍低/低）、DFHIS-32963 J06（2026-11-10 只读骨架设计）、DFHIS-33248（2026-11-20 打印乱码调查，未结案）。触发词：护理记录单保存还原、字符下拉改选不生效、NursingRecordTable、getEditorOptions、syncToEditedHuLiJlMapRefactored、updateSimpleValueEditInfo、handleMainJl、editInfoUpdaters、editInfo.items 旧值、optionsRight、SelectEditor、单选直出、VTE 腿围、腿围测量、双下肢腿围差、J06、VTE_腿围差提示阈值_cm、护理表单打印乱码、打印特殊字符、护理记录单打印、handlePrint、getPdfSrc、generatePDFFromChorme、YBHLJLD、查普文版本、teShuZiFu、没有需要保存的数据、只填病情处理无法保存、新增或复制记录跳到已审核记录并误勾选、已审核的数据不能修改、multilineTextareaFields、saveRowEdit、addNewRow、handleCopyRow、getDisplayRowIndexByKey。
---

# 护理记录单编辑保存/显示链路

页面：`src/pages/hu-li-ji-lu-dan-table/`（NursingRecordTable.vue 约 9000 行 + index.vue 约 6000 行 + components/editInfoUpdaters.js / syncHelpers.js）。行号以 hotfix-DFHIS-32996（基线 37db5285）为准，会随基线漂移，以函数名/语义锚点定位。

## 链路总图

```
配置对象 → getEditorOptions(NursingRecordTable.vue ~:5417)：旧实现把对象映射为 opt.label || opt.value（差异配置的 value 在这里丢失）
  → SelectEditor 选值 onSelectOption(NursingRecordTable.vue ~:6509)
      value = opt.value !== undefined ? opt.value : (opt.label||'')   ← 只有收到对象才能取配置 value；收到 label 字符串则写 label
  → commitEdit('enter') 普通字段分支: newData[field] = editor.value
  → syncToEditedHuLiJlMap / Refactored(~:3125)
      单值分发(~:3300-3385)：血压/胎心音/宫缩/评分/生命体征/日期(shuJuLx===4) 特殊分支
                            + 终端 else 兜底 updateSimpleValueEditInfo   ← DFHIS-32996 前缺失
  → editInfo.items[0]（明细副本，来自 createEditInfoFromOriginal 的 originalValues.huLiJlMxList，ziFuZhi1 初始为库内旧值）
  → index.vue saveRowEdit(~:4797) → handleMainJl(~:5230)
      字符明细合并(~:5252-5256)：merged.ziFuZhi1 非空即优先于扁平新值   ← 放大断点
  → buildValueObj/buildUpdateObj → saveHuLiJl
```

回读显示：已读到的后端 `getProcessedHuLiJlNew`（df-mic-bingliku HuLiJlServiceImpl ~:1875-1877）字符字段**原样返回 ziFuZhi1**，评分(shuJuLx=10)拼 label；保存 HuLiController ~:285 做 DTO→DO 转换。这些是局部源码证据，不等于真实落库/回读或打印验收。前端 `handleMainJl`（index.vue ~:5325）明确用 `formatJsonValue(valueObj, i)` 组装保存明细的 `jsonValue`；不能根据后端局部搜索未命中写入点，就断言 jsonValue“只读不写、仅历史存量”。

## 保存链陷阱（DFHIS-DFHIS-32996 源码与合成回归证据）

1. **单值分发缺终端兜底 → 保存还原**。`syncToEditedHuLiJlMapRefactored` 单值分发只写了六类特殊分支，已 import 的 `updateSimpleValueEditInfo` 从未被调用 → `editInfo.items[0].ziFuZhi1` 保留原明细旧值 → `handleMainJl` 合并时旧值优先 → 保存报文仍为旧值。正确做法：在 `shuJuLx===4`（时间）分支后补终端 `else`，把 `$store` 里的数据项目映射（`shuJuXmIdMap`，即单值分发各特殊分支比对的同一 store 字典，含 xueYaInput/selectSingle 等常量）作为第 6 参传入 `updateSimpleValueEditInfo(currentItem, actualField, newValue, editInfo, record, shuJuXmIdMap)`；**不改 handleMainJl 的合并优先级**（修 editInfo 源头即够，改优先级会波及全字段）。
2. **updateSimpleValueEditInfo 不处理 null/undefined**。这两种清空值走不进 number/string 分支，须在调用处显式 `ziFuZhi1=null; shuZhi1=null`（对齐时间分支清空语义）。只补这两种值仍未覆盖编辑器用空串清空的入口，见第 4 条。
3. **handleJsonValueCleanup 误清刚写入的值**。editInfoUpdaters.js ~:552 该函数原为死代码（唯一调用方 updateSimpleValueEditInfo 未接线），接通即激活：item 无 `optionsRight` 配置时原逻辑判"当前值不是配置选项"→ 把刚写入的 ziFuZhi1 清成 null。正确做法：optionsRight 缺失/为空时跳过清理（无法判定≠不匹配）；有配置且确实不匹配才清。
4. **空串清空后，旧数值可经保存兜底重新回填（测试打回）**。场景：字符单选明细残留 `shuZhi1=36.5`，本次输入 `''`。错误做法：只更新 `ziFuZhi1=''`，`parseFloat` 失败时不处理数值位，或仅用 `shuZhi1` 原本为 null 的夹具证明清空成功。`buildValueObj`（index.vue ~:5193-5211）在字符位为空时取数值位，最终保存明细两字段都变成旧值 36.5。正确做法：在既有 `isSingleSelect` 字符串分支里，数字解析成功且非空白才写数值；其他情况显式 `currentItem.shuZhi1=null`。保留字符串 `'0'`/数字 0 的原语义，不修改保存合并优先级或特殊分支。分别用“有旧 jsonValue(shuZhi1 键)”和“无 jsonValue”两种残留夹具执行真实同步→`handleMainJl`→`buildValueObj`，断言最终保存明细的 `ziFuZhi1`、`shuZhi1` 均为 null。
5. **差异配置单选在选项入口丢失 value（入口已修，页面与落库待续验）**。场景：配置 `{value: '+', label: '稍低'}`，要求菜单显示“稍低”，记录和保存使用 `+`。错误做法：只查 `onSelectOption` 的对象取值和单元格直出，就断言整条链按 value 工作；原 29 例直接传入正确对象，绕过 `getEditorOptions`，而旧入口对 `editorOptions`、`optionsRight`、`options`、配置 JSON 等来源均映射 `opt.label || opt.value`，使 `SelectEditor` 实际只收到 `'稍低'`。正确做法：`getEditorOptions` 仅对**非子字段的普通 select**保留 value/label 对象；`getIntakeOutputOptions` 早返回及无模板选项时入出量子字段的备用选项仍按原 label 字符串处理，其他编辑器和原字符串选项保持原义。`initEditorValue` 用存储 value 定位对象选项、兼容旧 label/空值；`onSelectOption` 取原始选项值时用 `String(opt ?? '')`，避免数字 0 被当空值。回归须从真实 `getEditorOptions → SelectEditor.selectOption → onSelectOption → commitEdit → editInfo → handleMainJl` 贯通；子字段**备用选项**也须单独测试，普通 select 初版修复曾在此触发 1 条新增红例。2026-11-02 原代码新增入口测试 31 过/9 失败（40 例），收窄子字段边界前 40 过/1 失败（41 例）；最终保留原 29 例并新增 14 例，43/43 通过，构建和构建后同套 43/43 均通过。全量 153 过/3 失败（3 例有独立基线，仍如实记为失败）。来源：归档 `IMPLEMENTATION_VALUE_LABEL_REPORT.md`、`evidence/value-label-{red,intake-boundary-red,focused-final,postbuild-focused,full-final,build}.log`；新构建的差异配置页面、真实保存/回读/重开及打印仍需单独验收。

## 显示链口径（取证纠正）

- 归档/讨论曾把 `getCellValue` 的 ~:2770-2917 段当"select 下拉 value→label 转换"——**实际那是 checkbox 多选分支**。getCellValue 对单选(下拉)没有转换分支，最终 `formatCellDisplayValue` 默认 `String(record[field])` **直出记录中的值**；它不能证明该值等于配置 value。需求"按配置 value 显示"时，先核选项入口是否已传入 value，无须凭归档行号直接改显示链。
- SelectEditor 菜单用 `getOptionLabel` 展示 label，用 `getOptionValue` 提交/比对 value，**前提是它收到原选项对象**。旧 `getEditorOptions` 提前将对象压成 label 字符串时，这两个方法都只能拿到 label；重开按已存 value 定位选项也需从完整入口验证。
- 多选（checkbox）value→label 转换语义保留不动。
- viewComponent 的 `view()` 计算属性首行 `return null`，其后 selectSingle/radio 的 value→label 转换是**死代码**，不要据它推断显示行为。
- **显示 label 的成因须区分源码与现场记录**。旧版本 `getEditorOptions` 提前把差异配置对象压成 label，原构建的合成浏览器用例已实测选择“稍低”后单元格/明细均为“稍低”；这是当前源码缺陷的直接证据。历史记录是否原已存 label 仍需同一记录的脱敏原始响应/库内值和运行版本核对，不能用合成用例替代现场定因，也不据此迁移存量。

## 类型/字段速查

- 控件类型常量（store 的 shuJuXmIdMap 字典，单值分发各分支与 updateSimpleValueEditInfo 内均按它比对）：xueYaInput=7、superSelect=1（生命体征）、selectSingle=2、selectMutiple=3、radio=4、checkbox=5、chuRuLiang=6、datePicker=8、zongFen=9、pingFen=10、taiXinYinInput=14、gongsSuoInput=15、textarea=16。以 store 实际值为准。
- 数据类型 shuJuLx：1/2=数值（更新时清 ziFuZhi1）、3=字符、4=时间。注意 radio=4 是控件类型、shuJuLx=4 是时间，**不同维度**。
- 血压/胎心音/宫缩更新器**硬编码读真实字段名**（newData['1005']/['1041']/['1042'] 一类），测试构造必须用真实 fieldId，随意用 '1132' 之类会假红。
- 字符单选（如 1132 皮肤温度）：控件类型 selectSingle + shuJuLx=3。非数值选项 '-'/'+'/'++' 与清空应清除旧 shuZhi1；不能假定原明细数值位天然为空。数值选项仍按现有解析规则处理，并单独验证 '0'/0。

## VTE 腿围字段挂点（DFHIS-32963 J06，2026-11-10 只读设计）

场景：在护理记录单增加左/右下肢腿围，并按双下肢差值提示 VTE/DVT 风险（开发清单 CSV 第 116 行 J06，P2，与 F07 联动）。**D04「腿围归护理系统还是 VTE 新建」未裁决**，以下口径按「复用护理系统」成立；D04 若改判为新建，本设计只作字段/交互参考。

- **腿围是模板驱动的普通数值项目，不是新控件**：后端下发 `huLiDjXmList` → `columnConfig.js#generateColumnConfigFromTemplate` → `parseTemplateToColumnConfig` 自动成列；单位取项目元数据 `unit`（表头由 `nursingTableUtils.js` 拼 `名称(单位)`，单元格/编辑弹窗从 `editConfig.unit` 取）。**错误做法**：在页面里新造腿围输入控件或独立保存接口。**正确做法**：模板字段配 `shuJuLx=2`（浮点，0.1cm）、`xiangMuKjLx=11`（普通输入框）、`unit='cm'`，前端零新控件；字段 id 由后端模板分配，前端不写死。
- **保存复用既有明细链**：`commitEdit` → `syncToEditedHuLiJlMapRefactored` → `updateSimpleValueEditInfo`（数值写 `shuZhi1`、清 `ziFuZhi1`）→ `saveRowEdit` → `handleMainJl` → `buildValueObj`。上文「空串清空后旧数值经保存兜底回填」（第 4 条）对腿围同样适用，测试要断言最终保存明细两字段。
- **VTE 联动只提示不阻断**：推荐挂在 `saveRowEdit` 保存成功 `.then`（与 `$message.success('保存成功')` 同处）。仅双侧都有值且 `|左-右| ≥ 阈值` 时提示；单侧/空值/阈值非法一律 fail-empty 不提示；**不 return false、不拦截保存、不自动建评估或医嘱**。阈值必须来自参数（建议 `VTE_腿围差提示阈值_cm`，默认 3cm 需 D03 书面确认），不得硬编码。
- **设计正本**：`df-web-zhuyuanhsz` 仓 `docs/VTE_HSZ_J06_SKELETON.md`（字段挂点、保存链、最小写集、W1.1 后端依赖 7 项）。行号随基线漂移，按函数名锚定。

## 测试锚点

- `tests/unit/nursingRecordOptionPersistence.spec.js`：沿用 advanceConfigSave.spec.js 的 vm 沙箱模式——从源码逐字提取 `syncToEditedHuLiJlMapRefactored`/`handleMainJl`/`buildValueObj`/`analyzeFieldValue` 等真实方法体，依赖注入真实 editInfoUpdaters/syncHelpers 模块。原 29 例执行真实 `onSelectOption → commitEdit`，但**手动传入正确选项对象**，曾漏测入口；后续新增 14 例从配置原对象执行 `getEditorOptions`、`SelectEditor` 选值、`onSelectOption`、提交、明细及保存组装（含来源优先级、入出量子字段备用选项、重新选中和两种 0）。不要用伪造 helper、预造正确对象或字符串 grep 代替行为断言；编辑器导航和保存组装末端展示统计仍是合成上下文。
- 差异配置合成浏览器测试要挂真实父适配器，或先确认子组件发出的行更新事件被父组件消费；孤立子组件未接父事件会产生假红。失败时保留编辑器 options、实际发值、行值和明细值，按链路定位。
- `syncToEditedHuLiJlMapRefactored` 是 async 且无 return：断言从 `tableVm.editedHuLiJlMap[key]` 取 editedRow，**不要用返回值**。
- 必测矩阵：首次选择、已存值再改、空串/null/undefined 清空、字符串'0'/数值 0、字符/数值字段、明细有/无残留 shuZhi1、旧 jsonValue 两类键、有/无 optionsRight、多明细不串写、六类特殊分支和多选语义。清空既断言 editInfo，也断言最终保存明细，不能只看单元格已空。
- 返工证据：2026-11-02 实施会话 `e76f337e-d301-48cd-a5e8-79fedd78b8c9`，首轮 15 例通过后被独立测试打回；扩为 29 例时 27 过/2 失败（两例均报 Expected null / Received 36.5），仅给更新器补清数值位的 2 行后 29 全过，原测试与断言逐字节未改。来源为归档 `IMPLEMENTATION_FIX_REPORT.md` 与 `evidence/unit-test-fix-before-29.log`、`evidence/unit-test-fix-after-29.log`。

## 证据与汇报边界

- 场景：源码方法在合成上下文执行、请求明细断言和构建通过。错误做法：据此宣称新构建的真实页面、网络保存、落库或回读/重开已通过。正确做法：报告“真实方法的前端报文组装回归 43/43、构建通过”，注明导航与保存组装尾端展示统计有测试替身；同值配置（value=label）在旧提交下的真实保存、独立回读和重开成功，不能覆盖 value≠label 配置或新构建。差异配置旧构建的合成浏览器红例证明前端入口缺陷；新构建仍须持产物指纹另验页面、真实保存与回读。
- 场景：后端字符读取路径原样返回。错误做法：推导所有打印/导出模板都无需 value/label 映射。正确做法：分别核对模板数据源、格式化与实际输出；本次打印/导出未验证，原先笼统通过结论已撤回。

## 一般护理记录单打印乱码的四点取证

一般护理记录单（`prtServerName=YBHLJLD`）的病情记录在打印预览或留存 PDF 中出现 `°`、`×` 等字符乱码时，常见误判是拿不同记录的编辑页和打印页比对，或从照片和 OCR 转写反推字符集。

1. 从 `handlePrint` → `$yewugymk.print` → `df-rui-lang-pdf#getPdfSrc` 确认实际分支。查普文壳内走 `generatePDFFromChorme` → WebView2 → Launcher DLL `ReportPrintAndPreview`，取桥接入参 `dataSourceJson`。浏览器走 `generatePDFFormApi`，取实际 `ruiLang/generatePDF` 请求的 `reportData`。客户端标题版本、HIS 前端构建和报表引擎版本分别核对。
2. 用含 `30°，×≥℃，末尾` 的授权测试记录，对齐四处的同一正文。依次比对 `saveHuLiJl` 请求、`df_bingli.hl_hulijl.bingqingjlnr` 库内字节、打印实际使用的 `getProcessedHuLiJl` 响应、实际生成分支的入参。按 `hulijlid` 只读取 `encode(convert_to(bingqingjlnr,'UTF8'),'hex')`。先解码 JSON 再比较正文。度数符号即便用 Unicode 转义表示，解码后的 UTF-8 仍是 `c2b0`。首次差异所在的环节优先排查。
3. 现场取同一条异常记录的库内字节、编辑回显和原 PDF，再用当前版本新录同样的特殊字符重打。库内已坏时先查写入来源。现场生成入参干净而新生成 PDF 已乱码时，再对比模板字体、字体嵌入和引擎版本。`PrintAndPreview.cs` 此处仅在 `qianRuZt == 1` 时显式设置 `FontEmbedding`，实际嵌入与字符映射以 PDF 原件和同入参对照为准。

DFHIS-33248 的 152 浏览器样例四点正文一致，证据见工单归档 `CONTINUITY.md`、`e2e/traffic.log`、`e2e/print_data_resp.json` 和 `e2e/pdf_req.json`。`e2e/pdf_resp.raw` 返回转换错误，结论限于生成入参。现场历史记录字节、壳内 PDF 产物及字体假设均待实证。

## 历史病历日期排序与分页完整性（DFHIS-33293）

历史病历弹窗位于 `src/pages/hu-li-ji-lu-dan/dialog/liShiBingLi.vue` 与 `src/pages/hu-li-ji-lu-dan-table/dialog/liShiBingLi.vue`，两处均须同步。默认最新测量时间置顶可用 DfTable 的 `:default-sort="{ prop: 'ceLiangSj', order: 'descending' }"`，列加 `sortable` 即可支持自定义升降序，不需新增组件库。

- **先核分页，再谈默认排序**：后端 `HuLiJlDslRepositoryImpl#getHuLiJlByConditions` 固定按 ceLiangSj 升序，默认 `pageSize=999`。只给第一页加 `default-sort`，在总数超过 999 时仍会把真正最新记录留在未加载页面。审查时读取真实响应 `totalRows/pageCount`，不得只看“前端已降序”。
- 若 `totalRows` 大于首页行数，沿用同一查询参数取齐后续页，合并后再交给表格排序；不必为单一弹窗改变后端共享升序或新增 API 契约。验证须断言所有唯一 pageIndex 到齐、合并行数等于 totalRows，再做默认降序/升序/恢复降序。
- 来源与证据：DFHIS-33293 当前代码、152 真实 API 和最终 dist。实测 3811 条分 4 页，初版仅 999 条且最新只到 2025-09；取齐后 2026-11-20 的全局最新记录置顶。真实组件红绿测试见该单 `tests/unit/liShiBingLiSorting.spec.js`，运行证据见其 `evidence/ui/result.json`。
- 截图只截表格并按非时间列遮蔽；弹窗区域截图可能把底层其他患者警示弹窗一起拍入，不能据此认定已脱敏。

## 「没有需要保存的数据」与新增/复制后跳到已审核记录（DFHIS-33433，已交付、页面待验）

来源：DFHIS-33433（2026-12-04，广丰区人民医院，现场版本 df-web-zhuyuanhsz 15.3 线的 SP20 分支）。下述行号为 SP20 基线 `5d499e9bf`，会漂移，按函数名定位。三条根因都有修复前红测证据（真实 SFC/JS 方法提取后在 Node vm 沙箱执行）。

**交付状态（2026-12-04 回填）**：`df-web-zhuyuanhsz` 分支 `feature-DFHIS-33433`，提交 `718bf1d646ebc4a340dad219ceda058e829f56f2`（基于 `release_2.15.3_SP20_261013 @ 5d499e9bf`）。his-deliver 分两段（`save-condition`、`add-row-focus`），两段都过了 risk、R1、R2。依据是工单目录 `delivery-comment.txt` 与两段 `delivery.json`；推送与云效回写回执未见、未独立回读，**页面运行态未验证**（`runtime_ui: not_verified`），不要当作已在现场生效引用。

- **最终改法**：`index.vue#saveRowEdit` 放行「主表 `bingQingJlNr` 去空白后非空（保留字符串 `'0'`）」或「有审核参数」的记录，纯空白新增行仍拦截；`analyzeFieldValue`、`handleMainJl` 把未显式声明数值类型（`shuJuLx` 为 1/2）的 12/13/16 多行文本控件归入字符串类型。`NursingRecordTable.vue#syncToEditedHuLiJlMapRefactored` 保留多行缓存清理与 displayRows 刷新后不再提前 return，继续创建、更新 editInfo（非数值型 12/13/16 写 `ziFuZhi1`、清 `shuZhi1`，清空时两者都置 null），并新增 `getDisplayRowIndexByKey(recordKey)` 按主键找主行（`subRowIndex === 0`）的显示索引。`mixins/tableColumns.js` 的 `addNewRow`、`handleCopyRow` 删除无参 `getRecordSubRowCount` 近似累加，统一按 `newRow.huLiJlId` 精确解析显示索引；300ms 延迟后二次解析，索引变了重新滚动，找不到新行就取消编辑，不拿旧索引去 `startEdit`。
- **单测**：`tests/unit/nursingRecordConditionSave.spec.js`（5 例，执行真实 `saveRowEdit`→`handleMainJl` 与多行文本同步链）与 `tests/unit/nursingRecordAddRowFocus.spec.js`（15 例，真实执行 `addNewRow` 和 `handleCopyRow`：29 个显示行定位到索引 29、不命中索引 19 的已审核记录、延迟期间新行移到索引 31 时重新定位、新行消失时取消）。连同既有 4 个护理记录单套件共 6 套件 114/114，ESLint 与生产构建通过。
- **评审返工点**（his-deliver dispatch 12 判 `fix`）：首版候选的检查全部 exit 0，但「动态多行文本保存链」「复制行延迟聚焦」两条验收关键路径是用源码文本检查代替真实行为验证的，被打回；修订后聚焦套件改为真实执行两条入口。错误做法：检查以源码文本匹配代替行为验证，exit 0 就当通过。正确做法：验收条目写明「执行真实方法链（禁止用字符串 grep 替代）」，textarea 保存链与新增、复制两条聚焦路径都真实执行。
- **兼容与边界**：`718bf1d6` 在 `release_2.15.3_SP20_261013`、`release_2.15.3_250515`、`RC_2.16.1_250514` 均可无冲突 cherry-pick（只读核验，未推送共享发版线）；无后端、数据变更。
- **发版后页面待验**（危重症护理记录单表二）：新增行只填病情处理（纯数字、中文各一次）能保存并刷新回显；多行病情展开时对末条记录点行内「新增」「复制」，滚动并聚焦到末尾新行，不再跳到前面的已审核记录并勾选。

1. **只填主表病情处理就被丢弃**。`index.vue` 的 `handleMainJl`（~5625）已放行「`huLiJlMxList` 为空但 `bingQingJlNr` 非空」的主记录，但上游 `saveRowEdit`（~4843）仍硬判 `huLiJlMxList && huLiJlMxList.length`，把这类记录先丢掉，最后落到「没有需要保存的数据」。错误做法：只看 `handleMainJl` 的放行条件就断定支持。正确做法：保存过滤链从 `saveRowEdit` 往下逐个核；仅空白字符串的行仍应提示且不发请求。后端 `HuLiJlServiceImpl.processHuLiJlNew/Update` 支持空明细主记录保存，这类问题不需要改后端。
2. **动态多行文本框列不生成 editInfo**。`NursingRecordTable.vue` 的 `syncToEditedHuLiJlMapRefactored`（~3249-3258）对 `multilineTextareaFields`（`xiangMuKjLx` 为 12/13/16 且非 `bingQingJlNr` 的动态多行文本列）提前 return，既不创建也不更新 editInfo（其后的 1137 分支因此成了死代码），`handleMainJl` 拿不到明细。按工单 CONTINUITY 的记录，这个提前 return 来自提交 `7660e3f19`（DFHIS-28583），未独立核对。同一链上 `analyzeFieldValue`（index.vue ~4895）与 `handleMainJl`（~5264）的 `isStringType` 没覆盖 `xiangMuKjLx` 12/13/16：缺 `shuJuLx` 时纯数字输入会被当成数值字段写进数值位。正确做法：多行文本列按字符串写 `ziFuZhi1`、`shuZhi1` 置 null，清空时两者都置 null。
3. **点新增或复制后跳到前面的已审核记录并勾选**。`mixins/tableColumns.js` 的 `addNewRow`（~491-516）与 `handleCopyRow`（~360-385）用无参 `getRecordSubRowCount(record)` 估算新行的显示行号，缺多行展开相关参数，结果偏小（19 条记录展开成 29 个显示行时算出 19，应为 29）；这个偏小的索引被传给 `scrollToRow` 和延迟后的 `startEdit`，`startEdit` 于是取到前面的已审核记录，先 `selectedRows = [record]` 再弹「已审核的数据不能修改」。勾选本身是既有的选中/取消审核语义，不是根因。正确做法：按 `newRow.huLiJlId` 从表格实例精确解析主行显示索引（`getDisplayRowIndexByKey`），解析不到就不触发 `startEdit`，延迟后索引变了要重新滚动聚焦。红测要用「多条已审核记录 + 多行展开」的夹具，行数少时两种算法结果相同，测不出来。

## 已审核/已CA签名禁删、取消审核三级权限、顶部删除按钮权限（DFHIS-33448，双仓已推送；152 实测返工 3 项已追加提交并入 16.1 RC 线，云效未回写）

**场景**：新版护理记录单（`df-web-zhuyuanhsz` 的 `hu-li-ji-lu-dan-table/index.vue`、`mixins/tableColumns.js`、`NursingRecordTable.vue`；后端 `df-mic-bingliku` 的 `HuLiJlServiceImpl`），广丰区人民医院 SP20 线（`release_2.15.3_SP20_261013`）。护士全选后点顶部删除误删整单，已审核记录可被任何人撤销审核。前序单 DFHIS-33447 流水线在途时，产品正式建单 DFHIS-33448（来源 ORIGIN-11870）补了 3 项修改要求：顶部删除做成按钮权限（默认显示、提交之后不显示）、已审核/已CA签名记录禁删、新增三级权限【护理病历_允许取消审核他人审核的护理记录】。

**口径**（依据工单目录 `L2_PRE_GATE_PLAN.md` 的源码锚点与门下省放行校准，评审未独立回源核对）：

- 禁删判定前后端同口径：`shenHeBz == 1`（已审核）或 `qianMingRenId` 非空（已 CA 签名；`saveHuLiJlCaQianMing` 写入签名三字段，撤销签名置 null）。后端 `batchZuoFeiHlJl` 与 `saveHuLiJl`/`saveHuLiJlNew` 的 `DTOState.Delete` 分支先回查未作废记录，命中任一条整批抛业务异常回滚，不静默部分删除；`handleCopyRow` 复制行清空审核/签名 7 个字段，避免草稿行被锁。
- 取消审核三级权限：`df_zhushuju.gy_quanxian` 幂等新增一行（`gongnengid='*'`、`quanxianjb=3`），该表直查库、不涉及参数 Redis 缓存。`df-mic-bingliku` 已依赖 `mic-gy-jichufw-api` 且 Feign 扫描已覆盖 `QuanXianGlApi`，不需要新依赖。操作人以请求头当前用户号为准（请求体里的审核人可伪造）；全部本人审核直接放行不调权限接口，涉及他人或审核人为空才调；返回非 `"1"`、调用异常、Bean 为空一律按无权限处理。
- 按钮权限「默认显示、提交之后不显示」：顶部两处删除改 `<df-permit-button :default-permit="true" permit-key="护理记录单-删除">`。未提交时 `anNiuList` 里没有该 key，按默认放行显示；管理员在「按钮权限」点提交后，主应用写 `df_zhushuju.gy_zujian`（默认 `quanXianBz=0`），按钮隐藏，直到按角色授权。行内单行删除不接按钮权限，只受禁删保护。

**错误做法**：只在按钮上加 `disabled`；拿请求体里的审核人判权限；为让按钮权限生效预插 `gy_zujian` SQL（老医院升级后会默认隐藏）；用 `!==` 比较 `shenHeBz`（实库 `hl_hulijl.shenhebz` 可为 null，`null !== 0` 为真，会把未审核行混进取消审核列表）；放行空 `huLiJlIds`（空数组会被当成整单模式，误撤全单）；沿用默认 999 分页查大单；`.catch` 里再弹通用失败提示（`df-utils/request.js` 已弹后端业务错误）；行内删草稿后不清勾选态。

**正确做法**：前端禁用加点击拦截、后端回查快速失败、权限判断失败即拒绝，三层同口径；筛选已审核用 `!item.isAdd && Number(item.shenHeBz) === 1`；显式空数组拒绝，整单模式必须带单据与患者范围；改不分页查询；权限未加载完先等待再判断，用户号为空直接按无权限。

**口径来源**：下面的 L2 方案锚点与门下省放行校准由评审转述；后端实现另有 Kimi R2 回执逐项确认，前端实现未逐条回述。评审未独立回源核对候选代码。门下省 L2 前置把关已于 2026-12-06 准予放行。

**评审返工点**（his-deliver 各段 Kimi K3.1 Pro 两轮回执，工单目录 `his-deliver/stages/<段>/dispatch/<序号>/result.json`）：

- **后端 R1 判 `fix`：生产逻辑无偏差，输在必需用例缺失**。`backend-unit` 已 exit 0，但验收点名的完整正反例矩阵缺两类：普通记录与单独 CA 签名记录混删须整批拒绝、`saveHuLiJlNew` 对 null/空白/重复 ID 的清洗去重。补齐后 R1/R2 `pass`。R2 回执确认的后端实现：`batchZuoFeiHlJl` 查库前先拒 null/空/纯空白 ID，带范围条件做不分页查询，任何作废之前整批校验已审核与已 CA 签名；两个保存入口只有 `Delete` 分支回查拦截，纯 `Update` 不触发守卫；`shenHe` 显式空数组拒绝、整单必须带范围，请求头操作人优先于请求体，本人撤审不发权限 RPC，他人或空审核人仅在权限接口 trim 后返回 `"1"` 时放行；两个方法带 `@Transactional(rollbackFor = Exception.class)`。风险用例：请求头是 U2、请求体 `shenHeRen` 伪造成原审核人 U1、U2 无三级权限，须整批拒绝且不调用 `saveAll`，只有请求头用户号为空白才回退请求体。验收写了完整矩阵而只交付其中一部分，同样算未满足（通用写法见 `his-deliver`「评审返工的两类高频写法」）。
- **frontend-page R1 判 `fix`：草稿删除没按身份收敛**。错误做法：对 `isAdd` 行无条件放行、按共享的空 `huLiJlId` 归并，跨页残留的草稿会被一并删掉。正确做法：先校验草稿属于当前页，再按目标草稿身份本地删除；纯草稿不调 `batchZuoFeiHlJl`，混合删除只在后端成功后删草稿、清选态，失败不提前删草稿、不重复弹窗。
- **末页删空回退（frontend-table `risk` 回执）**：末页删掉该页唯一一条已保存记录后，`getTableData` 可能返回空 list 而 `totalRows > 0`。回退上一页的递归调用必须 `return await this.getTableData(1)` 早返回，否则旧调用会继续置空数据源或插空行，盖掉递归结果；仅整单确实无数据时才清空并复位到第 1 页。**实测纠正（2026-12-07，用例 #7）**：后端 `HuLiJlServiceImpl.getProcessedHuLiJlNew` 末页为空时直接返回 `null`，不是「空 list 且 `totalRows > 0`」；按回执假设写的 `res && Number(res.totalRows) > 0` 判断走不进回退分支，页面直接清空并停在第 1 页空白。见本节末「实测返工」。
- **门下校准两点**：`editedHuLiJlMap` 是普通对象不是 `Map`，删草稿后要同步 `delete this.editedHuLiJlMap[id]`（兼容 `Map.delete`），否则留脏键；删后重排 `performanceTable.dataList` 的 `rowIndex` 并调 `$forceUpdate()`。
- **前端查三级权限用现成接口**：`src/apis/gy-jichufw/index.js` 里注释为「判断有无三级权限（数据库中不存在时自动创建，并返回“0”）」的函数，入参 `dangQianYhId/yongHuId/quanXianId`，权限名传【护理病历_允许取消审核他人审核的护理记录】。用户号为空直接按无权限、不发请求；返回 `'1'` 或 `1` 才算有权限，其余（含 `'0'`、调用异常）一律 false。源码注释称不存在时会自动创建记录，未回源核对。
- **既有单测是硬约束**：`tests/unit/nursingRecordSelection.spec.js`（DFHIS-32997，8 条）用 `vm.runInNewContext` 把 `index.vue` 的 `handleBatchDelete`、`shenHeReq` 单独抽出来执行，上下文只注入 `selection/userInfo/isEditingTip/huLiDjId/bingRenZyId/jiuZhenId/getChuLiQuanXian/$confirm/$message/$emit/getTableData` 等，不传 `tableData`、`clearTableSelection`、`editedHuLiJlMap`、`$refs`。错误做法：在这两个方法里调用模块级辅助函数，或直接访问未注入的实例成员（未注入的标识符在新上下文里不存在，直接抛错）；为了让旧用例变绿去改旧用例。正确做法：判断逻辑内联，`typeof this.clearTableSelection === 'function'`、`Array.isArray(this.tableData)` 等逐项守卫；新用例另起 `nursingRecordPageGuard.spec.js`、`nursingRecordTableGuard.spec.js`，并保持旧文件 8/8。

**返工点：双审全过之后，全仓终审仍兜出 3 项（与本节门下校准点是同一处）**：

- ①`editedHuLiJlMap` 是普通对象，候选却当 Map 无条件调 `.delete()`，会抛 `TypeError`、草稿键残留并中断后续清理——须按类型分支（Map 用 `.delete(key)`，普通对象用 `delete obj[key]`），只删目标草稿键。②本地删草稿后 `dataList` 的 `rowIndex` 要从 1 连续重排并 `$forceUpdate()`，否则表格行号错位、重绘不触发。③注释里不得残留内部评审代号。
- **错误做法**：把「校准点已写进派发验收／已派发」当成「候选已修」。**正确做法**：终审前拿候选 diff 对每条校准点逐项核销；用真实执行 `handleBatchDelete` 的用例（纯草稿本地删、混合删后端成功）断言目标键删除、非目标键保留、`rowIndex` 重排与 `$forceUpdate` 调用；漏项就开增量段（`frontend-page-fix`）回走 `his-deliver`，不手改。

**候选与验证状态（2026-12-07 首次推送时点，回读工单 `CONTINUITY.md`；双仓已推送、云效未回写。前端其后的实测返工见下一小节）**：

- 四段全部 `stage=ready`：backend、frontend-table R1/R2 `pass`（backend 首轮 `fix` 为缺两类必需用例，补齐后过；frontend-table 首审即过）；frontend-page R1 `fix`（无 ID 跨页草稿反例）后 R1/R2 `pass`；终审兜出的 3 项由增量段 `frontend-page-fix` 闭环（head `a3669b61`，`glm-5.4` + `k3.1-pro` risk/R1/R2 `pass`，2 个套件 64 条测试通过、ESLint 退出 0）。
- 已推送并远端回读：`df-mic-bingliku` `feature-DFHIS-33448` = `4d5507d7d`（基线 `839661cc`，43/43 绿测）；`df-web-zhuyuanhsz` `feature-DFHIS-33448` = `3a9efa880`（基线 `65440defd`，Jest 3 套件 84/84、ESLint 0 error、生产构建通过）；SP20／15.3／16.1 只读 cherry-pick 均无冲突；`sql/DFHIS-33448.sql` 已过 `check_data_change.py`（退出码 0）。
- 云效评论、字段、流转均未做：按三省六部门禁，推完即暂停并唤醒中书送门下省 L2 终审，收到「准予放行」后才回写与交接。
- 真实页面未验，发版后待验：多页单在末页全选点顶部删除只删当前页；已审核/已 CA 签名行的顶部与行内删除置灰且点击被拦；无三级权限的护士不能撤销他人审核、本人审核可撤；按钮权限未提交时顶部删除默认显示。
- DFHIS-33447 已止损（零推送、零回写），不再单独交付。

**实测返工（2026-12-07，152 实测用例 #7、#8 异常＋删已保存记录清草稿，云效评论 `24821220`；前端追加提交 `e8b558b0f`，父提交 `3a9efa880`，已过门下省 L1 独立快审 `item:120`）**。双审全过、三线只读 cherry-pick 干净，真实页面仍测出 3 处前端状态边界：

- **复制已审核/CA 签名行须深拷贝并重置审核/签名态，防污染原行 `shenHeBz`**（`mixins/tableColumns.js#initCopyRowEditInfo`）：原实现先调 `ensureEdit(oldRow, '1137')`，把原行写入 `editedHuLiJlMap` 后未清理；保存时原已审核行被一并打包提交，`shenHeBz` 覆写成 `0`。正确做法：① 复制前用 `Object.prototype.hasOwnProperty.call(this.editedHuLiJlMap, oldRow.huLiJlId)` 记录 `hadOldEditState`；② 新行 `originalValues` 对 `oldRow` 执行 `cloneDeep` 并显式重置全部 7 个审核/CA 字段（`shenHeBz: 0`、`shenHeRen/shenHeRenXm/shenHeSj: null`、`qianMingRenId/qianMingRenXm/qianMingSj: null`）；③ `ensureEdit` 拷贝明细后，若 `!hadOldEditState` 则用 `this.$delete(this.editedHuLiJlMap, oldRow.huLiJlId)`（回退 `delete`）清理临时条目（注：若 `hadOldEditState === true`，存量 `handleMainJl` 重置 `shenHeBz: 0` 为既有历史口径；后续迭代可顺手为 `$delete` 补 `try/finally`）。
- **末页删空后端返 `null` 须自动回退上一页**（`mixins/tableColumns.js#getTableData`，对应后端 `HuLiJlServiceImpl.getProcessedHuLiJlNew` 空页直接 `return null`）：新增 `hasKnownTotalZero`（仅当 `res && res.totalRows !== undefined && res.totalRows !== null && Number(res.totalRows) === 0` 为真）区分显式空单与 `null`；当 `this.pageInfo.pageIndex > 1 && showLastPage !== 1 && !hasKnownTotalZero` 时递减 `pageIndex` 并早返回 `await this.getTableData(1, ...)` 拉取最新末页，整单删空二次回调因 `showLastPage === 1` 终止递归并复位第 1 页，不死循环。
- **删除已保存行不得误清未保存草稿**（`index.vue#handleBatchDelete`、`mixins/tableColumns.js` 行内删除与 `getTableData`）：两处 `batchZuoFeiHlJl` 成功回调统一改调 `getTableData(undefined, { preserveDrafts: true })`（行内删除先 `clearTableSelection()` 并 `$delete` 清理被删已保存行的 `editedHuLiJlMap` 键）。`getTableData` 清空 `editedHuLiJlMap` 前先快照当前 `row.isAdd` 草稿及其编辑态，末页回退递归时透传 `preservedDrafts` / `preservedEditedMap`，刷新后与后端返回数据合并传入 `setDataSource`，经 `$set` 恢复草稿编辑态，且存在保留草稿时不再额外 `addNewRow()`。
- **验证与去向**：`item:120` 门下省独立隔离复测通过——Jest 3 套件 89/89（新增 5 条回归用例覆盖全部 3 项边界，基于 `@babel/parser` AST 提取真实生产方法执行）、ESLint 新增行 0 error；SP20 只读 `merge-tree` 0 冲突。增量已 `cherry-pick -x` 入 `RC_2.16.1_250514`（`cac2d0a56`）；SP20 补合发版后须对 3 场景（复制已审核行保存、第 2 页删空回退、删已保存行保留未删草稿）做现场实机复验。
- **流水线卡死处置**：增量段 `frontend-live-fix` 的 `glm-5.4` 思考 663 秒（约 18 万字）没出正文而卡住，经用户明确授权后改在隔离工作树直收并追加提交。这是单次授权，不是绕开 `his-deliver` 双审的常规路径；再遇到先报卡点，由用户裁决。
- **教训**：评审回执里「可能是某种返回」的假设，交付前要拿后端真实返回和页面草稿态各做一条反例；页面未验的「已推送」不等于「已修好」。

## 关联技能

- 后端回显报错（停用职工）：`dfhis-invalid-zhigong-history`
- 前端单测方法论与各仓存量失败：`dfhis-frontend-unit-test-guide`
- 护理域性能：`dfhis-luoning-morning-peak-patrol`
- 真实页面验证：患者级“护理表单”目录入口见 [UI-flow knowledge](../dfhis-ui-test-delivery/references/ui-flow-knowledge.md)；远端容器同源静态映射挂最终 dist 见 [UI execution](../dfhis-ui-test-delivery/references/ui-execution.md)。
