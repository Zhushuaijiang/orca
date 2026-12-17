# 门诊草药处方规定病种/医疗类别同方一致与收费防死锁（DFHIS-33414）

来源：DFHIS-33414（2026-12-03，阿勒泰哈医院）。
触发词：草药处方、规定病种、医疗类别、病种切换、整方同步、同方分裂、明细分裂、分开收费、结算死锁、guiDingBzBz、guiDingBzBh、guiDingBzZd、yiLiaoLb、setTableGuiDingBzBz、openGuiDingBz、cmpCaoYaoCf、chuFangGuiDingBzConsistency、checkMenZhenYiZhuBeforeJieSuan、同一张处方的药品,不能分开收费、jieSuanGroup、splitJieSuanRowsByGroup、judgeMuLuYiZhuRow、applyMuLuGuiDingForImportMixed。

## 1. 业务口径

- 同一张处方（草药 `chuFangLx=3`，西成药同样）内全部有效明细的 `guiDingBzBz`（规定病种标志）、`guiDingBzBh`（病种编号）、`yiLiaoLb`（医疗类别）必须一致，并与处方头一致。草药处方整方统一，不存在"同方几味走规定病种、几味走普通"。
- 归一化规则（前后端同一套）：`guiDingBzBz` 的 `null`/`''`/`'0'`/`'00'` 都算普通 `'0'`；首位为 `'1'` 归一为 `'10'`，次位为 `'1'` 归一为 `'01'`；`guiDingBzBh`、`yiLiaoLb` 先 `trim` 再比。判"是否一致"前必须先归一化，否则 `0` 与 `''`/`'00'` 会被误判成不一致，把合法普通处方拦掉。
- 后端 `MzYiZhuFyServiceImpl.checkMenZhenYiZhuBeforeJieSuan` 的「同一张处方的药品,不能分开收费!」是合理底线，不得放宽。

## 2. 死锁机理（排障先认这条链）

收费端把分裂的草药处方按明细逐味分进「规定病种 M00500」与「普通」两个结算分组 → 任选一组预结算都被后端同处方不可分拆校验拦截 → 既不能合并结算，也不能拆开结算。

排障顺序：按 `chuFangId` 核对处方头与医嘱明细的三个字段是否分裂（后端取数即 `mzChuFangRepository.findAllByChuFangIdIn` 与 `mzYiZhuRepository.getListYiZhuXxByChuFangIdList`），再回溯是哪个开立环节造成的。错误做法：去改收费后端校验或放开拆分收费。

## 3. 分裂来源（修复前已红测复现）

- **医生站切换病种**（`df-web-menzhenysz` `src/assets/mixins/mengZhenCommonHelper.js` 的 `setTableGuiDingBzBz`）：未保存处方（`originalChuFangData.dtoState=New`）切换医疗类别/规定病种时，原来只在 `dtoMzYiZhuKlList.length>0` 才更新处方头，遍历 `tableData` 也只更新 `multipleSelection` 和空行。已有药名的明细不同步，之后新加的草药继承新病种，同方就分裂。已保存未收费的草药处方点图标主动切换，也被原来的 `else return` 跳过。
- **目录外草药判定**（DFHIS-32978，参数【门诊病历_启用医疗类别对应医嘱目录】开启时）：`judgeMuLuYiZhuRow`、`applyMuLuGuiDingForImportMixed`/`applyMuLuGuiDingForImportCfList` 只把目录外的那一味置 `guiDingBzBz='0'`，同方其余仍是规定病种。现场没开这个参数，本单属联动兜底。医疗类别对应医嘱目录的判定细节另见 `dfhis-domain-feiyong-yibao` 的 `dfhis-shengyu-menzhen-yizhu-mulu`。
- **顶栏病种图标**（`cmpCaoYaoCf.vue`）只读 `tableData[0]`，同方分裂时看不出来。

## 4. 正确做法（四个环节闭环）

