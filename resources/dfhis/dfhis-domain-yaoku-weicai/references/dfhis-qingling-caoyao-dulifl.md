---
name: dfhis-qingling-caoyao-dulifl
description: 诊断或修改 DFHIS 病区护士站药品请领勾选草药时同组毒性中药被拆开请领。覆盖 yaoPinQingLingConditions typeList=13、simple() 的 duLiFl 普通限制、caoYao() 不过滤独立分类。触发词：请领草药、同组药分开请领、独立分类毒、川乌草乌没发出去、typeList 13、DFHIS-32684。
---

# DFHIS 药品请领草药不过滤独立分类

来源：DFHIS-32684 / ORIGIN-11269（2026-10-09 岳西县中医院）。

## 现象

护士站「药品请领」仅勾【草药】时，独立分类为毒/麻/精的同组中药饮片（川乌、草乌、木香等）不出现在列表；护士按组请领后中药房「医嘱发草药」缺味，毒性饮片单独挂待发药。

## 根因

`df-mic-lc-zhuyuan` `YiZhuZxDslRepositoryImpl.yaoPinQingLingConditions`：

- 前端勾草药 → `typeList.push(13)`，无客户端 duLiFl 过滤。
- 历史 type=13 分支写成 `simple() ∧ yiZhuFl='13'`。
- `simple()` 强制 `duLiFl ∈ {0, null, 空}`（普通）。
- 毒性中药 `yiZhuFl='13'` 且 `duLiFl='1'`，被排除。
- 请领提交按组号勾选 `displayData` 中已查出的行；缺行即拆组。

`yz_yizhuzx.yizhufl`：13=草药。`yz_yizhuzx.dulifl`：0普通 / 1毒 / 2麻 / 3精一 / 5精二。

## 口径

勾选草药时用 `caoYao()`：领药执行分类（`zhiXingFl` 第4位=1）+ `yiZhuFl='13'` + 原预执行截止时间。不过滤 `duLiFl`。

不要改：普通西成药(0)、毒麻精(1)、卫材(6)、退药(-1)、typeList 为空的全选（`simple ∨ special ∨ 退药`）。

查询 `getListDaiQingLingYiZhuZx` 与提交校验共用 `yaoPinQingLingConditions`。

## 验证

`YiZhuZxDslRepositoryImplTest`：仅 typeList=[13] 的 where 含 `yiZhuFl = 13` 与 `zhiXingFl`，不含 `duLiFl`，不含西药 11 / 成药 12 / 卫材 14。

## 关联技能

- 门诊毒麻精知情同意书（duLiFl 2/3/5 自动弹同意书）：`dfhis-dumajing-tongyishu`
