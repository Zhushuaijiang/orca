# DFHIS Runtime Toolchain

Use this reference before frontend builds, Jenkins builds, dependency installs, or verification commands that depend on Node, npm, yarn, pnpm, Java, Gradle, or Maven versions.

## Selection Order

Choose the runtime in this order:

1. Repository-pinned version: `.nvmrc`, `.node-version`, `package.json#engines.node`, `package.json#volta.node`, `pnpm#packageManager`, `.npmrc`, `.yarnrc`, `.yarnrc.yml`, lockfile, or Jenkinsfile.
2. Workspace/project family evidence from path, repository name, package name, harness output, or environment document.
3. User-specified environment name in the prompt.
4. Fallback table below.

Do not override a repository-pinned version with the fallback table unless the pinned version is missing, malformed, or known to be stale for that repository.

## Fallback Node Versions

| Project family | Default Node | Evidence examples |
| --- | --- | --- |
| HIS / 云HIS / DFHIS frontend | Node 18 | `df-web-*`, non-YGT HIS frontend repositories, HIS Yunxiao requirements, local HIS environment builds |
| 医共体 / YGT frontend | Node 22 or Node 24 | `df-ygt-*`, `df-ygt-main`, YGT harness, 医共体 environment, YGT Jenkins jobs |

Backend Java builds must follow the repository Gradle/Maven wrapper and Jenkinsfile first. Use Node rules only for frontend/package steps in mixed repositories.

For 医共体/YGT repositories without a pinned Node version, prefer Node 22 for reproducible local builds. Use Node 24 when the repository, Jenkins job, user request, or existing installed toolchain explicitly points to Node 24.

## Local Shell Switching

Before install/build:

1. Print `pwd`, selected project family, selected Node version, and the evidence used.
2. Prefer the repository's own tool manager:
   - Volta: let `package.json#volta` select the runtime.
   - nvm: `nvm install <version>` then `nvm use <version>`.
   - fnm: `fnm install <version>` then `fnm use <version>`.
3. If no manager is available, fail clearly and report the required Node version. Do not run the build on the host default Node just to see what happens.
4. Run `corepack enable` when the repo uses pnpm or Yarn Berry, but avoid package metadata churn. If a tool modifies `package.json` only to auto-pin `packageManager`, revert that generated side effect unless the repository already expects it.
5. Use the lockfile package manager:
   - `pnpm-lock.yaml` -> pnpm
   - `yarn.lock` -> yarn
   - `package-lock.json` -> npm

## Jenkins Switching

For Jenkins builds:

- Select the Jenkins job from the requested environment and project family.
- Record the selected environment, branch, job name, project family, Node version, and evidence in the handoff.
- If the Jenkins job has its own Node parameter, set it to the selected version.
- If the Jenkins job does not expose Node selection, inspect Jenkinsfile/job docs when available and report the expected Node version before triggering.
- Do not trigger a build when the requested project family and selected job clearly disagree, such as YGT branch on a HIS-only Node 18 job, without user confirmation.

## 152 后端发布（df-mic-*/df-bff-*）

`his-workflow-harness` SKILL「152 专用编译/发布任务」条目引用本节为口径正本。DFHIS-32807/32776 定下的坑不在 harness 里完整复述：专用 Job 提交号校验必须用完整 SHA；共享 `winbff-*-test` 任务随后用同目录 `/root/his-prod/<app>/source` 重建并把分支镜像覆盖回 RC 镜像，因此 Job 内必须三重断言（源码 HEAD / 源码 grep 新增方法 / `unzip -p <jar> <Impl>.class | strings | grep -c <方法名>` 大于 0）；缺字段先核对 Pod 镜像 tag/创建时间再怀疑业务代码。

**复测前再核一次（DFHIS-33294 复现，2026-11-25）**：`df-bff-lingchuanggy` 按需求 Job 部署 152 成功后，到复测时已被共享 `winbff-linchuanggy-test` #388 重建覆盖回旧版。隔天/跨会话复测、或期间有人触发过共享 `*-test` 任务时，先核 Pod 镜像 tag/创建时间是否仍是本需求那次部署；被覆盖就重触发本需求的按需求 Job（本例 `winbff-linchuanggy-DFHIS-33294-152-20261123` #2，镜像 `2026.11.25.10.04.26`），等 Nacos dev 实例健康接管后再跑验收，不要先怀疑业务代码或自己的分支。

按需求后端发布链（DFHIS-33005/DFHIS-33005 df-bff-lingchuanggy 实证，2026-11-03）：

