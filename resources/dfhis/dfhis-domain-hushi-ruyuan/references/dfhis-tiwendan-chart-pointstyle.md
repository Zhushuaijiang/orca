---
name: dfhis-tiwendan-chart-pointstyle
description: 排障 DFHIS 体温单图表 pointStyle 点样式（CircleCross2 不生效/点不可见）时使用。覆盖 Painter.js drawPoint 分支、stroke 属性断链、缺省回落曲线色、无头 Chrome 渲染对比验证。来源 DFHIS-32513（2026-09-19 海宁皮城）。触发词：体温单、pointStyle、CircleCross2、vitalSignChart、Painter 点样式、体温单点不显示。
---

# 体温单图表点样式（pointStyle）

## 根因（DFHIS-32513）

df-web-zhuyuanhsz `src/pages/Chart/components/vitalSignChart/chart/Painter.js` drawPoint 的 CIRCLE_CROSS2 分支读 `opts.stroke`/`opts.textColor`，但 ChartPoint/Item **从不读 stroke 属性** → 圆圈边框 undefined 不绘制、白色填充白底不可见。2023 产程图提交起的历史遗留。

## 修复口径

缺省回落曲线色 `foreColor`（与 CircleR/CircleH 一致）；显式配置不覆盖。验证 = 修复前后生产 Painter 代码在无头 Chrome 实际渲染对比（不是单测断言配置对象）。

## 环境事实（同会话）

私有 npm registry（119.3.123.58:8081）无响应时，develop 分支 @df_scope/df-bui 等私有包拉不到，完整 yarn install/build 不可执行——单测/lint 用同仓既有依赖跑，registry 恢复后补跑构建。

## 关联技能

- 体温单大便项目（5011 / `VS5011`）多入口录入、可空保存与 XML `<Case>` 渲染口径：`dfhis-tiwendan-dabian-5011`。
- 环境与 registry 资料：`dfhis-company-environment`。
- 私有包缓存/安装变体：项目记忆 dfhis-zhushujugl-local-ui-verify（npm 定向补装配方）。
