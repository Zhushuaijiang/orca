
## 公司 npm 源旧版本下架与 worktree 构建坑（DFHIS-32288，2026-09-03）

- packages.aliyun.com 私有源会**清除旧版本**（packument 与 tarball 同时 404，如 @df_scope/df-utils@0.8.35、@df_scope/df-ui@1.7.597）。老仓库按原 yarn.lock 安装会 404，且 yarn 缓存空壳条目（只有目录无内容）无法命中；篡改缓存内容会触发 integrity 校验失败。合规做法：不改动仓内 lock，复制到临时目录替换为仍存在的邻近版本完成本地构建取证，交付说明中注明版本差异并建议 Jenkins 复核；根治需依赖版本治理任务。
- Gradle 插件 `generateGitProperties`（jgit）**不识别 git worktree**（repository not found: .git/worktrees/...）。在需求隔离 worktree 内跑 gradle 时加 `-x generateGitProperties`；Jenkins 正常克隆不受影响。复现：DFHIS-32196/32138（dfhis-reopen-lessons §28）、DFHIS-32391（df-mic-lc-zhuyuan）、DFHIS-32334（df-mic-jichufw、df-bff-lingchuangmz，2026-09-09）。报错含 `.git/worktrees/` 且发生在该任务即为此坑，仅命令行排除，禁止改构建文件。
- worktree 里 `gradle/wrapper/gradle-wrapper.jar` 常缺（该 jar 被 .gitignore 忽略、各分支均未提交），`bash gradlew` 报"找不到或无法加载主类 org.gradle.wrapper.GradleWrapperMain"即为此坑：直接用 `~/.gradle/wrapper/dists/gradle-<版本>-bin/<hash>/gradle-<版本>/bin/gradle` 发行版直跑（版本与 gradle-wrapper.properties 一致），不要把母仓 jar 复制进 worktree（DFHIS-33081，2026-11-09 实证）。

## df-his-api 契约改动的依赖方本地编译三坑（DFHIS-32547，2026-09-20）

多仓需求改了共享 `df-his-api` 后，依赖方（mic/bff）本地编译吃不到新字段的排查顺序（按序逐项试）：

- **changing SNAPSHOT 缓存竞争**：`df-his-api` 本地 `gradle install` 到 `~/.m2` 后，依赖方在线解析仍选远程旧 timestamped 快照（全局 `~/.gradle/init.gradle` 已注入 mavenLocal 也一样）。解法：`cp ~/.m2/.../xxx-api-3.0.0-SNAPSHOT.jar` 覆盖 `~/.gradle/caches/modules-2/files-2.1/com.df.cbhis/<api>/3.0.0-SNAPSHOT/<hash>/` 下的 jar，再 `gradle --offline compileJava/test`。注意：清空 files-2.1 下该 api 目录后重新在线编译，会重新拉回远端旧版，无效。
- **发布前本地预验证消费方编译（DFHIS-32971，2026-11-01 实证，优先于上面的缓存覆盖 hack）**：契约改完未 `uploadArchives` 时验证消费方（BFF）编译：① df-his-api 侧 `gradle :<api模块>:install -x test --offline` 装进 `~/.m2`（该仓**无** `publishToMavenLocal` 任务），`unzip -p` 核验 jar 含新字段；② 需求归档目录（不进任何仓）写 init script：`allprojects { buildscript { repositories { mavenLocal() } } repositories { mavenLocal() } }`；③ 消费方 `gradle compileJava -x test -I <归档>/init.gradle`，**别加 `--offline`**——消费方 gradle 缓存已有该 SNAPSHOT 旧条目时 offline 直接解析缓存旧 jar（编译报"找不到符号"），去掉 --offline 后 mavenLocal 优先命中、私服不可达无妨；④ "确用新快照"铁证：让消费代码调用新 getter（旧 jar 没有该方法），编译通过即证明。禁止为本地验证改消费仓 build.gradle 注 mavenLocal（构建/锁文件红线）。
- **settings.gradle include 被注释**：df-bff-guahaosf 等仓 `//include 'xxx-api'` 被注释，但 service 的 build.gradle 仍用 `project(':xxx-api')` 引用（仓内既有状态，CI 另有口径）。本地编译用 sed 临时启用 include，编译后 `git checkout settings.gradle` 还原；禁止把构建文件改动混进需求提交。
- **generated Q 类入库口径不一**：df-mic-lc-zhuyuan 的 `src/main/generated` 提交入库（新增 @Entity 后对应 Q 类必须 git add——漏提交是评审阻塞项）；df-mic-yaokufang 的 `.gitignore` 忽略 `src/main/generated/com`（Q 类不入库，编译通过即可）。APT 会"顺手"生成他人实体的未同步 Q 类（如 QYZ_BingRenYzUdiGl），提交前 `git status` 甄别，只 add 本次新增实体的 Q 类。
- **QueryDSL 常量投影**：查询常量列不能用 `.as()`，用 `Expressions.asString("...").as("alias")`，否则编译报错。

