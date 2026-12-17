---
name: dfhis-dongtaicx-getshujulist-slow-sql
description: 门诊医生站西成药处方药品动态查询 getShuJuList 耗时 4~5 秒的慢查询排查与纯数据变更提速（动态查询配置 SQL 改写、ANALYZE、清 Redis 缓存键、EXCEPT ALL 等价验收、已废弃方案）；也用于改 gy_dongtaifwpz／gy_dongtaitjpz 配置行（公用药品产地价格）的复核返工——64 列 xiaojiageid 被冲掉、别名模式跟规格／跟名称丢行须三表逗号 FROM、gy_canshu 多租户 tenantid、等价基线取标准库而非本环境原配置（DFHIS-33519）
---

# 门诊医生站药品动态查询 `getShuJuList` 慢查询（DFHIS-33519）

## 场景

15.3 线 199 测试环境门（急）诊医生站开西成药处方，药品动态查询 `/api/winbff-jichufw/DongTaiCx/getShuJuList` 等 4~5 秒。

取证顺序（可照搬）：SkyWalking GraphQL 看单笔耗时分布 → 199 PG `pg_stat_statements` + 动态查询配置／视图原文快照 → 只读等价回归 → 独立复核 → 备份后原子执行 → 清缓存 → 门户与 SkyWalking 复测。

耗时分布：多笔 3987~4335ms 里 98.8% 在 `ykf-jichuyw` 的两条顺序 PG 查询（`count(1)` 约 2142ms + `LIMIT 20` 约 2104ms）；补价 10ms、网关 + BFF 19ms ⇒ 慢在后端 SQL，不在前端与网络。

## 四重根因

1. 配置 SQL 里 `V_GY_YaoPinKCZT2` + 冗余 `GY_YAOPINMCCD` + `SELECT DISTINCT`／`VOLATILE` 函数阻断下推，约 86 万次循环探测。
2. `gy_yingyong` 没有统计信息（`pg_stats=0`）。
3. 门诊 3 条「门药使用*」条件 `x.yingyongid` 散落在 4 路 `OR` 里，没命中 `gy_yaopinyqyydy` 索引。
4. `DongTaiCxUtil.getList` 的 `count(1)` + `LIMIT 20` 双查放大。

## 正确做法（本单终版交付形态）

- **零代码、纯数据变更**：单 Schema `df_zhushuju`，只改两类配置行——`gy_dongtaifwpz`（主配置 SQL 两行：`公用药品产地价格`、`公用药品产地价格_开单使用`）与 `gy_dongtaitjpz`（服务条件：`门药使用`／`门药使用中药颗粒`／`门药使用非中药颗粒` 各两行、`要求有库存数量` 一行）。核心改法：绕开 `V_GY_YaoPinKCZT2` 视图，改用索引驱动的 `LEFT JOIN LATERAL` 直读 `gy_yaopinmccd`、`yk_kucun1`、`yf_kucun1`、`gy_kucunbky`、`gy_yingyong` 及受参数「公用_是否启用预占库存」控制的 `yf_yizhusqd`（`baozhuangliang` 用 `NULLIF(..., 0)` 防除零，`yishouwfsl` 用 `COALESCE(..., 0::numeric)`）；条件配置前置等价超集条件 `AND x.yingyongid IN ('{XIYAOYYID}', '{CHENGYAOYYID}', '{CAOYAOYYID}', '{WEICAIYYID}')`（不影响「病药使用」及多药房 `XIYAOYYIDS`）。终版 7 条语句（6 条 `UPDATE`，影响行数 1、1、2、2、2、1 共 9 行）+ `ANALYZE df_zhushuju.gy_yingyong;`，主配置输出 64 列。首版是 5 条 `UPDATE` 共 8 行、63 列，经复核返工（见下节）。过 `check_data_change.py`（`--release-file` 与 `--work-item` 均退出码 0）门禁。
- **发版范围提示**：脚本只更新标准行（`gexinghbz = 0 AND tenantid = '0'`），医院若有 `gexinghbz = 1` 的个性化动态查询副本需单独核对；医院开启 `isYuZhanKc=true` 后会路由到兄弟配置「公用药品产地价格_临床」，遇同类慢查询按本方案治理。
- **落库后必须清 Redis**：`192.168.199.102:6379` DB 0 的 4 个旧键 `DEL`——`GONGYONG:DONGTAIFWPZ:公用药品产地价格`、`GONGYONG:DONGTAITJPZ:公用药品产地价格`、`GONGYONG:DONGTAIFWPZ:公用药品产地价格_开单使用`、`GONGYONG:DONGTAITJPZ:公用药品产地价格_开单使用`；或在主数据「动态查询维护」点「清除缓存」。接口再调用时自动按新 SQL 重建（TTL 约 43100 秒）。不清缓存＝改了 SQL 也不生效。
- **等价性验收**：结果双向 `EXCEPT ALL = (0, 0)`（首版按 199 原库 63 列，终版 64 列）、原排序与筛选全保留；覆盖 12+1 场景（含 152 库 2680 条未发 `yf_yizhusqd` 的预占关闭分支、100 条动态条件 `LIMIT 0` 全通过）。**等价基线别只取本环境原配置**，见「复核返工点」口径 1、3。
- 效果：首版 3987~4335ms 降到 **136ms**（两趟 PG 48ms + 65ms）；终版 64 列在 199 门户复测 `注射` 213ms、`ZSY` 184ms、`跟规格-注射` 186ms、`跟名称-注射` 378ms（该单自述）。
- 执行前把配置行整表备份成 JSON；执行、`ANALYZE`、`pg_stats` 行数回读（0 → 47）与 Redis 键回读都要留证据。

