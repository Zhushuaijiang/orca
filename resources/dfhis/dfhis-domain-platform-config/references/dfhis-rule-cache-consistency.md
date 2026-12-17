---
name: dfhis-rule-cache-consistency
description: 设计、修改或评审 DFHIS/CDSS 规则库 Redis 缓存、动态脚本条件、规则分类迁移、PostgreSQL advisory lock、提交后缓存重建时使用；也用于编写/交付涉及规则库的 PostgreSQL 变更脚本（整文件执行、DO 守卫、会话锁自取、交付前本地整文件验证）；防止非目标分类陈旧、删除后作用域丢失、锁等待耗尽连接池和交付脚本现场 P0001/25P02。
---

# DFHIS 规则缓存一致性

来源：DFHIS-31961。该需求在专项评审中多次发现“目标分类已正确、其它分类仍陈旧”的确定性问题，形成以下通用门禁。

## 变更作用域

- 不要把缓存变更范围硬编码成当前需求关注的分类。保存规则时同时读取持久化旧分类和请求新分类；提交后重读并合并，覆盖跨分类迁移。
- 修改动态脚本或动态条件时，从所有实际引用反查规则 ID，再反查真实分类；必须覆盖目标分类与非目标分类。
- 更新已有动态条件时，以持久化条件主键读取父脚本和条件名，不信任请求体中的父脚本 ID。新增条件才按请求字段定位。
- 删除实体前先冻结影响范围；删除后无法再次读取实体时，用删除前范围完成失效与权威重建。

## 事务与发布

- 顺序固定为：获取跨实例锁 → 前置失效 → 独立数据库事务并提交 → 读取已提交权威数据 → 重建条件/项目缓存 → 最后发布分类字段 → 解锁。
- 分类字段是可见性提交标记；条件和项目必须先完成，避免读者看到分类存在却读取到旧明细。
- 修改事务回滚时按修改前范围重建。提交后作用域读取或发布失败时，至少再次失效已知的修改前范围并抛错，禁止遗留并发回填的旧值。
- 单个分类字段缺失时，普通读取路径必须按分类从权威库读穿；不能因为整个 Redis hash 仍存在就返回空列表。

## 锁与连接池

- PostgreSQL session advisory lock 必须让同一个物理连接持锁、解锁。
- 每次 `pg_try_advisory_lock` 失败后立即归还或物理终止该连接，再等待并重新借连接；只有成功持锁的连接可以跨业务事务保留。
- 测试至少断言失败连接在 sleep/下一次借连接之前关闭，并在真实环境补小连接池、双实例或跨 Pod 并发证据。

## 交付 SQL 脚本必须自取会话锁（DFHIS-31961 v1 现场返工）

- 场景：给发布人员交付整文件直接执行的 PostgreSQL 变更脚本（如 `df_cdss.cdss_guizeku` / `cdss_guize_shenglizt` 规则初始化），且脚本含 DO 守卫要求会话已持分类12锁（3196112，与 Java `Category12SessionLock.LOCK_ID` 同一把）。
- 错误做法（v1）：DO 块只检查 `pg_locks` 中本会话是否已持该 advisory lock，脚本自身从不取锁——发布人员整文件执行必然 `[P0001] session advisory lock 3196112 is required`，事务中止后其余语句全部 `[25P02] commands ignored`，交付直接失败（DFHIS-31961 现场报错与本地复现逐字一致）。
- 正确做法（v2）：脚本自包含取锁——`begin;` 前 `set statement_timeout='30s'; select pg_advisory_lock(3196112); set statement_timeout=0;`（单参数形式对应 classid=0/objsubid=1；等待上限防 Java 侧异常持锁时脚本永久挂起，超时整体失败=失败关闭设计），`commit;` 后同会话 `select pg_advisory_unlock(3196112);`；DO 守卫保留。脚本注释写明执行要求：单会话完整执行（`psql -f` 或客户端“作为脚本执行”）。
- 交付前必须在本地临时 PostgreSQL 上整文件验证取证：brew `postgresql@14` 起临时实例（`/opt/homebrew/opt/postgresql@14/bin/initdb -D /tmp/<目录> -U postgres --auth=trust` + `pg_ctl -o "-p <非常用端口> -k /tmp -c listen_addresses=''"`），建涉及表的最小 schema，四步取证：①旧版复现现场报错（逐字一致）②新版首跑 COMMIT 成功 ③幂等重跑数据不变 ④与持锁会话互斥（他会话 `pg_advisory_lock` 时按 statement_timeout 超时失败、释放后可执行）。验证完 `pg_ctl stop` 并删临时目录。
- 云效回写：修复版作为新附件上传，“数据变更”字段指向新附件 ID 并声明旧附件作废，防止发布人员拿错版本；提交号回写必须用 `git rev-parse HEAD` 的真实完整 hash（禁止凭短号拼全长）。
- 执行账号与环境实测：多 schema 脚本按 schema 归属账号分段执行（df_jj_menzhen 表用 df_jj_menzhen 账号，禁止 df_zhushuju 通吃），且交付前必须在目标环境实测执行一遍——规则与事故证据见 `dfhis-company-environment`「SQL 脚本交付执行与验证规则」（DFHIS-32037）。

## 最小测试矩阵

- 目标分类与非目标分类共同引用同一动态脚本。
- 规则从目标分类迁出、从其它分类迁入。
- 条件缓存、普通项目缓存和脚本项目缓存同步重建。
- 删除后仍按删除前范围发布。
- 提交后作用域读取失败会二次失效且不发布快照。
- 锁竞争失败连接及时归还。

单元/Mockito 测试和构建只放行代码提交；上线验收仍需真实 Spring 代理、PostgreSQL、Redis 和跨实例验证。
