---
name: dfhis-shuye-execution-sync
description: 诊断或修改 DFHIS 门诊输液管理执行、取消执行与医技给药费用状态不一致。覆盖 /shuYeGuanLi、sy_shuyezxjl 执行标志 3、数据来源 17/21、ADT_A60 费用消息必须带执行标志。触发词：输液管理取消执行、给药方式费用未执行、医技已执行查不到、yizhixcs、jieshubz、DFHIS-32595。
---

# 门诊输液执行与费用同步

页面在 `df-web-pishisy` 的 `/shuYeGuanLi`。医共体客户名不表示改 `df-ygt-main`。

## 状态

- 输液执行记录已执行是 `zhiXingBz = 3`。未执行列表是小于 3。打印把标志写成 1，不是已执行。
- 取消执行把记录标志还原为 0，并清空执行人、执行时间、执行科室。不改打印标志。
- 申请单 `yiZhiXcS` 按本次取消条数减少，最小为 0。取消时 `jieShuBz` 写 0。

## 给药方式范围

只更新 `mz_yizhu`、`mz_yizhufy` 中数据来源为 17 药品给药方式或 21 药品附加收费，且 `shuJuLyId` 等于输液申请单医嘱编号的行。药品本身医嘱不改。

门诊费用消息里的医嘱号用这些给药方式医嘱号，不用药品医嘱号。

门诊医技划价里“没有给药方式费用、只给医技看”的药品组，不走这条执行同步，见 `dfhis-yiji-jin-xian-xianshi`。

## 费用消息

`LcMenZhenMessagePublisher.sendZhiXingFeiYong1Message` 走 ADT_A60。`MenZhenPiShiListener` 把消息里的 `zhiXingBz` 当作操作类型：1 写 `mz_feiyong1`、`mz_feiyong2` 执行信息，其他值按取消执行清空。

来源：DFHIS-32595。执行消息原先不带标志，监听器把费用当成取消，所以医嘱已执行而费用执行人和执行时间为空。

同一请求里有多张申请单时，先完成全部输液记录、申请单和给药方式医嘱更新，再发一条费用消息。后一张更新失败时，前一张消息已经发出就收不回。

临床服务不要为这条链路新增对 `mic-jj-guahao-api` 的直接依赖。该模块构建说明禁止微服务层跨服务调用。

## 取消条件

申请单下还有未作废且 `zhiXingBz = 3` 的记录时，不取消给药方式医嘱和门诊费用。全部没有后才取消，并发送操作类型 0 的费用消息。
