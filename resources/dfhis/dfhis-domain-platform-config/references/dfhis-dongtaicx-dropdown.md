---
name: dfhis-dongtaicx-dropdown
description: DFHIS 动态查询（DongTaiCx）下拉方案与源头治理链路口径。用于动态查询维护（基础数据/条件配置/方案配置）、下拉方案显示列设置与宽度、下拉列头排序、getShuJuList 链路排障、下拉数据陈旧与 IndexedDB api_cache_db、df-page-dynamic/dynamic-select/cl-yp-select 组件归属、gy_dongtaifwpz/gy_dongtaitjpz 配置表和排序列白名单；也用于 queryBySql 白名单/maxRows 治理、租户参数「动态查询_queryBySql最大行数」「动态查询_queryBySql允许表视图」不维护数据裁决，以及全站各微服务 DongTaiCx 日志降级（df-mic-yaokufang DongTaiCxController.getList 含价格回填与 isDebugEnabled 守卫）。来源 DFHIS-30455、DFHIS-33285、DFHIS-32201。
---

# DFHIS 动态查询下拉方案（DongTaiCx）

## 组件真实归属（勿改错仓库）

- `df-web-*` 业务仓里的 `df-page-dynamic` **运行时来自 df-web-bui 仓**（web-gymk-bui 微应用，由 df-web-main qiankun 加载后经 `window.DFBuiUtils.install` 注入），**不是 df-bui 仓**。df-bui 是旧版独立包（@df_scope/df-bui），改动它对现网 df-web-* 页面无效。
- 组件链：页面 `cl-yp-select`（df-web-yaoku 等，包裹并强制 `autoResizeWidth=true`）→ `df-web-bui/src/packages/components/page-dynamic` → `df-ui`（@df_scope/df-ui 包）的 `df-page-select`/`df-select-column`。
- 下拉表头 `fu-he-yi-zhu-sou-suo/src/header.vue` 用 DxDataGrid（devextreme-vue）渲染，dataSource 只挂 `list[0]` 一行哑数据——"列头能点排序但无实际效果"的根因即此；排序必须由上层捕获排序事件后带排序列重查（DFHIS-30455 已实现：header 抛 `sort-change`，page-dynamic 组装 `paiXuLie` 重查并回填箭头；`allowSorting` 默认 false，医嘱搜索不受影响）。
- 下拉整体宽度 = 显示列宽之和（popper 按内容撑开，`min-width`=输入框宽），加宽下拉 = 调大显示列宽度，无需改 df-ui。

## 后端链路与配置口径

- 入口 `df-bff--jichufw` `/winbff-jichufw/DongTaiCx/getShuJuList`（v2 未启用 process）→ `MicroServiceProcessor` → 按服务配置的 `fuWuMc` 路由到目标 mic（如 df-mic-yaokufang `/DongTaiCx/getList`）→ 共享框架 `com.df.jpa.dbbase.utils.DongTaiCxUtil`（jar）拼 `ORDER BY req.paiXuLie` 后分页。**目标 mic 通常无需改**。
- 显示列设置 `xianShiLieSz`（JSON：XIANSHILIE/XIANSHILIEMC/XIANSHILIEKD）：默认取**条件记录**（gy_dongtaitjpz）；DFHIS-30455 起多条件拼接方案优先取**服务记录**（gy_dongtaifwpz.xianshiliesz，varchar(4000)，为空回退条件记录），单条件仍取条件记录。多条件时排序列本就取服务配置 paiXuLie（旧有逻辑）。
- 用户列头排序（DFHIS-30455）：请求 DTO `DTO_GY_DongTaiCx.paiXuLie`（如 `YAOPINMCGG desc,CHANDIMC asc`）→ BFF `validateUserPaiXuLie` 按**生效显示列白名单 + `^[A-Za-z][A-Za-z0-9_]*$` + asc/desc** 校验，非法整串忽略（防 ORDER BY 注入），合法则拼在原排序列前。新增可排序列的方案：显示列设置即白名单，无需放开发代码。
- 服务配置有 12h Redis 缓存（DONGTAIFWPZ/DONGTAITJPZ）；维护页保存会清缓存，也可点"清除缓存"。
- 契约源：`df-his-api/mic-gy-jichufw-api`（`com.df.cbhis:mic-gy-jichufw-api:3.0.0-SNAPSHOT`）；df-mic-jichufw 仓内的同名 api 模块是废弃副本（mic/bff 均编译制品），改 DTO 必须先改 df-his-api 并发布。
- 方案配置（gy_dongtaifa）的 xianShiLieSz/paiXuLie 字段截至 DFHIS-30455 **运行时未消费**（dynamic-select 仅用 keXuanTjMcs/moRenTjXbs 拼条件名），别误以为它生效。
- `getShuJuList` 的 `data` 可能是错误文本。过敏史目录评审时从 `MicroServiceProcessor.generateErrorResult` 核到，策略内捕获的 SQL 异常会将文本放进 `data` 并返回结果，前端成功回调仍可收到该结果。`res[0].data || []` 和 `.catch` 会漏掉非空错误字符串，导致下拉在过滤时对字符串调用 `.filter`。成功回调也用 `Array.isArray` 校验列表，异常形状按空目录处理，并保留诊断信息。用数组、错误文本和请求失败分别验证。

