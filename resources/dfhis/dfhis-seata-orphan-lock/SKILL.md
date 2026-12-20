---
name: dfhis-seata-orphan-lock
description: DFHIS Seata 全局锁孤儿（宕机后协调器放弃回滚、删事务记录但不释放锁）的判别、取证、清理与防复发口径。用于 HIS 宕机/重启/网络超时之后一批固定记录持续报「数据库异常：SQL执行错误！可能原因：主键冲突或类型不匹配、字段值长度超出等」、日志出现 LockConflictException: get global lock fail、重试和重启协调器都无效、要判断能不能清锁/怎么清 lock_table、Nacos seataServer.properties 里 server.maxRollbackRetryTimeout 配成正数、给现场写三张表的排查/清理 SQL（表不在 public 模式、执行报 relation does not exist）、宕机后巡检残留锁、或要回答「为什么只有那几笔数据一直失败」「清锁后能不能恢复、要不要重启」时使用。触发词：get global lock fail、LockConflictException、Seata 锁冲突、全局锁、孤儿锁、残留锁、清锁、lock_table、branch_table、global_table、maxRollbackRetryTimeout、rollbackRetryTimeoutUnlockEnable、seata 模式、宕机后接口报数据库异常。来源 ORIGIN-11824（2026-11-29 岳西县中医院宕机，LIS 报告回传失败；2026-12-01 定稿，当日现场只读结果证实）。
---

# Seata 孤儿全局锁：宕机后固定记录持续报「数据库异常」

## 场景

HIS 宕机/重启、或协调器与服务之间通信超时之后，只有**一批固定记录**的相关操作持续失败（LIS 回写、状态推送、取消条码、计费……），外层都是统一文案「数据库异常：SQL执行错误！可能原因：主键冲突或类型不匹配、字段值长度超出等」，重试、等几天、重启协调器都没用。岳西县中医院 2026-11-29 宕机实证：当天 413 次 LIS 报告回写失败 44 次，30 日 LIS 自动重试、30 日与 12-01 两次人工单笔补传仍撞同一把锁（近 48 小时后仍生效）；12-01 现场只读结果证实是孤儿锁。

## 15 分钟极速止血 SOP（防再排查一整天）

下次再遇到「宕机/重启后一批固定记录持续报『数据库异常：SQL执行错误』」，严格按以下 5 步走，**15 分钟内锁定根因并交付 SQL**，跳过所有历史弯路：

1. **前 3 分钟（穿透外层包装）**：不猜主键冲突/字段超长，不查业务状态校验。直接在 Loki 搜对应下游服务的 `exceptionContent` / `Caused by:`。只要命中 `LockConflictException: get global lock fail`，立即锁定 Seata 全局锁（需经 ToDesk 远控时直接调 `todesk-remote-terminal` 技能脚本，不手写自动化）。
2. **第 4～6 分钟（验配置定性孤儿锁）**：只读查 Nacos `SEATA_GROUP/seataServer.properties` 的 `server.maxRollbackRetryTimeout` 与 `server.rollbackRetryTimeoutUnlockEnable`。若超时为正数（如 `300s`）且 `unlockEnable=false`，且失败请求的 XID 是新的而持锁行来自宕机窗口 → **100% 孤儿锁机制成立**。
3. **第 7 分钟（止损禁令，省掉数小时无效试探）**：
   - 立即停止一切业务重试/补传（锁未清必败）；
   - 终端直连数据库若被 `pg_hba.conf` 拒绝即停，**绝不花时间扒运维平台（无 SQL 功能）或 Grafana（通常仅配 Loki）**，直接走 DBA/运维有库权限的人执行 SQL；
   - 根因未闭合前不发带处置结论的云效正式评论。
