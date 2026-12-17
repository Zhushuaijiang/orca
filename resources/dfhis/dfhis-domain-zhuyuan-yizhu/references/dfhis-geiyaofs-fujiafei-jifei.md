---
name: dfhis-geiyaofs-fujiafei-jifei
description: DFHIS 门诊处方自动费用生成链路口径：给药方式附加费计费（GY_GEIYAOFSJFXM.MENZHENJFFS 门诊计费方式、按天计费分组、跨就诊校验、草药按贴数每项数量系数）+ 皮试参数费用与医嘱当前状态 yizhudqzt null 契约 + filterFeiBenRi 对 shouFeiRq null 抛 IAE 的脏数据 NPE。用于门诊处方分方保存时给药方式附加费（注射/输液等）多收/漏收、同日跨科室就诊重复收费、按天计费多天费用并成一条、附加费开始时间不对、草药/颗粒剂按贴数附加费数量不乘每项配置系数、shuJuLy=17/20 附加费医嘱、【门诊病历_给药方式按天计费模式】参数、皮试费/皮试参数不生效不生成、yiZhuDqZt/yizhudqzt 过滤把新医嘱丢掉（DFHIS-29995 变体回归）、processWesternDrug 皮试费生成链、以及堆栈落在 resolveMaxCount→filterFeiBenRi 报 IllegalArgumentException("The date must not be null") 的处方保存 500。触发词：给药方式附加费、按天计费、按贴数、贴数系数、MENZHENJFFS、getDangTianSfSl、getShouFeiSl、processFuJiaFeiYong、shengChengFuJiaFyYz、anTieShuJfXmShuLiang、guanLianGyFsId、跨就诊重复收费、ZHONYAOJIANYAOFEI、皮试费、皮试参数、yiZhuDqZt、yizhudqzt、医嘱当前状态、processWesternDrug、hasNotGeneratedPiShiFeiYong、filterFeiBenRi、isSameDay、shouFeiRq null、The date must not be null、resolveMaxCount。来源 DFHIS-32666（2026-09-30，新疆佳音医院）、DFHIS-32816（2026-10-20，草药按贴数附加费数量）、DFHIS-32930（2026-10-27，吉木乃皮试费不生成）、2026-11-19 处方保存 500 排障（filterFeiBenRi NPE，未提单）。
---

# 门诊给药方式附加费计费链路（含按天计费）

来源：DFHIS-32666 新疆佳音医院"给药方式按天计费时，产生费用有误"。两个独立缺陷在同一条链路上，一次交付双修。

## 链路口径

- 配置：附加费计费项目表 `GY_GEIYAOFSJFXM`，`MENZHENJFFS` 门诊计费方式（3=按天计费），`SHOUFEIXM` 决定生成哪条附加费医嘱。
- 生成时机：门诊处方分方保存后，`df-bff-lingchuangmz` `MenZhenChuFangServiceImpl.processNonCaoYaoChuFang` 把非草药药品医嘱按给药方式分组 → 每条未收费医嘱 × 每个 jfXm 走 `processFuJiaFeiYong` → `resolveCount`（MENZHENJFFS=3 走 `resolveDailyCount`）→ `processFrequency` → `shengChengFuJiaFyYz`/`createYiZhuByShouFeiXm` 生成附加费医嘱。
- 附加费医嘱落 `mz_yizhu`：`shuJuLy=17`、`guanLianGyFsId` 关联给药方式、`chongXiaoBz` 冲销标志。`kaiShiSj` 自 DFHIS-28202 起不再取当前时间（代码内 `new Date()` 已注释废弃），由 `BeanUtils.copyProperties` 继承关联药品医嘱的开始时间；`kaiShiSj` 不在 `ignoreFields()` 白名单里。
- 跨服务边界：`getDangTianSfSl` Feign 契约在共享 `df-his-api/mic-lc-menzhenjz-api` 的 `MenZhenBingLiApi`；服务端实现在 `df-mic-lc-menzhen`（`ChuFangYiZhuServiceImpl.getShouFeiSl` → `MzYiZhuDslRepositoryImpl`）。df-mic-lc-menzhen 仓内同名 mic-lc-menzhenjz-api 模块是废弃副本（settings.gradle include 已注释），契约变更只改共享 df-his-api，与 dfhis-shared-api-contract 口径一致。

## 缺陷一：同日跨科室就诊多收

