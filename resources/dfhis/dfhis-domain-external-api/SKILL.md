---
name: dfhis-domain-external-api
description: 东昉 HIS OAPI MagicAPI（编写/调试/发布）、SAPI 住院计费与门诊预结算/结算待收费明细匹配（撞秒平方膨胀与 1 对 1 核销，DFHIS-33511）、DFSAPI 外部接口报文格式、第三方/移动护理（医沃等 `/df-sapi/yiDongHl/*`）入站回写失败排障、主数据导入模板与资质维护、真实壳启动校验、洛宁早高峰巡检及售前演示取证的业务口径与排障索引。涉及 MagicAPI、OAPI、SAPI、待收费项目发生变更、移动护理回写、主数据导入或运维巡检时触发，先查本索引再按需读取对应 references 文档。
---

# DFHIS 外部接口（OAPI/SAPI）、主数据与现场运维领域知识库

> **插件 + MagicAPI 双端全流程入口**：涉及 HIS 前端锚点插件联合 9059 MagicAPI（`jd-api`/`df-oapi`）开发、沙箱联调、增量发布回读与回滚时，优先使用 [`his-plugin-dev`](../his-plugin-dev/SKILL.md)（配套本机 stdio MCP `his-plugin-dev`）。

本技能为 P2 领域母技能，按渐进式披露原则收编了原 **10** 个 `external-api` 相关专项技能（原全文与脚本均无损保留在 `references/` 下）。

## 使用方式

1. 先在下表按业务主题/症状定位具体专题文件，只读取命中的 1–2 个 `references/` 文档，避免把无关案例灌入上下文。
2. 涉及参数切换、数据库/Redis 缓存、单测、E2E 或发布门禁时，联动顶层底座技能 `dfhis-company-environment`、`his-workflow-harness`、`dfhis-data-change-sql`、`dfhis-reopen-lessons`。

## 收编专题索引

