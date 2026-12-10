---
name: qc-ai-df-his-mcp-contract-gate
description: qc-ai 仓 df-his-mcp（qc199-df-his-mcp，Python FastAPI）的工具目录 catalog 与 domain 宏对照 HIS Java 后端契约的静态门禁。用于修改 df-his-mcp 的 catalog/domains/*-active.yaml、app/domains 宏或 matcher/dispatcher 参数绑定后的交付前校验，或排查工具调用报「[字段]不可为空」、幽灵字段、REST_POST_MIXED、日期类型不符、pytest 全绿但契约仍报错。触发词：df-his-mcp、his_contract、契约门禁、契约漂移、contract drift、不可为空、DF_HIS_BACKEND_ROOT、ghost field、REST_POST_MIXED、domain macro、catalog yaml、MCP 目录字段。
---

# df-his-mcp 契约门禁（catalog / 域宏 ↔ HIS Java 后端）

## 场景

改完 df-his-mcp 的工具目录（`df-his-mcp/catalog/domains/*-active.yaml`，约 2,018 个 API）、Python 域宏（`df-his-mcp/app/domains/*.py`）或 matcher/dispatcher 的参数绑定，准备提交或发布。

## 错误做法

- 只凭 pytest 全绿就认为契约无漂移。`tests/test_his_backend_contract_gate.py` 里对照真实后端的那条用例，在找不到 HIS Java 源码时直接 `pytest.skip`，全绿可能只是被跳过。
- 手写宏参数或目录字段后不对照 Java Controller 的 `@RequestParam` / `@RequestBody`。提交 `5c05506b` 一次修掉 146 处契约缺陷：必填字段缺失（报「[字段]不可为空」）、`REST_POST_MIXED` 转换、必填 DTO 字段、幽灵字段、日期类型。

## 正确做法

- 交付前显式跑 CLI：在 `df-his-mcp/` 下执行 `python3 -m tools.his_contract`，可加 `--backend PATH`、`--json`。退出码：0 无发现，1 有发现，2 找不到后端源码。
- 后端源码位置的优先级：`--backend` > 环境变量 `DF_HIS_BACKEND_ROOT` > `<df-his-mcp>/../backend`。源码不在本机时 pytest 会跳过、CLI 退 2，这时要如实报「门禁未执行」，不能报通过。
- 门禁是纯静态扫描（括号配平解析 Java 源码，不需要 JVM），覆盖三项：`check_catalog`（目录对照 Controller / 请求 DTO / GraphQL schema）、`check_domains`（域宏）、`domain_call_coverage`（防盲区：域调用总数 ≥80，且参数字典无法静态解析的 ≤3）。
- 日期时间字段的目录类型按 `checks.java_type_to_catalog` 落 `date` 或 `datetime`；`@RequestBody` 与 `@RequestParam` 混用的接口逐个核对转换。

## 证据等级与边界

- 来源：提交 `5c05506b`（`fix(df-his-mcp): align tool params with HIS Java backend contracts and add contract gate`，2026-11-29 推送 gitlab/master，工位 `qc-ai-mcp-contract-20261129`）的提交正文。
- 直读核实的部分：CLI 用法、退出码、跳过条件、覆盖断言，来自主工作区 `df-his-mcp/tools/his_contract/{__main__,checks,java_index}.py` 与 `df-his-mcp/tests/test_his_backend_contract_gate.py`。
- 未核：`default_backend_root()` 函数体，本机 `backend` 目录是否真实存在；评审轮没有实际运行门禁和 pytest。「146 处」及五类缺陷清单取自提交正文，未逐条复核。
- 关联：`qc-ai-199-preprod`（df-his-mcp 接入与防坑的既有口径）。该技能 2026-11-30 起不在 `~/.agents/skills`，位置待核；团队技能池路由未做。
