---
name: dfhis-jianyan-jiancha-chuyuan-jifei
description: 排查或修改 DFHIS 检验/检查报告回写链的补计费与出院豁免时使用。覆盖三方（医联智慧/KayiCloud）推送已审核报告因"病人已出院"整体失败（40001）、yiJiJiFei/yiJiJiFeiV2 调用点穷尽性分类、zaiYuanZt==2 豁免守卫、fail-closed 口径、不改 ZiDongJf 共享服务的取舍，以及现场复测先核部署包构建时间/回滚与发布线（修复只在 RC_2.16.1；现场回滚到 10-12 包后复测失败不等于修复无效）、40001 亦可能来自申请单状态前置校验 doCheckBeforeProcess（状态为待登记不可执行报告）。来源 DFHIS-32904（2026-10-28 新疆巩留医共体，feature-DFHIS-32904：jiancha 973e299 / jianyan 23d3b84，基线 RC_2.16.1_250514；2026-11-16 现场复测复盘；已并入同需求旧技能 dfhis-chuyuan-baogao-huichuan）。触发词：出院后报告回传、出院回写 40001、病人已出院 计费、zaiYuanZt、jianChaBaoGaoFromOuter、saveJianYanBg、yiJiJiFei 补计费、报告审核 医技计费、直报 补推、保底计费、KayiCloud 医联智慧 推送 40001、出院豁免、检查报告回传现场失败、申请单状态为待登记、不可执行报告操作、doCheckBeforeProcess、现场部署包回滚、门诊超声登记回传超时、JianChaDengJi processMenZhenSqd、getListYiZhuByConditions、发布后新增故障、登记超时导致待登记、60005 接口请求超时、超时重试 重复计费、LIS 检验报告补传、HIS 宕机后报告未回写、SQL执行错误、申请状态已变但报告缺失、报告重发非幂等、报告主明细核验。
---

# 检验/检查报告回写链计费 × 出院豁免（DFHIS-32904）

## 根因链（出院后报告无法回传 HIS）

三方推送已审核报告 → df-mic-waibujk 三入口（df-oapi/df-sapi 转换）→ df-agg-jianyan / df-agg-jiancha 报告回写。回写链**内嵌补计费**：检查报告保底医技计费、检验审核补录、直报补推（`aggZhuYuanFyJfApi.yiJiJiFei/yiJiJiFeiV2` → jj-zhuyuan `ZiDongJf`）。出院病人（`ZY_BINGRENXX.ZAIYUANZT=2`）在 ZiDongJf 处被抛"病人已出院"，**全局事务回滚**——三方推送整体失败，HIS 返回 `{"code":40001}`。症状是"报告回传失败"，病根在回写链内嵌的计费，不在入口/转换层。

> **2026-11-16 复核修正**：本地全仓搜索"病人已出院"只命中 `ZiDongJfServiceImpl#dangRiRcyJf` / `#tiaoZhengRcySj` 与 df-sapi `/jiFei`，**不在医技计费 `jianYiJiFei` 调用链上**；"现场 40001 = 病人已出院"仍属推断而非已证事实，必须用 HIS 侧异常栈/端点证实（见下文现场取证清单）。原 PRD 的这条根因表述不可当既定事实引用。

## 三方入口与协议链（取证）

- 推送链：医联智慧/KayiCloud → df-oapi(ESB/MagicAPI)/df-sapi 协议转换 → df-mic-waibujk（检查 `/jianCha/jianChaBaoGaoFromOuter`、`/jianCha/updateJianChaSqdZtForOuter`；检验 `/LIS/saveJianYanBg`、`/LIS/UpdateJianYanSqdZt`）→ agg-jianchagl `JianChaGlController /jianChaBaoGao`(WithTCC) / agg-jianyantmgl。
- 出院判定：`BingRenXxApi#getById(bingRenZyId)` → `DTO_ZY_BingRenXx#getZaiYuanZt()`；`ZaiYuanZtEnum`（base/df-his-api/mic-jj-zhuyuan-api）：0 在院 / 1 预出院 / 2 出院 / -1 预入院。申请单 DTO（`DTO_YJ_JianYanSqd`/`DTO_YJ_JianChaSqd`）均带 `bingRenZyId`。

