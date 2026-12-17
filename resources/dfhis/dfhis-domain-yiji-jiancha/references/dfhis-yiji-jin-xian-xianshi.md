---
name: dfhis-yiji-jin-xian-xianshi
description: 诊断或修改 DFHIS 医技划价门诊里无给药方式费用的西药成药仅显示行，以及执行/取消执行后状态列不刷新。覆盖按天计费后多组输液只有一组有费用、给药执行科室、主药归组、jinXianXianShiBz、类型显示药品、zhuangTaiMc 与 menZhenZtMc。触发词：医技划价看不到输液、给药方式没有费用、仅显示、jinXianXianShiBz、执行后状态不刷新、取消执行成功状态不变、DFHIS-32657。
---

# 医技划价无给药方式费用的仅显示行

佳音按天计费后，同一天多组静脉输液通常只有一组生成给药方式费用（`shuJuLy=17`，`shuJuLyId` 是生成该费用的药品医嘱号）。医技划价门诊原列表只查诊疗/检验/检查/收费/卫材，看不到其余输液组。

页面在 `df-web-yijigl` 门诊划价执行项目表。补充查询在 `df-bff-lingchuanggy` 的 `JinXianXianShiYaoPinSupport`，不改 `df-his-api`。`df-mic-lc-menzhen` 只消费 `MzYiZhuReq` 上已有的 `shuJuLyList`：空集合不追加条件。

## 归组

- 只收西药 11、成药 12，且未作废。成组号为空时用本行医嘱号。
- 主药先取医嘱号等于成组号的行，再取主药标志 1。不要按医嘱号字符串最小的行当主药，辅药号经常更小，开单医生和性别会错。
- 给药执行科室以主药为准。主药科室不在登录科室（可多个）时，辅药科室命中也不显示。主药没写时才用组内其他药品的给药执行科室。
- 有效给药方式费用的 `shuJuLyId` 命中组号，或命中任一成员医嘱号（含已作废成员），整组不显示。作废费用不挡组。作废药品不进子行。
- 费用查询不带院区和日期。药品查询在【门诊医嘱_允许跨院区开立医嘱】为 1 时不写院区，与主列表一致。默认执行状态是全部，执行标志过滤要跟主查询走。

## 展示

- 主行医嘱项目是非“辅药”的给药方式名称。`jinXianXianShiBz=1`。不要给这行写 `shuJuLy`，否则前端会把它当成给药方式费用。
- 【医技划价_给药方式费用显示格式】为 2 时，仅显示行直接返回已写好的名称。后补“(给药方式)”会变成“静脉输液(静脉输液)”。
- 类型列显示“药品”。金额和门诊状态留空。`mz_yizhu` 没有结束时间。15.3 的类型列已经有来源医嘱展开按钮，合并时保留展开，只把类型文案改成仅显示行显示“药品”。
- 复选框不可选。表头全选要撤掉每一条仅显示行。仅显示行的勾选变化不能带动同组成组联动。点击和默认首行都不加载费用明细，费用录入新增保持关闭。`addRowDisabled` 默认 false，检查划价和费用补录不受影响。
- 门诊执行项目表状态列的 `dataField` 是 `zhuangTaiMc`，单元格从 DFHIS-19345（2024-07-19）起显示 `menZhenZtMc`。DFHIS-32657 没改状态列，也没改执行/取消执行后的重新查询。状态格不刷新来自 DFHIS-32624：`df-dx-table` 的 `repaintChangesOnly` 默认是 true，只比较 `dataField`。绑定后把非空 `menZhenZtMc` 写回 `zhuangTaiMc`，并给这张表传 `:repaint-changes-only="false"`。仅显示行没有门诊状态，不要补文案。不要改 `df-web-bui` 的默认值。
- 同一类问题只出现在 `df-dx-table` 的可见状态列：单元格文案不是 `dataField`，刷新时这个字段也不变。住院划价 `zhuangTaiMc` 用 `getZhuangTaiMc` 计算，比较值还要带上 `bingLiDaYinCount`，写在 `isTuiFeiChange` 末尾；这张表是虚拟滚动，`loadViewport` 仍会按变化格刷新，所以必须写回字段。体检划价 `zhuangTai` 用收费和执行标记拼接，写在覆盖 `zhiXingBz` 的查询 map 之后。原始 `DxDataGrid` 用 DevExtreme 自己的默认 false。药房 `huiZongZt` 是业务代码，不要覆盖。

来源：DFHIS-32657。输液执行记录与给药费用状态同步见 `dfhis-shuye-execution-sync`，不要混用。

另一类 DFHIS-32624 回归是 `@df_scope/df-utils` 的 `gridRowWatchBatch` 按行对象身份批处理，全量重建数据源后挂起重绘找不到旧行而丢弃，表现为数据已变、界面不刷新、F5 才正常；见 `dfhis-grid-row-watch-batch-stale-ui`，与本节的 `repaintChangesOnly` 单元格比较口径不是同一问题。
