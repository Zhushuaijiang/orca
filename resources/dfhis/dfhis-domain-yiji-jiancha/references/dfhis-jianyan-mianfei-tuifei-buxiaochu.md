# 检验免费项目退费不撤销申请单（DFHIS-33560）

## 场景

住院退费（病区退费、退费申请审核、医技单笔及批量退费）走 `df-mic-shengqingdan` `JianYanSqdServiceImpl` 的 Seata TCC 费用全退链：`jianYanFyQtClTcc`（一阶段置 `cheXiaoBz=1`）→ `jianYanFyQtClCommit`（二阶段 `zhuYuanJianYanMessage(list, "102")` 推 LIS 撤销）。主数据勾选「免费项目」的检验申请单也被撤销；预期免费检验不撤销、医技划价仍可执行，收费检验全退与主动停嘱/作废照常撤销。

## 已证口径

- 「免费项目」属性＝字典 `10404` 的 `daimaid='2'`，对应 `lcgy_jianyanxm.jianyanxmsx` 第 2 位（索引 1）为 `'1'`；实库核验，与界面展示顺序无关。
- 全仓退费路径置 `cheXiaoBz=1` 的唯一入口是 `jianYanFyQtClTcc`。
- 退费路径只按属性位判定（`hasMianFeiShuXing`）；门诊未收费推送用的是另一套 `isMianFeiJianYanXm`（属性位 + 未维护收费明细或收费明细总金额为 0）。两者不要混用。

## 错误做法

- 只在一阶段过滤免费单，二阶段仍按 `yiZhuBhList` 重新查库推 `"102"`：免费单又被带回通知。
- 二阶段只信一阶段 Redis 快照、不与查库结果按申请单 ID 取交集：快照过期或串分支时通知错单。
- TCC 快照 Redis key 只用 `xid`：同一全局事务的多个分支互相覆盖快照。
- Commit 推完 LIS 就删除 Redis 键：Seata 重试失去完成态，可能按已撤销数据再次推 `"102"`。
- 空回滚直接返回：迟到 Try 仍可写库，形成 TCC 悬挂。
- 只过滤免费属性、不过滤已撤销/已作废/非住院申请单：同医嘱多收费方式批量退费会覆盖回滚快照或误触门诊记录。
- 回滚把快照整行覆盖回去：会抹掉 Try 之后其他事务修改的无关列。
- 属性为空、长度不足或查询失败时默认按免费放过：会把收费检验的撤销静默吞掉；RPC 返回 `null` 也不能当空列表放行。

## 正确做法（已交付实现）

- 一阶段先 `filterActiveZhuYuanSqd` 排除已撤销、已作废和非住院单，再 `filterNonMianFeiJianYanSqd` 剔除免费项目。全免费或无有效住院单时不置 `cheXiaoBz`、不推 LIS；有 Redis key 时写入 `SKIPPED` 终态，收费与免费混合时只撤销收费单。
- Redis key 带 `branchId`：`SEATA:TCC:JIANYANSQD_JIANYANFYQTCLTCC:<xid>[:<branchId>]`，Try、Commit、Rollback 共用，隔离同全局事务的多分支快照。
- Commit 的 `resolveCommitNotifyJianYanSqdList`：有快照时按申请单 ID 与当前在用住院单取交集；快照过期时退化为「已撤销、未作废、住院且非免费」。推送成功后写 `COMMITTED` 终态而不是删键。
- 终态分工：Try 遇 `ROLLEDBACK`／`COMMITTED` 短路；Commit/Rollback 对 `SKIPPED`／`COMMITTED`／`ROLLEDBACK` 短路。空回滚写 `ROLLEDBACK` 阻止迟到 Try，Rollback 也必须识别 `COMMITTED`，避免已提交后又被回滚。
- 回滚按申请单 ID 重查当前行，只还原 `cheXiaoBz`、撤销日期、撤销人、撤销人姓名、`beiZhu` 五个字段，再写 `ROLLEDBACK`，不整行覆盖并发修改。
- 主数据查询按 500 个 ID 分批；`ResponseMessage == null`、错误载荷或 `null` 数据都抛错中止。属性空、长度不足、第 2 位非 `'1'` 按收费处理；查不到项目按原逻辑撤销。
- Try 修改后显式 `saveAll`；备注拼接先判空，避免写入 `"null费用全退撤销申请单"`。

## 验证与交付

- 首版后独立评审检出 Commit 删键、空回滚防悬挂、在用住院过滤及 RPC 空响应等缺口。终版 `JianYanSqdServiceImplTest` 28/28（16 既有 + 12 新增），关联套件 48/48；特性分支与 16.1 合并副本双跑通过，`bootJar` 成功。Gradle 6.8.3 + Zulu JDK 1.8.0_504。
- 首版 `f0edfbcf`，评审修订 `d3e77fc7`（`feature-DFHIS-33560`）；两笔已合入 16.1，`RC_2.16.1_250514` 远端 tip `93a1de8a` 回读一致，钉钉通知成功。
- 云效大白话 `25002794`、首版交付 `25000641`、评审验证及合线评论 `25001338`，已转开发测试。15.3／SP20_XJGL 尚未合线；部署后仍需现场复验免费检验退采血费后可执行、收费检验全退照撤、主动停嘱照撤。

来源：DFHIS-33560（2026-12-13 交付及独立评审）。关联：`dfhis-tuiyao-qingling-chain`、`dfhis-lis-report-writeback`。
