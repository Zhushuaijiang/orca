---
name: dfhis-canshu-getlist-cache
description: 诊断或修改 DFHIS 参数接口 /gy-jichufw/canShuXxWh/getList 报 non null hash key required、服务端错误,请联系技术人员处理、请求体未传 yingYongId 的问题；也用于自动化测试/E2E 中“参数决定测试路径”的切换、改 gy_canshu 后 Redis 参数缓存不失效（GONGYONG:CANSHUXX、TTL=-1、Hash 值为 JSON 双引号包裹字符串 "\"1\""）或前端 IndexedDB window.db.tb_canshu（10 小时过期）缓存导致服务/页面仍走旧路径的排查与闭环处理。覆盖 CanShuServiceImpl 缓存键口径、空应用号只回退 00、整键 DEL GONGYONG:CANSHUXX:<canShuId>、his-param-consistency.mjs 快照/切参/校验/还原闭环。触发词：获取参数报错、getList、canShuXxWh、canShuZhi、non null hash key、yingYongId 未传入、读参数弹服务端错误、改 gy_canshu 后参数不生效、参数缓存不失效、参数决定测试路径、自动化测试切参数、GONGYONG:CANSHUXX、tb_canshu。
---

# 参数 getList 空应用号缓存键

来源：DFHIS-32574。病区医生站进入后立刻打开病人、读取参数「病历文书_禁止从外部获取数据_复制」时弹「服务端错误,请联系技术人员处理」。

## 已证实口径

- 接口 `POST /gy-jichufw/canShuXxWh/getList`，实现在 `df-mic-jichufw` 的 `CanShuXxWhController.getList` → `CanShuServiceImpl.fillCacheCanShuZhi`。
- Redis hash key 是**请求体** `yingYongId`，不是请求头 `YingYongId`。请求体应用号为 null/空串时 `RedisUtil.hGet` 抛 `java.lang.IllegalArgumentException: non null hash key required`，前端表现为服务端错误弹窗。
- 库路径 `fillCanShuZhi` / `candidateYingYongIds`：应用号为空时只查应用 `00`。不要改成读取请求头应用号，否则所有故意不传应用号的调用都会改口径。
- 应用号有值时取值顺序不变：应用 → 前 2 位系统号 → `00` → `defaultValue`。
- 病区医生站页面在 `df-web-zhuyuanysz`（`appId=10`，挂载 `/apps/10`），`App.vue` created 读复制参数。`src/utils/helper/getCanShuList.js` 在 `window.db.tb_canshu` 本地参数库未就绪时，必须提交已带应用号的查询列表，空应用号用 `00`。壳应用 `df-web-main` 有同样的本地库未就绪分支，DFHIS-32574 未改，遇到同类报错先查它。

## 修改时

- 错误做法：把请求头应用号塞进缓存键或读参请求；缓存读写直接把可能为空的 `yingYongId` 交给 Redis。
- 正确做法：缓存读写前把空应用号归一成 `00`，并在真正调用 Redis 前拒绝空 key；页面读取带 `currentYingYongXx.yingYongId`。
- 不改 `df-his-api`，不改构建文件，不改参数数据。

## 测试与验证

- 后端：`CanShuServiceImplTest` 补空应用号用例。df-mic-jichufw 存量 `ZiDongKsPzServiceImplTest` 曾缺 `setKaiDanSm` 挡住 compileTestJava（即使 `--tests` 单类），临时挪走跑完再还原的做法见 `dfhis-java-unit-test-guide`。
- 前端：查询体组装是纯函数，**不能和 Vuex store 放同一模块**，否则 import 即连带拉起整个应用，单测崩；拆到独立 utils 模块后按 `dfhis-frontend-unit-test-guide` 写 spec。

## 改 gy_canshu 后 Redis 缓存不失效（GONGYONG:CANSHUXX，TTL=-1）

- **场景**：直接 `UPDATE df_zhushuju.gy_canshu`（改参数值或新增参数行）后，HIS 服务读到的仍是旧值——参数端点 paramList 继续返回旧 `canshuzhi`；业务侧若对旧值做 JSON 解析，会走 fail-closed 分支**连 SQL 都不执行**，表象像「数据不存在/功能没数据」而不是「缓存陈旧」。
- **根因**：`ParamQuery.query("00", …)`（dfredis-spring-boot-starter `com.df.cbhis.redis.utills.ParamQuery`）先读 Redis hash `GONGYONG:CANSHUXX:<参数名>`，field=yingYongId，**TTL=-1 永不过期**；DB 变更不会自动失效缓存，**重启服务也不清**（值在 Redis 里）。
- **错误做法**：只 UPDATE 数据库就宣布「参数已生效」或「已回滚」；或看到接口返回旧值就再改一遍库；或指望重启服务刷新。
- **正确做法**：改完参数在 Redis（152 `192.168.1.154:6379`）`HDEL GONGYONG:CANSHUXX:<参数名> <yingYongId>`（保守可 DEL 同族键），下次读取自动从 DB 回填；**回滚 SQL 必须同时附缓存清理步骤**，否则回滚后服务仍读旧值。验证要同时看参数端点返回值与业务端点结果，缺一不可。
- **证据**：2026-11-13 152 VTE 病人列表显示配置（HSZ 工位回执 `qc-ai/artifacts/vte-dev-plan-20261109/wave2/HSZ_PARAM_SAMPLE_152_20261113.md` §三.1：清键前 paramList 仍返 `""`，清键后即新值）。

## 共享环境改参数后仍读旧值：先查 Redis 字段，别先造新行（2026-11-13 实证）

