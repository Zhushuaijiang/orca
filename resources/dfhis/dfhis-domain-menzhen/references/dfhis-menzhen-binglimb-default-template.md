# 门诊病历模板默认模板选取与排序口径（DFHIS-33412）

来源：DFHIS-33412（2026-12-03；默认标志字段与唯一性校验由 DFHIS-24661 引入）。
触发词：门诊病历模板、默认模板、morenblbz、moRenBlBz、morenblbz=1 不生效、默认模板没排第一、打开患者没加载默认模板、getBingLiMb、getBingLiMbList、checkBingLiMb、BingLiMbDslRepositoryImpl、BingLiMbServiceImpl、门诊病历_病历模版选择功能、cmpBingLi、zuTaoDataBingLi、bingLiMbSelect、gy_binglimb。

## 1. 口径

- 医生站打开患者用哪份门诊病历模板，由后端 `BingLiMbDslRepositoryImpl.getBingLiMb()` 决定：按 科室(`gongYongBz=2`) → 院区(`3`) → 公用(`1`) 三级依次匹配，前一级有记录就不往下走。
- 同一级有多条时优先取默认模板（`moRenBlBz==1`）；都没有默认（全是 NULL 或 0）时取第一份，兼容存量医院。
- 排序表达式：`CaseBuilder(moRenBlBz.eq(1) ? 0 : 1) ASC`、`shunXuHao ASC NULLS LAST`、`bingLiMbId ASC`。`getBingLiMbList()` 先按范围（2→3→1）再按同一规则排，保证与 `getBingLiMb()` 取到同一份。
- 开了参数「门诊病历_病历模版选择功能=1」时，右侧模板列表和切换初复诊取的是 `bingLiMbList[0]`。前端 `cmpBingLi.vue`、`zuTaoDataBingLi.vue`、`bingLiMbSelect.vue`、`bingLiComCache.js` 只做 `Array.filter` 不重排，顺序完全靠后端。

## 2. 错误做法与正确做法

- **只加字段和校验，不改查询排序**（DFHIS-24661 的遗漏）：`getBingLiMb()` 三级都是 `.fetchFirst()` 且没有 `orderBy`，`morenblbz=1` 完全不参与选取，主键更小或先插入的非默认模板被选中。正确做法是三级查询都带上面的排序。
- **用 `moRenBlBz.desc()` 排序**：PostgreSQL 里 DESC 时 NULL 排在 1 前面。正确做法是 `CaseBuilder` 把"等于 1"映射成 0、其余映射成 1 再升序。
- **用 `where morenblbz=1` 过滤**：存量全是 NULL/0 的医院会查不到模板。默认只能在排序上优先，不能当过滤条件。
- **唯一性校验漏作废与院区**：`BingLiMbServiceImpl.checkBingLiMb()` 原来不过滤 `zuoFeiBz=0`、不带 `yuanQuId`，已作废的默认模板或别的院区的默认模板会误拦新增/修改。正确做法是只校验未作废记录并按院区区分；`insertBingLiMb` 的入参作废标志不能绕过校验（本单 R1 评审拦截项）。
- **新增弹窗直接落原值**：`df-web-zhushujugl` 维护页新增弹窗保存前要把默认标志归一成 1/0。

## 3. 验证法

- 红测：H2（`MODE=PostgreSQL`）直接驱动生产的 `BingLiMbDslRepositoryImpl`，同一公用初诊下插入 `002(morenblbz=0)` 与 `215855564372162560(morenblbz=1)`，基线返回 002。交付用例 `BingLiMbDefaultSelectionIntegrationTest` 6/6（Zulu JDK 1.8.0_504 / Gradle 6.8.3）。
- 真库只读核验：dev152 `df_lc_menzhen.gy_binglimb` 按同口径 ORDER BY 实测 18 条有效记录。

## 4. 证据与边界

- 已交付开发测试（评论 24745912）：`df-mic-lc-menzhen` `feature-DFHIS-33412` @ `1a05ca4d3`、`df-web-zhushujugl` `feature-DFHIS-33412` @ `8eeefdc8`，均基于 `origin/RC_2.16.1_250514`；无库表变更。`df-web-menzhenysz`、`df-bff-lingchuangmz`、`df-his-api` 无需改动。
- 未做浏览器页面实测（`runtime_ui: not_verified`），合入发版线（含白鸟湖 SP20 线）后复验。
