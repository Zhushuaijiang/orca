# dfhis-data-change-sql — 五～六、历史复发整改与索引交付审计

## 五、复发记录与全量整改配方（2026-10-27）

同一天用户再次点名：DFHIS-32736 的「数据变更」里是 `begin … do $$ … raise exception` 大包裹；DFHIS-32587 / DFHIS-32171 / DFHIS-32724 也存在同类问题（32587、32171 甚至只写了「脚本名 + 见附件」）。按要求把**近 2 个月**（2026-08-27 起）云效需求与缺陷全量扫了一遍，共命中 68 条并逐条整改。结论：这不是个别写法问题，是交付习惯问题，必须按下面的配方自查/整改。

### 扫描配方（可复用）

1. `search_workitems(category="Req,Bug", spaceId="ef1714938822a5e4090b6229c7", spaceType="Project", updatedAfter=<2个月前>, includeDetails=True, perPage=200)` 翻页取全量（近 2 月 Req 963 + Bug 394 条）。
2. 逐条 `list_workitem_attachments` 取 `*.sql` 附件（并发 8）；解析 `customFieldValues` 里的「数据变更」。
3. 打三类标记：
   - `EMPTY_FIELD_HAS_SQL_ATTACHMENT`：字段空、脚本只在附件 → 内联附件正文。
   - `FIELD_POINTS_TO_ATTACHMENT`：字段只有「xxx.sql（附件 ID …）/见附件/变更见附件」→ 内联正文。
   - `WRAPPER_SYNTAX`：字段含 `begin;`/`commit;`/`do $$`/`raise exception`/`create function` → 去包裹。

### 改写配方

- `begin/commit` 整行删掉即可（脚本本身是一串独立语句）。
- **纯断言型 DO 块**（只 `select count` + `raise exception`）→ 删掉，改脚本末尾的只读 `select` 核对语句。
- **DML 型 DO 块**按固定映射改写：
  - `if not exists(...) then alter table … add column …` → `alter table … add column if not exists …`。
  - `if exists(...) then update … else insert …` → `insert … select … where not exists(...)` + 一条 `update`（不覆盖医院已维护的 `canshuzhi`）。
  - `raise exception '未找到菜单/模型'` 守卫 → 普通 `update … where <条件>`，更新 0 行不报错，末尾用 `select` 核对。
  - 依赖 `declare` 变量取 max+1 生成主键 → 用 `(select coalesce(max(...),0)+1 from …)::varchar` 标量子查询 + `not exists` 守卫。
- 多版本附件（同名不同大小/时间）：以 `gmtCreate` 最新者为准；字段里已点名「附件 ID」的，以字段点名的版本为准（那是被验证过的版本），不要擅自换成更新的未验证版本。
- 只从「统一交付包.zip」里拿到的脚本：下载 zip、`unzip -j '*/sql/*.sql'`，内联后再按同样规则去包裹。

### 结构与执行验证

本地临时 PostgreSQL 16 容器整文件跑两遍（幂等）；没有真实 DDL 时用「报错驱动补结构」：按 `relation/schema does not exist`、`column … does not exist` 自动补 schema/表/列后重跑，直到通过——首跑成功、二跑只剩 `already exists` NOTICE 即通过。空库首跑只需确认报错是 42P01/3F000（对象不存在）而不是 42601（语法错误）。

### 三类例外（只能报告，不能硬改）

1. **工作项类型没有「数据变更」字段**（如 DFHIS-32847 / DFHIS-31902 / DFHIS-32881）：`get_work_item` 的 `customFieldValues` 里根本没有该字段，写不进去，只能报告。
2. **数据库函数体交付**（DFHIS-31900 的 `fun_getkeyongkucunsl`、DFHIS-32394 的取号函数）：本质是 `create or replace function`，无法普通化为 DDL/DML，保持原样（仍须遵守规则 2.1 引号闭合与规则 5.3 `schema.function_name`，门禁传 `--allow-function`）并在评论说明。
3. **超过 16,000 字符**（DFHIS-31922 84K、DFHIS-31650 105K、DFHIS-31945 26K、DFHIS-32841 58K）：字段写 `存在脚本，脚本在附件`（或原因+摘要+附件名），附件本身仍须通过 `check_data_change.py --file`。

### 回写注意

- 只改「数据变更」字段：payload 里同时带上原样的「服务端变更/客户端变更」值，否则会被写成空；**不要**顺带传状态，`update_yunxiao_completion_fields.py` 的 `--status-name` 默认是「开发测试」，会把已经走到「待测试」的单子回退（2026-10-27 在 DFHIS-32736 上踩过，需用 `activities` 查回原状态并改回）。
- 批量写用独立脚本直接 `update_work_item`（只传三个 customField），比复用完成字段脚本更安全。
- 每条发一条规范化评论，说明「脚本已内联、无 begin/commit/do $$、附件作废、以字段为准」。

## 六、索引交付清单审计（只读盘点，2026-11-12 实证 & 2026-12-01 平台红线对齐）

**场景**：用户要「找出最近两个月加过索引的需求，列完整清单，千万不要出错」，或要判断已交付的 `create index` 有没有问题。这类任务只读，不写云效、不动数据库。

