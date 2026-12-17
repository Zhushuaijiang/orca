---
name: dfhis-outpatient-quantity-consistency
description: DFHIS 门诊医生站"医嘱数量 vs 费用明细收费数量"不一致类需求的判定口径与供应链路。收费类医嘱（yiZhuLx=91）的费用行在前端创建期一次性从医嘱数量拷贝（空值兜底 1），后端不重算，数量一致性完全依赖前端提交链；先排除"按计价单位计费"的正常换算（救护车转运费(里程)类，医嘱数量=里程，费用恒 1 可能是业务正确）。触发词：周期频次数量、getYaoPinCount、getZhuSheCs、pinCiZhiXingCs、注射数、医嘱数量、shuliang、收费数量、费用数量、费用明细数量、数量不一致、救护车转运费、StepOfSetShouFeiXm、dtoMzYiZhuFyList、mz_yizhufy、processYiZhuFyNew。也含周期频次口径与验收锚点（W3D/QOD/QW）、套用组套后数量/注射数与原处方不符、按数量反算用药天数得 Infinity、用 Node vm 抽远端分支真实方法做基线红测、同一修复合多线只落净差异、三线深度交叉验证与 SP20/15.3/16.1 测试基线（DFHIS-33191、DFHIS-33479）。触发词补充：calcYongYaoTsByYaoPinShuLiang、findYongYaoTsByShuLiang、反算天数、用药天数反算、组套套用数量、zhiXingRq 位图。
---

# 门诊医嘱数量与收费数量一致性

适用：门诊医生站（df-web-menzhenysz）医嘱表中显示数量与展开费用明细/实际收费数量不一致的需求、缺陷与评审；判断"映射缺陷 vs 正常计价换算"。来源：DFHIS-33076（宁远县人民医院，紧急，2026-11-06 归档分析）。

## 0. 先排除"正常换算"，别急着定罪

- 救护车转运费(里程)这类**按计价单位计费**的项目：医嘱数量列可能填里程数（如 15 公里），而收费数量/单价口径按计价单位计（费用行恒 1 单位）——这可能是业务正确，不是缺陷。
- 判定法：取表结构 `mz_yizhufy` 的数量单位 `shuldw` 与收费项目计价单位对照（`gu_canshuxx`/收费项目表 `shoufeixm` 里计价单位与数量字段，跑库时核对），确认"医嘱数量语义"与"费用数量语义"是否同一维度，再判缺陷。
- DFHIS-33076 的 15 vs 1 正是这种歧义：需求未说明应以哪侧为准 → 合同判 `needs_clarification`，不凭截图猜测计费规则。

## 1. 数量供应链路（已实证的代码锚点）

**前端是唯一的数量写入方。**

- `StepOfSetShouFeiXm(item, yuanQuId, jiaGeTx)` 建/刷新收费类费用行，同名副本三份（同名副本陷阱，先按就诊路径确认真实入口，参照 dfhis-menzhenysz-frontend-map）：
  - `src/assets/mixins/mengZhenCommonHelper.js:4743`
  - 门诊主页面 mixins 副本（`src/pages/<menzhenysz 主页面>/mixins/model.js:1622`，目录名以仓内实际为准）
  - `src/pages/menZhenBl/components/BLListDrawer/BllistDrawerMixins/model.js:1689`
- 建行数量规则（BllistDrawerMixins 副本 :1736 附近，三份可能不一致，改动前逐份核对）：
  - 费行数量 = `item.shuLiang`（医嘱侧数量转小数三位）`|| 1` —— 医嘱数量为空时**兜底 1**；
  - `yuanShuLiang` = 同值（创建期原值快照，取证可用：库中 yuanshuliang 与医嘱侧数量对不齐 ⇒ 费行创建那一刻医嘱数量就是那个值）；
  - 数量单位 `shuLiangDw = sfXm.jiJiaDw`（医嘱与费行都取计价单位，与检验检查"单位链路"记忆口径一致）；
  - 金额 = `danJia × 拷贝来的数量`，直接算进费行。
- 后端 df-mic-lc-menzhen `mic-lc-menzhenjz` `YiZhuFyOpriation.processYiZhuFyNew`（:91）只补创建时间/批次并 `saveAll`，**不重算数量**；update 路径 `processYiZhuFyUpdate` 同样透传。
- ⇒ 检查/检验等走 `StepOfSetWeiCaiXm`/其他生成链路不在本口径内；本技能只覆盖收费类（91）收费项目医嘱。

