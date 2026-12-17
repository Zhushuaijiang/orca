---
name: dfhis-oapi-test-debug
description: 测试与调试 DF OAPI（MagicAPI 二开）接口脚本。用于验证新写/改造接口、复现现场报错、按手册隔离验证顺序做静态检查→草稿/沙箱→脱敏样例→副作用核对，以及安全冒烟与故障定位（超时/非成功/解析失败/业务拒绝）。禁止用真实收费、发药、退费等有副作用请求冒烟。写脚本用 dfhis-oapi-magicapi-write，发布用 dfhis-oapi-publish。
---

# OAPI 测试与调试

> **插件双端全流程入口**：如系前端锚点插件配套 9059 MagicAPI 沙箱穿透联调与安全冒烟，优先使用 [`his-plugin-dev`](../../../his-plugin-dev/SKILL.md)（本机 stdio MCP `his-plugin-dev`）。

适用：验证、复现、定位 df-oapi 动态接口（MagicScript）问题。
不适用：写脚本（`dfhis-oapi-magicapi-write`）；发布/回读/离线包（`dfhis-oapi-publish`）。

## 0. 安全红线（先读）

- 禁止用真实收费、发药、退费、挂号、预交金等**有副作用**请求冒烟；写接口只在用户明确授权的测试环境执行。
- 禁止对生产库执行写 SQL；只读 SQL 也要先确认库与范围。
- 不把凭据、完整请求/响应、患者信息写进聊天、报告、证据文件或日志。
- 结论不超出证据层：静态通过 ≠ 已联调；保存成功 ≠ 业务可用。

## 1. 验证顺序（DF-OAPI 手册 06 隔离验证）

1. 解析与静态检查
2. 依赖闭包与知识引用检查（公共函数、DF-SAPI operation、表字段）
3. 在草稿或沙箱命名空间部署（环境支持时）
4. 用脱敏、可重复的正常与异常样例执行
5. 核对状态码、响应契约、数据库副作用、下游调用
6. 通过专项评测与人工审核后再进入发布

## 2. 测试用例矩阵（至少覆盖）

必填缺失、类型错误、空结果、边界分页、无权限、下游超时、下游非成功状态、响应结构异常、事务回滚、重复请求（写操作验证幂等或明确拒绝重复）。逐项勾选见 [references/verification-matrix.md](references/verification-matrix.md)。

## 3. 基线与证据（9020 OAPI 工具）

- 线上行为基线：`oapi_search_documents(query='<接口名或编号>', source_key='customer-001-node1-runtime')` — 看 outcomeProfile（TransCode / ResultCode / HTTP 状态分布）
- 接口规约：`oapi_get_interface_spec(code_or_keyword)`
- 请求/响应样例与脚本：`oapi_get_magic_resource(identifier, section?)`
- 表结构与字段：`oapi_query_table_schema(table_or_field)`
- 手册：`oapi_search_documents(query, source_key='builtin-df-oapi-manual')`

## 4. 执行方式

- **只读接口**：最小必要入参。地址与凭据用 Orca DFHIS Setup 的 MagicAPI 配置或由用户提供；不回显、不落盘、不写进报告。
- **写接口**：必须用户明确授权 + 测试环境 + 幂等键 + 回滚/补偿说明；生产环境禁止。
- **地址不可达**：只做静态验证并标注"运行结果未确认"；不要无限重试、不要擅自改地址。

## 5. 错误定位路径

1. 先对基线：实际 `TransCode`/`ResultCode`/HTTP 状态与 outcomeProfile 比对，判断是"不符合预期"还是"预期内失败"。
2. 读已发布资源：确认线上 script 与预期版本一致（比对哈希）、路径/方法/参数/headers 配置无误。
3. 常见故障对照表见 [references/troubleshooting.md](references/troubleshooting.md)：参数注入误用 `request.body`、import 路径或类不存在、数据源键名错误、租户 headers 缺失、下游超时/非成功、响应结构漂移、SM4 key 口径。
4. 日志：按环境（152 / 线上）找服务日志与请求日志；区分连接失败 / 超时 / HTTP 非成功 / 解析失败 / 业务拒绝五类。

## 6. 报告格式

环境 + 接口路径/方法 + 输入摘要（脱敏）+ 期望 vs 实际（状态码、返回体关键字段）+ 副作用核对 + 未验证边界 + 建议下一步。

写完修复后回到 `dfhis-oapi-magicapi-write` 补静态门，再交 `dfhis-oapi-publish` 发布并回读验证。