## 复核返工点（首版交付后被复核评论 `24942753` 打回 4 条 P0，回复 `24946273`）

**场景**：首版按 199 变更前的配置原文改写，63 列双向 `EXCEPT ALL=(0,0)`、独立复核 `APPROVE` 后已落库 199 并交付。复核指出：199 原库的配置行在 2026-08-18 被改过，是历史分叉写法；首版沿用它，对本环境原文等价，但面向 15.3 全网发版有 2 条真风险（第 1、4 点），另 2 条经 199／152／136 三套库实证为等价或不应加回（第 2、3 点）。

| 复核点 | 错误做法（首版） | 正确做法（终版） |
| --- | --- | --- |
| 结果列数 | 以 199 原库的 63 列为准，没带 `d.xiaojiageid` | 主配置 `公用药品产地价格` 输出 64 列：`LATERAL d` 内 `c.jiageid AS xiaojiageid`、外层 `SELECT` 末尾补 `d.xiaojiageid`；`YIBAODJ` 改标量子查询防重复代码扇出 |
| 别名模式 | 沿用 199 的 `LEFT JOIN GY_YAOPINZBM b ON b.jiageid = a.jiageid` | 改回三表逗号 `FROM df_yaokufang.GY_YAOPINZBM b, df_yaokufang.GY_YAOPINMC e, df_yaokufang.GY_YAOPINMCCD a` + `WHERE 1 = 1 [WHERE]`，`LATERAL d` 内补 `a.zuofeibz = 0` |
| 多租户 | `gy_canshu` 子查询只按 `canshuid` + `yingyongid` 取参数 | 补 `AND cs.tenantid = a.tenantid`（对齐 136 标准库） |
| `_开单使用` 的「要求有库存数量」 | 只改主配置 SQL，条件行没对齐 | 增补 `UPDATE df_zhushuju.gy_dongtaitjpz`：`AND ((a.JiaGeId=d.JiaGeID And (d.KuCunSL > 0) And (d.ShiYongPL <> '0')) or coalesce(a.zibeibz,0) = 1)`（199 判库存＋使用频率，152 只判 `d.JiaGeID is not null`） |

