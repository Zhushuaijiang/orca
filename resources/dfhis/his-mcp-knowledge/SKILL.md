---
name: his-mcp-knowledge
description: 通过 HIS MCP（192.168.1.10:9020，服务名 his-knowledge）给其他智能体用东昉 HIS 知识库。用于查表结构、标准事实卡、报表、Graphify 摘要和只读 SQL，也用于排查工具可见数与 allowlist 配置（knowledge-external 19 / knowledge 48 / 服务端全量 75；2026-12-08 view_dev v2 上线后实测为匿名 66 / 知识档 73 / 全量注册 100），以及写或评审取数视图、报表数据集 SQL 时的视图开发工具 view_dev_*（13 个，先 view_dev_rules 再 view_dev_lint_sql），以及给 Hermes 钉钉 Bot 开通 MCP 新增工具（控制面 probe_service → set_tool_enabled → publish_service → bot 绑定 → profile 白名单 → 网关重启；让 bot 用上新工具、mcp_bot_bindings、tool_allowlist、mcp-runtime-status.json、MAX_PACKAGE_TOOLS）；禁止把 df-knowledge 当文件系统外接，禁止默认走 dfhis_agent_chat。
---

# HIS MCP 知识外接

其他智能体只用 MCP，不要 clone `/opt/workspace/df-his/df-knowledge`，不要 SSH 扫仓库。

## 入口

- URL：`http://192.168.1.10:9020/mcp`（服务名 `his-knowledge`）
- 知识档凭证：服务器 `/root/.hermes/mcp-knowledge.env`（`HIS_MCP_TOKEN`，用户 `knowledge-external`）
- 请求头：`Authorization: Bearer <token>`，或 URL `?t=<token>`
- 先调 `get_knowledge_map`，再按需查具体工具

## 工具顺序

1. 表/字段/枚举：`list_schema_environments` 确认环境 → `query_live_table_schema(table_name, environment, schema, column_name)` 实时核验；`list_schema_tables` / `query_table_schema` / `search_schema_fields` 仅为快照定位
2. 业务口径：`search_knowledge_cards` / `list_business_cards` → `get_business_card`
3. 报表：`list_report_categories` / `search_reports`
4. 图谱摘要：`query_graphify` / `graphify_freshness`
5. 只读 SQL：`run_readonly_sql`（需要有效 token；有行数上限）
6. 仍不够再考虑 `dfhis_agent_chat`（需要 agent 档，慢，不当检索 API）

证据按声明范围区分：当前结构用目标环境实时元数据；写入行为用对应版本代码；预期变更用需求/SQL。冲突并列说明，快照和标准卡不能代替实时核验。一次只读一张表或一张卡。


## 实时结构与外部写入核验（2026-09-22）

来源：DFHIS-32300 关联的 Hermes 共享问答审计。旧答案把代码检索值称为“全部值”；profile 禁止连库、最多两次 MCP、快照未命中即判不存在，共同阻碍核验。

- `query_table_schema` 为本地 JSON 快照摘要，会省略宽表字段；调用成功不代表目标字段已核验。新增 `query_live_table_schema` 读取 pg_catalog、完整注释和约束，并返回实际库地址、库名、查询时点、只读状态。
- 新工具从服务器受保护配置读取环境映射，通过 `list_schema_environments` 发现；不得按“152”简称猜实际数据库 IP，也不得把固定连接的 `run_readonly_sql` 或旧 `dfhis_pg_live_schema` 当作目标环境。环境错配必须失败，不自动回退。
- 表字段/枚举是实时元数据路由；明确提到外部写入/df-sapi/动态入参时，先定向搜索并读取赋值代码，再核对实时 schema，两份证据齐备后回答。避免查完注释就询问“是否继续查代码”。
- 分开注释声明值、代码可写入值、已观察值。注释里“外部”不能证明来自 df-sapi；一段连续编号不能整体归因。需求 SQL 与库注释的同值异义需明示，不直接改注释掩盖冲突。
- 新工具属于 `AUTH_KNOWLEDGE_TOOLS`，需要有效知识档凭据；只改 SOUL、只加客户端 include 或只注册服务端工具均不够。验证每个 profile 的实际凭据、tools/list、tools/call，匿名应拒绝。
- 维护 SOUL 时检查 workspace AGENTS.md 是否仍含相反规则，同步 seed 和管理端新建/保存配置逻辑。已有 gateway 缓存 agent 和 MCP 清单，需要受控重载并通过新会话工具轨迹验收；提示词 lint PASS 不能替代真实问答测试。

