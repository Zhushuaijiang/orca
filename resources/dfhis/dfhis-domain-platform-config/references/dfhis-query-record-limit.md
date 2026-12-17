---
name: dfhis-query-record-limit
description: DFHIS 查询条数上限体系与数据库取数阶段限界模式。当需求涉及 QueryRecordUtil、「通用查询上限配置」、场景阈值 jiLuSx/tiShiXx、查询超限报错「您查询的数量超出限制」、【性能补充】类需求（DFHIS-32195 性能专项）、伪全量分页/多表全量拉回堆内存、QueryDSL 加 limit 限界时使用（如病区发退药查询(护士) 明细）。
---

# DFHIS 查询上限配置与取数阶段限界

来源：DFHIS-32376（2026-10-21 交付，父需求 DFHIS-32195 全站性能优化专项 B06 批次）；源码 + 单测证据，未含生产性能实测。

## 「通用查询上限配置」体系（可复用口径）

- 权威实现在 df-his-api `QueryRecordUtil.fetchContOrElseThrow(count, 场景, 3000)`：Redis 参数「通用查询上限配置」按场景（changJingId，如「病区发退药查询(护士)」）配置 `jiLuSx`（记录上限）与 `tiShiXx`（超限提示）；缺省上限 3000、提示「您查询的数量超出限制」；超限抛 BusinessException。
- 环境可按场景调大/调小阈值，因此任何限界实现**禁止写死 3000/3001**。
- mic 仓需要限界时在仓内建本地 Util（如 `QueryRecordLimitUtil`），与 QueryRecordUtil 同配置源同语义；不要为复用改共享 df-his-api（其无 Jenkins job，发布阻断，见 `dfhis-reopen-lessons`）。

## 取数阶段限界模式（伪全量分页修复）

问题形态：多表 SQL 无 limit 全量 fetch 回堆内合并后才做上限校验 → 超限请求照样把两表全量拉回（DB/网络/堆/后续 BFF 补全全被放大）。

修复模式（设有效阈值 T，限界与超限判定共用同一次配置读取）：

1. 每表 SQL 各 `limit(T+1)`（QueryDSL 链 `.limit(n)` → JPA setMaxResults，PG/Oracle/MySQL 方言自适应）。
2. 合并后统一判定 m > T 才报错（文案/语义同现状，报错时机前移到补全之前）。
3. 正确性不变式：真实总数 a+b ≤ T ⟹ 各表各 ≤ T < T+1，两次取数完整，合并不漏不重、行序不变；a+b > T ⟹ 合并数必 > T，必报错。堆内峰值 ≤ 2(T+1)。
4. 失败方案勿采用：写死 limit 3001（配置调大时成功路径静默截断漏数据）；先 count 再取数（count 与 fetch 间数据增长仍可能全量拉回）。
5. BFF/患者/床位/批号补全只在成功路径对已限界数据执行；聚合链路（GroupBy）结果天然有界，通常不在限界范围。

## 实例锚点

- 病区发退药明细：df-mic-yaokufang `YiZhuSqdServiceImpl.getListHuShiZhanBqByConditions`，已发表 `YF_YiZhuSqd2`（按 faYaoSj）/待发表 `YF_YiZhuSqd`（按 shenQingRq）两表合并；汇总 GroupByYp / 单号 GroupByFaYaoXh 不动。前端 df-web-zhuyuanhsz FaTuiYaoChaXun → BFF winbff-yaokufang → mic。
- 单测口径：配置缺失回落默认、场景命中取 jiLuSx、恰好阈值不报错、单表/合并超限、配置调大后完整返回、limit 装配断言；df-mic-yaokufang 本地测试环境注意项见对应长期记忆（Gradle 6.8.3+JDK11、worktree `-x generateGitProperties`、5 个存量失败用例）。

关联技能：`dfhis-reopen-lessons`（df-his-api 无 Jenkins job 发布阻断）、`yunxiao-requirement-archiver`（交付流程）、`his-workflow-harness`（构建验证）。

不适用：病案 HQMS/DRGS/病案首页导出（`df-web-bingangl` 页面 + `df-mic-bingan` 视图分页）**不调用** `QueryRecordUtil`，“最多导出 5000 条”类问题不要往本体系上套，见 `dfhis-hqms-bingan-export`。