4. **第 8～12 分钟（先查模式名，再用内置生成器出本地 PG 实测过的 SQL）**：
   - 先把 `templates/seata_step0_discover_schema.sql` 发给有库权限的人跑 2 条只读 SQL，查清 `global_table / branch_table / lock_table` 所在的库与 `table_schema`（现场常在 `seata` 模式而非 `public`）及孤儿锁分布；
   - 运行本技能自带的 `scripts/render_seata_sql.py render` 自动生成带显式 `<模式>.` 前缀的 `SEATA_READONLY_DIAG.sql` 与 `SEATA_CLEANUP_PLAN.sql`（杜绝手改漏换模式名或日期），并跑 `render_seata_sql.py verify-pg` 在 `/private/tmp` 临时隔离 PG 16 上自动验证回滚/提交/在途事务零误伤/应急还原（约 5 秒跑完）后再发出。
5. **清锁后恢复**：DBA 同一连接内 `begin → 备份三表 → 核对行数 → 删孤儿锁与对应孤儿分支 → 残留核验为 0 → commit`（无需重启协调器）→ 按业务只读回读接口筛出仍缺失清单 → 先单笔门诊、再单笔住院核对计费，最后串行补齐。

## 错误做法

- 把统一文案当主键冲突/字段超长去修业务数据。真实异常在 `exceptionContent`、`businessStackTraces`；这次是 `io.seata.rm.datasource.exec.LockConflictException: get global lock fail`。
- **误以为「恢复后新业务全部成功、锁异常为 0 ＝ 旧锁已自动消失、不需要清锁」**（岳西 17:26 最大弯路，白耗 3 小时并误发云效评论）：Seata 行锁按 `table_name:pk` 精确锁在旧申请单/条码行上，新报告写的是新申请单 ID 当然 100% 成功；只要旧记录报 `get global lock fail` 且距宕机已超过 `maxRollbackRetryTimeout`（如 5 分钟），旧行锁就永久焊死在 `lock_table` 里，未清锁绝不补传。
- **混淆「造锁事务」与「撞锁事务」**：残留孤儿锁是宕机窗口内未完成回滚的前序事务（如岳西 07:50 起的 LIS「标本接收/状态推送」`/updateJianYanSqdZtOdin`）留下的；事后失败的「报告回写」`/LIS/saveJianYanBg` 只是在更新同一申请单行时**撞上了旧孤儿锁**，其自身新事务每次都完整回滚，不会再新增孤儿锁。
- 锁没清就重放/补传。每次都撞同一把锁；写操作重放还可能带副作用（如住院报告重发会触发医技计费）。
- 看到锁冲突就整表清空 `lock_table`。会把正在运行的事务的锁一并放掉；只能按「孤儿」条件删，且先备份。
- 库、管理控制台被拒后换路绕过（伪造来源 IP、HIS 应用内 SQL 透传接口、自写 Seata 客户端连协调器端口）。被拒即停，交有权限的人执行。
- 把同窗口里不同服务、不同表的锁冲突拼成同一根因。按请求地址、时间、锁键逐条归路径后再下结论。
- 按工单截图里的失败行数定影响范围。岳西截图 14 笔，按用户确认的时间窗全天统计是 44 笔。
- 给现场的 SQL 不带模式名就发出去。三张表不一定在 `public`：岳西建在 `seata` 模式，11-30 版脚本现场无法按原样执行，12-01 只能作废重出 v2（见「只读排查与清理」）。
- 把运维平台当数据库通道、把 Grafana 当查库入口。岳西运维平台没有数据库功能，Grafana 只有 Loki 数据源；通道能力没核实前不要写进推荐方案。
- 清理 SQL 没在本地实测就交现场执行。
- 远程命令发出后没读到结果，就假定它已执行或没执行。结果没读到一律按「是否执行未知」处理，不重发有副作用的命令。

## 机制（现场 Nacos 配置 + 官方 1.4.2 源码 + 日志 + 现场库只读结果）

现场 Seata 服务端配置（Nacos `SEATA_GROUP/seataServer.properties`，含敏感项，只读非敏感键）：`store.mode=db`（三张表在 `df_his` 库的 `seata` 模式）、`server.maxCommitRetryTimeout=300s`、`server.maxRollbackRetryTimeout=300s`、`server.rollbackRetryTimeoutUnlockEnable=false`。

