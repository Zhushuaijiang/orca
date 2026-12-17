---
name: dfhis-ruyuanzb-buchong-import
description: 设计或修改 DFHIS 入院准备中心预入院患者补充检查/检验导入时使用。覆盖 yj_jianyansqd_ryzbzx/yj_jianchasqd_ryzbzx 中间表 zhuanYiBz 状态机、转移链路复用、三方推送 yeWuLx=51010 只推新转移单、ShenQingDanApi 契约新增、入院证放开条件、QueryDSL generated 误提交与 NUL 字节坑。来源 DFHIS-32672（2026-10-06 黄岩三院）。触发词：预入院 补充检查、zhuanYiBz、yeWuLx=51010、buChongJianYanJcDaoRu、入院准备中心 导入、WeiZhuanYiYuYueIdList。
---

# 入院准备中心补充检查导入

## 中间表状态机

预入院检验/检查中间表 `yj_jianyansqd_ryzbzx` / `yj_jianchasqd_ryzbzx`：

- `zhuanYiBz` 空/0 = 未转移：可删改，导入按钮红字可点。
- `zhuanYiBz` = 1 已转移：禁编辑/删除/自费/急标志（按申请单集合 yiZhuBh 回查，双击编辑同拦截）。

导入 = 与预入院相同的转移链路落到 `yj_jianyansqd`/`yj_jianchasqd`；检查推送三方 `yeWuLx=51010` **仅推本次新转移单**（用 getWeiZhuanYiYuYueIdList 取未转移集合过滤，不重推存量）。

## 契约与端点

- df-his-api `ShenQingDanApi` 新增 `buChongJianYanJcDaoRu` / `getWeiZhuanYiYuYueIdList` + `DTO_BuChongDaoRuJieGuo`（929b5599）；snapshot 发布口径见 dfhis-shared-api-contract。
- BFF 端点挂 df-bff-zhuyuansf `/ruYuanZbZx/*`：校验预入院在院状态、按在院信息组参。
- 入院证放开条件 = 已申请/已登记且 yuYueZt 数字/字符串兼容（'0'/'1'，isJianChaCzChaKan），仅放开检查处置查看，其余字段仍只读。

## 工程坑（32672 实证）

- df-mic-shengqingdan 误提交 `src/main/generated` QueryDSL 产物须删除并补 .gitignore。
- Vue 文件含 NUL 字节（DataGrid.vue）会导致构建/解析异常，先清除。
- BFF 导入按钮防重复点击（批量转移非幂等）。

## 关联技能

- 入院准备医嘱打印标志（daYinBz，转入院后医嘱单显示）：`dfhis-ruyuan-zb-dayinbz`。
- 入院准备中心跨应用患者上下文：`dfhis-cross-app-patient-context`；契约发布：`dfhis-shared-api-contract`。
