---
name: dfhis-menzhen-yuzhan-price-filter
description: DFHIS 门诊预占库存"过滤字段清空"嵌套条件缺陷模式：按批号选药（门诊发药_临床开立项目选择模式=2）时零售价未按【预占库存_诊间开药是否按零售价选择药品】清空，库存按零售价精确等值过滤后有库存仍报"预占库存不足"。用于门诊医生站预占库存不足误报、按批号/按零售价选药参数组合、ChuRuKuGyServiceImpl handleGroupByChuFang / yuZhanKcBySimpleConditions 过滤改动、panDuanYaoPinKc 与保存接口结论不一致类排障。来源 DFHIS-32806（2026-10-20，东昉 152 环境，hotfix 提交 1b32cd153）。
---

# DFHIS 门诊预占库存按零售价过滤（批号模式解耦）

## 参数与链路（df-mic-yaokufang，基线 origin/RC_2.16.1_250514；行号供参考，漂移后按符号 grep）

- 参数【门诊发药_临床开立项目选择模式】`yuZhanMs`：=2 按批号/效期选择；`qiTaSx3` 首位=1 同属批号类条件。
- 参数【预占库存_诊间开药是否按零售价选择药品】`shiFouLingShouJiaYz`：=1 才按零售价过滤。
- BFF df-bff-lingchuangmz `MenZhenYuZhanServiceImpl` 把 `biaoZhunJia`（标准价）塞进 `lingShouJia` 入参——口径：**不改 BFF，服务端治理**。
- 药品预占链（新旧两条都汇入 `handleGroupByChuFang`）：`yuZhanKcByConditionsV2 → yuZhanBenDiKcByConditionsV2 → handleYaoPinYuZhanV2 → handleGroupByChuFang`；旧链 `doYuZhanBenDiKcByConditions → handleYaoPinYuZhan → handleGroupByChuFang`。
- 底层过滤 `YF_KuCun2DslReposositoryImpl#findAllByYaoPinList`：入参 lingShouJia≠0 → 按 `lingShouJiaLsl/lingShouJiaZsl` **精确等值**；=0 → 不过滤。即零售价差一分钱整批库存被滤为 0。

## 缺陷模式（DFHIS-32806 根因）

清空 `lingShouJia` 的代码嵌在"非批号模式"分支（`!yuZhanMs==2 && qiTaSx3首位!=1`）内 → 模式=2 时整段跳过，lingShouJia 残留 BFF 标准价 → 库存精确等值过滤滤掉实际批次（yf_kucun2 批次价 ≠ gy_yaopinjg.DANJIA1 标准价时必踩）→ 有库存仍报"预占库存不足"。

排障信号：

- HAR 里检查接口 `panDuanYaoPinKc`（lingShouJia=0）不报不足、保存接口 `saveMenZhenBlReturnData`（biaoZhunJia）报库存 0——**检查与保存结论不一致**是嵌套清价缺陷的典型信号；对照组 `getYaoFangPiCiKcJg2` 是无条件按参数清价的，可对照行为。
- 卫材路径（卫材发料/预占）已在条件外清价，是正确参照写法。

## 修复口径（错误做法 vs 正确做法）

- **错误**：只修 `handleGroupByChuFang`。同段缺陷代码有**两份拷贝**：`yuZhanKcBySimpleConditions`（调用方 `ChufangFtyApplicationServiceImpl`，门诊发药处方**退药后重新预占**场景）必须同修，否则退药重开仍误报。
- **正确**：过滤字段解耦——批号/效期清空仍由 `yuZhanMs/qiTaSx3` 控制；零售价清空只由 `shiFouLingShouJiaYz` 独立控制；保留 `yiShouWfLx==0`（医生网返写）不清价例外。两处共用 helper（`applyChuFangYuZhanFilter` / `clearLingShouJiaIfNotFilteredByPrice`），不再复制条件块。
- 回归红线：价格参数=1 时行为必须与修复前完全一致（DFHIS-31045 批号选择语义）；不改 BFF、库存价格、契约、构建文件。

## 验证

- 单测组合：模式2+价0 → 清零售价、保留批号/效期；模式2+价1 → 全保留；模式1+价0 → 全清（参照 `ChuRuKuGyServiceImplYuZhanFilterTest`，7 用例）。
- df-mic-yaokufang 全模块 962 测试含 **5 个存量失败**（2026-10-20 基线即失败）；交付前先跑基线对照再归因。Gradle 6.8.3 / JDK 详见 [[dfhis-java-unit-test-guide]]。

## 关联

- 同仓退药→请领链路：[[dfhis-tuiyao-qingling-chain]]
