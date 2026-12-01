---
name: dfhis-huli-jilu-edit-save-chain
description: DFHIS 病区护士站护理记录单（df-web-zhuyuanhsz / hu-li-ji-lu-dan-table）单元格编辑→同步→保存→回读显示链路口径与陷阱，以及打印链拓扑（DFHIS-33248 调查中已证：handlePrint→$yewugymk.print→df-rui-lang-pdf 双路 Launcher DLL/oss 转发、YBHLJLD、查普文版本号语义、152 /apps/12 旧构建）。用于护理记录单下拉/单选/多选/评分/血压等字段改选后保存还原、editInfo.items 残留旧值、ziFuZhi1/shuZhi1 提交旧值、getEditorOptions 提前将 value/label 对象压成 label、getCellValue 显示语义、jsonValue 清理误删、空串清空后旧数值回填、后端 getProcessedHuLiJlNew 透传与打印证据边界、护理表单特殊字符（°、×）打印/留存电子档乱码等需求或排障；也覆盖 DFHIS-32963 J06 VTE 腿围字段挂点（模板驱动数值字段、单位、保存链复用、双下肢腿围差非阻断提示与阈值参数）。来源 DFHIS-DFHIS-32996（2026-11-02，项目1132 皮肤温度 value '-','+','++' ↔ label 正常/稍低/低）、DFHIS-32963 J06（2026-11-10 只读骨架设计）、DFHIS-33248（2026-11-20 打印乱码调查，未结案）。触发词：护理记录单保存还原、字符下拉改选不生效、NursingRecordTable、getEditorOptions、syncToEditedHuLiJlMapRefactored、updateSimpleValueEditInfo、handleMainJl、editInfoUpdaters、editInfo.items 旧值、optionsRight、SelectEditor、单选直出、VTE 腿围、腿围测量、双下肢腿围差、J06、VTE_腿围差提示阈值_cm、护理表单打印乱码、打印特殊字符、护理记录单打印、handlePrint、getPdfSrc、generatePDFFromChorme、YBHLJLD、查普文版本、teShuZiFu。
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

## 关联技能

- 后端回显报错（停用职工）：`dfhis-invalid-zhigong-history`
- 前端单测方法论与各仓存量失败：`dfhis-frontend-unit-test-guide`
- 护理域性能：`dfhis-luoning-morning-peak-patrol`
- 真实页面验证：患者级“护理表单”目录入口见 [UI-flow knowledge](../dfhis-ui-test-delivery/references/ui-flow-knowledge.md)；远端容器同源静态映射挂最终 dist 见 [UI execution](../dfhis-ui-test-delivery/references/ui-execution.md)。
