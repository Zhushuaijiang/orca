---
name: dfhis-shared-api-contract
description: DFHIS 跨服务 Feign 契约仓归属。用于微服务禁止相互依赖、DTO SDK 混装 Feign 导致编译成功但启动失败、@EnableFeignClients 通配扫描误注册跨服务客户端触发依赖守卫 fail-fast（Jenkins 红字被误读成"编译报错"），以及新增/修改 mic-*-api、agg-*-api、winbff-*-api 的接口/DTO、发布 snapshot、业务仓 api 废弃副本缺类、契约并入 df-his-api/dev、uploadArchives 403/100300、消费方拉到旧快照、快照从未发布的交付漏步（保存 200 但新列 null、GET 响应缺字段）、钉死快照版本高于实际发布导致类路径空洞、Feign 解码失败被包装成「接口请求超时」/60005、业务服务新增跨服务 `-api` 坐标（如 jj-guahao 引 lc-menzhenjz 守门类被用户打回）交付前审查的排障。来源 DFHIS-32327、DFHIS-32669、DFHIS-32678、2026-10-08 双线质控依赖事故、2026-10-28 df-mic-binglizk SP19 守卫事故、2026-11-08 DFHIS-32852 重开事故与 2026-11-13 巩留发布后门诊登记超时（2026-11-16 制品级定位）。
---

# DFHIS 共享 API 契约仓归属（df-his-api）

## 核心事实

DFHIS 后端跨服务 Feign 契约（`com.df.cbhis:mic-*-api` / `agg-*-api` / `winbff-*-api`，3.0.0-SNAPSHOT 等）的**唯一真实发布源是共享仓 `df-his-api`**：

- 路径：`<hisCodeRoot>/backend/base/df-his-api`，主开发分支 `dev`。
- `settings.gradle` include 全部 `*-api` 模块；各模块 `build.gradle` 用 `uploadArchives`（maven 插件）发布到 packages.aliyun.com `df-mic-api` 仓，凭证在根 build.gradle ext。
- 根 build.gradle 定义 `group 'com.df.cbhis'`。

**业务仓内残留的同名 `*-api` 目录是废弃副本，不是发布源**。证据（DFHIS-32327，2026-09-05）：`df-mic-lc-menzhen/mic-lc-menzhenjz-api` 缺 `MzTuiYaoJlCxReq.java`（git 全历史从未提交过该文件），单独编译必失败；而已发布 jar（08-25）含该类——发布产物只可能来自 df-his-api 的副本。业务仓 settings.gradle 中该模块的 include 也被注释，服务模块依赖的是 maven 坐标而非 project。

## 操作规则

1. **契约变更（新增 Feign 方法/DTO）**：改 `df-his-api` 对应模块 → `gradle :<module>:compileJava` → `gradle :<module>:uploadArchives` 发布快照 → 消费方在各自 build.gradle 引坐标（先例：df-sapi DFHIS-31972 添加 `mic-bingan-api`）→ 消费方 `--refresh-dependencies` 编译，并用 `javap` 确认拉到的 jar 含新方法。
2. **必须合入 `origin/dev`**：`df-his-api` 的集成分支就是 `dev`，不是 RC。只推 `feature-DFHIS-*` 不算交付完成。在需求隔离 worktree 中：`git fetch origin dev`；feature 落后则 rebase 到 `origin/dev`；再 `git push origin HEAD:dev` 快进（原始仓常已 checkout `dev`，禁止在那份工作区切分支）。fetch 回读 `origin/dev` 含本提交后再写云效。证据：DFHIS-32325、DFHIS-32327（2026-09-05 用户纠正：改 df-his-api 就是要合进 dev）。
3. **禁止**改业务仓内同名 api 目录来解决契约问题（缺类/落后）——那是废弃副本，改了不会生效，还会制造"已改契约"的假象。
4. **发布安全**：纯新增方法二进制兼容既有消费方；改签名/删方法是破坏性变更，需全量排查消费方。
5. **验证消费方真的拿到新契约**：对消费方 Gradle 实际解析到的缓存 jar（或该次编译 classpath 上的那个 jar）做 `javap`。单测把本地刚构建的 jar 放在 classpath 前面、或界面脚本往响应里注入新字段，都不能证明已发布 SNAPSHOT 含新方法。
6. **新增 DTO 先判契约必要性**：仅服务自身 Controller / 前端 BFF 消费的 DTO **不进 `*-api` 模块**——放服务 impl 模块专属包（先例 DFHIS-32669：`com.df.cbhis.jichufw.jichusj.dto.DTO_ZiZhiFfJg`，api 模块零改动、无需发布快照，在代码注释注明"仅资质服务自身接口使用，不进 api 模块"）。只有其他服务（df-sapi 等）真要调用的类型才按规则 1 走 df-his-api 发布。

