---
name: dfhis-tuiyao-qingling-chain
description: 历史副本，已并入 `dfhis-domain-yaoku-weicai`（`references/dfhis-tuiyao-qingling-chain.md`），不再作为新任务的直接入口。病区退药→请领（退药单保存报错「病区医嘱请领单列表不能为空」、退药单/请领单生成、saveZhuRiLjTy、shengChengQingLingByLinYaoDh、领药单号、zy 退药分摊、待请领列表卡顿、请领弹窗竞态、可退数量误报、停嘱自动退药上游、取消退药可退数量翻倍 ketuisl 幂等回补、药品请领截止时间）类需求请加载领域母技能并按索引读取。
---

> **已并入 `dfhis-domain-yaoku-weicai`**（合并目标文档：`dfhis-domain-yaoku-weicai/references/dfhis-tuiyao-qingling-chain.md`）。2026-12-08 技能库整理：两处为同一技能的两份分叉拷贝——目标含 DFHIS-32903/33049/33047/33122/33208（请领列表抢序列号行锁、请领弹窗竞态、打开不自动查询、可退数量误报、停嘱自动退药上游），本副本独有的 DFHIS-33363「取消退药可退数量翻倍 / ketuisl 幂等回补」已并入目标。退药→请领需求请加载 `dfhis-domain-yaoku-weicai` 并按其索引读取；本文件保留为只读副本，不再更新。

# DFHIS 病区退药→请领链路口径

## 链路地图（逐日累计退药保存）

前端（病区护士站）→ `POST /winbff-linchuangzy/yiZhuZx/saveZhuRiLjTy` → **df-winbff-linchuangzy**（BFF，不改）：

1. `saveZhuRiLjTy(List<DTO_YZ_YiZhuZx> listTyJl)` 逐条校验可退数量（tuiYaoSl、baoZhuangLiang 换算、zuiXiaoDwKtSl 最小单位可退量）。
2. `yiZhuZxApi.saveZhuRiLjTy(zhuRiLjList)` → **df-mic-lc-zhuyuan** `YiZhuZxServiceImpl.saveZhuRiLjTy`，插入逐日累计退药执行记录，返回**领药单号 lingYaoDh**。
3. `yaoPinQlApi.shengChengQingLingByLinYaoDh(lingYaoDh)` → **df-agg-zhuyuanyz** 生成请领申请单。
4. BFF 把退药数量分摊回每条执行记录（`tuiYaohuiTianLingYaoDh`、`tuiYaoGeiYaoFsTuiFei`）。
5. 请领最终落到药房 **df-mic-yaokufang** `YiZhuSqdController#bingQuYiZhuQl(@Size(min=1, message="病区医嘱请领单列表不能为空") List<DTO_YF_YiZhuSqd>)`。

## 缺陷模式：静默 continue + 空请领 + @Size 校验（DFHIS-32631 根因）

- **现象**：护士站保存退药单报"病区医嘱请领单列表不能为空"，报错文案来自药房服务校验，极易误导去药房仓找问题。
- **根因链**：lc-zhuyuan 处理执行记录时，原执行记录 `dangQianZt != "1"` 的分支**静默 `continue` 跳过插入却仍返回新领药单号** → BFF 拿着空结果继续调 agg 生成请领 → 申请单为空 → 空调用 `bingQuYiZhuQl` 被 `@Size(min=1)` 拦截。
- **定界方法**：报错文案是哪个服务的 `@Size/@NotEmpty` message，就先定位该校验点，再沿 Feign 调用链**反向**追到第一个产生空集合的环节；不要在报错文案所在仓改表象。

## 修复口径（hotfix-DFHIS-32631，两仓，不改前端/契约/构建文件，无数据变更）

- **df-mic-lc-zhuyuan `cb1567b7`**：`saveZhuRiLjTy` 零插入时抛业务异常（消息含药品名，提示刷新后重试），事务回滚；**部分可退保留 DFHIS-29612 语义**（只拦"整单零插入"，不拦"部分条目可退"）。
- **df-agg-zhuyuanyz `0b7d3e1`**：`shengChengQingLingByLinYaoDh` 对空执行记录/空申请单抛明确业务异常，不再空调用 `bingQuYiZhuQl`。

## 验证证据模板

- df-mic-lc-zhuyuan：`ZhuRiLjTuiYaoGuardTest`（零插入抛异常/含药品名/部分可退放行）。
- df-agg-zhuyuanyz：`ShengChengQingLingKongGuardTest` + 既有 `YaoPinQlServiceImplTest` 回归。
- JDK 11 + Gradle 6.9.4；隔离 worktree 构建的 generateGitProperties/QueryDSL generated churn 坑见 [[dfhis-java-unit-test-guide]]。
- 护士站药品请领勾选草药拆组（独立分类毒）：见 `dfhis-qingling-caoyao-dulifl`。
- 住院卫材发料/核销（本链路的下一跳）：见 `dfhis-weicai-faliao-auto-execute`。
- 同仓（df-mic-yaokufang）门诊预占库存按零售价/批号过滤与"预占库存不足"误报：见 `dfhis-menzhen-yuzhan-price-filter`。

