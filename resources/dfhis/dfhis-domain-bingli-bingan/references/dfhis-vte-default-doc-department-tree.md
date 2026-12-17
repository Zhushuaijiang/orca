---
name: dfhis-vte-default-doc-department-tree
description: VTE 防治管理「默认单据配置」页签的科室选择由扁平穿梭框改为机构→院区→科室多级复选树的改动口径（DFHIS-33465，后端与前端六段候选已出件，树模块、渲染与树测试段各经一次评审返修）。触发词：默认单据配置、department/items、orgTree、listDepartments、listInstitutionTree、VteMasterDataClient、VteConfigService、科室组织树、df-tree 半选、setChecked half、vte_keshidymb、机构树带出停用科室、空机构裁剪、getTree 参数名不一致、DefaultDocTab。
---

# VTE 默认单据配置的科室组织树（DFHIS-33465）

> **状态（2026-12-08 后续复核）**：合同 `ready_to_build`；`his-deliver` 已出件 6 段（后端 `df-mic-yiliaogl`、前端 `fe-cache`／`fe-tree-mod`／`fe-ui`／`fe-tree-test`／`fe-e2e`，各段最终评审 `pass`），`fe-tree`／`frontend-core`／`df-web-vte` 未见出件；未推送、未写云效、页面未验。`fe-e2e` 只完成桩与脚本改造及静态检查，并未执行浏览器 E2E。
> - 下文第 1、2 节读自工单 `CONTINUITY.md`（合同取证），**未回源核对源码**；第 2、3 节的评审返工点读自各段 `dispatch/*/result.json`，未读 diff。
> - 来源：DFHIS-33465。客户名含「医共体」，但工单 Project＝`云HIS项目`、页面是 `/apps/82/config`（VTE 防治管理），属 HIS，不是 YGT 平台仓。涉及仓：`df-mic-yiliaogl`、`df-web-vte`。

## 1. 目标与现状

- **目标**：「默认单据配置」选科室由扁平穿梭框改成与主数据「组织管理-科室」一致的 机构→院区→科室 多级复选树（右侧列已选科室路径）；`keshiId` 落库与保存回读契约不变。
- **现状**：
  - `df-mic-yiliaogl` 的 `VteMasterDataClient.listDepartments` 已能从 `getKeShiByConditions` 拿到含上级科室、院区、输入码、门/住/急标志的 `DTO_GY_KeShi`，但只提取了 `object_id` / `item_code` / `item_name` / `sort_no` 与更新信息，没透出层级和院区字段，也没附机构→院区树。
  - `df-web-vte` 的 `ui.js` 没按需注册 `@df_scope/df-ui/lib/tree`；`config-cache.mjs` 的 `readAllKindCached` 只返回 `{ ok, rows }`，丢掉了首页的 `orgTree`；`DefaultDocTab.vue` 用的是扁平 `df-transfer`。
- **不需要数据变更**：`vte_keshidymb.keshidm` 现在存的是全局唯一 `keshiId`（不是各院区重复的 `keshiBm`），没有跨院区主键冲突，不用加院区列、不用刷存量。

## 2. 口径与坑（合同取证）

- **取科室**：`listDepartments` 只保留有效科室（作废行不透出）；`parent_id` 为 `"0"`、空白、自引用时归一为 null；透出上级科室、院区 id/名称、三个输入码、门/住/急标志，组织类型＝科室（`"1"`），保持 keyset 游标升序。
- **取机构树别直调组织管理那个 Feign 客户端的 `getTree`**：共享契约 `df-his-api` 里它的第二个参数名与控制器 `ZuZhiGlController.getTree` 的 `shiFouXsZf` 对不上，直接调等于没按「是否显示作废」过滤，会把**停用/作废节点带出来**。
  - 错误做法：为拿树去改 `df-his-api` 契约，或硬调参数名错配的客户端。
  - 正确做法：用 `JiGouGlApi.getTree("0", null)`（参数名精确匹配，已在 `mic-gy-jichufw-api:3.0.0-SNAPSHOT` 缓存包里），零契约变更；机构树调用异常或 `returnCode`≠1 时降级返回空列表，不能拖垮科室查询。
