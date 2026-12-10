---
name: dfhis-oapi-magicapi-write
description: 编写或改造 DF OAPI（MagicAPI 二开）动态接口脚本。用于新增前置机/集成平台接口、改 MagicScript、对接 DF-SAPI 与第三方 HTTP、SM3/SM4 与 AES 加解密、SQL 与事务、公共函数抽取、OAPI 定时脚本锁与水位；先走 OAPI 知识库（接口规约/同客户样本/表结构/手册）再动笔。发布与离线包用 dfhis-oapi-publish，不要用本技能。 SOAP 接口需重点核查质量门第 2 节信封字段，不只清点方法数。触发词：OAPI 定时脚本、RedisLockUtil、tryLock waitTime 0、水位表、错峰拆批、chuanRanBingJySc。
---

# OAPI / MagicAPI 脚本编写

> **插件双端全流程入口**：如系前端锚点插件配套 9059 MagicAPI 开发与联调，优先使用 [`his-plugin-dev`](../../../his-plugin-dev/SKILL.md)（本机 stdio MCP `his-plugin-dev`）。

适用：df-oapi 动态接口（MagicScript）新增与改造。
不适用：发布/回读/离线包（`dfhis-oapi-publish`）；HIS Java 服务端改造（`dfhis-company-environment` / `his-workflow-harness`）。

## 0. 硬性流程（顺序不能跳）

1. **先检索知识库**（9020 HIS MCP 的 OAPI 工具）：
   - `oapi_knowledge_map` — 第一次用 OAPI 工具先调，拿来源清单与规则
   - `oapi_get_interface_spec(code_or_keyword)` — 标准对外接口（如 4005 提交挂号）先拿接口规约
   - `oapi_search_magic_code(query, resource_type?, source_key?)` — 找同客户/同接口的既有脚本样本
   - `oapi_get_magic_resource(identifier, section?)` — 读完整样本（metadata/contract/request/response/script）
   - `oapi_query_table_schema(table_or_field)` — 核对表结构与字段
   - `oapi_search_documents(query, source_key='builtin-df-oapi-manual')` — 系统手册
2. **定实现路径**（手册 01）：先明确输入、输出、错误语义、数据新鲜度、事务、权限，再在 DF-SAPI operation / 直接 SQL / 公共函数之间比较并记录理由。关键字段、路径、表名、函数契约无法确认时**列能力缺口并停止**，不猜。
3. **抄改样本，不凭空造**。样本中口令、证件号已脱敏为 `[REDACTED]` / `[REDACTED_LONG_ID]`，不要臆造原值。

## 1. 运行时与语言要点

- 请求体/表单参数**直接注入为变量**：`body.TransCode`、`body.CardNo`…… DF 定制版**不要写 `request.body`**。
- 常用模块（以当前构建为准，不要假定上游模块都已启用）：`db`、`env`、`request`、`response`、`df`；`redis`、`task` 要有项目证据再用。
- 配置读取：`env.get(key[, default])`。地址、开关、超时、机构差异、凭据引用都来自 `env`/受管配置；配置键本身也要有项目证据。
- 本地接口互调：`df.execute(method, path, context)` 返回原始结果；`df.call(method, path, context)` 返回带统一结果语义的包装。
- HTTP：`df.get(url)`、`df.post(url[, body, headers])`。
- 公共函数：`import '@/分组/函数名' as 别名;`；接口互调：`import "@post:/Oapi/xxx" as fn;`（`@方法:路径`）。
- 返回值即响应体；需要响应头/文件下载用 `response` 模块。
- 完整 `df.*` 与工具类方法表、加解密陷阱见 [references/magic-script-runtime.md](references/magic-script-runtime.md)。
- 现场协议（自助机 TransCode/ResultCode、分组地图、数据源清单）见 [references/site-conventions.md](references/site-conventions.md)。

## 2. 安全与数据红线

- 不硬编码环境地址、账号、密钥、token；认证材料不写进脚本、日志、错误响应、测试快照。
- 不打印完整请求/响应/认证头，也不打印 `df.getToken` 返回值（历史 `getToken` 的实现含敏感日志，禁止在新代码沿用）。
- 不回传下游堆栈、内部地址、认证信息、患者隐私。
- SQL：值参数绑定；动态标识符（表名/字段/排序）走白名单；不拼接未校验的外部输入。

## 3. 错误与远程调用

- 区分五类失败：连接失败 / 超时 / HTTP 非成功 / 响应无法解析 / 下游业务拒绝。
- 需要状态码时用返回 HttpResponse 的已证实方法；不要只凭正文猜成功。只有契约声明 JSON 才按 JSON 解析；空正文、HTML 错误页不算成功。
- 面向使用者返回中文、可操作的错误信息，保留稳定错误码与下游追踪标识。
- 重试只用于明确可重试且幂等的操作；**写操作不默认自动重试**；失败后的本地写入、补偿、回滚边界必须在方案里说明。

## 4. 公共函数（手册 05）

- 该抽：同一规则在多个接口复制、输入输出稳定、可独立测试；抽了就同步完善函数契约。
- 不该抽：只用一次、强依赖当前接口契约、抽后参数更多且语义更模糊。

## 5. 交付前静态质量门

逐项自查，完整清单见 [references/quality-gate.md](references/quality-gate.md)：语法与括号完整；`import` 的类和方法在当前版本存在；根对象属于已启用模块；本地 Magic 路径、公共函数、DF-SAPI operation、表字段都有引用证据；SQL 参数绑定；无硬编码凭据/内部地址/隐私/调试后门。

## 6. 交付物

- 完整脚本（不是示意片段）+ 证据清单：接口规约编号、参考样本（资源路径或标题）、引用的表/字段、依赖的公共函数。
- 明确写出未验证边界（哪些没在环境里跑过）。
- 下一步：测试调试用 `dfhis-oapi-test-debug`；发布/更新/离线包用 `dfhis-oapi-publish`。

## 7. 定时脚本：锁语义与水位（DFHIS-32530 洛宁实证）

- **RedisLockUtil 锁陷阱**：`tryLock(key, value, 0, 180)` 的 waitTime=0 **不进加锁循环** → 整点永远 skip_overlap、任务从未真正互斥；lease 走 PEXPIRE 单位**毫秒**。应使用 `lock(key, value, 180000)`（毫秒值直接传）。定时脚本要互斥时先核这段语义，别按"tryLock 第四参数是秒"的直觉写。
- **水位表必须建**：错峰/拆批脚本的水位表（如 crb_upload_watermark，df_bi 库）是交付物一部分，缺表只能回退最近 1 小时、跨小时补不齐。
- **空小时水位必须推到本批结束时间**，否则低峰时段永远重复扫同一小时。
- 拆批参数化：单批条数 + 单批时限 + 错峰跳过窗（洛宁口径 08:00–10:30 跳过、60 分钟/500 条/90 秒）；发布走 `dfhis-oapi-publish` 增量，不走 Jenkins 整包。
