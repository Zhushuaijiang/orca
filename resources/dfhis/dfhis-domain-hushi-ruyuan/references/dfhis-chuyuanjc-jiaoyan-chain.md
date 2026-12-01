---
name: dfhis-chuyuanjc-jiaoyan-chain
description: DFHIS 病区护士站出院/预出院弹窗与出院检测问题链路代码地图。用于改出院检测问题列表、未请领药品取消请领、待撤销医嘱撤销、未复核医嘱费用复核、预出院批量处理、chu-yuan-jc/yu-chu-yuan-gl 组件、jiaoYanXmId 校验项相关需求或排障。触发词：出院检测、出院弹窗、预出院、未请领药品、待撤销医嘱、未复核医嘱、取消请领、jiaoYanXmId、YuChuYuanChecks、fuHe 弹窗、panDuanSanJiQx、GY_QuanXian 权限点自动注册。来源 DFHIS-32936（2026-10-29，巩留医共体，代码证据已验证）。
---

# 病区护士站出院/预出院弹窗→出院检测链路地图

## 组件真身定位（先读，防改错仓）

- 出院/预出院弹窗 = `df-yu-chu-yuan-gl` 全局组件，真身在 **df-web-bui**（web-gymk-bui 微前端，port 8034，/apps/{appId} 部署）：`web/base/df-web-bui/src/packages/components/yu-chu-yuan-gl/src/index.vue` 内嵌 `chu-yuan-jc/src/index.vue`（出院检测，左侧问题分类 ← 后端 `zhuYuanJc`，右侧明细按 `jiaoYanXmId` 分流到 `compontent/yiZhuZx.vue` 与 `compontent/bingRenYz.vue`）。
- **错误做法**：改 `web/base/df-bui`（@df_scope/df-bui 旧包）里的同名副本——非运行时真身，改了无效；且两副本已实质分叉（df-web-bui 分支的分类集合比旧副本多 24/38/26/27 等），照抄旧副本必漏。机制同 `dfhis-dongtaicx-dropdown`。
- 宿主 df-web-zhuyuanhsz 经 `window.DFBuiUtils` 注入（df-web-main `web-gymk-bui-view.vue:61`），宿主 `src/plugins/df-bui.js` 对 @df_scope/df-bui 的 import 全部注释。
- 预出院入口：宿主 `src/components/ChuangWeiPai/utils/menuRoute.js` `yuChuYuan` → componentProps/componentOn 动态挂载。

## 校验项枚举与分流泄漏陷阱

- 后端枚举 `df-bff-zhuyuansf` `enums/YuChuYuanChecks.java`：1=未复核医嘱、2=未停止医嘱、5=未请领药品、18=待撤销医嘱。
- 明细组件多 xmId 共享：`yiZhuZx.vue` 承接 5/7/17，`bingRenYz.vue` 承接 1/2/9/16/18。
- **陷阱**：给某一校验项加复选框/按钮必须按 `jiaoYanXmId` 条件渲染（props 开关默认 false），否则泄漏到同组件的其他校验项（5 同 7/17，18 同 1/2/9/16）。
- 校验项配置表：`df_zhushuju.ZY_BingRenZyJyXm` / `ZY_BingRenZyJyXmSz`（`yewulx='1'` 为预出院）。

## 三类闭环的既有复用件（勿新造接口）

- 取消请领：`df-bff-lingchuangzy` `YiZhuZxController` `POST /quXiaoQl`，入参 `List<DTO_YZ_YiZhuZx>` **天然支持批量**；前端既有弹窗 `src/pages/YaoPinQingLing/components/dialog/QxqingLingDialong.vue`（`getListQuXiaoQl`/`quXiaoQl`，apis/winbff-linchuangzy）。
- 撤销医嘱：`df-mic-lc-zhuyuan` `BingRenYzController` `POST /cheXiaoYiZhu?zuHao=`（按组号撤销）；医嘱状态 2/3/4 才可撤销，不同病区撤销标志=1 不可撤销；批量=按 zuHao 去重分组逐组串行 + 聚合反馈。**空组守卫**：过滤后 zuHao 列表为空须直接 warning+return 再调接口——`cheXiaoYiZhu` 对空入参同样走成功响应，不判空会误报"撤销成功"（DFHIS-32936 testing 实测，实施与首审均漏）。**注意**：检测项 18 列表后端返回 `yiZhuZt IN (1,2,3,4)` 且 `chexiaoshbz=1`（含 yiZhuZt=1 行），不能照抄 YiZhuGuanLi 前端 `[2,3,4].includes(yiZhuZt)` 预检；撤销状态校验以后端按 zuHao 校验为准，被拒组走聚合提示即可。
- 费用复核：宿主既有 `src/pages/YiZhuChuLi/components/dialog/FuHeDialog.vue`，数据 DTO_YZ_BingRenYz 与检测项 1 同构（含 zuHao）；`showFuHeDialog` 过滤 `yiZhuZt===1 || (changQiLsBz===1 && jieShuSj && !tingZhuFhSj)`；保存回调 `yiZhuFuHe` 置 yiZhuZt=2 后刷新。
- 检测数据源：jiaoyanxmid=1 ← `getZhuYuanYiZhuByConditions(yiZhuZt=1, yiZhuTjBz=1)`；jiaoyanxmid=5 ← `getListWeiQingLingYpByBingRenZyId`（lc-zhuyuan yz_yizhuzx）。操作完成后须显式重查对应接口并清空 selection，覆盖复核后空列表场景。

## 共享组件改动约束

df-web-bui 被门诊/医生站等多宿主共享：新增交互一律新 props 开关（默认值=现行为）+ emit 上抛，宿主按按钮权限（quanXianStore / panDuanSanJiQx）开启；合并前回归不传开关的他端宿主零变化。 护士站按钮默认显示 + 权限控制的口径来自需求原文，与组件层默认 false 不矛盾——开关默认值在组件，显隐默认在宿主。

## 按钮权限数据面（panDuanSanJiQx，DFHIS-32936 已验证）

- 权限点**首查自动注册**进 `GY_QuanXian`（qiYongBz=1，三级权限），**无需种子 SQL**；注册后未关联用户一律返回 false=按钮隐藏。
- **反直觉**：`qiYongBz=0` 不是禁用功能，而是关闭控制=**全员开放**；qiYongBz=1 才按用户-权限关联表判定。
- 实施落地=权限管理里给用户授权，或置 qiYongBz=0 全员开放。E2E 验证口径：负例（未授权用户按钮不渲染）可直接跑；正例须先在测试环境给测试用户授权新权限码，否则正例必失败。

相关：退药→请领链与待请领列表性能见 `dfhis-tuiyao-qingling-chain`；df-web-bui 运行时注入机制见 `dfhis-dongtaicx-dropdown`；医嘱开立/撤销状态机见 `dfhis-yizhu-kaili`。
