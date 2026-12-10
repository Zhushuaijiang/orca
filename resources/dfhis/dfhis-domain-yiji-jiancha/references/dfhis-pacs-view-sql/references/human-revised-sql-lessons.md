# 人工现场修正版 SQL 经验（DFHIS-31996）

## 来源

- 云效工作项：`DFHIS-31996`
- 人工附件：`视图sql(修正版).sql`，附件 ID `465db10b26f4e2175a96158f79`
- 本地审阅哈希：`3ed64dba1a587192ef678bdb1470a12f13743de9a40b668b71d4e987b0378a11`
- 最新评论：`22643535`（现场更新视图并创建第三方 PACS 用户）、`22646276`（连接信息已发微信群）。连接口令不保存。

## 现场版本的有效口径

### 对象与列

四个对象仍为：

- `v_pacs_patientinfo_mz`：23 列
- `v_pacs_patientinfo_zy`：26 列
- `v_pacs_examineinfo_mz`：104 列
- `v_pacs_examineinfo_zy`：106 列

合计 259 列。列数一致不代表字段语义、行集合或类型一致，必须逐列验证。

### 患者视图

- 门诊患者使用 `yj_jianchasqd`、`gy_bingrenxx`、`zj_jiuzhenxx`；患者键为 `sqd.jiuzhenid`。
- 住院患者使用 `yj_jianchasqd`、`zy_bingrenxx`；患者键为 `zyxx.bingrenzyid`，并过滤住院、未作废、在院和未取消。
- 现场版采用 `SELECT DISTINCT`，不是“按患者键取最近申请”的确定性实现；遇到多申请必须重新确认科室、医生和费用的选择规则。
- 住院现病史来自 `ws_binglijl/ws_binglijlnr` 的入院记录模板；`LIMIT 1` 需要补查排序和单行保证。

### 申请视图

- 门诊申请使用 `menzhenzybz in (0,1)`、`kezhixbz=1`、未作废，状态为 `510/520/530`。
- 住院申请使用 `menzhenzybz=2`、`kezhixbz=1`、未作废、在院且未取消，状态为 `510/520/530`。
- 现场版的状态集合不包含旧版的 `502/540`；若要兼容退单重新获取，必须重新取得产品/PACS确认。
- `HisexamineID` 为申请单 ID；`InvoicesNo`、手术字段及病理/妇科扩展字段按实际来源返回，缺来源时使用有类型 `NULL`。

## 与防护型部署脚本的差异

现场版直接使用未限定 schema 的 `CREATE VIEW`，没有事务、执行用户检查、同名对象阻断、owner 断言或 ACL 授权。执行依赖连接默认 `search_path` 和预置权限，不能直接跨环境复用。若需要正式交付，应另外生成 schema-qualified、可回滚、可验证的部署脚本，并绑定目标库证据。

## 重复审阅清单

1. 目标主机/数据库/schema/执行用户与 PACS 消费账号是否明确，且不回显口令。
2. 四视图列名、顺序、类型、长度和总列数是否重新验证。
3. `HisID`、`HisexamineID` 的长度、唯一性、空值和跨视图关联集合是否重新验证。
4. `510/520/530`、`menzhenzybz`、`kezhixbz`、在院/取消标志是否符合最新业务合同。
5. 标量子查询是否单行；所有 `LIMIT 1` 是否有确定性排序；`SELECT DISTINCT` 是否掩盖了行放大或多申请选择问题。
6. 修正版是否经过目标库 build/runtime/database/passing_test/yunxiao 证据闭环；仅评论“现场已更新”不等于当前环境验收通过。