## 2. 头号嫌疑面（按此顺序取证，均为待证实假设）

1. **修改数量保存未级联**：费行在开立时已绑定旧数量，改医嘱数量保存时若前端未重建/未更新 `item.dtoMzYiZhuFyList`，后端会照单保存 → 医嘱侧新数量、费行旧数量。
2. **建行时医嘱数量为空 → `|| 1`**，随后数量才改为 N：库中费行 `yuanshuliang/数量=1` 且医嘱侧=N 时符合该模式。
3. 取证 SQL：`mz_yizhufy`（费行 yuanshuliang/数量/单位）join `mz_yizhu`（医嘱数量）按 `yizhuid` 对比；再配脱敏 `yizhuid` 找保存报文回放。

## 3. 已知案例与复用入口

- DFHIS-33076：归档+代码定位完成，合同 `needs_clarification`，三条阻断问题（期望数量口径与换算公式 / 复现路径：新开立·修改数量保存·套用历史·重新加载，并能给脱敏 yizhuid / 历史数据是否要修）。合同见 `~/workspace/yunxiao/DFHIS-33076/PRD_AND_CODE_ANALYSIS.md`，复跑该单先读合同，勿重归档。
- 候选仓库结论：`df-web-menzhenysz`（数量绑定）、`df-mic-lc-menzhen`(保存透传)，出费方 `df-bff-lingchuangmz` 仅转发。
- 交叉引用：his-fact-index INP-201「门诊接诊医嘱剂量与收费数量转换链」（药品剂量→数量换算，his MCP 检索）；记忆 dfhis-jianyan-jiancha-danwei-kou-jing（门诊数量单位=jiJiaDw 相互印证）。

### 3.1 康复治疗登记读的是医嘱头数量（DFHIS-33495，黄岩三院，2026-12-09 已交付开发测试并合入 16.1；首版经三轮独立复审打回后加固）

又一个直接读医嘱头数量的下游。事实来自该单 `CONTINUITY.md`、`delivery_comment.md` 与 `review_fix_comment.md`（会话自述）；首版评审没有读工位源码，复审加固里的登记前校验已对工位源码 `KangFuServiceImpl.java:1108-1124` 核过。

- **现象**：门诊治疗项目开 7 次、退 6 次（剩 1 次 60 元），治疗登记列表仍显示 7 次；登记后生成 7 条待执行记录，单次金额被摊成 60 ÷ 7。
- **根因**：门诊诊疗部分退费只在原 `yiZhuId`、`yiZhuFyBh` 下插入负向 `MZ_YiZhuFy` 费用行，`MZ_YiZhu` 的数量不回改。`df-bff-lingchuanggy` 的 `KangFuServiceImpl.getKangFuXmList` 直接返回 `mzYiZhu.getShuLiang()`；`kangFuDengJi` 直接拿前端提交的 `yiZhuSl` 生成治疗卡和执行记录。
- **修法**（只改 `df-bff-lingchuanggy`，分支 `feature-DFHIS-33495`，首版提交 `ab901e61`、复审加固提交 `e31faee7`；没有前端、契约、SQL 改动）：
  - 新增 `KangFuMenZhenQuantitySupport` 算剩余有效数量。没有退费记录时直接返回原数量；有退费记录（待退费、已退费都算）时按 `yiZhuFyBh` 分组聚合正负数量，减项（`jiaShouLx=-1`）符号取反；主治疗费组排除加减项、卫材（`shouFeiXmLxId=4`）和首次执行计费项（`shouCiZxJf=1`）后按比例换算并向上取整，多条主费线取最小值。
  - 列表用扣减后的数量，并隐藏「未登记且剩余数量不大于 0」的全额退费项；已登记的保留，方便取消登记。
  - 登记落卡前用 `menZhenYzApi.getListYiZhuByConditions` 实时回查最新医嘱和费用明细，重算次数（兼容 `danCiSl>1`）与单次金额；任一项剩余为 0 就拦截。组合登记保留用户确认的次数，只刷新明细。住院分支没有改。
