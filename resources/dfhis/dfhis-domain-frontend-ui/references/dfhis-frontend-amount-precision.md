---
name: dfhis-frontend-amount-precision
description: DFHIS 前端（df-web-*）金额显示小数位口径与 Number.prototype.toDecimalScalePlaces 陷阱。当需求要求金额固定保留 1 位/2 位小数、页面金额出现 4~7 位小数或位数随医院变化、日均费用/单价/合计显示异常，或改动金额格式化前使用。触发词：toDecimalScalePlaces、费用公用-金额、金额精度、小数位、保留1位小数、日均费用、initDemicalPrototype、getAllJingDuSz、金额显示多位小数。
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

## 关联

- 床位牌/出院列表在院天数：`dfhis-jinri-chuyuan-tianshu`
- 门诊金额一致性：`dfhis-outpatient-amount-consistency`
- 前端单测写法：`dfhis-frontend-unit-test-guide`

来源：DFHIS-33033（2026-11-05，海宁皮城康复医院 病区医生站床位牌列表模式增加主任医师、日均费用）。
