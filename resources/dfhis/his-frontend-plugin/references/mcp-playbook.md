# HIS MCP 取证手册（ToolSearch 加载 → DeferExecuteTool 调用）

生成插件前用 MCP 把"事实"取齐，禁止凭记忆写取值路径。工具先经 `ToolSearch` 加载 schema，再经 `DeferExecuteTool` 执行。

## 1. 查锚点定义与入参说明（必做）

```
mcp__his__run_readonly_sql
SELECT maodianid, maodiandm, maodianmc, maodianms, qiyongbz
FROM df_zhushuju.gy_maodian ORDER BY maodiandm;
```
- `maodianms` 就是锚点的入参/出参说明 → 决定 buildPayload 的取值路径
- 单查某个锚点：`WHERE maodiandm='<代码>'`；注意存在同码不同 id（如 199 医嘱提交时 与 199 入院登记扩展按钮），绑定按 `maodianid`
- 表不在默认 schema：必须带 `df_zhushuju.` 前缀；先 `information_schema.columns` 核对列名再查数

## 2. 查现有已部署插件（抄作业）

```sql
-- 已注册插件及其类型/状态
SELECT * FROM df_zhushuju.gy_chajian;
-- 某插件绑定了哪些锚点
SELECT * FROM df_zhushuju.gy_maodiancjdz WHERE chajianid='<id>';
-- 插件文件内容（看别人怎么写 performAction / 用哪些内置方法）
SELECT * FROM df_zhushuju.gy_chajian_file WHERE chajianid='<id>';
-- 最近执行记录（成功/失败/耗时）
SELECT * FROM df_zhushuju.gy_chajianjl ORDER BY <时间列> DESC LIMIT 50;
```

## 3. 查运行时源码（契约终极证据）

```
mcp__his__dfhis_search_func   query="performAction 插件"
mcp__his__dfhis_search_func   query="executeAnchorPluginAction SanFangCj"
```
确认：内置方法注入方式、返回值如何被消费、interruptType 的分支逻辑。

## 4. 知识卡 / 链路图谱

```
mcp__his__search_knowledge_cards  keyword="锚点 插件 gy_chajian"   → INP-204/205
mcp__his__get_business_card       card_id="INP-204" / "INP-205"
mcp__his__query_graphify          mode="api" params="插件,锚点"
```

## 5. 查业务字典（医嘱归类/科室等）

```sql
SELECT column_name, data_type FROM information_schema.columns
WHERE table_schema='df_zhushuju' AND table_name='<表名>' ORDER BY ordinal_position;
```
医嘱类别分布示例：`SELECT yzlb, count(*) FROM df_zhushuju.<医嘱表> GROUP BY yzlb;`

## 6. 环境事实

- HIS PG 只读：<HIS_PG_HOST>:5432 `df_his`（<READONLY_USER>/<READONLY_PASSWORD>，联系运维获取贵院只读账号）
- 插件管理页：`http://<HIS_WEB_HOST>:8015/apps/19/waiBuZiDianGj/chaoJianGj`
- MCP 服务器：<OPS_HOST>:9020（mcp__his__*）


> 环境占位说明：本文中的 `<HIS_PG_HOST>`/`<HIS_WEB_HOST>`/`<OPS_HOST>` 请替换为贵院实际环境地址；数据库账号用贵院只读账号。
