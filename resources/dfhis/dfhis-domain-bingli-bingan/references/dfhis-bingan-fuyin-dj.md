---
name: dfhis-bingan-fuyin-dj
description: >
  DFHIS 病案复印登记链路口径（DFHIS-33089 广丰区人民医院）。用于病历复印记录/复印登记查询/复印项目字典、
  fy_fuyindj/fy_fuyinmx/fy_fuyinxmzl 表链、df-mic-bingan FuYinController/FuYinDjService、df-web-bingangl
  /bing-an-fu-yin 与 /fu-yin-yi-lan-biao 两页、ba_bingrenjbxxshenhebz=2已编目患者范围、
  病案新页面门户菜单四件套、152/151 未发布时本地 jar+devServer 混合验证的需求或排障与复验。
  触发词：复印登记、病历复印、复印项目字典、已编目、shenhebz、fy_fuyindj、复印一览表、手工登记、手工录入、登记来源、laiyuan、
  复审返工、df-autocomplete、df-select allow-create、院区授权交集、LEFT JOIN LATERAL、FastJson 00:00:00。
---

# DFHIS 病案复印登记（DFHIS-33089）

> **增量（2026-12-09，DFHIS-33494 广丰区人民医院）**：复印记录支持手工录入，已推送需求分支并转「开发测试」，首版经独立只读复审与 Chromium 边缘用例压测打回 5 项 P1、5 项 P2，已追加加固提交（后端 `aa13504f`、前端 `6d737ac4`）；152 和广丰环境还没有执行 9 列 DDL、没有部署新包，真实门户复验待发版后做。事实来自该单 `delivery-comment.md` 与 `review-fix-comment.md`（会话自述，评审没有读工位源码）。**发布状态（同日 16 点后，该单 `CONTINUITY.md` 自述）**：已隔离 `cherry-pick -x` 合入 16.1 `RC_2.16.1_250514`——`df-mic-bingan` `0833a5de..2a49d133`（patch-id 精确匹配，16.1 副本上 48/48 JUnit 通过）、`df-web-bingangl` `c72c636d..955a6cc7`（Node 单测 + ESLint 0 + `yarn build` 通过），`ls-remote` 回读一致、钉钉群通知已发，合并后最终测试结论评论 `24920762`。合的是 16.1 而非 SP20（广丰线是否另合未见记录）；DDL 执行、新包部署与真实门户复验仍未做。下面「手工登记双来源」一节为本次新增，其余是 DFHIS-33089 首版交付口径。

## 手工登记双来源（DFHIS-33494）

- **来源列**：`df_bingangl.fy_fuyindj` 新增 `laiyuan char(1) not null default '1'`，`'1'` 是从 HIS 选患者（存量记录都是它），`'2'` 是手工录入。另加 8 个手工患者列：`huanzhezjlx`、`huanzhezjhm`、`nianling`、`xingbie`、`shangjiah`、`chuyuanks`、`ruyuanrq`、`chuyuanrq`。
- **保存分流**（`/fuYinDj/save`）：HIS 登记照旧校验「已编目」（`shenhebz=2`），8 个手工列落 `NULL`；手工登记不查 `ba_bingrenjbxx`，改为强校验住院号、姓名必填，字段长度，日期格式，出院日期不早于入院日期；归属院区 `yuanquid` 在 `shuJuQxApi.getYuanQuList()` 的授权集合内确定，不在集合内就拒绝。
- **读取分流**（`/fuYinDj/getPage`、`/fuYinDj/getById`）：左连接加 `d.laiyuan <> '2'` 隔离，取值写成 `case when d.laiyuan = '2' then d.<手工列> else p.<HIS列> end`。列表不返回证件号码，明细才给。
- **字典**：证件类型 `10066`（默认居民身份证），性别 `10008`；明细页按 `10066` 把 HIS 病案库的证件类型代码（如 `1`、`01`）转成中文名称。
- **顺带修的样式坑**：`.df-row` 的伪元素在 flex 布局下会让每行第 3 列换行，弹窗改三列布局时要去掉。
- **首版被独立复审打回的 10 处（错误做法 → 加固做法）**：
  1. **出院科室输入框（P1）**：`@df_scope/df-ui@1.7.550` 的 `df-select` 开 `allow-create` 后，输入老系统科室名直接失焦会被清空，科室列表为空时也无法创建。加固：改用 `df-autocomplete`，可下拉选本院科室、自由输入失焦后保留、空列表照常录入，带 `maxlength`。
  2. **院区归属（P1）**：直接取人事档案里的职工院区，没和授权院区列表 `yuanQuSelectOptionList` 取交集，跨院区账号会一直报无权或写错院区。加固：按「筛选院区 → 当前登录院区 → 激活院区 → 职工院区」取值并与授权院区取交集；多院区授权时在手工登记弹窗显式给「所属院区」下拉，切换后刷新科室，单院区保持原布局。
  3. **数值与长度校验（P1）**：前端 `Number(val) < 1` 放行小数和 `NaN`，后端 `integerValue` 遇 `10.5` 抛异常后静默回退成 1。加固：前后端统一严格正整数；金额去空格、限两位小数和 `numeric(10,2)` 上限；电话、证件号、备注等按 `fy_fuyindj` 实表列宽在前后端同时限长。
  4. **关联病案主表出重复行（P1）**：152 实库 `ba_bingrenjbxx` 在 `(hisbrzyid, yuanquid)` 上没有唯一约束，直接左连接会让列表和明细重复。加固：改 `LEFT JOIN LATERAL (... WHERE d.laiyuan IS DISTINCT FROM '2' ... ORDER BY (p.shenhebz = 2) DESC, p.binganbrxh DESC LIMIT 1) p ON TRUE`（152 PostgreSQL 14.8 上执行通过）。
  5. **并发竞态（P1）**：查看明细、加载科室的慢请求晚到会覆盖当前患者明细或当前院区科室。加固：`showDetail` 加 `detailSession` 守卫，`loadDepartments` 加表单会话与科室会话双重守卫。
  6. **日期带 `00:00:00`（P2）**：`dfcore` 配置的 FastJson 日期格式是 `yyyy-MM-dd HH:mm:ss`，列表「复印日期」列和 Excel 导出会带出时分秒。加固：后端把 `java.sql.Date` / `Timestamp` 归一成 `yyyy-MM-dd`，前端 `formatDisplayDate` 用正则直取、不经时区换算；`INSERT` 与日期筛选改 `SqlParameterValue(Types.DATE, ...)` 原生绑定。
  7. **其余收口（P2）**：院区直接复用 `RequestContextUtil.getYuanQuId()`；字典 `10066` 补国标兜底映射，空响应不锁死重试；手工模式「本人」关系在患者姓名为空时不清空已填委托人；导出超 10000 条给提示并补异步 `.catch`。
