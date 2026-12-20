---
name: dfhis-java-unit-test-guide
description: Java/Spring 后端服务单元测试编写与交付门禁。默认基线 Java 8 + Spring Boot 2.2.x + Gradle + JUnit 4 + Mockito。触发词：单元测试、junit、mockito、测试用例、单测覆盖率、test scaffolding、新建 service 写测试、controller 单测、QueryDSL 单测、dftest 依赖。当在 df-mic-* 后端仓（mic/agg/bff/winbff）新增 service 控制器/QueryDSL 仓库、为 DFHIS 需求写 Java 后端测试、CI 报"零测试交付"、或遇到存量测试挡住 compileTestJava、旧 Mockito 缺 MockedStatic、内网依赖仓库 403 时使用。
---

# DFHIS Java 后端单元测试

> 完整规范见 [单元测试规范](docs/单元测试规范.md)。本文件只列门禁清单与最快落地步骤，避免在聊天中复述全文。

跨层契约、事务与提测完成条件见 [质量契约](../requirement-delivery-flow/references/quality-contract.md)。纯单测的隔离要求不禁止必要的集成测试。

## 最快落地流程

1. 先在业务模块 `build.gradle` 检查 `dftest-spring-boot-starter`（不能只看根项目）。缺失则按同服务基线加 2.0.0-SNAPSHOT（旧模块沿用 `testCompile`，新模块用 `testImplementation`），不引 JUnit 5/MockK/PowerMock。
2. 新建 `<module>/src/test/java`，包路径与生产代码一致；类名 `被测类 + Test`；方法名 `方法_场景_预期`（如 `load_existingId_returnsData`）。
3. 默认写纯单测：不启动 Spring、不用 `@SpringBootTest`、不连库/Redis/HTTP；Repository/Feign/消息发送器/时钟 Mock 掉；实体/DTO 直接 `new`。
4. 写 `Given/When/Then`；覆盖正常、边界、空值、异常、副作用；断言完整业务结果而非只断言 `notNull`。
5. `@Mock + @InjectMocks` 必须配 `MockitoJUnitRunner`；`ArgumentCaptor` 抓保存/发送参数；只对外部协作者 mock，禁 `verifyNoMoreInteractions` 过度锁实现。
6. Controller 纯单测：实例化 + mock Service；MVC 映射/校验/JSON 用 `*WebTest` 切片；SQL/事务/约束走数据库集成测试 `*IntegrationTest`。
7. 本地 `gradle :<module>:test --tests "<pkg>.<Class>"` 单类跑通，提交前跑模块全量；时间用 `yyyy/MM/dd HH:mm` 固定，禁止 `new Date()`。
8. 提交前过下方"提交检查清单"全部打勾。

## 提交检查清单

- [ ] 模块 `build.gradle` 已检查并按需补 `dftest` 依赖
- [ ] JUnit 4 + Mockito 与当前模块版本一致，未混用 JUnit 5
- [ ] 测试目录 `src/test/java`，包路径与生产代码一致
- [ ] 类名 `被测类 + Test`，方法名 `方法_场景_预期`，无 `test1/normalTest`
- [ ] 不启动 Spring、不连库/Redis/Nacos/Feign/MQ/文件/HTTP
- [ ] 覆盖真实风险：正常、边界、空值、异常、副作用
- [ ] Mock 仅限外部依赖；`@Mock/@InjectMocks` 配 `MockitoJUnitRunner`
- [ ] 副作用用 `verify` 验证参数与次数；`ArgumentCaptor` 抓复杂入参
- [ ] 不复制生产逻辑做"白盒镜像"测试；直接调用真实生产代码
- [ ] 不为测试扩大 `public` API；复杂逻辑抽包级方法
- [ ] 不依赖时间/随机数/环境/执行顺序；静态/上下文状态 `@After` 还原（H2 集成测试的行序断言另见下节）
- [ ] 提交前已跑模块全量测试通过
- [ ] Controller 纯单测用 `new Controller + mock Service`；映射/校验用 `*WebTest`
- [ ] Service 测业务分支/编排/依赖交互；Repository 测 QueryDSL 条件与结果转换
- [ ] 真实 SQL/事务/约束走 `*IntegrationTest`，不混在纯单测

## 既有保存服务的 DTO 状态过滤：mock 成功不代表入库

来源：2026-11-14 DFHIS-32963 P2.1/P2.2 会话 `eaecb794-f9d5-4192-9bc2-cebec0c448fd`，`VteDocumentActionService` 与测试。证据等级：源码检查与本地单测；未连库验证。

- **场景**：新建实体/DTO 后交给 HIS 既有批量保存服务，该服务内部按 DTO 状态筛选新增行。
- **错误做法**：只 `new` 实体、填业务字段，再 mock 保存成功并 `verify(save(...))`，就认为记录一定落库。`BingLiJlService.saveBingLiDyJl` 经 `DTOExtesion.GetNews` 只保留 `DTOState.New`；`DTOBase` 未设状态时返回 `UnChange`，因此调用可以正常返回而新增行被过滤。
- **正确做法**：先追到实际保存入口及 DTO 基类，核对筛选条件；本链路显式 `record.setDtoState(DTOState.New)`。用 `ArgumentCaptor` 检查传给保存服务的记录状态和关键业务字段，不只验证调用次数；不要据此给所有 DTO 无差别设置 New。
- **回执测试**：对要求写后确认的动作，覆盖回读为空、回读仍是旧记录以及成功回执。回执须关联本次写入；本会话的打印次数相等检查只能排除部分旧记录，不能据此声称并发下唯一关联已被证明。优先核对保存产生的记录主键或既有请求关联键，并另测并发语义。
- **验证边界**：mock 回读与参数断言能发现编排错误，不能证明 SQL、事务提交或真实打印完成；真实持久化和临床链路仍需相应集成验证。

