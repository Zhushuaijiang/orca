---
name: dfhis-tuiyao-qingling-chain
description: DFHIS 病区护士站退药单（逐日累计退药）保存链路口径与"病区医嘱请领单列表不能为空"缺陷模式。用于病区退药保存报错、退药单/请领单生成、saveZhuRiLjTy、shengChengQingLingByLinYaoDh、bingQuYiZhuQl、领药单号、zy 退药分摊类需求或排障。也用于住院药品请领「待请领医嘱」列表（getListDaiQingLingYiZhuZx）20 秒级卡顿、查询接口抢 gy_xitongxl 序列号行锁，以及药品请领弹窗重复查询、请领时间抢跑和旧响应覆盖的排查与修法（DFHIS-32903、DFHIS-33049）；也用于从医嘱复核/医嘱处理点【请领】打开时不自动查询、先显示旧明细、空选择后旧行残留、displayData 未清（DFHIS-33047）。也用于病区护士站退药页「可退数量不足 / 可退数量为0」误报、退完一条不刷新就退第二条失败、删除退药单后再退药失败、勾选残留的不可见行被重复提交（DFHIS-33122）。触发词：可退数量不足、可退数量为0、删除退药单后再退药、退药勾选残留、selectRow 残留、提交行可见性、filterVisibleTuiYaoRows、康乐模式可退数量。也用于住院药品医嘱撤销/停嘱后给药方式附加费未冲退（自动退药开关「医嘱处理_停嘱自动退药退费」、shouldAutoReturnDrug、自备/嘱托领药方式 3/4 未生成退药执行记录、撤销后无待退药/退药单）的定界与修复，以及该链路的上游触发口径。来源 DFHIS-32631（2026-09-28，岳西县中医院）、DFHIS-32903（2026-10-26，东昉）、DFHIS-33049（2026-11-04，提交记录证据）、DFHIS-33047（2026-11-05，岳西县中医院）、DFHIS-33122（2026-11-12/13 连续两轮重开，海宁皮城康复医院）、DFHIS-33208（2026-11-17，河南汤阴人民医院）。
---

# DFHIS 病区退药→请领链路口径

## 链路地图（逐日累计退药保存）

前端（病区护士站）→ `POST /winbff-linchuangzy/yiZhuZx/saveZhuRiLjTy` → **df-winbff-linchuangzy**（BFF，不改）：

1. `saveZhuRiLjTy(List<DTO_YZ_YiZhuZx> listTyJl)` 逐条校验可退数量（tuiYaoSl、baoZhuangLiang 换算、zuiXiaoDwKtSl 最小单位可退量）。
2. `yiZhuZxApi.saveZhuRiLjTy(zhuRiLjList)` → **df-mic-lc-zhuyuan** `YiZhuZxServiceImpl.saveZhuRiLjTy`，插入逐日累计退药执行记录，返回**领药单号 lingYaoDh**。
3. `yaoPinQlApi.shengChengQingLingByLinYaoDh(lingYaoDh)` → **df-agg-zhuyuanyz** 生成请领申请单。
4. BFF 把退药数量分摊回每条执行记录（`tuiYaohuiTianLingYaoDh`、`tuiYaoGeiYaoFsTuiFei`）。
5. 请领最终落到药房 **df-mic-yaokufang** `YiZhuSqdController#bingQuYiZhuQl(@Size(min=1, message="病区医嘱请领单列表不能为空") List<DTO_YF_YiZhuSqd>)`。

## 上游：医生撤销/停嘱药品医嘱是否生成退药执行记录（DFHIS-33208，2026-11-17）

本技能前面各节从「护士站退药单」开始；本节是它的上游。上游不生成退药执行记录，下游就没有退药请领，agg 的发药标志 6 分支不会触发，药房退费也不会被调用——症状看着像「退药单里没有这条药」，实际根因在医嘱撤销判定。

**症状签名**：关闭「医嘱处理_停嘱自动退药退费」的普通药品位后，撤销自备/嘱托药品医嘱，药品本身不需要药房退药，但发药时按次生成的给药方式附加费（如皮下/皮内/肌肉注射）一直挂着不退。

### 判定点与数据形态

