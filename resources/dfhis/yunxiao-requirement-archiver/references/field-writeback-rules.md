# 云效结构化字段填写规则（数据变更 / 服务端变更 / 客户端变更 / 是否AI修改）

来源：团队规范文档《云效ai提交问题.doc》（2026-09-10）及 2026-12-10 老板要求，为字段回写的权威口径。交付 closeout 写 `数据变更`、`服务端变更`、`客户端变更` 与 `是否AI修改` 字段时必须遵守；`update_yunxiao_completion_fields.py` 只是写入工具，内容合规由本文件约束。

## 是否AI修改字段（2026-12-10 生效）

- `云HIS项目` 产品类需求（`Req`）与缺陷（`Bug`）共用自定义单选字段 `是否AI修改`（字段 ID：`0b110a320cc3f1561adb6d2fb8`，选项 `是` / `否`）。
- AI 完成需求/缺陷交付调用 `update_yunxiao_completion_fields.py` 时，**默认自动将该字段写入「是」**并做回读核验（如工作项类型未配置该字段则自动跳过不报错）。
- 非 AI 改动或特殊场景需跳过/改写时，显式传 `--ai-modified 否` 或 `--ai-modified ""`。
- 若绕过脚本直接调用 MCP `update_work_item` 回写 AI 交付结果，也须同步把 `0b110a320cc3f1561adb6d2fb8` 置为 `"是"` 并回读确认。

字段内 SQL 的写法与平台红线（普通 PostgreSQL DDL/DML、强制通过 `sql-release-developer-rules.md` 规则 1.1~6.4、所有对象显式带 `schema.object`、严禁 `WITH` CTE / 部分索引 `WHERE` / 重复索引 / 单句多列 `ALTER` / `do $$` / `begin/commit` / 存储过程）见 `dfhis-data-change-sql`；任何写入「数据变更」字段或随单交付的 `.sql` 脚本均须通过 `check_data_change.py`（退出码 0）。本文件管「写进哪个字段、要不要附件」。

## 数据变更字段

**只记录数据库库表结构变更，非库表变更内容一律不写入该字段。**

三种场景：

1. **无库表结构变更** → 字段留空。禁止填写单号、备注、说明等任何冗余内容（反例：写 `DFHIS-32327`、写"不填写备注"、写"使用既有 mz_yujianfz、gy_maidianrz 表；埋点核对 SQL 见接口文档附件"都是错的）。用脚本时显式传 `--data-change ""`。
2. **有库表结构变更，内容长度 ≤ 字段最大长度** → 把脚本正文原样写入字段。禁止改写成「附件 xxx.sql：……」或任何摘要。
3. **有库表结构变更，内容长度 > 字段最大长度** → 字段只写固定文本 `存在脚本，脚本在附件`，同时把脚本上传为附件。能放下正文时不要用这句。

附件与多次迭代规则：

- 同一需求多次迭代修改脚本：字段只保留 1 份记录，不叠加多条单号/内容（示例：只写一次 `DFHIS-31945`，不重复追加）。
- 脚本发生更新：**删除旧附件，上传新版脚本**，禁止多版附件并存。

错误 → 正确对照：

| 错误填写 | 正确填写 |
|---|---|
| `无库表结构变更；使用既有 mz_yujianfz、gy_maidianrz 表；埋点核对 SQL 见接口文档附件；埋点改走 df-yiliaogl 锚点插入` | 空（无库表结构变更） |
| `不填写备注` | 空 |
| 多次调整同一套建表脚本，字段重复追加、附件重复上传多版 | 字段只保留 1 份（超长则写 `存在脚本，脚本在附件`），附件替换为最新版 |
| `附件 DFHIS-32678-sm_shoushumc-guojiabzjb.sql：防御性补列，152 预发库列已存在`（DFHIS-32678，2026-10-08） | 字段里直接写 `ALTER TABLE` / `COMMENT ON COLUMN` 正文 |

## 服务端变更 / 客户端变更字段

**只写 `仓库：分支`，除此之外不写任何内容。**