- **接口形状**：`VteConfigService.listItems("department", req)` **仅首页**（`cursor=null`）调 `listInstitutionTree` 并附带 `orgTree`，翻页不重复调、不附带；每行新增层级/院区/输入码字段，保持 `readOnly=true` 与原有键兼容。`df-bff-binglizk` 的 `VteConfigForwardService.listItems` 原样透传 `POST /lc/vte-config/department/items`，所以 **BFF 与 api 都不用改**。
- **前端树**：
  - 分页缓存要保留首页的 `orgTree`；按 机构→院区→上级科室→子科室 成树，裁掉空机构/空院区；`orgTree` 缺失或为空时按院区/平铺安全降级；机构树要防自环（否则 `StackOverflowError`）。
  - 勾选院区/父科室级联到子节点，但**提交时不得输出 `org:` 这类虚拟键**；搜索过滤态下勾选父节点只影响当前可见的匹配科室（否则一次误勾几百个隐藏科室）；命中父节点的搜索要保留其子节点。
  - 历史停用科室 ID 保留，在已选清单标 `missing:true`、可单独移除，不得静默清空；历史只选了父科室的不自动展开。
- **`df-tree` 半选坑**：`tree.setChecked(key, 'half', false)` 会把 `'half'` 布尔强转成全选；要用节点方法 `node.setChecked(true | 'half' | false, false)` 驱动全选/半选/未选。
- **评审返工点（R1 `fix`，编码时容易再犯）**：
  - **ID 兜底链不能用 `??`**：`department-tree.mjs` 的 `normalizeDepartments` 写成 `row.id ?? row.objectId ?? …`，`??` 只对 null／undefined 兜底，`id: ''` 被原样保留，随后 `!id` 守卫直接丢行，`objectId` 根本没机会兜底——合法科室被丢、`nodes` 与 `allDepartmentIds` 为空。兜底链要把空串也当缺失（用 `||` 或显式判空）。
  - **未选态必须是布尔 `false`**：`DefaultDocTab.vue` 的 `syncTreeChecked()` 写成 `let state = 'false'`，未选分支把真值字符串 `'false'` 传给 `node.setChecked(state, false)`，靠未约定的类型转换清勾选；而 `maintenance.test.mjs` 只用正则断言 `node.setChecked(state, false)`，发现不了。初始值用布尔 `false`，并对未选分支实际传入的值类型补断言。
  - **测试反例要逐层覆盖空节点**：`fe-tree-test` 首版只用 `org:y_c3` 验证空院区裁剪，没有构造「没有任何院区或科室后代的空 institution」。20/20 通过仍被 R1 打回（dispatch 14）；补空机构独立反例，并同时断言有效机构、院区和科室保留后才通过。成树/裁剪类测试不能把「空机构」与「空院区」当成同一层级的一个样例。
  - **过滤态的半选/级联反例要真的跑到决定性分支**：`fe-tree-test` 另一处 R1 `fix`（dispatch 7）——关键词只命中 `resp`、父节点只是祖先、`ortho` 被隐藏、`legacy` 是历史项的反例，测试在断言选中 ID 后就停了；另一个用例把 `ortho` 放进了 `visibleDeptIdSet`，等于没隐藏，决定性的视觉态从未执行。过滤后的勾选切换也只操作叶子 `resp`（目标范围就是自身），即使 `toggleDepartmentTreeCheck` 完全忽略 `visibleDeptIdSet` 也能通过。**正确做法**：断言到「选中集合不变、不输出 `org:` 键或提前的父 id、父节点为半选而非全选、隐藏兄弟不受影响」这一层；级联用例要选一个目标范围包含隐藏子节点的父节点/院区。