## 修复口径（V2 讨论裁定，勿偏离）

1. **拦截层选 agg 调用点，不改 ZiDongJf**：ZiDongJf 是共享服务，改它会波及在院补费/接收登记/退费等全部调用方。
2. **豁免仅 `zaiYuanZt==2`**：与 ZiDongJf 硬编码 `==2` 拦截口径镜像对齐；预出院（1）不豁免。用 df-his-api `ZaiYuanZtEnum.CHUYUAN`，不裸写数字。
3. **fail-closed**：`BingRenXxApi.getById(bingRenZyId)` 查无记录或调用异常一律**照常计费**+warn 日志；只有明确查到 zaiYuanZt==2 才跳过。fail-open 会把查询抖动放大成漏费。
4. **在院（0）/预出院（1）行为完全不变**；跳过计费时仍照常回写申请单状态与报告内容。
5. 守卫收敛为单一私有 helper `shouldSkipYiJiJiFeiForChuYuanBingRen(...)`，多处调用点共用，防拷贝漂移。跳过时 log.info 携带申请单号/医嘱号/bingRenZyId/实际 zaiYuanZt/需求号。

## 调用点穷尽性（两仓 8 处已分类，勿凭"已核实"当穷尽）

- **A** df-agg-jiancha `agg-jianchagl-service/.../stratege/impl/JianChaBaoGao.java` `processZhuYuanSqd`：TCC 医嘱状态更新后、无条件保底 `yiJiJiFei(yiZhuIdList)` 前。
- **B** df-agg-jianyan `agg-jianyantmgl-service/.../service/impl/JianYanServiceImpl.java` `jianYanSqdBaoGao`（~601 行）：审核补录 `yiJiJiFei(yiZhuBhIdList)` 前。
- **C** 同文件 `saveJianYanBg(DTO_WB_JianYanBg)`（~908 行）：直报场景补推 `yiJiJiFeiV2` 前。
- 其余 5 处 `yiJiJiFei` 属接收（jianYanSqdJieShou，含 yiJiJiFeiV2）/检查登记（JianChaDengJi、JianChaServiceImpl）/条码（shengChengTm）链路——出院病人走不到，**不挂守卫**。
- 不改清单（勿顺手"修"）：检查/检验预约、检验退单 `jianYanSqdTuiDan`、检查退单、门诊取消报告 `tuiDanAfterCancelBaoGao=1` 退单链——出院场景保持现状。取消审核链（`jianYanSqdQuXiaoBg` / `JianChaBaoGaoCancel`）已核实无计费与出院校验，预期出院可走通：交付时用测试证据验证，不预先改动。
- 反查命令：`rg -n 'yiJiJiFei' lc/df-agg-jianyan/agg-jianyantmgl-service/src/main/java lc/df-agg-jiancha/agg-jianchagl-service/src/main/java`，逐处按"是否报告回写链"分类。

## 交付注意

