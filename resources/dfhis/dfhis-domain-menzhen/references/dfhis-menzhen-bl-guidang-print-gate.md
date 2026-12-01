---
name: dfhis-menzhen-bl-guidang-print-gate
description: 设计或修改 DFHIS 门诊归档病历打印控制（归档后不允许门诊医生打印）时使用。覆盖参数【病历_控制不能打印的归档状态】、guidangbz/yishengblgdbz 状态语义、门控收口点 bingLiPrintPreviewCom.printBingLiData、绕过入口清单、病案侧豁免。来源 DFHIS-32664（2026-10-04 周口永兴）。触发词：归档病历不能打印、guidangbz、yishengblgdbz、病历_控制不能打印的归档状态、病案室打印、归档 印章。
---

# 门诊归档病历打印门控

## 参数与状态语义

- 参数【病历_控制不能打印的归档状态】（gy_canshu，yingyongid='00'）：**默认空 = 不控制**；多状态用 `|` 分隔精确匹配（周口永兴配 `10|20`）。幂等 SQL 见归档 sql/DFHIS-32664.sql。
- 归档判断字段：门诊 `zj_jiuzhenxx.guidangbz`（DTO_ZJ_JiuZhenXx.guiDangBz 已随就诊下发，前端不用二次查询）；住院 `zy_bingrenxx.yishengblgdbz`；空值归 0=未归档。
- 状态语义：0 未归档 / 10 已提交（站点归档即显"已归档"印章）/ 20 已归档。

## 门控收口（独立审核结论）

门控中心点必须收到 `bingLiPrintPreviewCom.printBingLiData`——只拦打印弹窗（病历打印/文书打印）。**已知绕过入口**（本次补修覆盖 printMzBl 自动打印分支，静默跳过不中断保存/结算）：

- 病历查询打印-门诊
- 门诊日志批量打印
- 诊间结算向导

服务台病历查询打印（病案调阅/复印）**豁免**，保持病案侧可打。

## 实现锚点

前端 `guiDangDayinKz.js` 纯函数 + menZhenInit.js `canShuInit` 参数白名单注册（新参数必须在白名单注册才会随首屏下发）；独立审核补修版提交 eadf3146，评论 23458951。

## 关联技能

- 门诊医生站代码地图与首屏参数链路：`dfhis-menzhenysz-frontend-map`。
- 参数获取失败/缓存口径：`dfhis-canshu-getlist-cache`；处方打印域：`dfhis-prescription-print-diagnosis`。