- **init script 不要 key 在仓内 build.gradle 的 `SNAPSHOT_URL` 常量上（DFHIS-32978，2026-11-10 实证）**：`df-mic-jj-menzhen` 根 build.gradle 没有 `SNAPSHOT_URL`，照抄按该常量拼仓库的 init script 会**静默不加任何仓库**，编译直接找不到依赖。改用上面的 mavenLocal init script，或显式 `file:///tmp/<m2>` 仓库；若 file 仓库里放了陈旧 jar（如 `dfmessage-spring-boot-starter` 缺新 setter），会报基线符号错（`MenZhenGhMessage.setShengChengJzXxBz`）——在基线 commit（HEAD~1）的 worktree 里复跑同一编译，同样报错即可判定预存，不要当成本次改动引入。

## 预存坏测试挡整仓 compileTestJava：定向 javac + JUnitCore 退化（2026-11-01 扩仓）

仓内预存测试依赖版本不兼容会挡**整仓**测试源集编译：`--tests` 过滤无用（gradle 仍编译全部测试源），也不能改别人的测试文件绕过。已实证三仓：jj RC 线、df-mic-yaokufang（`YaPinTaiZhangRiQueryTest`）、df-bff-lingchuangmz（`HerbalRefundTest`，DFHIS-32406 引入，用 `MockedStatic` 需 mockito 3.4+ 而本地解析到 mockito-core 3.1.0；2026-10-28 该仓整仓 test 还能跑，坏测试系之后合入）。判定预存而非本次引入：`git log` 该测试文件看归属单号与合入时间。退化路径：

1. 主代码先 `gradle compileJava -x generateGitProperties --offline`（worktree 内）。
2. 定向编译测试：junit-4.12.jar 与 hamcrest-core 从 `~/.gradle/caches/modules-2/files-2.1/` 取，`javac -encoding UTF-8 -cp "build/classes/java/main:$JUNIT:$HAM" -d /tmp/<t> src/test/java/**/<Test>.java`。
3. `java -cp "/tmp/<t>:build/classes/java/main:$JUNIT:$HAM" org.junit.runner.JUnitCore <FQCN>`。

交付说明注明"定向运行因预存坏测试非本次引入"，不要顺手修别人的测试。

## worktree `.git` gitfile 误指与 init script 三件套（DFHIS-33236，2026-11-19）

- **`.git` gitfile 必须指向 worktree 管理目录**：把 worktree 的 `.git` 文件改写成主仓 `.git`（而非 `<main>/.git/worktrees/<name>`）后，`git status` 报告的是主仓的分支与脏文件状态，会误判 worktree 损坏。修复：`find <main>/.git/worktrees -name gitdir` 找到该 worktree 的管理目录，把 `.git` 内容改回 `gitdir: <管理目录绝对路径>`，status 即恢复 hotfix 分支与 ahead 计数；临时指主仓跑完测试要立刻改回。
- **`git clone --no-local` 空工作树幻影 `D`**：源仓当前 HEAD 是 linked-worktree 分支时，克隆出的工作树可能为空、`git status` 显示整批 `D` 幻影条目。`git reset --hard HEAD` 即物化工作树，不是 clone 失败；随后 checkout/cherry-pick 正常。
- **`generateGitProperties` 不能用 `-x` 时改仓外 init script**：`-x` 只挡显式调用，生命周期隐式触发或统一脚本执行时失效。`/tmp/disable-gitprops.gradle` 全局禁用（不改构建文件）：
  ```groovy
  allprojects {
      plugins.withId('com.gorylenko.gradle-git-properties') {
          tasks.matching { it.name == 'generateGitProperties' }.all { it.enabled = false }
      }
      tasks.matching { it.name == 'generateGitProperties' }.all { it.enabled = false }
  }
  ```
  执行 `gradle -I /tmp/disable-gitprops.gradle ...`。
