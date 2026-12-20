---
name: dfhis-guize-rule-import
description: 设计、修改或评审 DFHIS 规则配置系统（df-web-guizeyq，appId 83）规则维护「批量导入」弹窗的项目查询、手术类 ICD9/名称过滤、各分类分页接口关键字入参，以及 df-web-guizeyq 仓库定位与本地构建。触发词：规则配置系统、规则配置管理、规则维护、批量导入、导入手术项目、手术类、shouShuGl/pageList、queryString 不生效、按编码查询无效、df-web-guizeyq、/apps/83。来源 DFHIS-33365（2026-11-30）。
---

# DFHIS 规则维护批量导入查询链路口径

## 页面归属与入口

- 规则配置系统 = 前端仓 **df-web-guizeyq**（`package.json appId: "83"`）。壳登记在 df-web-main `src/config/apps/apps.prod*.js`：`xiTongId 83 / name df-web-guizeyq / domainName cdss / title 规则配置系统`；登录系统列表显示【830101】规则配置系统。
- 路径：菜单 -> 规则管理 -> **规则配置管理**（路由 `/apps/83/drools/WeiHu`，页签显示「规则维护」）-> 左树分类 -> 「新增」或行内「编辑」-> 弹窗「批量导入」-> `daoRuXm()` -> `addGuiZeXm.open(clickRow/currentRow)`。
- 弹窗组件：`src/views/drools/WeiHu/dialog/addGuiZeXm.vue`；`guiZeFl/guiZeFlId` 决定类型（1 诊断、3 检查、4 检验、5 诊疗、**6 手术**、8 费用），标题 `case 6 = '导入手术项目'`。组件只被 `guiZeWhDialog.vue` 使用。
- **该仓不在主代码根** `his/web/lc` 与 `clone-all-repos.sh` 清单里。规范远端 `git@gitlab.df-mic.com:df-his-frontend/base/df-web-guizeyq.git`（`lc/df-web-guizeyq.git` 是重定向别名，push/pull 均可用）；本地缓存克隆建议放在 `${YUNXIAO_WORKSPACE:-~/workspace/yunxiao}/_git-cache/df-web-guizeyq` 或 `${HIS_WORKSPACE_ROOT:-~/workspace/code/dongfang/his}/web/base/df-web-guizeyq`。

## 各分类分页接口的关键字入参（改动前必读）

`getTableData()` 对所有分类统一组 `{pageIndex, pageSize, queryString, shiFouXsZf: 0}`，但后端契约并不统一：

| 分类 | 接口 | 关键字入参 |
|---|---|---|
| 诊断 1 | `/gy-jichufw/jiBing/pageList` | `queryString`（名称/拼音码/icd10 模糊） |
| 检查 3 | `/gy-jichufw/jianChaXm/getPageXxXx` | `queryString` |
| 检验 4 | `/gy-jichufw/jianYanXm/getPage` | `queryString` |
| 诊疗 5 | `/gy-jichufw/yiZhuXm/pageList` | `queryString` |
| 收费 8 | `/gy-jichufw/shouFeiXm/getPage`（POST body） | `queryString` |
| **手术 6** | `/gy-jichufw/shouShuGl/pageList` | **`shouShuMc`，不是 queryString** |

手术分页接口（df-mic-jichufw `ShouShuGlController.pageList`）只声明 `pageIndex、pageSize、fuLeiId、jiBingBmFlId、shiFouXsZf、shouShuMc、icd9、shouShuJbId、teShuSsBz`：

- `shouShuMc`：`shouShuMc / shuRuMa1 / icd9 / shouShuJbMc` 四选一 `like '%kw%'`（`SmShouShuMcDslRepositoryImpl.buildFilter`），同时覆盖按编码和按名称。
- `icd9`：**精确等于**，与 `shouShuMc` 是 AND；传编码片段要用 `shouShuMc`，不要塞 `icd9`。
- 未声明的入参（如 `queryString`）被 Spring 直接丢弃 -> 前端发 queryString 时后端返回全量，这就是「通过编码、名称查询无效」的根因。
- 规则勾选「配置」（`formData.peiZhiJson`）时走 `getGuiZeData(source, params)`，仍用 queryString；gz009 字典是这些配置的来源（2026-11-30 实测 6 条：药品类/检查类/收费类/检验类/医嘱类/科室类，**没有指向手术分页接口的配置**）。
- 同口径先例：df-web-zhushujugl `src/pages/yongHuQx/zhiGongGl/ziZhiFfQuery.js`（DFHIS-32670）`ziZhiQueryKey = 手术来源 ? 'shouShuMc' : 'queryString'`；手术字典维护页 `yiZhuZiDian/shouShuXm.vue` 的关键字也绑 `queryParam.shouShuMc`。