同一需求重打开与续修的来源分支统一及旧 hotfix 条目整理，执行 [delivery-workflow.md 的“同一需求统一沿用 feature 分支”](delivery-workflow.md#同一需求统一沿用-feature-分支)；字段必须对应实际已推送的代码来源。

- 一行一个仓库。分隔符用中文冒号 `：`。仓库名和分支名两侧不加空格。
- 禁止附带：接口描述、代码改动说明、commit 哈希、单测说明、发布状态、业务说明、`origin/` 前缀。
- 同一需求多次修改同一仓库：不重复展示，同一 `仓库：分支` 只出现一次（脚本的 `--append-server/--append-client` 合并逻辑已按完全相同的条目去重，但条目内容必须先按本规则裁剪到 `仓库：分支`，否则去重失效）。
- `update_yunxiao_completion_fields.py` 只对「数据变更」跑 `check_data_change.py` 门禁（拒绝以「附件」开头或写「见附件」）；服务端/客户端字段**没有格式校验**，脚本 `verification` 通过不代表内容合规，必须自己按本节裁剪。

错误 → 正确对照：

错误（DFHIS-32327 实际踩坑样本）：

```text
服务端变更：DFHIS-32327
df-sapi：新增三方分诊回写对外接口 POST /OAPI/yuJianFz/saveSanFangYuJianFz（YuJianFzController + 单测）；df-mic-lc-menzhen：新增 YuJianFzController.saveSanFangYuJianFz 端点、YuJianFenZServiceImpl 三方 upsert（按 yuJianJlId 判存 insert/update、病人身份防串写、新增 GY_MaiDianRz 模型 + 仓储写埋点日志 moKuai = 预检分诊 /yeMian = 预检报告 /fuJiaSj = 入参）、单测 8 场景；df-his-api：YuJianFzApi 契约新增 saveSanFangYuJianFz 并发布 3.0.0-SNAPSHOT；df-his-api: feature-DFHIS-32327 (9f6115aa) 契约返回 DTO_SanFangYuJianFzResult；df-mic-lc-menzhen: feature-DFHIS-32327 (f6c63a3b9) 移除埋点直写改为返回落库行为
```

正确：

```text
df-sapi：feature-DFHIS-32327
df-mic-lc-menzhen：feature-DFHIS-32327
df-his-api：feature-DFHIS-32327
```

接口说明、改动细节、单测场景、commit 哈希属于交付评论（comment）的内容，不进结构化字段。

### 客户端/服务端字段无格式校验，脚本 help 示例会误导（DFHIS-32907，2026-10-27）

**场景**：交付 `df-web-zhuyuanysz` 后按用户要求补写三个变更字段，执行 `--client-change "df-web-zhuyuanysz: hotfix-DFHIS-32907 (7f2a32304)"`（英文冒号 + commit 哈希），脚本写入成功且 `verification.客户端变更=true`；独立 `get_work_item` 回读确认云端就是这个不合规字符串。

**错误做法**：①照抄脚本 `--client-change` help 里的 `repo: branch (commit)` 示例；②看到脚本不报错、`verification` 全 true 就认为字段合规。

**正确做法**：写入前自己按 `仓库：分支` 裁剪（中文冒号、无空格、无哈希、无说明，一行一个仓库）；写后用 `get_work_item` 回读**原始字段值**核对。脚本 help 里的 `(commit)` 是历史示例，不是字段格式。

### 追加字段必须逐行回读，不能用 success 代替格式核验（DFHIS-33291，2026-11-23）

**场景**：复审补交付第三仓时，`--append-client` 与多值字段读取用中文分号拼接，产生不符合“一行一个仓库”的字符串；未触碰空服务端/数据字段又触发已知 exit 1。脚本 `updateResult.success=true` 只说明更新接口成功，不证明字段格式合规。

**正确做法**：保存更新输出，独立逐行回读原始字段值；若有分号拼接、哈希或说明，按已核实的完整 `仓库：分支` 清单使用 `--client-change` 修正，不盲目重发评论。新版正本 `update_yunxiao_completion_fields.py` 已改为换行合并，并有离线回归；旧入口脚本仍须按原始回读核对，不能以脚本 success 或退出码代替格式检查。

### completion-fields 未触碰空字段的回读误报

来源：DFHIS-32800，2026-10-21，交付会话 `b47305e6-4a4f-45d5-a93b-de86ac41a4cc`；脚本输出与独立 `get_work_item` 回读相互印证，评审时脚本仍含该校验式。

**场景**：仅传客户端变更、未传服务端/数据变更，未触碰字段原本缺失。更新已成功，但脚本无条件把所有字段与 `[final_value]` 比较；`final_value=None` 时，API 的 `[]` 不等于 `[None]`，导致总结果 false、exit 1。

**错误做法**：见 exit 1 就重发评论或盲目重跑更新；或反向把所有失败都当成可忽略误报。

**正确做法**：先保存完整 JSON 输出，逐项查看 `verification`；独立回读状态、负责人、唯一参与者和本次实际修改字段，并核对未触碰字段是否仍为空且保持原状。仅在确认失败项完全来自上述空值表示差异时，记录“脚本校验误报，独立回读通过”，保留脚本原失败结果，不重复发布。任何真实字段不符仍须修正；不能为消除误报写入“无”等占位内容。后续脚本若修复该比较逻辑，应移除本临时处置说明。

**前端-only 实例（DFHIS-33043，2026-11-05）**：服务端变更字段原本为空，脚本因空值回读误报 exit 1；不要用 `--server-change 无` 消除误报，保持字段为空并在交付评论说明前端-only。

踩坑样本（DFHIS-32657，2026-09-30，实际写入云端的违规值，交付时未读本文件）：

```text
df-web-yijigl: feature-DFHIS-32657 fc5e397 门诊划价无给药方式费用药品组仅显示（类型显示药品/复选框禁选/点击不显示费用明细且禁止新增）
df-mic-lc-menzhen: feature-DFHIS-32657 856267566 门诊医嘱查询支持数据来源条件; df-bff-lingchuanggy: feature-DFHIS-32657 ca02f4b 补充查询给药方式执行科室等于登录科室且主药无给药方式费用的药品组仅显示行
```

错误点：commit 哈希（`fc5e397`/`856267566`/`ca02f4b`）、改动说明（`门诊划价…仅显示（…）`）、`;` 串行的多服务合并为一行。正确值每服务一行：

```text
df-web-yijigl：feature-DFHIS-32657
df-mic-lc-menzhen：feature-DFHIS-32657
df-bff-lingchuanggy：feature-DFHIS-32657
```

DFHIS-32678（2026-10-08）又写成了哈希、说明和附件摘要。正确值：

```text
服务端变更：
df-his-api：dev
df-mic-jichufw：feature-DFHIS-32678

客户端变更：
df-web-zhushujugl：feature-DFHIS-32678

数据变更：
ALTER TABLE df_zhushuju.sm_shoushumc
    ADD COLUMN IF NOT EXISTS guojiabzjb character varying;
COMMENT ON COLUMN df_zhushuju.sm_shoushumc.guojiabzjb IS '国家标准手术级别(daimalb=10075,存名称文本)';
```