- **存量坏测试挡 compileTestJava 的 init script 隔离法**：`mv 出/mv 回` 之外可用仓外 init script 的 `sourceSets.test.java.exclude` 精确剔除坏测试文件，仓内零改动、不用还原（实证：df-bff-lingchuangmz `MenZhenBIngLiServiceImplHerbalRefundTest`、df-mic-lc-menzhen `FaTuiYaoAppServiceImplHerbalRefundTest`，均为 Mockito.mockStatic 老 API 不可用）：
  ```groovy
  allprojects {
      plugins.withType(JavaPlugin) {
          sourceSets.test.java.exclude '**/MenZhenBIngLiServiceImplHerbalRefundTest.java'
      }
  }
  ```

## 发布线构建失败归因：node 版本 vs 私服版本下架（2026-11-12 永州 hnxx 线实证）

- **归因看 install 日志，不看口头归因**：用户说"node 版本的问题"不等于事实。先翻 `yarn install` 日志找 `404 Not Found`——有 404 就是依赖取不到，与 node 无关（本次真因即如此，node 相关检查全部为阴性）。
- **否定 node 归因的可复现证据清单**（本次逐条查过）：仓内无 `.nvmrc` / `package.json#engines` / `--openssl-legacy-provider` 差异；两线 build 脚本、`webpack 4.47.0`、`@vue/cli 4.5.12`、`resolutions` 完全一致；依赖树 engines 扫描 **0 个包要求 node>=18**（**yarn.lock v1 不记录 engines**，必须装完后扫 `node_modules/*/package.json`）；peer 兼容（`@df_scope/df-ui` peer `vue ^2.6.12` 兼容本线 vue 2.6.12，`df-bui` engines `node >= 10.16.0`）。这几条全对不上才回到 node 版本。
- **两种场景两种合规做法，别混**：
  - A. **本地取证 / 只想跑通构建** → 按本文件「公司 npm 源旧版本下架」节口径：**不改仓内 lock**，仓外替换为仍存在的邻近版本取证，交付说明写版本差异。
  - B. **发布线本身在构建机上构建失败**（tarball 404 → `yarn install` 直接失败，构建机干净安装必挂）→ 唯一真修是**在该发布线内把 `@df_scope` 依赖对齐到私服现存版本**（同仓先例 SP16 `e000bbeff`：摘掉 df-bui、df-ui 升到私服现存版）。这属于用户明确授权的构建修复（需求红线"不改构建/锁文件"在此有例外），必须在交付说明写明跨版本升级的运行时回归风险。`yarn.lock` 由 `yarn install` 重生成，提交前核对 diff 只落在被改条目及其新传递依赖（本次 3 个 @df_scope 条目 + splitpanes 2.4.1 + decimal.js 10.6.0），多出无关条目就回退重做。
- **私服探测**：token 在 `~/.npmrc`；用 `Authorization: Bearer <token>`，用 Basic `admin:token` 会一律 403 假象；packument 与 tarball 分开探（404=已下架，200=仍在发布）。各线钉的版本要逐线探，不能只探主交付线——本次即发现另一条线的 df-utils 0.8.47 同样已下架（构建机缓存若不含该包，同样会挂）。
- 附带：`build/version.js` 每次构建回写 `public/config.json`，提交前必须 `git checkout -- public/config.json` 还原（既有口径，见记忆 df-his-repo-base-branches）。

