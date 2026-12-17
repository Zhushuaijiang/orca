---
name: dfhis-sapi-daishoufei-mx-match
description: df-sapi 门诊预结算/结算（`/shouFei/menZhenYjs`、`/shouFei/menZhenJs`）待收费明细匹配口径与「待收费项目发生变更,请重新拉取待收费项目,重新结算」误拦截排障。用于自助机或第三方体检系统经 magic-api 调 df-sapi 缴费时报待收费项目变更、同一秒多笔同项目明细、明细条数对不上，或要改 ShouFeiServiceImpl 的明细匹配/核销逻辑时使用。覆盖：原匹配弃用唯一主键 feiYongMxId 只比 7 个非唯一字段且 addAll 不核销导致平方膨胀；修法＝带主键按主键严格唯一锁行（重复脏数据 fail-closed）、不带主键回退 7 字段 1 对 1 消费核销；两处按医嘱费用 ID 筛选的循环缺 break 重复塞行；df-sapi 本地 JDK8 构建与公有入口纯 Mockito 测试配方；五条发版线行号与 cherry-pick 兼容。来源 DFHIS-33511（广丰区人民医院，2026-12-10，S 类紧急；已推 origin/feature-DFHIS-33511 单提交 3adb385d，待门下省 L2 终审，未合发布线、未回写云效）。
---

# df-sapi 待收费明细匹配：撞秒平方膨胀与 1 对 1 核销

## 场景

广丰区人民医院体检患者在自助机缴费（magic-api `5040_自助缴费(主扫)` 调 `http://df-sapi:8080/shouFei/menZhenYjs`）频繁报「待收费项目发生变更,请重新拉取待收费项目,重新结算」。现场堆栈 `ShouFeiServiceImpl#menZhenYjs@1608 <- ShouFeiServiceImpl#menZhenYjs@455 <- ShouFeiController#menZhenYjs@192`。

同类信号：某类患者（体检、批量开单）稳定失败而普通门诊正常；同一患者名下有同秒、同收费项目、同数量、同顺序号的多条待缴明细；第三方系统「一个组合项发一次开单请求」。

## 链路事实

- 入口两个：`POST /shouFei/menZhenYjs`（`ShouFeiServiceImpl.menZhenYjs(MenZhenSfYjsReq)`）与 `POST /shouFei/menZhenJs`（`menZhenJs(MenZhenSfJsReq)`）。各有 `yiBaoZfBz == 2`（医保移动支付）与普通两路，四路共用私有 `menZhenYjs(...)`——全仓唯一抛该文案的位置。
- 抛出位置行号（2026-12-10 五线 SHA）：`release_2.15.3_SP20_261013`、`release_2.15.3_250515`、`release_261119_ls_SP20`、`release_2.15.3_SP19_tag_260830` 在 L1608，`RC_2.16.1_250514` 在 L1529。堆栈行号可反推现场所在发布线。
- 入参 `DTO_MZ_FeiYong2Xx`（mic-sapi-api）与待收费查回的 `DTO_MZ_FeiYong2`（mic-jj-guahao-api）都带唯一 `feiYongMxId` 和单据 `feiYongId`，五线均已就位，不需要改契约。
- 自助机脚本只把 `getListDaiShouFei` 返回的明细筛选后原样透传（广丰 193 个 magic 接口里 0 个调 `createMenZhenFy`），不是中间层篡改。

## 根因（修复前）

1. **弃用主键 + 不核销**：匹配只比 7 个非唯一字段（`shouFeiXm` 对 `xiangMuId`、`xiangMuLx`、`shuLiang`、`chuFangTs`、`kaiDanRq`、`yiZhuFyId`、`shunXuHao`）；外层遍历入参，内层对库行全量 `filter` 后 `addAll`，同一库行被重复命中。n 条同键明细膨胀成 n×n。
2. **撞秒**：第三方体检系统按组合项目分多次独立请求调 `POST /shouFei/createMenZhenFy`（现场日志 1.1 秒内 9 次、半秒内 5 线程），每笔的 `shunXuHao` 都从 1 起算；`kaiDanRq` 经 JSON/Feign 传输后截到整秒（`.000`），相隔 100~300ms 的同项目明细 7 字段完全相同。17 条明细含两组 2+2 同键 → `2×2+2×2+13=21≠17`；23 条含一组 4 同键 → `4×4+19=35≠23`，必抛。
3. 康乐补丁 DFHIS-32775 只把顺序号生成提到单次请求的分组循环外，跨请求仍每次从 1 起，对本场景无效。别因为它判「已修过」。

## 错误做法

- 把报错归到 magic-api 篡改或「旧数据」。新开体检单同样复现，先查同秒重复明细。
- 主键匹配不到就回退 7 字段；候选集里同一主键有多条时静默取第一条。
- 「每条入参 filter 出多少就 addAll 多少」。
- 两处按 `yiZhuFyId` 筛选的内层循环找到后不 `break`（`getDaiShouFeiFy` 与 `menZhenYjs` 的 `yiBaoZfBz==2` 分支）：一医嘱多明细或重复入参会把同一库行重复塞进候选集。
- 数量、顺序号用 `Objects.equals` 比 BigDecimal（JSON 标度 `1` 与 `1.0` 不等）。
- 入参 `kaiDanRq` 非空而库行 `kaiDanRq` 为空时直接 `.getTime()`（NPE）。