- 入口：`df-mic-lc-zhuyuan` `BingRenYzServiceImpl.cheXiaoYiZhu` → 药品分支 → `processYiFaYao`；停嘱 `tingZhu` 和撤销前检查复用同一个共享判定 `support/ZyYiZhuUtil.shouldAutoReturnDrug`（参数常量 `PARAM_LC_ZY_YZCL_TZZDTYTF`）。
- 参数位序：第 1 位诊疗、第 2 位普通药品、第 3 位静脉配、第 4 位卫材；152 活库值 `1001000000`（第 2 位=0，普通药品自动退药关闭）。
- 领药方式（DAIMALB=10081）：1 基数、3 自备、4 嘱托、7 逐日累计、10 外配。自备/嘱托申请单 `KouJianKcBz=0`、不计药品费，但发药时仍会生成给药方式附加费（`YF_YiZhuSqdFjSf`），所以撤销时必须退这笔附加费。
- 剂型位判定（`shouldAutoReturnDrug` 后半段）：`zhenJiDsyBz==0` 的药品须 `GY_JI_XING.TINGZHUZDTYBZ`（停嘱自动退药标志）=1 才自动退；`zhenJiDsyBz≠0` 直接落到方法末尾 `return true`。自备/嘱托豁免只旁路第 2/3 参数位，剂型、退药方式 4/6、逐日累计 7、不取整 4 的排除顺序与语义不动。写测试桩时忘注入剂型来源（`YkfJiChuYwUtil.jiXingApi` 静态字段）会让该分支读 Redis/Feign，症状是 NPE 或结果被静默改向。
- 执行记录 `yz_yizhuzx.zhixingfl` 第 4 位：1=发药、2=退药、9=作废。自动退药分支由 `YiZhuZxServiceImpl.shengChengTuiYaoZx` 生成第 4 位=2 的退药执行记录（可退数量取反、原领药单号写入来源字段），医嘱发药状态置 4 待退药；**非自动退药分支只把第 4 位从 1 改成 9 并更新，不生成退药记录、不碰费用**。这就是缺口。
- 下游链：退药执行记录 → 病区退药请领（`df-agg-zhuyuanyz` `YaoPinQlServiceImpl`，退药单 `jiaoYiLx=-1` 且发药标志=6）→ `sendChuFaJiFeiMessage` → 药房 `YiZhuFtyApplicationServiceImpl` 按申请单冲退 `YF_YiZhuSqdFjSf`。大凌河历史修复只覆盖领药方式 3/4，外配 10 不在内。

### 错误做法

- 把「自动退药开关关闭」理解成「所有费用都不退」，于是去下游 agg/ykf/护士站找不退费的原因。
- 在 lc 撤销链路里直接跨服务调药房的按申请单退费接口：该接口按申请单整体退，无法区分已执行/未执行，会过度退费，还绕过退药请领与消息/TCC 链路。
- 只在撤销分支写特判：停嘱、撤销前检查各有一份，口径会漂移。
- 把领药方式 3/4 重新加回 `shouldAutoReturnDrug` 的排除列表（历史代码里 `/*, "3", "4"*/` 注释掉的位置就是老口径，不要恢复）。
- 交付/工单回复把撤销结果写成「已自动退费」：撤销只把医嘱发药状态置 4「待退药」并生成待请领的退药执行记录，给药方式附加费的实际冲退发生在病区退药请领之后。对外表述必须写「生成待退药，经退药请领冲退」，不能写「撤销即退费」（评审口径，2026-11-20）。

### 正确做法（DFHIS-33208 已实施）

在共享判定 `shouldAutoReturnDrug` 的药品分支内先识别领药方式 3/4，让它们旁路第 2 位（普通药品）/第 3 位（静脉配）开关位；其余排除条件（退药方式 4/6、领药方式 7 逐日累计、不取整 4、剂型停嘱自动退药位）保持原顺序和语义。这样撤销、停嘱、撤销前检查三个入口自动一致，改动集中在一个纯判定方法，无契约、无跨服务调用，幂等由 `yiFaYaoList` 既有过滤（当前状态已发药且可退数量>0）保证。

