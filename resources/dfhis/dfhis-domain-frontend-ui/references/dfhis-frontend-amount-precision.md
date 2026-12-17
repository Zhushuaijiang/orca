---
name: dfhis-frontend-amount-precision
description: DFHIS 前端（df-web-*）金额显示小数位口径、Number.prototype.toDecimalScalePlaces 陷阱，以及 df-dx-table 勾选金额实时汇总。当需求要求金额固定保留 1 位/2 位小数、页面金额出现 4~7 位小数、日均费用/单价/合计显示异常，或实现选中金额、勾选行金额汇总、编辑后金额不刷新、成组全选锁死、删行后选中金额残留时使用。触发词：toDecimalScalePlaces、费用公用-金额、金额精度、小数位、保留1位小数、日均费用、initDemicalPrototype、getAllJingDuSz、金额显示多位小数、选中金额、勾选金额、selectedRowsData、selectedRowKeys、成组联动全选、删行选态残留、tableData.splice 整行替换、syncSelectionWithTableData、jiFeiDanId 改 key。
---

# DFHIS 前端金额小数位

## 结论（先看这条）

`Number.prototype.toDecimalScalePlaces(a, b)` 的参数**不是小数位数**，而是「按系统精度配置格式化」：

- `a` = 设置类型：`1` 费用公用 / `2` 药品相关费用 / `3` 药房费用
- `b` = 字段类型：`shuZi1`~`shuZi5`（费用公用：1 金额、2 单价、3 数量；药品/药房：1 进价、2 批发价、3 零售价、4 数量、5 金额）

实际小数位来自后端精度配置，`formatDecimal` 会 clamp 到 **2–7 位**，缺省 4 位。所以 `(x).toDecimalScalePlaces(1, 1)` 的含义是「按费用公用-金额精度」，**不是**「保留 1 位小数」。

## 证据与加载方式（2026-11-05 实读 df-utils 精度模块）

- 调用链：`initDemicalPrototype()` → `getAllJingDuSz()` → `setDecimalConfig()` → `getPlacesByConfig(sheZhiLx, shuZiType)` → `formatDecimal(value, places)`（Decimal，ROUND_HALF_UP）。
- 主应用初始化后挂到 `Number.prototype` / `String.prototype`，并放到 `window.DFhelper.decimalScalePlaces`；子应用在扩展未加载时调用会走各自兜底。
- 152 现场实测：「费用公用-金额」精度 = 5 位，`38155.26 / 472` 经该扩展输出 `80.83742`。

## 错误做法 / 正确做法

- **错误**：需求写「保留 1 位小数」，就照抄 `x.toDecimalScalePlaces(1, 1)`。在精度 5 位的现场输出 5 位，验收直接不过。
- **正确**：要固定小数位就用 `Math.round(x * 10) / 10`（或 `Number(x.toFixed(1))`、Decimal），不依赖系统精度；只有业务口径本来就是「跟随现场精度」时才用 `toDecimalScalePlaces`。
- **照抄旧代码前先核现场精度**：出院病人列表 `pages/bing-ren-lie-biao/children/ChuYuanBrTable.vue` 的日均费用也是 `(费用总额 / 在院天数).toDecimalScalePlaces(1, 1)`，在 152 同样会出 5 位。需求写「类似出院列表」指的是算法口径，不等于连位数一起照抄。
- 函数名、注释里的 `(1, 1)` 都不能当小数位证据，以运行时返回值为准。

## 交付验证

- 单测覆盖「扩展返回 5 位时仍输出 1 位」：mock `Number.prototype.toDecimalScalePlaces` 返回 `Math.round(v*1e5)/1e5`，断言固定 1 位（DFHIS-33033 `tests/unit/riJunFeiYong.spec.js` 即此写法）。
- 页面逐行核对小数位，并给一个手算样例（如 `38155.26 / 472 = 80.8`）。
- 若同仓其他金额列仍用 `toDecimalScalePlaces`，不要顺手全改；先确认该列业务口径是否要求跟随系统精度。

## 勾选金额实时汇总：响应式选行、逐行舍入与选态清理（DFHIS-33573）

### 场景

`df-dx-table` 使用 `key-expr` 和 `selection-changed`，页面要按勾选行实时显示「选中金额」；已勾选的未保存行还会原地编辑数量、结算价或折扣，另有成组联动全选和删行。手术费用录入的共享费用组件与独立页面、弹窗入口必须走同一套选态和金额口径。

### 错误做法

