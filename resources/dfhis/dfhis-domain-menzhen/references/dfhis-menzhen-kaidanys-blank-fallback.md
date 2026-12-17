# 门诊挂号诊查费医嘱开单医生为空致医保预结算失败（DFHIS-33458）

> 状态（2026-12-07 16 点后段更新）：**已交付**——修复经 `his-deliver` 双轮评审、门下 L1 快审放行后推送 `feature-DFHIS-33458`，云效已回写并流转「开发测试」（合同状态 `ready_to_verify`，`code_pushed_pending_release_validation`）；**运行态与医保挂号预结算复测、存量空串医嘱处置仍未闭环**（见文末「候选与验证状态」「交付闭环」）。「已证实」项来自工单目录 `CONTINUITY.md`（带源码行号与红测），本评审未独立回源核对。

## 场景

塔城市人民医院。挂号后接诊自动产生的诊查费医嘱，部分病人 `mz_yizhu.kaidanys` 是空串：门诊收费界面开单医生列空白，国家医保挂号预结算报「<医生姓名>查不到工号 为：医师服务编码或医师服务编码为空」（`yb-xinjiang` `YbComponent.getYiShiFwBw` 收到 `ysgh=""` 而 `yiShenXm` 有姓名）。修复仓只有 `df-bff-lingchuangmz`（L1）。

## 链路与首次分歧（已证实）

1. **空串上游**：未指定医生的科室普通号排班——收费窗口普通号挂号、急诊信息化接口挂号（`df-oapi` `/jizhenxinxihuajk/Registration`），以及诊间代挂号 `GuaHaoServiceImpl.assembleGuaHaoData`（约 576–577 行）命中无医生排班时——产生 `guaHaoYs=''`、`guaHaoYsMc=null`，写 `zj_jiuzhenxx` 后读出 `jiuZhenYsId=''`、`jiuZhenYsXm=null`。医生站诊间挂号 `daiGuaHaoV2` 会带当前医生工号与姓名，不触发。
2. **原样透传**：`MenZhenBIngLiServiceImpl.createGuaHaoYz`（约 6549–6550 行）把 `zjJiuZhenXx.getJiuZhenYsId()`、`getJiuZhenYsXm()` 直接放进 `MenZhenYiZhuGenerate`。
3. **首次分歧**：`BaseMenZhenYiZhuStrategy.newYiZhu`（约 498–499 行，DFHIS-25907 引入）和会诊分支 `MenZhenShouFeiXmYiZhuStrategy.buildHuiZhenYiZhu`（约 109–110 行，DFHIS-31946 引入）都写成 `setKaiDanYs(ObjectUtils.defaultIfNull(req.getJiuZhenYsId(), RequestContextUtil.getDangQianYhId()))`，姓名同理。`ObjectUtils.defaultIfNull` 只判 `== null`，且 ID、姓名各判各的：ID 为 `''` 时不回退直接落库，姓名为 `null` 却回退成当前接诊医生，于是 `kaidanys=''` 而 `kaidanysxm` 有值；ID 为空、姓名非空时两字段来源错配。
4. **落库约束**：`df_lc_menzhen.mz_yizhu` 的 `kaidanys`（varchar 50）、`kaidanysxm`（varchar 200）都是 NOT NULL 列。

## 错误做法

- ID、姓名各自 `defaultIfNull`（或各自判空白）单独兜底，不看成对。
- 只改会诊分支 `buildHuiZhenYiZhu`，漏 `newYiZhu`；或只改策略类，漏 `createGuaHaoYz` 的入参构造。
- 为了回退去改表结构、共享契约 `df-his-api` 或前端仓；顺手补刷现场存量医嘱。

## 正确做法（修复方案，候选已出件、双审通过）

- **成对非空白规则**：`jiuZhenYsId` 与 `jiuZhenYsXm` 都 `isNotBlank` 才成对沿用原就诊医生；任一为 null、空串或纯空白，`kaiDanYs`、`kaiDanYsXm` 一起回退为当前接诊医生（`RequestContextUtil.getDangQianYhId()`、`getDangQianYhMc()`）。不加 RPC、不触发 NOT NULL 违约、不会错配。
- **落点三处**：父类新增 `applyKaiDanYiSheng(yiZhu, jiuZhenYsId, jiuZhenYsXm)`，`newYiZhu` 与 `buildHuiZhenYiZhu` 复用；`createGuaHaoYz` 构造入参时同口径。参考同方法里执行科室（`:6551`）与 `GuaHaoApplicationServiceImpl:3248` 挂号费医生的成对判断。
- **必须保留的回归**：DFHIS-25907 预检分诊护士代挂号——当前用户是护士时仍保留分诊医生（ID 非空且姓名非空即沿用）。
- **不用改的**：模式=4 的 `createGuaHaoYzByWanChengShi` 入参本就是 null，已走回退。