1. 宕机期间业务开的全局事务，分支已在业务表加了行锁（`lock_table`）；协调器与服务通信超时，二阶段回滚没做完。
2. 协调器 `DefaultCoordinator.handleRetryRollbacking()`（276-306 行）：开启不满 130 秒的回滚中事务先跳过（`GlobalSession.isDeadSession()` 173-175 行，`RETRY_DEAD_THRESHOLD` 默认 130 秒）；超过 `server.maxRollbackRetryTimeout` 就 `removeGlobalSession`——只删 `global_table` 一行（`LogStoreDataBaseDAO.deleteGlobalTransactionDO` 237 行），协调器日志 `Global transaction rollback retry timeout and has removed [xid]`（296 行）。**只有 `rollbackRetryTimeoutUnlockEnable=true` 才顺带释放锁**（289-291 行 `clean()`）；默认 false → 锁行、分支行留下，成为永久生效的孤儿锁。
   - 超时从**事务开始时刻**算（`isRetryTimeout` 341-343 行），不是从开始回滚算：现场 300 秒＝事务开启 5 分钟后还没回滚完就被放弃。这几个值启动时读取一次，改配置后必须重启协调器。
3. `LockStoreDataBaseDAO.acquireLock()`（100-166 行）：已存在的锁行只要事务号与当前不同就拿锁失败，不检查持锁事务是否还在。孤儿锁不过期、不自动清理。
4. db 模式下重启协调器只是从库里恢复未结束事务，不清锁（岳西实证：30 日协调器地址已变，锁仍在）。
5. 正常路径是「先释放锁 → 再删分支 → 最后删事务行」（`GlobalSession.removeBranch()` 274-286 行），锁与分支登记在同一数据库事务里。所以「有锁行、没有事务行」只可能来自超时删除路径——这也是判定孤儿锁的依据。
6. 1.4.2 客户端不写业务库的锁表：`ConnectionProxy`、`DataSourceManager`、`AsyncWorker` 里没有写业务库 `lock_table` 的代码，分支登记时由协调器检查并保存锁。清掉协调器库 `lock_table` 里的孤儿行并回读为 0，就是全部的锁。
7. 锁冲突判定直接查库、没有内存缓存（`DataBaseLocker`、`LockStoreDataBaseDAO`）：清掉锁行后立即生效，**清锁本身不需要重启协调器**。

两个超时的默认值都是 `-1`（永不放弃重试）。现场显式配了 300 秒，是留下孤儿锁的直接原因。**同样三个值也在公司 151/dev 的 Nacos 配置台账里**（`backend/df-agg-service/migration/nacos-dev/configuration-key-ledger.md:241-243`，评审轮核读过这三行）：推断来自公司统一的配置模板，不是岳西独有——这是推断，部署模板来源待运维确认。按同一模板部署的现场宕机后都可能出孤儿锁；别的医院出现「宕机后一批固定记录一直报数据库异常」先按本技能判别，防复发要改模板而不只改一家。现场协调器实际版本未独立证实，以上按官方 1.4.2 源码核对。

## 判别路径

1. **按用户确认的时间窗全量统计**，不按工单截图的行数定范围；用户纠正了起始时间就以纠正后的为准。
2. 在**执行第一步业务写入的那个服务**的日志里搜 `get global lock fail`，按请求地址归类，再解析锁键：
   `LockConflictException: get global lock fail, xid:<协调器地址:端口:序列>, lockKeys:<表名>:<记录ID>,<记录ID>[;<表名>:<ID>;…]`（`lockKeys:` 共 9 个字符，截取时别差一位）。一条记录多行时锁键是 `表名:id1,id2,…`，要按逗号拆。**冲突日志列出的是该语句登记的全部锁键，不是只有冲突的那几把**（`ConnectionProxy` 152-158 行）：多申请单业务只要一条记录被锁整份就失败，所以「被锁记录数」与「失败清单里的号数」对不上不代表有漏。
