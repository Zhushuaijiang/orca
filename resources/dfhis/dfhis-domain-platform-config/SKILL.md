---
name: dfhis-domain-platform-config
description: 东昉 HIS 默认值参数、菜单查询范围与跨院区数据泄漏、业务锁清理、停用职工历史回显、规则库缓存一致性、推送消息兜底刷新、查询记录数上限、动态查询下拉、Excel 导出字段配置、CA 签名链与文书签名弹窗、打印机配置缓存及 MagicReport（嵌入签名/报表院区范围/打开菜单编码/报表角色权限重复与 Duplicate key）的业务口径与排障索引（参数缓存排查与切参工具另见 dfhis-canshu-getlist-cache 与 dfhis-company-environment）。
---

# DFHIS 公共平台、参数权限、缓存与报表打印领域知识库

本技能为 P2 领域母技能，按渐进式披露原则收编了原 **16** 个 `platform-config` 相关专项技能（原全文与脚本均无损保留在 `references/` 下）。

## 使用方式

1. 先在下表按业务主题/症状定位具体专题文件，只读取命中的 1–2 个 `references/` 文档，避免把无关案例灌入上下文。
2. 涉及参数切换、数据库/Redis 缓存、单测、E2E 或发布门禁时，联动顶层底座技能 `dfhis-company-environment`、`his-workflow-harness`、`dfhis-data-change-sql`、`dfhis-reopen-lessons`。

## 收编专题索引