- **医生站整方同步**：草药处方或非拆分模式的新建处方切换病种时，不论 `dtoMzYiZhuKlList` 是否为空都刷新处方头，并同步全部未收费/未发药/未删除明细（三个字段加 `guiDingBzZd`、`dtoState`、关联诊断）。已保存未收费未发药的草药处方只在用户主动点 `openGuiDingBz` 时整方同步，且仅当处方头原为 `UnChange` 才标 `Update`；顶部切换不是主动操作，保持原 `return`，避免误改历史已保存处方。`cmpCaoYaoCf.vue` 顶栏图标改为综合全行状态（`resolveCaoYaoGuiDingBzDisplay`），混杂时显示告警；已收费或已发药处方的 `openGuiDingBz` 直接拦截。
- **目录外草药整方处理**：草药处方命中目录外 → 单味选药提示"整张草药处方默认普通，是否继续？"，确认则处方头与全部未收费有效行整方转普通（`guiDingBzBz='0'`，`guiDingBzBh`/`guiDingBzZd`/`yiLiaoLb` 清空），取消返回 `false` 回滚本行；批量导入时任一明细在目录外，该草药处方整方转普通。
- **前端保存前强校验**：纯函数模块 `src/assets/utils/chuFangGuiDingBzConsistency.js`，在 `StepOfValidateMzBl` 里校验 `dtoMzCaoYaoCf`、`dtoMzXiChengCf` 中每张有变更且未删除的处方，排除 Delete/作废/负数量/`ziBeiBz==1` 行，不一致直接置 `returnMsg`/`isSuccess=false` 并 reject。
- **后端保存前底线**：`com.df.cbhis.lc.menzhenjz.support.ChuFangGuiDingBzConsistencyService`（参照同包 `YiZhuFeiYongYiBaoConsistencyService`）。对已有 `chuFangId` 先取库中处方头与未冲销医嘱，再叠加本次 New/Update/Delete，排除 Delete/自备/`chongXiaoBz==1`/`zuoFeiBz==1`/`shuLiang<=0` 后比较。接入点：`ApplicationServiceImpl.saveMenZhenBl`/`saveMenZhenXgXxTcc`、`ChuFangYiZhuServiceImpl.saveChuFang`/`saveChuFangTest`/`newChuFang`，一律 `if (service != null)` 非空调用，避免破坏直接 `new` 实例化的存量单测。
- **收费端存量预检**（`df-web-guahaosf`）：`src/pages/yeWuGn/menZhenSf/js/jieSuanGroup.js` 的 `findSplitPrescriptionGroupConflicts(rows, createGroupItem)` 按 `chuFangId` 查是否落入多个 `groupKey`；`menZhenSf/index.vue` 在 `checkGuiDingBz` 与 `btnOkGuiDingBzClick` 两处前置拦截，提示联系开单医生删改重开，不再弹分组框，也不调用 `splitJieSuanRowsByGroup` 把同处方拆进 `selectedRows` 与 `cacheRows`。

## 5. 坑

- `DTO_MZ_ChuFang_Kl` 与 `MZ_ChuFang` 没有 `yiLiaoLb` 字段，只有 `DTO_MZ_YiZhu_Kl`、`MZ_YiZhu` 有 `getYiLiaoLb()`。处方头只能比 `(guiDingBzBz, guiDingBzBh)`，照抄明细的三元组比较会编译失败。
- `df-mic-lc-menzhen` 存量测试用旧版 Mockito 3.1.0，缺 `MockedStatic`，挡住全量 `compileTestJava`。不改 `build.gradle`，用仓外 init 脚本定向编译，只跑本单及关联一致性单测。
- `dtoState` 两个方向都不能用“非 New／非 UnChange”粗判。整方同步时，**错误做法**是把所有非 New 处方头都改成 `Update`，会把 Delete 复活；**正确做法**是仅 `UnChange/'UnChange'` 转 `Update`，其他状态不变。收费/发药守卫的**错误做法**是用 `dtoState !== 3` 排除明细，3 是 UnChange，这会把已落库行全部排除，导致已收费/已发药明细被放行；**正确做法**是只排除 Delete（`2`/`'2'`/`'Delete'`），让 UnChange 行参与守卫。回归至少覆盖：Delete 头不转 Update、UnChange 已收费行被拦截、Delete 已收费行被忽略。
- 改 `mengZhenCommonHelper.js` 要保持函数抽取签名兼容：`isChuFang=false` 路径不得引用未注入的模块级新符号，`tests/menZhenBl/jianChaCzOrderDiagnosis.test.js`、`muLuYiZhuCheck.test.js` 的源码锚点不能失效。
- 不做边界：不改西成药拆分模式（`chuFangKlMs=拆分`）下跨病种西成药保存时自动拆方的既有行为；不破坏检查治疗 `selectedOrdersOnly` 隔离。

## 6. 证据与边界

- 红测（node 抽取执行）：修复前医生站新建草药处方含 2 味普通草药，切 M00500 后 `headerBz='10'`/`headerBh='M00500'` 而 `herb1Bz='0'`/`herb1Bh=''`；收费端修复前没有 `findSplitPrescriptionGroupConflicts`，`splitJieSuanRowsByGroup` 会把同 `chuFangId` 拆进 `selectedRows` 与 `cacheRows`。
- 最终交付（2026-12-03）：df-web-menzhenysz `d98c1681792b3a73455d00340b0b9c73ef4c6d1c`、df-web-guahaosf `2573b0962cde35d19409f6e08de82bd8346a20b0`、df-mic-lc-menzhen `39afff3a1f717bbf4521bb44d04c2f9cac832e60`，均为 `feature-DFHIS-33414`；五段 his-deliver 均 `stage=ready`，R1/R2 通过。3b1 首轮评审曾抓到 Delete 处方头被改成 Update，3b2 补齐 UnChange/Delete 守卫反例，最终均有通过证据。
- 验证：医生站 5 组 Node 测试、收费端定向测试、后端聚焦单测 26/26 通过，两个前端仓 Node 18 构建通过；后端全量测试仍受既有 Mockito 3.1.0 缺 MockedStatic 阻断，不能写成全量全绿。云效评论 `24765434`，状态「开发测试」。
- 尚未验证：真实环境“开方切换 -> 收费预结算”整链 UI（`runtime_ui=not_verified`）；阿勒泰哈医院 SP20 现场线合入仍需单独授权，不能把 RC 特性分支交付当成现场已发布。
