---
name: dfhis-domain-bingli-bingan
description: 东昉 HIS 病案首页（字段传递链/字典锁/复印登记/接收归档标志/HQMS 导出/院区查询）、病历病程定位、病历质控（定时任务/扣分保存/病人查询去重/规则映射评分与源完整性）、CDR 质控文档展示与外部会话、模板多院区范围、通用报卡、预检病种及 VTE（工作台评分权/指标嵌入/病人列表 VTE 显示）的业务口径与排障索引。涉及病历、病案、质控、CDR、报卡或 VTE 需求/Bug 时触发。
---

# DFHIS 病历、病案、病历质控、CDR 与 VTE 领域知识库

本技能为 P2 领域母技能，按渐进式披露原则收编了原 **20** 个 `bingli-bingan` 相关专项技能（原全文与脚本均无损保留在 `references/` 下）。

## 使用方式

1. 先在下表按业务主题/症状定位具体专题文件，只读取命中的 1–2 个 `references/` 文档，避免把无关案例灌入上下文。
2. 涉及参数切换、数据库/Redis 缓存、单测、E2E 或发布门禁时，联动顶层底座技能 `dfhis-company-environment`、`his-workflow-harness`、`dfhis-data-change-sql`、`dfhis-reopen-lessons`。

## 收编专题索引

