---
name: dfhis-jj-zhuyuan-home-stats-full-pull-oom
description: df-mic-jj-zhuyuan 病历质控首页/统计类接口全表拉取致 OOM 的改造口径。用于 getRuChuYuanTj 聚合化、同仓同类接口排查（DRGS 整合、病历归档统计、预约病人统计、床位变动、留院/在院病人）、独立 Code Review 的 5 个 P1 返工点、四条发布线合并，以及跨仓同类隐患清单与后续工单 DFHIS-33492（df-mic-binglizk / df-bff-binglizk / df-mic-shengqingdan / df-web-binglizk）。触发词：jj-zhuyuan OOM、getRuChuYuanTj、pageSize=999999、pageSize=99999、全表拉取、首页统计慢、bingRenXx 入出院统计、appendYuanQuFilter、forEachBingLiGdTongJiBatch、findBingLiGdTongJiBatch、键集游标、HHH000174、15.3_SP19_ALL_1013、DFHIS-33492、404 回退实测、灰度兼容三态判据、showError:false 实测、真实门户 A/B、getPageKeShiQxs、getZuiJinQtQueXianShu、getJinRiQk、getBingLiZkDuoCiSsBr、chuangJianSjBegin、漏传 pageSize、静默截断、ORA-01795。
---

# df-mic-jj-zhuyuan 首页统计接口全表拉取致 OOM

> 来源：`DFHIS-33487`（2026-12-09，【南阳南石医院】优化病历质控首页入出院统计接口 `getRuChuYuanTj`，改为数据库聚合避免全表拉取引发 `jj-zhuyuan` OOM 重启）。
> **证据等级与边界**：工单 `CONTINUITY.md`、`commit-diff.patch`、`commit-diff-batch2.patch`、`merge-logs/{plan,test-summary}.tsv` 已直接核读；两批提交在 `feature-DFHIS-33487`（`8489b4f0…`、`efc45e2b…`），已 `cherry-pick -x` 合入 `RC_2.16.1_250514` / `release_2.15.3_250515` / `release_2.15.3_SP20_261013` / `release_2.15.3_SP19_tag_260830`（0 冲突、`patch-id` MATCH，四线定向单测 0 失败，引自记录，评审未复跑）。**运行态未验证**（`runtime_ui: not_verified`）：现场 `zy_bingrenxx` 行数、自定义索引、`cg5kr` 终止码待现场 DBA 补核；部署后须回归病历质控首页（`df-web-binglizk` `/apps/21/jichusj/homePage`）首开/切院区 4 项数字与 `jj-zhuyuan` 堆/OldGC 曲线。

## 1. 症状与根因形态

- 现场：南阳南石医院整院跑 `15.3_SP19` 线，`jj-zhuyuan` 镜像 `15.3_SP19_ALL_1013_10190936-2026.10.26…`；病历质控首页打开即触发 `POST /jj-zhuyuan/bingRenXx/getRuChuYuanTj`，服务 OOM 重启。
- 根因形态（同仓自查照此找）：`pageSize=999999` / `99999` 全表拉实体 + 非 `@Transactional(readOnly = true)` 事务 + 床位排序 + 内存多遍 `stream()` 计数；或两张表全量拉回内存做 O(N*M) 过滤。
- 客户线判定：镜像 tag `15.3_SP19_ALL_1013_10190936` 对应的 Git ref 候选为 `release_2.15.3_SP19_tag_260830`，合线前须用 Jenkins 构建记录核准（客户线对照见 `dfhis-company-environment/references/customer-release-lines.md`）。

## 2. 首批修法：单条只读聚合