## 退费/落库链路测试：断言返回状态不算验证（DFHIS-33208 评审轮，2026-11-20，df-mic-lc-zhuyuan）

- **场景**：被测方法生成负向业务记录（退药执行记录）并回写发药状态码。初版 8 例只断言私有方法返回 "4"（待退药），生成/插入协作者既不打桩也不捕获——生产代码漏调生成或漏插入，测试照样全绿；交付后用户要求代码 review 被打回返工（用户原话「1：修复问题」）。
- **正确做法**：对「生成」协作者打桩 `thenAnswer` 返回构造对象，`ArgumentCaptor` 捕获 insert 入参做字段级断言（关联原执行 ID、执行分类第 4 位、数量=原可退量取反、当前状态），并 `verify` 更新类调用；跨服务工具类的静态依赖（如 `YkfJiChuYwUtil.jiXingApi` 剂型来源）用 `ReflectionTestUtils.setField` 注入 mock、`@After` 还原，否则分支读 Redis/Feign 会被静默改向或 NPE。
- **夹具两戒**：①状态字段取「入口时刻」形态（发药位=1），不要照抄现场事后形态（已作废=9）——事后形态测不到本次改动真正走的分支；②禁止沿用现场真实患者/医嘱 ID 数字串，用合成标识——真实 ID 会随测试文件进 git 历史。
- **边界**：captor/verify 只证明编排与入参正确，不证明落库、事务或下游冲退；主路径仍需部署环境联调（本单因 152 Jenkins fixed 分支阻塞，交接时如实标注）。

## 反模式（红牌）

- `verifyNoMoreInteractions(mock)` 锁死实现细节 → 业务重构时全测红
- `@SpringBootTest` 启动整个 Spring → 测试慢、不稳定、需数据库
- 复制生产实现到测试里"做白盒镜像" → 测试和生产代码脱节
- 断言只 `assertNotNull(result)` → 业务正确性零保证
- 禁止操作/失败回滚必须验证无下游副作用；可用 `verify(mock, never())` 检查有业务意义的调用，再按风险补真实事务/数据验证，不以“不该调用”为由跳过
- 一个 `void` 测试里塞 7 个 `assert` 覆盖 5 个场景 → 出错定位难、维护难
- `test1`、`normalTest`、`testDebug` 命名 → 重构/搜索/复制全是灾难
- 用 `@SpringBootTest` 测"Repository 保存成功" → 集成测试 5 分钟启动一次，纯单测 50ms

## BFF 医嘱策略单测（df-bff-lingchuangzy，2026-11-16 实证）

BFF 策略类依赖私有字段、静态参数查询和“先申请单后医嘱”的调用顺序；照普通 Service 单测写会卡在注入，且容易漏掉顺序断言。错误做法：为测试改生产字段可见性/加 setter，或只 mock 注入依赖而漏掉静态 `ParamQuery.paramApi`，测试里误读真实参数库。

- 被测类通常是 `AbstractYiZhuStrategy` 子类（如 `HuiZhenYiZhuStrategy`），依赖字段为 `protected/private` 且无 setter：用 `ReflectionTestUtils.setField` 注入 mock 的医嘱 API、申请单 API、患者 API；不要为测试改生产可见性。
- 静态 `ParamQuery.paramApi` 也要用 `ReflectionTestUtils` 替换成 mock；`getCanShuZhi` 桩按“返回第三个参数（调用方传入的默认值）”实现，避免逐个参数枚举。测试结束还原静态字段，防跨用例污染。
- 链路顺序用 `InOrder` 断言（例如先保存会诊单、后保存医嘱），不要只断言两个 mock 各调用一次；混排 `DTOState.Update`/`New` 时只校验 Update 行。
- 构造请求前先读真实 DTO：`DTO_BingRenYzReq` 没有 `setBingRenZyId` 这类想当然的 setter；辅助方法用 varargs（`req(DTO_HZ_HuiZhenDan... dans)`）减少改签名。
- `HuiZhenYiZhuStrategyTest` 为本模式的现成模板（5 用例：状态冲突先于写单拦截、医嘱缺失、保存顺序、纯新增不查库、混排只查 Update）。

## 隔离 worktree 下的本地构建坑（df-mic-* 仓）

来源 DFHIS-32391（2026-09-08，df-mic-lc-zhuyuan，JDK 11.0.32 + Gradle 6.9.4）：