## 浏览器缓存与降级验收

`@df_scope/df-utils` 的请求层将 `getShuJuList` 响应缓存到 IndexedDB `api_cache_db`。缓存命中时直接返回旧值，整页重载或清空 localStorage、sessionStorage 后仍可能没有网络请求。DFHIS-33285 验证目录异常降级时，反复重载始终读到旧 mock 数据，清掉该库后的首载才收到错误文本响应并验证空列表。

验证新数据或错误响应时，使用干净的浏览器测试上下文，或在请求所属页面的同源上下文等待 `indexedDB.deleteDatabase('api_cache_db')` 成功再重载。监听 `getShuJuList` 的请求体并核对数据集名，确认实际收到预设响应后再断言列表和页面状态。

## queryBySql 治理与全站微服务日志降级（DFHIS-32201）

- **场景 1：治理 `queryBySql` 白名单与最大行数租户参数**
  - **错误做法**：在现网直接预置【`动态查询_queryBySql允许表视图`】与【`动态查询_queryBySql最大行数`】的收敛值。2026-11-27 评论 `24600066` 明确纠正：一旦开启白名单维护，必须把全站动态查询/模板绑定/打印判断用到的全部表和视图配齐，漏配即阻断正常业务。
  - **正确做法**：`df-mic-jichufw`（`DongTaiSqlGuard` + `DongTaiCxServiceImpl.queryBySql`，一期已合入 `RC_2.16.1_250514`）保留代码能力（默认白名单 `*` 不限、默认 `maxRows=10000`），**这两个参数暂不维护现网数据**，待明确范围后按需启用。

- **场景 2：全站动态查询全量 JSON INFO 日志降级**
  - **错误做法**：只改 `df-bff--jichufw`（`DongTaiCxController`/`MicroServiceProcessor`）与 `df-mic-jichufw`，遗漏业务微服务侧自写全量 JSON `log.info` 的入口（一期交付后于 2026-11-27 被评论 `24600066` 打回，要求逐一核查其余 9 个动态查询服务标识）；或只改 `log.info` 为 `log.debug` 而不加 `if (log.isDebugEnabled())` 守卫（`INFO` 级别下仍会先执行 `JSON.toJSONString(list)` 消耗 CPU/内存）。
  - **正确做法**：全站核查 `origin/RC_2.16.1_250514` 各业务微服务的 `DongTaiCxController`：
    - **`df-mic-yaokufang`（`mic-ykf-jichuyw`，对应服务名 `ykf-jichuyw` 及配置表历史下划线别名 `ykf_jichuyw`——无独立仓库）**：基线 `DongTaiCxController.java:38,146` 存在两条全量 JSON `log.info`，且 `getList` 内含 `公用药品产地价格` / `公用材料产地价格` / `公用药品产地价格_开单使用` 的动态单价/批发价回填逻辑（不可删成纯透传）；须改为 `if (log.isDebugEnabled()) { log.debug(...); }`，`log.error` 保持不变（`42b3a7fce6` 实证）。
    - **其余 7 个服务标识**（引自 `DFHIS-32201/PRD_AND_CODE_ANALYSIS.md` 对 `origin/RC_2.16.1_250514` 审计）：`df-wuzi`（`df-mic-wuzixt`）、`gy-mobanku`（`df-mic-mobanku`）、`jj-guahao`（`df-mic-jj-menzhen`）、`jj-zhuyuan`（`df-mic-jj-zhuyuan`）、`lc-menzhenjz`（`df-mic-lc-menzhen`）、`lc_bingliku`（`df-mic-bingliku`，同样为配置表历史下划线别名）、`yb-yibaogl`（`df-mic-yibaogl`）均无 `DongTaiCx` INFO 日志；共享工具 `com.df.jpa.dbbase.utils.DongTaiCxUtil` 内部已用 `if (log.isDebugEnabled())` 守卫。
    - **单测写法**：`DongTaiCxUtil.getList` 是静态方法，控制器内抽 `protected List queryDynamicList(DTO_GY_DongTaiCxReq)` 钩子覆写 + Logback `ListAppender<ILoggingEvent>` 即可无 Spring 断言 `INFO` 0 条、`DEBUG` 2 条（参考 `DongTaiCxControllerLoggingTest`）。

## 维护界面

动态查询维护 = `df-web-zhushujugl/src/pages/jiChuShuJu/dongTaiCx.vue`：基础数据（服务配置，DFHIS-30455 起含"显示列设置"textarea）/条件配置（含显示列设置、运行调试）/方案配置（fangAnPz）。

关联技能：`his-workflow-harness`（构建/验证）、`yunxiao-requirement-archiver`（交付流程）、`dfhis-company-environment`（环境与库）、`dfhis-guominshi-luru`（新增数据集种子的实例：过敏史药品目录）。