- 落点：`ZyYiZhuUtil.java` 新增领药方式 3/4 常量与判定方法，参数位判断加旁路；`ZiBeiZhuoTuiYaoTest` 初版 8 例只断言 `processYiFaYao` 返回状态（4/6），2026-11-20 代码评审判「测试证据不足」后重写为 11 例：打桩 `shengChengTuiYaoZx` + `ArgumentCaptor` 断言插入的退药执行记录（`yuanYiZzXiD` 关联原执行、`zhiXingFl` 第 4 位='2'、`yiCiYl`=原可退量取反、当前状态='0'），`YkfJiChuYwUtil.jiXingApi` 静态反射注入 mock 覆盖剂型位开/关两向，重复撤销（可退量 0）不重复插入；夹具用撤销前形态（`zhiXingFl` 第 4 位=1）与合成标识，不照抄现场作废后形态和真实业务 ID（评审 F2/F5/F6 教训，通用写法见 `dfhis-java-unit-test-guide`「退费/落库链路测试」节）。
- 回归：`ZhuRiLjTuiYaoGuardTest` 3 例 + `LinShiKsyPinCiYzPredicateTest` 4 例；JDK8 + Gradle 6.8.3 用 `-x generateGitProperties` 构建。
- 边界：主路径（撤销 → 退药请领 → 给药方式冲退）需在部署该分支的环境联调；现场已撤销单据的执行记录已作废，无法再走退药单，残留费用只能由收费处按未结算退费人工处理。2026-11-17 实测 152 的 `lc-zhuyuan-test` Job 为 fixed 分支 `feature-DFHIS-31800`，本分支无法部署，阻塞口径见 `dfhis-company-environment` 的 152 环境文件。

## 缺陷模式：静默 continue + 空请领 + @Size 校验（DFHIS-32631 根因）

- **现象**：护士站保存退药单报"病区医嘱请领单列表不能为空"，报错文案来自药房服务校验，极易误导去药房仓找问题。
- **根因链**：lc-zhuyuan 处理执行记录时，原执行记录 `dangQianZt != "1"` 的分支**静默 `continue` 跳过插入却仍返回新领药单号** → BFF 拿着空结果继续调 agg 生成请领 → 申请单为空 → 空调用 `bingQuYiZhuQl` 被 `@Size(min=1)` 拦截。
- **定界方法**：报错文案是哪个服务的 `@Size/@NotEmpty` message，就先定位该校验点，再沿 Feign 调用链**反向**追到第一个产生空集合的环节；不要在报错文案所在仓改表象。

## 修复口径（hotfix-DFHIS-32631，两仓，不改前端/契约/构建文件，无数据变更）

- **df-mic-lc-zhuyuan `cb1567b7`**：`saveZhuRiLjTy` 零插入时抛业务异常（消息含药品名，提示刷新后重试），事务回滚；**部分可退保留 DFHIS-29612 语义**（只拦"整单零插入"，不拦"部分条目可退"）。
- **df-agg-zhuyuanyz `0b7d3e1`**：`shengChengQingLingByLinYaoDh` 对空执行记录/空申请单抛明确业务异常，不再空调用 `bingQuYiZhuQl`。

## 待请领医嘱列表：纯查询接口强取序列号抢 `gy_xitongxl` 行锁（DFHIS-32903，2026-10-26）

**现象**：`GET /api/agg-zhuyuanyz/yaoPinQl/getListDaiQingLingYiZhuZx` 单次 21.8s（TTFB≈总耗时），页面基本不可用；接口本身是纯查询，页面刷新不落库，但 `df_zhushuju.gy_xitongxl.dangqianzhi` 持续增长。

**根因链**：
- `YaoPinQlServiceImpl#getListDaiQingLingYiZhuZx` 走 `resolveYiZhuSqd` → `shengChengYiZhuSqd(..., realQingLing=0)`，预览态也会为每张申请单预取领药单号序列 `yf_yizhusqd_lydh`。
- `pro_xulie_val` 的实现是 `select ... for update` + `update ... +1`，单行排他锁；`yf_yizhusqd_lydh` 是全院药品请领（请领执行/重新请领/退药/医嘱展开卫材自动请领）共用热点行。
- 于是每次列表刷新都排在真实请领事务后面等锁，并发越高越慢；这不是 SQL 慢，而是**查询路径做了写操作**。

**修法**（单仓 df-agg-zhuyuanyz，接口/Controller 不动）：
1. 取号下沉：`resolvePrimaryKey` / `resolveYiZhuSqd` / `shengChengYiZhuSqd` 的取号只在 `realQingLing=1` 分支发生。
2. 预览态用占位号：按既有分组键生成 `PREVIEW-{uuid8}`，**同组同号**（分组键、预览分组不变式不能变）；`RefreshGridViewInfo` 等展示逻辑不依赖号段真实性。
3. **真实请领路径零改动**：序列号与单号连续性、落库数据都不变。
4. `shengChengYiZhuSqd` 是接口公开共享方法：改前必须枚举**全仓调用点 + 外部 Feign 链路**（本次 4 处仓内 + 2 条跨服务），逐一确认是预览还是落库，不能只看本类；确认全是落库才能把取号收进 `realQingLing=1`。
5. 前提确认：前端「确认请领」会重新走 `realQingLing=1` 生成并取新号，预览号只用于展示。若将来有入口把预览返回值直接落库/回传，占位号方案必须重新评估。

