---
name: dfhis-tree-select-contract
description: DFHIS `@df_scope/df-ui` 的 `df-tree-select` 树形下拉使用契约与三个坑（只 emit change/clear 不 emit input、清空时值为 undefined、内置 filterable 必须传 filter-node-method 否则抛 [Tree] filterNodeMethod is required when filter），以及主数据管理「医嘱项目管理」项目分类由平铺 df-select 改树形下拉的口径（三个弹窗变体 yiZhuXmDialog / _xsby / _zzszfc、复用左侧 orgTree[0].children 并剔除虚拟根「全部」）。用于把平铺下拉升级为树形下拉、树形下拉 v-model 不生效、清空后保存值为 undefined、一输入关键字就报 filterNodeMethod、同名小类分不清所属大类、医嘱/检查/检验项目维护弹窗的分类选择相关需求或排障。触发词：df-tree-select、树形下拉、项目分类、filterNodeMethod、orgTree、shangJiFls、yiZhuFlId、yiZhuXmDialog、df-cascader。来源 DFHIS-33372（2026-12-01，新疆佳音医院；已交付开发测试，发版后页面自测未做）。
---

# df-tree-select 使用契约与医嘱项目分类树形下拉

## 适用场景

- df-web-* 前端要把平铺 `<df-select>` 换成 `<df-tree-select>`，或排查树形下拉选值/清空不回写、过滤报错。
- 主数据管理「医嘱项目管理」维护表单的「项目分类」（DFHIS-33372）。

## 组件契约（df-ui 1.7.645 `lib/tree-select.js`、`lib/tree.js`）

| 组件事实 | 直接后果 | 正确做法 |
| --- | --- | --- |
| 只 emit `change(id, node)` 与 `clear`，**不 emit `input`** | `v-model` 不生效，选了值表单字段不变 | `:value="xxx || ''"` + `@change` / `@clear` 手工写回 |
| 清空时组件内 `this.val` 为 `undefined` | 保存载荷里出现 `undefined` | 回调里把 `undefined` / `null` 归一为 `''` |
| 内置 `filterable`，输入即调内部 `df-tree.filter(key)`；`df-tree` 缺 `filterNodeMethod` 时直接抛 `Error('[Tree] filterNodeMethod is required when filter')` | 一输入关键字就报错 | 显式传 `:filter-node-method`；空串返回 `true` 恢复全树 |
| `$attrs` 透传给内部 `df-tree`（`default-expanded-keys`、`expand-on-click-node`、`filter-node-method`）；每次下拉打开经 `resetTree` 重挂树 | 可借 `default-expanded-keys` 自动展开选中节点的祖先链并高亮 | 编辑态用 computed 算祖先 id 列表；`:default-expand="false"`、`:expand-on-click-node="false"` 保持大类折叠 |

- **错误做法**：只把标签名换成 `df-tree-select`、其余（`v-model`、原过滤逻辑）照搬。
- **过滤写法**：`filterNodeMethod` 里同时匹配节点名称、输入码（拼音码/五笔码/自定义码）与父大类名称；命中父大类时保留下级，命中子类时保留上级链路。

## 医嘱项目分类（DFHIS-33372）

- 页面归属 `df-web-zhushujugl`。入口三处，弹窗都平铺遍历 `$yiZhuXmPage.yiZhuFl.shangJiFls`，**必须一起改**，否则口径分叉：
  - `/yiZhuZiDian/yiZhuXm` → `src/pages/yiZhuZiDian/yiZhuXmComp/yiZhuXmDialog.vue`
  - `/yiZhuZiDian/yiZhuXm2` → `yiZhuXmDialog_xsby.vue`
  - `/yiZhuZiDian/yiZhuXm3` → `yiZhuXmDialog_zzszfc.vue`
- 数据源用父页现成的树：`treeLoad()` 以 `formatTree(res, 'yiZhuFlId', 'yiZhuFlMc', 'yiZhuFlId', 'shangJiFlId', '0')` 建在 `yiZhuXm.orgTree[0].children`。`orgTree[0]` 是虚拟根「全部」（key `-1`），下拉树取 `children`，不含虚拟根。
- 落库字段不变：`dialogData.yiZhuFlId` → `$api.save`。`YZ_YIZHUFL` 没有末级标志，大类、小类都可选，**不要限制只能选末级**。
- 同仓先例：`jianChaXmDialog.vue`、`jianYanXmDialog.vue` 已用 `df-tree-select`，照同一写法。
- 否决过的方案：`df-cascader`（与左侧树交互形态不一致，还要路径数组与 id 双向转换）；平铺选项拼「大类/小类」文本（不满足「按树结构选择」）。
- 交付形态：公共纯函数模块 `src/pages/yiZhuZiDian/yiZhuFlTreeSelect.js`（树数据解析、清空归一、祖先 id、节点过滤）+ plain node 回归测试 `tests/yiZhuZiDian/yiZhuFlTreeSelect.test.js`，断言覆盖三个弹窗的模板与方法接线。任务记录只证实了测试文件与 6 个场景通过，模块最终文件名以提交 `266398b1e` 的 diff 为准。

## 证据与边界

- 来源：`DFHIS-33372/PRD_AND_CODE_ANALYSIS.md`（2026-12-01 12:08，`ready_to_build`）与同目录 `CONTINUITY.md`（交付终态）。
- 已交付（转录自任务记录）：`df-web-zhushujugl` 分支 `feature-DFHIS-33372`，提交 `266398b1e`（基线 `origin/RC_2.16.1_250514` `a4b000cd`），远端推送与 SHA 回读一致；`his-deliver` `stage=ready`（`rounds=1`，风险/R1/R2 独立评审零缺陷），全仓业务终审通过；云效已转「开发测试」，交付评论 `24676945`，客户端变更字段回读一致。只改前端，服务端变更与数据变更均为「无」。
- 验证做到的：`tests/yiZhuZiDian/yiZhuFlTreeSelect.test.js` 6 场景、`yiZhuXmLayout.test.js`（9 断言）与 `yiZhuXmChuangJianRen.test.js`（5 场景）通过（Node v22）；Node v18 下 `vue-template-compiler` 编译 3 个弹窗通过；`yarn build` 通过；4 个生产文件定向 ESLint 0 error；`ui-spec-review --changed-only` 改动行 0 违规。
- 验证没做的：发版部署后的页面交互与保存自测（选值回写、清空保存、输入过滤、编辑态展开），归接收人在集成/预发环境做。自测回传前不要把本单当成「线上已验证」。
- plain node 回归测试只读源码文本做断言、不编译 SFC，交付前要另对 3 个弹窗做 `vue-template-compiler` 编译。
- 组件行为转录自任务记录（记录称已实读 df-ui 1.7.645 的 `lib/tree-select.js`、`lib/tree.js`），评审轮未重读组件源码、未读交付 diff；换 df-ui 版本先实读确认。
- 单测写法见 `dfhis-frontend-unit-test-guide`。
