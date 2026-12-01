---
name: dfhis-jinri-chuyuan-tianshu
description: 诊断或修改 DFHIS 护士站今日出院弹窗住院天数与出院病人在院天数、床位牌不一致。覆盖 getDay、首次入科 shouCiRkRq、入院 ruYuanRq、出院 chuYuanRq、预出院 yuChuYrQ。触发词：今日出院、住院天数、在院天数、住几晚、ruYuanTs、少一天、床位牌日均费用。
---

# 今日出院住院天数

来源：DFHIS-32679（2026-10-08，洛宁人民）。

床位牌、出院病人列表、今日出院弹窗共用 `df-web-zhuyuanhsz` 里 `src/components/ChuangWeiPai/utils/funcs.js` 的 `getDay`。只把 24 小时 `diff` 换成 `getDay` 不够，起算日和截止日也要同一优先级。

- 起算：`shouCiRkRq || ruYuanRq`（首次入科日期优先，没有才用入院日期）
- 截止：出院病人列表和今日出院弹窗用 `chuYuanRq || yuChuYrQ`。床位牌上的在院病人不传截止，`getDay` 用服务器当天
- `getDay` 把两端截到自然日。差不足 1 天算 1 天

位置：

- 今日出院弹窗 `ruYuanTs`：`src/pages/bing-ren-lie-biao/components/ZaiYuanHeaderRight.vue`
- 出院病人 `zaiYuanTs`：`src/pages/bing-ren-lie-biao/children/ChuYuanBrTable.vue`
- 床位牌 `zhuYuanTs`：`src/components/ChuangWeiPai/children/Main.vue`

弹窗“入院时间”列仍绑定 `ruYuanRq`。天数对齐后，这一列的时钟仍可能和出院列表“入院日期”不同。

## 床位牌列表日均费用列（DFHIS-33033，2026-11-05）

床位牌列表模式的“日均费用”= `费用总额(feiYongHjRender) / 床位牌在院天数(zhuYuanTs)`，天数取 `getDay(入院日期, 当天)`，随刷新动态重算；总额或天数空/非法返回空串，口径与出院病人列表一致。纯函数在 `src/components/ChuangWeiPai/utils/riJunFeiYong.js`，`children/Main.vue handleData` 调用。

需求要求固定 1 位小数时**不要**用 `toDecimalScalePlaces(1, 1)`：它按「费用公用-金额」系统精度出位数（152 为 5 位，会显示 80.83742）。固定位数用 `Math.round(v*10)/10`，详见 `dfhis-frontend-amount-precision`。

验收：2026-10-02 20:07 到 2026-10-06 10:34 是 4 天。入院日和首次入科日跨自然日时，天数跟出院列表，不跟单独的 `ruYuanRq`。单测要执行组件里的计算行。源码断言如果写成 `getDay(item.ruYuanRq, ...)`，字段仍不一致时测试也会通过。
