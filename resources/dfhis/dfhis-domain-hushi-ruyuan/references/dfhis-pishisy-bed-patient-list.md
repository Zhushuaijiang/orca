---
name: dfhis-pishisy-bed-patient-list
description: DFHIS 急诊预检分诊/护士站 df-web-pishisy「病人列表按科室病区」床位牌页的口径与缺陷模式。用于该菜单打开后一个患者都没有/列表空白、双击床位卡报"undefined未存在挂号记录"、双击打开病人报错、空床与未挂号患者提示混淆、ChuangWeiPai/openPatientTab/createCardData/EmptyBed 相关需求或排障；也用于判断"列表空"是测试病区数据现状还是前端缺陷。触发词：病人列表按科室病区、床位牌、床卡、空床双击、未存在挂号记录、挂号处理引导、预检分诊病人列表、/apps/27、df-web-pishisy、openPatientTab。来源 DFHIS-33154 第二次重开（2026-11-20）。
---

# df-web-pishisy 床位牌病人列表（按科室病区）

## 页面归属与数据源

- 入口是急诊预检分诊/护士站侧的「病人列表按科室病区」菜单，子应用 **`/apps/27` = df-web-pishisy**，不是病区医生站 `df-web-zhuyuanysz`，也不是 `/apps/12` 的 df-web-zhuyuanhsz。改前先按微前端注册与组件 import 核对，别凭"病人列表"四个字选仓。
- 页面组件 `src/components/ChuangWeiPai/index.vue`，消费 `chuangWeiPaiList` + `jiuZhenXxList`；scope 单选绑 `formValue.searchType`（`FilterForm_ysz.vue`），"按科室病区"是其中一档（值 1）。
- 列表接口与 152 环境探测口径（网关先鉴权后路由、需真实 Bearer 重放）见 `dfhis-company-environment` 的 `references/company-environment/本地152开发环境.md`「病区医生站患者列表链路」节，本文件不复制。

## 「列表一个患者都没有」先判数据现状，不要当前端缺陷

**场景**：测试方反馈打开该菜单后页面无任何患者。

- **错误做法**：直接当取数缺陷改链路——放宽筛选、改 scope 默认值、改接口入参，甚至造患者数据让页面"看起来有内容"。
- **正确做法**：先用真实菜单进页面 + 只读回读该科室对应病区的床位/在院数据，确认床确实都是空床。测试病区没有真实在院患者时，**空列表是权威结果、是数据现状**，如实写结论并附回读证据；不动取数口径。
- 同一条重开反馈里"列表空"和"双击报错"是**两个独立问题**，必须分开结论、分开举证（通用流程见 `dfhis-reopen-lessons` 第 17 条）。

## 空床双击弹「undefined未存在挂号记录」——真实缺陷与三态守卫

根因：床位牌里空床渲染成 `EmptyBed` 组件，但**双击事件仍然绑到 `openPatientTab`**。原实现只判"有没有就诊 id"一个条件：没有就诊 id 就一律走"未挂号"分支，弹 `${row.<姓名>}未存在挂号记录！请在床卡右键菜单"挂号处理"中进行挂号！`。空床行上根本没有患者，姓名取到 `undefined`，于是拼出「undefined未存在挂号记录」——测试方看到的就是"双击打开病人报错"。

- **错误做法**：把"没有就诊 id"等同于"未挂号患者"；或为了消除提示，把整个未挂号引导分支删掉/静默掉（真实未挂号患者会失去挂号入口指引）；或顺着 `openPatientTab` 往下改患者打开主链、`globalEvent` 与就诊信息接口。
- **正确做法**：在 `src/components/ChuangWeiPai/utils/funcs.js#openPatientTab` 入口加**三字段合取的空行守卫**（+3 行，字段实名以源码为准：就诊 id、门诊病人 id、患者姓名），三态分流：

  1. 三者全空（空床行 / `row` 为 null）→ **静默 return**，不弹提示、不调就诊接口；
  2. 有患者标识但无就诊 id（预检分诊来的未挂号患者）→ **保留原带姓名的"挂号处理"引导提示**，文案与时长不变；
  3. 有就诊 id → 行为完全不变（拉就诊信息 → 补来源标志 → `window.globalEvent.emit('openPatientTab', …)`）。

  守卫只加在函数入口，不动 `createCardData` 的床位状态判定，也不动双击绑定——空床照旧可双击，只是不再产生误导提示。

## 验收口径

单测：`tests/ChuangWeiPai/openPatientTabEmptyBed.test.js`（裸 node 直跑，`vm.runInNewContext` 加载剥掉 import/export 的 `funcs.js`，桩掉就诊接口与 `window.globalEvent`；顶层 `dayjs.extend` 副作用需空实现替代）。四例缺一不可：

1. 空床行（只有床号/床位标识）→ 提示数 0、接口调用数 0；
2. `row = null` → 同样静默；
3. 未挂号患者（有门诊病人 id + 姓名、就诊 id 为空）→ 仍弹 1 条，且**以患者姓名开头**，不是 `undefined`；
4. 有就诊 id → 接口调 1 次、`openPatientTab` 事件发 1 次，payload 带原就诊 id 与来源标志。

真机：本地 dist 挂真实 152 壳做 A/B/C 三场景——空床双击无任何提示、未挂号患者仍弹带姓名引导、有挂号患者正常打开患者页签。只跑单测不足以宣布"双击报错已修"，因为缺陷本体是提示文案在真实空数据下的表现。

## 关联技能

- `dfhis-reopen-lessons`：重开反馈跨入口时的归属判定与"数据现状 vs 真实缺陷"分立案（第 17 条）。
- `dfhis-company-environment`：152 环境、`/apps/27` 归属与床位牌接口探测。
- `dfhis-cross-app-patient-context`：跨子应用带患者打开页面的上下文透传（本页第 3 态之后的链路）。
- `dfhis-bingrenlb-vte-display`：床位牌 `ChuangWeiPai/utils/vteXianShi.js` 的 VTE 显示配置口径。
- `dfhis-frontend-unit-test-guide`：前端测试门禁与例外仓跑法。