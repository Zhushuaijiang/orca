---
name: dfhis-gaowei-jingshi-label
description: DFHIS 高警示药品“警”字标识（jingShiBs 首位 1/2/3＝A/B/C 级）的全站渲染口径与“入口×等级×阶段漏改”重开模式。用于高警示药品标识不显示、保存后才显示、颜色或字色不对、A/B/C 级未区分、护士站医嘱执行/药品请领缺“警”字，或给全站加统一药品标识类需求与排障；触发词：高警示药品、警字、jingShiBs、isGaoWei、setGaoWeiClass、sheZhiJs、gaowei.svg、GuanLiTable、村医工作站、df-web-cunyigzz、A级/B级/C级底色。来源 DFHIS-33259（2026-11-24 重开评论 24510775，南阳南石医院）。
---

# 高警示药品“警”字标识（jingShiBs）

> 证据等级：仅任务记录 `~/workspace/yunxiao/DFHIS-33259/CONTINUITY.md`（更新时间 2026-11-25 09:18）自述，评审未重读源码、未跑页面；行号与提交号对应当时 `feature-DFHIS-33259` 分支。2026-11-25 界面 5 项效果已交接发布复测，复测结果未回读。

## 1. 口径

- 等级字段：药品 `jingShiBs` 首位 `1`/`2`/`3` = A/B/C 级。
- 显示：统一显示“警”字，按级分底色——A `#d94c24`、B `#fcf952`、C `#489ee5`；字体一律 `#000`。
- 后端已透传：`agg-zhuyuanyz` `YaoPinQlServiceImpl.java:2685` 执行 `yiZhuSqd.setJingShiBs(yiZhu.getJingShiBs())`；`mic-ykf-jichuyw` `ChuRuKuGyServiceImpl.java:9128` 透传 `jingShiBs`。标识类缺陷先查前端渲染，不要先改接口。

## 2. 渲染入口（9 仓）

| 仓 | 2026-11-25 提交 | 入口 / 写法 |
|---|---|---|
| `df-web-zhuyuanysz` | `9692d960c` | 住院医嘱开立（字色改 `#000`） |
| `df-web-menzhenysz` | `a2ae7162f` | 门诊西成药处方：选药时按 `jingShiBs` 实时渲染，并同步响应式 `isGaoWei` |
| `df-web-cunyigzz` | `ce5fcfa4f` | 村医工作站（门诊医生站同源，需一并核对） |
| `df-web-zhuyuanhsz` | `f8640daae` | 医嘱处理 `GuanLiTable.vue`＋复核/退回弹窗（`span.isGaoWei` + `setGaoWeiClass`）；药品请领（明细/汇总/病区未发药药品）；医嘱执行 `changQi.vue`、`linShi.vue`、`zhiXingJiFei.vue`（`sheZhiJs` 扩为 `['1','2','3']`） |
| `df-web-yaofang` / `df-web-yaoku` / `df-web-yijigl` / `df-web-cdr` / `df-web-yewugymk` | `b9db6544` / `41070f07c` / `6e5787f` / `c20befa` / `c79c46a6` | 首轮已改并推送，具体入口未在记录中列明，改前先 Grep |

## 3. 重开教训：交付前按「入口 × 等级 × 阶段」逐格自查

2026-11-24 重开 5 项（评论 `24510775`，截图在 `DFHIS-33259/reopen-attachments/`），全部是首轮覆盖面缺口：

1. **字色**：B 级黄底用了白字，看不清。
2. **阶段**：门诊西成药处方选药时不显示、保存后才显示——只靠保存后回写的字段渲染，选药时没有按 `jingShiBs` 实时渲染，且 `isGaoWei` 不是响应式。
3. **入口**：住院护士站医嘱处理沿用单色 `gaowei.svg`，A/B/C 不分色。
4. **入口**：住院护士站药品请领三处没有“警”字。
5. **入口 × 等级**：住院护士站医嘱执行三个页面的 `sheZhiJs` 只含 A 级，B/C 级缺失。

**错误做法**：只改工单截图点名的页面；等级过滤数组照抄只含 `'1'`；用单色图标；新状态挂在非响应式字段上。

**正确做法**：

- 动手前 Grep 同族字段全部出现点（`jingShiBs`、`isGaoWei`、`gaowei`、`sheZhiJs`），按仓列出渲染入口清单，再逐格确认「每个入口 × A/B/C × 选药时/保存后/执行/请领」都有标识。
- 同源衍生仓（门诊医生站 → 村医工作站）一并核对。
- 分色用 class 函数（`setGaoWeiClass` → `span.isGaoWei`），不要回到单色 svg；黄底必须配黑字。
- 本地 webpack 起不来不等于改动有问题：`df-web-zhuyuanysz` 工作树的 `node_modules/vue` 是符号链接时会触发 `vue.config.js` 的 pinned Vue 路径校验，用 SFC 编译＋ESLint（改动行 0 错）＋Jest 定向用例作证据（本单 2/2、2/2、4/4 通过）。

## 4. 关联技能

- `dfhis-reopen-lessons`：重打开通用自查。
- `dfhis-yizhu-kaili`：住院医嘱开立改动铁律。
- `dfhis-menzhenysz-frontend-map`、`dfhis-frontend-unit-test-guide`：对应仓的代码地图与单测门禁。