- **错误做法**：`setPageSize(999999)` 查全部 `ZY_BingRenXx` 实体后在 Java 里数。
- **正确做法**：库侧一条只读 SQL `COALESCE(SUM(CASE WHEN … THEN 1L ELSE 0L END), 0L)`；QueryDSL 写法 `new CaseBuilder().when(cond).then(1L).otherwise(0L).sum().coalesce(0L).asNumber().longValue()`，仓储方法标 `@Transactional(readOnly = true)`，非法时间窗抛 `IllegalArgumentException`。
- 取 `Tuple`：`Object raw = tuple.get(index, Object.class)` 判空后 `Math.toIntExact(((Number) raw).longValue())`（溢出、小数、非数字 fail-fast）。
- 院区权限为空：`getYuanQuList()` 先 `CollectionUtils.isEmpty` 判空短路返全 0，再 `Objects::nonNull` / `StringUtils::hasText`（不 `trim`）/ `distinct()`；清洗后为空同样返全 0。**不要 `.orElseThrow()`**（无权限用户直接 500）。
- 类结构保持可测：默认 public 无参构造器、零 `Clock` 字段、service 方法不加事务；时间经包级重载 `getRuChuYuanTj(String yuanQuId, Clock clock)` 注入。
- 在院状态枚举用 `com.df.cbhis.mic.jj.zhuyuan.enums.ZaiYuanZtEnum`，不是废弃的 `common.enums.ZaiYuanZtEnum`。
- 院区 `OR` 分片（`OracleHelper.resolveOracle01795`，1050 个 ID 一片）经 `TenantParseUtil.parseSql` 租户改写后，须用 JSqlParser AST 断言外层括号仍在——预剪枝 `OR` 丢括号会变成全院统计。
- WHERE 预剪枝：`quXiaoRyBz=0 AND <院区谓词> AND (zaiYuanZt=0 OR (yuChuYrQ>=todayStart AND yuChuYrQ<tomorrowStart))`，日期窗口左闭右开。

## 3. 二批同仓排查与独立评审返工点

用户在首版交付后显式指令：代码 review，一次性排查同仓类似问题一起修复，再提交推送并合并 16.1 / 15.3 / SP20 / SP19。二批改 17 个文件，独立 Code Review R1 判 0 P0 / 5 P1，修后 R2 0 P0 / 0 P1。这 5 项即同类改动的评审清单：

1. **`appendYuanQuFilter` fail-closed**：调用方显式传入全空/纯空白院区集合时，清洗后为空不得静默省略院区条件（会跨院区泄漏）→ `Expressions.ONE.eq(Expressions.ZERO)`；`OracleHelper` 返回 `null` 同样 fail-closed。单院区走 `eq`，多院区走分片。
2. **`forEachBingLiGdTongJiBatch`（病历归档统计）**：
   - 归档统计由「`pageSize=99999` 全量 + 深分页」改为按键集游标 `(bingRenZyId, guiDangMxId)` 每批 1000 分批（`findBingLiGdTongJiBatch`，首页两个游标传 `null`），避免深 OFFSET 漂移与 O(N²) 扫描；游标条件 `(zyId > ? OR (zyId = ? AND mxId > ?))` 经租户改写后保留外层括号；LEFT JOIN 的 `tenantid` 写在 `ON` 而非 `WHERE`。
   - 服务层复制入参并统一校验当前用户授权院区（权限接口只调一次，不信任也不修改调用方传入的院区集合）。
   - `DO_GuiDangTjCxCs.chuYuanSjBegin/End` 与 `DO_BingLiGdCxCs.yuChuYuanSjBegin/End` 字段名不同，`beanConverter` 不会带过去，必须显式映射，否则日期过滤静默丢失。
   - 节假日 RPC：已提交/已接收/已审核的记录固定无延迟，跳过并按时间戳去重，每批只调一次（原先每条记录一次）。
3. **DRGS（`DrgsZhengHeServiceImpl` + `ZyBaBingRenFjXxDslRepository`）**：9 列投影 + `EXISTS` 替代「`999999` + `99999` 两张表全量实体拉取后内存 O(N*M) 过滤」；只给单边日期、或只给禁用 `chuLiBz` 前缀这类低选择性条件 → fail-closed（防空扫）；`chuLiBz notLike` 改 `EXISTS`（替代无界全表 ID `fetch` + 裸 `IN`）；多值 `NOT IN` 分片必须 `AND` 连接（`x NOT IN (A∪B)` 等价于 `x NOT IN A AND x NOT IN B`）；留院/在院病人只取 `bingRenZyId` 单列。
4. **3 处仓储 `hasText` 统一**：院区过滤口径一致。
5. **归档统计改键集游标分页**（同第 2 项）。

