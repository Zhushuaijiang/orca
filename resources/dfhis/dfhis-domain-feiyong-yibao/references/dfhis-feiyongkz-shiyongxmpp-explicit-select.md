---
name: dfhis-feiyongkz-shiyongxmpp-explicit-select
description: DFHIS 病区医生站费用控制"适用医疗项目匹配"弹窗（df-web-bui feiYongKz/WGYShiYongXmPp）显式选择口径与自动预选缺陷模式。用于匹配弹窗自动选中首行、未选记录也能确定、确定/自费使用语义混淆、切页签残留旧匹配、current-change 空值报错、弹窗回调 caoZuoJg/piPeiJg 契约的需求或排障。触发词：费用控制匹配、适用医疗项目、自费使用、自动预选、请选择一条数据、F1 卫材表单、已发生/未发生页签、不存在病区ID。
---

# 费用控制匹配弹窗显式选择口径（WGYShiYongXmPp）

## 场景与组件归属

病区医生站 F1 卫材（耗材）表单走费用控制时，弹出共享 BUI"适用医疗项目匹配"弹窗：`df-web-bui/src/packages/utils/feiYongKz/compoments/WGYShiYongXmPp.vue`。一个弹窗承载两个动作：确定（非自费，`caoZuoJg=2`）与自费使用（自费，`caoZuoJg=1`），取消 `caoZuoJg=0`。数据分"已发生/未发生"两个页签，行选择写入 `piPeiJg`（取行 `yiBaoClDm`）。

## 缺陷模式（错误做法）

- 打开弹窗或切页签时自动预选首行、或切页签后残留上一页签的选择：医生未显式选择也能点确定，"确定"动作语义被自动选择污染。现场反馈"确定动作出现自费结果"即源于此类自动语义偏差。
- `current-change` 回调直接读 `val.yiBaoClDm`：高亮行被清空时 `val` 为 undefined，抛 TypeError。

## 正确口径

- 打开（watch visible → `init`）与切页签（`handleClick`）都清空 `piPeiJg = ''`，不自动预选。
- `handleCurrentChange` 用 `val?.yiBaoClDm || ''` 做空值安全。
- `queDing`（=2）与 `ziFeiCl`（=1）在 `piPeiJg === ''` 时 `return this.$message.error('请选择一条数据')`，不发回调。
- 回调契约：`res = {caoZuoJg, piPeiJg}`，同时走 `config.callback(true, res)` 与 `config.resolve(res)`；双击行等价于"选中 + 确定"。
- 需求语义：未显式选中不能确定；确定按非自费处理；只有点"自费使用"才走自费。

## 验证配方

- 定向单测：`yarn test:unit --runInBand tests/unit/shiYongXmPp.spec.js`（覆盖打开清空、切页签清空、空选确定拦截、双击、自费使用、回调契约）。
- UI 主路径前置数据：152 测试患者必须病区 ID 可解析。报"不存在病区ID为 xxx 的病区"是测试库缺患者-病区前置数据，不是弹窗代码缺陷——多名患者连续报同类错误即应收敛为 QA/环境前置，不要继续怀疑代码。
- 四栈本地复验端口：门户 9000、BUI 8034、住院医生站 8028、病区护士站 8016，后端代理 152:9000。
- UI 未闭环时云效保持"待修复"，不流转开发测试（不假报）；交接条件 = 三条匹配主路径（空列表确定阻断 / 显式选择后确定 / 未选择后确定）+ 自费使用全部复验通过。

来源：DFHIS-33096（2026-11-09，海宁皮城康复医院，病区医生站开耗材医嘱）。
