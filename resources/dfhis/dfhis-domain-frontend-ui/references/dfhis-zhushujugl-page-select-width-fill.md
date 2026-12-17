# 主数据管理系统行内编辑表格里 df-page-select 选择框不顶满列宽（DFHIS-33606）

来源：DFHIS-33606（2026-12-15，镇平人民医院，`df-web-zhushujugl`，`feature-DFHIS-33606` @ `594e2878f`，已转开发测试；同日已合 16.1 `RC_2.16.1_250514`〔`0e944f8a..75902833`〕与 15.3 `release_2.15.3_250515`〔`29142159..578dfe9d`〕，推送并 `ls-remote` 回读一致；`release_2.15.3_SP21_261211` 未合——镇平现场所在线未核对，现场反馈没生效时先按 `his-release-merge` 查客户线再 pick）；同客户先例 DFHIS-28803（`814d1eed`，检验项目）。

## 场景

主数据管理系统「检查项目」编辑抽屉底部「导医说明」表格的「执行科室」选择框只占列宽约六成，右侧大片留白，长科室名被截断。

## 根因机理

- 全局包装组件 `bqAndKsSelect`（`src/components/index.js` 注册）用 `v-bind="$attrs"` 把调用点的 `width="140px"` 原样透传给 `df-page-select`（`@df_scope/df-ui@1.7.645`）。
- `df-page-select` 渲染为 `<div class="df_select_page"><df-select :style="{ width: _vm.width }">`，即**内联样式**。
- 内联样式压过 `reset.less` 的 `.jianChaXmDrawer .df-select { width: 100% }` 与 `page-select.css` 的 `.df_select_page .df-select { width: 100% }`，所以列再宽、CSS 再对也撑不开。

## 错误做法

- 只在页面里补 CSS `width: 100%`（被内联样式覆盖，无效）。
- 去改公共组件 `bqAndKsSelect.vue` 强写宽度（会影响 `ShoufeiTable.vue` 等需要固定窄列的调用点）。
- 只删 `width` 属性：外层 `.df_select_page` 宽度仍依赖外部样式，父容器为 flex 时不保证铺满。

## 正确做法

在调用点同时写两层，并给列留够最小宽度：

```vue
<df-table-column min-width="180" ...>
  <bqAndKsSelect width="100%" style="width: 100%" ... />
</df-table-column>
```

- `width="100%"` 驱动内层 `<df-select>`；`style="width: 100%"` 落在外层根元素 `.df_select_page`。
- 列 `min-width` 由 `150` 调到 `180`，与检验项目先例一致。
- 回归用 plain-node 测试（`tests/yiZhuZiDian/jianChaXmDaoyiZhiXingKsWidth.test.js`，先红后绿）锁住模板属性，不需要起 jest。

## 入口矩阵（同客户再报同类问题先对这张表）

| 入口路由 | 组件链 | 状态 |
| --- | --- | --- |
| `/yiZhuZiDian/jianChaXm`、`/yiZhuZiDian/jianChaXm3` | `jianChaXmDialog` → `jianChaXmComp/table/DaoyiTable.vue` | 本单已修 |
| `/yiZhuZiDian/jianYanXm`（检验项目） | `jianYanXmComp/editTable/DaoyiTable.vue` | DFHIS-28803 已修 |
| `/yiZhuZiDian/jianChaXm2` | 用 `ks-select` | 无此缺陷 |

- 页面归属：壳 `df-web-main` `apps.prod.js` 里 `xiTongId: '19'` → `df-web-zhushujugl`（远端 `git@gitlab.df-mic.com:df-his-frontend/base/df-web-zhushujugl.git`，基线 `origin/RC_2.16.1_250514`）。
- `DaoyiTable.vue` 在 16.1、`release_2.15.3_250515`、`release_2.15.3_SP21_261211` 三线内容一致，同一补丁可直接按线 cherry-pick。

## 验收配方（只读，不触发保存）

- 199 门户 `http://192.168.199.101:8015/apps/19/yiZhuZiDian/jianChaXm`，用 `context.route` 只把 `/apps/19/` 的入口与静态资源（`index.html`、`js|css|img|images|fonts`、`config.json`、`favicon.ico`）改由本地 `dist` 应答，其余请求放行；`**/save*` 一律 abort。
- 量宽口径：表头宽 `thWidth`、单元格内容宽 `cellInnerWidth`、选择框宽 `dfSelectWidth`、留白 `gapPx`、`fillRatio = dfSelectWidth / cellInnerWidth`。本单 1920 宽由 `0.6167`（留白 87px）到 `1.0`，1280 窄屏列宽 180 时仍为 `1.0`。
- 按线复验：分别检出目标线打包再挂测，结果落 `evidence/verify-<线>.json`（脚本 `e2e/verify-release-lines.cjs`）。本单合线链顺序＝隔离副本 cherry-pick → 单测 → Node 18 构建 → 199 门户运行态复验 → 显式推送并 `ls-remote` 回读区间 → 零上下文 `patch-id` 与 feature 提交一致 → 云效「客户端变更」写三行（feature／16.1／15.3 各一行）并发合线复核评论 → 钉钉群通知 → 清理临时合并副本（保留 `logs/` 与 `evidence/`）；流程细则见 `his-release-merge`。
- 页面报错 `不存在名称为'AppActivated'的事件监听` 是门户既有噪声，不计入失败。
- 脚本在工单目录 `DFHIS-33606/e2e/verify-dfhis-33606.cjs`；`playwright-core` 借自 `DFHIS-33298/e2e/node_modules`，登录凭据读 `~/.dfhis-e2e-env`。

## 构建与环境

- 单测用 Node 22；打包必须 Node 18 加 `NODE_OPTIONS=--openssl-legacy-provider`，命令 `vue-cli-service build --mode test`。
- 在仓外隔离副本里打包，`node_modules` 复用锁文件相同的其他工位（本单借 DFHIS-33576 的），`package.json`／`yarn.lock` 零改动。
- 纯前端属性改动：无 SQL、无 `df-his-api` 变更；`ui-spec-review` 基线与修复后都是 0 违规。