## 正确做法（已推需求分支，待终审）

抽成 `ShouFeiServiceImpl.matchDaiShouFeiMx(candidateFeiYong2List, requestFeiYongList)`，结果按下标对齐入参、保序：

- 入参为空、含 `null` 元素，或候选为空：直接抛规范 `BusinessException`，不抛 NPE。
- 阶段 1（入参带 `feiYongMxId`）：重复主键入参即抛；候选集里该主键必须恰好 1 条（0 条或 ≥2 条 fail-closed，不回退）；入参带 `feiYongId` 时须一致；7 项防篡改字段全过才消费。
- 阶段 2（不带主键的老渠道）：顺序找第一条未被消费、且主键未被阶段 1 锁过的库行；入参 `feiYongId` 非空时须一致；用 `consumed[]` + `consumedFeiYongMxIds` 1 对 1 核销。
- `shuLiang`、`shunXuHao` 用 `BigDecimalUtil.Compare`；`kaiDanRq` 补库行空安全；`yiZhuFyId` 沿用既有 `YiZhuFyIdCompare`（兼容第三方未传）。
- 两处筛选循环在 `feiYong2List.add(...)` 后补 `break;`，并补 `null` 元素保护。
- 不动：只看首条明细 `yiZhuFyId` 判断整单有无医嘱的历史分组策略、契约、SQL。

## 验证配方

- 构建：本机默认 JDK 21 不能直接用。df-sapi 仓内没有 gradle wrapper，用 `~/.local/bin/gradle`（Zulu JDK 8 + Gradle 6.8.3），加 `-x generateGitProperties --offline`。日志开头几段 `Found daemon ... Java home is different` 是 JDK 21 旧守护进程不匹配的噪声，不是失败。
- 公有入口纯 Mockito（参照同仓 `ShouFeiServiceImplZiZhuXmSqPlTest`，SP20 线自带 `dftest-spring-boot-starter`）：`@Before` 里 `HystrixRequestContext.initializeContext()`、`CoreHeaderInterceptor.headerMap.set(headers)`（`yuanquid`、`yingyongid`、`dangqianyhid`、`gongzuozhanid` 等）、`MockitoAnnotations.initMocks(this)`；`@InjectMocks ShouFeiServiceImpl`；桩 `BingRenXxApi`、`AggFeiYongKzApi` 等；`ArgumentCaptor` 捕获传给 `WinbffGuaHaoSfApi` 的 `DTO_MZ_FeiYongHb`，断言明细与数量；`@After` 里 `hystrixContext.shutdown()`。
- 红绿：旧代码 13 例 11 例失败（撞秒报错、同医嘱膨胀、缺行/篡改漏拦、空与含 `null` 入参 NPE），通过的 2 例是「重复主键被拒」——旧逻辑碰巧也拒，不能拿它们当红测证据；修复后定向 14/14、全模块 `:mic-sapi:test` 199/199，16.1 线 cherry-pick 后同跑 14 例通过。用例矩阵需覆盖撞秒同名明细一次通过、老渠道一对一通过，以及任一防篡改字段被改 / 费用单号串单 / 库中少行 / 重复提交同一编号 / 候选重复编号脏数据均稳定拦截。
- 发版线兼容：五线只读 cherry-pick 零冲突，其中 `RC_2.16.1_250514`、`release_2.15.3_SP19_tag_260830` 走了自动合并（`ShouFeiServiceImpl.java` 有无关差异）。

## 证据边界

- 评审直读：工位 `ShouFeiServiceImpl.java` 的 `matchDaiShouFeiMx`／`matchesAntiTamperFields`、调用点 L1586、两处 `break;`（L407、L1310）；测试类方法清单与 `setUp`；`red-test-output.log` 前 20 行与失败清单、`full-module-test.log`、`five-branch-cherrypick.log`；`L2_PRE_GATE_PLAN.md`、`HANDOFF_TARGET.json`、CONTINUITY、PRD 前 95 行；主克隆 `refs/remotes/origin/feature-DFHIS-33511` reflog（`3adb385d`，本地 2026-12-10 11:23 推送）。
- 该单自述、未复跑：现场日志与「1.1 秒 9 次请求」、magic-api 扫描数字、`BigDecimalUtil.Compare` 字节码结论、五线 SHA。
- 广丰现网镜像 tag 没取到（ToDesk 断连），按堆栈行号加同院近单推定为 `release_2.15.3_SP20_261013`。
- 状态：单提交已推 `origin/feature-DFHIS-33511`，按 L2 门禁暂停云效写入，待门下省独立终审；未合任何发布线、云效未回写、无运行态验证。CONTINUITY 停在 11:13 的「下一步」，早于提交与推送，以 reflog 为准。
- 待现场确认：发版后同一体检单在自助机预结算与结算一次通过；不传主键的老渠道 1 对 1 兼容。

## 关联

- df-sapi 仓其他接口与构建：[dfhis-sapi-jifei-zhuyuanjfdjf](dfhis-sapi-jifei-zhuyuanjfdjf.md)、[dfhis-dfsapi-waibujk-wire-format](dfhis-dfsapi-waibujk-wire-format.md)。
- 构建与测试通则：`dfhis-java-unit-test-guide`、`his-workflow-harness`。