## 红测与单测写法

- 在隔离克隆基线 `a847eb2d` 上，用工单目录的 `focused-tests.init.gradle` 定向跑：`--offline --no-daemon cleanTest test --tests <测试类> -x generateGitProperties`。修复前 11 条里 3 条失败（`expected:<[CURR_DOC_ID]> but was:<[]>`），既有 `MenZhenBIngLiServiceImplLiuGuanJianChaFeiTest` 8/8 不受影响。
- 仓库锁 Mockito 3.1.0，不能用 `MockedStatic`。当前用户用 `RequestContextUtil.setRequestHeaders` 注入（`dangQianYhId`、`dangQianYhMc`、`yingYongId`），`@After` 还原旧 headers。
- `MenZhenBIngLiServiceImpl` 与 `BaseMenZhenYiZhuStrategy` 已 import Spring 的 `StringUtils`，判空白写全限定名 `org.apache.commons.lang3.StringUtils`。
- 端到端用例对 `menZhenYiZhuSupport.generateMenZhenYiZhu` 用 `thenAnswer` 委托真实 `doProcess`，只桩序列号与 `getShouFeiXmJgKs`；用 `ArgumentCaptor` 同时抓入参与 `saveMzYiZhu` 落库的 `DTO_MZ_YiZhu`。不要用桩回显期望值。
- **判回归先做纯基线 A/B**：基线 `a847eb2d` 自身有 2 个用 `MockedStatic` 的坏测试（仓库锁 Mockito 3.1.0，跑全模块前先排除）和 18 个存量失败（`PatientIdentityTest` 2/17、`ShouZhenSjTest` 7/7、`MenZhenYuZhanServiceImplTest` 9/54）。全模块结果是「47 类 423 用例 405 通过／18 失败」，只有逐类逐数与纯基线一致才算零新增回归；失败数非零不能直接判修复有问题，只报「通过」不附基线对照也不算证据。

## 同类点（未改，留档）

`BaseMenZhenYiZhuStrategy:572`（`shuJuLyId`）、`MenZhenShouFeiXmYiZhuStrategy:134`（`pinCi`）、`MenZhenBIngLiServiceImpl:986`（日志）、`:6551`（执行科室只判 `isNotEmpty`，未判纯空白）、`df-mic-jj-menzhen` `GuaHaoApplicationServiceImpl:3248`（模式=1 挂号费只判 `== null`）。`MenZhenHuiZhenServiceImpl` 已用 `defaultIfBlank`，`BaseMenZhenChuFangStrategy` 与 `MenZhenYiZhuSupport` 直接取当前用户，不受影响。

## 交付提醒

- 2026-12-01 起已产生的 `kaidanys=''` 未结算医嘱要不要补刷，由产品与现场评估，不擅自做线上数据变更；要做存量补刷即升级 L2 并过 `dfhis-data-change-sql` 门禁。
- 推完 `feature-DFHIS-33458` 先送门下省审查，未放行不写云效评论、不流转（本单已走完：L1 快审 R1 首轮放行，云效由中书回写，回读评论 `24838084`；再进该目录不要重复写云效）。

## 候选与验证状态（2026-12-07 16 点档）