- 根因：当天已收数量 `MzYiZhuDslRepositoryImpl.getShouFeiSl` 的查询条件是 `jiuZhenId.eq(...)` + 当天收费时间（shouFeiRq 0 点~24 点）+ `sum(shuLiang)`——去重范围=本次就诊。患者同日跨科室就诊（不同 jiuZhenId）查不到已收数量，每次就诊都把附加费收一遍。
- 错误做法：给现有 `getDangTianSfSl(jiuZhenId, ...)` 加 bingRenId 参数（破坏既有调用语义）；count **包含本次就诊**（本就诊已有附加费时整天跳过，同就诊补收被挡掉）。
- 正确做法：共享契约**纯新增**方法 `getGyFsFyYzCountByBingRenIdAndDay(bingRenId, geiYaoFsId, shouFeiXm, kaiShiRq, jiuZhenId)`：bingRenId+guanLianGyFsId+shuJuLy=17+kaiShiSj∈天+未冲销+在用+未作废，**`jiuZhenId.ne(本次就诊)`**。本次就诊已收仍走 `getDangTianSfSl` 数量扣减/补收；其他就诊已生成才整天跳过。旧方法零改动。

## 缺陷二：按天计费多天费用并成一条

- 根因：`resolveDailyCount` 只算总量（maxYongYaoTs − 当天已收），`processFrequency` 生成**一条**附加费；分方拆天（今天开一天的量、明天开一天的量，两条医嘱 kaiShiSj 不同）时多天费用并成一条、记在一天。
- 错误做法：把 maxYongYaoTs 拆成多条同时间附加费（时间仍不对）；或在 `resolveDailyCountGroupByDay` 里 `processFrequency` 之后，`processFuJiaFeiYong` 再按总量生成一次（同日双倍附加费）。
- 正确做法：按药品医嘱 `kaiShiSj` 的自然天分组——同日合并一条、跨天分开；每天独立做两层校验（就诊内当天已收数量扣减 + **其他就诊**已生成则跳过）；附加费 `kaiShiSj`=组内最早药品医嘱开始时间。Support 只出 `dayChargePlans`，`processFuJiaFeiYong` **只按计划生成一次**，参数=2 路径不得再走总量 `processFrequency`。

## 缺陷三：草药按贴数附加费丢失每项配置数量（DFHIS-32816，2026-10-20）

来源：DFHIS-32816 门诊颗粒剂/草药按贴数附加费。14 剂×每项系数 0.5 应生成 7 次费用（单价 3 金额 21）；原实现全部行都用传入总量，丢掉了 `GY_GEIYAOFSJFXM.SHULIANG` 每项配置系数。

- 根因：`shengChengFuJiaFyYz` 的 `geiYaoFsJfXmList` 每项目循环里，卫材行（`xiangMuLx=4` → `createYiZhuByYaoPinMcCd`）与收费项目行（`createYiZhuByShouFeiXm`）直接传外层数量，未乘 `jfxm` 自身 `shuLiang`。
- 正确做法（已实施，hotfix-DFHIS-32816）：循环内算局部数量 `itemShuLiang = anTieShuJfXmShuLiang(shuLiang, shuJuLy, jfxm)`，两类创建调用均改传局部数量。乘数条件**三者同时满足**才乘：① `shuJuLy==ZHONYAOJIANYAOFEI`（中药煎药费，code 20）；② `!isAnZhongLiangJfXm(jfxm)`（方式3按重量行的数量已由 `handleDaiJianOrJianFaFy` 逐行传入 `anZhongLiangShuLiang`，不能再乘）；③ `jianYaoFSqFs==null || ==1`（按贴数；=2 等其它收取方式沿用传入量）。系数 `null` 按 1（历史每剂 1 次兼容）、`0` 按 0（不得当 1）。任一不满足则原样传外层数量。
- 错误做法：为逐项目数量把整个生成函数按项目重调——函数内 `AtomicInteger i` 会被重置；也不要顺手"修复"顺序号：全类只有 `set(0)/get()`、无任何递增，单次调用多行附加费 `shunXuHao` 基线即全 0；验收口径写"0/1 顺序号"是未核实推断（本需求协调者 2026-10-20 已纠正），测试按基线 0 断言或仅断言改动前后不变。
- 口径：`jianYaoFSqFs` null/1=按贴数、3=按重量（`isAnZhongLiangJfXm`）、其它=别的收取方式；`shuJuLy` 17=西药给药方式附加费（`processFrequency` 路径，条件①即不成立）、14=皮试（`shouFeiXmIdList` 空列表路径）、20=中药煎药费。空 `geiYaoFsJfXmList` 走原传入量路径不受影响。代煎用 `daiJianTs`、煎法用 `chuFangTs`（null 按 1）。
- `MzSupport`/`ApplicationServiceImpl` 有同名旧重复实现但无实际调用证据，不要顺手修改。
- 本地编译工具链与 `--offline` 必败原因见 `dfhis-company-environment/references/runtime-toolchain.md`。