- **证据**：首版红测 9 条 8 失败，修复后 9 条全过，全模块 99 条全过；复审加固新增 14 组边界用例先红后绿，定向回归 23 条、全模块 113 条全过，`assemble` 通过（会话自述）。页面与真实库的端到端验收没有做；住院侧是否有同类问题没有核查。
- **发布状态（2026-12-09）**：已合入 16.1——`df-bff-lingchuanggy` `RC_2.16.1_250514` `e5a8898b..56483b41`（两笔 `cherry-pick -x`，0 冲突，零上下文 patch-id 与 feature 分支一致），目标线 `gradle clean test assemble` 通过（定向 23 条、全仓 113 条全过），钉钉通知已发；测试验证结论以 700px 四列表评论回写（`24916590`，源件 `testcases/testcases.md`）。记录里只合了 16.1；部署后的页面与真实库端到端验收、黄岩三院现场复核仍待发版后完成。（取自该单 `CONTINUITY.md`，合并回执 `release_merge_16_1.log`；技能评审未读 diff、未复跑。）
- **首版被独立复审打回的 6 处（错误做法 → 加固做法，提交 `e31faee7`）**：
  1. **回查不到医嘱时静默回退页面旧值**：医生站作废医嘱、收费处发票作废（消息 `OMP_Z04`）后，没刷新的登记页仍能落卡。加固：`validateOutpatientOrderRegisterable` 逐项硬拦——医嘱不存在、`zuoFeiBz == 1`（已作废）、`chongXiaoBz` 非空且非 0（已冲销）、`jiaoYiLx` 非空且非 1（交易类型异常）、`keZhiXingBz != 1`（已取消收费或不可执行）；列表同步隐藏未登记的作废门诊医嘱。
  2. **换算分母**：同费用编号全冲重收（`+7, -7, +5`、`+14, -14, +10`）时，把所有正行数量累加当分母，会吞掉患者剩余次数。加固：以初始原收正行数量 `resolveBaseFeeQty` 作分母，整组代数和 `netQty` 作分子。
  3. **净金额**：医保全退再重收时，`df-bff-guahaosf` 的 `MenZhenSfServiceImpl.yiZhuJsZx` 在 `quanTuiZsBz == "1"` 下把余项再收金额覆写回原正行金额，净额变负或偏低（7 退 6 留 1 得 -300、7 退 3 留 4 得 +60）。加固：`resolveEffectiveJinE` 用退费负行反推实际成交单价（退费金额绝对值除以退费数量），没有有效退费金额时回退目录结算价 `jieSuanJia`，带容差，避免把正常优惠折扣的部分退费误判为失真。
  4. **归并断链**：退费负行可能只有 `yuanTuiFeiYzFyId`、没有 `yiZhuFyBh`，只按费用编号分组会让负行落单；多条同项记录都扣到首行会被误判全退。加固：`groupFeeLines` 两遍扫描，`yiZhuFyBh` 与 `yiZhuFyId` 双索引指向同一分组，自指或无编号的孤立负行按剩余容量匹配正行组。
  5. **组合登记与主治疗费组**：组合登记弹窗停留期间发生退费，最新剩余次数小于技师所填次数时由服务端拦截、要求刷新后重确认（刷新后技师显式超次确认仍放行）；主治疗费组优先取 `baseFeeQty >= originalOrderQty` 的行，避免一次性附加费全退或项目配置缺失时把主治疗清零。
  6. **精度**：非组合治疗次数用 `BigDecimal.divide(..., CEILING)`；治疗卡总额与明细金额统一 `setScale(2, HALF_UP)`，对齐四位小数的退费精度。
- **本单未改的超范围点（报同类现象时先区分）**：已生成治疗卡后再退费不会联动取消登记——`df-mic-shengqingdan` 尚未订阅门诊退费消息 `OMP_Z03`；`kangFuDengJi` 没有按 `yiZhuId` 的并发锁；医保全退再重收的上游根因在 `df-bff-guahaosf`，本仓只做了净金额兜底；医嘱查看页 `getMenZhenYzList`（前端单价累加）与 `getPageKangFuBrList`（全退患者仍挂左侧列表）没有改。
- **复用口径**：凡是直接读 `MZ_YiZhu` 数量、或直接信页面提交数量的下游，退费后数量都会偏大，要自己按费用明细算净数量；登记、落卡、生成执行记录这类写操作，落库前必须实时回查，不能信页面没刷新时的旧值。