- **generateGitProperties 失败**：gradle-git-properties 插件的 jgit 不支持 linked worktree，报 `RepositoryNotFoundException: <主仓>/.git/worktrees/<name>`。本地测试/编译命令追加 `-x :模块:generateGitProperties` 排除即可（仅命令行参数，禁止改构建文件）。
- **QueryDSL 生成物污染工作区**：构建会改写被 git 跟踪的 `src/main/generated`（如 `QYZ_BingRenYz.java`）并新增未跟踪目录（如 `yibaosc/`）。提交前必须 `git checkout HEAD -- <模块>/src/main/generated/` 还原并删除新增目录，保证交付 diff 只含源码与测试。
- **stash 验证基线时的恢复方法**：为证明存量失败与本改动无关而 `git stash -u` 回基线复跑后，pop 会被上述生成文件冲突阻断且"stash entry kept"。恢复三步：`git checkout stash@{0} -- <源文件路径>` 逐个取回业务改动 → `git checkout HEAD -- src/main/generated/` 清生成物 → `git stash drop`。测试文件属未跟踪文件通常已自动恢复，需 `git status` 核对。
- **存量坏测试挡住 compileTestJava**（DFHIS-32574，2026-09-22，df-mic-jichufw）：test source set 是整体编译，仓库里别人的坏测试（`ZiDongKsPzServiceImplTest` 缺 `setKaiDanSm`）会让 `:模块:test` 连 `--tests` 指定的单类都跑不起来。错误做法：替别人修坏测试或改构建文件排除。正确做法：把坏测试临时 `mv` 到工作区外 → 跑聚焦测试并捕获 status → `mv` 还原 → `git status` 核对该文件干净；汇报里注明"模块全量测试被存量坏测试挡住"即可。坏测试可能已被团队修复，动手前先确认它仍编译失败。又一实例（DFHIS-32884，2026-10-26，df-mic-jj-menzhen/mic-jj-guahao `HouZhenSjSzServiceImplTest:53` 缺 mockito 静态导入报 `找不到符号 mock(...)`，同法 mv 出/mv 回处置）。再一实例是**基线编译性损坏**形态（DFHIS-32930，2026-10-28，df-bff-lingchuangmz 15.3 `release_2.15.3_250515`）：基线测试 `MenZhenBIngLiServiceImplHerbalRefundTest` 用了 Mockito 3.4+ 的 `MockedStatic`，而 spring-boot 2.2.5 锁 mockito-core 3.1.0，纯基线 tip `compileTestJava` 即 10 个 `找不到符号`——非笔误而是依赖版本缺口，该线上**任何**合入的本地单测都被挡（Jenkins 跑 test 同样会红）。存量证明：独立 clone 检出基线 tip 原样跑同一命令对比失败集合；聚焦测试仍可按上法 mv 出坏文件跑通，但必须上报基线修复（升 Mockito 或改旧测试），不在本次改动里顺手修。又一实例（DFHIS-32852 镇平人民，2026-11-08，df-mic-jichufw/mic-gy-jichufw `SmShouShuMcPageWhereTest`，DFHIS-32669 改名遗留）：测试直调 `SmShouShuMcDslRepositoryImpl.buildPageWhere` 静态方法，生产签名变更后 9 个"找不到符号"挡 `:mic-gy-jichufw:compileTestJava`，与本需求无关——按免移动替代路径（下条）定向 javac + JUnitCore 执行新增测试，不动该文件并如实上报。又一实例（DFHIS-32963 VTE wave2，2026-11-12，df-bff-binglizk `feature-DFHIS-32963` 分支）：`src/test/java/com/df/cbhis/binglizk/aiqc/` 整包 26 个编译错误挡全量 `compileTestJava`——`WarningTimeWireFixture`/`DischargeWarningTimeWireFixture:15` 用了 Java 9+ 的 `System.in.readAllBytes()`（仓 `sourceCompatibility=1.8`），另有多个测试找不到 `DTO_BLZK_WarningTimeMaterialResult`（坏文件来自引入提交 576c703/010b8b8，早于本轮改动）；该分支全量 `gradle test` 恒红、CI 跑全量必败，同法 `mv` 出 aiqc 包 → `gradle --offline test --tests '*VteWorkbench*' -x generateGitProperties` → `mv` 回 → `git status` 核对干净；修法（Java 8 下改 `ByteStreams`/`IOUtils`、确认 DTO 应从哪个 api 包引入）登记待反馈，不在本轮顺手修。
- **聚焦跑测脚本要捕获真实退出码，别用管道吞**（DFHIS-32963 VTE wave2，2026-11-13，df-bff-binglizk）：仓外临时脚本若把 `gradle test` 的输出 `| tail -N` 后只取管道最后一个命令的退出码，**gradle 失败也会报成功（假绿）**。正确做法＝子进程直跑 gradle 取其 returncode；临时移出的存量坏测试在 `finally` 里逐个还原（还原前先确认目标文件未被并发改动，别覆盖他人工作）；跑完解析 `build/test-results/test/TEST-*.xml` 打印每类用例数与总数。**报测试数只能来自 XML，不能沿用上一次回执的历史总数**——分支已推进时旧总数是错的（本次 148 → 实际 feature 198 / RC 205）。同仓 JDK8 下**全量** `compileTestJava` 恒失败（aiqc 包 11 个测试文件用了 Java 9+ API：`String.repeat()`、`InputStream.readAllBytes()`，仓 `sourceCompatibility=1.8`），跑 VTE/QC 授权用例须先把这批存量文件临时移出树再定向 `--tests 'com.df.cbhis.binglizk.vte.*'` + 两个 aiqc 授权用例类（清单以当次 `compileTestJava` 报错文件名为准，本次含 `WarningTimeWireFixture`、`DischargeWarningTimeWireFixture`；坏文件可能已被团队修好，动手前先确认它仍编译失败）。**汇报必须写明「全量编译仍被这批存量文件挡住」，不能把定向绿写成全模块绿**。JDK8 绝对路径：`~/.local/share/his-build-tools/zulu8.96.0.205-ca-jdk8.0.504-macosx_aarch64/Contents/Home`（`java`/`javap` 不在 PATH 上，本机 `java_home -V` 报 "Unable to locate a Java Runtime" 不代表无 JDK）。
- **新用例非空验证：证明测试会咬人**（DFHIS-32963 VTE 就诊授权门，2026-11-13，df-bff-binglizk `VteVisitAuthorityTest`）：新增/改写用例全绿只证明「当前代码满足断言」，不证明用例锚定本次改动。做法＝把**生产代码临时回退到改动前版本**（只回退被测类，保留新测试），重跑同一聚焦回归，**新增用例必须恰好失败、既有用例照旧通过**；确认后再恢复生产代码复跑全绿，回退/恢复两次都留日志。按裁决做**语义反转**的既有用例（如「缺头应拒」改成「缺头放行」）要在回执里逐条点名，并声明其余既有用例未删未改——不能把反转混进「新增 N 项」里含糊带过。
- **免移动替代路径**（DFHIS-32670，2026-09-30，同仓同坏测试 `ZiDongKsPzServiceImplTest`，DFHIS-32457 引入且仍坏）：不想动工作区文件时，把被测逻辑抽成 package-private 静态方法（如 QueryDSL `buildPageWhere`），测试写成同包 `main()` 式普通类、只依赖生产类，绕开 test source set——init 脚本任务导出 **`sourceSets.main.runtimeClasspath`** 到文件（坏测试挡住 compileTestJava 时 test runtimeClasspath 不可解析），再手动 `javac -cp <主classpath>` 编译测试类、`java -cp <主classpath>:<测试输出目录>` 运行，全程不触发 compileTestJava。注意：手动逐 jar 拼 classpath 是无底洞，classpath 必须让 gradle init 脚本导出（仓外 `-I` 文件，不碰 build.gradle）。
- **本机 JDK/Gradle 定位**（DFHIS-32667，2026-09-30，df-mic-cdr 实证；**2026-10-26 DFHIS-32903 更新：工具链已迁移**）：`/usr/libexec/java_home -V` 报 "Unable to locate a Java Runtime" 不代表无 JDK，别顺着它去装 Java；部分 df-mic-* 仓（如 df-mic-cdr）不带 gradlew wrapper。**当前入口是 `~/.local/bin/gradle`**（包装脚本：JAVA_HOME=zulu8.96 JDK8 + `~/.local/share/his-build-tools/gradle-6.8.3`；旧的 `/opt/homebrew/bin/gradle` 6.9.4 与 `/opt/homebrew/opt/openjdk@11` 已不存在，直接用会 no such file）。无需配 JAVA_HOME；需显式 java 时用 `~/.local/share/his-build-tools/zulu8.96.0.205-ca-jdk8.0.504-macosx_aarch64/Contents/Home/bin/java`。另注意：同一 test 任务同参数重跑会 UP-TO-DATE 假执行（exit 0 但没真跑），要真实执行证据用 `cleanTest test`。
- **本地复现 Jenkins 构建：工具链以该 Job 为准，别拿 shell 默认 java 当构建工具链（2026-11-16 VTE 迁移实证）**：用户问「152 的 Jenkins 是什么编译环境，看看？本地和它一样即可」时，正确做法＝**先取该 Job 实际用的 JDK/Gradle 版本，再让本地对齐**，然后才跑测试/编译。152 后端 Job 用 **JDK 8（Zulu 8u504）+ Gradle 6.8.3**，本地即用同一套（`~/.local/bin/gradle` 包装脚本已默认 zulu8 + gradle-6.8.3，见上条）。**坑**：shell 的默认 `java -version` 与构建链可以完全不同——本轮 shell 默认是 JDK 21，而 gradle 由 wrapper 固定在 JDK 8，上一版交付文档照 shell 默认值写成「JDK 21」，只能按 Jenkins 等价工具链更正。**凡文档/回执要写「用哪个 JDK 构建/测试」，写实际构建链（wrapper 锁定的版本 / `JAVA_HOME` / Jenkins Job 脚本）的版本，不要写 shell 默认值**。副作用也要写清：用与 CI 不同的 JDK 跑测试会掩盖「CI 口径下是红的」——本例 JDK 11 下全量 `compileTestJava` 能过，JDK 8（=CI 口径）却被仓内既有 AIQC 测试的 Java 11 API 挡住，所以本地 JDK 11 全绿不能证明 CI 绿。
- **Docker 兜底编译（本机工具链版本不够时，DFHIS-32852 2026-10-27 实证）**：先 `~/.local/bin/gradle --version` 确认上一条的工具链是否已够用，别只凭 `java_home -V` 报错就判"本机无 JDK"。目标模块要 JDK11 而本机只有 JDK8 时用本地已有镜像 `gradle:6.8-jdk11`，并**仓外 init 脚本**注入阿里云 maven 仓库与 `mavenLocal()`，仓库 `build.gradle` 零改动；起一个常驻容器复用依赖缓存（`docker run -d --name dfhisNNNNN-gradle -v <需求>/code:/code -v /tmp/dfhisNNNNN:/cfg -v ~/.gradle-docker:/root/.gradle -w /code gradle:6.8-jdk11 sleep infinity`），之后逐模块 `docker exec … gradle -I /cfg/aliyun-repos.init.gradle :<module>:compileJava --no-daemon --console=plain`。适合"共享 api 先 install 到本地仓、再编译调用方"的契约取证链。
- **df-mic-lc-zhuyuan 全量测试基线：8 个存量失败**（DFHIS-32913，2026-10-27，feature 分支基于 `origin/RC_2.16.1_250514`@527250dd，Docker `gradle:6.8-jdk11` + 仓外 init + `-x :mic-lc-zhuyuan:generateGitProperties`）：`mic-lc-zhuyuan` 全模块 221 tests / 213 passed / 8 failed 属存量——7 个 `BingRenYzControllerTest` 用例 `Failed to load ApplicationContext`（根因 `applicationId: null, txServiceGroup: null-seata-service-group`，Seata scanner bean 装配期环境配置缺失，先于任何业务方法失败）+ 1 个 no-runnable。证无关用修复前基线 A/B 复跑（同命令失败集合逐条一致），交付证据里逐条列名；定向用例用 `cleanTest test --tests <类>` 真执行。
- **df-mic-mobanku（mic-gy-mobanku）模块测试基线：3 个存量失败**（DFHIS-33029，2026-11-03，基线 `origin/release_2.15.3_SP20_261013`，`~/.local/bin/gradle` 6.8.3 + JDK8，`--offline` 缓存依赖即可完整跑）：`mic-gy-mobanku` 模块全量 39 tests / 3 failed 属存量——`MoBanLxTest` 需 Spring 基础设施（ApplicationContext 装载失败），`git stash` 回基线复跑失败集合一致判定；无内网依赖时不阻塞定向单测（`ShuJuBdDslRepositoryImplTest` 12/12 真执行），有内网权限环境时再补一次在线 `:mic-gy-mobanku:test` 终验。
- **Mockito 3.1.0 varargs 匹配**（DFHIS-32809，2026-10-20，df-mic-jichufw/mic-gy-jichufw 实证，mockito-core 3.1.0 来自 junit 4.12→mockito-junit-jupiter 3.1.0 依赖链）：stub `JdbcTemplate.queryForList(String, Object...)` 这类 varargs 方法时，`any(Object[].class)` 与 `AdditionalMatchers.aryEq(...)` 放 varargs 位**都不命中**（unstubbed 调用静默返回空集合，症状是"查回 0 行/Excel 只剩表头行/分批记录为空"，极易误判为生产代码 bug）；`ArgumentCaptor` 放 varargs 位捕获到的是单个元素（String→Object[] ClassCastException）。正确做法：末位用 `ArgumentMatchers.<Object>any()`（显式前缀+泛型避免绑定到 `queryForList(String, Class)` 重载）；需按批次区分或读实际参数时配 `thenAnswer` 从 `invocation.getArguments()` 取。
- **@Slf4j 日志断言与 Mockito 空集合默认值**（DFHIS-32985，2026-11-01，df-mic-lc-menzhen/mic-lc-menzhenjz `MzYiZhuFyServiceImplDanBaoTuiYaoJieSuanCheckTest` 16/16 实证）：① lombok `@Slf4j` 生成 `private static final Logger`，反射换不掉（JDK12+ 直接拒）；断言 warn/info 内容用 logback `ListAppender`：`(ch.qos.logback.classic.Logger) LoggerFactory.getLogger(被测类.class)` → `addAppender` + `setLevel(Level.WARN)` → finally 里 `detachAppender`，对 `getFormattedMessage()` 逐字段断言（logback-classic 在 test classpath 上即够）。② Mockito mock 未打桩的 List 返回方法默认返回**空集合**而非 null，下游 `isEmpty` 分支被静默改向：实证 `checkMenZhenYiZhuBeforeJieSuan` 的处方校验对 mock 返回的空药品列表直接抛"同一张处方的药品,不能分开收费"。对策：夹具里把触发前置校验依赖的字段留空（如 `chuFangId` 留空即跳过处方/自备校验、免 mock `mzYiZhuRepository`），或显式打桩；业务口径见 `dfhis-danbao-tuiyao-jiesuan`。
- **Mockito 未打桩的 Map 返回是空 Map，不是 null**（DFHIS-32963 W104 config BFF，2026-11-13，df-mic-bingliku/vteconfig）：`findRequest`/`lockObject`/`findRule` 这类返回 `Map<String,Object>` 的 mock 未打桩时给的是**空 Map**，生产代码里 `if (row == null)` 的「未命中/首次请求」分支被静默改向——本题一次性 28 个用例齐报 `CONFIG_IDEMPOTENCY_CONFLICT`（空 Map 被当成"已存在的回执"），症状看着像业务代码 bug。对策：`@Before` 里逐条显式 `when(repo.findRequest(anyString(), anyString())).thenReturn(null)`，并对 `lockObject`/`findDomainRow` 等按用例补 null 桩；runner 用 `MockitoJUnitRunner.Silent`，否则多个用例共用 @Before stub 会触发 `UnnecessaryStubbingException`。与上条「List 默认空集合」同源，**凡 mock 返回集合/Map 都要显式打桩**。
- **`Collections.unmodifiableMap(map)` 只是视图，不是拷贝**（同单）：DTO/命令对象构造里直接包 `unmodifiableMap(params)`，原 Map 后续修改会透传进去（本题测试 `commandParams_areDefensivelyCopied` 先红后修）。正确做法：`Collections.unmodifiableMap(new LinkedHashMap<>(params))`，并用两条断言锁住语义——改原 Map 不影响对象、对对象 `put` 抛 `UnsupportedOperationException`。
- **根构建禁用测试任务与测试源集**（DFHIS-32884，2026-10-26，df-mic-jj-menzhen 实证）：根 `build.gradle` 对 subprojects 禁用 `test`/`compileTestJava` 且 test 源集 `exclude '**/*'`，直接跑 `gradle :<module>:test --tests …` 会"BUILD SUCCESSFUL"但零用例（源集为空、任务被禁）。错误做法：改仓库 build.gradle 解禁或把 exclude 删掉。正确做法：仓外 init 脚本在 `gradle.projectsEvaluated` 中对目标模块 re-enable `test`/`compileTestJava`/`testClasses` 等任务，并 `sourceSets.test.java.setSrcDirs(['src/test/java'])` + `setExcludes([])` 复位源集，命令行 `-I` 传入，仓库内零改动（模板：`<requirement_dir>/enable-module-tests.init.gradle`）。
- **用仓外 init 脚本限定测试源码编译范围**（DFHIS-32406，2026-11-19）。当无关的存量坏测试卡住 `compileTestJava`，单加 `--tests` 仍会先编译整个 test 源集。在 `gradle.projectsEvaluated` 中对目标模块恢复测试任务和 `src/test/java`，清除根构建的全量排除，再用 `sourceSets.test.java.setIncludes([...])` 选定本次用例及所需测试夹具。通过 `-I` 加载后跑 `cleanTest test`，需要进一步选择执行类时再传 `--tests`。该方法已在 `mic-jj-guahao` 实跑，无需搬移测试文件或改仓内构建配置。
- **在本地定向测试中恢复旧基线的静态 mock**（同单 `df-bff-lingchuangmz` 实证）。若 Spring Boot 管理的 Mockito 3.1.0 缺少 `MockedStatic`，仅缩小测试源集仍无法编译使用静态 mock 的目标用例。在仓外 init 脚本适配 Spring 的 `dependencyManagement`，给 `testImplementation` 加 `mockito-inline`，将 `testCompileClasspath` 和 `testRuntimeClasspath` 的 core、inline 对齐到已验证的 3.12.4。两仓实跑配置见工单下 `evidence/refund-history-20261119/focused-tests.init.gradle`，相邻目录保存 JUnit XML。回执注明测试范围和临时依赖覆盖，独立记录默认构建的结果。
- **测试跑出来的未跟踪生成物**（DFHIS-32406，2026-10-21，df-mic-jj-menzhen / df-mic-yaokufang 实证）：跑 `:<module>:test` 后工作区会出现 logback 生成的未跟踪目录——`<module>/logs.dir_IS_UNDEFINED/`，部分仓还会生成一个字面名为 `D:/` 的目录（Windows 风格日志路径在 macOS 上被当成相对目录）。都不是源码，提交前逐个 `rm -rf`；且复跑测试会再次生成，每次交付前都要用完整 `git status` 重查，不能只用首次干净的结果。
- **`git status --short` 曾漏报未提交修改**（DFHIS-32809 实证，原因未定位）：前端 worktree --short 显示干净但实际有修改、后端显示 4 文件实际 7 文件，完整 `git status` 才揭示真相。交付前核对工作区一律用完整 `git status`，勿只看 --short。
- **`df-mic-jj-zhuyuan` 存量 `FeiYongControllerHzByConditionsSupplementTest.java:69,71` 在 JDK 8 下挡 `compileTestJava`**（DFHIS-33487 / DFHIS-33489，2026-12-09，`RC_2.16.1_250514` 与 `release_2.15.3_SP20_261013` 两线都有）：该测试用了 JDK 10+ 才有的 `Optional.orElseThrow()` 无参重载，Zulu JDK 8（＝152 Jenkins 口径）下编译报找不到符号，test 源集整体编译失败，`--tests` 指定的单类也跑不起来。错误做法：替别人改这个文件或动仓内 `build.gradle`。正确做法：仓外 `isolate-broken-tests.init.gradle` 经 `-I` 传入排除该文件（同上文「用仓外 init 脚本限定测试源码编译范围」），或 mv 出/mv 回；汇报写明「全量 compileTestJava 仍被存量测试挡住」，只报定向用例数。同仓另有 `JjZhuYuanFeignRegistrationTest` 2/3 存量失败（`mic-lc-*` Feign 扫描器断言），未改 Feign 注册/契约时与本改动无关。证据等级：两单 CONTINUITY 自述，评审未复跑；坏测试可能已被团队修好，动手前先确认它仍编译失败。

