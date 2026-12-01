---
name: dfhis-binglizk-bingren-cx-dedup
description: >-
  DFHIS 病案库/病历库（全院）患者查询链路（df-web-binglizk bingLiKu.vue → /lc-binglizk/bingRenCx/getBingLiKuBrXx → BingRenCxServiceImpl → LinChuangYwDslRepositoryImpl）的缺陷口径。覆盖两类：①按诊断名称筛选出现同一患者重复行、分页总数或导出条数被放大（QueryDSL 诊断视图 innerJoin 重复投影、诊断条件下 .distinct()）；②列表整页报错"SQL违返数据完整性异常/PSQLException: Bad value for type int"（病案首页手术视图 getBingAnSsMap 全字段 selectFrom，实体 teShuSsBz/shunXuHao 按 Integer 映射而库列为 varchar，空串脏数据炸整页，投影收窄修复）。触发词：病历库通过诊断搜索病人重复、病案库重复患者、诊断筛选分页总数变大、病历库查询报错、病历库打不开、Bad value for type int、getBingLiKuBrXx、getBingLiKuBr、getBingAnSsMap、teshussbz、bingLiKu、distinct。
---

# 病案库（全院）患者查询链路缺陷

## 场景一：诊断筛选重复患者（DFHIS-33051，新疆白鸟湖，2026-11-05）

病案库（全院）按"诊断名称"查询时，同一患者因存在多条匹配诊断被返回多行，分页总数和导出条数一起被放大；去掉诊断条件按姓名/住院号/病案号查询时正常。

## 已证实链路

1. 前端 `df-web-binglizk/src/pages/bingRenCx/bingLiKu.vue`：查询（约 1266 行）与导出前取数（约 1424 行）都调用 `getBingLiKuBrXx`，页面不做数组去重。
2. API：`/lc-binglizk/bingRenCx/getBingLiKuBrXx`。
3. 后端：`df-mic-binglizk` 的 `BingRenCxController` → `BingRenCxServiceImpl` → `LinChuangYwDslRepositoryImpl.getBingLiKuBr(BingLiKuBrQueryReq)`。
4. Repository 组装：患者视图 `qb`、诊断视图 `qd`、附件视图 `fjXx`；有诊断名称时 `where.innerJoin(qd).on(诊断条件)`（约 351-357 行），最后 `BaseRepository.queryPageData(where, pageIndex, pageSize)`。
5. 诊断条件：未作废 + 诊断名称 like + 诊断类别 13/19 前缀 + `qb` 与 `qd` 患者键关联。

## 根因与修复口径

- 根因：`innerJoin(qd)` 是一对多关联，诊断匹配几条就把患者投影重复几行；该投影直接进入分页，所以列表重复且 total 放大。只有"首页手术患者"分支原本就有 `.distinct()`，诊断分支没有。
- 正确做法：在 Repository 组装查询时，**仅当诊断条件存在**，对 `where.innerJoin(qd).on(...)` 追加 `.distinct()`（当前实现为 `where.innerJoin(qd).on(zdBuilder.build()).distinct()`）。保留原有诊断过滤、权限、院区/科室、日期、归档、排序、分页语义。
- 导出复用同一接口，后端修复即同时覆盖导出；不需要另改导出查询。
- 不修改前端做数组去重、不修改返回 DTO/患者主键、不改诊断作废与类别规则。

## 兄弟入口判定（2026-11-05 静态核对）

- 住院收费 `df-mic-jj-zhuyuan` 的 `ZyBingRenXxDslRepositoryImpl.findPage` 用 `IN (subquery)` 做入院/出院诊断过滤（约 1527-1625 行），不会把诊断行带进患者结果，**不要顺手改**。
- 工单正文提到医生站，但当前代码未找到与病案库同链路的诊断名称筛选入口；未证实的入口不修改，只列为未验证回归风险。
- `df-bff-binglizk` 的 `getBingLiKuBrXx` 仅转换参数后调用病案库分页接口，自身无诊断关联逻辑。

## 验收矩阵

| 场景 | 预期 |
|---|---|
| 一个患者有多条匹配诊断 | 只返回一条患者记录 |
| 多个患者各有多条匹配诊断 | 每人一条，total 等于患者数 |
| 诊断筛选跨页 | 分页边界稳定，不因诊断明细数重复占位 |
| 姓名/住院号/病案号精确查询 | 结果与排序不回归 |
| 无诊断条件 | 原查询结果不回归 |
| 导出 | 条数与列表一致，不被诊断明细放大 |
| 权限/院区/科室/日期/归档 | 结果范围不扩大、不缩小 |

## 验证注意

