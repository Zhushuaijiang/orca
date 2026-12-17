---
name: dfhis-company-environment
description: DFHIS 公司内网环境验证资料和平台开发经验。用于 HIS/云HIS/DFHIS/医共体/YGT 需求修复后的本地验证、数据库查询、Redis 检查、参数驱动测试路径的参数读写与三层缓存一致性（写库、整键失效 GONGYONG:CANSHUXX、DB/Redis/接口回读校验、快照与一键还原、parameter-families.json 参数族扩展）、Oracle/MySQL/PostgreSQL 连接、SkyWalking 排查、Jenkins/发布验证、Node 18/Node 22/Node 24 工具链切换、环境选择和联调排障（K8s 同名 context、升级后仍命中旧包、152 按需求部署被共享 winbff-*-test 覆盖回旧版、Nacos hosts 为空与实际 namespace 核查），以及 Win7 云 HIS 的 WebView2 慢加载、gzip 压缩排查、现场客户端壳日志（Logs/Fatal|Error|Info|Warn，GB18030）时间线取证；也用于锚点插件开发（插件侧 SDK/配置/上传部署；宿主侧锚点登记、超时兜底与范围判定走 `dfhis-domain-frontend-ui/references/dfhis-maodian-anchor-plugin.md`）、OAPI MagicAPI 动态脚本、qiankun 微前端页面归属确认、SM4/SM3 国密算法对接；也用于修缺陷选落线、发版合并前按客户名定位现场发布线，以及排查「已合共享 16.1/SP20 线但客户现场没生效」（客户线对照表 references/customer-release-lines.md，分支后缀 _ny/_xjbnh/_hnxx 是客户代号线索）。
---

# DFHIS Company Environment

Use this skill when a DFHIS task needs real company environment details for verification.

## Reference Files