## Repository 分页 H2 测试：RC 基线推进后的两类失败（DFHIS-32371 实证）

纯单测优先；只有 QueryDSL 分页/投影这类必须验证 SQL 语义的场景才用 H2 内存库 + 合成种子数据（不连业务库）。跨会话恢复这类测试后基线推进会让上次能过的测试失败，按两类排查，都不是测试逻辑错：

- **integrity constraint at insert**：RC 给 entity 新增了非空列（实证：`DAYINBZ`/`KANGZHONGLIUYXJ`/`SHUNXUHAO`），旧种子 insert 缺列。修法：`@Before` relax 约束或种子补默认值，不要删测试场景；先假定 schema 漂移，再查断言。
- **IllegalArgumentException 属性映射/转换**：分页投影直带 entity 时 primitive 字段无法映射 null；Hutool `ConverterUtil.listConverter` 把 entity 的 `Integer`（null）拷到 DTO 的 primitive `int`（实证 `ruKuCs`）也会炸——这是生产代码路径，真实 null 数据同样会挂，需判断业务上是否恒有值，种子按生产口径补值。DTO 字段尽量用包装类型。

## H2 集成测试断言的行序确定性：固定时钟 + 随机 UUID 主键（DFHIS-32963 VTE P0.1，2026-11-14）