3. 失败请求的事务号（XID）是新的，锁属于更早的 XID → 持锁事务来自宕机窗口。按 XID 反查开事务日志时窗口切到 ≤2～4 小时，宽窗口查询会超时。
4. 旁证「协调器已放弃」：长时间窗口内服务日志没有回滚投递 `Branch Rollbacking: <xid> <branchId> <resourceId>`；隔天重试仍撞同一把锁。
5. 读 Nacos 里 Seata 服务端的两个键。正数超时 + unlock=false ⇒ 机制成立。
6. **最终确认只能靠库**：先定三张表在哪个库哪个模式（见下），再只读查（见下）。终端被 `pg_hba.conf` 拒绝时不要绕过，把 SQL 交给有库权限的人执行并回传结果。

## 只读排查与清理

**先定库和模式**（官方 1.4.2 建表脚本默认建在 `public`，岳西现场另建了 `seata` 模式；表名一律带模式前缀）：

```sql
select table_catalog, table_schema, table_name
from information_schema.tables
where table_name in ('global_table', 'branch_table', 'lock_table');
```

只读判别（`<模式>.` 按上一步结果替换；锁行的事务号已不在事务表＝孤儿锁）：

```sql
select l.row_key, l.xid, l.table_name, l.branch_id, l.gmt_create
from <模式>.lock_table l
left join <模式>.global_table g on g.xid = l.xid
where g.xid is null
order by l.table_name, l.gmt_create;
```

再看 `global_table` 里是否还有宕机当天开启、状态仍为回滚中/提交中（全局状态 2、3、4、5）的事务，以及 `branch_table` 里事务号不在事务表的分支行。

### 内置开箱工具（禁止再手改旧工单 SQL）

| 文件 | 用途 |
|---|---|
| `templates/seata_step0_discover_schema.sql` | 零假设第 0 步摸底 SQL（查 `information_schema.tables` 真实模式名 + 孤儿锁分组统计） |
| `templates/loki_seata_lock_probe.ps1` | 适配 `todesk-remote-terminal` 的纯 ASCII 探针：按 2h 切片查 Loki `get global lock fail` + 解析 `lockKeys:` + 只读查 Nacos 超时配置 |
| `scripts/render_seata_sql.py` | 参数化生成 `SEATA_READONLY_DIAG.sql` / `SEATA_CLEANUP_PLAN.sql`（`render`）、解析锁冲突日志（`parse-lock-log`）、拉起临时隔离 PG 16 全自动实测回滚/提交/应急还原（`verify-pg`）及离线自检（`selftest`） |

标准一键生成与本地 PG 实测命令：

```bash
SEATA_SKILL="$HOME/.agents/skills/dfhis-seata-orphan-lock"

# 1) 按第 0 步查出的真实 schema（如 seata）和故障恢复截止时间生成两份正式 SQL
python3 -I "$SEATA_SKILL/scripts/render_seata_sql.py" render \
  --schema seata \
  --cutoff "2026-11-29 12:00:00+08" \
  --date-tag 20261201 \
  --expected-locks 171 \
  --out-dir /private/tmp/seata_plan

# 2) 交付前自动拉起本地临时 PG 16 实例整段实测（验证只读、ROLLBACK 零改动、COMMIT 仅删孤儿且保留在途事务、4 句还原）
python3 -I "$SEATA_SKILL/scripts/render_seata_sql.py" verify-pg \
  --schema seata --cutoff "2026-11-29 12:00:00+08" --date-tag 20261201 --bootstrap-micromamba
```

岳西历史成稿存档在 `<yunxiao-workspace>/ORIGIN-11824/`（`SEATA_READONLY_DIAG_v2.sql`、`SEATA_CLEANUP_PLAN_v2.sql`；**11-30 无 `_v2` 原版因缺 `seata.` 模式名已作废**）。

清理原则（生产写操作：单独授权，低峰执行）：

