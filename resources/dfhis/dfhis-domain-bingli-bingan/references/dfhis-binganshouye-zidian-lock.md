---
name: dfhis-binganshouye-zidian-lock
description: 设计、修改或评审 DFHIS 住院病案首页（df-web-zhuyuanysz 的 bingAnShouYe / bingAnShouYeNew / bing-an-shou-ye）中由手术字典带出、不允许人工修改的字段时使用。覆盖微创手术标志（SHOUSHUKZSX 第2位）、日间手术（第1位+48h人工判定）、手术级别参数【病案首页_手术级别是否允许修改】、V1/V2/菜单页三套录入面同步、TNM 打印不显示的 external 口径。触发词：病案首页、微创手术不允许修改、微创锁定、WEICHUANGSSBZ、SHOUSHUKZSX、手术级别限制修改、日间手术、病案首页打印、TNM 打印不显示。来源 DFHIS-33171（2026-11-15 康乐县人民医院）。
---

# 病案首页字典带出字段的锁定口径

## 1. 三套录入面，同一字段必须同改

| 面 | 目录（`df-web-zhuyuanysz`，基线 `origin/RC_2.16.1_250514`） | 启用条件 |
| --- | --- | --- |
| V1 患者页签 | `src/pages/bingRenTabs/bingAnShouYe/` | 默认 |
| V2 患者页签 | `src/pages/bingRenTabs/bingAnShouYeNew/` | 参数 `病案首页_临时参数_是否启用病案首页版本V2` |
| 菜单页 | `src/pages/bingRenTabs/bing-an-shou-ye/`（手术表 `compontent/shouShuTable.vue`） | 病案首页菜单 |

- **错法**：只改截图对应的那一套（截图通常是 V2），V1 与菜单页仍可编辑，复测时同字段两个口径，被打回。
- **正法**：三处模板同改，并用一个 spec 同时断言三处；交付评论里写明「三套页面均锁」。同理见 `dfhis-maodian-anchor-plugin` 的「两个页面副本要同时核对」。
- 本地 checkout 常在 hnxx 线，与 RC 差异大；行号与现状**必须以 RC 为准**重新核，不要用本地 HEAD 的行号。
- `bing-an-shou-ye/mixins/shouShuXxColumnConfig.js` 的 `editCellTemplate` 只服务医嘱开立 `yiZhuList.vue`，**不是**病案首页编辑路径，改它会打偏。

## 2. 字典驱动字段的写入点

- 微创手术标志（库列 `BA_BINGRENSS.WEICHUANGSSBZ`）= 字典 `SHOUSHUKZSX` **第 2 位（index 1）**，写入点四处：
  - V1/V2 `mixins/shouShuColumns.js` `changeSSMc()`（V1 ~L85、V2 ~L91，`this.$set(row, <微创字段>, Number(SHOUSHUKZSX[1] || '0'))`，字段名以源码为准）；
  - 菜单页 `shouShuTable.vue` `shouShuMcChange()`（~L1239）；
  - 导入路径后端 `df-bff-lingchuangzy` `getBingRenShouShuXx` 同按 `SHOUSHUKZSX` 设置。
- 锁定做法：`df-checkbox :disabled="true"`，**保留 `v-model`** 只读显示字典值。删掉 `v-model` 会导致保存时该列为空，等于把"不允许改"做成"清空"。
- 回归断言必须证明写入逻辑未被破坏：选字典行后微创值仍等于 `SHOUSHUKZSX[1]`。
- 日间手术 `riJianSsBz` = 第 1 位（index 0），但存在「超过 48h 置 0」的人工判定逻辑。需求只点名微创时**不要顺手锁日间**，会打断正常修正路径。

## 3. 手术级别：先改参数，不改代码

参数 `病案首页_手术级别是否允许修改`：`'1'` 全部允许 / `'2'` 仅特殊手术标志允许 / 其他值禁用。三面均已实现（V1/V2 `handleInitData.js`、`shouShuColumns.js`、`openEdit()`；菜单页 `shouShuTable.vue`(762/1236)、`shouShuXx.js`(92)、`index.vue`）。现场提"手术级别要限制修改"时给参数口径，不写代码。

## 4. 打印字段缺失先归 external

病案首页打印走参数 `病案首页_病案首页打印单据` 指定的模板（`prtFileName`），前端只负责传数据。TNM 等字段页面存在、保存正常（`BA_BINGRENFJXX` 三拆字段）而打印预览不显示时，是**现场模板没配占位节点**，归属实施/运维。需求原文出现"看看现场是不是配置错误"时本身就是配置核查信号，不要回改前端或臆造代码缺陷（与 `dfhis-ca-signature-chain` 的"报文完整即渲染侧问题"同一判定法）。

## 5. 验证配方

- 单测：新增 `tests/unit/bingAnShouYeWeichuangLock.spec.js` 范式——fs 读三处源码断言 `df-checkbox` 为 `:disabled="true"`，同时断言 `shouShuJbDis` 参数分支与 `SHOUSHUKZSX[1]` 写入块未被破坏（可运行时从源码提取判定块执行）；参照 `shouShuMaZuiZiDian.spec.js`。仓内另有 `tests/bingAnShouYeNew/` 纯 node+assert 范式，选与目标目录一致的那种。
- 构建后 `git checkout public/config.json` 还原 build 回写的配置文件，再提交。
- UI 差分：151 真门户 + devDebug 挂本地子应用，baseline/fixed 双模式；脚本与坑位见 `dfhis-e2e-reuse` keepers 的 DFHIS-33171 行（表头文本定位列号、`.df-checkbox.is-disabled` + `input.disabled` 双断言、`scrollIntoView` 后截图、`context.close()`）。

## 关联技能

- 病案按院区查询与页签结构：`dfhis-bingan-yuanqu-query-pattern`
- 病案接收/归档状态：`dfhis-bingan-jieshou-guiangbz`
- 首页**新增字段**的全链路透传（三 DTO 同步、编目 dataAdapter 白名单双向、批量审核事务陷阱）：`dfhis-bingan-field-propagation-chain`
- 前端单测门禁：`dfhis-frontend-unit-test-guide`
- E2E 复用与脚本归档：`dfhis-e2e-reuse`
- zhuyuanysz 本地验证栈：记忆 `df-web-zhuyuanhsz-local-verify-stack`