- **候选**：`df-bff-lingchuangmz` 提交 `01b647e4d786321a95ea5685eb93f14cf98e866e`（基线 `a847eb2d0c42cede185b8bc336fffa72e5a4249f`）；证据在工单目录 `his-deliver/evidence/<revision>/delivery.json`（`stage=ready`）。
- **沙箱检查**：`unit-kai-dan-ys`、`regression-related` 均 exit 0（Gradle 6.8.3＋Zulu JDK8，`sandbox-exec`）。
- **双审**：`r1`、`r2` 均 pass、零 findings。风险提示只有一条：两个字段必须成对判定——任一为 null、空串或纯空白就一起回退当前接诊医生，两个都非空白才成对保留原就诊医生（保住 DFHIS-25907 的指定医生开单）；只把两个 `null` 判断分别改成判空白而各回各的，仍会生成「当前接诊医生 ID＋原就诊医生姓名」的错配医嘱。
- **评审确认的实现形态**：三条链路（`createGuaHaoYz`、`newYiZhu`、`buildHuiZhenYiZhu`）共用同一个成对判定；lang3 `StringUtils` 写全限定名；仍被使用的 `ObjectUtils` import 与无关的 `defaultIfNull` 保留；没动 `build.gradle`、既有测试和范围外文件。
- **当时未闭环、现已完成**：推送、云效回写与流转见下节「交付闭环」；页面与医保预结算运行时复验、现场存量 `kaidanys=''` 未结算医嘱处置仍未闭环。
- **流水线回执**：实现段共两次模型调用（原因未核）。首轮 `magpie/135-glm/glm-5.4` 思考 300s 超预算未出正文，按 `his-deliver` 既有的路由故障转移机制（`scripts/models.py`、`tests/test_delivery.py`）自动回退到 `magpie/workbuddy/glm-5.4` 出件，第二次由 `magpie/zhipu/glm-5.4` 产出最终候选；模型耗时合计约 17 分钟（实现 789s＋评审 220s）。单次超预算后回退成功不算路由失败。

## 交付闭环（2026-12-07，回读工单 `CONTINUITY.md` 16:13 更新，未独立回源核对）

- **交付提交**：`df-bff-lingchuangmz` 分支 `feature-DFHIS-33458`（基线 `origin/RC_2.16.1_250514@a847eb2d`），唯一提交 `6db6c29ee58c433ddc0f32ce5ae15ae5750cf256`（提交说明为云效工作项 URL），远端 `ls-remote` 回读一致。`his-deliver` 终态 `stage=ready`（`version=10`、实现两轮、`risk`／`r1`／`r2` 均 pass、0 findings）；流水线之后没有第二个候选 revision，也没有 fix 轮。
- **门下快审**：风险分级维持 L1（单后端仓，无 SQL、共享契约、前端、构建文件改动）。R1 首轮即准予放行，2 项 P2 观察项接受、未追加提交。工单记录没有单列全仓业务终审的结论，这里不作推断。
- **实测证据**（Gradle 6.8.3＋Zulu JDK 1.8.0_504，日志在工单目录 `evidence/`）：聚焦单测 5 类 40/40 通过；全模块单测（排除 2 个基线坏测试）与纯基线 A/B 对照逐类一致，口径见上文「判回归先做纯基线 A/B」。
- **发布线兼容**（只读 `cherry-pick`，均未合入）：`RC_2.16.1_250514`、`release_2.15.3_250515`、`release_2.15.3_SP20_261013`、`release_2.15.3_SP20_261124_XJGL` 均 0 冲突；`release_2.15.3_SP19_tag_260830` 在 `MenZhenShouFeiXmYiZhuStrategy.java` 冲突——该线没有 DFHIS-31946 的会诊方法 `buildHuiZhenYiZhu`。合 SP19 时只需父类 `applyKaiDanYiSheng`＋`newYiZhu` 与 `createGuaHaoYz` 两处成对判定，`MenZhenShouFeiXmYiZhuStrategy.java` 保持该线原样，不要为解冲突把 DFHIS-31946 一并带过去（按冲突文件推断，未在 SP19 实跑）；合并前按 `his-release-merge` 重新只读预检。
- **云效**：交付评论 `24838084`；`服务端变更 = df-bff-lingchuangmz：feature-DFHIS-33458`，客户端变更、数据变更留空；状态「开发测试」，已改派临床组开发。云效由中书统一回写并独立回读，编码会话不重复写。
- **仍未闭环**：① 运行态与医保挂号预结算复测——须合入塔城市人民医院实际发版线（记录建议先核实 `release_2.15.3_250515`）并部署后做；② 2026-12-01 起现场 `kaidanys=''` 的未结算医嘱是否补刷，待产品与现场评估（见「交付提醒」）。
- **交接产物**（工单目录）：`DELIVERY_HANDOFF.md`、`delivery-comment.txt`、`field-writeback-draft.json`、`focused-tests.init.gradle`、`evidence/focused-test.log`、`evidence/full-minus-2-mockedstatic-test.log`。