| 原技能名 / 专题 | 适用场景与触发口径 | 详细文档 |
| --- | --- | --- |
| `dfhis-dfsapi-waibujk-wire-format` | 排查 df-sapi 外部接口（waibujk）第三方推送/撤销报文字段格式争议时使用。覆盖 wire 格式与日志渲染的区别、自定义时间转换器死代码、出网恒毫秒数字、PACS_PT 撤销 DTO 与取证配方、jinE 字段名不一致、同值四种日志渲染。来源 OR... | [dfhis-dfsapi-waibujk-wire-format](references/dfhis-dfsapi-waibujk-wire-format.md) |
| `dfhis-launcher-real-shell-verify` | 在用户 Windows 真机上用 DF.HIS.Launcher（云HIS壳）验证前端修复与真实打印链路的配方。用于"真实打印机/壳回执/现场耗时未验证""要在真壳里验收打印、托盘、壳注入(window.chrome.LocalComputerInfo)""用... | [dfhis-launcher-real-shell-verify](references/dfhis-launcher-real-shell-verify.md) |
| `dfhis-luoning-morning-peak-patrol` | 洛宁县人民医院早高峰卡顿日志巡检（每日对照分析）。当用户给出 <luoning-log-dir> 下的 multi_YYYYMMDD_* 采集目录、要求"分析今天日志/服务情况"、更新洛宁早高峰排查报告、对照 DFHIS-321... | [dfhis-luoning-morning-peak-patrol](references/dfhis-luoning-morning-peak-patrol.md) |
| `dfhis-oapi-magicapi-write` | 编写或改造 DF OAPI（MagicAPI 二开）动态接口脚本。用于新增前置机/集成平台接口、改 MagicScript、对接 DF-SAPI 与第三方 HTTP、SM3/SM4 与 AES 加解密、SQL 与事务、公共函数抽取、OAPI 定时脚本锁与水位；... | [dfhis-oapi-magicapi-write](references/dfhis-oapi-magicapi-write/SKILL.md) |
| `dfhis-oapi-publish` | DF OAPI（MagicAPI）动态接口增量发布与更新；主动询问地址和凭据，防覆盖更新并回读校验，地址不通时交付可导入压缩包；全量发布需明确确认。不用于 Jenkins 整包发布。 | [dfhis-oapi-publish](references/dfhis-oapi-publish/SKILL.md) |
| `dfhis-oapi-test-debug` | 测试与调试 DF OAPI（MagicAPI 二开）接口脚本。用于验证新写/改造接口、复现现场报错、按手册隔离验证顺序做静态检查→草稿/沙箱→脱敏样例→副作用核对，以及安全冒烟与故障定位（超时/非成功/解析失败/业务拒绝）。禁止用真实收费、发药、退费等有副作用... | [dfhis-oapi-test-debug](references/dfhis-oapi-test-debug/SKILL.md) |
| `dfhis-sapi-daishoufei-mx-match` | 排查或修改 df-sapi 门诊预结算/结算（`/shouFei/menZhenYjs`、`/shouFei/menZhenJs`）误报「待收费项目发生变更,请重新拉取待收费项目,重新结算」（体检/自助机撞秒同项目多条明细平方膨胀）时使用。覆盖 `feiYongMxId` 主键唯一锁行、7 字段 1 对 1 消费核销与按医嘱筛选循环缺 `break`。来源 DFHIS-33511。 | [dfhis-sapi-daishoufei-mx-match](references/dfhis-sapi-daishoufei-mx-match.md) |
| `dfhis-sapi-jifei-zhuyuanjfdjf` | 扩展或排障 df-sapi 第三方住院计费单接口 /jiFei/zhuYuanJfdJf（药敏试验补计费、手麻/SPD/检验/检查计费）时使用。覆盖 shuJuLy 3=检验 4=检查 口径、shouFeiFs 映射、入参优先不变量、测试锚。来源 DFHIS-... | [dfhis-sapi-jifei-zhuyuanjfdjf](references/dfhis-sapi-jifei-zhuyuanjfdjf.md) |
| `dfhis-thirdparty-inbound-triage` | 排查移动护理（医沃等 `/df-sapi/yiDongHl/*`）及外部厂家扫码未回写执行人/执行时间、报返回失败或分不清走 OAPI 还是直连 `df-sapi` 时使用。覆盖 Loki `clientid` 取证链、`/error`+`responseContentLength:0` 判定配错路由 404、`jianYanCaiJiBatch` 与参数 `检验医嘱_住院医嘱自动执行时机=2`。 | [dfhis-thirdparty-inbound-triage](references/dfhis-thirdparty-inbound-triage.md) |
| `dfhis-lis-report-writeback` | 排查 df-sapi `/LIS/saveJianYanBg` 检验报告回写失败、运维平台「申请单批量补发」方向辨析及报告补传清单核验（独立顶层技能；仅提供 ToDesk 终端时联动 [todesk-remote-terminal](../todesk-remote-terminal/SKILL.md)）。 | [dfhis-lis-report-writeback](../dfhis-lis-report-writeback/SKILL.md) |
| `dfhis-tender-demo-evidence` | 医疗信息化技术标、暗标方案讲解和系统演示视频的公开素材取证。用于缺少原始录屏、需要从 GitHub 或官方平台找精神专科演示参考、核查 OpenEMR/Bahmni/LHC-Forms、PHQ-9/FHIR 问卷、视频来源与使用许可时；区分公开参考、所投系统实... | [dfhis-tender-demo-evidence](references/dfhis-tender-demo-evidence.md) |
| `dfhis-zhushujugl-daoru-moban` | DFHIS 主数据统一导入模板（GY_DAORUZDGL）与收费项目病案费用分类链路口径。用于收费项目模板导出/导入支持西医病案大类/小类、中医病案大类/小类，或排查统一导入缺列、导入不做业务校验、大小类关系错、"其他"/空值落库不一致、导入后详情不回显。触发... | [dfhis-zhushujugl-daoru-moban](references/dfhis-zhushujugl-daoru-moban.md) |
| `dfhis-zhushujugl-zizhi` | 开发或验证 DFHIS 主数据管理（df-web-zhushujugl）资质域（资质维护/资质发放/资质组）功能时使用，含本地 UI 验证配方与 mic-gy-jichufw 后端验证坑。覆盖 ziZhiZd/ziZhiFf/ziZhiPlFf 组件族、df-... | [dfhis-zhushujugl-zizhi](references/dfhis-zhushujugl-zizhi.md) |
