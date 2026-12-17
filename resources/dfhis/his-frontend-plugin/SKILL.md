---
name: his-frontend-plugin
description: 已并入 `his-plugin-dev`（锚点插件 + 9059 MagicAPI 双端一体化入口，配套本机 stdio MCP）；新任务请加载该技能。本技能仅在未安装 his-plugin-dev MCP 时作存量前端脚手架向后兼容入口：5 种原型（校验拦截/数据上送/链接调阅/规则提醒/扩展按钮）选型、node 脚手架与本地模拟器、平台在线编辑器格式与注册清单。触发词：performAction、gy_chajian、插件管理平台、第三方对接插件、开单校验、数据上送、调阅弹窗、扩展按钮。
agent_created: true
---

# HIS 前端插件开发（通用）

> **已并入 `his-plugin-dev`**（合并目标：[`his-plugin-dev`](../his-plugin-dev/SKILL.md)，配套本机 stdio MCP `his-plugin-dev`）。2026-12-15 技能库整理：两者同属 HIS 锚点插件前端开发、触发词重叠，锚点插件与 9059 MagicAPI 双端全流程开发、44 成员 `node:vm` 沙箱调试、增量发布回读与安全回滚以 `his-plugin-dev` 为唯一入口；本技能独有的 5 原型选型表、node 脚手架与本地模拟器、平台在线编辑器格式与注册清单、failOpen 等硬性规则已在 `his-plugin-dev`「参考文档」留指针。本文件保留为未安装 his-plugin-dev MCP 时的存量前端脚手架向后兼容入口，不再作为新任务的默认入口。

## 概述

把"某个业务节点要做某件事"变成一个能在锚点插件平台注册上线的前端插件：`performAction(inputParams)` 入口 + `{result, errorMsg, status}` 返回契约 + 本地模拟器验证 + 平台注册清单 + 回滚预案。单文件交付（`main.js`），产物为**平台在线编辑器格式**（DfApp.plugin 解构 + conFig + 顶层 performAction，平台自动调用），可直接整段贴进编辑区。在线编辑器的详细用法见 `references/online-editor.md`。

## 原型选型（先做这一步）

| 需求 | 原型 | 拦截 |
|---|---|---|
| 提交前校验，有问题不让走 | validate | 能（interruptType=0） |
| 提交后把数据发给第三方 | sync | 永不 |
| 打开第三方页面/报告/知识库 | link | 永不 |
| 按规则提醒（本地规则或远端规则） | reminder | 可选（mode=block） |
| 页面上挂按钮/右键功能 | extend-button | 永不 |

对照 `references/anchor-catalog.md` 选锚点；需求不在五类里时，用 validate 或 link 的骨架改造（骨架自带内置方法降级与契约返回）。

## 工作流

### 第 0 步：核实平台契约
读 `references/platform-contract.md`。任何版本疑问以运行时源码为准（见 playbook 第 3 节）。

### 第 1 步：MCP 取证（有 MCP 时必做，禁凭记忆；无 MCP 时让用户提供接口文档与锚点说明）
按 `references/mcp-playbook.md`：
1. `run_readonly_sql` 查目标锚点的 `maodianms` 入参说明 → 定取值路径
2. 查 `gy_chajian_file` 里已部署插件的写法（抄内置方法用法）
3. 需要医嘱/科室字典时查分布

### 第 2 步：脚手架
```bash
node <skill>/scripts/create_plugin.mjs --archetype <原型> --name "<名称>" \
  --anchor <锚点代码> --api <第三方地址> --path <接口路径> --out <输出目录>
```
产出 `main.js + manifest.json + config.json + README.md`（含平台表单填写值、上传说明、联调清单、调用例子）。

### 第 3 步：按接口文档改映射
两处可选其一：① 改 `main.js`：`CFG` 默认值（地址/返回码路径/拦截路径）+ `buildPayload()` 里 `/* >>> EDIT 上送报文开始 */` 与 `/* <<< EDIT 上送报文结束 */` 之间的字段映射（**只改这段，别动前后的取值与必传键**）；② 把业务配置写进 `config.json` 并整段粘到平台「插件配置」格，运行时由 `conFig` 覆盖 CFG 默认值（**推荐：现场改地址不用动代码**）。每个字段对齐文档原文；文档内部矛盾（拼写/类型）记录并让用户与厂商确认，不得静默择一。

### 第 4 步：本地模拟器（必须全绿再上平台）
```bash
node <skill>/scripts/simulate.mjs <插件目录> --fixture menzhen --scenario ok
node <skill>/scripts/simulate.mjs <插件目录> --fixture menzhen --scenario block   # 需拦截时
node <skill>/scripts/simulate.mjs <插件目录> --fixture menzhen --scenario down    # 故障放行
```
夹具：menzhen（生产真实 recordSet 形态）/ menzhenLegacy（旧 menZhenBl 形态）/ zhuyuan / login / dict，也可 `--input <JSON>` 直接给入参、`--respond <JSON>` 自定义第三方返回、`--verbose` 看完整报文。模拟器接管 request/fetch、注入全部内置方法、校验返回契约、打印调用轨迹和可复制的调用例子。带红项禁止进平台。

### 第 5 步：平台注册
按生成的 README 表格在贵院「插件开发 → 新增插件」页填写（各院环境地址不同，别照抄本文档里的任何 IP）（关键：插件配置 `interruptType` 取值决定能否真拦截）；上传 main.js（平台限制：只能上传 JS 文件，不超过 10 个）；状态选「测试中」，用锚点行「调试」按钮打印真实 inputParams 核对取值路径。

### 第 6 步：联调与收尾
- 真实第三方联调一次，索要对方日志截图作为第三方证据
- 停机演练：第三方挂掉时业务不被阻断（failOpen 生效）
- 回滚 = 插件状态改「停用」；排查查 `gy_chajianjl`

## 硬性规则

- 内置方法（request/message/openDialog/logInfo/getUserInfo/pluginUtils）一律 `typeof` 探测 + 降级，缺哪个都能跑
- 必传业务键（visitId/patientId）取不到 → 跳过并留日志，不报错不造假数据
- sync 原型永不返回 error；validate 默认 failOpen=true，第三方故障绝不阻断 HIS 业务
- 单文件原则：逻辑全放 main.js；确需拆分再用平台多文件（≤10 个 JS），共享代码挂 `window.HIS_PLUGIN_UTILS`（模板见 `assets/archetypes/helpers.js`）
- 文档/截图与实查冲突时，以 MCP 实查和运行时源码为准，并在交付说明里写明证据链
- 改完映射必须重跑模拟器并 `--verbose` 核对上送报文 body 的字段名与文档一致（改不动/改错的兜底信号：请求次数为 0 或报文字段仍是模板默认值）
