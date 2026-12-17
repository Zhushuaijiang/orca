---
name: his-mcp-knowledge
description: 通过 HIS MCP（192.168.1.10:9020，服务名 his-knowledge）给其他智能体用东昉 HIS 知识库。用于查表结构、标准事实卡、报表、Graphify 摘要和只读 SQL，也用于排查工具可见数与 allowlist 配置（knowledge-external 19 / knowledge 48 / 服务端全量 75）；禁止把 df-knowledge 当文件系统外接，禁止默认走 dfhis_agent_chat。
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