- 一个事务内：`begin;` → 三张表各自备份成带日期后缀的表 → 打印将删除的锁行数、涉及事务数、分支行数（与开发核对的数字一致才继续）→ 按 `row_key` 删锁 → 只删「有孤儿锁的那些事务」的分支（其它无锁的孤儿分支不在范围）→ 删残留事务 → 再查残留锁必须为 0 → 人工 `commit;` 或 `rollback;`。
- 脚本开头放只读复查（孤儿锁行数、模式权限四列），核对表按加锁日期分组：出现当天日期的行就停，说明数据在只读核对之后又被改过。备份行按「事务号＋分支号＋表名＋记录ID」匹配。
- 提交前用新连接再数一次：未提交时新连接仍看到旧的行数，才说明删除确实在当前事务里。
- 备份建表被权限拒绝就 `rollback;`，不要去掉备份，也不要为此放开权限。
- 清完等 ≥60 秒复查仍为 0，并确认相关 XID 没有新的回滚投递，再开始补业务：先 1 笔并逐项验收，再 1 笔有计费副作用的类型并核对费用，最后串行其余。
- 清锁不需要重启协调器（见机制第 7 条）。只读结果里若仍有「已登记」的宕机当日事务，清库后是否要重启一次协调器丢掉内存旧状态，由开发判断。
- **交付前在本地一次性 PostgreSQL 上整段实测**（岳西 12-01：PG 16.16，按官方 `postgresql.sql` 建在 `seata` 模式，只放合成数据——171 孤儿锁、215 孤儿分支、1 笔在途事务，整轮约 10 秒）。本机无 `psql`/`docker`、`pip` 无 `pgserver` 时，直接用 `micromamba` 在 `/private/tmp` 拉起隔离实例（用完即删，不写用户目录）：

  ```bash
  D=/private/tmp/seata_sql_verify
  mkdir -p "$D/pkgs" "$D/root" "$D/sock"
  MAMBA_ROOT_PREFIX="$D/root" MAMBA_PKGS_DIRS="$D/pkgs" \
    ~/bin/micromamba create -y --no-rc -p "$D/mm" -c conda-forge 'postgresql=16'
  "$D/mm/bin/initdb" -D "$D/data" -U postgres --no-locale -E UTF8 -A trust
  "$D/mm/bin/pg_ctl" -D "$D/data" -l "$D/pg.log" \
    -o "-p 55432 -c listen_addresses=127.0.0.1 -c unix_socket_directories=$D/sock -c fsync=off" start
  # 执行测试（注意 Python 子进程喂 psql -f - 后必须 p.stdin.close()，否则等不到 EOF 会卡死）
  "$D/mm/bin/psql" -X -h "$D/sock" -p 55432 -U postgres -d postgres -v ON_ERROR_STOP=1 -f <script.sql>
  "$D/mm/bin/pg_ctl" -D "$D/data" -m immediate stop && rm -rf "$D"
  ```

  要覆盖：回滚路径前后校验值一致；提交路径只删孤儿行、在途事务原样保留；重复执行被拦；数据被改过的反例（少一行旧锁、多一行当天孤儿锁、多一笔仍登记的事务）能被核对点拦下；无权限账号被权限检查拦下。没实测的边界写进交付说明（岳西：现场数据库客户端的「手动事务、逐条执行」行为、现场数据库版本）。

## 表结构与状态码（官方 1.4.2 `postgresql.sql`）