- Read `references/environment-index.md` first to choose the target environment.
- 升级后门户仍命中旧包、同名 K8s context 或 Nacos `hosts:[]` 与网关响应矛盾时，先读 [集群身份与 Nacos 发现链](references/company-environment/本地15.3预发布环境.md#升级后仍命中旧包集群身份与-nacos-发现链2026-11-13)，按实际入口核对集群、发现源和实例版本。
- Read `references/dfhis-platform-development.md` before working with anchor plugins, OAPI MagicAPI, qiankun micro-frontend, SM4/SM3 crypto integration, or Yunxiao ID lookups.
- Read `references/runtime-toolchain.md` before frontend builds, Jenkins builds, package installs, or any task that depends on Node/pnpm/yarn/npm versions.
- Select the matching file under `references/company-environment/` before querying a database, Redis, middleware, SkyWalking, or service endpoint. Apply the credential-output rules before previewing the file. [读取含凭据的环境与发布资料](#读取含凭据的环境与发布资料)
- If Jenkins, packaging, or release details are added later, keep them under `references/` and load only the relevant reference for the task.
- 修缺陷选落线、发版合并或判断「合了共享线为什么客户现场没生效」之前，先读 `references/customer-release-lines.md` 确认客户现场所在发布线（分支后缀 `_ny` / `_xjbnh` / `_hnxx` 是客户代号线索；已合共享 `RC_2.16.1` / `SP20` 线 ≠ 客户现场生效）。

## Verification Rules

- Match the environment to the task stage: local development, test, pre-release, demo, standard database, 152, 183, or YGT/医共体 development.
- Select the runtime from repository evidence first, then project family fallback from `references/runtime-toolchain.md`.
- Prefer read-only checks for database and middleware validation.
- Do not print passwords, tokens, or full connection strings in chat, Yunxiao comments, commits, PR descriptions, or logs unless the user explicitly asks for the exact value.
- Record verification evidence by environment name, query purpose, command category, and result summary instead of echoing credentials.
- If an environment cannot be reached, report the exact host/service category and error, then try the next relevant validation route only when it is safe.
- Before retrying a login, verify the selected system, tenant/site, required fields, account response, and active application. Keep attempts bounded and record whether the failure is credential, permission, routing, mount, or stale-package related.
- If the expected database CLI, Docker, or driver is unavailable, use an approved existing read-only driver or temporary isolated runtime outside the product repository. Do not add dependencies or commit credential files just to make a check run.

## 读取含凭据的环境与发布资料

排查 Jenkins 构建或发布时，手册、凭据文件和配置回读可能同时包含操作说明与密钥。会话 `01a1ee05` 第 23566 行记录了读取发布手册时有效凭据进入工具输出。

- 直接读取含密钥的段落或检索并返回整条命中行，会把值留在会话记录里。限制输出行数仍可能命中密钥。
- 先用标题、键名定位流程，使用脱敏副本或仅提取允许输出的字段。需要认证时，从获准的凭据源直接传给本地执行进程。工具输出只保留分支、队列号、HTTP 状态等验证字段。
- 发现回显后立即停用该输出方式，报告受影响的凭据类型，按授权流程处理轮换。轮换是否完成以回读为准。记录中只保留脱敏证据。

## Win7 云 HIS 慢加载与 gzip 取证

按 [Win7 / WebView2 性能取证](references/win7-webview-performance.md) 执行。2026-11-03 已完成原版云 HIS / WebView2 108 真机 gzip 核验，以及 Win7/Win11 性能分解、缓存策略和前端持久化候选验证；该最终证据取代早期“只完成模拟请求、尚未抓取真实内核”的阶段性记录。

先锁定实际宿主和主界面 target，再核对线上请求。不能从 304 缺压缩头、源码删除 Accept-Encoding、相同 FileVersion 或隐藏窗口的超时直接推断根因。同 IP 的旧 Chrome 153 记录见 [既有 CDP 资料](references/real-machine-cdp-measurement.md)，不得套用旧机器身份。

## 现场客户端壳日志取证（Logs/Fatal|Error|Info|Warn，2026-11-17 实证）

医院工作站默认给的是桌面客户端壳日志目录，结构：`Logs/Fatal/Fatal_YYYYMMDD.log`、`Logs/Error/Error_YYYYMMDD.log`（含 `.1` 轮转）、`Logs/Info/Info_YYYYMMDD.log`、`Logs/Warn/Wran_YYYYMMDD.log`（**目录是 Warn，文件名是 `Wran_`**）。

- **编码是 GB18030**：直接按 UTF-8 读或 grep 只会得到 `�쳣��Ϣ` 之类乱码，等于没查。先 `read_bytes().decode('gb18030', errors='replace')` 再检索。
- **记录格式**：条目带 `记录时间：2026-11-17 14:10:34,743`（毫秒用逗号分隔），异常条目另带 `异常时间：`。`Fatal` 文件混有大量「插件调用成功」记录，不能整文件当崩溃看。
- **正确做法：先还原用户操作时间线，再判断日志有没有用。** 按 `记录时间` 抽出「进入某患者病历页 → 跳到登录页 → 重新进入工作站/病人列表 → 再次打开同一患者」这类序列，与截图时刻对齐。`跳到登录页` 本身就是会话/登录态中断的线索（是手动重登、刷新还是会话异常仍需另证）。
- **错误做法**：只按截图里的异常名（如 `MutationObserver`、`xiTongSj`）grep，没命中就回复「日志没有相关异常，无法定根因」并把举证责任推回用户。壳日志不含浏览器控制台异常，查不到是**预期**；不能据此判定日志无用，也不能拿它替代浏览器控制台日志。
- **结论边界**：日志能还原访问过程，不能证明组件是否已销毁、命中了哪个缓存实例、就诊对象为何为空。缺这些时必须补一轮运行时状态快照，而不是猜。

## 现场只给远程桌面终端时的服务端日志取证（2026-11-30 岳西实证）

医院现场没有 SSH、k8s、数据库客户端，只给一台能开 PowerShell 的远程桌面终端时：服务端日志走 Grafana 的 Loki 数据源代理只读查询，终端自动化统一使用 `todesk-remote-terminal` 技能（自带 `pscheck.py` 本地预检、`todesk_exec.py` Base64+SHA256 原子粘贴与区域截图放大、`paste-secret` 掩码输密），不做远程桌面图形操作，只输出脱敏摘要。Loki 窗口拆分与 Seata 锁冲突判别见 `dfhis-seata-orphan-lock`「取证通道的坑」一节。

## HIS Test Account Password Lookup

When HIS integrated E2E needs a login password and the task targets a real company environment, do not guess or block on memory. Load the matching environment file and query the target PostgreSQL database read-only for the public internal password parameter:

```sql
select canshuid, canshums, canshuzhi
from df_zhushuju.gy_canshu
where canshuid like '%万能密码%';
```

For reports and chat, record only that the password parameter exists and is non-empty. Do not echo `canshuzhi` unless the user explicitly asks for the exact value. Use the retrieved value only inside the local E2E process, environment variables, or an ignored credential file.

⚠️ 2026-11-03 实测（152 环境，DFHIS-32718 之后）：登录校验优先读 `df_zhushuju.gy_peizhixx` 中 `peizhiid='万能密码配置'` 行（WanNengMiMaService.matches），仅当该行不存在时才回退 gy_canshu『公用_万能密码』；152 已有配置行且启用，gy_canshu 旧值已不被采用。配置行的 changedAt/validDays/revision 为设计上可读的安全字段（validDays 到期后即使正确口令也拒绝）；密码本体设计上不可读取。当前生效值可从「近期在该环境成功跑通的归档工作区 .cred 文件」获取（按指纹比对，不回显）。

## 脚本化登录的凭据回落陷阱（2026-11-13 实证，199 门户探针）

**场景**：e2e/探针脚本要登录 HIS 门户，凭据从「候选文件列表 + 键名优先级」里取；登录被拒后反复复跑同一脚本。

- **错误做法**：`cred()` 写成 `UNIVERSAL_PWD || LOGIN_PASSWORD || E2E_PASSWORD` 取值，候选文件列表里还挂着历史任务的 `.cred.env`。199 实际绑定的本地 e2e 凭据文件只有 `DFHIS_USERNAME`/`DFHIS_PASSWORD` 键（**没有** `UNIVERSAL_PWD`），脚本于是**静默回落到 2026-11-01 起已禁用的历史通用口令** → 199 连续三轮 `LOGIN_REJECTED_ON_199`；表象与「口令错」完全一致，根因却在下键名优先级与候选列表。
- **正确做法**：
  1. 只认环境绑定的键：`DFHIS_PASSWORD` → 其次 `E2E_PASSWORD`/`LOGIN_PASSWORD`；**删掉 `UNIVERSAL_PWD` 取值分支**。
  2. 候选列表清掉陈旧 `.cred.env`（键名是 `LOGIN_USER`/`UNIVERSAL_PWD` 的那批＝已禁用的旧通用口令）。
  3. **单次提交、失败即停**：不重试、不换值、不猜口令；口令只进脚本内存/环境变量，不落盘、不回显。
  4. **登录失败先查「脚本到底读了哪个键」，再怀疑口令**——键名优先级与候选列表是脚本的一部分，属交付物，随脚本一起 review。
- **通用规则**：凭据纪律不只是「不猜口令」，还包括**不得让脚本在取值链上静默回落到已禁用的历史口令**。
- 证据：qc-ai `artifacts/vte-dev-plan-20261109/wave2/E_PROBE_199_20261113.md` §2.1（e1–e3 三轮失败根因 → e4 一次成功的修复）。

## BFF 出站 JSON 被 fastjson 摊平：JsonNode 不是树，是 bean（2026-11-13 实证，df-bff-binglizk）

**场景**：HIS BFF 接口把 Jackson `JsonNode` 放进 `ResponseMessage.returnData` 返回；前端拿到的不是业务结构，而是 `nodeType` + 一堆 boolean，**业务数组整段消失**（HTTP 200，看起来像「数据没查到」）。

- **错误做法**：当数据层问题查——查库、查 SQL、查授权、加 try/catch；或以为 `ResponseMessage<T>` 的泛型信封会保护载荷。实测泛型擦除后 `getReturnData()` 返回 `Object`（javap 实证无内部 cast），信封运行时不关心 `T`，**序列化按 `returnData` 的运行时类型走**，编译期没有任何防线。
- **根因两级，两级都要查**：
  1. **平台级**：`dfcore-spring-boot-starter` 的 `InterceptorConfig.configureMessageConverters` 把 `FastJsonHttpMessageConverter` 注册在 converter 列表**位置 0**，本服务所有 MVC 出口都经 fastjson；fastjson **没有 Jackson 树类型适配**，对 `JsonNode` 按 JavaBean 反射 `isXxx()` 方法族，把它的 21 个 bean 属性当业务字段输出（`nodeType` 字符串 + 20 个 boolean），真正的业务数组/对象不在输出里。
  2. **实例级**：HIS 侧 `RequestHeaders.nullMapping` 全链路无 writer，`WriteMapNullValue` 永不激活——null 字段的呈现与本服务其它 Map/JSONObject 出口一致，别误判成「平台把 null 吃了」或「需要额外开关」。
- **正确做法**：出站前把树转成原生容器再放进信封——`ObjectMapper.convertValue(data, Object.class)`（得到 `LinkedHashMap`/`ArrayList`/`String`/数值，字段名、层级、顺序不变），fastjson 对 Map 原生树序列化。要求：**信封同实例透出**（不 new 信封、不改其余字段）、`returnData` 为 null 时**保持 null**（「成功但无数据」是合法态）、**幂等**（按 `instanceof JsonNode` 判定，已转换的直接透出，不二次转换）、**fail-closed**（转换异常上抛统一异常面，绝不降级回摊平形状）。
- **判别要点**：症状＝「响应 200 + 字段名变成 bean 属性 + 数组消失」⇒ 是序列化器摊平，**不是**空集合、不是 SQL 漏数据、不是授权拒绝；反证＝同一接口改走 Map/JSONObject 出口即正常。
- 证据：qc-ai `artifacts/vte-dev-plan-20261109/wave2/BFF_JSONNODE_SERIALIZATION_20261113.md`（含 dfcore 字节码实证、修复前后 wire 形状对比）。

## Common Use

1. Load `references/environment-index.md`.
2. Select the environment whose stage matches the requirement.
3. Open the corresponding Markdown file in `references/company-environment/`.
4. Load `references/runtime-toolchain.md` before build or Jenkins work.
5. Run focused validation: database query, Redis key check, service health, SkyWalking trace, or Jenkins/build check.
6. Summarize results without exposing secrets.

## his-gateway 探针口径：401 先于路由（2026-11-04 实证）

网关（如 192.168.199.101:9000、192.168.1.132:9000，his-gateway 系）**先鉴权后路由**：任何未带 token 的请求——无论端点真实存在与否——一律返回 `HTTP 401 {"returnCode":70001,"returnMessage":"身份认证失败","exceptionPosition":"his-gateway"}`。

- 错误做法：用无鉴权 curl 探测新端点「路由是否存在/是否发布」，并对照已知存在端点当负控——负控同样 401，两者无法区分，得不出任何结论。
- 正确做法：把「无 token 探测无法区分路由」记录为基础设施事实，改带真实 token 走前端 dev 代理或已登录会话做端到端验证；验证不了就如实记录为未覆盖项并给回退信号（如：同网关已有同类端点生产先例、代码路径与既有端点一致），不预置可达结论、不中止其它工作。

## 参数决定测试路径：参数读写与三层缓存一致性（2026-11-30 落地）

自动化测试中若业务路径由参数控制，只改数据库 `df_zhushuju.gy_canshu` 而不处理缓存，程序实际仍走旧分支（造成“假切换、漏测”或测试卡死）。DFHIS 参数共有**三层缓存与回退链**：

1. **数据库回退链（`df_zhushuju.gy_canshu`）**：`CanShuServiceImpl` 按 `请求 yingYongId（如医院码 040101）→ 系统前 2 位（04）→ 00` 顺序回退取值；库里通常只有 `00` 或 `04` 行，更新时应优先改命中的既有行，不要盲目 `INSERT` 医院级行。
2. **后端 Redis 永不过期缓存（`GONGYONG:CANSHUXX:<canShuId>`，TTL=-1）**：
   - `CanShuServiceImpl` 与各微服务 `ParamQuery.query` 均优先读此 Redis Hash，**field 为请求体传入的 `yingYongId`（如 `040101`、`230101`），value 为 Spring Data Redis JSON 序列化字符串（如数据库值 `1` 在 Redis 中存为 `"\"1\""`）**。
   - **必须整键 `DEL GONGYONG:CANSHUXX:<canShuId>`**：若只 `HDEL ... 00`，`040101` 等院区应用号 field 仍残留旧值，服务继续走旧路径。
3. **前端浏览器 IndexedDB 缓存（`window.db.tb_canshu`，有效期 10 小时）**：
   - `df-web-main` 及各子应用 `getCanShuList.js` 先查浏览器 IndexedDB `tb_canshu`（`1000 * 60 * 60 * 10` = 10 小时），命中时**根本不发 `/gy-jichufw/canShuXxWh/getList` 请求**。
   - 同一 E2E 脚本内切换参数测多条分支时，每次切参后必须新建 `browser.newContext()` 或在页面执行 `await page.evaluate(() => window.db?.tb_canshu?.clear?.())` 后刷新。

### 分级处理原则

- **Level 1（纯前端参数门控，后端不读该参数）**：优先在 Playwright 侧用 `context.route('**/canShuXxWh/getList*')` 覆写响应 + 清 `window.db.tb_canshu`（见 `dfhis-e2e-reuse`），不改共享数据库，零并发污染。
- **Level 2（后端 `ParamQuery` / BFF 参与逻辑判断的全链路参数门控）**：必须使用本技能提供的 `scripts/his-param-consistency.mjs`（或由 `his-workflow-harness` 在测试准备/收尾阶段自动调用），严禁手搓裸 SQL 改库。

### 标准工具与参数族配置（`references/parameter-families.json`）

参数族定义在 `references/parameter-families.json`（默认含 `gy_canshu`、`gy_peizhixx`、`gz_guize`；**新增参数族只需在该 JSON 增加表名、键列、回退策略和 Redis 键模板配置，无需改脚本逻辑**）。

```bash
# 1. 自检（离线验证 RESP2 解析器、回退链、整键失效与快照还原状态机）
node ~/.agents/skills/dfhis-company-environment/scripts/his-param-consistency.mjs selftest --json

# 2. 只读探查当前参数在 DB 回退链与 Redis 各应用号 field 的真实状态
node ~/.agents/skills/dfhis-company-environment/scripts/his-param-consistency.mjs inspect \
  --environment local-152 --ying-yong-id 040101 --param "门诊病历_启用医嘱与诊断绑定模式" --json

# 3. 快照 + 写库 + 整键 DEL 缓存 + 回读校验（自动保存原值基线到 param-snapshot.json，重复 apply 不覆盖初始基线）
node ~/.agents/skills/dfhis-company-environment/scripts/his-param-consistency.mjs apply \
  --environment local-152 --ying-yong-id 040101 --param "门诊病历_启用医嘱与诊断绑定模式=1" \
  --snapshot-file /tmp/param-snapshot.json --allow-mutations --json

# 4. 一键还原快照 + 整键 DEL 缓存 + 回读校验原值已恢复
node ~/.agents/skills/dfhis-company-environment/scripts/his-param-consistency.mjs restore \
  --environment local-152 --snapshot-file /tmp/param-snapshot.json --allow-mutations --json
```

## Executable Workflow

- Use `his-workflow-harness` for general HIS runtime selection, local verification, parameter-switched test lifecycle (`--param` / `param-prepare` / `param-restore`), read-only database checks, Jenkins, deployment, and smoke evidence.
- Use `ygt` and its harness for 医共体/YGT repositories.
- Run harness commands against the isolated requirement worktree, not the original aggregate code root.
- Use the bundled `../his-workflow-harness/references/company-environments.json` catalog for named company environments; add service mappings there as Jenkins jobs become known.
- Pass an alternate catalog through `HIS_WORKFLOW_CATALOG` or `--catalog` when a requirement needs mappings not present in the bundled catalog.
- Save the harness report below the requirement directory and record its `runtime`, `database`, `jenkins`, `deployment`, and `smoke` evidence in the Requirement Contract.
