---
name: dfhis-daily-fee-statement
description: 设计、修改或评审 DFHIS 病区护士站/住院日费用清单（feiYongQd/feiYongQdOpt）的费用日期、记账日期、打印明细、合计金额、累计金额、打印预览，以及汇总口径、分组键、小计与合计一致性时使用；覆盖 jiFeiRqBz、faShengRq/jiFeiRq 映射与跨日费用验收、FeiYongController#getFeiYongListHzByConditions 五汇总分支（按项目/按核算项目/按日期核算项目/按项目编码/按日期项目）、yiBaoZfBl 分组键、fillSummaryAmountByDetail 回填、核算项目重复、数量0金额残行、小计与合计不符、BigDecimal 分组键 scale 不等（normalizeDecimalKey）、前端数量守卫 fail-closed、toFiniteNumber 数值解析、明细可退数量被 BFF 内存扣减（populateDaiTuiSl / daiYaoFangQrTySl）。来源 DFHIS-29160/32156（日期与打印口径）、DFHIS-20691/24130/32882（汇总分组键与回填）。2026-10-30 已并入原 dfhis-ri-feiyong-qd-summary（汇总链路），为其唯一正本。
---

# DFHIS 住院日费用清单日期、打印与汇总口径

## 适用场景

- 病区护士站 `feiYongQd` / `feiYongQdOpt` 页面查询与打印金额、明细不一致。
- 选择“费用日期”或“记账日期”后，打印仍固定使用另一日期口径。
- 修改 `getListBingRenFyQdByBingRenZyIdList`、合计金额或累计金额查询。
- 小计与合计不符、核算项目重复、数量0金额残行等汇总行异常。

## 当前契约

页面查询和打印接口的标志值不是同一套枚举，不能直接透传：

| 业务口径 | 页面 `timeLx` | 打印接口 `jiFeiRqBz` | 数据库字段 |
| --- | --- | --- | --- |
| 费用日期 | `1` | `2` | `zy_feiyong1.faShengRq` |
| 记账日期 | `2` | `1`（`null` 也按历史记账日期兼容） | `zy_feiyong1.jiFeiRq` |

优化版前端应完成上述转换。共享控制器/API 已有 `jiFeiRqBz` 时，不要新增 DTO/Req/Feign 字段，也不要修改项目本地 `*-api` 或构建依赖。

## 定位链路

```text
df-web-zhuyuanhsz /feiYongQdOpt
→ printHandler
→ POST jj-zhuyuan/feiYong/getListBingRenFyQdByBingRenZyIdList
→ FeiYongController
→ FeiYongServiceImpl#getListBingRenFyQdByJieSuanXh
→ FeiYong1DslRepositoryImpl
```

排查时必须分别验证三类数据，不能看到打印明细已按日期过滤就停止：

1. 明细集合：日期范围谓词使用哪个字段。
2. 合计金额：按日分组与服务层区间过滤使用哪个字段。
3. 累计金额：从入院至结束时间的截止谓词使用哪个字段。

DFHIS-32156 的根因是打印明细已经使用所选日期字段，但打印头合计/累计辅助查询仍固定按 `jiFeiRq`，所以页面和打印金额不一致。DFHIS-29160 处理的是前端打印标志转换，不能把两类问题混为同一修复。

## 最小修复规则

- 在后端内部 DSL 统一解析报表日期字段：`jiFeiRqBz == 2` 取 `faShengRq`，其余值取 `jiFeiRq`。
- 同一解析结果必须用于目标打印链路的按日金额分组和累计截止条件。
- 保留旧方法/无标志调用的记账日期行为，避免影响未纳入需求的简要清单、费用核对等公开端点。
- 只有取得消费者证据和对应测试后，才可把同类语义扩展到其他端点；“代码相似”不是扩大范围的理由。
- 不改构建/锁文件，不切本地 project 依赖；确需共享契约时才先改 `df-his-api` 并制定发布、调用方编译计划。

## 验证矩阵（日期与打印）

- 单元测试至少覆盖：费用日期、记账日期、空标志兼容。
- 编译/模块测试必须证明内部接口重载和目标服务调用一致；不要把字段选择测试表述成数据库行为测试。
- 使用存在跨日差异的数据做运行验证：同一费用的 `faShengRq` 与 `jiFeiRq` 分属不同日期。
- 两种日期类型分别比较页面与打印的统计日期、明细集合、合计金额、累计金额。
- 连续切换日期类型后再次打印，确认不残留上一次条件。
- 没有部署后的跨日数据与打印预览证据时，只能交付到开发测试，不能宣称现场或生产验收完成。

## 汇总链路、分组键与前端回填（2026-10-30 并入原 dfhis-ri-feiyong-qd-summary）

