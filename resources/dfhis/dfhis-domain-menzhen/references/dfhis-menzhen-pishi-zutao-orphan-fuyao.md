# 门诊皮试医嘱存组套后再套用，生成无主药的孤立辅药（DFHIS-33523）

> 来源：DFHIS-33523（2026-12-11，199 测试环境）。仓 `df-web-menzhenysz`，基线 199 现网分支 `release_2.15.3_250515`，提交 `4dca0a95b`（仅推 `feature-DFHIS-33523`，**未合发布线、未发版复验**）。
> 证据等级：199 只读库＋源码直读＋15 场景源码级回归＋199 运行态只读 A/B（7/7 断言、零写库）。同一逻辑在 16.1 同样存在，其他发布线未修；16.1 的合入 2026-12-11 在途未推，见 §7。

## 1. 现象

含皮试的西药处方（主药＋皮试主药＋皮试联动溶媒）在门诊病历「组套设置」存为组套后再「套用」，处方里多出一条没有主药的辅药行：给药方式＝辅药、给药科室回退成开单科室、无并组标识。

## 2. 根因链（4 个断点）

1. **皮试拆分的数据模型**（后端 `df-bff-lingchuangmz` `ApplicationServiceImpl.java`，本单不改）：
   - 原液皮试主药：`shuJuLy=14`，给药方式类型＝皮试（字典 `gy_geiyaofs.geiyaofslx='15'`）。
   - 皮试联动溶媒：`shuJuLy=16`（药品连带项目）、`geiYaoFsId=8`、类型＝辅药（`'7'`）、成组医嘱 ID（库列 `chengzuyzid`）指向皮试主药。
   - 皮试液皮试首行：`shuJuLy=16`、类型＝皮试。
2. **显示同步掩盖了类型**：参数【医嘱_辅药给药方式名称与主药保持一致】=1 时，`displayChengZuBz` 把同组辅药的 `geiYaoFsMc` 同步成「皮试」，但 `geiYaoFsId`／类型仍是 `8`／辅药——界面上像皮试行，底层是辅药行。
3. **存组套只滤了皮试主药**：`zuTaoChuangJian` 原先只跳过 `shuJuLy===14` 与负数量行，溶媒行（16）漏滤，按 `geiYaoFsId=8` 被重排成独立一组落库（`df_lc_menzhen.lcgy_menzhenzt_yizhu`：独立 `zuhao`、`zhuyaobz=0`、`geiyaofsid=8`、`geiyaofsmc='皮试'`）。
4. **套用端放行孤立辅药**：`importBingLiTaoYong` → `generateXiChengCf` 按字典把 `geiYaoFsId=8` 还原成「辅药」，`StepOfCalcGroupShuLiang` 对单行辅药组直接放行。

连带缺陷：`zuTaoDataYaoPinXcy.vue` 的 `applyFuYaoGeiYaoFsLxForBind` 只凭成组标志就把存量老组套的独立单行主药误标成辅药；`generateXiChengCf` 把字符串 `'0'` 当有效组键，导致串组。

## 3. 正确做法（已落地：`zuTaoChuFangFilter.js` 纯函数统一口径）

| 环节 | 函数（以工位源码导出名为准） | 规则 |
| --- | --- | --- |
| 存组套 | `filterXiChengChuFangForZuTao`（西成药）／`filterCaoYaoYiZhuForZuTao`（草药） | 先剔删除行（`dtoState` 为 Delete）、负数量、空项目 ID；按成组医嘱 ID 分组（无效或 `'0'` 时退回非 0 `zuHao`），组内任一行 `shuJuLy∈{14,16}` 或类型＝皮试 ⇒ 整组跳过；剩余组若全是辅药 ⇒ 丢弃；1 行主药规范为 `zuHao=0`，多行成组分配连续 `zuHao`、主药排前、主药标志 1／其余 0 |
| 组套编辑绑定 | `resolveGeiYaoFsLxForZuTaoRow` | 优先按 `geiYaoFsId` 查给药方式字典取真实类型；字典未命中才对「多行成组非首行（`zuHao` 有效且 `chengZuBz∈{2,3}`）」补辅药类型 |
| 套用前置 | `filterOrphanFuYaoForApply` | `importBingLiTaoYong` 组装后、库存试算前剔除无主药的辅药（含存量脏组套、只勾辅药），提示「【药品名】缺少主药，已跳过生成辅药医嘱」 |
| 成组终态 | `partitionOrphanFuYaoGroups` | `StepOfCalcGroupShuLiang` 对最终每组校验：单行辅药或全辅药组拒绝输出（主药在套用中被跳过时也拦） |
| 历史病历套用 | `filterPiShiYiZhuForHistoryApply` | `taoYongpPathOfChuFang` 模式 1（非拆分）同样整组过滤皮试行 |