- **范围**：只含有效科室（`gy_keshi`，组织类型＝1），不纳入医疗组（3）与病区（2）；不动评分模板维护右侧编辑器（`MaintConfigEditor.vue`）里的「默认此模板科室」穿梭框；保留评分模板只取 `leixing=1` 的既有过滤与 `save→detail→publish→loadDetail` 回读校验。
- **交付门禁（工单约定）**：`format:check`、eslint、全量单测、webpack build 全过；不得从 `@df_scope/df-ui` 全量导入。
- **定向测试入口**：前端 `node --test tests/unit/maintenance.test.mjs tests/unit/config-cache.test.mjs tests/unit/config-bff.test.mjs`；后端 `gradle :mic-yiliaogl:test --tests com.df.cbhis.yiliaogl.vteconfig.VteConfigServiceTest --offline --no-daemon`。

## 3. 交付进度与待回填

- **已出件 6 段（2026-12-08 后续复核，未跑 shell，未读 diff）**：
  - 后端 `df-mic-yiliaogl`（revision `fd58080e…`）：输入 `1b16bdfa…`，候选 `23cc3584…`；`yiliaogl-vteconfig-test` exit 0，risk／R1／R2 均 `pass`，无 `fix`。来源标注为「工单要求 1（后端数据源、后端分页响应）」，入口为 `VteMasterDataClient.listDepartments`、`listInstitutionTree` 与 `VteConfigService.listItems`。
  - 前端分页缓存 `fe-cache`（revision `2455a0ae…`）：risk／R1／R2 均 `pass`，无 `fix`；来源标注为「缓存保留首页 orgTree」，候选提交号未抽取。
  - 前端树模块 `fe-tree-mod`（revision `58338906…`）：R1（dispatch 5）判 `fix`——`normalizeDepartments` 的 `??` 兜底链丢 `id: ''` 的行（见第 2 节），补后 dispatch 8／9 R1／R2 `pass`。
  - 前端树渲染 `fe-ui`（revision `f7ac2a7e…`）：R1（dispatch 5）判 `fix`——`syncTreeChecked()` 未选分支传字符串 `'false'`（见第 2 节），补后 dispatch 8／9 R1／R2 `pass`。
  - `fe-tree-mod`／`fe-ui` 的候选与输入提交号本轮未抽取（`delivery.json` 里哈希的键名未核，不按出现顺序猜）。
  - 前端树测试 `fe-tree-test`（revision `8a42afe1…`）：候选 `983f98a5986dbbfd2544e7ecc002baff8eec25f2`，21 例与 eslint 通过；两次 R1 `fix`——dispatch 7 缺过滤态隐藏兄弟/半选反例，dispatch 14 缺「空 institution 裁剪」反例，补后最终评审 `pass`。
  - E2E 桩与脚本 `fe-e2e`（revision `c4a9d282…`）：候选 `6f2d58509e755b4d4d5c77da2ec318f0e7593e6f`，R1／R2 `pass`；科室桩补齐院区、父级与 `orgTree`，步骤 F 从 `df-transfer` 改为点击树节点复选框。证据只有 `node --check`、ESLint、Prettier，**不能把该段出件写成 E2E 已运行通过**。
- **在途／未见出件**：`fe-tree`、`frontend-core`、`df-web-vte` 未见候选出件。
- **待回填**：页面实测、推送状态、云效回写。各段候选通过评审只说明各段自身通过，首页附带 `orgTree` 与前端读取 `orgTree` 的衔接要在页面实测时确认。

## 4. 关联

- 同属 VTE 防治管理的其他专题：`dfhis-vte-workbench-score-authority.md`、`dfhis-vte-metrics-embed.md`、`dfhis-vte-measure-control.md`。
- 客户名含「医共体」≠ YGT 项目，判别口径见 `ygt` 技能。