- `global_table(xid varchar(128) 主键, transaction_id, status, application_id, transaction_service_group, transaction_name, timeout, begin_time, application_data, gmt_create, gmt_modified)`
- `branch_table(branch_id bigint 主键, xid, transaction_id, resource_group_id, resource_id, branch_type, status, client_id, application_data, gmt_create, gmt_modified)`
- `lock_table(row_key varchar(128) 主键, xid, transaction_id, branch_id, resource_id, table_name, pk, gmt_create, gmt_modified)`——主键列叫 `row_key`，没有 `lock_key`；只有 `branch_id` 索引，没有 `xid` 索引。
- `gmt_*` 无时区，容器是 UTC 时比北京时间早 8 小时（岳西：加锁日期 11-28 23:50 = 北京时间 11-29 07:50，与最早卡死事务秒级一致）。
- 全局状态：`0 UnKnown,1 Begin,2 Committing,3 CommitRetrying,4 Rollbacking,5 RollbackRetrying,6 TimeoutRollbacking,7 TimeoutRollbackRetrying,8 AsyncCommitting,9 Committed,10 CommitFailed,11 Rollbacked,12 RollbackFailed,13 TimeoutRollbacked,14 TimeoutRollbackFailed,15 Finished`。
- 分支状态：`0 Unknown,1 Registered,2 PhaseOne_Done,3 PhaseOne_Failed,4 PhaseOne_Timeout,5 PhaseTwo_Committed,6 PhaseTwo_CommitFailed_Retryable,7 PhaseTwo_CommitFailed_Unretryable,8 PhaseTwo_Rollbacked,9 PhaseTwo_RollbackFailed_Retryable,10 PhaseTwo_RollbackFailed_Unretryable`。孤儿分支表里的状态码是 0：`GlobalSession.addBranch` 先把分支写库、之后才在内存里改成已登记，事务没走完时表里一直是 0。
- 残留事务「一阶段已提交」的结果会保留；业务库 `undo_log` 行会残留但不挡业务，不在清理范围。

## 防复发

- 把 `server.maxRollbackRetryTimeout` 改回 `-1`（协调器永不放弃回滚重试），`server.maxCommitRetryTimeout` 建议一并恢复 `-1`；`rollbackRetryTimeoutUnlockEnable` 保持 `false`（改成 true 会留下二阶段没做完的数据，不作为首选）。属于配置变更：运维评估并授权，改后重启协调器。同时让运维确认这三个值的模板来源、其它现场一并核对（见「机制」）。
- **加残留锁巡检**：HIS 宕机、重启、发布之后各跑一次，能配定时更好（模式名按现场替换；岳西写法）：

  ```sql
  select count(*) as "残留锁行数"
  from seata.lock_table l
  left join seata.global_table g on g.xid = l.xid
  where g.xid is null
     or g.begin_time < extract(epoch from now() - interval '1 hour') * 1000;
  ```

  结果大于 0 就用只读脚本看明细。日志上给 `get global lock fail` 配告警（对外只显示「数据库异常」，真实原因只在日志里）。
- 清理与只读脚本作为预案留给运维，预案里写明三张表在哪个库的哪个模式。

## 取证通道的坑（岳西实证）

- Loki 走 Grafana 数据源代理（`/api/datasources/proxy/<id>/loki/api/v1/...`），标签用 `namespace`、`app`。白天全命名空间 6 小时窗口会超时，按应用限定、窗口切小。
- 现场只给 ToDesk 远程桌面终端时，严禁手敲长命令或点远程图形界面，直接走 `todesk-remote-terminal` 技能（自带 `pscheck.py` 静态预检、`todesk_exec.py` Base64+SHA256 原子粘贴与区域截图放大、`paste-secret` 掩码输密及共用 Mac 焦点保护红线），不在本技能重复终端操作细节。
- 现场终端没有 `mysql`、`psql`、`redis-cli`、`kubectl`。
- 用户已说明某系统不在该终端（「LIS 系统不在那台终端上，别白费时间查了」）就停止查找，不在范围外耗时间。

## 证据与边界

- 来源：ORIGIN-11824（transcript `221e7d54`）。证据来自现场 Nacos 配置实读、官方 Seata 1.4.2 源码逐行回读、HIS 日志（Loki）、现场库只读结果；记录在 `<yunxiao-workspace>/ORIGIN-11824/CONTINUITY.md`。
- **现场只读结果已证实机制**（2026-12-01 现场执行只读 SQL，8 张截图与日志推算逐项核对一致）：`global_table` 0 行；`lock_table` 171 行全部无主，只在申请单表（77）、条码表（34）、申请单日志表（60）三张表，加锁日期 11-28、11-29（UTC）；`branch_table` 215 行孤儿分支，可见部分状态码 0、客户端只有申请中心。
- **截至 2026-12-01 11:00 仍 0 笔恢复**：v2 清理脚本已写好、已获授权、已在本地 PG 16 实测，但是否已被现场执行、执行到哪一步未确认；**清理脚本未经现场验证**，补传后的验收未做过。两次补传实测（11-30 20:36、12-01 07:41）都在锁未清时进行，均撞同一把锁、无状态变化。
- 评审轮（12-01）只核读了任务记录与公司配置台账三行，未重读 Seata 源码、未读现场；行号转录自任务记录。现场 Seata 版本、数据库版本、部署版本与本地代码是否一致未核。孤儿锁涉及事务的精确数、被锁记录与失败清单的逐号比对未做。
- 相关技能：`dfhis-lis-report-writeback`（LIS 报告回写链路与补传口径）、`todesk-remote-terminal`（ToDesk 远程 PowerShell 脚本化取证与焦点守护）、`dfhis-company-environment`（环境与日志通道）。

