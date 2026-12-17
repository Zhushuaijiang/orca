---
name: dfhis-scan-patient-select
description: 诊断 DFHIS 扫码/读卡连续输入串患者（划价扫码识别到上一患者、条码拼在姓名后）类缺陷时使用。覆盖"上一姓名+条码"只按条码查询、扫码安全回车模式、选中后 blur 陷阱、df-ui 版本依赖。来源 DFHIS-32562（2026-09-23 南阳南石住院划价）。触发词：连续扫码、串患者、扫码串号、读卡识别、scanKeyword、回车等待最新查询、df-ui 1.7.650、划价扫码。
---

# 扫码/读卡连续输入防串患者

## 根因（DFHIS-32562）

输入框仍回显上一患者姓名时，扫码枪输入的条码**拼在姓名后**继续查询，命中第一人；df-web-yijigl 选中成功后的 blur（失焦回显）加剧串号。

## 修复口径

- df-web-bui 住院病人选择：识别到「上一姓名 + 条码/住院号」形态时**只按条码查询**（丢弃姓名前缀）。
- 「扫码安全回车模式」：选中后全选输入框内容并保持焦点，下一轮扫码从头输入。
- df-web-yijigl 划价住院/检验执行住院：去掉选中后 blur，开同一开关。交付物 `src/scanKeyword.js`（纯函数）。

## 版本依赖（关键）

关联缺陷 DFHIS-31715 的 **df-ui 1.7.650**（回车等待最新查询返回）必须同批发版，否则旧 df-ui 下串号仍复现——交付评论须写明组件库版本要求。

## 关联技能

- 医技划价域：`dfhis-yiji-patient-group-pagination`、`dfhis-yiji-jin-xian-xianshi`、`dfhis-yiji-huajia-weicai-shuliang-sanyuan`。