- 出院且未计费的申请单将保持"已出院+未计费"（不补录、不退费）——需求原文口径，代码域无稽核任务（已反查），但需显式知会财务方有线下稽核时提前打招呼。
- 依赖注入：JianYanServiceImpl 已有 `zybingRenXxApi`（`com.df.cbhis.mic.jj.zhuyuan.api.BingRenXxApi`）；JianChaBaoGao 为 `@Component` 需新增注入。DTO：`DTO_ZY_BingRenXx.getZaiYuanZt()`。
- 单测 4 路径：zaiYuanZt=2 跳过且状态照常 / =0 照常计费 / =1 照常计费 / getById 空或抛异常 fail-closed。mock 未打桩的 Feign 返回 null 会 `orElseThrow` NPE，见各仓测试 setUp 全量打桩要求。
- 线上根因由代码链路+三方日志 40001 推导，本地 15/15 单测绿；三方通道真实报文联调由开发测试阶段承接。
- 仓库：`gitlab.df-mic.com df-his-backend/lc/df-agg-jiancha`、`lc/df-agg-jianyan`（纯服务内逻辑，无 df-his-api 契约变更）；PRD 与代码分析归档 `~/workspace/yunxiao/DFHIS-32904/PRD_AND_CODE_ANALYSIS.md`。注入现状：agg-jiancha `JianChaSqdDelegate` 已注入同类 `hospitalPatientApi`，`JianChaBaoGao` 策略类需新增注入。
- 定向验证：JDK8 定向 javac + JUnitCore（agg 仓整仓测试受既有坏测试限制时退化定向验证，DFHIS-32914 经验）；用例覆盖出院跳计费 + 在院照常计费 + 取消审核。

## 现场复测与发布线核验（2026-11-16 实战更新）

**交付状态（2026-11-16 更新）**：原修复先进了 `RC_2.16.1_250514`（jiancha `40c05e0` = `973e299` 的 cherry-pick；jianyan `af3cd44`）；同日按用户授权把兼容性修复与原需求提交补齐并推送到 15.3 / 16.1 / SP20 三条线（jiancha、jianyan、zhifu、waibujk；`df-his-api` 推 dev），agg 仓的 dev/test 线不在本次授权范围。**RC 已合入 ≠ 现场已发布**；引用任一条线"含/不含"结论前先回读该线远端 tip 与制品，不要沿用旧快照结论。

**判"某包是否含修复"只看 committer/合入时间与实际制品，不看 author 日期**：`973e299` author 是 10-28，但落进 RC 的 committer 时间是 **2026-11-02 19:45**——用 author 日期会把 10-28～11-02 之间构建的包误判成"已含修复"，进而把部署问题错当成代码问题。

**修复生效判据要三件套齐全（2026-11-04 内部环境实证）**：① 日志命中 `[DFHIS-32904]出院病人检查/检验报告回写跳过保底计费`；② 申请单状态落到 580（已审核）；③ 收费标志=0 且报告已落库。只有日志命中、没有库内状态与收费标志，不算验证通过；只有代码在分支上、没有运行日志，也不算。

**现场事实链**：11-13 18:54 病理报告回传仍 40001；11-13 下午版本更新后**门诊超声登记状态回传超时**，11-14 全天数据未回传；11-14 现场把 agg-jianchagl/agg-jianyantmgl **还原到 10-12 包**后门诊超声恢复正常。现场所述回滚目标 10-12 早于修复 author 日期 10-28（更早于 11-02 合入 RC），若制品确为 10-12 则必然不含修复；但回滚包是否真是 10-12 仍应以实际制品核验，不能只凭日期下结论。**回滚后的复测失败不能判"修复无效"**；若现场包是 10-12 基线加其它需求，40001 仍可能是原计费拦截（未修复状态）。

**不要把"包版本没对上"当唯一结论**：内部环境守卫生效只能证明已测场景通过，不能解释现场发布后的全部异常。先分清两件事：①原出院报告问题是否已随包含修复的包发布；②同批发布是否引入**新增故障**（本次为门诊超声登记回传超时）。两条问题分别取证、分别追踪，回滚是现场止故障动作，不能反过来当作"11-13 包含不含修复"的证据。

**40001 只是全局异常包装**，同一响应至少三类来源，不能只凭 40001 归因计费：

1. 报告回写内嵌保底计费 → 出院拦截（本需求根因）。
2. 申请单状态前置校验：`JianChaBao#doCheckBeforeProcess@106` → `JianChaSqdServiceImpl#updateJianChaSqdStatusWithTCC` 抛 `IllegalArgumentException: 检查申请单[xxx]状态为[待登记], 不可执行[报告]操作`，端点 `/jianChaGl/updateJianChaStatus`。该状态断言 2021 年起就有，不是本需求引入。**但"校验代码未变"不等于"无上游回归"**：登记回传先超时/失败会让申请单停在待登记，随后推报告必然被此校验拦截。需按同一申请单串联「登记请求 → 下游医嘱查询 → 事务结果 → 后续报告请求」，先找第一个失败点，不能直接判"现场流程问题、与本需求无关"。
3. 其它未捕获异常（TCC 状态更新、`getListYiZhuByZuHao`、CDR 保存/`baoGaoDanId` 空校验等）。