## 排障线索

### 微服务依赖红线与 DTO/Feign 混装（2026-10-08 双线质控事故）

来源：质控沿用 HIS 原规则批次，申请单 `88a12d57` 为使用共享 DTO 引入整个 `mic-lc-binglizk-api`，Jenkins 编译绿，但 Spring 启动创建 `FeignClientSpecification` 时生产 `DependencyProcessor` 拒绝 `lc-shenqingdanzx -> lc-binglizk`。原 17 仓/32 refs 回扫还发现反向领域调用及 SDK 带入的 38 个质控客户端注册风险。

- 用户明确约束：微服务不可新增相互依赖，只允许依赖公共 `gy-jichufw`；BFF 是跨服务协调入口。DTO 可编译不代表 Feign 调用合法，不能改目标服务名、加白名单或关闭检查绕过。
- 纯跨域 DTO/签名/版本工具归共享仓公共 gy SDK，不夹带新增领域 `@FeignClient`、服务实现或代理。真正的质控客户端保留 LC SDK，LC POM 明确依赖 gy SDK。迁移保留 FQCN、旧嵌套 Auth 兼容入口，核对类/方法/注解合同。
- 区分“未调用但被扫描注册”和“实际注入调用”的新依赖。前者清理领域 SDK，后者将跨域编排移到 BFF；仅本领域原表可保留原有等价查询，不得改成读取别的业务域 schema 来绕过服务边界。禁止删权限查询后默认放行、或将无权限伪装成空结果。
- BFF 前后核验真实原业务授权，原回执、患者/就诊/院区/操作者/菜单/租户、作用域与来源版本进入签名请求。来源读取前后检查回执、数据库时钟、期限、头信息和版本，不再反调质控。住院本地读取逐条件对照取消、在院、入科、床位、主治/住院医生和参数 1/2/3，不能只剩患者 ID。
- 验证贯穿真实 Feign 注册器、生产依赖拒绝器的允许/拒绝对照、真实 Maven 刷新后的完整服务构建、最终 boot jar、Java8 major52、部署后新 Pod Ready/health/提交 SHA/SDK 哈希。手工 source classpath、单独 API 编译和 Jenkins 绿不替代包消费/启动证据。假设跳过单独计数；测试夹具补齐真实 V2 接口及时间更新，不放宽生产检查。
- 私有资料请求新增必需授权字段时，BFF 和来源服务配套升级。保留 Java ABI 不等于旧请求仍满足新权限合同；滚动升级读失败保持 unavailable/fail-closed，不能变成评分通过。
- 历史跨业务/基础设施依赖与本轮新增依赖分账，不宣称全系统历史依赖归零。