## 档位（服务端全量 75，知识档可见 48）

`server_status` 的 `tool_count: 75` 是**服务端全量注册数**，不是知识档可见数。

知识档 token（`knowledge-external` / `mcp_know_CtZ`）的允许名单：

| 来源 | 数量 | 示例 |
|---|---|---|
| 基础工具（schema/标准卡/报表/SQL等） | 19 | `list_schema_tables`, `run_readonly_sql` |
| dfhis 逆向工具（`dfhis_*`，需加进 `KNOWLEDGE_TOOLS`） | 29 | `dfhis_search_dept`, `dfhis_recipe_main` |
| **合计** | **48** | |

### 加工具进知识档

在 `mcp_access.py` 的 `KNOWLEDGE_TOOLS` 列表末尾追加函数名（不含括号）。改完需重启 `his-mcp.service`。

```python
KNOWLEDGE_TOOLS = [
    ...
    "dfhis_search_dept",      # 加完需重启 9020
]
```

### 入口工具的动态性

`get_knowledge_map` 和 `server_status` 现在按 token 档位动态汇报：
- `server_status` 新增 `visible_tool_count` 字段 = 当前 token 实际可见数
- `get_knowledge_map` 只列出当前 token 能调的工具

查工具数和入口工具描述时直接调这两个工具，不要假定 `tool_count` 等于可见数。

### 排障：工具数不符 / "只有 N 个吗"

1. 调 `server_status`：`tool_count` = 服务端注册总量（75），`visible_tool_count` = 当前 token 实际可见数。
2. 调 `get_knowledge_map`，确认当前 token 真正能调的工具清单。
3. 对档位：`knowledge-external` 19 个基础工具；`knowledge` 48 个（19 + 29 个 `dfhis_*`）；完整档 75 个（含 agent 通道）。
4. 要暴露新工具：写入 `mcp_access.py` 的 `KNOWLEDGE_TOOLS`，重启 `his-mcp.service`，再回读 `visible_tool_count` 验证。

未写入 `KNOWLEDGE_TOOLS` 的工具服务端仍注册，但对客户端不暴露——这是"数量对不上"的唯一常见根因。

### `run_readonly_sql` 的关键字文本扫描（2026-11-15 实证）

- 工具对 **SQL 文本做关键字扫描**，不是语义分析：任何位置出现 `UPDATE`/`INSERT`/`DELETE` 字样都会被拒，**包括字符串参数**——`has_table_privilege(..., 'INSERT')` 也会返回 `{"error": "SQL 包含禁止的关键字：INSERT"}`，该次调用根本没有执行。
- **错误做法**：把被拒当成权限、网络或 token 问题，换环境、重试或改用别的连接反复试同一条 SQL。
- **正确做法**：查表权限改读 ACL——`select relacl from pg_class where oid = 'schema.table'::regclass`，或用 `aclexplode(relacl)` 展开（`r`=SELECT、`a`=INSERT、`w`=UPDATE、`d`=DELETE）；确实要用 `has_table_privilege` 时只传 `'SELECT'`。注释、别名、字符串常量里同样不要出现写关键字。
- 判据：报错文案是「SQL 包含禁止的关键字：X」⇒ 文本扫描拦截；不是数据库权限失败，也不是环境连错。

### `dfhis_list_endpoints` / `dfhis_table_info` 入参类型缺陷（2026-11-16 实证）

- 工具 schema 把 `limit`（默认 500）和 `only_server`（默认 false）声明成 `string`，服务端却按整数比较；调用即报 `Error executing tool dfhis_list_endpoints: '>=' not supported between instances of 'int' and 'str'`，本次多次复现。
- `dfhis_table_info` 同款缺陷：`limit` 声明为 `string`（默认 20 是 int），传 `"80"` 或省略都报同一 `'>=' not supported between instances of 'int' and 'str'`，2026-11-16 两次复现。查表结构别卡在这里：改用 `run_readonly_sql` 查 `information_schema.columns`（按 `table_schema`/`table_name` 过滤），或 `query_live_table_schema` / `dfhis_pg_live_schema`。
- 这是工具自身入参缺陷，不是 token/网络问题，也**不能证明目标 OAPI 路由不存在**；不要据此回答“没有这个接口”。
- 需要路由清单时改用源码 `rg`（`@RequestMapping`、方法名）、`oapi_search_documents` 或接口文档；修复前不要把该工具结果当唯一证据。

