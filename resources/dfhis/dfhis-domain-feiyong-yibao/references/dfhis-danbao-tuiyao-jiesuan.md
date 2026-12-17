---
name: dfhis-danbao-tuiyao-jiesuan
description: DFHIS 门诊收费结算前医嘱校验与担保退药±行账本模型。用于"待结算列表存在数量已变更的医嘱"误拦/漏拦、checkMenZhenYiZhuBeforeJieSuan 数量校验、担保病人退药负行净额等价、yizhufybh 同号负兄弟冲减、shouFeiBz 未收费口径、请求重复 yiZhuFyId、核销选择集 ChuFangYiZhuServiceImpl.yiZhuJs、quanTuiZsBz 全退跳过失灵等需求或排障。来源 DFHIS-32985（2026-11-01，宁远县人民医院，hotfix-DFHIS-32985）。
---

# 门诊结算前医嘱校验：担保退药±行账本与数量净额等价

## 账本模型（担保退药 = 追加负行，正行不动）

- 退药不回改正行数量：按同 `yizhufybh` 追加负量行（yizhufybh 指向原正行 id），正行 `shuLiang` 原值保留（TAPD 决策口径）。落码锚点 `FaTuiYaoAppServiceImpl.newYiZhu/newYiZhuFeiYong`：数量 negate()、tuifeibz=1、shoufeibz=0、自有新 yizhufyid、bh 继承原行、挂独立退药医嘱。对称事实：**正行落码 bh=自身主键**（ApplicationServiceImpl:1600、PiShiGuanLServiceImpl:835），不存在多正行共用 bh。
- 担保病人待结算查询（df-mic-lc-menzhen `MzYiZhuFYDslRepositoryImpl`）**故意带出负行**，因此待结算列表展示/提交的数量常是"正行 − 未收费退药量"的净额；医保传参侧 DFHIS-22239 已确立按 yizhufybh 净额合并滤 0。
- **勿恢复 BFF 注释合并块**：df-bff-guahaosf `ShouFeiServiceImpl.getListWeiShouFeiYiZhuByBingRenId` 里有一整段被注释的"负行按 yizhufybh 合并进正行、净额≤0 移除"代码（DFHIS-22239 当日 77494e7e 加入→1753f6e7 修序→15abc519 整段注释，注释原因未写）。DFHIS-32985 讨论已否决恢复方案：恢复会让待结算列表不再带负行，与担保±行 TAPD 决策（负行须随结算一起核销 shoufeibz）正面冲突，回到"担保退药后仍收药品费/负行无法核销"，且管不住 #37 插件侧的净额化。在 BFF 看到该注释块不要当"被人注释掉的修复"恢复。
- 高危现场变量（T1，未完全实锤）：宁远 #37"收费结算前"锚点插件会把 `jieSuanParams`/`dtoFeiyong2List` 整体净额化（现场有插件 1.934s 出参日志，插件配置在客户库不可见）——现场"数量已变更"类拦截先辨清请求量是谁净额化的，再定位校验端。
- 表/仓库事实（只读实证）：`df_lc_menzhen.mz_yizhufy` 有 `idx_mz_yizhufybh` btree 索引（另有 PK yizhufyid、idx yizhuid、两个 chufangid 索引），按 bh IN 批查走索引无需 DDL；派生查询 `findByYiZhuFyBhIn(List<String>)` 既有（`MzYiZhuFYRepository`）；`shuLiang` 实体与 DTO 均为 BigDecimal。

## 第 4 条数量校验：二值接受集（DFHIS-32985 修复口径）

`MzYiZhuFyServiceImpl.doCheckMenZhenYiZhuBeforeJieSuan` 数量校验自 DFHIS-32985 起为二值接受集（分支一原逻辑逐字保留）：

1. **分支一（原逻辑）**：请求 `shuLiang` 与 DB 行原值 `compareTo == 0` 放行；行 `shuLiang == null` 仍判失败。
2. **分支二（净额等价）**：行存在同 bh 未收费负量兄弟（`shuLiang < 0` 且 `shouFeiBz ≠ 1`，**null 视为未收费**）且请求量 == 行值 + 负兄弟代数和时放行，输出含 yizhufyid/bh/行值/负行 id 清单/代数和/请求量的 warn 日志；两分支均不中抛原文案"待结算列表存在数量已变更的医嘱,请确认后重新发起结算"。

要点与陷阱：

- **防重复计入**：负行本身作为请求行出现在结算列表时，其数量已单独立项，必须从兄弟净额中排除（按"该 bh 对应请求行 id 集合"过滤，请求行自身 bh 由 DB 行反查）；否则同一笔退药被冲减两次（如请求同时含正行净额 0 与负行 −1 时必须拦）。
- **已收费负行不计入**（`shouFeiBz=1` 的退药已结算过）；负行作为请求行自身走分支一（−1 vs −1）。
- **分支二不加 tuifeibz 条件有数据依据，勿"安全起见"收紧**：只读实证（df_lc_menzhen）未收费负行中 tuifeibz=null 的减收类行 bh 不指向正行，故"同 bh 未收费负量兄弟"集合就是退药负行，再加 tuifeibz=1 过滤无必要也无收益。
- **请求侧 toMap first-wins**：请求 list 重复 `yiZhuFyId` 旧行为是 `Collectors.toMap` 无合并函数抛 `IllegalStateException`（JDK11 真实 DTO 实证）；DFHIS-32985 起改 first-wins 合并 + warn（保留首个）。DB 行侧 yiZhuFyId 是主键，无此风险。
- 兄弟数据必须装配自 **DB 行**而非请求报文（防前端口径影响校验）；数量比较一律 `BigDecimal.compareTo`（1.0 与 1.000 等价），勿用 equals/新造比较逻辑。
- 零改动红线：校验 1/2/3、全部报错文案、BFF 仓、`ChuFangYiZhuServiceImpl.yiZhuJs` 核销选择集；`zhuanYiBaoJsBz=1`/`quanTuiZsBz=1` 跳过路径在调用方不在本 service。

## 开放风险（后续需求/回归必查）

- **核销选择集未扩展**：分支二放行负行净额后，负行是否会永久滞留待结算/核销集合未闭环——后续单据须实测核销链（`ChuFangYiZhuServiceImpl.yiZhuJs`）。
- **T4 quanTuiZsBz 旁路失灵**（全退未跳过普通结算校验）视读码结果单独立项。
- 实现回执与单测基线：`~/workspace/yunxiao/DFHIS-32985/DFHIS-32985-impl-receipt.md`；16 场景矩阵见 `MzYiZhuFyServiceImplDanBaoTuiYaoJieSuanCheckTest`（不连库，ReflectionTestUtils + Mockito mock 仓储；净额映射值为私有类 `DanBaoTuiYaoNet`＝代数和+负行 id 清单，为满足 warn 日志要求的有意偏差）。

## 关联

- 单测技巧（@Slf4j 日志断言、Mockito 空集合默认值陷阱、testcp.txt 定向 javac+JUnitCore）见 `dfhis-java-unit-test-guide`。
- 同入口 `checkMenZhenYiZhuBeforeJieSuan` 的医保结算组一致性口径见 `dfhis-yizhu-kaili/docs/menzhen-yizhu-feiyong-yibao-consistency.md`。
- 担保数据前端/E2E 配方见 `dfhis-lvsetd-danbao-e2e-recipes`（绿通担保，另一业务线）。