## 取消退药可退数量翻倍：回补非幂等（DFHIS-33363，2026-11-30）

**业务口径（先排除标题误导）**：`yz_yizhuzx.ketuisl` 只有 `df-mic-lc-zhuyuan` 写入，发药回写 `updateFaYaoZt` 不改它（展开时 = 一次用量）。普通领药方式的**增量回补只有三处**：删除退药单 `huanYuanYuanYiZhuZxJlByYiZhuZxId`（BFF `processNormalSqd` 调用）、取消请领 `updateKeTuiSlByYuanYiZhuZxId`（原子加）、药房拒绝退药 `updateFaYaoZtByJuJue`（MQ 原子加）。"合并发药把整批出库量回写到执行记录"在代码里不成立。

**根因**：删除退药单时先按「原记录 ketuisl + 退药记录一次用量绝对值」回补，最后才作废退药记录，且不判断退药记录是否已作废。BFF `deleteTuiYaoDan` 无全局事务/无锁，前端两个「删除退药单」按钮无确认无防重；顺序重复删除会被申请单 `faYaoBz=6` 拦住，但**并发重复请求在前者已回补、申请单未作废的窗口内会再次回补**。152 实测：已发药 1 支，3 个并发删除请求（间隔 20ms）后 ketuisl 变 2，与客户 2 支变 4 支同机理。

**修法（单仓 hotfix-DFHIS-33363 `7be31d55`）**：仓库新增 `zuoFeiTuiYaoZxJlIfActive`（`UPDATE ... SET dangqianzt='4', zhixingbz=9 ... WHERE yiZhuZxId=? AND dangqianzt<>'4' AND zhixingbz<>9`，返回影响行数），Service 先条件作废抢占回补权再回补；已作废者抛业务异常、零写入。PG READ COMMITTED 下到 UPDATE 会在先的事务提交后重判条件，故并发只生效一次。**幂等锚点用「退药记录是否已作废」，不要用「ketuisl 是否已回补」。**

**验证配方（可复用）**：
- 单测对照（基线红/修复绿）：`YiZhuZxServiceImplQuXiaoTuiYaoTest`，基线 `expected:<2> but was:<4>`；含顺序重复、并发交错、两种作废形态、部分退、原记录缺失。临时回退 service 文件再编译跑同夹具即得基线红，跑完 `cp` 回来并**重新 compileJava**（否则 classes 目录残留基线实现，后续运行期验证会误跑旧代码）。
- 152 API 并发复现：本单 `e2e-152/flow-152.cjs`（probe/return/cancel/state）+ `run-round.sh`（快照→申请退药→并发删除→读状态→还原）+ `db-152.py`（state/mx/snapshot/reset，凭据从 152 环境 md 读入内存不回显）。普通药品候选执行记录用 `dangqianzt='1' AND ketuisl=yiciyl AND coalesce(lingyaofsid,'0')='0'` 过滤（152 普通领药方式是 0/NULL 而非 1）。间隔 20ms、3 并发可稳定翻倍，0/60ms 常不翻倍。
- 真实 PG 集成（不起服务、不连 Nacos）：`JpaTransactionManager` + `SharedEntityManagerCreator` + `LocalContainerEntityManagerFactoryBean`（hbm2ddl=none、PostgreSQL95Dialect、JDBC `currentSchema=df_lc_zhuyuan`），仓库 DSL 实例直接 `new` 并注入 `new JPAQueryFactory(sharedEm)`，`findById` 用 JDK Proxy 委托 `sharedEm.find`，Service 用 `ProxyFactory/TransactionTemplate` 包事务；T1 在 2 参回补方法处挂 latch，T2 即可真实阻塞在行锁上。
- 152 部署边界：`lc-zhuyuan-test` Jenkins Job `branchMode: fixed`（feature-DFHIS-31800），hotfix 分支不能部署；修复后只能按真实 Service/Repository/事务在 152 真实库验证，需写明未走 BFF 完整入口。

**同类未改点**：逐日累计/取整回补（`processZhuRiLeiJiSqd`/`processQuZhengSqd`，重复回补受一次用量封顶）、取消请领回补、药房拒绝退药回补（MQ 重投同样会多回补）。现场触发可用 lc-zhuyuan 日志「[医嘱退药数量恢复] 取消退药开始」同一 returnYiZhuZxId 出现两次且 xid 不同来确认重复删除请求。
