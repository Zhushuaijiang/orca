---
name: dfhis-pacs-view-sql
description: "用于 DFHIS/HIS PACS 四视图 SQL 的设计、修订、字段血缘复核和第三方数据库交付；当需求出现 v_pacs_patientinfo、v_pacs_examineinfo、视图sql(修正版)或 PACS 检查接口时触发。"
---

# DFHIS PACS 视图 SQL 经验包

本技能沉淀自 DFHIS-31996 人工现场修正版，指导后续 PACS 四视图需求。详细口径见 [references/human-revised-sql-lessons.md](references/human-revised-sql-lessons.md)。

## 使用规则

1. 先确认“第三方消费连接”和“152/测试验证连接”是否为同一数据库、schema、用户；不能用一个环境的行数、owner、权限或性能证据替代另一个环境。
2. 以现场人工修正版为最高优先级。新附件出现后，旧 SQL、旧哈希和旧验证结论标记为 `superseded`，必须重新做列、类型、集合、唯一性、状态和消费账号权限验证。
3. PACS 申请视图的业务键要从源表实际语义确认：门诊通常核对 `jiuzhenid`，住院核对 `bingrenzyid`；不得未经确认统一右截取 12 位。
4. 状态过滤、`menzhenzybz`、`kezhixbz`、在院和取消标志属于业务合同，不能仅因列数相同就认为版本兼容。
5. 没有可靠来源的扩展字段使用带类型的 `NULL`；不得把手术名称、切口类型或其他相近字段推断成 `SurgeryFindings`、`OperationDate`、`OperationRoom`。
6. 审阅未限定 schema 的 `CREATE VIEW` 时，必须记录执行用户、`search_path`、同名对象处理、owner 和 ACL；只读静态审阅不能替代目标库 DDL、查询和 PACS `SELECT` 验证。
7. 对 `SELECT DISTINCT`、标量子查询和 `LIMIT 1` 重点检查行粒度与确定性：标量子查询必须保证单行，`LIMIT 1` 应有业务时间/主键排序，去重不能替代“最新申请”选择规则。

## 交付边界

- 只处理 PACS 查询视图及其验证资料；不擅自扩展为登记、取消、报告或收费回写接口。
- 不修改 build、依赖、项目内 API/DTO/Req/Feign 模块；如必须改变外部 API，先转入共享 API 评审流程。
- 需要执行 DDL、目标库验证或云效回写时，另行遵守 `yunxiao-requirement-archiver`、`his-workflow-harness` 和数据库环境技能的门禁。