## 修法（DFHIS-33365，commit 1e28cd7a）

1. 仅手术类且关键字非空时 `params.shouShuMc = this.queryString`；其余分类与「配置」分支逐字段保持不变。
2. `search()` 先 `this.pagination.pageIndex = 1` 再取数。**原因**：弹窗停在第 2 页及以上再查询时，旧代码请求仍带 pageIndex=N；过滤后不足 N 页时列表为空、分页条隐藏（`hide-on-single-page`），看起来仍像查询无效。该现象在兄弟分类上同样实测存在。

## 同类暴露点（未改）

`df-web-zhuyuansf/src/pages/feiYongCl/yiBaoFySh/dialog/addGuiZeXm.vue`（住院收费-医保费用审核-规则项目弹窗）是同代码副本，同样把 queryString 发给手术分页接口。属另一业务入口，另开单处理。

## 验证配方

- 仓内零依赖回归：`tests/drools/addGuiZeXm.search.test.mjs`，命令 `node --experimental-vm-modules --test 'tests/**/*.test.mjs'`。用 `node:vm` 的 `SourceTextModule`/`SyntheticModule` 直接执行真实 `<script>` 块与真实 `src/apis/gy-jichufw/index.js`，只在 request 网络边界按后端契约打桩（只读接口声明过的入参）。仓库无 jest，不得为此改 package.json/yarn.lock。判定测试有效性：在基线源码上必须红（本次基线 5 红 2 绿、只修入参 1 红、只修页码 5 红、修复后 7 绿）。
- 在线壳 E2E：`dfhis-e2e-reuse` keepers 的 `scripts/DFHIS-33365/verify.cjs`（+lib.cjs）。151 门户 -> 规则配置系统 -> 规则配置管理 -> 分类 -> 新增/编辑 -> 批量导入；`DIST_DIR` 为空用线上部署包，非空用门户同源前缀 `/__dfhis33365_bundle/` 挂本地 dist（需 `publicPath './'` 的 `vue-cli-service build` 产物，并注入 `sessionStorage.devDebug=test` 与 `df-web-guizeyq=<前缀>`）。`EXPECT=base` 时 D1-D4 必须全 FAIL，`EXPECT=fixed` 时全部 PASS。
- 接口只读回放：同接口分别带 `queryString=78.4802`（返回全量）与 `shouShuMc=78.4802`（返回 1 条）、`shouShuMc=跖骨`（返回 62 条），可独立证明后端契约。

## 本仓构建与依赖坑

- 锁文件钉死的 **`@df_scope/df-utils@0.8.40` 已从私服 packages.aliyun.com `repo-rhbkx` 下架**（404），yarn 全局缓存该版本是空壳，全机无 tarball；全新 `yarn install` 必然失败。本地验证可在 scratch 目录用私服现存版本（2026-11-30 最近为 0.8.50）代替安装，再 `cp -R node_modules` 进 worktree；**交付 diff 不得含 package.json/yarn.lock 变更**，需依赖维护方恢复该版本或统一升级锁文件。
- 构建：Node 18 + `NODE_OPTIONS=--openssl-legacy-provider`，`npx vue-cli-service build`（`build`/`build:new` 会先跑 `build/version.js` 回写 `public/config.json` 的 branch/commit/date，**提交前 `git checkout -- public/config.json` 还原**）。线上包用 `build:new`（publicPath `/apps/83/`），本地挂壳验证用默认 `./` 相对路径产物。
- 产物核验：`grep -rlF 'shouShuMc=' dist/js` 命中含修复语句的 chunk。

## 关联技能

- `dfhis-e2e-reuse`（keepers 收录本单验证脚本与 README）
- `yunxiao-requirement-archiver`（交付流程）
- `dfhis-company-environment`（环境、凭据、私服与构建）