- **证据边界**：首版后端单测 35 条全过；复审加固后后端 48 条、前端单测、`eslint`、`ui-spec-review`、构建全过（会话自述）。浏览器实测用的是真实编译产物，但 `/api/mic-bingan/fuYinDj/*` 仍是本地仿真响应，没有连真实后端和库。


2026-11-08 交付：`df-mic-bingan` `feature-DFHIS-33089` @98125f60、`df-web-bingangl` `feature-DFHIS-33089` @8196f7b。数据变更补三张业务表、登记号序列、24 条字典种子。**152 的 mic-bingan 镜像与 /apps/20 静态包尚未随本轮发布**，开发测试复验前先确认发版，否则 UI 复验走下文混合验证栈。

## 业务口径

- **患者范围**：`df_bingangl.ba_bingrenjbxx.shenhebz=2 = 2`，即病案「已编目」（枚举注释：已审核=已编目，HIS 已归档）——需求里说的「已归档 guidangbz=4」落库就是 shenhebz=2，别按字面找 guIdangbz 字段。服务端保存前对该状态二次校验。
- **复印项目字典门禁**：保存仅接受启用状态的字典项；主表/明细以**字典名称**落库（非 id）。停用项提交会被服务端拒绝——复验报「非法字典项」先查字典 tybz。
- **事务**：主表+明细同一 Spring 事务（JdbcTemplate 直写）；登记号取序列 `fy_fuyindj_dengjih_seq`（起始 443832，8 位补零显示如 0000443832），列上 unique 约束兜底。

## df-mic-bingan JDBC 契约坑（runtime 才暴露）

- JdbcTemplate 读列名是**大写**；前端传参日期要 `?::date` 显式转型；前后端 `id` 字段契约不一致会在保存/明细静默错位。改该仓 SQL 时三处一起核，别只对一处。

## 病案新页面门户菜单四件套（缺任一项菜单不显示）

152/医院环境新加业务页面，数据变更要同时补齐：

1. `gy_caidan` 菜单（2 条：复印登记查询 + 复印项目字典，yingyongid '200101'）；
2. `gy_gongneng` 功能记录（xitongid varchar(2) '20'）；
3. `gy_jueseqx` 病案管理角色权限；
4. 种子幂等 `INSERT ... SELECT ... WHERE NOT EXISTS`，caidanid 固定值，重复执行跳过。

本轮 152 就缺后三项——门户菜单不显示时按四件套逐项回读，不要只查前端路由。

## 未发布时的混合验证栈

151:8015 真门户登录 + sessionStorage `devDebug=test` 与 `df-web-bingangl=http://127.0.0.1:8005/` 挂本地子应用 devServer + `page.route('**/api/mic-bingan/fuYinDj/**')` 转发到本地 bootJar(127.0.0.1:8080)。完整脚本已收进 `dfhis-e2e-reuse` `scripts/DFHIS-33089/e2e/`（setup.js 登录/路由配方 + verify-main-flow.js 主流程）。发布后复验要撤掉 route 转发改打真实接口。

## 边界（复验时注意）

导出按钮随前端构建但未做 E2E 下载验证；截图患者为 152 合成测试患者。

## 关联

- push 显式 refspec 与 upstream 陷阱：`yunxiao-requirement-archiver` `references/delivery-workflow.md` Commit and push 条。
- E2E 脚本索引：`dfhis-e2e-reuse` `references/keepers.md` DFHIS-33089 行。
- 病案角色/菜单表链通用规则见 `dfhis-bingan-fuyin-stack` 类记忆与 `dfhis-menu-iframeview-blank`。