- **63 列为什么是坑**：`DFHIS-30907` 已随 `15.3_SP18_260722` 发布，152 开发库与 `df-mic-yaokufang` `DongTaiCxController.java` 靠 `XIAOJIAGEID` 从 `yf_kucun2` 取近效期批次实价；脚本不带该列发到 SP18+ 医院，会把这个能力冲掉。
- **写死 JOIN 为什么是坑**：动态查询把服务条件拼进 `[WHERE]`，`取通用名_别名跟*`／`取商品名` 各别名模式对 `a`／`b`／`e` 的关联条件不同。199 的别名模式是 `3=跟产地`，所以没暴露；152 是 `2=跟规格`（前端缺省也是 `2`），写死 `b.jiageid = a.jiageid` 实测「跟规格」丢 21%~25%、「跟名称」丢 34%~36% 别名行（该单自述）。
- **不应加回**：152 原版把 `a.{SHURUMLX} like ...` 写在 `LEFT JOIN LATERAL (...) d ON TRUE` 内部——不滤主结果行，反而让「按别名搜到、主表输入码不匹配」的药 `d.KUCUNSL` 变 `NULL`；关键字过滤实际由 `df-web-bui` 必拼的服务条件完成。
- **可照搬的口径**：
  1. 改配置行（`gy_dongtaifwpz`／`gy_dongtaitjpz`）先拿 199 变更前原库、152 开发库、136 标准库（本地标准库环境，见 `dfhis-company-environment`）三份原文和目标线源码做差，不只对本环境原文做等价——对本环境原文等价＝把别的需求已发布的能力冲掉。
  2. 等价回归覆盖全部别名模式（`跟产地`／`跟规格`／`跟名称`／`取商品名`）与两套配置（主配置、`_开单使用`），别只测复现场景（199 只测 `跟产地` 就没暴露）。
  3. 对照基线写进证据件：152 开发库的配置行本身可能带缺陷（旧版 `LATERAL` 内 `a.jiageid = b.jiageid` 错取大规格库存），拿它当基线会出预期内差异，应对照标准视图 `v_gy_yaopinkczt2` 或 136 标准库配置。
  4. SQL 每改一版就重跑并覆盖证据件，交付前核对证据件里的字符数等于终版（本单落盘件没对上，见「证据边界」）。
  5. 终版 13,296 字符（13,837 字节），贴近「数据变更」字段 16,000 字符上限；再长须走超长例外，见 `dfhis-data-change-sql`。

## 已废弃方案（别再试）

1. 只删冗余 `GY_YAOPINMCCD`：仍约 1.3 秒，视图内 `DISTINCT` + `VOLATILE` 仍阻断下推。
2. 用 `LATERAL` 直调 `v_zhuyuanqinglingwf_chandijg`：空串时退化到 7.2 秒，且 199 上该视图误指旧表 `gy_yaopinmccd_0513`。
3. 走 `xiaoguigejgid` 列快捷路径：199 库该列全为空。
4. 跨 Schema 重建 `df_yaokufang` 视图／函数：权限与全院依赖波及风险高。

## 已排除

检查治疗动态查询（65~129ms，正常）；前端没防抖或并发轰炸（`df-ui` 300ms debounce + `df-web-bui` `cancelCurrentPending()`）；无守卫的 debug 日志（15.3 已加 `log.isDebugEnabled()`）；补价 `getJiaGeByList`（10ms）。

## 证据边界

- **现状（2026-12-10 15:50 止）**：首版 14:55 在 199 落地并复测到 136ms；复核返工后的终版 15:40~15:50 二次落库 199、重清 4 个 Redis 键，云效「数据变更」字段与磁盘 SQL 逐字一致，回复评论 `24946273`。状态 `开发测试`，负责人 userId `665ffde22067c6f595f49ef1`。纯数据变更，无发布线代码，未在正式发版线执行，未做发版后现场复测。
- 只在 199 实库落地；152、136 只做只读对照。其他医院的配置行是否同文未核，换环境前先比对原文。
- **记录与证据件不一致（评审直读）**：`evidence/sql-verification-dual-199-152.json` 落盘于 15:44:10，`sql_chars 13017`、`all_pass:false`——199 的 12 组全过；152 的 9 组里 4 个别名模式场景（对照「152 原版 64 列」）对称差异 168／532／38／124 行，`开单使用-门诊注射` 差 158 行。该件早于终版（13,296 字符，多出「要求有库存数量」那条 `UPDATE`）；CONTINUITY／PRD／回复评论所称「终版对照标准视图 `v_gy_yaopinkczt2` 全 0 差异」在工单目录内没有对应证据件，属该单自述。PRD §8.3「全部 6 条语句」与 CONTINUITY §5「5 条 `UPDATE` 共 8 行」也是首版数字，未随终版刷新。
- `evidence/live-199-portal-verify.json`（15:47:33）评审只直读了前两组：64 列、含 `XIAOJIAGEID`、449 行、213~234ms；其余 10 组、SkyWalking 复测、Redis 键回填为该单自述。
- 评审直读：终版 SQL 全文、回复评论全文、CONTINUITY 与 PRD §8.4／§9；未复跑任何 SQL、未连库。`DongTaiCxController.java` 对 `XIAOJIAGEID` 的依赖、`15.3_SP18_260722` 线配置、别名丢行比例均未直读。
- 复核评论 `24942753` 原文未归档到工单目录，四条意见的内容取自回复评论的转述。