## 缺陷四：filterFeiBenRi 对 shouFeiRq=null 历史医嘱 NPE（2026-11-19 排障）

来源：现场附件（门诊处方保存接口 500 堆栈 `resolveMaxCount → filterFeiBenRi`，`IllegalArgumentException("The date must not be null")`），未挂云效单。

- 根因：`MenZhenChuFangServiceImpl.filterFeiBenRi`（`resolveMaxCount` 与 `resolveDailyCount` 共用）执行 `.filter(s -> !(Objects.equals(s.getShouFeiBz(), YISHOUFEI) && !DateUtils.isSameDay(s.getShouFeiRq(), now)))`。`commons-lang3` 的 `DateUtils.isSameDay` 对任一参数为 null 直接抛 `IllegalArgumentException`。
- 触发数据：历史医嘱 `shouFeiBz=1`（已收费）但 `shouFeiRq=null`——收费标志置位而收费日期未回填，属现实存在的脏数据。该医嘱与同给药方式新医嘱同组进入 `filterFeiBenRi` 时炸出。
- 版本范围：RC_2.16.1_250514、release_2.15.3_250515、最新 feature 分支均未判空；测试侧无 `filterFeiBenRi` 用例。
- 修复口径：把「已收费但收费日期为空」视作「无法确认是否本日已收」→ **保留参与计算**（原逻辑只排除「非本日已收」），不要丢出也不要跳过：

```java
.filter(s -> !(Objects.equals(s.getShouFeiBz(), YISHOUFEI.getCode())
        && s.getShouFeiRq() != null
        && !DateUtils.isSameDay(s.getShouFeiRq(), now)))
```

- `resolveDailyCount`（按天计费路径）同源调用 `filterFeiBenRi`，一并修。改动须补 `shouFeiRq=null` 已收费医嘱的回归用例。

## 皮试费生成链与 yizhudqzt null 契约（DFHIS-29995 变体回归，DFHIS-32930）

来源：DFHIS-32930 吉木乃县人民医院"皮试参数未生效"（2026-10-27）。SP20 线门诊开需皮试药品后皮试费不生成；皮试参数（【医嘱_原液皮试对应收费项目_按年龄】【医嘱_皮试液皮试对应收费项目_按年龄】）与给药方式绑定费用现场配置均正常，排除配置缺失。

### yizhudqzt 契约（单一事实）

- `df_lc_menzhen.mz_yizhu.yizhudqzt`（医嘱当前状态）：0=作废 / 1=在用 / 2=患者拒绝 / 3=过期未收费；**null 等效 1 在用**（DFHIS-29995 数据变更列注释），null 医嘱是有效可计费医嘱。
- 前端新医嘱**从不给 yiZhuDqZt 赋值**（`df-web-menzhenysz cmpChuFangNew.vue` 只用 `[2,'2']` 判拒绝），null 即"新开的、待生成费用的医嘱"。前端传 null 是契约内正确行为，不要改前端。
- **任何 `Objects.nonNull(yiZhuDqZt)` 前置过滤都会把新医嘱整条丢弃**——费用不生成，拒绝/作废清理流也进不去。

### 链路与缺陷点

- 生成链：处方保存/传方 → `MenZhenChuFangServiceImpl.process` → `processChuFang`（皮试申请单）→ `processJianChaChuZhi` → `processWesternDrug` 过滤目标医嘱 → `hasNotGeneratedPiShiFeiYong` + DB 计数 → `shengChengFuJiaFyYz` 按皮试参数生成费用行（shuJuLy=14，数据来源 14）。
- 根因：DFHIS-29995（患者拒绝）在 **2.15.3 发布线（SP19/SP20，含 release_2.15.3_250515 基线）** 的变体（69be0fb0，2026-08-13）给该过滤链多加了 `Objects.nonNull(yiZhuDqZt) && !Objects.equals(dqzt, 在用)`，null 新医嘱被整条过滤 → 皮试费不生成。**RC_2.16.1 线同需求实现无 nonNull 子句、无此缺陷**（同形态已稳定运行）。
- 修复（DFHIS-32930，方案 A，decomposition 四角色确认 ready_to_build）：删 `nonNull` 子句，过滤链恢复 `!Delete && !UnChange && !无需皮试 && !equals(dqzt,1)`——null 进流生成皮试费；1（在用，费用已存在）继续排除不重复生成；2/0/3 继续进流走 `setDeleteStatus` 清理未收费旧费且不重建（DFHIS-29995 拒绝清理语义不得破坏）。
- 对照模板：同文件 `processNonCaoYaoChuFang` 给药方式费用链两线都是 `isNull || ==在用` 放行 null——给医嘱状态写过滤器时以此形态为准，不要写 nonNull 前置。

