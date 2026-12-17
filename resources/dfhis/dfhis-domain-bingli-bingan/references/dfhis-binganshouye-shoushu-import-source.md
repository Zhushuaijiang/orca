---
name: dfhis-binganshouye-shoushu-import-source
description: 设计、修改或评审 DFHIS 病区医生站病案首页「手术及操作信息」导入、覆盖/不覆盖、手工手术被清空或重复导入时使用。覆盖参数【病案首页_手术导入覆盖模式】1/2/3、DTO_ZY_BA_ShouShuZl 与 ZY_BA_ShouShuZl 的 shuJuLy/shuJuLyId 来源契约，以及 df-his-api、df-mic-jj-zhuyuan、df-bff-lingchuangzy、df-web-zhuyuanysz 四层打标和历史空来源兼容。来源 DFHIS-32736。
---

# 病案首页手术导入的覆盖模式与来源契约

## 1. 参数决定作废范围

参数【病案首页_手术导入覆盖模式】：

| 值 | 行为 |
| --- | --- |
| `1` | 作废全部手术重新导入；默认，无覆盖选择弹窗。 |
| `2` | 只作废明确标记为导入来源的数据；手工录入和历史空来源行保留。 |
| `3` | 保留「覆盖 / 不覆盖」选择，由操作者决定。 |

**错误做法**：不分手工与导入来源，每次导入都整批作废；或在模式 `2` 中把历史空来源行也当成导入行清掉。

**正确做法**：只有模式 `1` 才默认整批重导；模式 `2` 的删除范围必须收窄到明确的导入来源，不能靠「不是本次新增」推断可删除。

## 2. 四层必须使用同一来源标记

`DTO_ZY_BA_ShouShuZl` 与 `ZY_BA_ShouShuZl` 使用 `shuJuLy/shuJuLyId`：

| 来源 | `shuJuLy` | `shuJuLyId` |
| --- | --- | --- |
| 手工录入 | `1` | 未约定；不要据此推断导入身份。 |
| 手术申请单导入 | `2` | 手术申请单 ID |
| 医嘱 / 操作导入 | `3` | 医嘱 ID |

- `df-bff-lingchuangzy` 在病案首页导入链显式写入来源与来源 ID。
- `df-mic-jj-zhuyuan` 的 `saveShouShuZl` 对**新增且未标来源**的行兜底为手工 `1`，避免普通保存产出无法区分的新空来源行。
- 前端按参数和来源决定作废范围；共享 DTO、实体、BFF、前端必须同步，不能只改前端筛选，否则下一次导入仍无法识别手工行。
- 这组 `1/2/3` 仅适用于病案首页手术资料，不要套用到费用、医嘱等其他表的 `shuJuLy` 枚举。

## 3. 复用时的最小验收样例

准备同一病案下四行：手工、历史空来源、申请单导入、医嘱导入。

1. 模式 `2` 重新导入后，只替换来源 `2/3` 的目标行，手工与历史空来源仍在。
2. 模式 `1` 不弹选择并整批重导；模式 `3` 的覆盖与不覆盖分别符合选择。
3. 普通新增保存未显式传来源时，落库来源为手工 `1`。
4. 除列表显示外，回读保存载荷或数据库中的 `shuJuLy/shuJuLyId`，避免只验证界面表象。

## 证据等级

依据 DFHIS-32736 四个最终提交说明与 HEAD 日志：`df-his-api` `14b29c53`、`df-mic-jj-zhuyuan` `8bcb92a7`、`df-bff-lingchuangzy` `cdc64e6d`、`df-web-zhuyuanysz` `47cb3b49`。本次无 transcript，工作树已移除；未复核完整 diff、测试执行或医院 UI，上述验收样例是后续复用门禁，不是本轮已执行结果。

## 关联技能

- 病案首页三套录入面与手术字典字段：`dfhis-binganshouye-zidian-lock`
- 病案首页新增字段全链路透传：`dfhis-bingan-field-propagation-chain`
- 涉及加列或数据脚本时：`dfhis-data-change-sql`
