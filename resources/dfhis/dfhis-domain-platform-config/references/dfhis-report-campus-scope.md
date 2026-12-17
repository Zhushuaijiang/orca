---
name: dfhis-report-campus-scope
description: 诊断、修改或评审 DFHIS 报表按院区可见。覆盖报表设置院区多选、历史空值仍全部可见、其他院区看不到专用报表样式。触发词：报表院区、院区使用范围、yuanqusy、报表设置多选院区、其他院区看到本院报表。
---

# 报表院区使用范围

来源：DFHIS-32558（奇台县中医医院，2026-09-22）。

## 口径

- 页面在 `df-web-report`。报表设置路由 `/baoBiaoSz`，报表中心路由 `/baoBiaoZx`。截图里的「报表中心 / 报表设置」不是表单中心。
- 范围存在 `df_zhushuju.gy_baobiaoxx.yuanqusy`。空、空白或 `*` 表示全部院区。多个院区 ID 用 `^` 分隔，必须整段相等，不能用子串包含。
- 调用参数里的「院区ID」只负责打开报表时传参，不决定谁能看见报表。
- 历史空列保持全部院区可见。先执行加列 SQL，再发布带该字段的基础服务。

## 过滤入口

登录院区取 `RequestContextUtil.getYuanQuId()`。以下入口都要过滤，前端隐藏不够：

- `getBaoBiaoTree`：报表设置
- `getBaoBiaoTreeByQx`：报表中心
- `getBaoBiao`：`df-web-bui` 表格功能锚点
- `getBaoBiaoById`：按 ID 读取报表样式

实现集中在 `BaoBiaoXxServiceImpl` 与 `BaoBiaoYuanQuSy`。

全部院区在库里是空值。保存改回全部时要调用 `update(实体, false, 排除字段列表, "yuanQuSy")`。排除字段列表用 `List<String>` 类型的空引用。默认 `update(实体)` 不写空字段，指定院区会留在 `yuanqusy` 里。`null` 不能直接当第三个参数，它和 `update(实体, boolean, String...)` 重载冲突。

## 契约

`DTO_GY_BaoBiaoXx.yuanQuSy` 只改共享仓 `df-his-api` 的 `mic-gy-jichufw-api`，发布 `3.0.0-SNAPSHOT` 并合入 `origin/dev`。`df-mic-jichufw` 编译依赖已发布坐标，不改业务仓里的 api 副本，也不改成本地 project 依赖。
