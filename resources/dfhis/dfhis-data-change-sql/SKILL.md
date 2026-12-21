---
name: dfhis-data-change-sql
description: 编写、评审或回写 DFHIS/HIS/医共体需求的「数据变更」SQL 及发布脚本时必须强制使用；覆盖 CloudHIS 智能运维管理平台 PostgreSQL 数据库变更拦截规范（references/sql-release-developer-rules.md 规则 1.1~6.4 与 DFHIS 主数据 ID 硬门禁规则 7.1：版本号__序号__schema名.sql 命名、禁空白/非 UTF-8、闭合引号与半角分号、严禁 WITH CTE、严禁非 PG 方言、一列一条单句 ALTER、严禁嵌套/孤立事务与 SAVEPOINT、严禁 DROP DATABASE/SCHEMA/OWNED、严禁无条件/恒真 DELETE 与 UPDATE、严禁 WHERE 部分索引、严禁同列序重复建索引、所有对象含子查询统一显式带 schema.object 禁裸对象、大表 CONCURRENTLY/NOT VALID 防锁表、显式命名约束、严禁 DROP VIEW CASCADE、视图 DROP VIEW IF EXISTS 与 CREATE VIEW 紧邻成对、同批次禁同列重复改类型、主数据菜单/组件/功能及强关联消费表 ID 强制 ≤20 位纯数字严禁 MD5/UUID/超长非数字）、云效数据变更字段内联规范与强制门禁脚本（check_data_change.py，任何含数据变更的需求在提交/发布/回写云效前必须退出码 0，且静态门禁通过不等同于运行期 PostgreSQL 执行验证）。也用于索引清单审计、CHECK 约束扩容、跨 schema DDL、种子落库对账及多库发布包整合。
---

# DFHIS 数据变更 SQL 与平台发布拦截规范

来源：
1. **CloudHIS 智能运维管理平台硬门禁规范（2026-12-01 强制纳入；2026-12-21 追加规则 7.1）**：所有 HIS/DFHIS 相关需求凡涉及数据库变更（库表/字段/索引/约束/视图 DDL，或参数 `gy_canshu`、字典 `gy_daima`、菜单、组件、规则等种子与数据修复 DML），**每个需求都必须强制通过 [《PostgreSQL 数据库变更 SQL 编写与平台拦截规范（研发参照版）》](references/sql-release-developer-rules.md)（平台规则 1.1 ~ 6.4 共 25 条 + DFHIS 主数据 ID 硬门禁规则 7.1）及门禁脚本 `scripts/check_data_change.py`（退出码必须为 0）**。2026-11-26 线上《SQL规则不通过清单》实证：大量工单在发版阶段命中平台硬拦截（高频集中在 **5.3 裸对象缺 `schema.` 前缀** 如 `gy_canshu` / `yb_*`、**4.5 带 `WHERE` 部分索引**、**4.6 同列序重复建索引与粘贴重复段**、**6.3.3 同列重复改两次类型**、**6.4 `DROP VIEW` 缺 `IF EXISTS` 或未与同视图 `CREATE VIEW` 紧邻成对**）；2026-12-21 `DFHIS-33695` 实证：初始化脚本用 32 位 `md5(...)` 写入 `df_zhushuju.gy_caidan.caidanid`（`varchar(50)`），击穿下游 5 张 `varchar(20)` 强关联表（`gy_zujian`/`gy_zujianqx`/`gy_caidangjl`/`gy_shujuqx.gongnengid`/`df_cdss.gy_yonghuxwrz`），现已纳入规则 7.1 静态硬拦截。
2. **云效字段内联与去复杂包裹规范（2026-10-22 / 2026-10-27 用户明确要求）**——「SQL 变更不要写这么复杂，正常的 DDL/DML 语句就行了，不要一个 begin/commit 里套很多个 SQL、SQL 里套存储过程套函数，就是很普通的 update 的语句，包裹的看不懂」；「云效里的数据变更最好不要放附件，直接放数据变更字段里」（DFHIS-31833 / 32047 / 31946 / 32300 / 32270 / 32099 / 32736 / 32724 / 32587 / 32171，近 2 个月扫描 1357 条整改 68 条，配方见第五节）。

## 一、硬性规则

> 2026-12-09 老板硬规则：改**每个云效需求**凡涉及 SQL/数据变更，**必先在线读取** `http://192.168.1.10:18100/s/iYe53rCGTZgzFFY?dir=/&editing=false&openfile=true`（程序直下原件 `http://192.168.1.10:18100/s/iYe53rCGTZgzFFY/download`）核对最新规则原文；分享短链不可达时优先通过 `nextcloud-kb` 核对正本 `/东昉数智/05_研发与数据资产/01_产品研发文档/SQL规则/sql-release-developer-rules.md`，再不可达时回退本地镜像 `references/sql-release-developer-rules.md`，并在交付说明中如实注明 HTTP 状态与回退来源。无数据变更的需求不涉及，有数据变更的需求必须在云效回写前强制跑通 `scripts/check_data_change.py`（`--file` 与 `--work-item` 双门禁退出码必须为 0）。**边界红线：静态门禁通过不能等同于运行期 PostgreSQL 执行验证**（仍须结合真实 PG 实跑核验列宽/约束/幂等/占位符行为）。发布包文件名另按规则 1.1 `版本号__序号__schema名.sql`。（平台 1.1~6.4 + 主数据 ID 7.1 + 云效交付双门禁）

完整正反例见 [references/sql-release-developer-rules.md](references/sql-release-developer-rules.md)，核心红线如下（任一违反均被 `check_data_change.py` 与运维平台直接拦截）：

