---
name: dfhis-tuifei-shenqingdan-jifeibz
description: 诊断、修改或评审 DFHIS 门诊退费消息投影与申请单中心回清链路。覆盖 OMP_Z03 全量投影 vs 负明细过滤、checkTuiFei 按医嘱正负配平、yj_jianyansqd jifeibz/kezhixbz 滞留导致退诊被阻、16.1 revert 未同步 15.3 SP20 的跨版本线回归漂移（DFHIS-32636/32749/32884）、全退入口取数不对称（menZhenQt 按负结算取数只投影负明细）、体检退费消息保持、存量滞留申请单核验式修复 SQL。触发词：退费后申请单未退费、申请单无法退诊、jifeibz 不清零、kezhixbz、退费消息、OMP_Z03、负明细过滤、filterBenCiTuiFei、checkTuiFei、检验申请单退费、全退重收、menZhenQt、全退只发负明细、负结算、消息正常消费但状态没回清。
---

# 门诊退费消息投影与申请单退费标志（jifeibz）回清链路

来源：DFHIS-32884（阿勒泰地区中医医院/哈医院，2026-10-25，缺陷）。上游历史 DFHIS-32636、DFHIS-32749。修复点在挂号收费 `df-mic-jj-menzhen`，症状出现在申请单中心 `df-mic-shengqingdan` 消费端。

## 症状与链路

症状：门诊申请单（检验/检查）收费后整单退费，医生站、医技界面均显示"已退费"，但申请单中心 `df_shenqingdan.yj_jianyansqd.jifeibz/kezhixbz` 滞留 1，退诊被"申请单未退费"拦截。

链路（行号为 15.3 SP20 分支 `release_2.15.3_SP20_261013`）：

1. 退费执行（全退重收 Path1 / TCC 整单全退）：`ShouFeiServiceImpl.java:2398/4737`
2. 消息构造：`FeiYongServiceImpl.menZhenTfMessage(List…)`（`FeiYongServiceImpl.java:1663-1699`）组装 OMP_Z03
3. 消费判定：`df-mic-shengqingdan` 的 `mic-lc-shenqingdanzx listener/MenZhenFyListenter.java:60-90、94-123`，`checkTuiFei` 要求**同一医嘱正负数量合计=0** 才认定全退（2020-08-31 以来的稳定语义）
4. 回写：`ShenQingDanProcessor.java:190-201` → `JianYanSqdServiceImpl.menZhenZuoFei`（`:1936-1946`）置 jifeibz=0/kezhixbz=0；全退判定不满足则整段跳过

业务口径：

- 全退重收模型：整单退费后原医嘱作废，医生站显示"已退（新开立）"的未收费新医嘱。
- 材料费（feiYongLx=5、xiangMuLx=4）行挂 `yiZhuId=yuanYiZhuId`（原医嘱），计入同一医嘱配平（`FeiYongServiceImpl.createYiZhuMx:4155`）——配平是按医嘱不是按费用行。
- 16.1 线退费走 TCC 配对投影（DFHIS-30726 重构），15.3 线不具备该写入器配套，两条线消息构造实现不同但配平语义一致。

## 全退入口取数不对称（DFHIS-32884 评审第 1 轮代码核实；静态推断，现场是否走该入口待确认）

两条全退入口的消息取数形态不同，删除 32636 过滤只修复第一条：

- **Path1 全退重收**：`ShouFeiServiceImpl.menZhenTfMessage:2398` 按重收结算取费用，正负行同列 → 去掉过滤即恢复配平（hotfix 覆盖的路径）。
- **`/menZhenQt` TCC 整单全退**：`ShouFeiController:1430 → MenZhenSfJsApplicationServiceImp:1152 → ShouFeiServiceImpl.menZhenQt:4528`。`FeiYongServiceImpl.menZhenQt:4570-4578` 只把负数量明细写入**新负结算**（原正行留在原结算、仅置 chongXiaoBz=1）；随后 `ShouFeiServiceImpl:4737-4739` 用负结算 ID 调 `menZhenTfMessage(jieSuanId,…)`，`FeiYongServiceImpl:1654-1656` 按该结算查费用 → 消息天然只含负行，`checkTuiFei` 同医嘱合计<0，jifeibz 仍不回清。该形态与 32636 过滤无关，仅移除过滤救不了这个入口；现场若走该入口，需按本次退费对应关系补齐原正明细（不动消费端协议），或举证该入口不在验收范围。