同批一并处理：预约病人统计 `countYuYueBrTongJi` 复用同一过滤条件在库侧单条聚合（替代拉 5000 条预约 + 住院全字段实体 + 重复 RPC，总数 0 短路）；床位变动数量改库侧 `COUNT`（顺带修 `.from()` 缺失与谓词被丢弃）；留院病人改单列投影 + 库侧 `COUNT`；空入参/空页短路返空 `DTO_PageData`，不 NPE。

- `HHH000174` 告警：判非空白文本改用 ANSI 写法 `Expressions.stringTemplate("trim(both ' ' from {0})", path).length().gt(0)`（兼容 PG / Kingbase / Oracle），四线测试日志该码计数均为 0。会话只留了计数，未留告警原文；按 Hibernate 通行含义该码是「分页与集合抓取同时出现、改为内存分页」告警，与 `trim` 写法的因果关系未核实，引用时别当定论。

## 4. 构建、测试与四线合并事实

- 构建：Gradle 6.8.3 + Zulu JDK 8，`-x generateGitProperties --offline`；仓外 `isolate-broken-tests.init.gradle` 排除存量坏测试 `FeiYongControllerHzByConditionsSupplementTest`（RC 与 SP20 都有，见 `dfhis-java-unit-test-guide`），15.3 线另隔离 `BingRenXxChangeAuditTest`；`JjZhuYuanFeignRegistrationTest` 2/3 失败是存量 Feign 扫描断言，与改动无关。
- 四线差异要预判：新增 `import com.querydsl.core.Tuple;` 的落点避开 SP20 的差异行（`ZyBingRenXxDslRepositoryImpl.java` L13），否则只读 cherry-pick 会冲突。
- 各线定向测试类数不同（16.1 12 类 66 / 15.3 11 类 65 / SP20 10 类 63 / SP19 6 类 52，均 0 失败），记录未说明类数差异的原因，核对合并完整性以 `patch-id` MATCH 与 `ls-remote` 为准。
- 合并前先对四条远端线做只读 `cherry-pick` / `merge-tree` 兼容核验并留档；两批提交按 `cherry-pick -x` 各自落入目标线，未压成一条。

## 5. 跨仓同类隐患与后续工单 DFHIS-33492

**三线合并（2026-12-09 当日收尾；取自该单 `CONTINUITY.md` §2 与 `his-release-merge/20261209/logs/push-readback.txt` 的记录，技能评审未复核远端 tip）**：四仓各合入 `RC_2.16.1_250514`（16.1）、`release_2.15.3_250515`（15.3）、`release_2.15.3_SP20_261013`（SP20），共 12 个 pick；完备性口径＝12/12 无冲突标记＋文件清单 100% 覆盖＋零上下文 `patch-id` 逐一相等。SP20 线 `df-mic-binglizk` 有 1 处 import 冲突（`BingLiPfDslRepository.java`，只取 `java.util.Date`，并确认没带入 16.1 线世系）。合线后提交（顺序＝`df-mic-binglizk`／`df-bff-binglizk`／`df-mic-shengqingdan`／`df-web-binglizk`）：16.1 线 `84c1bb96`／`c771aea6`／`5058e213`／`0a6dae64`，15.3 线 `27be4315`／`546d056e`／`3b380ae1`／`d992ff14`，SP20 线 `43b398ec`／`c958b12b`／`13a3c4d3`／`0d16cffd`。**按线验证时用外部 `-I <名>.init.gradle` 隔离目标线存量坏测试，不改目标线文件**：`df-mic-binglizk` 15.3 线的 `BingRenCxServiceImplTest`、`df-bff-binglizk` 三线的 JDK 11 `aiqc/`；隔离后 `df-mic-binglizk` 16.1 与 15.3 各 17/17、SP20 12/12，`df-bff-binglizk` 三线各 12/12，`df-mic-shengqingdan` 16.1 15/15、15.3 与 SP20 各 14/14，`df-web-binglizk` 三线各 3 套件＋ESLint 0 error＋Node 18 构建通过。同仓各线用例条数不同（成因未核，推测是该线存量用例不同），**不要按条数对不上判漏合，以 `patch-id` 与文件清单为准**。跨线独立评审 `PASS`（0 P0 / 0 P1）；合并评论 `24908780` 与钉钉群通知已发。仍未触发 Jenkins 构建与环境部署；**`runtime_ui` 自 2026-12-09 15:41 起改为「新前端灰度兼容已在真实 152 门户实测、后端三服务未部署」**（见下「灰度兼容实测」段）；客户现场线 `15.3_SP19` 不在本次三线内，是否有意未合未核。