## 视图开发工具 `view_dev_*` v2（2026-12-08 上线）

场景：写或评审 CloudHIS 取数视图、报表数据集 SQL 时，先查规范与同款参考视图，再过 lint；不要凭记忆写。

- **13 个工具**（匿名档即可见，已登记在 `get_knowledge_map` 的 `view_dev` 分组）：`view_dev_rules`（规范）、`view_dev_contract`（顶层契约 v2）、`view_dev_lint_sql`（SQL 门禁）、`view_dev_search_templates` / `view_dev_get_template`（参考视图模板）、`view_dev_search_dictionary` / `view_dev_get_dataset_spec`（数据集字典）、`view_dev_list_vendors` / `view_dev_collection_script` / `view_dev_analyses` / `view_dev_domain_guide` / `view_dev_review_checklist` / `view_dev_pitfalls`（厂商目录、采集脚本、分析、领域指引、评审清单、踩坑 P01~P18）。顺序：`view_dev_rules` → `view_dev_search_templates` → 写 SQL → `view_dev_lint_sql` → `view_dev_review_checklist`。
- **契约 v2**＝语义 + CloudHIS SQL 发布规范 + 性能三合一门禁，已与 `sql-release-developer-rules.md`（规则 1.1~6.4）对齐，旧 v1 与规则 2.3 关于 `WITH` 的口径冲突已消除（参考库 269 个金标准视图均无 `WITH`；细则以 `view_dev_rules` 实际返回为准）。数据变更 SQL 的硬门禁仍是 `dfhis-data-change-sql` 的 `check_data_change.py`，`view_dev_lint_sql` 是取数视图/数据集侧的补充校验，两者不互相替代。
- **服务器布局（`192.168.1.10`）**：知识库 `/opt/view-dev-mcp/data/view_dev_kb.sqlite`（54 Schema / 4,345 表 / 150,610 列 / 396 条高频 JOIN 边，含多院参考视图库）；规则与契约 `/opt/view-dev-mcp/lib/`；工具源码 `/root/mcp-servers/view-dev/view_dev_tools.py`；服务 `his-mcp.service`，解释器用 `/opt/workspace/github/hermes-agent-main/venv311/bin/python3`（Python 3.11：f-string 表达式里不能带反斜杠）。
- **新增工具族的坑**——错误做法：只注册工具、不改 `get_knowledge_map`。正确做法：新工具族必须在 `his_mcp_server.py` 的 `get_knowledge_map` 分组表（`groups`，锚点为 `"status"` 那一行）里登记，否则 `tools/list` 可见但地图不列出，按「先调地图再查工具」规则工作的智能体永远发现不了（本次上线末段就是靠补 `view_dev` 分组收口）。改完 `systemctl restart his-mcp.service`，再从本机跨网段探测回读 `view_dev_count`。
- **档位边界**：`view_dev_*` 不在 `chat` 档，被拒属预期；Hermes 钉钉 Bot 的 49 个 profile 都是显式 `tools.include`，只有 `bot2` 含旧 5 个工具——注册≠Bot 可用，要让 Bot 用新工具须走下面「让 Hermes 钉钉 Bot 用上新增工具」的控制面发布＋绑定＋profile 白名单（只改 profile 不够）。已连接的 IDE/客户端须重连 MCP 才能看到新工具 schema。
- **回滚**：`/opt/backups/view-dev-mcp-20261208.tar.gz` 及三份 `*.bak-view-dev-20261208`（`view_dev_tools.py`、`mcp_access.py`、`his_mcp_server.py`）。
- **证据边界**：档位数与 25/25 端到端结果取自 2026-12-08 升级会话的收口汇报与末段回执，未另行回读服务器复核，以 `server_status` / `get_knowledge_map` 实时返回为准。本地归档插件 `HIS-VIEW/plugins/dfhis-view-copilot` 仍有 19 个错表名与品牌错字未修。

