---
name: dfhis-moban-saveas-audit-default
description: 病历文书「另存模版」默认审核状态参数（病历文书_另存模版默认审核状态）、医生端模板列表按审核状态过滤、模板维护页树形/表格双视图（df-web-mobanbjq）的改动口径与评审返工点。触发词：另存模版、另存模板、另存默认审核、shengHeBz 继承、getMoBanXX、cloneDeep 带审核字段、模板列表只显示已审核、getListYiShengMb、模板维护表格视图、mb-table-view、columnConfig.appInfo、provide 嵌套结构、RichEditBase 参数注册。
---

# 另存模板默认审核状态与模板维护双视图（DFHIS-33456）

> **状态（2026-12-08 评审时）**：候选阶段，**未推送、页面未验**；`df-web-mobanbjq` 段已过一轮全仓业务终审（6 处缺陷，v2 增量段已修出件），`df-web-zhuyuanysz` 段的全仓终审未见记录。
> - `df-web-zhuyuanysz` 段已出件（revision `6f18a07d…`，R1/R2 `pass`）；`df-web-mobanbjq` 段 R2 `fix` 补后重新出件（revision `be5c20b6…`，候选 `dee5496c…`），随后全仓业务终审查出 6 处缺陷，v2 增量段已修并出件（revision `5b3d2a3a…`，候选 `f7e43eeb…`，R1/R2 `pass`，见 2.3）；**2.3 的 provide 形状已于 2026-12-08 晚轮订正**（顶层 `appInfo`，不是 `columnConfig.appInfo`）。推送与页面实测状态晚轮未复核。
> - 标「合同取证」的内容读自工单 `PRD_AND_CODE_ANALYSIS.md`，**未回源核对源码**；标「评审回执」的内容读自 `his-deliver` 各段 `result.json` / `delivery.json`。

## 1. 场景

- 来源：DFHIS-33456（ORIGIN-11750）。两部分：①参数【病历文书_另存模版默认审核状态】控制医生站「另存模版」存出的模板是否带审核状态；②模板维护页在树形之外增加表格视图。
- 涉及仓：`df-web-zhuyuanysz`（另存模版、模板列表）、`df-web-mobanbjq`（模板维护）。

## 2. 缺陷模式与口径

### 2.1 另存模版继承审核字段（合同取证）

- **现象**：另存模版入口 `lingCunMoBan.getMoBanXX()` 用 `cloneDeep` 复制当前模板，把源模板的 `shengHeBz` / `shengHeRen` / `shengHeSj` 一并带到新模板 → 新存的模板直接是「已审核」。
- **连带面**：医生端模板列表 `getListYiShengMb` 是 `getListYiShengMbV2ByConditions` 的全仓唯一调用方，且**未按 `shengHeBz` 过滤**——只改另存、不收列表，未审核模板照样对医生可见。
- **口径**：参数值 `'1'`＝保持原行为（另存即已审核）；`'0'`＝另存为未审核（`shengHeBz=0`，清空审核人、审核时间）；个人模板、科室模板两个列表都只列 `shengHeBz===1`。

### 2.2 实现要点（评审回执，`df-web-zhuyuanysz` 段 R1/R2 `pass`）

- 参数注册在 `RichEditBase`，声明位置紧跟「另存模版清空签名」那个参数之后，`defaultValue: '1'`（评审回执专门核对了该键拼写）。
- **审核字段的赋值必须放在 `cloneDeep` 之后**：放在之前会被深拷贝覆盖回源模板的值。
- 参数解析要容错：`'0'`、带空白的 `' 0 '` 都解析为 0；`'1'`、空串、null、参数缺失、其他异常值一律回落为 1。
- 成功提示沿用既有文案（按场景选用），细节以候选 diff 为准。

**错误做法**：在 clone 之前改审核字段；只判严格等于 `'0'` 而不容忍空白串；把异常值当成 0（等于反转默认行为）；只改另存入口、不动模板列表。
**正确做法**：clone 之后再覆盖审核字段；解析时 trim、异常值回落默认 1；另存与列表过滤两处一起交付。

### 2.3 模板维护表格视图（评审回执，`df-web-mobanbjq` 段 R2 `fix` 补后 R1/R2 `pass`、已出件）