1. **所有对象统一显式带 `schema.object` 前缀（规则 5.3，线上最高频硬拦截）**：表、视图、物化视图、`CREATE INDEX ... ON schema.table`、`DROP INDEX IF EXISTS schema.idx`、序列、函数、类型、`COMMENT ON COLUMN schema.table.col`、`REFERENCES schema.table`、`GRANT/REVOKE`、`ANALYZE`，以及 **`SELECT` / `INSERT ... SELECT` / `WHERE NOT EXISTS (SELECT 1 FROM schema.table)` / `UPDATE ... FROM` / `JOIN` 子查询内的所有对象**一律显式写 `schema.`（如 `df_zhushuju.gy_canshu`、系统目录写 `pg_catalog.pg_attribute`），**绝对禁止裸写表名/视图名**（注意 PostgreSQL 语法中仅 `CREATE INDEX <索引名> ON <schema>.<表名>` 的新建索引名本身不带 schema）。
2. **只写平铺的普通 PostgreSQL DDL/DML，严禁 `WITH` CTE 与复杂包裹（规则 2.3、2.4、3.1~3.5）**：
   - 允许：`alter table` / `create [unique] index` / `drop index if exists` / `create [or replace] view` / `drop view if exists` / `comment on` / `insert` / `update` / `delete` / 只读 `select`（校验）。
   - **绝对禁止 `WITH` 语句（规则 2.3）**：包括 `WITH ... SELECT/INSERT/UPDATE/DELETE` 及 `WITH RECURSIVE`（含文末校验查询），一律改写为标准 `FROM (...)` 子查询或 `EXISTS`。
   - **禁止事务与过程包裹（规则 3.1~3.5 & DFHIS 规范）**：禁止手写 `BEGIN / START TRANSACTION / COMMIT / ROLLBACK`（含嵌套事务、未闭合事务、孤立 `COMMIT`）、`SAVEPOINT`、`AND CHAIN`、`PREPARE TRANSACTION`、事务内 `CREATE INDEX CONCURRENTLY`，禁止 `do $$ ... $$` 匿名块、`raise exception`、`create function/procedure/trigger`、动态 `execute`。
   - **禁止非 PG 方言（规则 2.4）**：禁止 `MODIFY`、`CHANGE`、`ADD (col1 ..., col2 ...)`、反引号、Markdown ```` ``` ```` 围栏、`varchar2`、`number(...)`、`sysdate`、`from dual`、`nvl/ifnull/decode`；**禁止在 `ALTER COLUMN ... TYPE` 同句混写 `NOT NULL` 或 `DEFAULT`**（须分句拆写）。
3. **语法闭合与“一列一条、一事一条”（规则 2.1、2.2、2.5、2.6）**：
   - 单引号、双引号、`$$`、`/* ... */` 严格闭合；每条语句必须以**英文半角分号 `;`** 结尾（禁中文 `；`、禁空语句 `;;`、禁漏分号粘连、禁 `ADD COLUMN` 漏写类型）。
   - **单表多字段 `ALTER` 必须拆分（规则 2.5）**：严禁在单条 `ALTER TABLE` 中用逗号合并新增/修改多列或混写多个动作，严格做到一列一条语句、一事一条语句。
   - 禁止 `SET ... FROM CURRENT` 及事务外 `SET LOCAL` / `SET TRANSACTION`（规则 2.6）。
4. **平台一级红线与高危变更禁令（规则 4.1~4.6、5.1~5.4）**：
   - **严禁危险销毁与系统指令（4.1~4.3）**：严禁 `DROP DATABASE / SCHEMA / OWNED`、`ALTER SYSTEM`、`COPY ... PROGRAM`、`REINDEX DATABASE`、`VACUUM FULL`。
   - **严禁无条件/恒真/弱条件删改（4.4、5.2）**：`DELETE` 与 `UPDATE` 必须带真实业务 `WHERE` 条件；严禁无 `WHERE`、`WHERE 1=1` / `WHERE true` 恒真条件，以及仅 `WHERE id IS NOT NULL` 的全表弱条件更新。
   - **严禁带 `WHERE` 子句的部分索引（规则 4.5 硬拦截 `CREATE_INDEX_PARTIAL`）**：普通索引与唯一索引均严禁带 `WHERE` 条件，须改为标准单列或复合索引。
   - **严禁同表同字段及顺序组合重复建索引与粘贴重复段（规则 4.6 硬拦截）**：建索引前须核对目标表 `pg_index`，只要相同键列及先后顺序已存在任何索引（主键/唯一/普通）即拦截；同文件严禁粘贴重复变更段。
   - **删表/清空管控（规则 5.1）**：禁止删或 `TRUNCATE` 正式业务表，严禁带 `CASCADE`；清理临时表须带 `IF EXISTS` 且表名符合 `tmp_*`/`temp_*`/`bak_*`/`backup_*`/`*_tmp`/`*_bak`。
   - **千万级/10GB 大表防锁表（规则 5.4）**：严禁 `ADD COLUMN` 使用 `VOLATILE` 函数默认值（如 `gen_random_uuid()`、`random()`、`clock_timestamp()`）；核心大表（如 `zy_feiyong1/2`、`mz_feiyong1/2`、`zy_yizhu`、`yz_bingrenyz*` 等）建索引使用 `CREATE INDEX CONCURRENTLY`，加 `CHECK` 约束使用 `NOT VALID` + `VALIDATE CONSTRAINT` 两步法。
5. **幂等一致性、显式约束名与视图依赖规范（规则 6.1~6.4）**：
   - **同名表/索引定义严格一致（6.1）**：修改已有索引结构必须先 `DROP INDEX IF EXISTS schema.idx_name;` 再新建，严禁同名异构靠跳过蒙混。
   - **新增约束单句且显式命名（6.2）**：`ALTER TABLE ... ADD CONSTRAINT <约束名> CHECK/UNIQUE/PRIMARY KEY/FOREIGN KEY ...`，严禁匿名 `ADD CHECK/UNIQUE`。
   - **视图依赖列改类型三铁律（6.3）**：①**严禁手写 `DROP [MATERIALIZED] VIEW ... CASCADE`**（6.3.1）；②单句仅保留显式 `schema.table` 的单一字段 `ALTER COLUMN col TYPE ...`（6.3.2，由平台自动分析拓扑重建视图并恢复权限/注释）；③**同一批次严禁对同一 `schema.table.column` 重复改多次类型**（6.3.3，一步到位）。
   - **视图不兼容升级紧邻配对（6.4）**：删减或重排视图列时，必须将**同一视图的 `DROP VIEW IF EXISTS schema.view_name;` 与 `CREATE VIEW schema.view_name AS ...;` 紧邻成对编写**（中间禁止插入另一条 `DROP VIEW` 或任何其他语句）。
6. **文件命名、编码与云效字段三处一致（规则 1.1~1.4 & 云效规范）**：
   - 提交发布平台的 SQL 文件命名必须符合 **`版本号__序号__schema名.sql`**（规则 1.1，双下划线三段式，总长 ≤255，版本号 ≤64，如 `15.3_SP20__01__df_jj_zhuyuan.sql`）；无变更禁止交空文件或纯注释文件（规则 1.2）；严格无 `\x00` 的 **UTF-8** 编码、≤50MB、同批次禁重名（规则 1.3）；半途报错重传严禁篡改/删除前面已 `SUCCESS` 的语句（规则 1.4）。
   - **云效「数据变更」字段直接写 SQL 正文**（无数据变更则字段必须留空，禁止写“无”或备注；≤16,000 字符禁止写“见附件”指针）；`数据变更` 字段 = 附件（若有） = 仓库 `sql/` 内容逐字一致。
   - 主数据（字典/参数）按 `tenantid = '0'` 交付；不越权顺手 insert 业务数据。
7. **主数据菜单 / 组件 / 功能及强关联消费表 ID 强制 `≤20` 位纯数字（规则 7.1，源自 DFHIS-33695）**：
   - 强制覆盖 5 张核心表 + 3 张经 152 实库实证的 `df_zhushuju` 同域消费表：
     - `df_zhushuju.gy_caidan`（`caidanid`、`shangjicdid`、`gongnengid`）
     - `df_zhushuju.gy_zujian`（`zujianid`、`caidanid`）
     - `df_zhushuju.gy_zujianqx`（`zujianid`、`caidanid`）
     - `df_zhushuju.gy_caidangjl`（`caidanid`、`gongnengid`）
     - `df_zhushuju.gy_gongneng`（`gongnengid`、`shangjignid`，顶层允许 `'-'` 与 `NULL`）
     - `df_zhushuju.gy_shujuqx`（`gongnengid`：`varchar(20)`，实库 293/305 关联 `gy_caidan.caidanid`、0 关联 `gy_gongneng`）
     - `df_zhushuju.gy_baobiaocd`（`caidanid`：`varchar(50)`，实库 63/63 为 18 位纯数字，存在 SQL 写入/迁移路径）
     - `df_zhushuju.gy_yonghucygn`（`caidanid`：`varchar(50)`，消费 `gy_caidan.caidanid`，存在 SQL 迁移路径）
   - 明确**不拦截** `gy_quanxian`（`quanxianid` 含 `Open[...]`，`gongnengid` 含 `'*'`/`19011585-02`）、`gy_jueseqx`（`quanxianid` 含中文权限名）及运行期日志表（`df_cdss.gy_yonghuxwrz` 等，虽列宽 `varchar(20)` 是容量上限依据，但无数据变更 SQL 写入路径）。
   - 对上述表列的 `INSERT`（`VALUES`、`SELECT` / `UNION ALL`、带外层括号 `(VALUES ...)`/`(SELECT ...)`、`ON CONFLICT DO UPDATE SET`）与 `UPDATE ... SET`（含元组 `(c1, c2) = (SELECT ...)`），**硬拦截** `md5(...)`（含 `substr(md5(...),...)`/`lpad(md5(...),...)`）、UUID 字面量及 `gen_random_uuid()`/`uuid_generate_v*()`、PG 类型字面量前缀（`uuid '...'`/`varchar '...'`/`text '...'`）、超 20 位数字（含分支上限 `max_len > 20` 的 `||`/`CONCAT`/`CONCAT_WS` 拼接如 `'820' || CASE WHEN ... THEN lpad(..., 19, '0') END`）、任意含字母/下划线/连字符/空格的非数字串（如 `'emg_menu_qc_ops_folder'`、`substring('emg_...' FROM 1 FOR 12)`、`trim(both ' ' FROM 'emg_...')`）以及未转义 `NOT LIKE '__%'` 或无效 `NOT LIKE 'abc%'` 假守卫；**推荐 18～20 位纯数字**（兼容既有 `≤20` 位纯数字、`NULL`、`gy_caidan.shangjicdid` 与 `gy_gongneng.shangjignid` 顶层哨兵 `'-'`、合法表列引用、带有效 fail-closed 守卫的占位符及确定性总长 `≤20` 位纯数字拼接如 `'820' || lpad(y.yingyongid, 6, '0') || lpad(g.gongnengid, 10, '0')`）。

### 例外

确实无法用普通语句表达时（例如必须取会话级 advisory lock 的 CDSS 规则初始化），允许**单层、无自定义函数、无动态 SQL** 的最小 DO 块，并在交付评论里说明为什么普通语句做不到。不允许把大量判断、循环、函数嵌套进 DO 块。

## 二、写法对照

反例（`do $$` 匿名块判断列是否存在再 alter）：

```sql
do $$
begin
    if not exists (
        select 1 from information_schema.columns
        where table_schema = 'df_shenqingdan' and table_name = 'yj_jianchasqd' and column_name = 'bingrencw'
    ) then
        alter table df_shenqingdan.yj_jianchasqd add column bingrencw varchar(10) null;
    end if;