| 原技能名 / 专题 | 适用场景与触发口径 | 详细文档 |
| --- | --- | --- |
| `dfhis-bingan-field-propagation-chain` | 给 zy_bingrenxx / ba_bingrenjbxx 加字段并要求全链路（医生站保存→病案接收→编目回显）透传时使用。覆盖三 DTO 同步、jj QueryDSL 投影显式列、bingan jk DTO BeanUtils 自动复制、编目 dataA... | [dfhis-bingan-field-propagation-chain](references/dfhis-bingan-field-propagation-chain.md) |
| `dfhis-bingan-fuyin-dj` | DFHIS 病案复印登记链路口径（DFHIS-33089 广丰区人民医院）。用于病历复印记录/复印登记查询/复印项目字典、 fy_fuyindj/fy_fuyinmx/fy_fuyinxmzl 表链、df-mic-bingan FuYinController/... | [dfhis-bingan-fuyin-dj](references/dfhis-bingan-fuyin-dj.md) |
| `dfhis-bingan-jieshou-guiangbz` | 开发或排障 DFHIS 病案接收接口（jieShouHisBaSyLr）与归档状态口径时使用。覆盖 zidongtjbz 兼容入参、guidangbz/zaiyuanzt 状态常量、自动提交先置已提交、逐患者失败明细不阻塞、mic-bingan-api 契约发... | [dfhis-bingan-jieshou-guiangbz](references/dfhis-bingan-jieshou-guiangbz.md) |
| `dfhis-bingan-yuanqu-query-pattern` | DFHIS 病案系统（df-web-bingangl/df-mic-bingan）按院区查询的既定三件套模式与病历退回管理页签结构时使用。覆盖 yuan-qu-select-public、yuanQuIdList fail-closed 兜底、BA_JK_BI... | [dfhis-bingan-yuanqu-query-pattern](references/dfhis-bingan-yuanqu-query-pattern.md) |
| `dfhis-binganshouye-zidian-lock` | 设计、修改或评审 DFHIS 住院病案首页（df-web-zhuyuanysz 的 bingAnShouYe / bingAnShouYeNew / bing-an-shou-ye）中由手术字典带出、不允许人工修改的字段时使用。覆盖微创手术标志（SHOUSHU... | [dfhis-binganshouye-zidian-lock](references/dfhis-binganshouye-zidian-lock.md) |
| `dfhis-bingli-course-locate` | 诊断或修改 DFHIS 病区医生站病历文书「个别病程/连续病历打开不显示、点击后显示其它时间记录、时间对不上」类缺陷时使用。覆盖连续病程视图 section 以病程时间字符串为主键、handleSameBingChengTime 相同时间偏移在树查询(全量)与... | [dfhis-bingli-course-locate](references/dfhis-bingli-course-locate.md) |
| `dfhis-bingli-zhikong-dingshi` | 开发或配置 DFHIS 病案定时质控任务（全院归档病历自动评分 dingShiZiDongJianCha）时使用。覆盖圈人口径 shenHeSj、已质控跳过判定、质控人归属、任务由各院任务管理自配的架构边界。来源 DFHIS-32589（2026-09-25 ... | [dfhis-bingli-zhikong-dingshi](references/dfhis-bingli-zhikong-dingshi.md) |
| `dfhis-binglizk-bingren-cx-dedup` | DFHIS 病案库/病历库（全院）患者查询链路（df-web-binglizk bingLiKu.vue → /lc-binglizk/bingRenCx/getBingLiKuBrXx → BingRenCxServiceImpl → LinChuangYw... | [dfhis-binglizk-bingren-cx-dedup](references/dfhis-binglizk-bingren-cx-dedup.md) |
| `dfhis-binglizk-kaifen-save` | 诊断 DFHIS 病历质控（科室运行质控）保存后扣分详情被清空/显示满分、手工保存不落库类缺陷时使用。覆盖 dtoState=UnChange 保存陷阱、getUpdateList 竞态覆盖快照、保存前快照配方。来源 DFHIS-32565（2026-09-2... | [dfhis-binglizk-kaifen-save](references/dfhis-binglizk-kaifen-save.md) |
| `dfhis-bingrenlb-vte-display` | 开发或排障 DFHIS 病人列表 VTE 显示列（从病历文书提取内容）时使用。覆盖参数【病人列表_VTE显示配置】JSON 结构、来源=2 VTE 系统预留位与 B23 实施契约（riskCode 冻结 high/mid/low、待签/待复评状态词、取最近已审... | [dfhis-bingrenlb-vte-display](references/dfhis-bingrenlb-vte-display.md) |
| `dfhis-cdr-binglizk-document-display` | 设计、修改或评审 DFHIS 病历质控（df-web-binglizk）与 CDR 病历夹（df-mic-cdr / df-web-cdr / df-mic-bingliku）共用文书展示页的多值过滤、父类模板多选分组折叠展示及质控评分联动时使用。覆盖 fuW... | [dfhis-cdr-binglizk-document-display](references/dfhis-cdr-binglizk-document-display.md) |
| `dfhis-cdr-external-access-session` | DFHIS CDR 病历夹程序外/第三方系统直连（client_id+client_secret，无站内登录）打开时身份缺失、URL 型节点（一般护理记录单/体温单/入院证）只显示主应用欢迎页的排障与修复口径。用于 cdr 地址带 client_id/clie... | [dfhis-cdr-external-access-session](references/dfhis-cdr-external-access-session.md) |
| `dfhis-hqms-bingan-export` | DFHIS 病案 HQMS 导出链路（df-web-bingangl /hqms 页面、exportByDoms 分页下载、chunk 5000 分片写文件、客户端 ExcelHelper 追加、浏览器兜底 normalExport）与病案上传“导出基层”bu... | [dfhis-hqms-bingan-export](references/dfhis-hqms-bingan-export.md) |
| `dfhis-qc-rule-mapping-scoring` | DFHIS/HIS 病历质控规则与 qc-ai 规则的对照、启用与计分口径。用于回答"qc-ai 哪些规则启用""HIS 规则和 qc-ai 怎么映射""扣分用哪边""规则管理开启数量对不上""批量质控待核对/模型零调用""machine_coverage 全... | [dfhis-qc-rule-mapping-scoring](references/dfhis-qc-rule-mapping-scoring.md) |
| `dfhis-qc-rule-source-integrity` | 诊断、修改或评审 DFHIS 病历质控"原评分表绑定规则不可用"（HIS_QC_ORIGINAL_RULE_SOURCE_UNAVAILABLE）、门诊/住院 aiQc/run 整单失败、评分项目引用不存在/已作废评分规则、质控类型共享（门诊质控5→门诊全院质... | [dfhis-qc-rule-source-integrity](references/dfhis-qc-rule-source-integrity.md) |
| `dfhis-template-scope` | 设计、修改或评审 DFHIS 病历模板多院区使用范围、mb_mobanksdz 持久化、实际/标准科室映射、新旧院区规则兼容、门诊/住院模板可见性、模板维护搜索树展开时使用。触发词：模板维护搜索、df-tree 展开、default-expanded-keys... | [dfhis-template-scope](references/dfhis-template-scope.md) |
| `dfhis-tongyong-baoka` | DFHIS 通用报卡（bk_tongyongbkjl，传染病报卡/死亡报卡/食源性报卡/附件类证明/精神病报卡 JingShenBingBk）链路口径。用于报卡列表加列、报卡类型 baoKaLxId/baoKaLxMc 保存、baoKas 路由入参、GY_Da... | [dfhis-tongyong-baoka](references/dfhis-tongyong-baoka.md) |
| `dfhis-vte-metrics-embed` | 修改、评审或排障 df-web-vte 与 qc-ai（qc-web-vue3）VTE 防治指标看板授权单页挂载（/metrics、/metrics/:tab、metrics-single、VteMetricsHost.vue、metrics-embed.mj... | [dfhis-vte-metrics-embed](references/dfhis-vte-metrics-embed.md) |
| `dfhis-vte-workbench-score-authority` | 修改、评审或排障 df-web-vte VTE 评估工作台顶部卡片/量表页签/左侧时间线/摘要栏的分值与风险等级显示、节点卡评估单固定顺序、同一次时机评估多量表共用记录与单模块删除（含禁忌删除残留清理）、多量表节点模块文书与签名状态隔离（防 liveScale... | [dfhis-vte-workbench-score-authority](references/dfhis-vte-workbench-score-authority.md) |
| `dfhis-yujian-bingzhong` | 诊断或修改 DFHIS 急诊预检分诊（df-web-pishisy /apps/27）在预检报告、门诊病人列表、门诊病历上的展示与页面可用性。覆盖病种标签、预检等级文案、组织属性第 31 位急诊分诊科室、作废标记和颜色、无权限提示后整页锁死/遮罩范围与职工等级... | [dfhis-yujian-bingzhong](references/dfhis-yujian-bingzhong.md) |