**验证口径**：
- 新增 `YaoPinQlServiceImplPreviewNoSequenceTest`：①零取号（mock 序列服务，`verify never` 预览路径）；②分组不变式（同组同号、不同组不同号）；③真领回归（`realQingLing=1` 仍取号）。
- 用 `cleanTest test` 强制重跑（同参数重跑会 UP-TO-DATE 假执行）。
- 本地无法构造并发持锁：`P95<1s`、20 并发持锁 `<2s`、第 3 项"刷新 10 次 `dangqianzhi` 不增长"属现场验收，写进交付说明交现场复测，**不能当本地已验证**。

## 药品请领弹窗的查询时序与竞态（DFHIS-33049）

**现象**：从医嘱复核点打开「请领」时，首查可能早于病区请领截止时间初始化；初始化、病区/病人 watcher 和手动「查询」还可能重复发起请求。切换病区后，旧截止时间或晚到响应会串入新病区，导致列表、勾选状态或 loading 被旧请求覆盖。

**错误做法**：让每个入口各自直接查询；用尚未完成初始化的 `formData.time` 发请求；切病区沿用旧时间；把“最后返回的响应”当作当前结果；初始化失败后永久缓存失败状态。

**正确做法**（提交记录已明确的修复口径）：

1. 所有入口统一经过 `ensureQingLingSjReady`；未完成病区初始化前不查询。从医嘱复核点打开时的首查，与手动查询统一携带同一 `yuZhiXingTimeEndTime`。
2. 以病区键重新计算截止时间；切病区先清空旧时间，避免跨病区串用。参数 `1017714` 未配置时保留 `null`，继续走不传时间的旧语义；初始化失败不缓存，允许下一次重试。
3. 查询使用本地序号，只有最新序号才能回写列表、勾选和 loading；相同条件的在途请求合并，条件真正变化才发新请求。空响应晚到也不能覆盖全量结果。
4. 这类修复可收敛在前端查询编排层，不要为解决重复查询擅改 BUI 公共组件或后端接口契约；交付回归需覆盖首查、切病区、重复点击、旧响应晚到、空响应和初始化失败重试。

**证据边界**：来源为 `df-web-yewugymk` 的 DFHIS-33049 合并提交信息（2026-11-04，cherry-pick `f6acfd3c54d2e77cc13a7ff0a6ffac36600b76bf`）；本次没有会话 transcript，未据此宣称现场性能验证已完成。

## 从医嘱复核/医嘱处理打开请领「不自动查询」的真因（DFHIS-33047，2026-11-05，岳西县中医院）

**现象**：从医嘱复核点【请领】打开药品请领，先显示上一次的旧明细，手动点查询后才变成当前结果（当天药品已请领，正确结果本就该为空）。医嘱处理入口同源。

**先证伪的错误假设**：不要把「打开不查询」当成「缺 mounted 调用」去补一行 `queryDatas()`。`df-web-zhuyuanhsz` `src/pages/YaoPinQingLing/components/YaoPinMingXi.vue` 的 `mounted → init` 在参数/时间/列/字典初始化后已经调用 `queryDatas()`；补 mounted 只会变成重复请求，旧行照样残留。

**真实根因（三处叠加，缺一不可）**：

1. 病人 watcher 只在 `newVal.length > 0` 且数组变化时 `queryDatas()`；选择变空时不进任何清理，旧列表留在屏幕上。
2. `queryDatas()` 开头只清 `tableData`、`soureData`，而表格实际绑定的是 `displayData`（由 `reLoadData()` 从 `tableData/totalData` 复制）。空病人/空病区提前 return 时不走空结果分支，形成「源数据已清、界面仍有旧行」。
3. 没有请求序号：非空请求在途时选择变空，晚到的旧响应仍会回填。

**修法**（收敛在共享 `YaoPinMingXi.vue`，不要在两个入口各抄一份）：