- **场景**：集成测试用 `Clock.fixed(...)` 固定业务时间戳，且被断言表的主键是随机 UUID（实证 `vte_pgrz.pgrzid`）。同一事务写出的两行（如 CREATE + MODIFY 操作日志）时间戳完全相同。
- **错误做法**：`SELECT ... ORDER BY caozuosj, pgrzid` 后用 `logs.get(0)` / `logs.get(1)` 断言先后顺序。排序键退化——时间戳并列 → 退化成按随机 UUID 排 → 行序随机 → 用例偶发红；本地绿过一次不代表稳定。**行下标不是业务契约**。
- **正确做法**：按业务键逐行定位——`WHERE huanzhepgjlid = ?`（修订 id）分别 `queryForMap` 取 CREATE 行与 MODIFY 行再断言；「先 CREATE 后 MODIFY」这类顺序语义用指针字段表达（后者的 `revision` 指向前者的 id），不要用行号表达。真实库/合成库同理。
- **顺带**：固定时钟会让同批所有行的 `caozuosj` 相同，任何「按时间排」的分页/去重/取最新断言同样不可靠；确需顺序时给业务行加显式递增序号列，不要指望时间戳列。

## 复杂分组COUNT须执行真实查询，不能只验证编译

来源DFHIS-32386（2026-10-08，洛宁SP16物品核销OOM）：旧Hibernate在`count(distinct concat(...))`处报HQL解析错误，compileJava通过仍不能证明SQL可运行。对复杂病人日期分组，应在独立合成数据库里直接执行生产Repository，覆盖COUNT、分组后分页、跨页遍历、三类别及当前页UDI。使用现有SQLQueryFactory可规避该旧HQL限制，无需改构建或全量fetch后切片。

