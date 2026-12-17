---
name: dfhis-daily-fee-statement
description: 设计、修改或评审 DFHIS 病区护士站/住院日费用清单（feiYongQd/feiYongQdOpt）的费用日期、记账日期、打印明细、合计金额、累计金额、打印预览，以及汇总口径、分组键、小计与合计一致性时使用；覆盖 jiFeiRqBz、faShengRq/jiFeiRq 映射与跨日费用验收、FeiYongController#getFeiYongListHzByConditions 五汇总分支（按项目/按核算项目/按日期核算项目/按项目编码/按日期项目）、yiBaoZfBl 分组键、fillSummaryAmountByDetail 回填、核算项目重复、数量0金额残行、小计与合计不符。来源 DFHIS-29160/32156（日期与打印口径）、DFHIS-20691/24130/32882（汇总分组键与回填）。2026-10-30 已并入原 dfhis-ri-feiyong-qd-summary（汇总链路），为其唯一正本。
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

来源：DFHIS-29160（前端日期标志转换）与 DFHIS-32156（打印头金额日期口径，2026-08-24）；DFHIS-20691/24130（汇总分组键历史）与 DFHIS-32882（周口永兴，2026-10-26，汇总分组键与回填双算，原 dfhis-ri-feiyong-qd-summary 并入）。