### 让 Hermes 钉钉 Bot 用上新增工具（2026-12-08 bot2 实证）

场景：服务端已注册新工具（本次 `view_dev_*` 5 → 13），要让指定 Bot 立刻用上、其余 Bot 不受影响。Bot 能不能用由两层决定：**控制面**（`192.168.1.10` 的 `hermes-bot-manager.service`，模块 `/opt/workspace/github/hermes-agent-260623/bot_manager/mcp_service_admin.py`，状态在 PG 表 `mcp_service_versions` / `mcp_bot_bindings` / `mcp_admin_actions`）和该 Bot profile 的 `config.yaml` 白名单。

- **错误做法**：以为「服务端注册 + `KNOWLEDGE_TOOLS` 可见」就等于 Bot 可用；或只改 `/root/.hermes/profiles/<bot>/config.yaml` 的 `tools.include` 而不动控制面——两边不一致，管理端后续保存／发布会按控制面记录回写（收口原话「避免后续被管理端覆盖」）。
- **正确顺序**（先控制面，后 profile，再重载，最后回读）：
  1. `probe_service("his-knowledge")` 重新探测 `http://127.0.0.1:9020/mcp`，把新注册工具纳入控制面（本次探到 66 个，`last_probe_status='ready'`）。
  2. `set_tool_enabled`：保留原有启用项，只启用新增工具（本次该 Bot 启用数 23 → 31）。
  3. `publish_service("his-knowledge")` 发布新的不可变版本（本次 `v1.0.6`）。
  4. 只把目标 Bot 的 `mcp_bot_bindings` 升到新版本（其余 Bot 的绑定不动），再给该 Bot 的 `config.yaml` **增量**追加白名单行，并同步它引用这些工具的技能文档；改前留 `.bak-view-dev-<日期>` 备份。
  5. 标准 systemd 重启该 Bot 的网关 `hermes-gateway-<bot>.service`，不动其他 Bot。
  6. 回读：`hermes -p <bot> mcp list` 显示 `N selected ✓ enabled`；`hermes -p <bot> mcp test his-knowledge` 发现网关全量工具且新工具描述为最新版；PG `mcp_admin_actions` 有 `mcp.tool.status_changed`、`mcp.service.published`、`mcp.service.binding_changed` 审计记录。
- **运行态是懒刷新**：`cache/mcp-runtime-status.json` 要等该 Bot 的**第一条新对话**加载 MCP 时才刷新，历史会话的工具列表不会热变更——验收要在钉钉发新对话，不能只看 `mcp list`。
- **给其他 Bot 开通**：版本已在控制面，在 `/admin/mcp-services?server_id=his-knowledge` 给目标 Bot 勾选新增工具并重启该 Bot 即可，不必再发布版本。
- **`MAX_PACKAGE_TOOLS = 64` 不是阻碍**：它只限制上传的能力包 zip（`mcp_service_admin.py` 的导入校验），不限制服务探测／发布的工具数。
- **本机 IDE / CLI 客户端**：`~/.gemini/settings.json`、`~/.claude.json`、`~/.codex/config.toml` 里的 `his` MCP 配置没有 `tools.include` / `exclude` 过滤，重连或新开会话即可看到全部工具（Antigravity 的工具缓存在 `~/.gemini/antigravity/mcp/his/`）；重连后仍不见再查客户端过滤。
- **证据边界**：流程与数字取自 2026-12-08 升级会话（Antigravity `b1c9f8e7`）的收口汇报，未另行回读服务器复核；钉钉新对话里 `bot2` 实际看到 13 个 `view_dev_*` 属待现场确认项。

## 禁止

- 把知识库做成网盘、NFS 或每人一份 git clone
- 用 `dfhis_agent_chat` 当字段/表名查询（且它默认不在知识档，需单独加 `KNOWLEDGE_TOOLS`）
- 把 MCP token 写进技能、提交或聊天
- 用 `server_status.tool_count` 判断当前 token 能调几个工具，应用 `visible_tool_count`
- **把 `his-knowledge`（192.168.1.10:9020/mcp）原样放进 qc-ai 或医院离线包**

## 医院离线部署：禁止原样下发