**灰度兼容实测（2026-12-09 15:39–15:41；取自该单 `CONTINUITY.md` §3、`testcases/testcases.md`、`ui-test/DFHIS-33492/reports/{ui-result.json,sandbox-run.json}`、`verify/{ui-result-baseline-152.json,152-db-exact-parity.json,verify-152-db-readonly.py}`；技能评审核过这几件的结构化字段，未读生产 diff、未复跑）**：152 的 Jenkins 未重触发（`web-binglizk-test` 当时固定在别的需求分支，后端 job 未获部署授权），改为在远程 Docker 沙箱（`dfhis-ui-sandbox:browserless-chrome121`，`root@192.168.1.10`，`allowMutations=false`）把新构建的 `df-web-binglizk` dist（10 个文件）同源挂到真实 152 门户 `http://192.168.1.151:8015/`，用**存量旧后端对新接口的真实 404** 验灰度兼容，不 mock 404；10/10 通过、`pageErrors` 0。可复用口径：

- **「404 再回退」按三态验**（凡 df-web 前端用 404 回退做前后端各自灰度都适用）：① 404——新接口入参正确（`chuangJianRqBegin/End` 补零、月末带 `23:59:59`）、页面无「接口不存在」弹窗文本、自动回退旧接口（`getList`）200 且入参同形、正常出图；② 200——注入实库聚合值，切甲／乙／丙级 3 次，回退调用 0 次；③ 500——回退增量 0（只对 404 回退，其他错误不回退，防故障放大）。下文「404 回退必须显式传 `{ showError: false }`」一条由 ① 坐实。
- **验「删掉定时轮询」时观察时长要盖过 2 个以上轮询周期**：10 秒轮询连续观察 26 秒、请求数 0。
- **修复前后用同一脚本做 A/B**：先在真实门户挂旧包跑一遍留基线（本例复现旧包错传日期别名、日期显示成 `2026-1-01`／`00:00:00`、`getZhiKongRsTj` 只回 1000 的截断），再挂新包；旧后端耗时（多次手术 90 行 1161～2804ms）同时留作部署后提速对比。
- **两处合计差 1 先核过滤口径**：对账结果里月度等级聚合合计 579、科室质控合计 578，差的 1 条来自脚本里两段参考 SQL 的过滤不同（月度只限有效记录且有创建时间，科室另限住院标志 `menzhenzybz = 2`），不是对账失败；生产 SQL 是否同口径未读 diff。
- **证据边界**：新后端三个服务未部署，其 200 路径是注入实库值验证的；`verify-152-db-readonly.py` 对账的是脚本里的参考 SQL（库内 `GROUP BY` 与逐行全扫逐桶相等），不是生产实现。部署后仍须复测线上耗时与 `/getYueDuBingLiDjTj` 真实 200。测试结果评论 `24910787`（`RICHTEXT`，700px 表格 + 4 张内嵌永久图）已发。