后端：`df-mic-jj-zhuyuan` `FeiYongController#getFeiYongListHzByConditions`，五个汇总分支：按日期核算项目汇总(~1038)、按核算项目汇总(~1083)、**按项目汇总**(~1123)、按项目编码汇总(~1170)、按日期项目汇总(~1250)。前端：`df-web-zhuyuanhsz`，菜单入口统一走 `feiYongQdDIalog`，`feiYongQdOpt` 菜单以 `optimized=true` 渲染优化版组件（DFHIS-32156 挂载）。

### 坑 1：截图 URL ≠ 真实组件

- **错误做法**：见 URL `/zy_xxx/feiYongQd` 就定位到 `pages/feiYongQd/index.vue`。
- **正确做法**：部署版旧 `feiYongQd` 页面没有小计行逻辑；有小计/汇总回填行为的截图实际是 `feiYongQdOpt` 优化版。用菜单路由 + 组件挂载 + 部署版本提交历史三重证据确认归属，再动手。

### 坑 2：医保字段进分组键 → 净额残行（32882 根因）

- **历史链**：DFHIS-20691（2024-07）把 `yiBaoZfBl` 加进**全部**分支分组键 → DFHIS-24130（2025-01，休宁）发现核算项目重复，只把按日期核算项目汇总、按核算项目汇总两个分支改回（留注释"注意 医保等级不能写入group by"），**漏了按项目汇总分支** → 2 年后 DFHIS-32882（周口永兴）同缺陷复发。
- **机理**：补退对冲对的残行自付比例停留 0（DBA 批量修正遗留脏数据），分组键含 `yiBaoZfBl` 把净额已为 0/0 的对冲对拆成独立残行显示。
- **规则**：医保等级/自付比例类字段**不进 group by**（医保会回写该字段，同项目分裂）；改任一分支的分组口径时，必须逐分支核对同文件全部 5 个汇总分支，只修报障分支 = 埋下一颗残留雷（与 memory「SP20线32636残留」的"逐发布线核验"同构，这里是逐分支核验）。

### 坑 3：前端回填双算（32882 第二层）

- `fillSummaryAmountByDetail`（DFHIS-31333 引入，结算口径一致性）按项目 key 把明细金额回填到汇总行；同项目若因坑 2 拆成两行，回填互相覆盖成**项目总额** → 显示 数量0/金额64 与 2/64，小计 128 ≠ 合计 64。
- **修复口径**：回填仅"唯一命中"才生效，同 key 多行保持后端金额不覆盖（hotfix-DFHIS-32882 两仓：后端 `58f083579` 分组键去 yiBaoZfBl + 5 用例；前端 `84263d53` 唯一命中回填 + 纯函数抽取 + 8 用例）。

### 坑 4：汇总分支漏 `heSuanXm` + 无分隔符拼接 + 回填无数量守卫 + 负可退丢行（DFHIS-33489）

- **机理**：`FeiYongController#getFeiYongListHzByConditions` 的 `按项目汇总` / `按项目编码汇总` / `按日期项目汇总` 未含 `heSuanXm`，且 5 个分支直拼无分隔符；当同一患者同项目同单价跨不同 `hesuanxm`（如字典调整核算分类）时，后端按 `faShengRq desc` 合为 1 行并取最新 `heSuanXm`（如 `数量=7, 金额=112`），而前端 `fillSummaryAmountByDetail` 与 `showMx` 均按 `heSuanXm` 匹配/过滤，导致金额被半覆盖为新分类净额（如 `数量=7, 金额=48`）、旧分类金额从左表行与小计消失、右表仅见新分类 3 条。另 `feiYongMx.vue`（优化版与旧版）曾仅保留 `keTuiSl > 0` 与 `keTuiSl === 0`，未勾「显示可退费记录」时会丢弃 `keTuiSl < 0` 的减项记录。
- **修复口径**（`feature-DFHIS-33489`，基线 `release_2.15.3_SP20_261013`）：后端 5 分支统一用 `Arrays.asList(...)` 结构化键且全含 `heSuanXm`（保留 `按项目编码汇总`/`按日期项目汇总` 既有 `yiBaoZfBl`）；前端 `fillSummaryAmountByDetail` 在汇总与命中明细均带有限 `shuLiang` 时才比较差值（**首版口径，已被独立评审续修推翻**，终版见下「独立评审续修点」第 3 条）；共用 `splitFeeDetailsByRefundable` 把 `keTuiSl` 解析为有限数且 `> 0` 的行归可退组，其余（`0`、负数减项、空值或非法值）归不可退组，不再丢行。
- **独立评审续修点（首版交付后补修，两仓各追加 1 条提交；下次直接写终版。证据：工位源码静态核对，测试与门户差分结果取自会话记录，未复跑）**：
  1. **结构化键里的 `BigDecimal` 分量不能直接 `toString()` 入键**：`16.0` 与 `16.00`、`0` 与 `0.00` 会成为不同键，同价行被拆开。统一经 `normalizeDecimalKey` 归一——`null` 归 `""`、数值为 0（按 `compareTo`）归 `"0"`、其余 `stripTrailingZeros().toPlainString()`；`jieSuanJia`、`yiBaoZfBl` 都要走。
  2. **按日期的两个分支，键里的 `faShengRq` 先判空**（`faShengRq == null ? "" : format.format(faShengRq)`），空日期不进格式化、单独成键。
  3. **前端数量守卫必须 fail-closed**：首版「双方都是有限数值才比较」在缺值或非法值时放行回填，半覆盖仍可能发生。终版：汇总行或任一命中明细只要携带数量字段，就要求双方数量都合法且净数量一致，否则保留接口原金额；双方都不带数量才走原回填（兼容不传数量的旧调用）。
  4. **数值解析不要用裸 `Number()`**：`Number('  ')`、`Number([])`、`Number(null)` 都是 `0`，`Number(true)` 是 `1`，空白、布尔、数组会被当成合法数量。`toFiniteNumber` 只认有限 `number` 与去空白后非空且可解析的 `string`，其余返回 `null`。
  5. 容差随量级放大：`max(1e-6, max(|明细净数量|, |汇总数量|) × 1e-12)`，避免大数量浮点累加误判。