**两条报告入口决定计费根因是否适用**：

- 新 TCC 入口 `/jianChaGl/jianChaBaoGao`：含保底计费；df-mic-waibujk `/jianCha/jianChaBaoGaoFromOuter` 转发到此，是真实客户生产路径（DFHIS-23841 仁安先例：`jianChaBaoGaoWithTCC` 补 `setDtoJianChaBgFromOuterReq`）。
- 旧废弃入口 `/jianChaGl/jianChaBaoGaoFromOuter`：全链无计费；OAPI 镇平样例 `customer-zhenping-jcpt-code` 的 `/jianChaSqdBgBc` 调它。走旧入口不可能抛"病人已出院"。

**现场取证清单**（先取证再改代码）：

- HIS 访问日志确认实际 URL（新 TCC / 旧废弃 / updateJianChaStatus）与 traceId。
- 同一申请单的 `BINGRENZYID` / `MENZHENZYBZ` / `YIZHUBH` / 住院患者 `ZAIYUANZT`。
- 日志 grep 三条守卫标记：`[DFHIS-32904]出院病人检查报告回写跳过保底计费`、`豁免计费守卫未查到住院病人信息`、`豁免计费守卫查询在院状态异常`；以及 `病人已出院` 异常栈。
- 版本判定技巧：现场异常栈行号与本地基线不一致（如 `updateJianChaSqdStatusWithTCC@2117` vs 本地 2164）= 现场包不是本地基线构建，先对齐版本再谈代码。
- 现场回滚若由**另一个需求回归**（如门诊超声状态同步）触发，先分清两条问题，不能把无关回归算到本需求修复头上。

## 报告内容漏存与统一聚合仓交付（2026-11-17）

**新增回归暴露的缺陷（原检验仓与统一仓共有）**：正常审核入口给报告对象设的是正常审核用的报告ID列表，而保存分支的条件只判 `jianYanBgIds`——该字段只有"取消审核"场景才有值，于是正常审核路径整段保存被跳过，报告内容不落库；取消入口反而正常。

- **为什么原测试没拦住**：原 10 例是方法级调用，审核用例还把 `jianYanBgIds` 显式置空以绕开 `saveJianYanBg(List)`；计费守卫断言全绿，保存分支却从未执行。只断言"计费 never + 状态更新"的用例不能证明报告内容保存正确。
- **正确做法**：补完整入口级回归（正常审核、取消审核各一组），断言报告内容确实被保存/落库；修复只改保存条件（同时接受正常审核标识与取消标识），保留计费守卫、状态回写、取消逻辑和聚合本地门面。
- **统一聚合仓口径**：15.3 真实交付单元是 `df-agg-service`（`git@gitlab.df-mic.com:df-his-backend/df-agg-service.git`，根命名空间），部署包 `build/libs/agg-service.jar`；其 `release_2.15.3_250515` 的 `a727411` 本就含三个出院计费守卫——源 SHA 不同不代表漏合，先读 `migration/requirement-merges/` 回执与目标源码再判断，合入流程见 `dfhis-agg-requirement-merge`。
- **验收口径**：统一包跑全量 `check` + `bootJar` + `resolvedRuntime`，核对包内 Git branch/commit/dirty=false 与 `BOOT-INF/lib` 内 API 坐标；服务编排用例不替代远段落库、事务提交和现场验收。

## 门诊检查登记回传超时（11-13 新增故障排查起点）

现场表现：更新后门诊超声登记状态无法回传，三方侧 60005「接口请求超时」；11-14 全天数据未回传。