同类坑（DFHIS-32406，2026-10-22，df-mic-jj-menzhen）：QueryDSL `numberTemplate` 在 `CASE ... THEN` 内拼 `*`，Hibernate 5.4.12 真实解析报 `QuerySyntaxException: unexpected token: *`；只断言生成 JPQL 字符串或 H2 执行都可能通过，必须用同版本 HQL 解析器或部署后真实入口验证。修法与断言写法见 `dfhis-herbal-prescription-dose-consistency` 的“收费可退量的 QueryDSL 写法”。

切换原生QueryDSL SQL时，别名`new QEntity("alias")`不是实际表名：相关子查询要显式`.from(Expressions.as(实际Q表, 别名Q))`，否则会查询不存在的alias表。`coalesce()`在旧QueryDSL返回Coalesce而非StringExpression，复杂字符串键须核实表达式类型。H2仅用于合成SQL正确性/有界响应验证；其耗时不能称医院RT、冷启动或生产收益。

缺少测试驱动且禁止改构建时，可由仓外Gradle init脚本将H2驱动仅加入Test任务classpath；不改变产品运行依赖。编译器堆不足可用命令行JVM参数解决，但不能将javac堆调整写成业务服务OOM修复。

- **合成 schema 必须能执行生产 SQL 选取的每一列**（DFHIS-32963 VTE P0.3，2026-11-14，df-mic-bingliku/vteworkbench 实证）：`TIMELINE_SQL` 内层子查询漏选 `j.binglijlid`，外层 `COALESCE(jl.xinzengbljlid, jl.binglijlid)` 在只断言 SQL 文本或只编译时全绿，真实执行才报 `Column "jl.binglijlid" not found`。错误做法：只测字符串拼接，或用与生产列集不一致的合成 DDL。正确做法：合成库按生产列集建表，让集成测试真实执行仓库方法；派生表/子查询必须选出外层引用的每一列。