- 病人数组变空也进统一清理：清 `tableData`/`soureData`/`displayData`、汇总和勾选状态；非空变化仍复用 `queryDatas()`，不重复发请求。
- 每次查询递增请求序号；响应入口、库存计算 `await` 之后、异常分支三处都只接受当前序号，空选择时作废在途请求。
- 查询条件、接口和请领业务规则不动，不改 API、参数、构建或锁文件。

**入口清单（同仓共用一个组件，改一处要三处同验）**：

| 入口 | 挂载点 |
| --- | --- |
| 医嘱复核 | `yiZhuFuHe/components/daiFuHe.vue` 动态 import `@/pages/YaoPinQingLing/index.vue` |
| 医嘱处理 | `YiZhuGuanLiVxe/index.vue` 动态 import 同一组件 |
| 直接菜单 | 路由 `/yaoPinQingLing` |

直接菜单要同时覆盖「打开自动查询」和「手动查询不回归」；只修医嘱复核会漏掉医嘱处理这个兄弟入口。

**验收口径（可复用）**：

- 152 真实后端 + devDebug 灰度加载最终提交的本地构建即可验收，不必等 152 部署包更新（部署包滞后时在交付说明里注明发布后复核）。
- 竞态类修复必须做负向对照，不能只测修复后的正常路径：用父提交（本次 `cc6bb5f8`）构建，把旧请求延迟 8 秒返回，能复现旧行残留；同一场景在修复提交下最终为空，才算证明守卫有效。
- 定向单测 8/8；全量 18 套件中既有 `tests/unit/yiZhuZhengLiTimeDisabled.spec.js`（DFHIS-32307 相关）失败与本单无关，交付时写明即可，不要顺手改。

## 病区护士站退药页「可退数量不足 / 可退数量为0」误报（DFHIS-33122，连续两轮重开）

同一句报错有两个完全不同的根因。先按「界面显示的数量与被服务端校验的那一行是不是同一行」分流。

### 场景 A：可退数量足够却提示「可退数量不足」（第一轮）

- **现象**：退完第一条执行记录，不刷新页面直接退第二条 → 报「可退数量不足，不能退药，请刷新界面重试!」；先刷新再退就正常。
- **根因**：康乐模式（参数 `医嘱处理_耗材扫码处理模式=2`，DFHIS-32437 的 `fillKeTuiSlBySqd`）把可退数量按**申请单/请领口径**回算。一条执行记录自身数量 1、可退数量会显示成 2。前端 `yaoPinXiangQing#yiZhuTy` 直接把 `d.yiCiYl = d.keTuiSl` 当退药数量提交；服务端 `yaoPinTy` 按该执行记录真实 `keTuiSl=1` 校验 → 整批拒绝。
- **修法**：
  1. 自动填单数量取 `min(keTuiSl, 本行 yiCiYl)`：一条执行记录最多退掉它自己发出去的数量，不要直接用 keTuiSl。
  2. 编辑上限同样按这个上限收口。旧实现拿编辑前旧值当唯一上限，旧值缺失时 `parseInt` 为 NaN 会全部放行。
  3. 保存失败时清 `selectRow` 并 `refreshData()` 自愈，不要让用户手动刷新。
- **落点**：df-web-zhuyuanhsz `6b7a753d`（数量钳制 + 勾选残留清理）。测试确认「修改后重新测试不再报错」。

### 场景 B：删退药单后再退药提示「可退数量为0」（第二轮）

- **现象**：勾选一行退药并保存 → 删除退药单 → 再对另一行点退药 → 保存报「可退数量为0，不允许退药」，可界面上那行明明显示数量/可退数量 1。有时「点退药没反应」。
- **根因链**（部署包 release_2.15.3_250515 现场复现）：
  1. 删除退药单后网格数据整体替换，但 `containerYou` 的 `selectRow` 没清空，历史行对象界面上已不可见却仍在选中集合里。
  2. 再点退药时 `getDbClickSj` 用 key map 合并历史勾选，把不可见残留行又捞回来。
  3. 保存把「可见行 + 不可见残留行」一起提交，服务端按残留行对应的原执行记录（已作废退药明细、可退数量 0）校验，整单拒绝并回滚；所以界面上看得见的那行永远显示 1。
  4. 「点退药没反应」：上一轮的失败自愈刷新执行后，该行发药状态已不是 1，`yiZhuTy` 对非 1 状态静默 `return`，表现为无响应。