33487 二批只读排查时发现、当单未改码的同类点，已于 2026-12-09 另建 **DFHIS-33492**（【南阳南石医院】优化病历质控首页及关联手术/质控统计查询，消除跨仓全表拉取 OOM 与 10 秒无效轮询隐患；产品类需求，病历质控系统）。**已交付、当日已合入 16.1／15.3／SP20 三线、后端未部署（新前端灰度兼容已在真实 152 门户实测，见「灰度兼容实测」段；合线事实见本节「三线合并」段；2026-12-09 14:46 四仓各 1 条提交并推送 `feature-DFHIS-33492`，基于 `origin/RC_2.16.1_250514`；以下取自该单 `delivery-comment.md` 与 `push-readback.txt`，技能评审未读 diff、未复跑）**：四个代码工位 `df-mic-binglizk` / `df-bff-binglizk` / `df-mic-shengqingdan` / `df-web-binglizk` 的提交依次为 `b538bcd6` / `e121e155` / `bf42c9d2` / `38d2726`，本地与远端一致；验收口径为不改 `df-his-api` / `build.gradle` / 锁文件 / 表结构（`数据变更` 留空），四仓离线编译 + PG 与 Oracle 12c 的 HQL AST 校验 + `TenantParseUtil` 校验 + 单测；大白话评论 `24903455` 已发并回读。单测：`df-mic-binglizk` 17/17、`df-bff-binglizk` 12/12、`df-mic-shengqingdan` 15/15、`df-web-binglizk` 3 套件，前端生产构建通过。独立 Code Review 第 1 轮 2 项 P1（见下文「交付中的返工点」），修复补测后第 2 轮 `PASS`（0 P0 / 0 P1）。云效回写已落盘：交付评论 `24907390`（`MARKDOWN`，已回读），状态转「开发测试」并交接临床组；`服务端变更` 记 `df-mic-binglizk`／`df-bff-binglizk`／`df-mic-shengqingdan` 的 `feature-DFHIS-33492`，`客户端变更` 记 `df-web-binglizk`，`数据变更` 留空；仍未合客户线；`runtime_ui` 现为「新前端灰度兼容已实测、后端未部署」（见上方「灰度兼容实测」段；原记「待四仓部署后做浏览器与灰度验证」已部分完成）。该记录「已证事实」节已落盘、可直接复用的三条（评审未读 diff、未复跑）：

- 每 10 秒轮询却未渲染的页签是 `queXianTuTab.zuiJinQtQueQian`（`df-web-binglizk` `appId` 21，路由 `/jiChuSj/homePage` → `src/pages/jiChuSj/homePage.vue`），即下面 `homePage.vue` 清单里「删除」那条的具体位置。
- **404 回退必须显式传 `{ showError: false }`**：`@df_scope/df-utils/request.js` 默认在请求 404 时弹「接口不存在」框。前后端各自灰度时，前端对新接口（此处为月度聚合接口）调 404 后回退旧接口（`getList`）的调用点，都要带该选项，否则回退虽成功仍会弹框。凡 df-web 前端用「404 再回退」做灰度兼容，同样适用。
- `df-mic-binglizk` 初版 diff 复核出的 4 个加固点：`appendYuanQuFilter` 空集合 fail-closed（与第 3 节第 1 项同一模式，跨仓复现）、`getListBingLiPfMx` 空白就诊 ID 列表、`keShiId` 用 ANSI `trim`、`getYueDuBingLiDjTj` 透传 `yuanQuIdList` 并防临时表冲突。

该单当日有两个会话同时在途：14:01 按用户指令关闭会话 `term_bf431073…`（其已在 `df-mic-binglizk` 写了初版改造，`ptyKilled: true`），由接管会话独立复核加固；并发起因未核实。**证据等级**：下列隐患清单与目标修法取自该单需求描述（即 33487 会话的排查结论）；交付落点以本节首段的四条提交为准，技能评审未逐条比对 diff 与清单的对应关系。

**交付中确认的边界（独立 Code Review 第 1 轮检出 2 项 P1，交付说明记为已修复并补了回归单测；均未实机验证）**：

- **空入参短路要连返回值一起改**：分页接口对空住院 ID 集合 / 无权限院区短路时，空页对象里的 `list` 必须是空集合而不是 `null`（`ReturnDataUtil.emptyPageReturns` 的初始化），`ExcelUtils.ExportExcel` 也要能导出空列表。只加入参短路，会把全表拉取换成导出 NPE / 越界。
- **消除默认页长截断要按调用点清单改全**：首轮改了重点病人回查 6 处与 2 处诊断查询后，评审仍检出 `setRuYuanZd` 与 `getPageWeiJiZhiBrTj` 两处诊断查询漏改（同样只回 100 人）。做法＝先按被调 Feign / Repository 方法名列全调用点再逐处改，评审专查漏改点。
- 同批落地的大结果集边界（交付说明自述）：`findByBingRenZyIdList` 空入参短路并按 500 分片防 `ORA-01795`；不分页导出加 50000 上限，且不篡改调用方传入的分页参数。

隐患清单（`df-mic-binglizk` 接口前缀均为 `/lc-binglizk/bingLiPf/`）：