### QueryDSL-SQL必须验证生产连接提供器与事务代理

来源DFHIS-32386（2026-10-09回归）：前一天H2测试用`() -> conn`直接注入裸连接，SQL/分页/并发全部通过；现场`SpringConnectionProvider`却在COUNT取连接前报`Connection is not transactional`。JPA切换SQLQueryFactory时遗漏了事务边界，裸连接测试掩盖了缺陷。

- 核验实际消费的querydsl-sql-spring版本与SpringConnectionProvider字节码；该提供器要求连接绑定当前Spring事务，裸JDBC正确不等于生产链路可运行。
- 在共同SQL入口（如Spring管理的Repository公开方法）建立只读事务，或在每个Service公开入口建立事务；若旧入口自调用新入口，不能只给被自调用方法加注解。BFF本地事务不能替代远程服务事务。
- SQL集成测试使用真实SpringConnectionProvider与由生产注解驱动的Spring事务代理、独立合成库；不能在测试类自动加事务来掩盖生产方法漏注解。先记录缺注解时的失败，再验证修复。
- 覆盖接口方法到实现的注解解析、分页/COUNT/UDI/并发、无代理负例、SQL异常后连接解绑和事务同步状态清理。保持纯单测与SQL集成测试分层，不启动完整业务应用、不连医院库。
- JDK、Gradle、H2驱动仍由仓外配置提供；不得为修复改构建/锁文件或绕过共享契约发布。源码/本地运行通过不等于医院包已更新，部署后需核验实际JAR指纹并重测原入口。