- 现场超时栈落点：`JianChaDengJi#processMenZhenSqd@135` → `menZhenYzApi.getListYiZhuByConditions(mzYiZhuKlReq).orElseThrow()`（按成组医嘱 ID 找检查），之后才更新费用状态。行号与本地基线对应，作为定位线索，仍需现场包与完整调用栈确认。
- 优先追下游：门诊医嘱服务响应、数据库查询/锁等待、连接池、发布后依赖兼容性。**只比较聚合服务源码或调大超时配置不足以定位。**
- 「下游到底收到没有」三分支判别：同一笔脱敏申请单在正常版本与异常版本各跑一次，记录 `getListYiZhuByConditions` 的请求条件/耗时/返回条数——**下游没收到请求**→查 Feign 声明、服务发现、连接池；**收到但超时**→查 SQL 执行计划、锁等待、返回数据量；**快速返回空**→查空组医嘱语义与 `orElseThrow` 处理。先定位到分支再谈改法。
- 方法：取「更新前正常包 / 11-13 异常包 / 回滚包」的**实际制品**（构建时间、提交号、产物内容）做差异核验；按同一申请单串「登记请求 → 下游医嘱查询 → 事务结果 → 后续报告请求」，找第一个失败点。不能单凭回滚日期或分支源码推断包内容；**同批发布的其它需求（如检查预约自动执行类改动）只是排查候选，不能直接当根因**，必须以制品提交号为基准。
- **修复纪律**：只修首个失败点，再恢复后续状态链。不给 40001/60005 加超时重试（登记与费用更新非幂等，无条件重试可能重复执行；只有业务幂等且能证明请求未执行时才可有界重试）；不放宽「待登记不可执行报告」的状态校验、不动出院豁免守卫来掩盖登记故障；`orElseThrow` 会把根因包装成泛化的 60005，修复方向是让失败可诊断（明确业务结果或可定位错误），不是吞异常。
- 发版线是否存在某段代码用 `git ls-tree -r`（不带 `-r` 只列顶层树，按文件名 grep 必空，会造成"各线 0 命中"的假阴性）；或直接用 worktree `git ls-files` 的精确路径核对。
- 结果记录口径：「原问题未验收，新增登记回传故障待定位」，不得标记已解决。

### 2026-11-16 已定位（artifact 级证据闭合，与本需求修复无因果）

根因＝**共享 API 依赖版本错配 → 类路径空洞 → Feign 解码失败被框架包装成「接口请求超时」**：

1. DFHIS-32704（debb6847，2026-10-30，仅进 df-his-api origin/dev）给 `mic-lc-menzhenjz-api` 的 `DTO_MZ_YiZhuFy` 新增 `List<DTO_MZ_HaoCaiBangDingMx> haoCaiBindMxList` 并新增对 `mic-ykf-jichuyw-api` 的编译依赖；新类随 ykf 3.0.0-SNAPSHOT 发布。
2. 客户端 `agg-jianchagl-api/build.gradle` 自 2024-12 起钉死 `mic-ykf-jichuyw-api:3.0.1-SNAPSHOT`（changing=true）；而该模块实际发版版本是 3.0.0-SNAPSHOT，仓库历史从未发布 3.0.1 → 3.0.1 是 2024-07-15 冻结的旧制品（jar 内无该类），但 3.0.1 > 3.0.0，Gradle 冲突解析永远选它。服务端 `mic-lc-menzhenjz/build.gradle:62` 的 3.0.1 依赖被注释，走 3.0.0 传递依赖（有该类，序列化正常）——两侧不对称。
3. 10-30 之后任何一次 agg-jianchagl 重构建都会引入；11-13 现场更新即触发。运行时：`/jianChaGl/updateJianChaStatus` → `JianChaServiceImpl.process` → `JianChaDengJi.processMenZhenSqd` 的 `menZhenYzApi.getListYiZhuByConditions` → Jackson `canDeserialize` 解析 `ResponseMessage<List<DTO_MZ_YiZhu>>` 抛 `TypeNotPresentException` → `no suitable HttpMessageConverter found` → `DecodeException` → 框架包装 `BusinessException("接口请求超时")`。异常本身即证明现场客户端拉到的是含新字段的 menzhenjz-api 快照；采样窗口真实 SocketTimeout/RetryableException=0，60005 是误报。
4. 下游连锁：登记回传失败 → 申请单停留「待登记」→ 后续报告推送被状态校验拦截 → 三方看到 40001。回滚旧包后解码异常归零（Pod 切换 21:24-21:29 本地）。
5. 修复方向：各消费方钉死的 3.0.1-SNAPSHOT 改为实际发布版本；发布前 `unzip -l`/`javap` 核验 fat jar 内含该类；同钉 3.0.1 的 `agg-jianyantmgl-api`、`mic-df-zhifu`、`mic-jk-waibujk` 一并排查。禁止用放宽状态校验/超时重试掩盖解码失败。实际落点（4 个 build.gradle）、反射型构建期兼容性测试与验证三件套见 `dfhis-shared-api-contract` §钉死坐标的版本号高于实际发布版本。
6. 取证配方：Loki 按小时捞 `TypeNotPresentException` 栈定位客户端类路径；本地 Gradle 缓存 `~/.gradle/caches/modules-2/files-2.1/com.df.cbhis/<artifact>/` 直接比对两版本 jar 内容与条目日期。注意 Loki 保留期，回看到发布时段往往已不可查，需靠制品证据补。