- 直接长期持有回调里的 `selectedRowsData` 并求和。它可能是选择发生时的行快照；后续 `tableData` 中响应式行已改价改量，选中金额仍停留在旧值。
- 只在 `selection-changed` 时按 key 对齐一次，就以为选行引用永远新鲜。药品／卫材／收费项目／费用控制保存后会用 `tableData.splice(rowIndex, 1, newEntity)` 整行替换对象，套餐确认还会改写首行 `jiFeiDanId`；前者让已持有的行引用脱离表格，后者会留下旧 key 的幽灵金额。
- 不核既有合计口径，直接用二进制浮点先求和再统一保留两位，容易与逐行金额不一致，并出现尾差、`NaN` 或 `-0.00`。
- 成组选择只要看到当前变更行就调 `selectRows` / `deselectRows` 并置同步中标志。表头全选或取消全选时，同组行可能已全部处于目标态，这次多余调用不会再产生预期回调，同步标志就会锁死后续选择。
- 删除行只改 `tableData`，不裁剪 key 选态和行选态；已删行仍留在选中金额中。清空患者时也可能把上一患者选态带到下一位。

### 正确做法

1. **按 key 对齐当前响应式行**：以 `selectedRowKeys` 为顺序和去重依据，优先从当前 `tableData` 取行对象；仅在当前表格找不到时回退到 `selectedRowsData`，兼容尚无稳定 key 的新增行。显式处理「key 与行都为空＝空选择」。计算属性依赖这些响应式行，后续编辑才能自动重算。
2. **先核合计口径再做十进制运算**：本例既有合计是「逐行结算价乘数量、ROUND_HALF_UP 保留两位，再逐行相加」，所以用 Decimal 按同顺序计算，而不是先加总再舍入。空值和非法值不得产生 `NaN`，红冲负行代数相加，最终零值统一显示 `0.00`。
3. **成组联动先算是否确有待同步行**：同组相关键全部已经处于目标选中态时，直接提交当前选择，不调用表格联动 API、不置同步中；确有未达目标态的相关键时才进入同步，并在后续真实回调里复位。不要假设表头全选给出的当前变更键一定还需要联动。
4. **所有删行与上下文切换都裁剪选态**：按删除后的 `tableData` 同时重建 `selectedList`（key）与 `mutipleSelectionList`（行，沿用仓内既有拼写），并向父组件发出更新；清空患者时同步清空选行和金额。
5. **整行替换与改 key 后主动重对齐**：所有 `tableData.splice(rowIndex, 1, newEntity)` 和套餐首行改 `jiFeiDanId` 后，都调用统一的 `syncSelectionWithTableData`。同 key 仅对象替换时，只把选中行刷新为当前响应式对象，不清表格选态；key 已消失时才重建 key／行选集，并对 `removedKeys` 调 `deselectRows`，空选集则 `clearSelection`。同步 `deselectRows` 回流 `selection-changed` 时仍须幂等。

### 验证与证据边界

- 单测不能只验证公式：要构造「回调旧副本 + tableData 新值」证明实际持有的是响应式行，并覆盖勾选、取消、表头全选、成组二次回调、未保存行改量改价、删除已勾选行、负行、非法值和清零。
- 续修必须增加「同 key `splice` 整行替换后引用已刷新、替换后继续改量改价仍联动」「套餐首行改 key 后旧 key 选态与金额清零」「显式 keys 全删空时不回退扫描旧 rows」「`deselectRows` 同步二次回调仍幂等」。再加源码接线断言，圈全 4 处整行替换、2 处删行与套餐改 key，防止只修当前入口。
- 首版 152 真实门户 A/B 只替换 `/apps/18/` 静态资源，使用合成脱敏费用数据、阻断业务写接口：基线无「选中金额」，修复包 7/7 通过，包含 750.40 勾选样例、全选 1008.40、编辑 100.00 → 250.00 → 200.00、删除归 0。该证据证明 feature 代码与本地 dist 的真实页面行为，不代表发布线或生产已经生效。
- 独立评审续修 `79ce310dce47207df08675ac45d3869a838883f7` 补的就是上述整行替换／改 key 缺口。工单记录：加固后已合入 16.1 `3344d12e0cfe2ee931de69889b09e8555f4b8dae`，16.1 单测 6/6 套件 73/73、152 实门户 8/8（含整行替换后再编辑、删行清零与窄屏大额）通过。本评审直读最终源码、测试、reflog 与工单记录，未复跑测试。
- 来源：DFHIS-33573，`df-web-shoumagl` feature 提交 `1d25c1b3616fc317b5fa20b4f6c31c0b20f03890`（首版）；仓内单测 70/70、152 A/B 结果与交付说明已归档，续修来源见上一条。

## 关联

- 床位牌/出院列表在院天数：`dfhis-jinri-chuyuan-tianshu`
- 门诊金额一致性：`dfhis-outpatient-amount-consistency`
- 前端单测写法：`dfhis-frontend-unit-test-guide`

来源：DFHIS-33033（2026-11-05，海宁皮城康复医院 病区医生站床位牌列表模式增加主任医师、日均费用）。