## 依赖仓库 403 时：定向 javac + JUnit 直跑兜底（df-mic 仓）

场景（2026-09-25，df-mic-jj-zhuyuan v_blzk 根治实证）：`df-mic-api` 等内部仓库当前凭据无下载权限（403），gradle 全量构建跑不起来，但 `~/.gradle/caches` 里有前一天成功构建留下的全部依赖 jar。此时不改构建文件、不求人开权限，用定向编译验证改动闭包：

- **JDK 用 11**（`/opt/homebrew/opt/openjdk@11`，与仓库工具链一致），javac 显式列入改动的实体/装配器/服务/测试类为编译单元，类路径从缓存精选 jar。
- **离线模式要带完整仓库清单**：只配部分仓库时 `--offline` 匹配不到缓存里已有的件，误判"缓存没有"。
- **缓存高版本污染必须剔除**：spring-boot 3/4、spring 6/7、spring-data 3/4、hibernate 7.x、mockito 5、logback 1.5 等 jar 混进类路径会报 Java 17 类文件/行为不兼容——编译错先怀疑污染，不是代码错。
- **lombok 只能一个版本且置顶**：多个 lombok 混在类路径低版本抢先导致注解处理失败；把 1.18.12 放类路径最前，且 `-processorpath` 只放它。
- **汇报口径**：注明"本地定向 javac 编译 + JUnit 直跑全绿，建议在有内网依赖权限的环境跑一次 `./gradlew :<module>:test` 做最终确认"，不冒充完整构建通过。

## 仓内无 JUnit/dftest 依赖时：纯 JDK main 断言测试

老 SP 服务仓（如 df-sapi mic-sapi 的 SP15 分支）常无 JUnit/dftest 依赖，而交付门禁"改动必须编写测试用例"又不允许为此改构建文件。落地路径（DFHIS-32062 先例，ORIGIN-11194 2026-09-21 复用，17/17 断言）：

1. 测试写成 `src/test/java` 下的普通类 + `main` 方法（包路径同生产代码），自行计数断言；全部通过打印 `[单号] all N assertions passed`，任一失败非零退出。
2. 断言按四象限设计：缺陷主场景（复现触发条件的配置下，修复后行为正确）、默认配置（无该配置时无回归）、原实现基线（固化缺陷成因，防修复被悄悄移除）、字段复制完整性（转换器不丢字段）。
3. 用一次性 init-script 注册 JavaExec 任务运行，仅命令行使用、不改仓库任何构建文件：

   `gradle -I <req>/run-xxx.init.gradle :<module>:<taskName> -x generateGitProperties`

   init 脚本模板：`rootProject { project('<module>') { tasks.register('<taskName>', JavaExec) { classpath = sourceSets.test.runtimeClasspath; main = '<测试类FQCN>' } } }`
4. 时间戳/日期类期望值禁止手算（ORIGIN-11194 毫秒→日期基线手算错一轮后返工），用同一时区的格式化代码生成期望值再断言。

## 与其它技能联动

- Reopen 教训第 #8 条：HIS 改动必须同步单元测试，零测试交付一律不合格
- `dfhis-reopen-lessons`：[dfhis-reopen-lessons](../dfhis-reopen-lessons/SKILL.md)
- 代码约束：`yunxiao-requirement-archiver` 第 13 步"单元测试"门禁
- 收尾流程：测试通过 + 编译通过 + 截图（UI 需求）→ 云效评论 + 字段回写

## 关联 dfhis 规范来源

- 本技能包基于 DFHIS 团队 Java 后端单元测试基线文档（2026-08-25 沉淀）。
- 与服务端发布的 `dfhis-skill-pack.zip` 同步更新。
