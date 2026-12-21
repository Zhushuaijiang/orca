# PostgreSQL 数据库变更 SQL 编写与平台拦截规范（研发参照版）

> **适用范围**：本规范适用于提交至 CloudHIS 智能运维管理平台执行的所有 PostgreSQL 数据库变更脚本，以及所有 HIS/DFHIS 需求与缺陷的数据变更 SQL（云效「数据变更」字段、发布包 SQL、仓库 `sql/` 脚本）。  
> **权威来源**：内网共享规范文档 `sql-release-developer-rules.md`（必读在线地址：`http://192.168.1.10:18100/s/iYe53rCGTZgzFFY?dir=/&editing=false&openfile=true`；程序直下原件：`http://192.168.1.10:18100/s/iYe53rCGTZgzFFY/download`；分享短链不可达时以 Nextcloud 正本 `/东昉数智/05_研发与数据资产/01_产品研发文档/SQL规则/sql-release-developer-rules.md` 与本镜像核对），门禁执行脚本 `../scripts/check_data_change.py`。第 1～6 章对齐平台原文（规则 1.1～6.4），第 7 章（规则 7.1）为 DFHIS 研发侧主数据 ID 容量硬门禁扩展。  
> **执行原则**：命中下述**不规范 / 禁止类**规则的 SQL，将在导入解析阶段或执行阶段被平台拦截阻断，并在本地与云效门禁阶段直接 `exit 1` 阻断交付。**边界声明**：`check_data_change.py` 静态门禁通过仅代表词法、语法与静态规则合规，**不能等同于运行期 PostgreSQL 执行验证**（表结构/约束/列宽/幂等双跑/占位符未替换行为仍须在真实 PostgreSQL 核验）。请研发人员与 Agent 在编写、提测及发版前强制执行门检并逐条对照自检。

---

## 目录