## 4. 周期频次药品数量/注射数（DFHIS-33191 → DFHIS-33479，2026-12-09；超出 §1 收费类 91 口径，单列备查）

链路：`mengZhenCommonHelper.js` 的 `getYaoPinCount` / `getZhuSheCs` 按 `gy_pinci` 的 `zhouqi` / `zhouqincs` / `yirics` / `zhiXingRq` 位图算发药数量与注射数；门诊组套表 `lcgy_menzhenzt_yizhu` 不存数量与注射数，套用时实时重算。位图纯函数在 `src/assets/utils/pinCiZhiXingCs.js`。

发布线现状（2026-12-09 远端核对）：15.3 与 16.1 已于 2026-11-25 合入 DFHIS-33191；SP20（广丰现场）上午核对时未合，DFHIS-33479 先在 `feature-DFHIS-33479` 追补前端，同日完成三线合并并回读（见下「三线合并」）。后端 `df-mic-lc-menzhen` 的 `8b5180abd`（输液计划执行日期展开）仍未合 SP20，涉该场景需另行追补。

坑：16.1 的 `59a2a7ae8` 留有合并残留——`mengZhenCommonHelper.js` 重复定义 `getZhuSheCs`（旧公式死代码在前、新方法在后静默覆盖），且新方法丢了 `getAvailableMenZhenPinCi` 守卫，停用频次返回 `undefined` 而非 `null`。JS/mixin 同名方法后定义覆盖前定义且不报错，合并冲突残留因此不可见。

做法：追补或合并这类「同名方法改写」的修复后，用源码锚点断言该方法在文件中只定义 1 次；并对停用/非门诊/不存在频次断言返回 `null`，不能只测正常频次。16.1 的这段重复定义已在 `dc1fb2e62` 清理（2026-12-09 三线 `HEAD~1` 差分实证：修前重复定义放行停用/非门诊频次，修后唯一定义且返回 `null`）。

### 4.1 口径与验收锚点（DFHIS-33191）

- 算量：按 `zhiXingRq` 位图统计 `[0, ceil(天数))` 内的实际执行日；`xingQiBz=1` 按星期对齐 ISO 星期；位图缺失时普通周期按每周期前 `zhouQinCs` 天兜底；`zhouQi<=1` 不变；反算开关关闭时不改天数。
- 锚点（真库 `df_zhushuju.gy_pinci` 全量 64 条回放通过）：`W3D` 7 天→`3/3`、14 天→`6/6`、1..7 天→`1,1,2,2,3,3,3`；`QOD` 1..5 天→`1,1,2,2,3`；`QW` 7 天→`1`。
- 旧公式（缺陷形态）：`zhouQi>1` 且天数≥周期时 `zhouQiCs=天数/周期`（非整除 +1），漏乘 `zhouQinCs` 且忽略位图——`W3D` 7 天算成 1 支/1 次、6 天 2/3、14 天 2/2。「套用组套后数量/注射数与原处方不符」的根因是该线缺 DFHIS-33191，不是组套存错数（组套表本就不存这两列）。

### 4.2 基线红测：Node `vm` 抽真实方法

场景：不装依赖、不起服务，先证明某条发布线有没有某次修复。做法：从 `origin/<发布线>:src/assets/mixins/mengZhenCommonHelper.js` 用 Node `vm` 抽出真实 `getYaoPinCount` / `getZhuSheCs`，喂截图同款输入（`W3D`：`zhouQi=7, zhouQinCs=3, yiRiCs=1, zhiXingRq='1010100'`、剂量 4100IU、静脉注射 `zhiXingBz=1`）逐天数打点。与截图数字逐一对上（7 天 `1/1`、总价 11.68）之后，才能把根因定为「该线缺修复」；只凭截图一侧数字就下结论是错误做法（见 §5）。

### 4.3 三线合并与三个坑（DFHIS-33479，2026-12-09 已推送并 `ls-remote` 回读；`runtime_ui` 待发版后现场复测）