`his-knowledge` 是**公司内网给开发/逆向智能体用的知识运行时**，不是医院临床智能体的执行面。当前可见档约 49 个工具，背后挂着活依赖：公司库 schema、只读 SQL、Nacos、SkyWalking、OAPI、逆向文档、`dfhis_agent_chat`。医院离线环境到不了 `192.168.1.10`，这些工具全部失效。

**正确做法**：
- 离线发布要发的是「已审核、已指纹、可脱离公司内网的知识快照」，不是这台活服务
- 用 `meta-model` 源码目录编译知识包（脱敏本机路径/内网IP，按 HIS 版本签名），医院只跑签名快照
- `meta-model` 本身是 in-progress 逆向工作台（~1.5GB / 640 文件，含大量 `partial`/`broken` FUNC），不能整目录进医院，必须蒸馏裁剪后才能作为权威知识交付

## meta-model 蒸馏包落地（2026-09-19）

`meta-model` 源码（~1.5GB / 640 文件，in-progress 逆向工作台）不是直接发给医院的东西。正确做法：

1. 从 `reviewed-functions.jsonl` 编译**知识包**（脱敏本机路径/内网IP/JWT，按 HIS 版本签名）
2. 产物约 2.7MB 压缩包，写入 `knowledge-packs/his-meta-model/v1.0.0/`
3. 医院只跑签名快照，不跑工作台

**蒸馏后覆盖 31,147 条 FUNC**，按 HIS 域归桶：

| 域 | 能力条数 | 含义 |
|---|---|---|
| 门诊医生站 | 1,427 | 病历、诊断、开立、就诊 |
| 住院医生站 | 1,676 | 医嘱、文书、出院核查 |
| 病区护士站 | 1,324 | 护理、床位牌、执行 |
| 药库药房 | 4,210 | 药品/库存 |
| 费用结算 | 3,207 | 收费/结算（写操默认拦） |
| 检验检查 | 3,049 | 申请单、报告 |
| 医保 | 3,362 | 对码/上传（提交默认拦） |
| 入院出区床位 | 125 | ADT |

**his-knowledge 托管服务工具来自知识包**，不是公司内网 9020。

## 角色能力清单（2026-09-19）

三家医院 × 8 个角色，共 **1246 条 API**，文件在 `requirements/his-three-hospital-role-apis.md`。每条 API 先有痛点、再有 AI 能力名，同一件事只有一个 FUNC 身份。结算/退费/发药/医保提交/取号写进表但标 `blocked`。

| 角色 | 条数 | 覆盖 |
|---|---|---|
| 门诊医生 | 194 | 队列接诊、病历、诊断、开药/组套、检验检查 |
| 住院医生 | 177 | 床位文书、医嘱、报告、会诊、出院拦阻 |
| 病区护士 | 181 | 床位牌、执行、体征、护理、日清单 |
| 医技（检验/检查） | 153 | 待检、标本、报告、危急值 |
| 收费挂号 | 137 | 号源、划价、发票、医保失败、日结 |
| 药房药师 | 141 | 待发、审方、过敏皮试、退药、库存 |
| 入院处 | 108 | 住院证、登记、空床押金、出院预结算 |
| 基层村医 | 155 | 基药、简易病历、断网草稿、一键上转 |

## MCP 发布与下发是同一动作（2026-09-19 新知）

**发布动作本身完成下发，平台没有独立的「下发」按钮。**

用户曾在 LINE 3711 截图提问"页面上是如何下发的？没看到下发操作的地方"——这是因为平台上没有独立的下发入口。下发是「发布 MCP 插件」的一部分：

1. 选中左侧插件
2. 打开 **发布** Tab
3. 填版本号 / 业务域 / 说明
4. 点右下角蓝色 **「发布 MCP 插件」**

控制面同时做两件事：打一个不可变版本，并推到已登记的医院节点。成功后左侧出现绿色 **「下发：成功」**，点该标签可见回执明细。

动态配置里改了工具开关后，启停**必须重新发布**才会下发到节点，不是改完立即生效。

## 相关技能

- `dfhis-mcp-knowledge-allowlist` — 旧名兼容入口；allowlist 内容已并入本技能
- `dfhis-company-environment` — 环境信息（9020 端口归属）
- `his-agent-platform-architecture` — 平台控制面与节点架构