测试盲区：`FeiYongServiceImplTuiFeiMessageProjectionTest:54-55` 把正负行直接放在同一费用主行下，未覆盖"原/负结算分离"的真实写入形态，绿测不能反证该入口问题。全退消息测试要从写入过程出发（保留结算分离形态）断言 OMP_Z03 配平与消费端回清。

## 根因：跨版本线回归漂移

DFHIS-32636（c954e469a，2026-10-08 合入 15.3 SP20）给 `menZhenTfMessage` 加了 `filterBenCiTuiFeiMessageFeiYong2/1`（`:1773-1797`）——消息只投影"负数量且 shouFeiRq2 非空"的本次退费明细。整单全退时消息只含负行，同医嘱合计必<0，`checkTuiFei` 判定失败，jifeibz 永不清零。

16.1 线已整体 revert（3824484cd，32636 终审结论"保持还原后的原有逻辑"），DFHIS-32749（f9b22d421）恢复体检退费消息；但还原只覆盖 16.1/主线与 SP15 现场，**未同步 15.3 SP20 分支**。公司环境（16.1）测试正常、SP20 现场出问题，就是这个线间漂移。

错误做法：看到"公司环境正常"就怀疑现场配置/数据，或只按表象给申请单表做兜底翻转。

正确做法：同一症状先核对现场的版本线与构建内容——16.1 revert 的修复对 15.3 SP20 及其它维护线**必须逐线核对是否拿到等价提交**（判法见 `his-release-merge` 的 patch-id/逐文件核对）；跨线 revert 类变更交付时要列全部在维护版本线清单。

## 排障顺序（症状"退费消息正常消费但申请单状态没回清"）

1. 先确认部署 jar 的版本线与构建日期：版本号串可能滞后（哈医院 `15.3_SP20_260926_3` 实际含 10-08 合入的 c954e469a）——判据是 jar 内 `FeiYongServiceImpl` 是否含 `filterBenCiTuiFei`，不是版本号字面。
2. 若 jar 不含过滤（构建早于 10-08），转查申请单中心 OMP^Z03 队列绑定是否缺失（宁远案例模式：医生站翻"已退"只证明 lc 消费者队列正常，不证明申请单中心队列收到）。
3. 再核消息配平：`mz_feiyong1/2` 同医嘱正负合计（`jiluly not in ('2','3')` 排除作废/转住院）。shoufeifs=61 只排除分组缺失。16.1 线（revert 后 + 32749）TCC 配对投影有残余空洞：`buildMenZhenTfMessageFeiYong2List` 只在 `originalFee != null` 时补发原正记录，`originalFeeMap.get(tuiFeiYongMxId)` 匹配不到时消息只含负行、同样不配平——16.1 现场出现同症状先核这处配对 guard（DFHIS-32884 会话代码核实，尚无现场案例）。
4. 退诊被阻先分清拦截端：BFF `tuiZhenJc` 费用/医嘱拦截规则问题见 `dfhis-outpatient-tuizhen`（DFHIS-32580）；申请单 jifeibz=1 滞留走本技能链路。

## 修复口径（DFHIS-32884，hotfix-DFHIS-32884）