辅药判定不看单一标志：类型＝辅药、或字典命中辅药、或 `fuYiZhuId` 指向他行；**不得**仅凭成组标志把独立主药当辅药。

## 4. 错误做法（实现与评审时避开）

- 只加「类型＝皮试 或 `shuJuLy===14`」过滤（工单补充建议的简化方案）：199 实库证明溶媒是 `shuJuLy=16`＋类型辅药，仍漏滤，且兜不住存量脏组套。
- 改后端把溶媒改成 `shuJuLy=14`：历史数据与下游费用／统计依赖 16，风险大且不覆盖存量。
- 用显示名（`geiYaoFsMc='皮试'`）判皮试：显示名会被参数同步改写，只认 `shuJuLy` 与类型／字典。
- 批量清洗历史组套：未做，靠套用端防线兜底（医生可重新保存或删除污染行）。

## 5. 排查配方

1. 查就诊医嘱：按 `shuJuLy`（11 主药／14 皮试主药／16 连带项目）＋`geiyaofsid`＋`geiyaofslx`＋成组医嘱 ID 分组看，不看名称。
2. 查组套明细：`lcgy_menzhenzt_yizhu` 的 `zuhao`／`zhuyaobz`／`geiyaofsid`／`geiyaofsmc`；孤立辅药的特征是独立 `zuhao`＋`geiyaofsid=8`＋名称「皮试」＋`zhuyaobz=0`。
3. 环境部署分支以 `/apps/04/config.json` 为准（本单 199 实为 `release_2.15.3_250515`，工单描述误写成 `RC_2.16.1_250514`）。
4. 回归面：`zuTaoPiShiOrphanFuYao.test.js` 15 场景；参数【医嘱_辅药给药方式名称与主药保持一致】0／1 两档 ×【门诊医嘱_启用抗菌药物信息填写】0／1 两档都要过；199 只读 A/B 脚本 `e2e/verify-199-ab.cjs`。

## 6. 兄弟入口（本单未改）

- `df-web-cunyigzz`（村医工作站）：列为已知兄弟仓，未改，是否同逻辑未核。
- AI 助手 `orderset.apply*` 套用入口：按 PRD 走同一套用链、由套用端防线覆盖，未单独验证。

## 7. 交付状态与证据边界

- 已推 feature 分支并转「开发测试」，待合入 `release_2.15.3_250515`（按需同步 `RC_2.16.1_250514`）后在线验证。
- 16.1 合线在途、未完成（2026-12-11 只读直读合并副本）：本地 `merge/DFHIS-33523/16.1` 上 cherry-pick 为 `c2405bc3c`（基线 `58c0dd2a7`），`dist` 构建通过；回归为 node 11 过／2 败（`tests/hisQc` 两个保存通知用例）、定向 Jest 8 套件 6 过／2 败（35 例），是否 16.1 存量失败未对照；**未推送**，`RC_2.16.1_250514` 上没有这次提交。卡点是 16.1 运行态 A/B 脚本在 152 门户基线阶段报 `failed to pick 门（急）诊医生站`：脚本照搬 199 门户的选系统写法（点「请选择系统」后在 `.applicationPop` 里按名点选，等 10 秒），在 16.1 的 152 登录壳上没选到。原因未查证——假设是 16.1 壳登录页的系统选择结构与 199（15.3 线）不同；确认前不要把 199 的选系统写法当成跨线可复用。
- 现场打印与真实发版后的页面未复验；存量脏组套只做了只读 A/B，未清洗。

关联：[dfhis-menzhen-changyong-pinci-geiyaofs.md](dfhis-menzhen-changyong-pinci-geiyaofs.md)（给药方式字典）、`dfhis-yizhu-kaili`（住院侧成组医嘱 `zuHao`／主辅药口径）。