- 已落实（R1 回执）：默认树形；表格 8 列；筛选与分页联动；范围说明；职工姓名解析失败有回退；修改时间倒序；**请求序号**防止旧响应覆盖新响应；操作菜单复用树形逻辑，操作列点击不触发行点击；审核状态变化同步到已打开的编辑器；末页自动钳位；表格模式下 `saveOk` / `handleClose` 对空引用有保护；新 import 只在 methods/computed 中使用（受限 vm 加载约束）。
- **R2 返工点（2026-12-08 晚轮订正）**：R2 回执要求按原请求实现 `columnConfig.appInfo` 嵌套结构，返修后双审 `pass`；但随后的**全仓业务终审把这一嵌套结构本身判为缺陷 #2**——`df-dx-table` 内部 `columnConfig` 用的是**顶层 `inject: ['appInfo']`**，同仓 `moBanXz/index.vue`、`moBanLx/mixins/mblxTable.js` 的真实生产写法也是顶层。
  - **错误做法**：`provide()` 按自己顺手的嵌套返回；**或者**计划／评审回执写了个形状就照做——计划里的 `columnConfig: { appInfo }` 是错的，按它返修后双审照样 `pass`，到终审才查出；测试只跑抽出来的函数，看到 exit 0 就判通过。
  - **正确做法**：以消费方 `inject` 的声明路径＋同仓现成生产写法为准（本例 `provide()` 返回**顶层** `{ appInfo: (currentYingYongXx || {}) }`）；在 `mb-table-view` 用例里对**真实组件实例的 `provide()` 返回值**断言（用例名「provide 顶层注入 appInfo（与 moBanXz/moBanLx 生产样例一致）」），而不是只测纯函数。
- 通用教训：**provide/inject 是按路径取值的隐式契约**，结构差一层就是运行期 `undefined`，纯函数单测全绿也发现不了；评审时必须核「提供形状 ＝ 消费形状」，且**形状以消费方源码的 `inject` 为准，不以计划／评审回执的写法为准**。
- **返修后出件**（revision `be5c20b6…`）：候选 `dee5496c…`（`fix` 时版本 `3d54cf32…`，基线 `391bde9f…`）；检查 `mb-table-view`、`mb-lifecycle-regression`、`mb-shiyongfw-regression`、`mb-caiji-regression` 均 exit 0，R1/R2 `pass`。返修 diff 未读；**这一版返回的 `columnConfig.appInfo` 嵌套结构随后被全仓终审判为缺陷 #2，正确形状见上方订正与下方 v2 出件**。
- **全仓终审返修后出件（v2 增量段，2026-12-08 晚轮；revision `5b3d2a3a…`，输入 `dee5496c…`、候选 `f7e43eeb…`，dispatch 22/23 R1/R2 `pass`）**：双审通过后全仓业务终审查出 6 处缺陷，按「修订计划回走 his-deliver」追加增量段修复（实现走 `workbuddy` 路由回退出件；四项检查 exit 0，生命周期 18/18）。以下据该段 `delivery.json` 的 `source`／`expected`／`counterexample` 转述，未读 diff：
  1. **职工批量解析契约**：`/gy-jichufw/zhiGongGl/getListById` 返回 `DTO_GY_ZhiGongDa`，姓名字段是 `zhiGongXm`（按 `userId`／`username` 读会让所有修改人姓名解析失败）；按 100 条分片，**单批失败不得丢掉成功批次的姓名、失败批次的 ID 不得记入 `resolvedMissingZhiGongIds`**（记入即永久标 missing，后续刷新不再重试）。
  2. **`df-dx-table` provide 契约**：顶层 `appInfo`（见上方订正）。
  3. **`saveOk(id, data)` 必须用回参新 `moBanId` 覆盖 `formData.moBanId`**，不能展开 `...data` 保留旧作废 ID（否则后续审核同步到作废模板）；表格模式不触碰 `$refs.tree`。
  4. **视图双向切换**：切到表格重置 `tablePageIndex=1` 并拉字典与数据；切回树形要 `getTreeData()` 刷新（否则仍显示旧审核状态）。
  5. **时间解析与类型兜底**：后端返回 ISO-8601（含 `T`）字符串，不能靠把 `-` 换成 `/` 解析（得 `Invalid Date`，修改时间显示为空）；不可解析的非空字符串保留原值；模板类型字典未命中时兜底显示 `row.moBanLx`。
  6. **布局与重试**：左侧面板加视图切换后用 flex 列布局＋`flex:1; min-height:0`（不要写死 `calc(100% - 92px)`，否则底部分页被裁切）；表格列带 `width`／`minWidth`；模板类型字典请求失败要把 `tableMoBanLxLoaded` 复位允许重试；职工下拉晚于表格返回时 `mergeZhiGongNames` 要在表格模式触发 `rebuildTableRows()`。
  - **错误做法**：双审 `pass` 就当候选已闭环。**正确做法**：双审只核「验收条目＋反例」，表格视图这类新页面还要过一遍全仓终审（接口返回字段契约、组件库 `inject` 契约、回参覆盖、切换刷新、时间格式、布局裁切、失败重试）。

## 3. 关联

- 模板的**使用范围**（多院区、`mb_mobanksdz`）与模板维护搜索树展开坑见 `dfhis-template-scope.md`；本文件只管「另存默认审核状态」与「表格视图」。