**同日发布返工：删除调用后还要删除 SDK，门禁不能只筛一个目标。** 病历库改为本地入院读取后残留 `mic-jj-zhuyuan-api`，全量通配扫描仍注册 `jj-zhuyuan.BingAnJkApi`，真实 15.3 Pod 启动被拒绝。上一轮注册检查只过滤 `lc-binglizk`，因此 QC 断言和编译均绿但漏掉 JJ。补修删除无用 JJ 坐标、不改依赖白名单、不延长探针；真实应用注册器单测同时验证 JJ 客户端不存在、公共 GY 客户端仍存在，旧实际包作负对照、新包作正对照。检查应列出完整 `FeignClientSpecification` 清单，对本次所有新增/移除依赖逐项验证；SDK 哈希只证明拿到那个包，不证明它的依赖图合法。保留首次失败和单服务补发记录，不能把部分新服务 Ready 宣称整批成功。

2026-10-17 用户进一步纠正：上述历史“本地入院读取”不构成跨域 SQL 的授权。住院患者权限必须放 BFF 编排、LC 删除跨域 reader；完整事故和验证门禁单一维护在 [住院患者权限核验必须由 BFF 编排](../his-agent-platform-architecture/references/his-qc-login-config-recurrence.md#住院患者权限核验必须由bff编排2026-10-17用户再次纠正)。

**2026-11-20 复查复发（feature-自费结算校验分支，`mic-jj-guahao`）**：守门类 `@Autowired` 直接注入 `JiuZhenZiFeiPolicyApi`/`MenZhenYzApi`（`@FeignClient("lc-menzhenjz")`）并在 build.gradle 新增 `mic-lc-menzhenjz-api` 坐标；`JjGuahaoApplication` 用 `com.df.cbhis.**.api` 通配扫描，整个 SDK 的 19 个 lc-menzhenjz 客户端都会注册。Mock 注入的守门类单测全绿恰好掩盖启动期守卫拒绝——判定违规要看三层证据齐全：build.gradle 坐标 + `@Autowired` 注入字段 + `@EnableFeignClients` 扫描范围，缺一不可漏。该模块 build.gradle 内 `mic-df-waibujk-api` 注释行原样标注「禁止依赖」，证明此约束在本服务上早有书面先例。审查同类分支时先 `git diff <base> <branch> -- '*gradle*'` 找新增 `-api` 坐标，再 grep 该坐标的包名在 diff 中的 import/@Autowired 命中。

### 公共 API 包混放跨服务契约 + 通配扫描：Jenkins"编译报错"实为依赖守卫 fail-fast（df-mic-binglizk SP19，2026-10-28）

场景：SP19 分支 `release_2.15.3_SP19_tag_260830` Jenkins 任务整体红字被报为"编译报错"，SP20 正常。**错误做法**：按编译期错误排查/自己动手修。**实际根因**：

- df-his-api 公共包 `mic-lc-binglizk-api` 本身混放指向 7 个服务的 Feign 契约（如 `BingLiKuQcSourceGuardApi` = `@FeignClient(name="lc-bingliku")`，另有 cdr/gy-mobanku/jj-zhuyuan 等）。SP19 老代码 `@EnableFeignClients("com.df.cbhis.**.api")` 通配扫描把病历库客户端注册进质控自己的容器 → 平台 `DependencyProcessor` 判定「`lc-binglizk` 禁止依赖 `lc-bingliku`」（质控不能依赖病历库）**启动期 fail-fast**；编译本身是通过的。SP20 同包无害：它用 `@EnableFeignClients(clients={...})` 显式列表，无通配扫描——显式 clients 是免疫写法，同类老分支只要有 `com.df.cbhis.**.api` 通配扫描还会再触发。
- 修复（开发者已在 SP19 分支提交，勿重复改）：`7f883b0e` 收窄扫描到 jichufw/messageservice 两包；`4bad1a17` 补回 starter 必需的 `com.df.cbhis.dfmessage.api` + `com.df.cbhis.mic.api`——漏掉会导致 152 环境重启失败（`RecordRulesListener` 注入不到 `ConfigInfoApi`），最终 4 包 104 个客户端全落白名单。**改 Feign 扫描范围必须连框架 starter 依赖的客户端一起核对**。
- 排障顺序：① Jenkins"编译报错"先区分编译期错误 vs 启动 fail-fast（守卫栈含 `DependencyProcessor`、报"禁止依赖"字样即此类）；② 先 fetch 目标分支最新代码确认是否已被开发修复，再决定自己动手（本次开发已修复，仅需拉最新本地验证）；③ 本机构建运行时（外部 Gradle/JDK 发现、worktree 内 `-x generateGitProperties`）按 `his-workflow-harness` 运行时规则执行，不在此重复维护。

私服 init.d/环境变量覆盖排障正本见 `dfhis-company-environment/references/runtime-toolchain.md`。

- **并发发布同一 SNAPSHOT**（DFHIS-32371，2026-09-08）：本需求 `uploadArchives` 成功后，另一需求更新同坐标，消费方仍可能拿到不含本需求方法的较新 JAR。发布日志不是消费证明：记录编译任务实际 classpath 的 JAR 路径/哈希并用 `javap` 核验。发现覆盖时先确认 `origin/dev` 已包含双方契约，再从该集成版本发布、刷新消费方；不要反复从落后的 feature 覆盖公共快照，也不要改成本地 project 依赖绕过。
- **无下载权限时发布没有发生**（DFHIS-32678，2026-10-08，`mic-gy-jichufw-api`）：访问 packages.aliyun.com `df-mic-api` 的 `maven-metadata.xml` 返回 HTTP 403、errorCode 100300（无 DOWNLOAD）时，`uploadArchives` 停在 changing SNAPSHOT 的依赖解析，制品没有上传。不要 PUT，也不要盲覆盖 `maven-metadata.xml`。按规则 5 确认消费方 jar 之前，不要把需求转入开发测试。发布账号必须同时能下载和发布，并且从已包含该契约的 `origin/dev` 执行。
- **交付漏发布：快照从未上传，现场一直解析旧 build**（DFHIS-32852 镇平人民，2026-11-08 重开实证，`mic-gy-jichufw-api`）：首次交付只把 DTO 新字段提交在 `df-his-api` feature 分支并 `install` 到本地，未合 `origin/dev` 也未 `uploadArchives`（违反规则 1/2），现场 CI 构建的消费方一直解析旧快照，DTO 无新字段，Jackson 静默丢弃 POST 里的值。症状指纹：保存返回 200、`xiugairen/xiugaisj` 已更新、DDL 已执行列存在，但目标列仍为 null、GET 回显为空且响应根本没有该字段——不是前端漏传也不是 SQL 问题。`BaseRepository.update` 按非空字段拼 UPDATE，实体字段为 null 时该列不进 SET，全程无报错。现场取证：下载 `df-mic-api` 的 `maven-metadata.xml`，按现场构建时间定位当时解析的 snapshot build，`javap` 该 JAR 与部署 boot jar `BOOT-INF/lib/` 内 API JAR 比 DTO 字段数（11 vs 13）。修复＝规则 2 快进合 dev + `uploadArchives` 发新 build + 消费方 `--refresh-dependencies` 重编译部署后 javap 复核；回归测试须覆盖 DTO→Entity、Jackson 往返、MockMvc POST/GET 契约（详见项目 auto-memory `dfhis-stale-api-snapshot-silent-field-drop`）。

- **钉死坐标的版本号高于实际发布版本 → 类路径空洞 → Feign 解码失败被包装成「接口请求超时」（2026-11-13 巩留门诊超声登记，2026-11-16 制品级闭合）**：
  - 结构：`agg-jianchagl-api/build.gradle` 自 2024-12 钉死 `mic-ykf-jichuyw-api:3.0.1-SNAPSHOT`（`changing=true`），而该模块实际只发布 3.0.0-SNAPSHOT；3.0.1 是 2024-07-15 冻结的旧制品（jar 内没有后加的新类），但 3.0.1 > 3.0.0，Gradle 冲突解析永远选中它。`df-his-api` dev 2026-10-30（DFHIS-32704）给 `mic-lc-menzhenjz-api` 的 `DTO_MZ_YiZhuFy` 新增 `List<DTO_MZ_HaoCaiBangDingMx>` 并依赖 ykf 3.0.0 的新类后，**任何**重构建该聚合服务的包都带上类路径空洞；服务端因 `mic-lc-menzhenjz/build.gradle` 把 3.0.1 依赖注释掉、走传递的 3.0.0（有类）而序列化正常，两侧不对称。
  - 症状指纹：三方/上游只看到 `60005 接口请求超时`，采样窗口真实 `SocketTimeout`/`RetryableException` = 0；HIS 侧栈是 `TypeNotPresentException` → `no suitable HttpMessageConverter found`（content type 明明是 JSON）→ `DecodeException` → 框架包装 `BusinessException("接口请求超时")`。异常类型本身就是证据：旧 API 快照根本不会去解析新类型。
  - 错误做法：按「接口请求超时」调超时、加重试、查网络/连接池；或认为版本号更大就更新；或只比对聚合服务源码判断包版本。
  - 正确做法：先读异常类型与栈判类路径问题；比对 `~/.gradle/caches/modules-2/files-2.1/com.df.cbhis/<artifact>/` 下各版本 jar 的 `unzip -l` 条目与条目日期、`javap` 目标 DTO 字段；把钉死坐标改成实际发布版本，发布前核验 fat jar `BOOT-INF/lib/` 内 API jar 含该类。同钉 3.0.1-SNAPSHOT 的消费方还有 `agg-jianyantmgl-api`、`mic-df-zhifu`、`mic-jk-waibujk`，一处修完须全仓排查。
  - 注意：**发布后新增故障不等于本次改动引入**，也不能因为「同批发布」就甩给别的需求；先按制品提交清单确认包内容，再按异常栈归因。完整现场取证链与业务侧影响见 `dfhis-jianyan-jiancha-chuyuan-jifei` §2026-11-16 已定位。
  - 修复落点（2026-11-16 实际改动 4 个生产 `build.gradle`，只降坐标、不动 DTO/Feign 签名）：`df-his-api` 的 `agg-jianchagl-api`、`agg-jianyantmgl-api` 各把 `mic-ykf-jichuyw-api` 由 `3.0.1-SNAPSHOT` 改为 `3.0.0-SNAPSHOT`；直接消费服务 `mic-jk-waibujk`、`mic-df-zhifu` 同样改。**不要改业务仓内同名 api 废弃副本**（project include 已注释，改了不生效，见规则 3）。检查聚合服务另在 `agg-jianchagl-service/build.gradle` 补一条显式 `compile ('com.df.cbhis:mic-ykf-jichuyw-api:3.0.0-SNAPSHOT') { changing = true }`，用于本地/CI 仍缓存旧聚合 api 快照时对齐运行期 DTO 类路径。
  - 构建期防回归：在每个 api 模块加一个反射契约测试，断言目标 DTO 的集合字段泛型实参可解析为目标类（`DTO_MZ_YiZhuFy.class.getDeclaredField("haoCaiBindMxList").getGenericType()` → `ParameterizedType.getActualTypeArguments()[0]` 等于目标类）。类路径空洞时该测试直接红，比线上「60005 接口请求超时」早一个发布周期；反射断言只证类型可解析，要证真实解码再加 Jackson `ObjectMapper` 往返。更硬的验证是**真实 `Decoder` 往返 + 阴性对照**：用 `Decoder.decode(response, Method.getGenericReturnType())` 走一遍真实报文场景（成功/空/异常/带新字段），再把旧 3.0.1 嵌套 jar 换回 boot jar 复跑，必须重现 `TypeNotPresentException`——不重现说明测试没命中类路径空洞，全绿也不能当防回归。
  - 修完的验证三件套：`gradle :<服务>:dependencies` 中该坐标显示 `3.0.1-SNAPSHOT -> 3.0.0-SNAPSHOT`（最终选择 3.0.0）；`bootJar` 后 `BOOT-INF/lib/` 内是 `mic-ykf-jichuyw-api-3.0.0-SNAPSHOT.jar`；解开内层 jar 确认目标 `.class` 存在。三条缺一不可，只改声明不验制品等于没修。
  - **现场发布清单顺序**：先 `uploadArchives` 发布 `df-his-api` 改动的 api 模块快照，再重建/发布消费服务（本单为 `agg-jianchagl`、`agg-jianyantmgl`、`df-mic-waibujk`、`df-zhifu`）。顺序颠倒时消费服务仍解析旧快照，现场等于没修；清单里要把 api 模块单列成前置项，不能只列业务服务包。同时逐线核对**需求本身的提交**是否在该线：依赖修复只消除运行期解码失败，不等于需求已交付——本次检验服务 15.3 线原本就缺原修复，修依赖时必须一并 cherry-pick，否则现场"能跑但没效果"。（15.3 线的最新交付单元见下条：独立 agg 包不是统一部署。）
- **15.3 现场的 agg 运行单元是统一 `agg-service`，不是两个独立 agg 包**（2026-11-17 实证）：`git@gitlab.df-mic.com:df-his-backend/df-agg-service.git` 的 `release_2.15.3_250515` 由十仓迁入，部署包为 `build/libs/agg-service.jar`；独立 `df-agg-jiancha`/`df-agg-jianyan` 仓只作迁移来源，其 `build.gradle` 坐标修复必须随统一仓合入才在现场生效。列发布清单要按现场实际部署（统一或旧独立）分别写，不能用两个旧 agg 包冒充统一交付；合入与稀疏回执见 `dfhis-agg-requirement-merge`。
- 业务仓 api 目录单独 `gradle compileJava` 报"找不到符号"且该类在仓内 git 全历史不存在 → 基本可判定是废弃副本，去 df-his-api 找。
- **业务仓 api 目录新加了类，impl 编译仍报"找不到符号"**（DFHIS-32669，2026-09-30，mic-gy-jichufw）：impl 以 `3.0.0-SNAPSHOT` changing jar 从 gradle 缓存消费（settings.gradle 的 project include 被注释），编译根本不读仓内 api 源码。此时 `jar uf` 向缓存 jar 注入新类也没用——gradle 重拉/sha1 校验会把 jar 回滚成 CI 版。"覆盖缓存 jar + --offline"只适用于只读验证已有快照，编译期真正需要新类时不可靠。正确做法：把类移入 impl 模块（CI 双模块同仓从源码编译，交付不受影响）。
- **消费方编译期缺新契约、但任务禁止改构建文件**（DFHIS-32963 W104，2026-11-13，df-bff-binglizk 消费 `mic-lc-bingliku-api:3.0.0-SNAPSHOT`）：在 api 仓 feature 分支新增 `VteConfigApi` 并 `install` 到 `~/.m2` 后，BFF `compileJava` 仍报 `找不到符号 VteConfigApi`——gradle 解析到的是缓存里的 CI 快照（`maven-metadata` build `20261112.075541-158`，早于本地契约提交），`install` 写进 m2 默认不会被使用。本单属「禁止改构建配置」的硬边界，不能按常规做法往 `build.gradle` 加 `mavenLocal()`。**只读验证通道**：仓外 init 脚本（`gradle -I /tmp/<req>-m2-init.gradle compileJava -x generateGitProperties --offline`）把本地仓排到仓库前，并用 `exclusiveContent { forRepository { mavenLocal() } filter { includeModule('com.df.cbhis','<api 坐标>') } }` 把本地源限定到该一个坐标，其余依赖解析不受影响。**这只是本地通道**：真正交付仍须把契约合 `origin/dev` + `uploadArchives`，再从消费方实际解析的 jar `javap` 复核；不能把 init 脚本绿写成"契约已发布"。**补充（2026-11-16 手麻 SAPI 实证）**：把 `mavenLocal()` 临时写进消费方 `build.gradle` 仍可能被 Gradle 的 changing-module 缓存优先命中，测试继续解析旧 JAR；更可靠的是 init 脚本在 `afterEvaluate` 里对目标模块直接 `dependencies.add('compile', files(System.getenv('HOME') + '/.m2/repository/com/df/cbhis/<api>/3.0.0-SNAPSHOT/<api>-3.0.0-SNAPSHOT.jar'))`（不要用双引号 `"$HOME/..."`，GString 会把它当 Groovy 变量插值），不改任何构建文件。验证后回读 `git status` 确认构建文件与仓库无临时改动；该通道只证明本地编译通过，不替代发布。
- **`install` ≠ 发布；`uploadArchives` 需明确授权**：`install` 只写本机 `~/.m2`，不产生任何人可见的 SNAPSHOT；`uploadArchives` 会把共享契约推给所有消费方，属外发动作，用户未明确说「发布/发快照」时不得执行（2026-11-16 手麻 SAPI 用户边界）。受"先不推送、由总控冻结后统一推"约束的工位，回执必须写明「api 契约仅本地 install，消费方 CI 仍会解析旧快照」，否则下一环拿到的 jar 不含新方法（症状见上上条 DFHIS-32852）。
- 业务仓 api 目录没有 settings.gradle，需独立构建时要临时补 settings.gradle/gradle.properties（group），构建完删除——这本身就是"副本不走正常构建"的旁证。
- **返回类型按方法看，不要按接口统一假设**（DFHIS-32963 W104/P1.1，2026-11-14 返工）：`javap` 消费方实际解析的 jar 显示 `mic-gy-mobanku-api`/`mic-gy-jichufw-api` 3.0.0-SNAPSHOT 的方法返回 `ResponseMessage<T>`，不是 `Optional<T>`。dfcore `ResponseMessage` 自带 `orElseThrow()`/`orElseThrow(String)`/`orElseThrow(Function<String,String>)`，所以仓内 `.orElseThrow(...)` 调用点**不能反推**接口返回 Optional；需要 Optional 语义时按 `runIsSuccessful()/getReturnData()` 显式转换。判据只认 javap 或编译错误原文，别信摘要/印象。

### Feign 编译通过，目标发布线服务端缺映射（2026-11-19 SP20，DFHIS-32876）

- **场景**。`df-sapi` 的 SNAPSHOT 契约能编译 `listKeTuiShuLiangByYiZhuFyBhList`，但 SP20 的 `df-mic-lc-menzhen` 当时只提供按医嘱 ID 的 `listKeTuiShuLiangByYiZhuIdList`。沿 `JianChaShiJianGzListener` 到 `resolveQuanTuiDecisionByYiZhuIdWithRecheck` 可见门诊检查退费的重查分支会调用前者。按代码路径，缺映射会导致 Feign 请求失败，异常被收敛为 `unknown` 后跳过 PACS 退费状态推送。
- **错误做法**。只用 `compileJava` 或 `javap` 判定调用可用，或者只查主路径就认定该方法不可达。按医嘱 ID 和按费用编号的接口属于不同查询契约。
- **正确做法**。从真实业务入口追到 Feign 调用，覆盖重查及异常分支。对照消费方实际解析的 JAR 与目标服务合并树，核实服务名、HTTP 方法和完整路径、请求响应类型、Controller 映射及服务实现。共享契约已存在时，在目标线补齐映射和业务委托。`f9e5368` 补齐映射并沿用费用编号仓储查询，`:mic-lc-menzhenjz:compileJava` 通过。发布验证应实际触发退费重查，确认目标服务处理请求且 PACS 收到状态更新，本次记录仅有静态链路和编译证据。

## 关联技能

- `yunxiao-requirement-archiver`（交付红线：契约变更先改共享 df-his-api）
- `his-workflow-harness`（JDK/Gradle 运行时选择与本地验证）