- SP20 `release_2.15.3_SP20_261013` `4e03e9908..489796e46`（5 文件 `+600/-142`）；16.1 `RC_2.16.1_250514` `b0c66fc60..dc1fb2e62`、15.3 `release_2.15.3_250515` `8159bd16c..818f33c5a`（各 2 文件净改动）。后端 `df-mic-lc-menzhen` 的 `8b5180abd`（输液计划执行日期展开）仍未合 SP20，涉该场景需另行追补。
- 坑 1｜同一修复合多线，不能整包 cherry-pick：15.3 与 16.1 已含 DFHIS-33191 主体，基于 SP20 的 `feature-DFHIS-33479` 提交里 `pinCiZhiXingCs.js`、`cmpXiChengCfNewTemp.vue`、`cmpXiChengCfNewDxTableMixins.js` 在这两线净差异为 0，真正要落的只有 `mengZhenCommonHelper.js` 的守卫与新版单测。正确做法：每条线先看逐文件净差异，按线落净改动；以「三线 `pinCiZhiXingCs.js` 与单测逐字节一致」做 parity 断言。
- 坑 2｜反算天数得 `Infinity`：`calcYongYaoTsByYaoPinShuLiang`（按数量反算用药天数）遇到停用/非门诊频次或零剂量会返回 `Infinity`（三线修复前均实证）。正确做法：周期频次走 `findYongYaoTsByShuLiang`，并补 `!pinCi`、`!(yaoPinSl > 0)` 守卫返回 `null`；用例必须含「停用频次 + 零剂量反算 → `null`」，不能只测正常频次。
- 坑 3｜同名方法重复定义：见上「坑」，用源码锚点断言 `getZhuSheCs` 在文件中只定义 1 次。

### 4.4 三线深度交叉验证（13 项关门，样例日志 `~/workspace/yunxiao/DFHIS-33479/deep-verify-3way.log`）

场景：同一修复落了多条发布线，要证明「每条线都真修好且行为一致」。做法：从远端重新浅克隆三线并带上 `HEAD~1`，逐项关门——
1. 提交信息精确等于工单 URL；三线自带单测各 29/29；`pinCiZhiXingCs.js` 与单测三线逐字节一致。
2. `HEAD~1 vs HEAD` 差分实证修复生效：SP20 修前复现 `W3D` 6 天 `2/3`、7 天 `1/1`，修后 1..21 天单调（7 天 `3/3/35.04`、14 天 `6/6/70.08`、21 天 `9/9/105.12`）。
3. 真库全量 64 条 `gy_pinci` × 三线 × 11 个天数窗口：有效门诊频次 174 个序列全单调一致，「算量→反算天数」闭环 1,914 次全精确；停用/非门诊 18 次与空/大小写不匹配全部返回 `null`。
4. 真实剂量换算（IU/ml/支/盒、分数/横杠 × 三种取整 × 包装量、零剂量反算 `null`）与星期频次 56 组合 + 处方编辑全交互（改天数、字符串改量、库存不足、非法量、离院带药、成组主辅药、星期改期）三线行为零差异。

证据等级：编码会话自测 13/13 通过；独立评审未做（PRD 记为低风险等价追补），页面级 `runtime_ui` 未验证。

### 4.5 各线测试基线（判新增失败先对照，2026-12-09）

- SP20：`tests/menZhenBl/*.test.js` 24/30（6 个既有失败：4 个缺 `../support/loadSourceMethods`、1 个缺同级 `df-web-main`、1 个 `YiZhuLxEnum` 未注入）；`menZhenPinCi.spec.js` 13 条既有失败在未改动的 `setChenZuYzList` / 选药返回值。
- 15.3：`templateApplyCompletion` 1 条 + `menZhenPinCi` 13 条为既有失败。
- 16.1：`menZhenPinCi.spec.js` 全绿；`liYuanDaiYao.test.js` 9 条因 `isGongXiangYiZhu is not defined`，与本改动无关。
- 省时：`package.json` 与 `yarn.lock` 逐字节一致时，worktree 的 `node_modules` 可从同锁文件的既有工位 APFS clone，免 `yarn install`。

未修遗留（排查线索，不在 DFHIS-33479 范围）：`jianChaCzZhongYiYiZhuService.js:75-78` 中医治疗仍用旧公式；门诊组套不支持保存偏离公式的手工数量/注射数。

## 5. 硬边界

- 需求未确认期望口径前**不改代码**、不建 worktree、不回写云效完成字段（needs_clarification 本来就不写回，防误流转开发测试）。
- 数量换算/单位口径必须用表结构+实证数据验证，禁止拿截图单侧数字定缺陷。
