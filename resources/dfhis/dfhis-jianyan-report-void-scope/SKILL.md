---
name: dfhis-jianyan-report-void-scope
description: DFHIS 接收 LIS 检验报告时的查重作废范围（样本号 yangBenHao + 病人ID，不是报告单号 baoGaoDanId）与 df-mic-cdr 直连开发库、事务回滚的真实库集成测试配方。用于检验报告撞号误作废、不同病人同样本号被互相作废、同号多份有效报告抛 NonUniqueResultException、按报告单号取最新报告、取消报告或危急值按报告单号判重受撞号影响，以及要在 df-mic-cdr 写连真实库并回滚的测试（DbIT）时使用。触发词：yangBenHao、样本号、baoGaoDanId、报告单号、zuoFeiJianYanBgByYangBenHao、saveJianYanBgAndMx、getActiveByBaoGaoDanId、JianYanBgZuoFeiScopeDbIT、检验报告作废、报告重复、撞号、cdr-test、persistence.xml。来源 DFHIS-33362（2026-11-30，新疆巩留医共体）。
---

# 检验报告查重作废范围与真实库回滚测试

## 场景

LIS 回传检验报告时，不同病人的报告带相同样本号，HIS 保存新报告会把别人的报告一并作废。工单标题可能写「baogaodanid 唯一性」，实际代码按样本号查重。

## 错误做法

- 按工单标题去改报告单号的判定，或以为查重键是报告单号。HIS 的作废入口是 `JianYanBgServiceImpl#saveJianYanBgAndMx` -> `JianYanBgDslRepositoryImpl#zuoFeiJianYanBgByYangBenHao`，键是样本号 yangBenHao；现场两者恰好同值才让人误判（df-sapi `LisBeanSupport`：yangBenHao=sampleNo、baoGaoDanId=filePathId）。
- 作废只按样本号：不同病人同样本号会互相作废。
- 用单实体派生查询 `findByBaoGaoDanIdAndJianYanZt` 按报告单号取报告：同号两份有效报告时抛 `NonUniqueResultException`。
- 真实库测试里把「取 n 分钟前时间」的方法在准备数据和断言处各调一次：毫秒不同会假失败。

## 正确做法

- 作废范围 = 样本号 + 报告上的病人ID。病人ID 为 null、空串或 trim 后空白（utility `StringUtil.isEmpty` 语义）时保持原规则，只按样本号。
- 按报告单号取报告改用 `getActiveByBaoGaoDanId`：`jieShouSj desc nulls last`、`chuangJianSj desc nulls last`、`fetchFirst`，对外表现与「只剩最新一份」一致。
- Redis 锁键保持只按样本号：锁范围必须是作废范围的超集。
- 改动只落 `df-mic-cdr`，无 DDL（云效数据变更字段留空）。

## 残余风险（DFHIS-33362 未改，遇到同类工单先核这里）

- 按报告单号取消报告（agg `jianYanSqdQuXiaoBg` 两处）与危急值按报告单号判重仍不带病人ID，撞号时仍互相影响。
- 批量保存按「条码 + 报告单号」去重，撞号时可能静默丢弃。
- 锁早于控制器事务提交释放（既有竞态）。
- 历史误作废报告需 LIS 重传或实施评估恢复。

## 真实库回滚集成测试配方（df-mic-cdr）

目的：拿到「修复前失败、修复后通过」的硬证据，且不在共享开发库留数据。

1. `mic-cdr/src/test/resources/META-INF/persistence.xml` 的 `cdr-test` 持久化单元直连 152 开发库（schema `df_cdr`，连接信息见该单 PRD）。RESOURCE_LOCAL + `Persistence.createEntityManagerFactory`，不起 Spring 容器。
2. `@Before` 开事务、`@After` 回滚；结束后回读测试键残留 0 行。测试键统一带前缀（如 `IT`）便于回读。
3. 仓储用真实实现 + QueryDSL：`ReflectionTestUtils.setField(repository, "queryFactory", new JPAQueryFactory(em))` 注入。
4. bulk update 之后先 `em.flush()` / `em.clear()` 再 `em.find`，否则读到一级缓存旧态。
5. 断言用提前保存的 Date 变量，不要在断言里重复调用取当前时间的方法。
6. 测试键长度不超过列长（yangbenhao / baogaodanid 为 varchar(20)）。
7. 先写基线版测试（旧签名 + 派生查询探针）跑出真实行为失败，再改新签名变绿。

DFHIS-33362 的参照结果：基线版 3 个行为复现（不同病人同样本号被作废、同病人重传时其他病人报告被作废、同号两份有效报告抛 NonUniqueResultException）；终版仓储级 9/9、服务级 4/4 通过。

## 提交与全量测试注意（df-mic-cdr）

- QueryDSL APT 生成类落在 `mic-cdr/src/main/generated/` 且未被 .gitignore 忽略（`!**/src/main/**` 反向规则）：提交必须显式 add 目标路径，禁止 `git add -A`。
- 全量套件 `gradle :mic-cdr:test -x generateGitProperties --offline --no-daemon` 有 7 个既有或环境失败：4 个 Spring 上下文缺 `spring.application.name` 占位符、`CdrApplicationTest` 无可运行方法、`WeiJiZhiServiceImplRzTest` 2 个危急值文案断言。判新增失败时先对照这 7 个。

## 证据与边界

- 以上转录自 DFHIS-33362 交付会话（2026-11-30）的自存记录与该单 `PRD_AND_CODE_ANALYSIS.md` 验证表（`evidence/01-baseline-dbIT.log`、`evidence/final/TEST-...JianYanBgZuoFeiScopeDbIT.xml`、`evidence/07-full-test-final.log`）；沉淀轮未读源码、未重跑。
- 现场发布线未核实；交付会话结论为 15.3 / SP 线对应代码段一致、可干净 cherry-pick，未在本技能复核。
- 相关技能：`dfhis-critical-value-consistency`（危急值按报告单号判重）、`dfhis-java-unit-test-guide`（单测门禁与定向直跑兜底）、`dfhis-lis-report-writeback`（LIS 报告回写全链路、HIS 校验清单、统一 SQL 异常文案与现场补传口径）。