end $$;
```

正例（PG 原生幂等语法，一行一条）：

```sql
alter table df_shenqingdan.yj_jianchasqd
    add column if not exists bingrencw varchar(10) null;

comment on column df_shenqingdan.yj_jianchasqd.bingrencw is '病人床位（冗余，病人信息同步刷新）';
```

- 反例（`begin/commit` 里套一堆 SQL + 发布断言 DO 块）→ 正例：拆成若干条独立语句依次执行，断言改成脚本末尾的只读 `select` 校验查询。
- 反例（`insert ... where not exists` 之外再套 `if exists` 守卫 + `raise exception`）→ 正例：只保留 `where not exists` 幂等守卫；占用冲突在脚本注释里写「若目标 ID 已被占用需人工确认」。
- 反例（EasyRules/CDSS 规则种子：三层 `if exists ... raise exception` 防占用）→ 正例：普通 `insert ... where not exists`，把「不同租户 ID 冲突需人工处理」写进注释。源案 DFHIS-31833。

### 必须避开的坑

**1. 改老需求的脚本，权威版本在需求分支，不在 RC/release 副本。**
2026-10-22 DFHIS-32099 实证：把脚本简化后内联进「数据变更」字段时沿用了 `RC_2.16.1_250514` / `release_*` 上的旧副本，写的是 2026-08 误建列名 `tuiyaowyyy`；实体 `YZ_YiZhuZx.tuiYaoYy` 与 09-07 重打开修订版用的都是 `tuiyaoyy`，只有需求分支/hotfix 分支带修正。字段和附件已发更正评论返工一次。
正确做法：动老需求脚本前，先 `git show <各分支>:<path>` 逐分支 `grep -c` 关键列名/关键值，确认哪条分支是最新修订版，以需求分支或 hotfix 分支 tip 为底稿；RC/release 上的旧副本单独记为待 cherry-pick 项。

**2. 「老列存在才回填」不能写成普通 UPDATE。**
PostgreSQL 解析整条语句，`update t set new_col = old_col` 在 old_col 不存在的库上直接 42703 报错，不是运行期才跳过。不要为这一句恢复 `do $$` 块：把回填写成脚本末尾的**注释语句 + 执行条件说明**（「若现场执行过旧脚本，手动执行以下三句」），脚本主体保持到处可跑。

**3. 种子 INSERT 先对现场库核 NOT NULL 列，本地 Docker 基线通过 ≠ 现场能插。**
2026-11-09 DFHIS-32978 实证：`gy_canshu` 参数种子在本地 Docker PG 校验通过，到 152 真库执行 23503——`xitongbz`、`zhujianid` 均 NOT NULL 而脚本没给（zhujianid 补 `<单号>_01` 序号，xitongbz 沿用存量行惯例值）。本地 Docker 基线的表约束可能与现场不一致，INSERT 类语句交付/执行前先 `information_schema.columns` 查目标表的 `is_nullable`，缺省列一律显式补值。

**4. 参数种子补丁：收敛条件与 SET 列必须一一对应，业务键无唯一约束时不能用 ON CONFLICT。**
2026-11-10 DFHIS-32963 B23 `gy_canshu` 参数种子复核实证（种子原文与 W32 补丁均踩到）：
- 错误写法：`SET canshuzhi = '', queshengzhi = '' WHERE ... (canshuzhi IS NULL OR canshuzhi <> '' OR ...)`——本意“收敛为默认空值”，实际会把医院已配置的来源=1/2 值一起清空；开通后重跑还会静默关闭功能。
- 更隐蔽的写法：多列空白条件用 `OR` 串起来、再一次性 `SET` 多列为空——只要一列是 NULL/空白，另一列的非空值也会被连坐清空（`canshuzhi` 有值、`queshengzhi` 为 NULL/空串是常见现场形态）。写“仅收敛空白/非破坏”之前先用真值表逐列代入验证，不只看注释。
- 正确做法：**逐列独立 UPDATE**（`SET canshuzhi = '' WHERE ... AND (canshuzhi IS NULL OR btrim(canshuzhi) = '')`；`queshengzhi` 同理），或收敛条件用 `AND`（仅当目标列全部已空才执行）；开通段写 `canshuzhi` 时同时把 `queshengzhi` 置空（消影子值）；B 段后禁止重跑 A，关闭走回滚。
- 幂等：152 `df_zhushuju.gy_canshu` 的业务键（`yingyongid + canshuid + tenantid`）无唯一约束、PK 是 `zhujianid`，`ON CONFLICT (业务键)` 会因无匹配约束报错；用 UPDATE-first + `INSERT ... WHERE NOT EXISTS` 兜底（行缺失 INSERT 默认注释，按执行包要求 P1=0 行时停止、不自行建行）。WHERE 必须带 `yingyongid`/`canshuid`/`tenantid`；152 无 `yuanquid` 列，199 执行前用 `information_schema.columns` 复核列结构。
- 回滚：用执行前 P1 回读值填 `__PREV_VALUE__` / `__PREV_QUESHENGZHI__` 占位符（原值 NULL 用 NULL 变体），A/B/RB 各段加批次 START/END 标记。参数两列语义见 `dfhis-default-value-parameter`，VTE 场景见 `dfhis-bingrenlb-vte-display`。

**5. 加宽 CHECK 约束：必须按实库约束名删除，新增更宽的 CHECK 不会放宽值域。**
PostgreSQL 对同一列的多条 CHECK 取交集，`DROP CONSTRAINT IF EXISTS <猜的名字>` 一个都不命中时脚本照样 exit 0，运行时继续 SQLSTATE 23514。交付前用 `pg_constraint` + `pg_get_constraintdef` 回读实库的真实约束名与定义，只删已识别的旧约束、同事务内建新约束并回读；本地 stub/夹具的约束名必须逐字复刻实库，否则验证假绿。完整案例（152 `ck_vte_pgrz_lx` 漏删）、回滚原子失败判据与演练配方见 `qc-ai-vte-rules`「CHECK 约束加宽迁移与回滚验证」。


**6. 种子行可能被同名残留静默跳过：「0 行插入」不等于「已落库」，必须回读行数。**
2026-11-13 DFHIS-32963 VTE 字典种子实证（152/199）：种子用 `insert … where not exists`，而部分表的唯一键是 `(tenantid, 业务名)`（如 `vte_yufangcsfl` 的 `(tenantid, flmc)`）。199 环境残留的测试行 `QCTEST-FL-01/02` 占用了同名分类槽位 → 种子 INSERT **不报错、也不插入**（第二次执行同样报「0 行插入」，看着像幂等通过），实际缺 2 行分类，其下 7 条措施被挂到了测试分类下。若只看「脚本 exit 0」就宣称种子已落库，回读时才发现缺口。
- 正确做法：①`where not exists` 的存在性判据必须与表的**唯一键逐字对齐**（唯一键上含占位残留行的，判据不能只按业务名）；②执行后**逐表回读 count**（种子行数 vs 期望行数）并对账，不能只看「重复执行 0 行插入＝幂等」；③存在残留占槽时，在种子脚本里内嵌一条**自愈重挂 UPDATE**（按种子前缀把子行改指向本次种子分类），残留清理后重跑种子即自动归位，无需手工改数；④回滚脚本按种子前缀逐表 DELETE（**子表先删**），不碰测试残留行；⑤测试残留数据单独列清理计划——它会长期占槽并静默改变种子行为。
- 零 DDL 纪律：种子只 INSERT/UPDATE，不 CREATE/ALTER/TRUNCATE；交付前 grep 校验。

**7. 改视图口径时实取原 DDL，按列结构准备回滚。**
- 凭实体或旧脚本重写视图容易改变 `UNION`、`DISTINCT`、类型转换或关联口径。先用 `select pg_get_viewdef('<schema>.<view>'::regclass, true)` 取得目标库定义。调整筛选时只改目标分支，逐个核对同名变体（如 `_sg`）的既有语义。
- `CREATE OR REPLACE VIEW` 要求原有列的名称、顺序和类型一致，新增列只能追加到末尾。新增投影会参加 `UNION` 和 `DISTINCT` 判重。对照新旧查询，并用原先等价的多条来源记录和需要保留差异的记录各做一组回归。
- 脚本头部标明库、schema 和属主，视图变更按属主权限执行，文末以注释提供回滚。只改筛选时可用原定义替换。若回滚需删除新增末列，按依赖关系重建旧结构并恢复属主、授权和注释。DML 种子回滚逐表删除，先子表后父表。
- DFHIS-33285 中，两份病案导入视图放宽 `jiluly` 筛选即可读到目录行，病案同步还需要传递并保存来源。SQL 的只读差分覆盖了原有行数和合成去重样例，现场迁移及回滚需另行验证。[过敏史录入与病案同步](../dfhis-domain-zhuyuan-yizhu/references/dfhis-guominshi-luru.md#3-病案首页导入)

**8. 发布包整合不能照搬开发期累积的脚本：以现网参考库为准，按「目标库＋执行账号」拆文件，首装与增量分场景。**
2026-11-25 DFHIS-32963（VTE）实证：要把 HIS 侧 `docs/sql/01..16` 和 qc-ai 侧 `qc-server/migrations` 里 17 个 VTE 迁移打成一套发布包。

- **场景**：需求跨两个库（HIS `df_his` 与 qc-ai `medqc`），历史上按工位零散加脚本，现在既要给新医院首装，又要给已部署的医院增量升级。
- **错误做法**：把历史脚本按编号拼接；信脚本注释里的表数和口径（脚本记 23 表 344 列，152 现网实为 24 表 363 列）；按文件所在目录判断它改哪个库；只做了静态检查却在回执里写「已验证」。
- **正确做法**：
  1. 先取现网参考库的目录（表/列/视图/约束/索引/授权）逐项比对再定稿。这次比出 7 处分叉：旧视图脚本缺就诊表关联，会把 `hospital_id` 从院区退化成租户；菜单功能 ID 与现网撞主键；同名 CHECK 约束在两份脚本里名字不同；回填硬编码某个环境的主键前缀；5 张新表在现网没给主数据账号只读授权（发布包按「遗漏」补授；是遗漏还是有意未授未核，见第 8 点）。
  2. 一个文件只对一个目标库、一个执行账号（`df_yiliaogl` / `df_zhushuju` / `df_waibujk` / `qc_migrator`）；同一次升级跨账号，就拆成 a、b 两段。
  3. 分「全新首装」和「存量增量升级」两套执行顺序；增量段的内容必须已包含在首装脚本里，首装不跑增量段；执行前给只读预检 SQL，执行后给只读验收 SQL。
  4. 逐个读脚本里的 schema 前缀来定目标库——迁移目录里也有实际改另一个库的文件（本次 3 个 `add_vte_*` 迁移改的是 HIS `df_yiliaogl`）。
  5. 排除项写进「原脚本 → 去向」映射表并给原因：从未执行且已被取代的、测试造数/清理的、一次性迁移的、硬编码某环境主键和账号的。
  6. 去掉触发器和函数后，单列「省略项与补偿控制」（CHECK 约束、最小权限授权、应用层约束）；安全审计要求数据库层强制时，由 DBA 另开变更单。
  7. 验证状态如实写：本地容器起不来，就只写「静态词法校验＋禁用写法扫描＋与现网目录比对」，并写明未对真实库执行写操作。
  8. 授权按「角色×表×权限」全矩阵双向比：现网少授不等于遗漏，多授不是改进。表、列、约束、索引都对上，不代表授权对上。现网有而包里没有，首装环境会少授权，读链路报 42501；包里比现网多授，是权限放宽。用 `information_schema.role_table_grants`（或逐角色 `has_table_privilege`）导出现网矩阵，与包内 `grant` 逐项对账，矩阵写进证据文件。放宽项要么删到与现网一致，要么列进待确认决策并写明理由。同一次发布包的校验证据只比了表/列/约束/索引，授权只提了主数据账号 19→24 张一项（理由「便于运维回查」），没进待确认决策；现网保留项里还有 `df_bi` 对 `df_yiliaogl` 的 schema USAGE 等历史授权（df-web-vte `docs/ENVIRONMENT_REGISTRATION.md` 2026-11-16 节），包内没有对应 `grant`。这两项未核实，也未下结论。
     - **业务服务不得靠跨 schema 表授权拿别的域的数据**（2026-11-16 用户纠正，DFHIS-32963 VTE 归属迁移）：当时为了省一次接口调用执行了 `grant select on df_zhushuju.gy_keshi to df_bingli`，用户连否三次（「这很明显不对」「绝对不能这样调用」「绝对不行」）。正确做法是调归属服务的既有接口（如 `gy-jichufw`），不改归属服务、不新增重复接口；发现一处越权授权，要全量排查同类并列出剩余清单。ETL、BI 等既有只读通道不在此列，按现网矩阵对齐；「顺手多授一点便于回查」算待确认的放宽，不算改进。
  9. **安装器自动段与医院个性手工段分离 + 机器可读清单（2026-11-27 DFHIS-32963 `f9669fd` 实证）**：同属主主数据脚本既含标准化登记（仅 1 个环境占位符如 `__YUANQU_ID__`/`__QC_AI_BASE_URL__`）、又含医院个性化挂接（临床工作站菜单 ID、首批账号）时，不要混在一个文件里逼安装器或运维二选一；应拆为可自动段（`02a`/`02b`）与现场手工段（`02c`），占位符语句统一加 `NOT LIKE '!_!_%' ESCAPE '!'` + `EXISTS` 守卫，窄列投影另按坑 10 防提前类型转换，并配套机器可读 manifest（步骤、属主、占位符、SHA-256）供安装器解析。已移交上游安装器或统一迁移链的跨库视图/目标库脚本直接删掉重复副本并在映射表写明归属，避免双源漂移。
  10. **README/回执里的只读验收 SQL 须逐列对照同包 DDL/INSERT 核对（2026-11-27 `0d278e1` 返工实证）**：重构提交后 3 分钟即因 README 中 `gy_dizhipz`/`gy_canshu` 验收查询列名不对二次返工；写验收 SQL 禁止凭记忆猜列名，须核对同包真实列（如 `df_zhushuju.gy_dizhipz` 实列为 `dizhipzid`/`dizhimc`/`dizhi`/`dizhilx`，`df_zhushuju.gy_canshu` 为 `canshuid`/`canshums`/`canshuzhi`/`queshengzhi` 且无 `zuofeibz`）。
  11. **参考库导出种子须全包扫环境字面量与消费方真实参数，占位符按有无默认值分两种守卫（2026-11-27 DFHIS-32963 `0dc2d24` 返工实证）**：
      - **错误做法**：只在主数据脚本（`02a`/`02b`）参数化占位符，把从参考库（152）导出的病历模板 `yuanquid='1'`（`08b`）和 OSS 桶别名 `'DCMB'`（`08c`）写死；参数种子按旧文档写了历史兼容参数（`病人列表_VTE信息栏_启用`），漏了前端实际消费的入口开关（`病人列表_VTE入口_启用`）；补占位符/参数后只改了 manifest 与 README 总览表，忘了同步同页顶部摘要和执行步骤表（`0dc2d24` 提交后 `README.md` §1 摘要仍留「4 项」、§2 步骤表 8/9 行占位符列仍留「无」）。
      - **正确做法**：① 写 `gy_canshu` 种子前逐项回读消费方源码核对真实参数名，并在脚本头注释写明改参后清 Redis 精确键名（见 `dfhis-canshu-getlist-cache`）；② 从参考库导出的所有种子（模板/OSS/字典）统一扫 `yuanquid`、桶别名、域名等环境敏感字面量——**无安全默认值的必填占位符**（如 `__QC_AI_BASE_URL__`、医院菜单 ID）用 `WHERE '__X__' NOT LIKE '!_!_%' ESCAPE '!'`，并按坑 10 包装 `SELECT` 投影（未替换安全写 0 行，fail-closed），**有通用默认值的可选覆盖占位符**（如模板 `__YUANQU_ID__` 回落 `'1'`、OSS 桶别名 `__OSS_BUCKET_ALIAS__` 回落 `'DCMB'`）用 `CASE WHEN '__X__' NOT LIKE '!_!_%' ESCAPE '!' AND '__X__' <> '' THEN '__X__' ELSE '<默认值>' END`，并在脚本末尾附目标库配置表回读校验（如查 `df_oss.bucket_manager` 核对 `bucket_id` 一致）；③ 增删参数、占位符或表列后全文件核对 DDL 表注释、manifest 与 README 摘要、总览表、步骤表、验收 SQL 一致（实证：`01-his-df_yiliaogl-tables.sql:232` 在 #21 追加 `binglijlid`/`xinzengbljlid` 两列后，表注释仍留 `(23 列)`、`README.md:20,107` 与 manifest 仍留 `363 列`）。
- 完整清单、映射表与只读验收 SQL 见 df-web-vte 仓 `docs/sql/release-DFHIS-32963/README.md` 与 `his-vte-init-manifest.json`（2026-11-27 `f9669fd`/`0d278e1`/`0dc2d24` 已入库并收敛为纯 HIS 侧正本；本评审未实跑，`evidence/` 仍为 11-25 拆分前产物）；VTE 侧三阶段执行顺序与上线防踩坑清单见 `qc-ai-vte-rules`「VTE 迁移/DDL 执行姿势」。

**9. 跨 schema / 可选 schema DDL 与非超管校验查询：用 `ALTER TABLE IF EXISTS`，校验改查 `pg_catalog` 别查 `information_schema.columns`。**
2026-11-26 DFHIS-33333（6 张 `ca_qianmingxx_*` 表 `qianmingyzhash` 扩容为 `text`）Code Review 返工实证（v1→v2）：
- **场景**：单份数据变更 SQL 同时改多个业务 schema 的表（如 6 表分属 6 个独立 owner，其中 `df_yiliaogl` 并非所有院区都部署，`local-standard` 仅部署 5 张），并在文末附只读校验 `SELECT`。
- **错误做法**：直接写 `ALTER TABLE <schema>.<table>`（未部署可选 schema 的院区整文件/事务执行直接报错中断）；漏写跨 owner 执行权限与锁说明；文末校验查 `information_schema.columns`（PostgreSQL 对该视图内置按当前角色权限过滤，非超管账号会静默漏查无权 schema 的表——`local-152` 非超管账号实测只返回 5 行，静默漏掉 `df_yiliaogl.ca_qianmingxx_ylgl`）。
- **正确做法**：
  1. 跨 schema / 含可选 schema 的表结构变更每条均用 `ALTER TABLE IF EXISTS <schema>.<table> ...`（PG 14.8 与 13.23 实测：即使整个 schema 不存在也只返回 NOTICE 跳过，不报错中断）。
  2. 多 schema 独立 owner 时，脚本头部注释写明使用超管（如 `postgres`）或按 schema 切换各自表 owner 执行；并提示即使 `varchar(n) -> text` 仅改目录元数据不重写表文件，仍需短暂获取 `ACCESS EXCLUSIVE` 锁、建议低峰期执行。
  3. 跨 schema 只读列型校验改查 `pg_attribute` + `pg_class` + `pg_namespace`（过滤 `a.attnum > 0 AND NOT a.attisdropped`，用 `format_type(a.atttypid, a.atttypmod)` 输出列型），`local-152` 非超管校验由 5 行补全为 6 行。

**10. 占位符 fail-closed 必须防目标列类型转换；静态门禁通过不等于未替换时可执行。**
2026-12-21 DFHIS-33695（PostgreSQL 15.7 实跑返工）：
- **场景**：`INSERT ... SELECT` 的必填占位符直接进入 `varchar(2|4|10|20)` 目标列，要求未替换时安全写 0 行，部分替换时只执行已配置段。
- **错误做法**：只在 `WHERE` 写 `'<placeholder>' NOT LIKE ...`，`SELECT` 仍直接投影 `'<placeholder>'`。PostgreSQL 会在行过滤前把字面量按目标列类型转换；原占位符比列宽长时直接报 `22001: value too long for type character varying(N)`，根本走不到“WHERE 排除后 0 行”。另外，`LIKE '__%'` 中两个 `_` 都是单字符通配符，会误匹配任意长度至少为 2 的真实值，不能表示字面量双下划线。
- **正确做法**：① 所有可能超目标列宽的必填占位符投影改为 `CASE WHEN '<placeholder>' NOT LIKE '!_!_%' ESCAPE '!' THEN '<placeholder>' END`（无 `ELSE`，未替换返回 NULL），同时保留 `WHERE` 的同一守卫和既有格式校验；占位符检测统一用 `NOT LIKE '!_!_%' ESCAPE '!'`。② `check_data_change.py` 只证明静态规范，不能证明该运行期契约；必须在真实 PostgreSQL 用 `ON_ERROR_STOP=1` 至少跑三组：原占位符未替换（0 报错且相关表 0 行）、仅部分替换（只写已配置段）、全部替换并重跑（数据正确且幂等）。本次 PG 15.7 的 A1/A1b/A2 三组通过；证据为 DFHIS-33695 `evidence/pg-e2e-verification-report.json`。

**11. 菜单/组件/功能 ID 严禁 `md5(...)`/UUID/非数字串；主表 `varchar(50)` 会掩盖下游 `varchar(20)` 强关联表崩溃。**
2026-12-21 DFHIS-33695（巩留/152/199 实证）：`gy_caidan.caidanid` 虽为 `varchar(50)`，但 `gy_zujian`/`gy_zujianqx`/`gy_caidangjl`/`gy_shujuqx.gongnengid`/`df_cdss.gy_yonghuxwrz` 均为 `varchar(20)`，32 位 MD5 菜单 ID 导致角色编辑组件权限直接 `22001` 报错。新增/迁移脚本必须使用 `≤20` 位纯数字 ID（推荐 18～20 位，如 `'820' || lpad(y.yingyongid, 6, '0') || lpad(g.gongnengid, 10, '0')`），并由规则 7.1 与 `check_data_change.py` 强制拦截。

## 三、云效回写步骤

1. 生成简洁 SQL，落盘到需求目录 `sql/`（同时作为附件内容来源）。
2. 回写字段：`update_work_item` → `updateWorkItemFields.customFieldValues = {数据变更字段id: SQL正文}`。只改数据变更字段，不顺带动状态/负责人/参与人；增量交付用 `--append-data` 合并既有内容。
3. 上传附件作为备份（`create_workitem_attachment` 或 `upload_yunxiao_attachment.py`），内容与字段逐字一致。**2026-10-27 用户再明确：不要再给「数据变更」脚本传附件，脚本只写在字段里**；历史上已存在的附件删不掉，只能在评论里声明作废。
4. 读回校验：重新 `get_work_item`，确认「数据变更」字段文本与 SQL 正文一致。
5. 评论写明「字段已内联简洁 SQL + 旧附件作废 + 取值未变」，不要只发一句「已更新」。

### 五个强制自动拦截点（不靠自觉，不通过直接阻断）

门禁不靠自觉，已挂在 HIS 需求开发、验证、发布与云效回写的全部必经动作上：

| 动作 | 拦截位置 | 行为 |
| --- | --- | --- |
| 多模型隔离流水线验证 | `his-deliver/scripts/deliver.py`（`verify` / `recheck`） | 计划可写范围含 `.sql` 文件时自动执行 `check_data_change.py --file`，违反 1.1~6.4 或 7.1 直接打回 `feedback` 强制修复 |
| 本地验证 / Jenkins / 发布 | `his-workflow-harness/scripts/his-workflow.mjs`（`sql-gate` / `verify` / `build` / `jenkins` / `deploy` / `full`） | 自动扫描当前需求分支新增/修改的 `.sql` 及 `{requirement_dir}/sql/*.sql`；不通过直接抛错阻断构建与发布 |
| 上传 `.sql` 附件 | `yunxiao-requirement-archiver/scripts/upload_yunxiao_attachment.py` | 先跑门禁；不通过直接 `exit 3`，禁止把违规脚本当附件上传 |
| 回写「数据变更」字段 / 转测 | `yunxiao-requirement-archiver/scripts/update_yunxiao_completion_fields.py` | 写字段及流转前强制校验 `sql-release-developer-rules.md`（1.1~6.4 与 7.1）与字段规范；不通过直接 `exit 1` |
| 需求分析与终审流程 | `his-evidence-prompt-guide`、`yunxiao-requirement-archiver`、`requirement-delivery-flow`、`his-release-merge`、PRD 模板 6.4/10 | 任何含数据变更的需求，提交/合并/回写前必须门禁退出码 0 并将结果贴入交付证据 |

任何一环失败都不得声称交付完成；把门禁输出原样贴进交付评论或 PRD 证据表。

### 字段长度上限 = 16,000 字符（2026-10-27 实测）

`update_work_item` 超限直接 400：`字段【数据变更】长度不能超过【16,000】个字符`。

- 写之前先算 `len(sql)`；>16,000 不要尝试截断（截断 SQL 比指针更危险）。
- 超长脚本处置：字段写 `存在脚本，脚本在附件`（或「超过字段上限 + 摘要 + 附件名」），正文保留在符合规则 1.1~6.4 与 7.1 的 `.sql` 附件；这类是唯一允许提附件的场景，且必须在评论里说明原因。
- 实测规模参考：14KB 文本（≈11.3K 字符）可写入；21K 字符被拒。

## 四、验收与自检

验收（可复用配方）：本地起临时 PostgreSQL 16 容器，整文件执行**两遍**——首跑成功、二次执行报 `already exists` 但不算失败即为幂等通过；再核对列型与行数（单 schema 超管容器可查 `information_schema.columns`，**跨 schema 或非超管账号交付脚本的文末只读校验必须改查 `pg_catalog.pg_attribute` + `pg_catalog.pg_class` + `pg_catalog.pg_namespace`**，防权限过滤静默漏表，见坑 9），容器用完删除。落库数字写进交付评论。

**先把门禁跑通，再提交代码、发版或动云效**（本技能自带脚本，全链路强制引用）：

```bash
python3 ~/.agents/skills/dfhis-data-change-sql/scripts/check_data_change.py --file sql/DFHIS-12345.sql
python3 ~/.agents/skills/dfhis-data-change-sql/scripts/check_data_change.py --file 15.3_SP20__01__df_zhushuju.sql --release-file
python3 ~/.agents/skills/dfhis-data-change-sql/scripts/check_data_change.py --dir /path/to/DFHIS-12345   # 目录内 sql/*.sql
python3 ~/.agents/skills/dfhis-data-change-sql/scripts/check_data_change.py --work-item DFHIS-12345       # 查线上字段+附件（需本地归档 raw.json）
python3 ~/.agents/skills/dfhis-data-change-sql/scripts/check_data_change.py selftest --json               # 运行内置 1.1~6.4 + 7.1 规则自测
```

退出码 0 才能继续提交、发布或回写云效；脚本里不得出现数据库密码、令牌或患者敏感数据，门禁通过后的执行证据（`check_data_change.py` PASS 输出 + 本地跑两遍结果 + 落库核对）写进 PRD 与交付评论。`check_data_change.py` 内置 PostgreSQL 词法与语句级解析器，自动剥离闭合注释并精准定位规则编号与行号。

交付前自检清单（逐条对照 [sql-release-developer-rules.md](references/sql-release-developer-rules.md)）：
- [ ] `check_data_change.py` 退出码 0（无任何 1.1~6.4 与 7.1 违规；牢记静态门禁通过不能替代真实 PostgreSQL 运行期验证）。
- [ ] **规则 7.1**：`gy_caidan` / `gy_zujian` / `gy_zujianqx` / `gy_caidangjl` / `gy_gongneng` / `gy_shujuqx` / `gy_baobiaocd` / `gy_yonghucygn` 的目标 ID 列均为 `≤20` 位纯数字（推荐 18～20 位），0 处 `md5(...)`/UUID/超 20 位/含字母下划线 ID。
- [ ] **规则 5.3**：所有表、视图、索引目标表、`DROP INDEX`、序列、函数、`COMMENT ON`、`REFERENCES` 及子查询 `FROM/JOIN` 全部显式带 `schema.` 前缀（含 `df_zhushuju.gy_canshu`、`pg_catalog.*`），0 处裸对象。
- [ ] **规则 2.1~2.6**：引号/`$$`/`/* */` 闭合，英文半角 `;` 结尾，**无 `WITH` CTE**，无 Oracle/MySQL 方言（`MODIFY`/`CHANGE`/`ADD (...)`/`number`/`varchar2`/`sysdate`/`dual`/`nvl`），**单条 `ALTER TABLE` 绝不逗号合并多列或多动作**，`ALTER COLUMN TYPE` 不混写 `NOT NULL`/`DEFAULT`。
- [ ] **规则 3.1~3.5 & DFHIS 规范**：无 `BEGIN/COMMIT/ROLLBACK/SAVEPOINT/PREPARE TRANSACTION`，无 `do $$`、`raise exception`、`create function/procedure/trigger`。
- [ ] **规则 4.1~4.6 & 5.1~5.4**：无 `DROP DATABASE/SCHEMA/OWNED`，`DELETE`/`UPDATE` 均有精确业务 `WHERE`（无 `1=1`/`true`/仅 `IS NOT NULL`），**无带 `WHERE` 的部分索引（4.5）**，**无同表同列序重复索引或粘贴重复段（4.6，建前已查实库 `pg_index`）**，不删正式业务表、无 `CASCADE`，无 `VOLATILE` 默认值。
- [ ] **规则 6.1~6.4**：`ADD CONSTRAINT` 单句且显式命名；**无 `DROP VIEW ... CASCADE`**；同批次未对同一 `schema.table.column` 重复改两次类型；不兼容改视图采用**紧邻成对**的 `DROP VIEW IF EXISTS schema.view;` + `CREATE VIEW schema.view AS ...;`。
- [ ] **规则 1.1~1.4 & 云效规范**：平台发布文件命名为 `版本号__序号__schema名.sql`（UTF-8 无空字节，非空白/纯注释）；云效「数据变更」字段直接写 SQL 正文（无变更留空，不写“无”），字段 = 附件 = 仓库 SQL 一致。
- [ ] 脚本末尾如有 Redis 缓存刷新要求，用注释写清精确键名，禁止模糊批量删键。
- [ ] 含占位符的 `INSERT ... SELECT`：占位检测已转义字面 `_`，窄 `varchar(n)` 投影已防提前类型转换；真实 PostgreSQL 已验证未替换、部分替换、全部替换并重跑，未替换组 0 报错且 0 行（见坑 10）。

### 种子/字典类数据变更的验收口径（2026-11-13 DFHIS-32963 VTE 字典实证）

**场景**：给量表模板、评分条目、分类字典做大批量种子 INSERT（本次两环境各 150+ 行），需要证明「落库了」且「内容对」。

- **错误做法**：只看「脚本 exit 0 + 第二次执行 0 行插入＝幂等通过」就宣称种子已落库、内容正确——count 对得上不代表内容对，0 行插入也可能只是被同名残留静默跳过（见坑 6）。
- **正确做法（三层验收，逐层不能省）**：
  1. **逐表 count 对账**：种子行数 vs 期望行数，并与执行前的基线行数分别列（区分「本次新增」与「表内既有」）。
  2. **用消费方 SQL 原样 join 验一次**：把消费端配置 SQL 的 join 与过滤条件（如 `⋈ ON 主键 AND 两侧 tenantid 相等 AND 租户过滤 WHERE …`）**原样**贴进回读脚本，确认出列契约成立（出列齐全、过滤不误杀）；自己另写一条"看起来等价"的查询不算数。
  3. **分组求和对账**：条目按档位/分级求和与权威阈值逐档一致（如 16×1 + 8×2 + 10×3 + 4×5 = 82），把"内容对"变成可复算的等式；只对 count 不对内容。
- **「按设计跳过」与「漏插」必须分开登记**：本次两环境行数不同源于 2 条分类行按设计跳过——须在回执写明原因与条数，否则下一个接手的人会把缺口当漏插重做，或把"少 2 行"当失败。
- **生成纪律**：条目名、分值等易抄错的字段**从冻结清单生成**（脚本直读 catalog/JSON，不手抄），来源引用（文档段落行号、图号、裁决号）随行写入 JSONB 字段或 INSERT 注释，便于日后追溯"这条为什么是这个值"。
- **跨机执行密钥纪律**：在远端宿主侧读密钥文件再 `docker exec psql -U <属主账号>` 执行，密码不进命令行、不落进证据文件。

### 迁移里附权（grant）的属主边界（2026-11-13 DFHIS-32963 VTE 配置治理实证）

> **2026-11-16 更新，先读**：本节给 `df_bingli` 加写权限，是 VTE 后端还在病历库时（11-13）的做法。VTE 后端迁到 `df-mic-yiliaogl` 当天，152 已回收 `df_bingli` 对 `df_yiliaogl` 的 schema USAGE 和全部 `vte_*` 表级授权（回收后为 0 条），并回收 `df_yiliaogl` 对 `df_zhushuju.gy_keshi` 的 SELECT（df-web-vte `docs/ENVIRONMENT_REGISTRATION.md`「2026-11-16 迁移代码推送状态与数据库授权回收」）。不要再照本节给 `df_bingli` 补授 VTE 表权限；属主查法、回读和回滚边界仍然有效。跨 schema 授权的口径见「必须避开的坑」第 8 点。

- **场景**：新服务以 `df_bingli` 连 `df_yiliaogl`，配置域表此前只给了 SELECT；新增 publish 写入需要 INSERT/UPDATE，附权必须写进迁移脚本。
- **先查属主再发 grant**：`select tablename, tableowner from pg_catalog.pg_tables where schemaname='df_yiliaogl';`，只对**脚本执行账号自己拥有的表**附权（且 `grant` 语句同样必须写 `df_yiliaogl.<表名>`，遵守规则 5.3）。治理表给 SELECT/INSERT/UPDATE；整组替换语义的表（如预防措施医嘱 `df_yiliaogl.vte_yufangcsdyyz`）另给 DELETE。
- **错误做法与指纹**：在 `df_yiliaogl` 连接里 `grant select on df_yiliaogl.vte_chufagz to df_bingli;` 报 `ERROR: 42501: permission denied for table vte_chufagz`——该表属主是 `df_zhushuju`。此时**不要**换超级用户/换连接账号硬提权，也不要因为这条失败删掉整段附权。正确做法：把属主不是本账号的表（本次 `vte_chufagz`/`vte_guizebd`/`vte_guizemz`）从脚本移除，注释写明「属主 df_zhushuju，缺只读授权须由属主单独执行」，并把该前置登记为未验证项；执行前也可先用 `has_table_privilege('df_bingli','df_yiliaogl.<表>','SELECT,INSERT,UPDATE')` 实查已有权限，避免把"已授权"重复执行成噪音。
- **回滚只 drop 本需求新建的表，不回撤对既有表的 grant**：撤权会误伤其他已依赖该授权的路径；在回滚脚本头注释写明这条边界。
- **执行证据要取真实退出码**：`psql … | tee out` 返回的是 tee 的状态，SQL 失败也会"成功"。用 `set -o pipefail` 或显式取 `${PIPESTATUS[0]}`，并在回执里贴 `EXIT=` 与 psql 输出；两环境列/权限不要互相假设（本次 152 有 `scale_version`、199 没有）。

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

- **CloudHIS 平台硬拦截项（必改，见 [sql-release-developer-rules.md](references/sql-release-developer-rules.md)）**：
  - **规则 4.5（一级硬拦截 `CREATE_INDEX_PARTIAL`）**：任何带 `WHERE` 子句的部分索引在平台一律硬阻断（如 DFHIS-32770），审计命中必须直接标为平台硬拦截。
  - **规则 4.6（一级硬拦截）**：同一张表上只要**相同的键列及先后顺序组合**已存在任何索引（含主键、唯一索引、普通索引），且脚本未先 `DROP INDEX IF EXISTS schema.old_idx`，平台执行时直接硬阻断（如 DFHIS-30372）。
  - **规则 5.3（裸对象拦截）**：`ON <table>` 未带 `schema.` 前缀直接拦截。
  - **规则 5.4（千万级/10GB 大表风控）**：存量千万级大表未写 `CONCURRENTLY` 会触发大表锁风控或 `lock_timeout = 5s` 失败；新建空表则不受大表行数阈值影响。
  - **规则 6.1（同名异构防假跳过）**：库内已有同名索引但唯一性、方法、列顺序或方向不一致，平台不会静默跳过，直接判 `FAILED`。
- 审计未连实库核查 `pg_index` 与表体积的部分，仍须区分“静态已命中平台硬拦截（4.5/5.3/同批 4.6）”与“需连实库 `pg_index` 复核（跨历史存量 4.6/5.4/6.1）”，不把未连库推断写成既成事实。

### 时间口径

窗口按**工作项更新时间**（`gmtModified`）取，不等于索引是窗口内新增：附件上传时间要另查 activities，可能远早于窗口（实证：某工单因近期更新入窗，索引附件上传于 4 个月前），报告必须写明这一边界。

## 七、关联

- **CloudHIS 平台 SQL 拦截规范正本（平台规则 1.1 ~ 6.4 + DFHIS 主数据 ID 硬门禁规则 7.1）**：必读在线规范 `http://192.168.1.10:18100/s/iYe53rCGTZgzFFY?dir=/&editing=false&openfile=true`（直下原件 `http://192.168.1.10:18100/s/iYe53rCGTZgzFFY/download`；不可达时核对 Nextcloud 正本 `/东昉数智/05_研发与数据资产/01_产品研发文档/SQL规则/sql-release-developer-rules.md`），本地镜像 [references/sql-release-developer-rules.md](references/sql-release-developer-rules.md)。
- **强制门禁脚本与单测**：`scripts/check_data_change.py`、`tests/test_check_data_change.py`——`his-deliver`、`his-workflow-harness`、`yunxiao-requirement-archiver`、`requirement-delivery-flow` 全链路强制执行。
- 云效字段/附件/评论/流转：`yunxiao-requirement-archiver`（`references/delivery-workflow.md`、`references/field-writeback-rules.md`；批量只读扫描的 API 事实与附件落盘纪律见该技能「批量只读扫描」节）。
- 通用交付方法论：`requirement-delivery-flow`。
- SQL 附件不一致与交付教训：`dfhis-reopen-lessons`（`docs/process-lessons.md` 教训 1、11）。
- CDSS 规则库初始化脚本（自取会话 advisory lock 的特例）：`dfhis-rule-cache-consistency`。
- 视图口径 + 列注释 + 动态查询数据集种子三合一实例：`dfhis-guominshi-luru`（见「必须避开的坑」第 7 条）。
- **取消默认值/清空参数**（`gy_canshu` 的 `canshuzhi` + `queshengzhi` 两列、代码兜底与其他消费方）：`dfhis-default-value-parameter`。
- 模板：`templates/data-change-template.sql`。