1. [SQL 文件命名、编码与交付规范](#一sql-文件命名编码与交付规范)（规则 1.1 ~ 1.4）
2. [SQL 语法完整性与语句编写规范](#二sql-语法完整性与语句编写规范)（规则 2.1 ~ 2.6）
3. [事务控制编写规范（严禁嵌套事务）](#三事务控制编写规范严禁嵌套事务)（规则 3.1 ~ 3.5）
4. [平台一级红线禁令（硬拦截，严禁提交）](#四平台一级红线禁令硬拦截严禁提交)（规则 4.1 ~ 4.6）
5. [二级高危变更管控规范（默认拦截，须审批或优化）](#五二级高危变更管控规范默认拦截须审批或优化)（规则 5.1 ~ 5.4）
6. [对象幂等一致性与视图依赖变更规范](#六对象幂等一致性与视图依赖变更规范)（规则 6.1 ~ 6.4）
7. [主数据 ID 编码与容量硬门禁（DFHIS 研发强约束）](#七主数据-id-编码与容量硬门禁dfhis-研发强约束)（规则 7.1）

---

## 一、SQL 文件命名、编码与交付规范

### 规则 1.1：标准文件命名格式（`版本号__序号__schema名.sql`）
- **要求**：文件名必须采用双下划线 `__` 分隔三段信息，以 `.sql` 结尾；总长度 `≤ 255` 字符，版本号部分 `≤ 64` 字符，禁止包含 `/`、`\` 等路径或特殊控制字符；`schema名` 必须为目标库真实存在的业务 Schema。
- **❌ 不规范示例（缺少双下划线或缺少 Schema，将被标记为无法识别执行账号并拦截）**：
  ```text
  zy_feiyong_update.sql
  15.3_SP20_01_df_jj_zhuyuan.sql
  15.3_SP20__01.sql.txt
  ```
- **✅ 规范示例**：
  ```text
  15.3_SP20__01__df_jj_zhuyuan.sql
  15.3_SP20__02__df_lc_menzhen.sql
  ```

### 规则 1.2：禁止提交空白文件或纯注释脚本
- **要求**：剔除空白符、单行注释 `-- ...` 与多行注释 `/* ... */` 后，文件内必须至少包含一条可执行 SQL。无数据库变更的模块请勿生成占位文件。
- **❌ 不规范示例（被拦截：SQL 文件没有可执行的语句）**：
  ```sql
  -- 15.3_SP20 住院模块本次无表结构变更
  /* 预留空脚本 */
  ```
- **✅ 规范示例**：
  ```sql
  -- 新增住院费用核对标志字段
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN heduibz smallint DEFAULT 0;
  ```

### 规则 1.3：UTF-8 编码、文件体积与同批次重名限制
- **要求**：文件统一采用无空字节（`\x00`）的 **UTF-8** 编码；单文件大小及单批次总大小均 `≤ 50MB`；单次批次最多 `500` 个文件且批次内严禁同名文件。
- **❌ 不规范示例**：
  ```text
  # 错误1：使用 GBK 编码导致中文注释乱码或截断引号，或单文件塞入 80MB 大数据导出脚本
  15.3_SP20__01__df_jj_zhuyuan.sql  (82 MB, GBK 编码)

  # 错误2：同一压缩包/批次不同子目录下存在两个同名 SQL 文件
  dir_a/15.3_SP20__01__df_jj_zhuyuan.sql
  dir_b/15.3_SP20__01__df_jj_zhuyuan.sql
  ```
- **✅ 规范示例**：
  ```text
  # UTF-8 编码，按执行序号拆分为独立、不重名的文件（每个 ≤ 50MB）
  15.3_SP20__01__df_jj_zhuyuan.sql  (120 KB, UTF-8)
  15.3_SP20__02__df_jj_zhuyuan.sql  (2.4 MB, UTF-8)
  ```

### 规则 1.4：增量修订与覆盖重传防重放规范
- **要求**：当文件已在目标库执行了一部分语句、因后续某句报错需要修订重传时，**严禁修改、删除或调换前面已执行成功（`SUCCESS`）语句的内容、顺序及前置 `SET / RESET` 配置**，否则平台将直接拒绝覆盖，防止已落库 DML 被重置后重复执行。
- **❌ 不规范示例（第 1 条已执行成功，重传时篡改或删除了第 1 条，被拦截）**：
  ```sql
  -- 原文件（第 1 行已 SUCCESS，第 2 行 FAILED）：
  INSERT INTO df_jj_zhuyuan.xt_canshu (bianma, zhi) VALUES ('HIS_VER', '15.3');
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 MODIFY beizhu varchar(200);

  -- 违规覆盖文件（删掉了已成功的第 1 行，或修改了第 1 行的参数值）：
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN beizhu TYPE varchar(200);
  ```
- **✅ 规范示例（原样保留前面已成功的语句与顺序，仅修复报错语句或在末尾追加）**：
  ```sql
  INSERT INTO df_jj_zhuyuan.xt_canshu (bianma, zhi) VALUES ('HIS_VER', '15.3');
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN beizhu TYPE varchar(200);
  ```

---

## 二、SQL 语法完整性与语句编写规范

### 规则 2.1：引号、美元引号与多行块注释必须成对闭合
- **要求**：单引号 `'...'`、双引号 `"..."`、函数体美元引号 `$$...$$`（或 `$body$...$body$`）、多行块注释 `/* ... */` 必须严格闭合。任一处未闭合会导致词法拆分失败，整文件禁止执行。
- **❌ 不规范示例（未闭合引号 / 块注释 / `$$`）**：
  ```sql
  -- 错误1：字符串缺少右单引号
  COMMENT ON COLUMN df_jj_zhuyuan.zy_bingrenxx.xingming IS '患者姓名;

  -- 错误2：多行注释缺少 */，把后面的正式 SQL 全部吞掉并导致拆分失败
  /* 新增结算流水号字段
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN jiesuanlsh varchar(64);

  -- 错误3：函数体缺少闭合 $$
  CREATE OR REPLACE FUNCTION df_jj_zhuyuan.fn_get_flag() RETURNS integer AS $$
  BEGIN
      RETURN 1;
  END;
  LANGUAGE plpgsql;
  ```
- **✅ 规范示例**：
  ```sql
  COMMENT ON COLUMN df_jj_zhuyuan.zy_bingrenxx.xingming IS '患者姓名';

  /* 新增结算流水号字段 */
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN jiesuanlsh varchar(64);

  CREATE OR REPLACE FUNCTION df_jj_zhuyuan.fn_get_flag() RETURNS integer AS $$
  BEGIN
      RETURN 1;
  END;
  $$ LANGUAGE plpgsql;
  ```

### 规则 2.2：语句结构完整且每条语句必须以英文半角分号 `;` 结尾
- **要求**：禁止提交语法残缺的半截语句；禁止漏写分号导致两条语句粘连；禁止误用中文全角分号 `；`。
- **❌ 不规范示例**：
  ```sql
  -- 错误1：语句残缺（缺少字段类型）
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN fapiaohao;

  -- 错误2：第一句末尾漏写分号，导致两句粘连报语法错误
  UPDATE df_jj_zhuyuan.xt_canshu SET zhi = '1' WHERE bianma = 'A'
  UPDATE df_jj_zhuyuan.xt_canshu SET zhi = '2' WHERE bianma = 'B';

  -- 错误3：末尾误用中文全角分号
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN fapiaohao varchar(64)；
  ```
- **✅ 规范示例**：
  ```sql
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN fapiaohao varchar(64);
  UPDATE df_jj_zhuyuan.xt_canshu SET zhi = '1' WHERE bianma = 'A';
  UPDATE df_jj_zhuyuan.xt_canshu SET zhi = '2' WHERE bianma = 'B';
  ```

### 规则 2.3：严禁使用 `WITH` 语句（CTE 公用表表达式）
- **要求**：**禁止编写任何 `WITH` 语句**（包括 `WITH ... SELECT`、`WITH ... INSERT`、`WITH ... UPDATE`、`WITH ... DELETE` 及 `WITH RECURSIVE`）。请改写为标准子查询（Subquery）、`FROM` 派生表或 `EXISTS` 关联。
- **❌ 不规范示例（使用 `WITH` 子句，违规）**：
  ```sql
  WITH invalid_orders AS (
      SELECT id
      FROM df_jj_zhuyuan.zy_yizhu
      WHERE zuofeibz = 1 AND kaidanrq >= '2026-11-01'
  )
  UPDATE df_jj_zhuyuan.zy_feiyong1 f
  SET jifeibz = 0
  FROM invalid_orders o
  WHERE f.yizhuid = o.id;
  ```
- **✅ 规范示例（改写为标准 `FROM` 子查询）**：
  ```sql
  UPDATE df_jj_zhuyuan.zy_feiyong1 f
  SET jifeibz = 0
  FROM (
      SELECT id
      FROM df_jj_zhuyuan.zy_yizhu
      WHERE zuofeibz = 1 AND kaidanrq >= '2026-11-01'
  ) o
  WHERE f.yizhuid = o.id;
  ```

### 规则 2.4：严禁使用非 PostgreSQL 方言（禁止 `MODIFY` / `CHANGE` / `ADD (...)`）
- **要求**：PostgreSQL **没有 `MODIFY` 和 `CHANGE` 关键字**，也不支持括号多列 `ADD (...)`；同时 PG 不能在一条子句里既改字段类型又改 `NOT NULL` / `DEFAULT`，必须使用标准 PostgreSQL 语法分句编写。
- **❌ 不规范示例（Oracle / MySQL 方言写法，执行必报错）**：
  ```sql
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 MODIFY shangchuanlsh varchar(100) NOT NULL DEFAULT '';
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 CHANGE old_code new_code varchar(32);
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD (col_a varchar(32), col_b integer);
  ```
- **✅ 规范示例（标准 PostgreSQL 字段变更语法）**：
  ```sql
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh TYPE varchar(100);
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh SET DEFAULT '';
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh SET NOT NULL;
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 RENAME COLUMN old_code TO new_code;
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN col_a varchar(32);
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN col_b integer;
  ```

### 规则 2.5：单表多字段 `ALTER` 拆分规范（坚持“一列一条语句、一事一条语句”）
- **要求**：禁止在单条 `ALTER TABLE` 语句中用逗号合并新增多个字段、合并修改多个字段，或混写 `ADD COLUMN`、`ALTER COLUMN`、`DROP COLUMN`、`ADD CONSTRAINT` 等不同动作。拆分为独立单句可避免“一列冲突整句连坐失败”及幂等跳过失效。
- **❌ 不规范示例（单条 `ALTER TABLE` 合并多列或混写多个动作）**：
  ```sql
  -- 违规1：一条语句合并新增多个字段
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1
      ADD COLUMN yibaolsh varchar(64),
      ADD COLUMN jiesuanbz smallint DEFAULT 0;

  -- 违规2：一条语句合并修改多个字段且混写加列/非空
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1
      ALTER COLUMN shangchuanlsh TYPE varchar(100),
      ALTER COLUMN beizhu TYPE varchar(500),
      ADD COLUMN shenheren varchar(32);
  ```
- **✅ 规范示例（严格拆分为一列一条、一事一条语句）**：
  ```sql
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN yibaolsh varchar(64);
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN jiesuanbz smallint DEFAULT 0;
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh TYPE varchar(100);
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN beizhu TYPE varchar(500);
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN shenheren varchar(32);
  ```

### 规则 2.6：会话级 `SET` 配置语句规范
- **要求**：禁止使用 `SET ... FROM CURRENT`（断点续跑时新连接无法确定性恢复）；禁止在事务块外部单独编写 `SET LOCAL ...` 或 `SET TRANSACTION ...`。
- **❌ 不规范示例（被静态拦截）**：
  ```sql
  SET search_path FROM CURRENT;
  SET LOCAL statement_timeout = '60s';
  SET TRANSACTION READ WRITE;
  ```
- **✅ 规范示例（明确字面量赋值，或直接使用显式 `schema.table` 无需手动改 `search_path`）**：
  ```sql
  SET search_path TO df_jj_zhuyuan, public;
  ```

---

## 三、事务控制编写规范（严禁嵌套事务）

### 规则 3.1：禁止新增 / 修改 / 删除（`INSERT` / `UPDATE` / `DELETE`）嵌套事务
- **要求**：严禁在脚本中对 `INSERT`、`UPDATE`、`DELETE` 语句使用嵌套事务（包括事务内再次开启 `BEGIN / START TRANSACTION` 或套嵌多层事务块包裹增删改语句）。
- **❌ 不规范示例（对增删改操作嵌套事务，被拦截）**：
  ```sql
  BEGIN;
      INSERT INTO df_jj_zhuyuan.xt_canshu (bianma, zhi, shuoming)
      VALUES ('ZY_AUTO_AUDIT', '1', '住院自动审核开关');
      BEGIN;
          UPDATE df_jj_zhuyuan.xt_canshu SET zhi = '1' WHERE bianma = 'ZY_PAY_MODE';
          DELETE FROM df_jj_zhuyuan.xt_canshu_tmp WHERE id = 1001;
      COMMIT;
  COMMIT;
  ```
- **✅ 规范示例（平铺编写独立、带幂等判断与精准条件的单条 DML 语句）**：
  ```sql
  INSERT INTO df_jj_zhuyuan.xt_canshu (bianma, zhi, shuoming)
  SELECT 'ZY_AUTO_AUDIT', '1', '住院自动审核开关'
  WHERE NOT EXISTS (
      SELECT 1 FROM df_jj_zhuyuan.xt_canshu WHERE bianma = 'ZY_AUTO_AUDIT'
  );

  UPDATE df_jj_zhuyuan.xt_canshu SET zhi = '1' WHERE bianma = 'ZY_PAY_MODE';
  DELETE FROM df_jj_zhuyuan.xt_canshu_tmp WHERE id = 1001;
  ```

### 规则 3.2：禁止 `ALTER` 嵌套事务
- **要求**：严禁对 `ALTER TABLE`、`ALTER VIEW`、`ALTER SEQUENCE` 等结构变更语句嵌套事务。
- **❌ 不规范示例（对 `ALTER` 嵌套事务，被拦截）**：
  ```sql
  BEGIN;
      ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN dzfphm varchar(64);
      BEGIN;
          ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh TYPE varchar(100);
      COMMIT;
  COMMIT;
  ```
- **✅ 规范示例（独立平铺编写 `ALTER` 语句，由平台逐句管控与记录）**：
  ```sql
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN dzfphm varchar(64);
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh TYPE varchar(100);
  ```

### 规则 3.3：禁止未闭合事务与孤立 `COMMIT / ROLLBACK`
- **要求**：禁止出现有 `BEGIN` 无 `COMMIT / ROLLBACK` 的未闭合事务；禁止没有前置 `BEGIN` 就单独编写顶层 `COMMIT` 或 `ROLLBACK`。
- **❌ 不规范示例（整文件在执行前直接拦截）**：
  ```sql
  -- 错误1：开启了事务但到文件末尾没有 COMMIT
  BEGIN;
  UPDATE df_jj_zhuyuan.xt_canshu SET zhi = '1' WHERE bianma = 'SWITCH_A';

  -- 错误2：没有开启事务却在文件末尾多写了一句裸 COMMIT;
  INSERT INTO df_jj_zhuyuan.xt_zidian (dm, mc) VALUES ('09', '特需');
  COMMIT;
  ```
- **✅ 规范示例**：
  ```sql
  UPDATE df_jj_zhuyuan.xt_canshu SET zhi = '1' WHERE bianma = 'SWITCH_A';
  INSERT INTO df_jj_zhuyuan.xt_zidian (dm, mc) VALUES ('09', '特需');
  ```

### 规则 3.4：禁止 `SAVEPOINT`、链式事务 `AND CHAIN` 与两阶段事务 `PREPARE TRANSACTION`
- **要求**：禁止手写保存点（`SAVEPOINT` / `RELEASE SAVEPOINT` / `ROLLBACK TO SAVEPOINT`）、禁止连续事务（`COMMIT AND CHAIN` / `ROLLBACK AND CHAIN`）、禁止两阶段提交（`PREPARE TRANSACTION` / `COMMIT PREPARED` / `ROLLBACK PREPARED`）。
- **❌ 不规范示例（被静态拦截）**：
  ```sql
  BEGIN;
  SAVEPOINT sp_before_update;
  UPDATE df_jj_zhuyuan.xt_canshu SET zhi = '2' WHERE bianma = 'MODE';
  ROLLBACK TO SAVEPOINT sp_before_update;
  COMMIT AND CHAIN;
  PREPARE TRANSACTION 'his_release_tx_01';
  ```
- **✅ 规范示例（仅提交经验证确定需落库的标准语句）**：
  ```sql
  UPDATE df_jj_zhuyuan.xt_canshu SET zhi = '2' WHERE bianma = 'MODE';
  ```

### 规则 3.5：禁止在事务块内执行 `CREATE INDEX CONCURRENTLY`
- **要求**：并发创建索引在 PostgreSQL 中不允许运行于事务块内，平台在执行前即会静态拦截。
- **❌ 不规范示例（被静态拦截）**：
  ```sql
  BEGIN;
  CREATE INDEX CONCURRENTLY idx_zy_feiyong1_brid ON df_jj_zhuyuan.zy_feiyong1 (bingrenid);
  COMMIT;
  ```
- **✅ 规范示例（脱离事务块单独执行）**：
  ```sql
  CREATE INDEX CONCURRENTLY idx_zy_feiyong1_brid ON df_jj_zhuyuan.zy_feiyong1 (bingrenid);
  ```

---

## 四、平台一级红线禁令（硬拦截，严禁提交）

### 规则 4.1：严禁销毁数据库、Schema 或账号归属对象（`DROP DATABASE / SCHEMA / OWNED`）
- **要求**：任何发布脚本严禁出现 `DROP DATABASE`、`DROP SCHEMA`、`DROP OWNED`。
- **❌ 不规范示例（一级硬阻断 `BLOCKED`）**：
  ```sql
  DROP DATABASE df_his_bak;
  DROP SCHEMA df_jj_temp CASCADE;
  DROP OWNED BY his_readonly;
  ```
- **✅ 规范示例（仅操作业务 Schema 下明确命名的单个临时表对象）**：
  ```sql
  DROP TABLE IF EXISTS df_jj_zhuyuan.tmp_mig_202611;
  ```

### 规则 4.2：严禁修改实例级参数与调用服务端程序（`ALTER SYSTEM` / `COPY ... PROGRAM`）
- **要求**：严禁在业务脚本中执行 `ALTER SYSTEM` 修改数据库全局配置，严禁执行 `COPY ... PROGRAM` 调用宿主机命令。
- **❌ 不规范示例（一级硬阻断 `BLOCKED`）**：
  ```sql
  ALTER SYSTEM SET work_mem = '64MB';
  COPY df_jj_zhuyuan.xt_zidian FROM PROGRAM 'cat /tmp/dict.csv';
  ```
- **✅ 规范示例（业务字典与基础数据统一通过标准 `INSERT` 初始化）**：
  ```sql
  INSERT INTO df_jj_zhuyuan.xt_zidian (dm, mc)
  SELECT '10', '日间手术'
  WHERE NOT EXISTS (SELECT 1 FROM df_jj_zhuyuan.xt_zidian WHERE dm = '10');
  ```

### 规则 4.3：严禁库级重建索引与排他锁全表整理（`REINDEX DATABASE` / `VACUUM FULL`）
- **要求**：`REINDEX DATABASE` 与 `VACUUM FULL` 会造成长时间全局锁等待或业务读写完全停摆，平台一律硬阻断。
- **❌ 不规范示例（一级硬阻断 `BLOCKED`）**：
  ```sql
  REINDEX DATABASE df_his;
  VACUUM FULL df_jj_zhuyuan.zy_feiyong1;
  ```
- **✅ 规范示例（统计信息收集仅使用无阻塞的 `ANALYZE`）**：
  ```sql
  ANALYZE df_jj_zhuyuan.zy_feiyong1;
  ```

### 规则 4.4：严禁无 `WHERE` 条件或恒真条件的 `DELETE`
- **要求**：任何 `DELETE` 语句必须包含真实有效的业务过滤条件；无 `WHERE` 子句或条件为 `1=1`、`true`、`(1=1)` 等恒真表达式一律硬阻断。
- **❌ 不规范示例（一级硬阻断 `BLOCKED`）**：
  ```sql
  DELETE FROM df_jj_zhuyuan.zy_jiekou_log;
  DELETE FROM df_jj_zhuyuan.zy_jiekou_log WHERE 1 = 1;
  DELETE FROM df_jj_zhuyuan.zy_jiekou_log WHERE true;
  ```
- **✅ 规范示例（携带明确的主键、业务批次号或时间范围条件）**：
  ```sql
  DELETE FROM df_jj_zhuyuan.zy_jiekou_log
  WHERE chuangjianrq < '2026-01-01 00:00:00' AND zhuangtai = 9;
  ```

### 规则 4.5：严禁创建带 `WHERE` 子句的部分索引（条件索引）
- **要求**：平台索引规范**绝对禁止带 `WHERE` 子句的 `CREATE INDEX`**（包括唯一部分索引与普通部分索引），任何开关均不可绕过。
- **❌ 不规范示例（一级硬阻断 `CREATE_INDEX_PARTIAL`）**：
  ```sql
  CREATE INDEX idx_zy_yizhu_valid
      ON df_jj_zhuyuan.zy_yizhu (bingrenid, kaidanrq)
      WHERE zuofeibz = 0;
  ```
- **✅ 规范示例（移除 `WHERE` 子句，使用标准单列或复合索引）**：
  ```sql
  CREATE INDEX idx_zy_yizhu_brid_kaidan_zf
      ON df_jj_zhuyuan.zy_yizhu (bingrenid, kaidanrq, zuofeibz);
  ```

### 规则 4.6：严禁在同一张表上对相同字段及顺序组合重复建索引
- **要求**：平台在执行 `CREATE INDEX` 前会实时核查目标表 `pg_index`，只要**相同的键列及先后顺序组合**已存在任何索引（含主键、唯一索引、普通索引），将直接拦截并提示已有索引名称。
- **❌ 不规范示例（表上已有主键或索引 `(bingrenid, jifeirq)`，换名重复再建被拦截）**：
  ```sql
  -- 假设表上已存在 idx_zy_feiyong1_brid_rq (bingrenid, jifeirq)
  CREATE INDEX idx_feiyong1_query_new
      ON df_jj_zhuyuan.zy_feiyong1 (bingrenid, jifeirq);
  ```
- **✅ 规范示例（仅对尚未建立索引的查询列组合新增索引）**：
  ```sql
  CREATE INDEX idx_zy_feiyong1_jiesuanid
      ON df_jj_zhuyuan.zy_feiyong1 (jiesuanid);
  ```

---

## 五、二级高危变更管控规范（默认拦截，须审批或优化）

### 规则 5.1：业务表删除与清空管控（`DROP TABLE` / `TRUNCATE` 及 `CASCADE`）
- **要求**：删除或清空正式业务表，或任何带 `CASCADE` 的 `DROP TABLE / TRUNCATE` 默认会被高危门禁拦截（需运维审批确认风险后才放行）。清理临时/备份表时，表名必须符合 `tmp_*`、`temp_*`、`bak_*`、`backup_*`、`*_tmp`、`*_bak` 命名且不带 `CASCADE`。
- **❌ 不规范示例（触发 `HIGH_RISK` 拦截）**：
  ```sql
  DROP TABLE df_jj_zhuyuan.zy_ls_data CASCADE;
  TRUNCATE TABLE df_jj_zhuyuan.zy_duizhang_mingxi CASCADE;
  ```
- **✅ 规范示例（临时表按规范前缀命名且不加 `CASCADE`）**：
  ```sql
  DROP TABLE IF EXISTS df_jj_zhuyuan.tmp_duizhang_202611;
  TRUNCATE TABLE df_jj_zhuyuan.tmp_duizhang_buffer;
  ```

### 规则 5.2：禁止无条件、恒真条件或弱条件的 `UPDATE`
- **要求**：无 `WHERE` 或 `WHERE 1=1` / `WHERE true` 的全表 `UPDATE` 默认拦截（需人工确认）；同时避免使用 `WHERE col IS NOT NULL` 弱条件更新全表，并加上幂等差值条件减少无效行锁与膨胀。
- **❌ 不规范示例（触发 `HIGH_RISK` 拦截或弱条件告警）**：
  ```sql
  UPDATE df_jj_zhuyuan.zy_feiyong1 SET heduibz = 0;
  UPDATE df_jj_zhuyuan.zy_feiyong1 SET heduibz = 0 WHERE 1 = 1;
  UPDATE df_jj_zhuyuan.zy_feiyong1 SET heduibz = 0 WHERE id IS NOT NULL;
  ```
- **✅ 规范示例（限定精确业务范围并附带值不等判断）**：
  ```sql
  UPDATE df_jj_zhuyuan.zy_feiyong1
  SET heduibz = 0
  WHERE jifeirq >= '2026-11-26 00:00:00'
    AND jiesuanid = 880012
    AND heduibz IS DISTINCT FROM 0;
  ```

### 规则 5.3：所有对象统一显式指定 `schema.object` 前缀
- **要求**：表、视图、索引目标表、序列、函数、类型等建议一律显式携带 `schema.` 前缀，禁止跨 Schema 裸写对象名（静态规范检查对无默认 Schema 的裸对象直接判 `BLOCKED`）。
- **❌ 不规范示例（省略 Schema 前缀）**：
  ```sql
  ALTER TABLE zy_feiyong1 ADD COLUMN tuiyaobz smallint DEFAULT 0;
  CREATE INDEX idx_zy_feiyong1_tuiyaobz ON zy_feiyong1 (tuiyaobz);
  ```
- **✅ 规范示例（完整书写 `schema.object`）**：
  ```sql
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN tuiyaobz smallint DEFAULT 0;
  CREATE INDEX idx_zy_feiyong1_tuiyaobz ON df_jj_zhuyuan.zy_feiyong1 (tuiyaobz);
  ```

### 规则 5.4：超大表（≥ 1000 万行 或 ≥ 10GB）防长时锁表规范
- **要求**：平台执行默认 `lock_timeout = 5s`、`statement_timeout = 10min`（并发建索引 `30min`）。对千万级或 10GB 以上大表，禁止使用阻塞写的普通 `CREATE INDEX`、带 `VOLATILE` 函数默认值的 `ADD COLUMN`、或立即全表扫描的 `ADD CONSTRAINT ... CHECK`。
- **❌ 不规范示例（大表长时间锁表，将被大表风控拦截或触发超时失败）**：
  ```sql
  -- 大表普通建索引会全程阻塞 INSERT/UPDATE/DELETE
  CREATE INDEX idx_zy_feiyong1_kaidanrq ON df_jj_zhuyuan.zy_feiyong1 (kaidanrq);

  -- 大表直接加 CHECK 约束会持有排他锁扫描全表
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD CONSTRAINT chk_zy_feiyong1_je CHECK (jine >= 0);
  ```
- **✅ 规范示例（使用 `CONCURRENTLY` 在线建索引；约束采用 `NOT VALID` + `VALIDATE` 两步法）**：
  ```sql
  CREATE INDEX CONCURRENTLY idx_zy_feiyong1_kaidanrq ON df_jj_zhuyuan.zy_feiyong1 (kaidanrq);

  ALTER TABLE df_jj_zhuyuan.zy_feiyong1
      ADD CONSTRAINT chk_zy_feiyong1_je CHECK (jine >= 0) NOT VALID;
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1
      VALIDATE CONSTRAINT chk_zy_feiyong1_je;
  ```

---

## 六、对象幂等一致性与视图依赖变更规范

### 规则 6.1：同名表与同名索引必须保持结构严格一致（防假跳过）
- **要求**：当开启“对象已存在自动跳过”时，平台会严格校验库内同名对象：若同名对象类型不符（如是视图而非表）、已有索引为失效状态（`INVALID`）、或唯一性（`UNIQUE`）、索引方法（`btree/gin`）、字段顺序及排序方向与脚本不一致，**平台绝不静默跳过，直接判 `FAILED` 拦截**。
- **❌ 不规范示例（库内 `idx_xt_canshu_bm` 实为单列唯一索引，脚本写成双列非唯一索引导致冲突拦截）**：
  ```sql
  -- 与库中已有同名索引定义不一致，无法跳过，直接报错拦截
  CREATE INDEX idx_xt_canshu_bm ON df_jj_zhuyuan.xt_canshu (bianma, zhi);
  ```
- **✅ 规范示例（若需修改已有索引结构，先显式 `DROP INDEX IF EXISTS` 再新建；若为幂等重跑则保持定义完全一致）**：
  ```sql
  DROP INDEX IF EXISTS df_jj_zhuyuan.idx_xt_canshu_bm;
  CREATE INDEX idx_xt_canshu_bm ON df_jj_zhuyuan.xt_canshu (bianma, zhi);
  ```

### 规则 6.2：新增表约束（`ADD CONSTRAINT`）必须单句且显式命名
- **要求**：添加主键、唯一约束、`CHECK` 或外键时，每条 `ALTER TABLE` 仅允许包含一个 `ADD CONSTRAINT` 子句，且必须显式指定规范约束名；禁止匿名约束或多个约束合写。
- **❌ 不规范示例（匿名约束且多子句合写，冲突时无法校验跳过）**：
  ```sql
  ALTER TABLE df_jj_zhuyuan.zy_yizhu
      ADD CHECK (shuliang > 0),
      ADD UNIQUE (yizhuh);
  ```
- **✅ 规范示例（单句单约束，显式命名）**：
  ```sql
  ALTER TABLE df_jj_zhuyuan.zy_yizhu
      ADD CONSTRAINT chk_zy_yizhu_shuliang CHECK (shuliang > 0);
  ALTER TABLE df_jj_zhuyuan.zy_yizhu
      ADD CONSTRAINT uk_zy_yizhu_yizhuh UNIQUE (yizhuh);
  ```

### 规则 6.3：被视图/物化视图依赖的字段类型变更规范
- **要求**：修改被视图或物化视图依赖的表字段类型时：
  1. **严禁手写 `DROP VIEW ... CASCADE`**（会导致下游多层依赖视图及授权、Owner、注释、触发器丢失）；
  2. 必须显式写明 `schema.table`，单条语句**仅保留单一字段的 `ALTER COLUMN ... TYPE`**（严禁混写 `SET NOT NULL`、`SET DEFAULT`、`ADD COLUMN` 等其他子句）；
  3. 同一批次内**禁止对同一个 `schema.table.column` 重复修改多次类型**。  
  满足以上规范的语句可直接转入平台「视图依赖列变更」模块，由平台自动分析依赖拓扑并在事务内完成视图安全重建与全量元数据恢复。
- **❌ 不规范示例（手写 `CASCADE` 删视图 / 混写子句 / 同列重复改两次）**：
  ```sql
  -- 错误1：手写 CASCADE 破坏下游依赖链，且混写 SET DEFAULT
  DROP VIEW IF EXISTS df_jj_zhuyuan.v_zy_feiyong_sum CASCADE;
  ALTER TABLE zy_feiyong1
      ALTER COLUMN shangchuanlsh TYPE varchar(50),
      ALTER COLUMN shangchuanlsh SET DEFAULT '';

  -- 错误2：同一字段连续改两次类型
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh TYPE varchar(50);
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh TYPE varchar(100);
  ```
- **✅ 规范示例（显式 `schema.table`，单列单次一步到位）**：
  ```sql
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh TYPE varchar(100);
  ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ALTER COLUMN shangchuanlsh SET DEFAULT '';
  ```

### 规则 6.4：视图结构不兼容升级规范（紧邻配对 `DROP VIEW` + `CREATE VIEW`）
- **要求**：`CREATE OR REPLACE VIEW` 在 PostgreSQL 中仅允许保持原有列顺序不变并在末尾追加新列；若需删除列、重命名列或改变原有列顺序/类型，必须将**同一视图的 `DROP VIEW IF EXISTS` 与 `CREATE VIEW` 紧邻编写**（中间不要插入其他语句），平台会自动将这两句打包进同一事务，一旦 `CREATE VIEW` 报错即自动回滚 `DROP VIEW`。
- **❌ 不规范示例（删减或重排原有视图列却直接用 `CREATE OR REPLACE VIEW`，或删建之间隔了其他语句）**：
  ```sql
  -- 原视图有 (id, old_col, xingming) 三列，直接 REPLACE 删除 old_col 会报 42P16 错误
  CREATE OR REPLACE VIEW df_jj_zhuyuan.v_zy_bingren_brief AS
  SELECT id, xingming FROM df_jj_zhuyuan.zy_bingrenxx;
  ```
- **✅ 规范示例（同视图 `DROP VIEW IF EXISTS` 与 `CREATE VIEW` 紧邻成对编写，并补齐注释/赋权）**：
  ```sql
  DROP VIEW IF EXISTS df_jj_zhuyuan.v_zy_bingren_brief;
  CREATE VIEW df_jj_zhuyuan.v_zy_bingren_brief AS
  SELECT id, xingming FROM df_jj_zhuyuan.zy_bingrenxx;
  ```

---

## 七、主数据 ID 编码与容量硬门禁（DFHIS 研发强约束）

> 本章为 DFHIS 研发门禁扩展规范（源自 DFHIS-33695 实证复盘，独立于运维平台原文 1.1～6.4），由 `scripts/check_data_change.py` 强制执行。

### 规则 7.1：主数据菜单 / 组件 / 功能及强关联消费表 ID 必须为 `≤20` 位纯数字
- **背景与实证**：主数据中 `df_zhushuju.gy_caidan.caidanid` / `shangjicdid`、`gy_baobiaocd.caidanid`、`gy_yonghucygn.caidanid` 虽定义为 `varchar(50)`，但下游 5 张强关联表——`df_zhushuju.gy_zujian.caidanid`、`gy_zujianqx.caidanid`、`gy_caidangjl.caidanid`、`gy_shujuqx.gongnengid`（实库 305/305 为 18～19 位纯数字，293/305 关联 `gy_caidan.caidanid`、0 行关联 `gy_gongneng`）及 `df_cdss.gy_yonghuxwrz.caidanid`——列宽均为 **`varchar(20)`**。脚本若使用 32 位 `md5(...)`、UUID 或超长/含字母字符串写入菜单 ID，主表看似写入成功，运行期给角色配置组件/数据权限时直接触发 `ERROR: value too long for type character varying(20)`。
- **强制拦截表与列（5 张核心表 + 3 张经实库实证的 `df_zhushuju` 同域消费表）**：
  - `df_zhushuju.gy_caidan`：`caidanid`、`shangjicdid`、`gongnengid`
  - `df_zhushuju.gy_zujian`：`zujianid`、`caidanid`
  - `df_zhushuju.gy_zujianqx`：`zujianid`、`caidanid`
  - `df_zhushuju.gy_caidangjl`：`caidanid`、`gongnengid`（均为 `varchar(20)` NOT NULL，实库 53/53 纯数字）
  - `df_zhushuju.gy_gongneng`：`gongnengid`、`shangjignid`（均为 `varchar(20)`，实库 `shangjignid` 为 1,996 纯数字≤20 + 314 顶层 `'-'`）
  - `df_zhushuju.gy_shujuqx`：`gongnengid`（`varchar(20)`，源码与实库证实实存 `caidanid`）
  - `df_zhushuju.gy_baobiaocd`：`caidanid`（`varchar(50)`，实库 63/63 为 18 位纯数字，存在 SQL 迁移/种子写入路径）
  - `df_zhushuju.gy_yonghucygn`：`caidanid`（`varchar(50)`，消费 `gy_caidan.caidanid`，存在 SQL 迁移写入路径）
- **明确不拦截范围（严禁无依据扩大）**：`df_zhushuju.gy_quanxian`（实库 `quanxianid` 含 `Open[...]` 等 371/375 非数字，`gongnengid` 含 346 条 `'*'` 通配与 `19011585-02`）、`df_zhushuju.gy_jueseqx`（`quanxianid` 含 240 条中文权限名，`jueseqxid` 为 `varchar(50)` 主键），以及运行期日志表（`df_cdss.gy_yonghuxwrz`、`df_bingrenzsy.gy_bingrenxxrz` 等无 SQL 种子写入路径）。
- **要求（覆盖 `INSERT ... VALUES`、`INSERT ... SELECT` / `UNION ALL`、`INSERT ... ON CONFLICT DO UPDATE SET`、`UPDATE ... SET`）**：
  1. 写入目标列的 ID 必须为 **`≤20` 位纯数字**（**推荐 18～20 位纯数字**，兼容既有 `≤20` 位纯数字如 `'0'`、`'1001'`、4～8 位功能 ID 与 18～20 位雪花/确定性拼接 ID）；
  2. **硬拦截**：`md5(...)`（含 `substr(md5(...), ...)`、`lpad(md5(...), ...)` 等哈希包裹）、UUID 字面量及 `gen_random_uuid()` / `uuid_generate_v*()` / `sha256(...)` / `digest(...)` / `to_hex(...)` 等函数、超过 20 位纯数字（含总长 `>20` 位的拼接如 `'820' || lpad(yingyongid, 19, '0')`）、任意包含字母/下划线/连字符/空格等非数字字符的字面量（如 `'emg_menu_qc_ops_folder'`）、缺第 3 个纯数字填充字符的 `lpad(x, n)`（PG 默认补空格）；
  3. **合规放行**：`NULL`、`df_zhushuju.gy_caidan.shangjicdid` 与 `df_zhushuju.gy_gongneng.shangjignid` 的顶层哨兵 `'-'`、合法表列引用（如迁移映射表 `m.new_id`）、带严格 PG LIKE/ILIKE 语义 fail-closed 守卫的占位符（如 `CASE WHEN '__X__' NOT LIKE '!_!_%' ESCAPE '!' THEN '__X__' END` 或 `WHERE` 顶层 `AND` 守卫，且 pattern 必须命中占位符本身且不误命中常规纯数字 ID，严禁未转义 `NOT LIKE '__%'` 或无效 `NOT LIKE 'abc%'`；`CASE` 内非法常量分支仍强制校验）、以及确定性总长（含分支上限 `max_len`）`≤20` 位的纯数字拼接（如 `'820' || lpad(y.yingyongid, 6, '0') || lpad(g.gongnengid, 10, '0')` = 19 位）。
- **❌ 不规范示例（写入 32 位 MD5、UUID、超 20 位数字、含字母下划线 ID 或超长拼接，被静态门禁硬拦截）**：
  ```sql
  -- 错误1：使用 md5(...) 生成 32 位菜单 ID，或使用字母/下划线 ID、UUID、超 20 位数字
  INSERT INTO df_zhushuju.gy_caidan (yingyongid, caidanid, shangjicdid, gongnengid)
  VALUES
      ('820102', md5('vte-menu:820102:8202'), '-', '8202'),
      ('270103', 'emg_menu_qc_ops_folder', '-', '27010001'),
      ('820102', gen_random_uuid(), '-', '82020001'),
      ('820102', '123456789012345678901', '-', '82020002');

  -- 错误2：拼接总长超过 20 位（3 + 19 = 22 位）或对 md5 套 lpad
  UPDATE df_zhushuju.gy_caidan
  SET caidanid = '820' || lpad(yingyongid, 19, '0')
  WHERE yingyongid = '820102' AND gongnengid = '8202';
  ```
- **✅ 规范示例（18～20 位纯数字、确定性 19 位 `lpad` 拼接、合法 `≤20` 位数字、`NULL`、顶层 `'-'` 及 fail-closed 占位符）**：
  ```sql
  INSERT INTO df_zhushuju.gy_gongneng (xitongid, gongnengid, gongnengmc, shangjignid, zuofeibz, xiugairen, xiugaisj, chuangjianren, chuangjiansj)
  SELECT '82', '82020001', '患者工作台', '8202', 0, 'DBA', CURRENT_TIMESTAMP, 'DBA', CURRENT_TIMESTAMP
  WHERE NOT EXISTS (SELECT 1 FROM df_zhushuju.gy_gongneng WHERE gongnengid = '82020001');

  INSERT INTO df_zhushuju.gy_caidan (yingyongid, caidanid, shangjicdid, gongnengid, zuofeibz, xiugairen, xiugaisj, chuangjianren, chuangjiansj)
  SELECT
      y.yingyongid,
      '820' || lpad(y.yingyongid, 6, '0') || lpad(g.gongnengid, 10, '0'),
      CASE WHEN g.shangjignid = '-' THEN '-' ELSE '8208201020000008202' END,
      g.gongnengid,
      0, 'DBA', CURRENT_TIMESTAMP, 'DBA', CURRENT_TIMESTAMP
  FROM df_zhushuju.gy_yingyong y
  JOIN df_zhushuju.gy_gongneng g ON g.xitongid = y.xitongid
  WHERE y.yingyongid = '820102'
    AND g.gongnengid = '82020001'
    AND NOT EXISTS (
        SELECT 1 FROM df_zhushuju.gy_caidan c
        WHERE c.caidanid = '820' || lpad(y.yingyongid, 6, '0') || lpad(g.gongnengid, 10, '0')
    );

  INSERT INTO df_zhushuju.gy_zujianqx (zujianqxid, zujianid, jueseid, caidanid)
  SELECT '8200000000000000001', '8200000000000000010', 'vte-preview', '8208201020082020001'
  WHERE NOT EXISTS (SELECT 1 FROM df_zhushuju.gy_zujianqx WHERE zujianqxid = '8200000000000000001');
  ```