### 先立口径：三种"有索引"不是一回事

1. **交付过**：云效「数据变更」字段、`.sql` 附件、`.txt` 交付脚本里有 `create [unique] index`；
2. **生产执行过**：本审计无法从云效证明，报告里一律标"生产执行未核验"，不得写成"已加到生产库"；
3. **只是建议**：分析文档、评论、设计稿里的索引方案，尤其写了"下一迭代可选""本次不执行""评估后做"的，单列方案表，不计入主清单。

三个数（工作项数 / 索引定义数 / 生产物理索引数）分开报，禁止互相替代。

### 分类与排除（缺一项就会算错）

| 情况 | 处理 |
|---|---|
| `create [unique] index` | 主清单 |
| `alter table … add constraint` 的 PRIMARY KEY / UNIQUE / EXCLUDE，或 `create table` 内联约束 | 单列"约束补充"，不混入显式索引（主键不是性能索引） |
| 评论明确"撤销/作废"的索引附件 | 排除，并保留作废评论作证据 |
| 同工单多版本附件（同名不同大小/时间） | 当前交付版本进主清单，旧版本/差异定义进附录，不双计 |
| 同工单字段 + 附件 + 文档重复描述同一定义 | 按完整定义合并为一条，来源全部保留 |
| 无 schema 的设计稿与带 schema 的正式脚本 | 不因表名列名相同就合并或双计；标 `schema_explicit` |
| Doris `UNIQUE KEY (...)` 建表语法 | 是数据模型键，不是 PostgreSQL 索引，单列 |
| 描述里明确"不新增索引" | 显式排除，并在报告写明排除原因 |

### 解析必须用 PG AST，不要用行首正则

行首 `^CREATE` 会被 Markdown 前缀挡住；`using btree` 之后按正则取列会为空；`coalesce(a,'')`、`(a || b)` 这类带括号的表达式会被 `[^)]*` 截断（实证：某工单第一条索引漏计、某唯一索引表达式被截成半截）。正确做法：先剥离 `--` 注释与字符串字面量，再 `pglast.parse_sql`，从 `IndexStmt` 取 `idxname / relation(schemaname,relname) / indexParams / indexIncludingParams / whereClause / accessMethod / unique / concurrent / if_not_exists`，约束从 `CreateStmt`、`AlterTableStmt` 的 `Constraint.contype` 区分 PRIMARY/UNIQUE/EXCLUSION。

- 去重键：`(工作项id, kind, 表, 索引名, 列/表达式, include, 谓词, unique)`；`if not exists`、`concurrently` 不算定义差异，但每条证据都要保留这两个属性。
- 解析失败的语句单列 `parse_errors` 并逐条看，不得静默丢弃；`UNIQUE KEY` 类方言单独归类。
- 报告每条至少给：工单号、标题、类型、状态、负责人、表、索引名、完整列与 WHERE、来源（字段/附件名+附件ID/行号）、证据等级。
- 同目录早前草稿（旧数量、旧风险结论）必须在报告与目录入口显式标"作废/已被替代"，让新报告成为唯一入口；否则用户或下一个 agent 会把旧数字当结论（本次旧稿 46 项/183 条与"必失败/重复索引"结论均已作废）。

### 风险判断与平台拦截标准对齐

- **CloudHIS 平台硬拦截项（必改，见 [sql-release-developer-rules.md](sql-release-developer-rules.md)）**：
  - **规则 4.5（一级硬拦截 `CREATE_INDEX_PARTIAL`）**：任何带 `WHERE` 子句的部分索引在平台一律硬阻断（如 DFHIS-32770），审计命中必须直接标为平台硬拦截。
  - **规则 4.6（一级硬拦截）**：同一张表上只要**相同的键列及先后顺序组合**已存在任何索引（含主键、唯一索引、普通索引），且脚本未先 `DROP INDEX IF EXISTS schema.old_idx`，平台执行时直接硬阻断（如 DFHIS-30372）。
  - **规则 5.3（裸对象拦截）**：`ON <table>` 未带 `schema.` 前缀直接拦截。
  - **规则 5.4（千万级/10GB 大表风控）**：存量千万级大表未写 `CONCURRENTLY` 会触发大表锁风控或 `lock_timeout = 5s` 失败；新建空表则不受大表行数阈值影响。
  - **规则 6.1（同名异构防假跳过）**：库内已有同名索引但唯一性、方法、列顺序或方向不一致，平台不会静默跳过，直接判 `FAILED`。
- 审计未连实库核查 `pg_index` 与表体积的部分，仍须区分“静态已命中平台硬拦截（4.5/5.3/同批 4.6）”与“需连实库 `pg_index` 复核（跨历史存量 4.6/5.4/6.1）”，不把未连库推断写成既成事实。

### 时间口径

窗口按**工作项更新时间**（`gmtModified`）取，不等于索引是窗口内新增：附件上传时间要另查 activities，可能远早于窗口（实证：某工单因近期更新入窗，索引附件上传于 4 个月前），报告必须写明这一边界。