- **count 是否继承 distinct 必须实跑确认**：`BaseRepository.queryPageData` 若用克隆查询生成 count，确认 total 按去重后的患者数统计；若 count 仍是 join 行数，需要显式 countDistinct 或等价处理。
- select 列表含附件视图字段（`fjXx` 的列）；若同一患者附件视图本身多行，`distinct` 仍可能重复。跑数时一并确认附件视图基数，不能只验证列表首行。

## 证据边界

- 本单只有代码级静态证据：修改后本机无 Java Runtime，聚焦测试、模块 build、真实 SQL/接口和 UI 均未执行，未做运行时验证。
- 已落地：`df-mic-binglizk` 分支 `feature-DFHIS-33051`（基线 `RC_2.16.1_250514`）提交 `15f3f309`，提交信息为工单 URL；另在隔离克隆内做过发版线 cherry-pick，不能据此声称已发布或已验收。

## 场景二：病历库列表整页报错 Bad value for type int（DFHIS-33081，周口永兴，2026-11-09）

### 症状与根因

- 病历质控-病历库（综合）点查询整页弹"数据库异常：SQL违返数据完整性异常"，栈含 `PSQLException: Bad value for type int : `（冒号后为空=空串非 NULL），接口 `/bingRenCx/getBingLiKuBrXx`。
- 根因：`LinChuangYwDslRepositoryImpl#getBingAnSsMap` 用 `queryFactory.selectFrom(QV_ZY_BA_ShouShuZl)` 对视图 `v_zk_zy_ba_shoushuzl` 全字段取数；实体 `V_ZY_BA_ShouShuZl.teShuSsBz`、`shunXuHao` 均为 Integer，库列 `teshussbz` 为 varchar(5)；病案首页前端空值直接提交空串落库（写入方 `df-mic-jj-zhuyuan` 同字段为 String）。PG JDBC `getInt('')` 抛异常，当页有一条空串手术记录整页失败。
- 唯一调用方 `BingRenCxServiceImpl#getBingLiKuBrXx`，仅消费 bingRenZyId（键）与 shouShuMc（值）→ `setShouYeSsCz`；列表导出 `bingLiKuBrXxExport` 复用同一方法，后端修复同时覆盖两个入口。主查询 `getBingLiKuBr` 对同视图仅 innerJoin 过滤（SELECT 列表由 `DfProjections.bean(qb, fjXx.liYuanFs)` 决定，不含该实体列），不构成炸点。

### 修复口径

- 投影收窄：`queryFactory.select(Projections.bean(V_ZY_BA_ShouShuZl.class, qBaSs.bingRenZyId, qBaSs.shouShuMc)).from(qBaSs)`，`orderBy(qBaSs.shunXuHao.asc())` 保留（ORDER BY 列不进结果集映射，无映射风险，排序语义不变）。
- **不要投影 shunXuHao 凑三列**：该实体字段同为 Integer，若现场该列也有非数字脏数据会把炸点换字段复发；消费端不使用它，两列与需求等价。
- 不改实体字段类型（`teShuSsBz` 改 String 影响其他映射逻辑）、不改视图/表结构、无数据变更；代码侧根治后不再依赖现场清数据。
- 落点：`getBingAnSsMap` 仅存在于 2.15.3 SP16~SP19 线（SP16-18 方法 139 行起，SP19 137 行起，实现逐字一致），**dev 从未有过此方法**（dev 病历库病人查询无手术名称填充，无此缺陷路径）→ 修复分支从最新 SP tag（如 release_2.15.3_SP19_tag_260830）拉出，再按发版合并 cherry-pick 回 SP16~SP18 各现场分支；不要试图在 dev 上修。

### 验收矩阵（场景二补充）

| 场景 | 预期 |
|---|---|
| 病历库列表查询 | 正常返回，不弹数据完整性异常 |
| 按"病案首页手术病人"筛选 | innerJoin 分支不受影响 |
| 列表导出 | 与列表同数据，不报错 |
| 存在 teshussbz 空串手术记录的患者 | 列表正常返回，手术操作列正常拼接 |

### 验证边界（场景二）

- 现场脏数据已被临时修复、本地库无空串数据时无法端到端复现原始报错；验收证据=代码证据链 + `compileJava`/`bootJar` + 消费端只用两列的事实。SP19 线仓内无 src/test 测试源集，无单测基建可挂载。

## 关联技能

- 同页面/同服务的"全院/科室/个人"查询范围：`dfhis-menu-query-scope`
- 同仓病历质控扣分保存链：`dfhis-binglizk-kaifen-save`
- 后端定向测试与存量坏测试兜底：`dfhis-java-unit-test-guide`
- 发版线 cherry-pick 与完整性核对：`his-release-merge`