- `df-mic-binglizk`
  - `getPageKeShiQxs`：全表拉 `blzk_binglipfmx` 后内存聚合，`getPageListBingLiPf` 忽略 `bingLiPfIdList` 致计数失真 → 单条只读 `GROUP BY`（有效记录、授权院区、日期范围）。
  - `getZuiJinQtQueXianShu`：明细全拉、重复写 `tmp_foreignkey`、裸 `IN` 绑定参数超 32767 报错、出参带明细大数组 → 单条只读 7 天条件计数。
  - `getZuiJinQtGuiZeLxQueXianFbs`：无关 5 表/视图关联 + 全表 `COUNT(*)` → 单条只读 `GROUP BY` 规则类型。
  - `getPageKeShiZkTj`、`getZhiKongRsTj`：1000 条静默截断；后者单边日期 NPE → 库侧聚合。
  - `getList`、`getListBingLiPfMx`、`getYunXingZkBrZyIdList`、`getPageBingLiPf`、`getPageListBingLiPf`：缺有效记录与院区 fail-closed 过滤、`TMP_ForeignKey` 重复、冗余裸 `IN`、无界查询 → 补过滤与安全边界；新增月度病历等级聚合接口供首页折线图。
- `df-bff-binglizk`
  - `ShouShuBrReq` 手术起止时间缺 `@NotNull`、服务层不防空（`getPageShouShuBr`、`shouShuBrExcelDaoChu`）→ 入参校验 + 服务层防空。
  - `getJinRiQk`：拉全量对象 + `O(N*M)` 补全诊断/文书明细 → 轻量计数路径。
  - 重点病人查询调 `bingRenXxApi.getBingRenXxByConditions` 漏传 `pageSize` → 只回 100 人（静默截断）→ 分批拉取 + `Map` 索引关联。
  - `setYuanQu` 权限空集合、`getPageYunXingZhiKongBr` / `getPageGuiDangZhiKongBr` 空列表不短路 → 先判空短路。
- `df-mic-shengqingdan`
  - `ShouShuXxServiceImpl.getBingLiZkDuoCiSsBr`、`duoCiSsBrDaoChuExcel`：两处 `setPageSize(99999999)`、N+1 逐人查询、循环内逐行调字典 RPC → 库内按患者聚合最早手术时间 + 分批窗口查询 + 字典一次加载。
  - `ShouShuXxDslRepositoryImpl.findListShouShuXx` 时间范围非必填（全表扫）；`findByBingRenZyIdList` 空入参、`IN` 列表超限（ORA-01795）→ 时间范围必填、空入参短路、`OracleHelper` 分片。
- `df-web-binglizk` `homePage.vue`
  - `getZheXianTuTabData` / `getZhuXingTuTabData` / `getkeShiZkTjTableList` 错传 `chuangJianSjBegin/End`（后端收 `chuangJianRqBegin/End`），日期过滤静默丢失；缺 `yuanQuId` 与月末 `23:59:59` 截止 → 改参并补齐；折线图优先调月度聚合接口，404 回退 `getList`。
  - 模板从未渲染却每 10 秒轮询 `getZuiJinQtGuiZeLxQueXianFbs`，且未在 `beforeDestroy` 清理 → 删除。

约束：不改 `df-his-api`、`build.gradle`、锁文件与表结构；旧前端入参别名在控制器层兼容，前后端可各自灰度。

排查提示（与第 3 节第 2 项同类）：

- **入参名不一致会让日期过滤静默丢失**（`…Sj` 与 `…Rq`、前后端别名、`beanConverter` 不映射的不同名）：查无界扫描先核后端实际收到的日期字段名。
- 分页型接口不传 `pageSize` 时按默认页长静默截断：调用方要么显式给页长，要么分批。

再遇病历质控首页慢/OOM 且 `jj-zhuyuan` 已部署 33487 修复时，先查 DFHIS-33492 是否已部署到该客户线，不要重复改 `getRuChuYuanTj`。

## 6. 云效回写

评论台账：SQL 只读取证 `24899661`、大白话 `24902559`、交付 `24901680`、二批加固与四线合并回执 `24903197`；`服务端变更` 记 `df-mic-jj-zhuyuan：feature-DFHIS-33487（已合入四线）`，`客户端变更` / `数据变更` 留空；状态 `开发测试`。
