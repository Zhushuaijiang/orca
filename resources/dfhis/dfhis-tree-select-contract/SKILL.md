---
name: dfhis-tree-select-contract
description: DFHIS `@df_scope/df-ui` 树形选择组件契约。`df-tree-select` 树形下拉三个坑：只 emit change/clear 不 emit input、清空值为 undefined、内置 filterable 必须传 filter-node-method；含主数据「医嘱项目管理」分类三弹窗改造口径。`df-tree` 多级复选树三态协议：半选必须用 node.setChecked('half', false)，不能 tree.setChecked(key, 'half', false)；含过滤态仅操作可见科室、机构虚拟键隔离、历史停用 ID 保留与父子科室勾选口径。用于平铺下拉/穿梭框改树形选择、v-model 不生效、清空保存 undefined、filterNodeMethod 报错、半选变全选、搜索后误勾隐藏节点、同名科室/小类分不清归属等需求或排障。触发词：df-tree-select、df-tree、树形下拉、复选树、半选、indeterminate、check-strictly、项目分类、科室树、filterNodeMethod、orgTree、shangJiFls、yiZhuFlId、yiZhuXmDialog、df-cascader。来源 DFHIS-33372 与 2026-12-08 VTE 默认单据配置科室树改造。
---

# df-tree / df-tree-select 使用契约与树形选择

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

## df-tree 多级复选树三态与过滤勾选（VTE 默认单据配置）

**场景**：机构/院区/科室等多级树包含非业务虚拟节点，需要手动维护父子科室级联、搜索过滤后的可见集，以及历史已选 ID。`df-tree` 开 `show-checkbox`、`check-strictly=true`，业务选择集与组件显示态分开计算。

- **错误做法**：用 `tree.setChecked(key, 'half', false)` 设置半选；`'half'` 是真值，会被当成勾选，半选变全选。未选也不能写真值字符串，必须是布尔 `false`。
- **正确做法**：先算 `checkedKeySet` 与 `indeterminateKeySet`，再逐节点执行 `tree.getNode(key).setChecked(state, false)`，其中 `state` 只能是 `true`、`'half'`、`false`。需要半选时不要走 `tree.setChecked`。
- **错误做法**：过滤后直接对该节点的全部后代调用级联勾选，或把 `getCheckedKeys()` 原样提交。这会误选隐藏科室，并可能把机构/院区虚拟 key 落库。
- **正确做法**：单独计算 `visibleDeptIdSet`，过滤态父子勾选、全选、半选判定都只作用于「后代业务 ID 与可见集的交集」；无关键词用 `null` 表示不裁剪。提交前剔除虚拟前缀 key，只保存真实业务主键，不能用名称或可能重复的编码代替主键。
- **历史兼容**：当前树中不存在的历史已选 ID 默认保留，在已选清单标为 missing 并允许单独移除，不能因为重建树而静默清空。若历史数据允许「只选父科室」，回显时不要自动展开成选中全部子科室；勾选/取消子节点时再按明确规则同步父科室。
- **数据防线**：`parentId` 为空、`0`、自引用按根处理；孤儿节点提升为根；构树必须有 visited 防环，机构树缺失或为空时按业务字段降级成树，避免脏数据导致递归溢出或整页不可用。
- **验证**：至少覆盖 true/half/false 三态、过滤后勾选父节点不碰隐藏兄弟、清空过滤恢复半选、历史 missing ID、虚拟 key 不入库、自环/孤儿数据。纯函数测试之外，再用真实组件或浏览器桩环境检查节点视觉态；医院联机数据与保存回读另行验收。

证据：`df-web-vte` 提交 `453cd490540a2dcfac6abe49ef7073e437a610c9`；22 条树纯函数用例、全量前端 976 条测试及 stub BFF 浏览器场景通过，并已合入 16.1/15.3/SP20。真实多院区环境联调仍待验证，不能当作线上已验收。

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