### 发布后新增回归：先自审本次改动，再谈同批发布（2026-11-16 用户纠正）

用户原话："你就先看看你改的是啥，为什么你改了这东西它会导致这个问题"。把现场失败先归因为"包版本没对上"、把"待登记不可报告"判成现场流程问题，都属于跳过自审。

- **先给可达性结论**：本次两提交只改报告回写链（检查 `JianChaBaoGao.processZhuYuanSqd`、检验 `JianYanServiceImpl` 的 B/C 点）。门诊登记请求由 `JianChaAbstractStrategy.process` 按 `MENZHENZYBZ` 分流到 `processMenZhenSqd`，不会执行新增的 `hospitalPatientApi.getById` ⇒ **门诊登记超时无直接代码路径**。现场 HIS 门诊请求日志中没有出现新增住院守卫/出院回写标记，与不可达结论互证（代码控制流 + 现场日志两条独立证据）。先摆这条，再谈同批其它需求。
- **自证清白必须同列残余风险与测试缺口**：新增 Feign Bean 注入（共享 api jar 与服务实现版本不匹配可能启动/初始化失败）、住院报告流量占用线程/连接池的间接影响（未证实，需线程池/连接池/流量证据）；单测只覆盖住院报告 5 分支，未覆盖门诊登记、下游超时、门诊分支不触发新增查询 ⇒ "测试全绿"不能证明未引入回归。
- **自己的 commit ≠ 现场整包**：11-13 现场包可能同时含检查预约自动执行、检查报告等其它需求；以制品提交清单/构建号为准，不能以"同批发布"推断，也不能只凭自己提交的 diff 排除整包回归。
- **先确认观测面属于哪个系统（2026-11-16 06:06 更正）**：客户是"医共体"，但《巩留医共体云HIS环境信息》给的是 **HIS 观测面**——按文档接入 Grafana/Loki 后能看到 `agg-jianchagl` / `agg-jianyantmgl` / `lc-menzhenjz` / `lc-shenqingdanzx` / `df-sapi` 的日志。此前"日志系统只有 `df-web-ygt-main` / `df-ygt-biz-base` / `coredns`、没有 HIS 聚合服务"的结论是连到了 YGT 平台面/旧入口，不是该环境没有 HIS 日志；同一套医共体云HIS 环境通常同时存在 YGT 平台面与 HIS 面，两个入口都要认。Nacos 的 `/nacos/v1/ns/service/list` 等 v1 REST 在该环境返回 404，只说明该路径不可用，不能据此判定环境无 HIS。另注意 **Loki 保留期**：11-13 发布时段日志到 11-14 已查不到，发布会话时段的"是否发生超时"不能靠 Loki 证明，需转发布系统/制品构建号。

