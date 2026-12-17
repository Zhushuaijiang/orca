---
name: dfhis-report-role-permission-dedup
description: 诊断、修改或评审 DFHIS 报表角色权限重复数据、报表设置 Duplicate key、NonUniqueResultException、空权限 NPE、批量授权与唯一索引 23505。触发词：getBaoBiaoTree、GY_BaoBiaoJsQx、gy_baobiaojsqx、jueSeQxList、报表角色、批量授权、报表权限重复、CROSS JOIN。
---

# 报表角色权限单行契约与重复数据治理

> 来源：DFHIS-33621（最终 feature `af5578d73f940c8bcb485d05ea2356c13fe9c666`，16.1 `0e9ef49011f16ea9c90b7e15e4c5b245c25ece5d`）及关联脚本整改 DFHIS-33583。33621 已有源码、两轮独立审查、39/39 定向单测、PostgreSQL 14.24 双跑及 152 DDL 执行与服务部署证据；152 登录态报表设置页面仍待复验。33583 修订脚本仅完成本地验证，独立审查与云效附件更新尚待完成。

## 场景与原生契约

- 页面在 `df-web-report` 的报表设置/报表中心，后端在 `df-mic-jichufw` 的 `BaoBiaoXxServiceImpl`。
- `df_zhushuju.gy_baobiaojsqx` 的原生模型是**同一租户、同一报表一行**：`baobiaoid` 定位报表，`jueseid` 用英文逗号保存多个角色 ID；`baobiaojsid` 是权限行主键，不是角色 ID。不要按「每报表每角色一行」写种子 SQL。
- `df-web-report` 的批量授权弹窗直接调用 `baoBiao.slots.jueSeQxList.includes(...)`，没有判空。后端装配报表节点时必须恒定返回数组：无权限行、空串或 null 都返回 `[]`，不能省略键或返回 null。

## 错误做法

- 只给报错处的 `Collectors.toMap` 加 mergeFunction，或只捕获 `Duplicate key`。同表多行还会让单值 `findByBaoBiaoId` 抛 `NonUniqueResultException`，空行/空串会在其他入口 NPE，写端也会继续制造重复。
- 读到多行后任意取第一行，导致返回角色顺序和数据库保留行不稳定；或合并时不过滤空白、不去重，造成权限丢失或 `[""]`。
- 只对 `baobiaoid` 建唯一索引，误伤不同租户的同一报表；或建索引前不检查仓外 SQL/存量发布脚本，导致仍按每角色一行写入的脚本在上线后失败。

## 正确做法

1. **先修复存储口径，再列全读写入口。** 至少覆盖树、列表、按 ID 查询、按角色反查报表、`saveList`、`batchAdd`，不要只修异常栈指向的一处。仓储层可新增 `findAllByBaoBiaoId`，保留旧单值方法签名以避免外部二进制不兼容。
2. **读端统一列表聚合。** 树构建前按报表 ID 批量查询一次，避免递归重复查库；同报表多行先按 `baobiaoJsId` 升序、`nullsLast` 确定性排序，再拆分 `jueseid`、trim、滤空白并保序去重。按角色反查得到的报表 ID 也要去重。所有树/列表节点恒定写入非空 `slots.jueSeQxList`。
3. **写端规范化并自愈。** 保存时同样去空去重；0 行补建，1 行更新，多行更新确定性主行并删除多余行。清空角色按现有更新框架语义写 `""`，不要写会被跳过的 null；批量新增合并既有与新增角色，双方皆空时不插空行。`saveList` / `batchAdd` 的多步合并删除要加 `@Transactional(rollbackFor = Exception.class)`，并拒绝空白 `baoBiaoId`，避免部分成功或孤儿权限行。
4. **SQL 按 `(tenantid, baobiaoid)` 治理。** 先把 null 租户归一到实际约定值，再合并角色、删重复行，最后建复合唯一索引；回填后必须补 `ALTER COLUMN tenantid SET NOT NULL`，否则 PostgreSQL 唯一索引默认 `NULLS DISTINCT`，仍可插入多个 null 租户重复行。合并前检查 `jueseid` 长度，角色串可能超过原 `varchar(50)`，DFHIS-33621 已扩为 `varchar(1000)`。上线前全局检索所有 SQL 写入者，不能只 grep Java Repository。
5. **验收必须含负例与幂等。** 用同一脱敏夹具证明修复前出现 Duplicate key/NPE、修复后读写通过；SQL 在临时 PostgreSQL 中连续执行两遍，并验证同租户同报表重复插入被拒绝、显式 null 租户被 `NOT NULL` 拒绝、跨租户同报表仍可插入。SQL 门禁走 `dfhis-data-change-sql`。

## 关联种子脚本返工（DFHIS-33583）

- **场景**：给一批急诊报表从菜单角色继承报表权限。旧附件把菜单角色与报表 `CROSS JOIN`，按“每角色一行”写 `gy_baobiaojsqx`；18 张报表、3 个角色产生 54 行，既触发读端 Duplicate key，也会在 `(tenantid, baobiaoid)` 唯一索引建立后以 23505 失败。
- **错误做法**：只修 Java 读端，或把种子 `WHERE NOT EXISTS` 改成按 `baobiaoid + jueseid` 判重；这仍承认多行模型。也不能依赖 `ON CONFLICT (tenantid, baobiaoid)`，因为旧库可能尚未建该唯一索引。
- **正确做法**：种子严格按“同租户每报表一行”写入。新装先按租户 `string_agg` 聚合去空去重角色再插行；存量按 `(COALESCE(tenantid, '0'), baobiaoid)` 选确定性主行，合并既有与目标角色后更新，再仅删除本批报表的多余行；缺失行用 `INSERT ... WHERE NOT EXISTS`，使唯一索引建立前后两种执行顺序都可跑。无关报表及无关重复行必须保持不变。
- **跨脚本依赖**：若另一工单已负责扩宽 `jueseid`，同迭代脚本不要重复写同一列的 `ALTER COLUMN TYPE`，否则命中同批次规则 6.3.3；在脚本头声明执行前置。旧 `varchar(50)` 可能容纳当前角色串，但不能据此静默截断超长结果。
- **验证与边界**：工单证据记录了 PostgreSQL 14.24 的 5 场景、27 断言，包括旧脚本 23505 负向复现、新装/重复执行零变更、两种脚本顺序、既有角色无损合并及旧污染行自愈。修订附件在本地验证完成，独立审查与云效替换仍待完成，不得提前记为已发布。

关联专题：报表院区范围见 `dfhis-report-campus-scope.md`；共享 API 兼容约束见 `dfhis-shared-api-contract`。
