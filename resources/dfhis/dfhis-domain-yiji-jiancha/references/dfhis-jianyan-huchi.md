---
name: dfhis-jianyan-huchi
description: 诊断或修改 DFHIS 病区医生站检验互斥规则分开开立能绕过、同时开立才能拦截。覆盖当天开始时间的已有检验、已保存 dtoState、执行中状态，以及检验检查确定、复制、路径导入、套餐套用。触发词：检验互斥、互斥规则无效果、分开开立、开始时间是当前、DFHIS-32553。
---

# 检验互斥开立校验

来源：DFHIS-32553。规则类型为互斥时，CDSS `HuChiStrategy` 只统计同一次请求里命中的项目，少于 2 个就通过。动态限制里的“5天内”不会被这条策略执行。

## 口径

- 检验（医嘱分类 22）按 `kaiShiSj` 的本地日历日等于校验当时的日期纳入，不按新开立或医嘱状态 1 排除。
- 已删除（医嘱状态 0 或 dtoState 删除）不纳入。已撤销、已停止、执行中、已保存的 UnChange 只要开始时间是当天都纳入。
- 批量规则组件会丢掉 dtoState 不是 New/0 的行。已保存检验要用副本把 dtoState 设为 0，或直接调用 `yiZhuRules` 后用 `showResult` 展示。
- 只拦截项目号包含本次开立项目，或包含原先会送出的新开立项目的结果。只命中历史检验的禁止规则不拦本次开立。
- 检查（分类 23）仍只带当前状态字符串 `1`、医嘱状态数字 1、未撤销审核、且能通过 New/0 过滤的行。

## 入口

病区医生站这三处必须同一套名单：

- `jianYanJianCha/components/jianChaJianYanYz.vue` 的确定
- `yiZhuKaiLi/index.vue` 的复制和路径导入
- `zyYiZhuTaoCan/indexDialog.vue` 的套餐套用

实现放在 `src/pages/jianYanJianCha/utils/jianYanHuChiJiaoYan.js`。门诊医生站没有这条证据时不要顺手改。