- **错误做法**：只在 `refreshData` 里 `clearSelection()` 就宣布修复。删除退药单有「有单号 / 无单号」两个分支，还有删除明细行、点击退药记录等路径；只要有一条路径没清、或 `getDbClickSj` 会重新合并，残留就会回来。上一轮就是在这里过度声明「已杜绝重复提交」，被测试按删除退药单路径再次打开。
- **正确做法（三层，缺一不可）**：
  1. **提交前可见性收敛**：`saveYaoPinTy` 里把 `selectRow` 与「当前待退药明细网格真实展示的数据」求交集，只提交可见行；全部被过滤时提示「请选择医嘱!」且不发请求。下游校验、给药方式、锚点插件、逐日拆分都用过滤后的行。这是唯一不依赖各入口自觉清状态的兜底。
  2. **所有状态变更路径清空**：refreshData、点击退药记录、删除退药单（有单号/无单号）、删除明细行，都同时清 `selectRow` 与网格勾选（DevExtreme 用 `clearSelection()`）。
  3. **不要静默 return**：`yiZhuTy` 对非 1 发药状态改为明确提示（如「该药品当前发药状态不允许退药,请刷新界面后重试!」），否则用户只看到「点了没反应」。
- **行键**：拆单后同一执行记录 ID 会对应多张申请单（不同领药单号），可见性比较必须用 `yizhuzxid|lingyaodh` 组合键；只比 yizhuzxid 会把同医嘱其它申请单误判为同一行。
- **落点**：release_2.15.3_250515 `5f1e8fc3`；RC 需求分支 `3820eb23`，cherry-pick `8c154403` 到 RC_2.16.1_250514。

### 排障口径：先看提交报文，不要先查库

- 界面显示可退 1、服务端说 0 → 说明**提交报文里有界面上看不见的行**。抓 `POST /winbff-linchuangzy/yiZhuZx/saveYaoPinTy` 请求体，按 `yizhuzxid` 对照当前网格行；报文里出现多个 yizhuzxid、或出现已作废退药明细的 ID，就是选中集合残留，不要去查 `keTuiSl`、不要怀疑后端校验。
- A/B 对照：部署包提交 2 行 → `returnCode=0`；修复构建挂本地壳（`/apps/12` + `LOCAL_APP=1`）同一操作只提交 1 行 → `returnCode=1`。保存请求的 `rows` 数量本身就是验收断言。

### 发布线差异（改前端前先确认）

- 同一页面在两条发布线上是两套表格实现：release_2.15.3_250515 是 **vxe-table**，RC_2.16.1_250514 是 **df-dx-table/DevExtreme**。勾选清空 API、选择模型和 `getDbClickSj` 是否有合并逻辑都不同，同一修复要两套适配，不能只改一条线就宣布完成。
- 单测与构建：两条线各自 `tests/unit/yiZhuTuiYao/`（发布线 3 套件 34 用例、RC 线 3 套件 32 用例）通过，`vue-cli-service build` exit 0，并确认修复字符串与过滤器进了 dist chunk。




- df-mic-lc-zhuyuan：`ZhuRiLjTuiYaoGuardTest`（零插入抛异常/含药品名/部分可退放行）。
- df-agg-zhuyuanyz：`ShengChengQingLingKongGuardTest` + 既有 `YaoPinQlServiceImplTest` 回归。
- JDK 11 + Gradle 6.9.4；隔离 worktree 构建的 generateGitProperties/QueryDSL generated churn 坑见 [[dfhis-java-unit-test-guide]]。
- 护士站药品请领勾选草药拆组（独立分类毒）：见 `dfhis-qingling-caoyao-dulifl`。
- 住院卫材发料/核销（本链路的下一跳）：见 `dfhis-weicai-faliao-auto-execute`。
- 同仓（df-mic-yaokufang）门诊预占库存按零售价/批号过滤与"预占库存不足"误报：见 `dfhis-menzhen-yuzhan-price-filter`。
- 病区护士站日费用清单汇总分组键/回填双算（同属 df-web-zhuyuanhsz / df-mic-jj-zhuyuan 链路）：见 `dfhis-daily-fee-statement`（2026-10-30 起为正本，原 `dfhis-ri-feiyong-qd-summary` 已并入）。
- 重开流程与「只覆盖部分路径不得宣布已杜绝」的通用教训：见 `dfhis-reopen-lessons/docs/process-lessons.md` 第 14 条。