1. 部署前先判分支纯前向：`git merge-base <feature> <RC>` 等于 RC tip，且 feature 相对 RC 仅极少量提交（本例 1 个）。纯前向才零回滚风险；RC tip 可能带他人已上线修复，覆盖式发布需用户确认，拿旧分支直接覆盖会回退它们。
2. 无共享任务可借道时新建按需求 Job：命名 `winbff-<svc>-<REQID>-152-<yyyymmdd>`（先例 `winbff-linchuangmz-DFHIS-32329-152-20261022`、`winbff-linchuangzy-DFHIS-32915-152-20261030`、`winbff-linchuanggy-DFHIS-33005-152-20261103`），从最近一个按需求 Job 复制再改内部命令；不改共享 `winbff-*-test` 任务。
3. Job 内命令模板：`cd /opt/deploy && ./build_app_img.py <svc> <feature-branch> && ./publish_app.py <svc>`；产物镜像 `192.168.1.154:8888/prod/<svc>:<构建时间戳>`。
4. 发布成功判据链（逐环核对）：Jenkins 构建 #N SUCCESS → 镜像 tag 与构建时间一致 → `deployment.apps/<svc> image updated` → nacos（192.168.1.151:8848，dev 命名空间）该服务实例 healthy 且实例数符合预期（本例 2 实例）。接口新增字段未生效时按此链条排查，与三重断言并列。
5. 本地预检（JDK8 + Gradle 6.8.3，`gradle test bootJar -x generateGitProperties`，worktree 内 `-x` 必加，见 `his-workflow-harness/references/runtime-toolchain.md` 的 worktree 构建坑）只回答"能否构建"，不能替代部署后的在线复测。

## 私服包 404 离线救援（df-ui 1.7.550 配方，DFHIS-33089 实证 2026-11-08）

`@df_scope/df-ui@1.7.550` 在 Aliyun 私服已下架（404），且 yarn 1 `--offline` 救不了：`~/.yarn-cache` 里同名条目若是裸 `node_modules` 目录（无 `.yarn-metadata.json`），offline 解析仍会去拉 URL 然后失败。按序尝试：

1. **找历史救援包**：历次需求 evidence 目录可能存过 tgz，先全局搜 `df-scope-df-ui-*.tgz`（先例：`~/workspace/yunxiao/DFHIS-31955/evidence/toolchain/df-scope-df-ui-1.7.550.tgz`）。把 `package.json`/`yarn.lock` 的该依赖临时指到 `file:<tgz>` 安装，装完**还原 package.json/yarn.lock**（node_modules 保留即可）。
2. **救援包可能缺文件**：DFHIS-31955 那份是重建包，缺 `lib/theme-chalk`，webpack 构建报 `classes.css` not found。从其它仓 `node_modules/@df_scope/df-ui@1.7.650` 把 `lib/theme-chalk` 整目录拷进 1.7.550 包补齐（仅本地 node_modules 改动，不提交）。
3. 都没有再找其它仓现成 `node_modules` 里同版本包目录复制。装齐后 Node 18 + `--openssl-legacy-provider` 正常构建；构建后还原 `public/config.json`。

补充：`df-web-vte` / `df-web-main` 的私服 E401 与上面的 404 不同——`df-web-main/.npmrc` 只有 registry/scope，authToken 在 `~/.npmrc`；单独 `npm ci --userconfig=<df-web-main>/.npmrc` 会 `E401 Incorrect or missing password`，`--offline` 又因 `@df_scope/df-ui@1.7.652` 不在 npm cache 报 `ENOTCACHED`。正确做法是把两个 `.npmrc` 拼成临时文件再 `npm ci`（2026-11-10 实测 510 包 13s）；完整配方与仓内验证入口见 `dfhis-vte-system`「df-web-vte 工位本地依赖与验证」节。

另：worktree 里 `gradlew` 常丢执行位，用 `bash gradlew` 代替；Gradle 联网构建的 Nexus 凭据 init 脚本在本机 `~/Desktop/init.gradle`（`-I` 引用，勿入库）。

## Orca overlay/CoWFS worktree：整目录软链可跑测试但构建缺包时改逐包软链（2026-11-11 实证）

常规 `ln -s <sibling>/node_modules node_modules` 不是构建保证。DFHIS-32963 hsz 工位借兄弟 worktree 依赖时，Jest 的 `NODE_PATH` 跑法可用，但 webpack build 仍在 `moBanForm.vue` 的 `../../../node_modules/...` CSS import 及 `webpack/url-loader` 处报缺包；整目录 `node_modules` 软链在该 overlay/CoWFS 工位也未让这些路径正常解析。

处置：先比较两检出的 `package.json`/锁文件，确认依赖同版；再在本工位建真实 `node_modules/` 目录，把兄弟 `node_modules` 的**每个包逐项软链**进来。scoped 包要建真实 `node_modules/@scope/` 目录，再逐包链接，不能把 `@scope` 本身当普通包一次链接。Node 18 下可直接跑 `node node_modules/@vue/cli-service/bin/vue-cli-service.js build --no-clean`，老 webpack 按需加 `NODE_OPTIONS=--openssl-legacy-provider`。软链只作本地验证，不进提交；构建副作用与还原规则仍按各仓指南执行。此配方是上述解析失败时的降级路径，不要据此把普通 worktree 已验证可用的整目录软链一概判错。

## Evidence Summary Format

Use this compact format in final or handoff text:

```text
Environment: 本地152开发环境
Project family: HIS frontend
Runtime: Node 18
Evidence: .nvmrc or fallback HIS rule
Command: <package-manager> <script>
Result: <summary>
```