### 口径陷阱："null 当作在用处理"的极性

产品口径"yizhudqzt=null 也要作为 1 在用处理"**不能字面落地成"null 与 1 一同排除"**（新医嘱永不生成费用，与缺陷目标相反），也不能极性反转为"只处理 null/1"（dqzt=2 拒绝医嘱不进流 → 旧皮试费不清理，破坏 29995）。正确语义 = null 不被排除、进入费用生成流；只有真实 1 才排除。

### 排障路径

门诊费用不生成类缺陷：先跨发布线 diff 同方法（SP20 `release_2.15.3_SP20_261013` vs `RC_2.16.1_250514`）定位"变体多加的条件"，再核对前端传参形态（新医嘱=null）。SP19 与 SP20 含同代码，发布范围逐线评估（缺陷单只报 SP20 时按 SP20 交付）；RC_2.16.1 无此子句不需要同步修复。改本链必须补单测覆盖 null/1/2/0/3 各分支（HIS 通用单测门禁，见 `his-workflow-harness` Unit Test Gate）。

## 参数分支

- 参数【门诊病历_给药方式按天计费模式】（gy_canshu，yingyongid='00' 平台级缺省，参数名带"门诊病历_"分类前缀与既有惯例一致）：`1`=原路径（缺省默认，行为完全不变），`2`=按天分组新逻辑。BFF 用 `ParamQuery.query(yingYongId, key, def)` 读参（Redis hGet miss 回退服务端 getCanShuZhi、缺应用回退 00，见 dfhis-canshu-getlist-cache）。
- 参数种子 SQL 必须幂等（WHERE NOT EXISTS 防重插），交付前本地 PG 实测首跑 INSERT 1 行、二跑 0 行、读回 canshuzhi 正确。

## 验证基准（DFHIS-32666 实证）

- 分支 feature-DFHIS-32666（独立审核后）：df-his-api `9cc0c2d1`（契约纯新增含 jiuZhenId，已进 origin/dev）、df-mic-lc-menzhen `684db2bf5`（新端点+排除本次就诊）、df-bff-lingchuangmz `01a31cb7`（dayChargePlans 一次生成）。
- BFF `GeiYaoFsAnTianJiFeiDayGroupSupportTest` 覆盖同日合并、跨天分开、其他就诊跳过、本就诊补收、扣减后为 0 不生成、参数仅"2"启用。
- BFF 编译消费的是 gradle 缓存里 mic-lc-menzhenjz-api 的**旧 jar**：本地验证新契约方法须先构建共享模块 jar 覆盖缓存再 offline 编译；验证 jar 内容用 `javap` 看方法表，`grep` 二进制 class 计数不可靠（可能输出 "Binary file matches" 而非计数）。mavenLocal 不优先解析，覆盖缓存法详见 auto-memory `dfhis-api-snapshot-local-verify`。
- mic 仓全量 test 出现的少量失败须 `git stash` 基线对照区分"RC 分支既有失败"与"本次引入"，排除后全绿才能报交付。
- 交付遗留：df-his-api snapshot 须 uploadArchives 发布后调用方才能在 CI 编译（见 dfhis-shared-api-contract）；医院侧参数置 2 由实施执行，交付评论须写明两步联调注意。

## 关联

- `shuJuLy=17` 的另一场景（医技划价给药方式费用关联键、BFF 内存过滤仅显示行）在项目 memory `dfhis-yiji-huajia-geiyaofs-chain`；两处共用 shuJuLy=17 但链路不同，别混用口径。
- 门诊输液执行/取消执行与费用状态同步（ADT_A60 带 `zhiXingBz`）：`dfhis-shuye-execution-sync`。
- 医技划价「仅显示行」与执行后状态列刷新：`dfhis-yiji-jin-xian-xianshi`。
- 住院侧医嘱开立改动铁律见 `dfhis-yizhu-kaili`；本技能覆盖门诊处方自动费用生成链路（给药方式附加费 + 皮试参数费，均在 `df-bff-lingchuangmz MenZhenChuFangServiceImpl`）。
- 住院侧给药方式附加费的**退费**上游（医嘱撤销/停嘱是否生成退药执行记录、`shouldAutoReturnDrug`、自备/嘱托 3/4、DFHIS-33208）见 `dfhis-tuiyao-qingling-chain`「上游：医生撤销/停嘱药品医嘱」节；那条链路是发药时按次计费、退药请领时按申请单冲退，与门诊生成链不共用入口。