| 原技能名 / 专题 | 适用场景与触发口径 | 详细文档 |
| --- | --- | --- |
| `dfhis-ca-signature-chain` | DFHIS 浏览器侧 CA 电子签名链路口径。用于在任何 df-web-* 子应用（含 qiankun 微应用，如 VTE/评估单/同意书）里实现"保存即签名/签名/取消签名/手写板签名"时定位真实签名能力：它不是 npm 包，是隐藏 qiankun 子应用 ... | [dfhis-ca-signature-chain](references/dfhis-ca-signature-chain.md) |
| `dfhis-default-value-parameter` | 处理 DFHIS/HIS「取消默认值 / 默认不能缺省 / 必须由医生选择 / 默认空」类需求时使用；尤其涉及【住院档案_默认入院途径】、预约住院（入院证）、gy_canshu 参数清空、canshuzhi/queshengzhi 两列、前端 `\|\| '2... | [dfhis-default-value-parameter](references/dfhis-default-value-parameter.md) |
| `dfhis-dongtaicx-dropdown` | DFHIS 动态查询（DongTaiCx）下拉方案与源头治理链路口径。用于动态查询维护（基础数据/条件配置/方案配置）、下拉方案显示列设置与宽度、下拉列头排序、getShuJuList 链路排障、下拉数据陈旧与 IndexedDB api_cache_db、d... | [dfhis-dongtaicx-dropdown](references/dfhis-dongtaicx-dropdown.md) |
| `dfhis-export-excel-config` | DFHIS 配置表驱动的动态 SQL Excel 导出机制（gy_exportexcelwh + DongTaiCxService.queryBySql）与"导出口径和列表页分叉"缺陷模式。用于列表导出不完整/导出行数比列表少/导出为空只有表头/导出列不可控/... | [dfhis-export-excel-config](references/dfhis-export-excel-config.md) |
| `dfhis-invalid-zhigong-history` | 诊断 DFHIS 停用/离职职工历史业务数据回显报错（护理记录单打开报服务端错误、历史单据签名人查不到）时使用。覆盖 getByIdList 有效状态过滤陷阱、getListById 历史回显口径、新增入口仍过滤有效的边界。来源 DFHIS-32593（202... | [dfhis-invalid-zhigong-history](references/dfhis-invalid-zhigong-history.md) |
| `dfhis-magic-report-embed-sign` | 诊断、修改或评审 DFHIS MagicReport 嵌入预览签名、embed.html _s、/api/embed/auth 返回“签名已过期”、报表服务器时钟偏差、expireAt 用 Date.now 签发时使用。 | [dfhis-magic-report-embed-sign](references/dfhis-magic-report-embed-sign.md) |
| `dfhis-menu-query-scope` | DFHIS 菜单调用参数（chaXunQx/bingQuBz/diaoYongCs）与 gy_shujuqx 数据权限决定查询范围（全院/科室/个人）的链路口径。用于"同一功能按登录人查全院或权限内"、菜单多配、菜单参数替代方案、DFHIS-31767 后续推... | [dfhis-menu-query-scope](references/dfhis-menu-query-scope.md) |
| `dfhis-printer-config-cache` | HIS 前端打印机选择与缓存体系：geXingHua 本机个性化（peiZhiMl='01'）权威配置、 壳注入 LocalComputerInfo 打印机缓存（启动后不刷新）、遗留 localStorage LocalDanJuXxStore（无写入者）在公... | [dfhis-printer-config-cache](references/dfhis-printer-config-cache.md) |
| `dfhis-push-message-fallback-refresh` | 诊断 DFHIS 护士站医嘱提醒不弹窗/计数不刷新，或为推送类消息链路设计兜底刷新时使用。覆盖 XINYIZHU 推送链路、消息服务异步吞异常、websocket 断线丢消息、可见性感知轮询配方。来源 DFHIS-32506（2026-09-19 岳西）。触发... | [dfhis-push-message-fallback-refresh](references/dfhis-push-message-fallback-refresh.md) |
| `dfhis-query-record-limit` | DFHIS 查询条数上限体系与数据库取数阶段限界模式。当需求涉及 QueryRecordUtil、「通用查询上限配置」、场景阈值 jiLuSx/tiShiXx、查询超限报错「您查询的数量超出限制」、【性能补充】类需求（DFHIS-32195 性能专项）、伪全量... | [dfhis-query-record-limit](references/dfhis-query-record-limit.md) |
| `dfhis-report-campus-scope` | 诊断、修改或评审 DFHIS 报表按院区可见。覆盖报表设置院区多选、历史空值仍全部可见、其他院区看不到专用报表样式。触发词：报表院区、院区使用范围、yuanqusy、报表设置多选院区、其他院区看到本院报表。 | [dfhis-report-campus-scope](references/dfhis-report-campus-scope.md) |
| `dfhis-report-role-permission-dedup` | 诊断、修改或评审报表角色权限重复数据与报表设置 Duplicate key、NonUniqueResultException、空权限 NPE。覆盖 gy_baobiaojsqx 单报表单行契约、jueSeQxList 非空数组、读写自愈与租户级唯一索引。 | [dfhis-report-role-permission-dedup](references/dfhis-report-role-permission-dedup.md) |
| `dfhis-report-open-menu-encoding` | 设计或实施 DFHIS「报表点击打开 HIS 菜单」能力移植时使用：sight-report-integration-demo 能力进 HIS、df-web-main 主应用接收报表事件下发给子应用、菜单内置编码、FN/USER/MENU 编码注册表、报表事件... | [dfhis-report-open-menu-encoding](references/dfhis-report-open-menu-encoding.md) |
| `dfhis-rule-cache-consistency` | 设计、修改或评审 DFHIS/CDSS 规则库 Redis 缓存、动态脚本条件、规则分类迁移、PostgreSQL advisory lock、提交后缓存重建时使用；也用于编写/交付涉及规则库的 PostgreSQL 变更脚本（整文件执行、DO 守卫、会话锁自... | [dfhis-rule-cache-consistency](references/dfhis-rule-cache-consistency.md) |
| `dfhis-wenshu-signature-dialog` | DFHIS 病历文书签名格/签名确认弹窗归属与回车事件改造。用于住院医生站病历文书（健康教育评估单等 EMR 文书）签名格交互类需求：签名确认、职工验证、回车确定、CA 签名选人弹窗；触发词：签名框、签名格、签名确认、职工验证、回车、selectZhiGong... | [dfhis-wenshu-signature-dialog](references/dfhis-wenshu-signature-dialog.md) |
| `dfhis-yewusuo-cleanup` | DFHIS 业务锁（gy_yewudj / YeWuSuo）加锁、解锁、残留锁清理链路口径。用于业务锁弹窗、程序退出后业务锁仍在、门诊/住院收费页面解锁、按 MAC 或占用时长清理、WebSocket 断开自动解锁、参数“公用_不强制结束业务锁类型”、统一业务... | [dfhis-yewusuo-cleanup](references/dfhis-yewusuo-cleanup.md) |
| `dfhis-seata-orphan-lock` | Seata 分布式全局锁孤儿（`seata.lock_table`，宕机后固定一批记录持续报「数据库异常：SQL执行错误」/`get global lock fail`，非 `gy_yewudj` 业务锁）：15 分钟止血 SOP、参数化 SQL 生成与本地 PG 实测。 | [dfhis-seata-orphan-lock](../dfhis-seata-orphan-lock/SKILL.md) |
| `dfhis-yuanqu-cross-campus-leak` | 诊断 DFHIS 多院区客户在 HIS 页面看到其他院区数据（就诊记录、手术记录串院区）时使用。覆盖前端漏传 yuanQuId、后端 populateQuanXianReq 只填查询权限不填院区、getJiuZhenXxByConditions 的可选院区过滤... | [dfhis-yuanqu-cross-campus-leak](references/dfhis-yuanqu-cross-campus-leak.md) |
| `dfhis-yaofang-duiying-moren-weiyi` | 主数据应用管理「药房对应」保存校验：每组（门诊/急诊/住院、药品类型、对应类型）必须且仅一条默认药房，后端 `saveDuiYingKsBqYf` 合并存量后校验、删空整组放行、未触碰脏分组不阻塞；前端 `yaoFangDy` / `yingYongXx` / `setYingYong` 三入口保存前校验。用于药房对应可保存出无默认或双默认、医生站组套报 `[kuCunYyId] 不可为空`。来源 DFHIS-33471（2026-12-08，候选阶段未推送）。 | [dfhis-yaofang-duiying-moren-weiyi](../dfhis-domain-zhuyuan-yizhu/references/dfhis-yaofang-duiying-moren-weiyi.md) |