- 移除 `menZhenTfMessage(List…)` 两处过滤调用，恢复直接遍历 `newFeiYong1List/newFeiYong2List` 的全量投影；删除两个静态过滤助手——对齐 16.1 revert 后终态与 2020-2026 长期稳定语义。不向 15.3 移植 30726 TCC 重构（缺写入器配套，hotfix 场景风险高）。
- 体检消息块（jiLuLy=3，DFT_Z05）使用未过滤列表，保持 32749 行为不动，测试回归（`ShouFeiServiceImplTiJianTuiFeiTest`）。
- 32636 的过滤单测（`FeiYongServiceImplTuiFeiMessageFilterTest`）改写为全量投影断言，并新增"同医嘱正负合计=0"配平断言。
- 存量滞留 SQL 核验式翻转，禁止批量：备份 → 对照收费侧 `mz_feiyong1/2` 正负合计=0 核验确已全退 → 翻转 → 复核（32636 教训"逐笔核对不批量翻转"；写法规范见 `dfhis-data-change-sql`）。
- 消费端（df-mic-shengqingdan）不动；32636 建议的"逐行隔离+告警+死信"另行立项。
- SP20 线其余在用医院同受影响，后续 SP 出包需包含本修复。
- **修复必须落到客户所在发布线（2026-11-04 补正，已闭环）**：只推 hotfix 分支不算修复落地。SP20 tip 曾到 `3fce49db8`（11-03）仍带两处过滤调用、hotfix `511b6e13d` 未合入；用户要求直接合入（原话"你得想办法修复问题，不要废话"）。合入判据与流程见 `his-release-merge`「正向合并：缺陷 hotfix 分支合入客户所在发布线」。本次执行结果：隔离 worktree `code/df-mic-jj-menzhen-sp20` 上 `git merge --no-ff hotfix-DFHIS-32884` 零冲突，合并提交 **`39b3da5f7`**，合后 `filterBenCiTuiFei` 计数=0；在**合并后**代码上重跑定向单测 **10/10**（JDK11 + Gradle 6.8.3；基线坏测试 `HouZhenSjSzServiceImplTest` 缺 mockito 导入挡 compileTestJava，临时移出→测完移回，`git status` 干净）；已推 `release_2.15.3_SP20_261013` `3fce49db8`→`39b3da5f7` 并远端回读 `is-ancestor 511b6e13d` 成立；云效评论 24048111 + 服务端变更字段追加合并记录。
- **开放环（本条之后接手先做）**：① SP20 出包含 `39b3da5f7` 的包并在现场重放（整退→jifeibz 回清→退诊放行）；② 存量滞留行按数据变更 SQL 核验式修复。本次直接推共享发布分支、未走 MR，回退只需 revert `39b3da5f7`；团队若规定发布线必须走 MR，下次改开 MR。

状态（2026-10-26 独立评审第 1 轮时点，结论 ORCA_REVIEW_VERDICT: changes_requested）：hotfix-DFHIS-32884 已推进到 511b6e13d（8e9f3dfb1+511b6e13d，基线 beb613951，4 文件 +182/−173），定向单测 10/10（评审核对过 JUnit XML），云效已有评论（23826660 保留待办）。未决两件事：① P1 `/menZhenQt` 全退入口未被修复覆盖（见"全退入口取数不对称"节，待原实现方逐条回应或现场取证推翻）；② P2 现场证据缺口——SP20 主路径复现、现场部署包 jar 取证、存量滞留 SQL 演练均未做，在此之前"现场根因已闭环"只能表述为待部署包与消息证据确认。接手读归档 `/Users/jianzhu/workspace/yunxiao/DFHIS-32884/`。

## 关联技能

- 同一条 OMP_Z03 链上“医嘱表 `shoufeibz` 未随成组退费回落、医生站显示已收”的另一症状：`dfhis-chengzu-yizhu-shoufei-zt`
- 退诊拦截端规则（BFF tuiZhenJc/参数/自动删医嘱）：`dfhis-outpatient-tuizhen`
- 跨版本线合并与"已包含"判定：`his-release-merge`
- 存量修复 SQL 写法：`dfhis-data-change-sql`