- **勘误与范围边界（同轮补证，未在本单改码）**：
  - 明细接口 `getFeiYongListByConditions` 返回的 `keTuiSl` **不等于库值**：`df-bff-zhuyuansf` `BingRenGlServiceImpl#populateDaiTuiSl` 对药品医嘱在内存里按 `keTuiSl - daiYaoFangQrTySl` 扣减（`keTuiJe` 不扣），诊疗项目不触发；SP20 与 16.1 的行号不同，按方法名定位。排查「可退数量不对」先分清是 BFF 扣减还是 `zy_feiyong1.ketuisl` 本身。
  - `df-web-pishisy` 调的是门诊 `/jj-guahao/` 的费用接口，住院侧 `getFeiYongListHzByConditions` 的修复不覆盖它，门诊同类问题另核门诊链路。
  - 同页 `feiYongQdOpt/index.vue` 另有既有问题未修（会话记录，未逐项核实）：`key-expr="bingRenZyId"` 重复主键、`endTime` 截断到 `:00`、`showMx` 传 `chongXiaoJl: null`；该页再报「末尾几分钟费用缺失」或选择错位，先查这几处。
- **发布状态（2026-12-09）**：需求分支基于客户现场线 SP20，合 `15.3` / `16.1` 只能 `cherry-pick`（`--merge-base=SP20`，0 冲突），直接 `git merge` 会冲突并带入 SP20 历史。已合 `16.1`（`df-mic-jj-zhuyuan` `5ef9a907..24a23034`、`df-web-zhuyuanhsz` `9b28355d6..e0c38e81`，`patch-id` 一致，定向测试 `11/11`、Jest `24/24`）；**客户线 SP20 与 15.3 未合、未部署**，合入 16.1 不等于广丰现场生效。现场原始 `zy_feiyong1` 记录未直连核查，待现场按只读 SQL 补核。差分验证脚本样板在工单目录 `DFHIS-33489/e2e/verify-daily-fee-statement.cjs`（199 门户、route 回源挂本地 `dist`、只拦截只读查询接口注入合成夹具）。
- **补充**：`getFeiYongListByConditions` 实际经 `/winbff-zhuyuansf/bingRenGl/getFeiYongListByConditions`（只回填编码/规格/执行标志/待退药数，其中 `feiYongBm` 来自 `df_zhushuju.gy_shoufeixm.biaozhunbm`，非 `zy_feiyong1` 物理列）；`getFeiYongConditions` 路径为 `/jj-zhuyuan/feiYongCl/getFeiYongConditions`。

### 汇总排障口径

- 小计与合计不符时先判哪边错：合计接口走 `SUM(ROUND)` 净额口径，是正确基准；先怀疑明细/汇总行拆分与前端回填。
- 分组键历史用 `git log -S "yiBaoZfBl"` 逐提交核（20691/24130 都能这样翻出）。
- BFF 及其他调用方不读 `zfBl`，去键对下游无影响；动口径前仍要 grep 调用方消费点核实。

## 关联技能

- 云效归档、隔离 worktree 和回写：`yunxiao-requirement-archiver`
- JDK/Gradle、测试、构建及环境验证：`his-workflow-harness`
- 公司环境与只读数据检查：`dfhis-company-environment`
- 门诊侧金额口径：`dfhis-outpatient-amount-consistency`
- 同仓护士站退药链路：`dfhis-tuiyao-qingling-chain`

来源：DFHIS-29160（前端日期标志转换）与 DFHIS-32156（打印头金额日期口径，2026-08-24）；DFHIS-20691/24130（汇总分组键历史）、DFHIS-32882（周口永兴，2026-10-26，汇总分组键与回填双算，原 dfhis-ri-feiyong-qd-summary 并入）与 DFHIS-33489（广丰区人民医院，2026-12-09，跨 `heSuanXm` 漏分组/回填数量守卫/负可退减项丢行）。