- **场景**：目标 UI 被参数门控（例：【门诊病历_启用医嘱与诊断绑定模式】），共享 152 上该参数是 0 → 目标行不渲染，无法取证。把 `df_zhushuju.gy_canshu` 的 `yingyongid='00'` 行从 0 改成 1 后，接口仍回 `canShuZhi:"0"`。
- **错误做法**：①以为"改了库就生效"，继续 INSERT 医院级行（`yingyongid='040101'`）——必填列不止 canshuid/canshuzhi（xitongbz / chuangjiansj / xiugaisj / zhujianid 都要给值），补齐后又撞主键；②用 `SCAN MATCH *canshu*` 找缓存键，一无所获就断定"没有缓存"。
- **正确做法**：先看**缓存键名的大小写**——键是 `GONGYONG:CANSHUXX:<参数名>`（**大写 CANSHUXX**），`SCAN MATCH` 的 glob **大小写敏感**，`*canshu*` / `*canShu*` / `*Canshu*` 一律扫不到，要用 `*CANSHUXX*` 或 `GONGYONG:*`；同时用**真 redis 客户端**（手写 RESP 解析器解析不了嵌套数组会误报 0 键）。命中后按**请求体 yingYongId** 作 field 精确 `HDEL GONGYONG:CANSHUXX:<参数名> <yingYongId>`（152 门诊是医院码 `040101`，不是 `00`）。
- **取值回退意味着不必造医院级行**：应用号取值顺序是 应用 → 前 2 位系统号 → `00` → defaultValue；请求体带医院码 `040101` 而库里只有 `00`/`16` 行时会回退到 `00` 行——所以把 `00` 行改对并清掉 field=`040101` 的缓存就够了，造 `040101` 行是多余的，还多一份要清理的共享数据。
- **共享环境做 UI 取证不要改库**：改共享参数表会污染他人环境，且共享库改动要靠清 Redis 缓存才生效。优先在**浏览器侧**拦截参数接口改响应（配方见 `dfhis-e2e-reuse`「参数门控功能在共享环境的取证」节），属条件构造证据；确实改了库必须回滚，并在交付评论写明"取证期间临时改动已回滚"。
- **`df_zhushuju` 是 schema 不是 database**：152 PG（192.168.1.154:5432）里 database 是 `df_his`，`df_zhushuju` 是其中的 schema，写 `PGDATABASE=df_zhushuju` 会报 "database does not exist"；只读查表要用 `df_zhushuju.gy_canshu` 这样的限定名。
- **`gy_canshu` 主键 `zhujianid` 是非数字文本**（如 `b078586068998eaffe84`），**不能用 `max(zhujianid)+1` 造新 id**：本轮实测直接报 `duplicate key value violates unique constraint "gy_canshu_pk"`。种子行按 `dfhis-data-change-sql` 的参数种子模板手写一个确定不冲突的主键串，并用 `where not exists (yingyongid + canshuid)` 保证幂等。
- **Redis Hash value 是 JSON 双引号包裹字符串（2026-11-30 152 实证）**：`RedisUtil.hSet` 经 Spring Data Redis JSON 序列化写入，数据库 `canshuzhi = '1'` 在 Redis `GONGYONG:CANSHUXX:<canShuId>` 的 field（如 `040101`、`230101`）里实际存为 `"\"1\""`。做脚本级缓存一致性校验时必须先反序列化剥掉外层 JSON 引号再与期望值比对；做缓存清理时应直接**整键 `DEL GONGYONG:CANSHUXX:<canShuId>`**，避免漏掉其它院区/应用号 field。
- **前端浏览器还有一层 10 小时 IndexedDB 缓存 `window.db.tb_canshu`（2026-11-30 源码核实）**：`df-web-main` 与各子应用的 `src/utils/helper/getCanShuList.js` 先查 `window.db.tb_canshu`（`lostTime = 1000 * 60 * 60 * 10`，注释写 1H 实为 10 小时），命中时**不发 `/gy-jichufw/canShuXxWh/getList` 请求**。同一 E2E 脚本在同一个 `BrowserContext` 内切参数测多条分支时，即使后端改了 DB 并清了 Redis，前端第二次仍会读 IndexedDB 旧值；切参后必须新建 `browser.newContext()` 或执行 `await page.evaluate(() => window.db?.tb_canshu?.clear?.())` 后刷新页面。
- **自动化测试切参统一走工具链，禁止手搓裸 SQL**：后端/全链路参数切换一律调用 `dfhis-company-environment/scripts/his-param-consistency.mjs`（或 `his-workflow.mjs --param "<yingYongId>:<canShuId>=<value>" --allow-mutations`），自动执行“快照 → 写库 → 整键 `DEL GONGYONG:CANSHUXX:<canShuId>` → DB/Redis 回读校验 → 测试 → `finally` 还原快照并清缓存”。

## 关联技能

- `dfhis-yizhu-kaili`：医嘱链路读参入口（`canShuXxWhApi.getCanShuZhi`）。
- `dfhis-frontend-unit-test-guide` / `dfhis-java-unit-test-guide`：两端单测基线与构建坑。
- `yunxiao-requirement-archiver`：交付流程。

## 交付记录（DFHIS-32574，2026-09-22）

基线 `RC_2.16.1_250514`，双仓分支 `hotfix-DFHIS-32574`：`df-web-zhuyuanysz 7815faf6a`（读参带应用号）、`df-mic-jichufw 10e24efb9`（空应用号缓存键归一 `00`）。