## 产品化需求 DFHIS-33382（在途，PRD 阶段，未交付）

2026-12-01 用户把这次事故的处置经验立成产品类需求「运维平台申请单查询支持 Seata 残留全局锁巡检清理与 LIS 入站检验报告安全重放」（`df-sapi` + 运维前端 `df-his-op-web`，迭代 20261217，基线 `RC_2.16.1_250514`）。以下转录自任务目录 `DFHIS-33382/PRD_AND_CODE_ANALYSIS.md`（`ready_to_build`）与 `requirement.md`，流水线当时仍在途；交付后以 `CONTINUITY.md` 与候选代码为准，再回填本节。

- **为什么要做**：现场禁止终端直连生产库，运维平台又没有孤儿锁查看与清理页面，只能研发写 SQL、再找有库权限的人手改模式名执行，耗一整天；入站报告回传一直报统一的「数据库异常」，实施看不出是残留全局锁。
- **现状链路缺口（PRD 标已证实，行号转录）**：`POST /LIS/saveJianYanBg` 已接 `inboundInteractionLogger.capture("LIS", "检验报告回写", "REPORT", …)`（`JianYanController.java:149-158`）；`InboundInteractionLogger.businessRefs` 对 `DTO_WB_JianYanBg` 逗号分隔的 `jianYanSqdId` 不拆分，整串写 `jk_jiekourz_yw.yewuid`（`varchar(64)`），多申请单合并报告按单张申请单号查不到，或超长写入失败（`InboundInteractionLogger.java:243-246`）；出站 `ApplicationResendService` 执行后固定 `store.markUnknown(...)` 等第三方人工核实，不能承载入站重放。
- **运维页归属**：`df-his-op-web` 的 `src/views/mq/ShenQingDanCfNew.vue` 直调 `/df-sapi/interaction-log/*` 与 `/df-sapi/application-resend/*`，自带 `tests/*.test.cjs` 沙箱单测。现有「批量补发」是 HIS→LIS 重推申请单，方向与入站重放相反，误点会重置申请单状态。
- **方案口径（决策台账）**：入站重放走独立控制器 `/inbound-report-replay/submit`，同步调 `saveJianYanBgOdin` 并用 `JianYanBgApi` 回读核验，不进出站 `UNKNOWN` 状态机、不占出站防重槽；孤儿锁清理的备份写固定审计表 `df_waibujk.jk_seata_gusuo_shenji`（`df-sapi` 数据源属主就是 `df_waibujk`，不在 `seata` 模式动态建表）；清理必须匹配 `expectedOrphanCount`，SQL 带 `NOT EXISTS (SELECT 1 FROM global_table)`，只删孤儿锁，在途事务锁不动；重放前核实关联的全部申请单当前都没有有效报告（`jianYanZt=1 && quXiaoSj is null`），住院报告必须显式勾选确认医技计费风险；两个能力各挂配置开关 `df.sapi.seata-lock-ops.enabled`、`df.sapi.inbound-report-replay.enabled`，前后端双门控；锁冲突（`LockConflictException / get global lock fail`）在交互详情里翻译成被锁表名与业务主键的可读提示。
- **端到端验收点**：`seata` 与 `public` 两种模式都能探测到；审计备份与删除在同一事务；在途事务锁 100% 保留；重放后报告回读校验；数据变更 SQL 过门禁。
