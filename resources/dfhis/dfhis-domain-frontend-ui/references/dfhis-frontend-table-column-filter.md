---
name: dfhis-frontend-table-column-filter
description: DFHIS 前端（df-web-*、df-ui/element fork）表格"列头筛选/按列筛选数据"类需求的落地口径。当需求要求表格列筛选、列头漏斗过滤、按列过滤服务端分页数据、df-x-table/df-table-column filters/filter-change、QueryDSL 位标志(qiTaSx)过滤、或排查"筛选只过滤当前页"问题时使用。来源 DFHIS-32221（2026-08-27）。
---

# DFHIS 前端表格列头筛选（服务端分页）

## 适用场景

客户要求"可以通过表格里的列进行数据筛选"。df-web-* 页面表格基本是 df-x-table + 服务端分页（每页 20 条），纯前端 `filter-method` 只能过滤当前页，达不到"按列筛选全量数据"，测试必打回。正确做法是列头筛选 UI + 服务端过滤。

## df-ui（element fork）关键行为（已证实，df-ui src/packages/table）

- `df-table-column` 原生支持 `column-key` / `:filters` / `:filter-multiple`；不配 `filter-method` 时选择筛选值不本地过滤，只触发 `filter-change` 事件——这正是服务端筛选模式。
- `filter-change` 载荷 `{ [columnKey]: values }` **只包含本次变更的列**（store/watcher.js updateFilters 只组装变更列）。处理函数必须合并：`this.filters = Object.assign({}, this.filters, payload)`，清除时载荷为空数组（buildParams 跳过即可）。直接整体覆盖会丢其他列已激活的筛选（DFHIS-32221 聚焦审查修复项）。
- `df-x-table` 用 `v-on="$listeners"` 把 `@filter-change` 透传给内部 `df-table`（x-table.vue），可直接在 `<df-x-table @filter-change="...">` 上监听。
- 筛选变化后手动 `pageIndex=1` 再请求；翻页请求复用已保存的筛选状态。

## 前后端接口模式（不改共享契约）

服务端分页接口为 `@RequestBody DTO`（df-his-api 共享 jar）时，扩展筛选用 controller **可选 `@RequestParam`**（Integer 标志 + List 字典值），不动请求体契约、无需发布 API jar：DFHIS-32221 用此模式为 `getPageYaoPinCdJg`/`getYaoPinCdJg` 增加 jiYaoBz/zhongDianJkBz/kangShengSuBz/yaoPinLxList。

## QueryDSL 位标志与空值（4.2.2，字节码/实测核验）

- 药品属性位串过滤：`Expressions.stringTemplate("COALESCE({0},'')", path.qiTaSx).substring(jsIndex, jsIndex+1).eq("1")`——QueryDSL substring 自动转 1 基，**下标直接抄前端 JS 的**（JS `s.substring(11,12)` ↔ QueryDSL `substring(11,12)`）。"否"分支必须 COALESCE，否则 null 行被三值逻辑排除在"否"之外。
- `.where(builder.getValue())` 空值安全：`DefaultQueryMetadata.addWhere` 对 null 直接 return。
- `path.in(空集合)` 序列化为 `where 1 = 2`（恒假，合法 SQL），空交集直接传空列表即可。
- 药品账簿四属性口径（与查看明细帐页签 chaKanMxZ.handleYaoPinZbField 一致）：基药=qiTaSx 第12位；重点监控=卫材(yaoPinLx=4)看 qiTaSx2 第1/5位、其余看 qiTaSx 第41/42位；抗生素=kangShengSXj>0；药品种类=yaoPinLx 字典。null 归"否"。

## 已知环境坑

df-web-yaoku 等仓 `yarn install --frozen-lockfile` 常被私服 `@df_scope/df-ui-*.tgz` 404 阻断（DFHIS-32205、DFHIS-32221 同因）。替代验证：vue-template-compiler 编译 SFC 模板 + @babel/parser 解析 script（借 df-web-main 的 node_modules）+ 纯函数抽 util 后用 Node 直接跑行为断言；build/截图证据留缺口并注明 owner。

## 关联

- 流程/交付：`yunxiao-requirement-archiver`；环境：`dfhis-company-environment`；单测规范：`dfhis-frontend-unit-test-guide`（无 jest 设施仓按 DFHIS-32205 先例用上述替代验证）。