## LIS 报告回写失败后的补传与恢复（2026-11-30）

来源：岳西现场 11-29 故障只读排查，代码基线为本地 `RC_2.16.1_250514`；现场部署版本和具体 SQL 根因均未证实。本节只适用于 `/LIS/saveJianYanBg` **单报告**入口，不能据此否定其它带全局事务入口的回滚行为，也不要把其它入口的事务边界套到本入口。

**场景与错误做法**：把 LIS 日志中的“数据库异常：SQL执行错误！可能原因：主键冲突或类型不匹配、字段值长度超出等”当作最终根因；把调用超时等同于未写入；用修改申请状态、标本接收或申请单重推代替报告补传；不区分已成功与失败件就整批重发。

**已证实的代码口径**：

- 链路为 df-sapi `/LIS/saveJianYanBg` → agg `JianYanServiceImpl.saveJianYanBg(DTO_WB_JianYanBg)` → CDR → `df_cdr.yj_jianyanbg` / `yj_jianyanbgmx`。
- 当前单报告方法外层是 `//@GlobalTransactional`。非体检报告先经 `jianYanService.jianYanSqdBg` 处理申请单报告状态，再调用 CDR 保存报告；不能假定申请状态与报告保存会在同一全局事务中一起回滚。
- CDR 重发不是幂等 no-op：按样本查找当前有效报告，作废旧报告，再生成新 ID 插入主记录和明细。主明细有本地事务保护，但超时后仍须只读核查实际落库，不能凭客户端结果猜。
- 住院路径在报告保存前可能调用 `yiJiJiFeiV2`；下游防重未核实，批量补传必须防异常新增费用。

**正确恢复顺序**：

1. 先用恢复后的新报告确认当前链路；新报告仍失败就暂停批量补传，先处理当前故障。
2. 固定一笔失败件，保留脱敏申请/样本标识、时间、完整请求响应、traceId 和实际服务版本。统一 `returnMessage` 只作现象，必须继续取得 `exceptionContent`、`exceptionPosition`、`businessStackTraces`、df-sapi/CDR 同时段原始异常及 SQLState；Seata 锁、唯一约束、非空、长度和类型问题都只能按真实异常分别处理。
3. 只读分类后再决定是否补传：已有有效主记录且明细完整→不重发，转查申请状态和临床展示；没有有效报告→列入候选；主有明细无或同一样本多条有效报告→交开发核查；只有作废历史→不视为当前报告已恢复。
4. 由 LIS 厂家用“检验报告重发/补传”先试一笔，不能用标本接收、申请单重推或申请状态更新替代；住院样本对账补传前后的医嘱与费用。
5. 同一样本串行，验收“仅一条有效报告、明细完整、申请状态正确、临床页面可见、住院无异常新增费用”后再仅对确认失败件分批补传，并对账应传、原已成功、补传成功和仍失败数量。不得盲目清锁、直接 UPDATE/DELETE 或截断临床内容。

## 关联

- 出网（HIS→三方）推送 wire 格式：`dfhis-dfsapi-waibujk-wire-format`；出网住院计费单接口：`dfhis-sapi-jifei-zhuyuanjfdjf`。
- 预入院实时计费链（yiJiJiFei→bingRenJf→feiYongZy，zaiyuanzt=-1）：`dfhis-ruyuanzb-zhuanyuan-feiyongrq`；病案接收 zaiyuanzt 口径：`dfhis-bingan-jieshou-guiangbz`。
- 本地构建/单测配方（JDK11+Gradle6.8.3 在线、Feign mock NPE 坑）见主机 memory `df-agg-jianyan-jiancha-local-build`。
- 现场复测先核部署包构建时间/回滚/发布线的通用流程教训见 `dfhis-reopen-lessons` 第 15 条。
