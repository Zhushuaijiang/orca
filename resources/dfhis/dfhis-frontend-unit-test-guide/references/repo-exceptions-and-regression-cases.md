# dfhis-frontend-unit-test-guide — 各例外前端仓存量失败口径与专项回归案例

## 例外仓：df-web-zhuyuanhsz 全量单测的存量失败与 vm 沙箱锚点（2026-11-02 实证）

来源：DFHIS-DFHIS-32996 护理记录单修复 worker 全量回归（基线 37db5285）。

- **存量失败**：`tests/unit/yiZhuZhengLiTimeDisabled.spec.js`（DFHIS-32307 医嘱整理页，import `@/pages/yiZhuZhengLi/yiZhuZhengLiUtils`，与护理记录单改动零交集）3 例在基线上即失败。判定法同上（独立基线 worktree 复跑），且**禁止对共享当前树 git stash 取证**：本次实施 worker 用 stash 证明预存在却没留单独日志，主 agent 打回要求基线只读提取/临时 worktree 补精确证据——"声称复跑过"不算证据，基线复跑结论必须有独立日志落档。报告单列存量失败，不算回归。**2026-11-16 状态更新（用户纠正）**：这两个套件已按要求修掉，不要再按「存量红项」上报——VTE 合 `RC_2.16.1_250514` 时用户连问「—2 个存量失败套件问题修复了吗？？」「把这两个存量测试问题修了」，最终提交 `d928053b` 推 RC，`37/37` 套件、`403/403` 用例全绿。修法都是测试侧：`nursingRecordMultiselectDisplay` 把他机绝对路径改为 `path.resolve(__dirname, '../../src/...')`；`yiZhuZhengLiTimeDisabled` 让测试显式传 `originRow` 页面快照，对齐 DFHIS-32307 已文档化的契约，生产逻辑未动。**「不为它改测试代码」只适用于尚未被用户点名的存量红项**；用户点名后要按测试侧缺陷修，不能拿「基线就红」收口。清单随基线演进，以基线复跑为准。
- **vm 沙箱提取真实方法体**的既有范例在 `tests/unit/advanceConfigSave.spec.js`（大组件不整体 mount，extractBlock 提取方法体 + 真实模块依赖注入）；护理记录单链路新增锚点 `tests/unit/nursingRecordOptionPersistence.spec.js`（覆盖矩阵与"async 方法无返回值、断言取 editedHuLiJlMap"等构造要点见 `dfhis-huli-jilu-edit-save-chain`）。
- **vm/new Function 提取的适用边界**（2026-11-04 DFHIS-33031 协调者纠正）：提取路线只适合同步、this 依赖少的方法体；被测方法含 `await`、深度 `this` 耦合或模板语法时会连环踩坑（new Function 体里 await 语法错误、this 工厂失真）。此时停止在抽法上反复修补，直接按上面第 82 行路线把判定/装配/合并/回调处理抽成 `src/<module>/utils/xxx.js` 纯函数、组件薄调用，测试原生 import util 断言（DFHIS-33031 的 `chongFuTiXingMode4.js` 即此形态，jest 16/16 一次跑通）。已用 vm 路线跑通则不必返工，不为统一风格重写既有 spec。
- **2026-11-10 二次实证（DFHIS-32963 B23 VTE 显示列，基线＝栈顶 `zhushuaijiang/dfhis33047-delivery`）**：全量 jest 18/19 套件、136/139 例，红套件为 `yiZhuZhengLiTimeDisabled` 3 例（与本次 4 个改动文件 import 图零交集）。同分支后续全量（23 suites、218 例）多出第二个固定红项 `tests/unit/nursingRecordMultiselectDisplay.spec.js`：suite 级 ENOENT，spec 内硬编码了他人开发机绝对路径（`<other-dev-home>/Documents/DF/df-web-zhuyuanhsz/...`），与业务改动无关；两个红项当时均未改（2026-11-16 已按用户指令修复，见上条），套件/用例数随基线演进，以基线复跑为准。同次实证：**全量 `yarn lint --no-fix` 崩在未触碰的 `src/components/base/xm-form.vue:259`**（`TypeError: Cannot read properties of null (reading 'range')`，Node 18/22 均复现，与 menzhenysz/yewugymk 的 `template-curly-spacing` 崩溃同族）→ 报告按 DFHIS-32406 口径拆两行：「本次改动文件定向 lint 0 新增（附 hunk 证明未触碰基线报错行）」+「全量基线崩在哪个文件哪行」。`yarn build` 会改写版本戳类文件（`public/config.json` 一类），构建成功后原样还原再核对 `git status`。
- **复核轮定向 lint 口径＝改动文件零错误，不是"0 新增"（2026-11-10 同日复核打回实证）**：首版交付按 DFHIS-32406 口径报"改动文件定向 lint 0 新增（附 hunk 证明三处 error 均为基线既有：comma-dangle 尾逗号、no-multiple-empty-lines 空行、no-new-func）"，复核仍打回要求修复——改动文件内的 lint 错误必须清到 **0 error / 0 warning** 才算过；全仓崩溃点（xm-form.vue:259）复核方明示豁免，不算交付方的。修复方式：可 --fix 项直接修；`new Function` 求值改 `node:vm` 执行转换后的源码（"仓内已有同类 new Function"挡不住复核），确需保留违规才写行内 `eslint-disable-next-line` 并附理由。
- **`vm.runInNewContext` 跨 realm 让 `deepStrictEqual` 误判（2026-11-10 实证）**：用 `node:vm` 执行转换后的函数源码时，`runInNewContext` 开新 realm，其 Array 原型与主 realm 不同，`assert.deepStrictEqual` 把内容相等的数组误判为不等（表现为"业务逻辑失败"的假红）。正确做法：`vm.runInThisContext`（同一 Node realm）包装具名执行函数，无需改断言。

## 例外仓：df-web-menzhenysz 的存量失败与文件级 swap 归因（2026-11-03 实证）

来源：DFHIS-33029 独立 testing worker 全量回归（基线 origin/release_2.15.3_SP20_261013）。

- 存量失败：`tests/unit/bingLiComReadiness.spec.js` 3 例在基线与实现版复跑结果相同。根因签名：spec 夹具 ctx 缺少 `mountMenZhenBingLiToolbar` 方法，该方法由 DFHIS-32745（提交 cd05245b2）加进 `src/components/MenZhen/bingLiCom.vue`（:654 调用），spec 未同步——与后续需求无关，不为它改业务或测试代码。判定口径为「不新增失败套件」；当日全量 58/59 套件、523/526 用例，数量随基线漂移，不要硬编码。
- 在 detached worktree 基线复跑之外，只有少量文件改动时可先试更轻的**文件级 swap**：把本次改动的文件 cp 到仓外 /tmp 备份 → 拷回基线版本复跑同一 spec 做归因分类 → 还原实现文件后立即 `git diff --stat` 核对 + 定向重跑一次 spec 验证完整还原，全程日志落盘归档。仅适用于**独占隔离 worktree** 的复跑任务；共享/并发树禁用（等于短暂改写共享生产文件，等价于被禁止的 git stash 取证），且只允许 swap 与归因直接相关的少数文件。
- 混合运行时注意：`tests/unit` 之外还有纯 node 断言脚本目录（如 `tests/<目录>/*.test.js`，jest 不发现，须 node 直跑）。复跑报告把两者分别列：全量 jest 套件数/用例数 + 独立 node 直跑逐条结果。
- **真实源码方法抽取工具（2026-11-05 DFHIS-33053 实证）**：本仓已有 `tests/support/sourceMethodTestUtil.js`（`extractMethodBody`/`runMethod`/`bindMethod`/`loadEsmConsts`/`runTests`），jest spec 与纯 node 均可复用，不要再手写 `new Function`。它按方法名从 `.vue` 的 `<script>` 或 mixin `.js` 取方法体，包成 `with(this){...}` 以 fake ctx 为 this 执行；体内含 `await` 时自动改用 AsyncFunction 构造器，异步组件方法可直接测（df-web-menzhenysz 的 `xcyEnterFocusOrchestration.spec.js` 即此形态）。使用边界：①方法定义须独占一行（`async xxx (` / `xxx (`），改名或重构会抛“未找到方法定义”，测试须同步；②`bindMethod` 只把简单形参写回 ctx，解构/默认值形参不会绑定，须调用前手动 `ctx.dataField = ...` 注入；③抽取只解析方法片段，**不会**校验整个 SFC/mixin 的语法，改完必须另跑整文件 `node --check`（`.vue` 先取出 `<script>` 存成临时 `.js`），否则 spec 全绿仍可能整文件语法错误；④被测方法内调用的兄弟方法要逐个 `bindMethod` 到同一 ctx，未绑定的 `this.xxx` 会抛错。
- **生产新增模块级依赖未注入 → 抽取式单测整套 ReferenceError（2026-11-17 跨线合并实证）**：抽取出的方法体只有 `with(this){…}` 的**实例**作用域，**模块级 import 的符号不在其中**。生产新增一个模块级依赖（如 `getXiYaoDeniedMessage`，来自 `src/pages/menZhenBl/utils/xiYaoChuFangQuan`）后，抽取体在 vm 里直接 `ReferenceError: getXiYaoDeniedMessage is not defined`（栈顶 `evalmachine.<anonymous>:85:27`），**一个符号缺失就让 4 个套件 51 例一起红**，看起来像「合并把业务改坏了」。正确做法：把真实模块 `import` 进 spec 再注入执行作用域（`loadEsmConsts` 或手工注入真实实现），**不改断言、不回退生产代码去迁就旧测试**。旁证：断言「接口完整入参」要按目标线**当前**生产契约写——本例生产已多传第 5 个参数 `{showError:false}`（抑制重复错误提示），旧断言没跟上同样假红；「依赖未注入」与「断言过期」要分开判，别一律归为业务回归。跨线合并后的逐用例归因流程见 `his-release-merge` §5.10。
- **证明新测试能抓到旧缺陷**：只在新代码上通过不能说明测试有效。先 `git diff > /tmp/fix.patch` 保存修复，还原旧代码跑新 spec（应失败），再 `git apply` 恢复补丁重跑（应通过），并用 `git diff --stat` 核对还原/恢复完整；DFHIS-33053 由此得到修复前 13/15 失败、修复后 15/15 通过。同一轮还可用 `git archive HEAD | tar -x -C /tmp/<tag>` 导出**不含未提交修复和 untracked 新 spec** 的 HEAD 基线，再 `ln -s <worktree>/node_modules /tmp/<tag>/node_modules` 跑全量；不注册 git worktree、不动当前树，套件数比修复版少 1（新 spec 未纳入），通过数差应等于新增用例数（DFHIS-33053：83 套件/884 通过 vs 84/899）。全量基线仍按上文独立基线 worktree 复跑：本次修复后 `npx jest tests/unit` 为 4 套件/63 例失败（与修复前相同）、899 通过（884 + 新增 15），无新增失败。
- 需求隔离 worktree 无 node_modules 时，可从同仓其他 worktree `ln -s <sibling>/node_modules node_modules` 后 `npx jest ...`，验证结束删除软链（否则 sibling 被清理后留下 dangling 链接）；DFHIS-33053 从 DFHIS-32980 工作区软链；2026-11-16 门诊工位沿用的旧软链指向原始仓，其 node_modules 缺 `@vue/cli-plugin-unit-jest`，跑 jest 直接报 `Cannot find module '@vue/cli-plugin-unit-jest'`——先核软链目标是否含所需插件，改链 sibling 即可，别急着安装。该做法只用于跑测试，不改锁文件与依赖。没有可软链的兄弟检出时，`yarn install --offline --ignore-engines` 走本机 yarn cache 可秒级装出（DFHIS-33048 实测 8.6s、未改 lockfile）——前提是缓存里已有全套私服 tarball（连 RC 顶死链的 `df-utils@0.8.47` 都命中），缓存缺席仍会失败，报告须注明安装口径与结果。
- **只读工位自检：不落软链的借依赖跑法（2026-11-10 DFHIS-32963 B23 VTE 显示列自检实证）**。总控常派"跑指定单测、不写文件、不 push"的工位自检。**错误做法**：`npx vue-cli-service test:unit ...` —— npx 只把 cli-service 拉进 `~/.npm/_npx`，运行即报 `Cannot find module '@vue/cli-plugin-babel'`（Require stack 指向 `~/.npm/_npx/...`），像缺包，实际是该 worktree 从来没有 `node_modules`；本机默认 `node -v` 还是 v22.23.3。**正确做法**：借同级工位的依赖且不在当前树落任何文件（软链方案会改动工作树，不符合"不写文件"约束）：
  `NODE18_BIN=<node18-bin-dir>; S=<sibling-worktree>/node_modules; PATH="$NODE18_BIN:$PATH" NODE_PATH="$S" "$S/.bin/vue-cli-service" test:unit tests/unit/<spec>.spec.js`（Node 18 目录优先用 `his-project-runtime.mjs` 自动发现，或 `nvm exec 18` / `fnm` / `volta` / Windows `nvm-windows`）
  本次 10/10、`git status --porcelain` 保持干净。必须显式把 Node 18 放进 PATH：Vue CLI 4 仓在 Node 22 下会踩 OpenSSL/依赖差异。
- **`test:unit` 摘要里的 "Ran all test suites matching <a>|<b>" 不代表两个文件都跑了**：`tests/ChuangWeiPai/vteXianShi.test.js` 是纯 node assert 脚本、在 `jest.config.js` 的 `testMatch` 之外（只收 `tests/unit/**/*.spec.js` 与 `tests/yiZhuChuLi/shouFeiCdssSaveGuard.test.js`）。把两个路径一起传进去，摘要仍打印两条路径，但实际 `Test Suites: 1 total`、10 例全来自 spec——只数用例数会误判纯 node 脚本已通过。以 `Test Suites: N total` 核对文件数，纯 node 脚本另跑一次 `"$NODE18_BIN/node" tests/ChuangWeiPai/vteXianShi.test.js`。
- **test 环境 babel 会剥掉 `console.info`（`transform-remove-console`）**：本仓 `babel.config.js` 的 `env.test` 配了 `['transform-remove-console', { exclude: ['clear', 'error'] }]`，所以 `jest.spyOn(console, 'info')` 永远不被调用，看起来像"埋点没接"。别为它改产品代码，也别把埋点降级成 `console.error` 迁就测试；改用源码字符串断言埋点存在（DFHIS-32963 A08，2026-11-10 首跑假红，锚点 `tests/unit/vteXianShiSource2.spec.js`）。
- **纯 `.mjs` 工具没有 Jest transform**：本仓 preset 只处理 `.js`/`.vue`，`require('xxx.mjs')` 直接失败。沿用仓内 vm 沙箱加载：读源文件 → `source.replace(/export\s+/g, '')` → 追加 `module.exports = { … }` → `vm.runInThisContext('(function (module, exports) {…})')(mod, mod.exports)`；用 `runInThisContext`，`runInNewContext` 跨 realm 会让 `deepStrictEqual` 假红（见上文 2026-11-10 条）。锚点 `tests/unit/vteShellsJ03J04J07.spec.js`（DFHIS-32963 W48，三个壳 15 例）、`tests/unit/vteLegCircumference.spec.js`（W40）。
- **嵌套 `.mjs` 与 SFC import 是另外两道门（2026-11-11 DFHIS-32963 W54 实证）**：上面的单层 vm 配方只覆盖无内部相对 import 的模块；被测 `.mjs` 若还有 `import { x } from './dep.mjs'`，只删 `export` 仍无法执行，须把相对 import 改写成递归 `__load()`，按解析后的绝对路径做 module cache，再执行并导出（完整锚点 `tests/unit/vteW54Wiring.spec.js`）。但 `.vue` 的依赖不能靠 spec 私有 vm loader 解决：SFC import `.mjs` 会让 Jest 在转换依赖图时直接失败，故被组件 import 的共享 util 应落成 `.js`（本次 `vte-entry.mjs`→`vte-entry.js`）；`.mjs` 只保留给不进 SFC/Jest 依赖图、由 spec 显式 vm 加载的纯模块。

- **SFC 整脚本提取执行：模板 vue-jest(buble) 编译不过时的组件测试路线（2026-11-06 DFHIS-33048 实证）**：`require('./Page.vue')` 报 `SyntaxError: Unexpected token (5:380)` 且栈来自 `vue-template-es2015-compiler/buble.js`——vue-jest 先把模板编译成 render 代码再过 buble，模板表达式含新语法（optional chaining 等）即崩；被 import 的兄弟组件（如页面顶部五个明细子组件）模板同样命中，require 链拉起谁谁死。这是**模板编译层**的问题，不是脚本语法错误：调 vue-jest 配置、包装 buble、试图整页 mount 都是死胡同。可行路线：先写 probe spec 验证「错误在 template 不在 script」（对 `.vue` 跑 `vue-template-compiler.parseComponent`，render 函数单独试编）；再在 spec 运行期用 `compiler.parseComponent(fs.readFileSync(SFC_PATH))` 提取 `<script>` 原文（**字节一致、零改写**）写入 `tests/unit/<tag>_extract/` 目录（目录内放 `*/!.gitignore` 排除反解析产物），`require()` 该文件即经仓内 babel-jest 转换——整段真实脚本（全部 methods + data()）直接可执行，比按方法体抽取（上条 sourceMethodTestUtil）上下文失真更少，适合同一加载链多方法共享 data/refs 的编排逻辑。配套要点：`jest.mock` 兄弟组件与 API 模块（让它们绕过模板编译关，但被测页面方法全为真实代码）；`page = loadRealScriptModule().default`（require 得到的模块命名空间里组件 export default 才有其他字段）；Vue 2 的 CJS 构建 `require('vue')` 没有 `.default`，引 `Vue` 用 `import Vue from 'vue'`；不整页 mount，`Vue.extend({data:() => page.data(), methods: page.methods})` + 手工注入 `$refs`（仓内既有约定）。边界：模板渲染与 DOM 层不在 Jest 覆盖范围，报告必须写明「执行真实生产 script、非静态匹配」；锚点 `tests/unit/dfhis33048BingLiChaXun.spec.js`（DFHIS-33048 bingLiChaXun 22 例）。

## 例外仓：df-web-yewugymk 的 node:test 直跑与 build/lint 副作用（2026-11-03 实证）

来源：DFHIS-33028 批量 CA 签名测试 worker（会话 `48a2126d-df23-4072-a813-5071d087ec67`，node_modules 软链自 DFHIS-32800 工作区）。

- **测试入口**：`tests/batchCaSignature/*.test.js`，`node:test` + `node:assert/strict` 纯 Node 直跑，`node --test tests/batchCaSignature/<file>.test.js` 单文件运行；既有 `tests/batchCaSignature/menZhenWriteProxyRoutes.test.js` 同风格（`node` 直跑打印 assertions 数）。`tests/` 目录已被 git 跟踪，新用例是 untracked 新文件，无 package.json 变更。
- **`yarn build` 有写盘副作用**：`build/version.js` 会例行改写 `public/config.json`（branch/commit/date 字段）。构建前先 `cp -p public/config.json <tmp>.bak` 快照，构建成功后原样还原，再核对 `git status` 确认副作用不进 diff。
- **`yarn lint`（vue-cli-service lint，默认可能 --fix）全量崩溃于既有文件**：`src/components/print/PRT/guaHaoSf/PRT_MZ_RiBao.js:204`，ESLint `template-curly-spacing` 内部抛 `TypeError: Cannot read properties of null (reading 'range')`（退出 1，与 2026-10-21 menzhenysz `template-curly-spacing` 同家族、不同仓不同文件）。归因法：把新增文件移出仓库重跑全量，同点同错即为既有；同时对任务文件快照用 `cmp` 证明 lint 未改写协作者文件。报告口径与 DFHIS-32406 小节一致：我方文件定向 `vue-cli-service lint --no-fix <files>` 单列，全量基线崩溃单独注明。
- 写含 `{{SECRET_*}}` 占位符的测试/代码文件时，Write 工具不填充、Bash argv/heredoc 填充、fixture 名占位符不在注册表——做法与陷阱见 [agent-credential-safety](../../agent-credential-safety/SKILL.md)。

## 仓级补充：df-web-bui（web-gymk-bui）的仓定位、Node 版本与基线差分（2026-11-13 实证）

来源：DFHIS-33151 医保信息弹窗「关联诊断」下拉遮挡确定按钮（共享业务组件仓 df-web-bui，应用号 00，部署路径 `/apps/00/`）。

- **仓定位**：同一仓在本机有**两处克隆**——正本 `~/workspace/code/dongfang/his/web/base/df-web-bui`（GitLab `df-his-frontend/base/df-web-bui.git`），另一处 `~/workspace/code/dongfang/web/base/df-web-bui` 是**过期副本**（HEAD 与发布线不一致）。建 worktree、软链 node_modules、提交前先确认在正本上；package name `web-gymk-bui`。
- **Node 版本**：webpack 4 在 Node 22 下 OpenSSL 报错，jest 与生产构建都用 Node 18 LTS（通过 `his-project-runtime.mjs`、`nvm`、`fnm`、`volta` 或 `nvm-windows` 切换）+ `NODE_OPTIONS=--openssl-legacy-provider`。
- **需求隔离 worktree 里的 node_modules**：软链主检出的 `node_modules` 即可，不要为此改锁文件。但 `.gitignore` 只有 `node_modules/`（目录规则），**对符号链接不生效** → 软链会变成未跟踪文件，有被误提交进 diff 的风险；把 `node_modules` 追加到 `git rev-parse --git-path info/exclude`（= 主检出 `.git/info/exclude`）后再提交，并在提交后核对 `git status`。
- **基线差分法（证明"无新增失败"）**：另建 detached worktree 到基线 commit（本次 d655c3f / `origin/RC_2.16.1_250514`）+ 同款 node_modules 软链 → 基线与修复分支各跑一次全量 jest → 比对**失败套件/用例集合**（不是只比失败数）。本仓基线存量失败 5 套件 / 29 例（`dxTableBaoBiao`、`hui-zhen-yj-import-btns-overlay`、`permit-button-auto-register`、`yi-bao-xx-ba-man-bing`、`yi-bao-xx-ba-shengyu-fields`），修复分支同为 5 套件 / 29 例且通过数 +5。存量清单随基线演进，以基线复跑为准，不为它们改测试代码。
- **收证据日志的写法**：要同时留 stdout 与 stderr 必须 `> file 2>&1`；写成 `2>&1 > file` 会把 stderr 留在终端、文件为空——空文件会被误读成"基线没有失败"。收完立刻确认文件非空再解读。
- 组件在共享仓里供多个子应用挂载时，单测断言"接线"落在**源码字符串**层面（组件属性、class、样式规则、纯函数边界）即可，不要为了断言去 mount 整个弹窗组件；既有用例的 import 断言随新增导入变化时，把 `toContain` 换成 `toMatch(/.../)` 正则比逐条列名字更抗改。

## 换接口来源后既有 Jest mock 配对失效（2026-11-16 挂号收费档案管理查重实证）

场景：修"页面调错接口"类缺陷，只改一行 import（df-web-guahaosf 旧版档案管理查重列表从 mic 原始 api 模块换回 `@/apis/winbff-linchuanggy/basic`）。

- **失败形态**：改完业务代码跑 jest，既有 spec 报 `toHaveBeenCalledWith` 的 `Number of calls: 0`，或 async 用例一直不结束（mock 的 promise 永不 resolve）。看起来像产品回归/修复无效，真因是 spec 仍 `jest.mock` 被换下的旧 api 模块，新代码根本不调用它。
- **先列点位再改 import**：在 `tests/unit/**` grep 该页面路径、被换下的方法名**及其本地别名**（本例既有 spec 同时 `import { getListBingRenXsd as getV3DuplicateList }`，只搜原名会漏）。参数化 `describe.each` 要逐行确认配对，独立的大小写/参数用例常再单独引用一次旧 mock（本例第一次只改了 describe.each 行，第二轮仍红就出在这条独立用例）。
- **验收口径**：改完跑该页面**全部** spec 目录（`npx vue-cli-service test:unit tests/unit/<页面> tests/unit/<页面V3> --runInBand`），不是只跑新增用例；本例修完 25/25。
- **一行 import 的回归护栏**：用源码级 provenance 测试（node:test 读 `.vue` 源文本，断言该方法从目标 api 模块导入、旧模块导入组不含同名方法、两个 api 定义 url 各自存在）比 mount 组件稳定，也能挡住后续"整理 import"把它合并回去。

## 主壳浏览器对象缺失与原生品牌兼容回归

来源：2026-10-17主壳Safari登录白屏，回归锚点`df-web-main/tests/browserShellCompat.test.cjs`。事故与原始浏览器/初始化对照的单一取证规范见`dfhis-ui-test-delivery/references/ui-flow-knowledge.md`的Browser-shell initialization。

- 普通Web环境不得要求存在`window.chrome`；专用壳标志为真时，品牌元数据也可能尚未注入。分别保护launcher对象与ClientDllVersionInfo，不通过全局制造chrome对象或关闭专用壳路径修复。测试普通缺失/null/空对象、Web模式忽略原生品牌、原生元数据缺失、完整品牌、关闭回调和退出清理。
- 小型SFC计算属性/方法可由真实脚本AST定位后在隔离VM中执行，保留原代码正文，不必挂载整页或引入新运行器。提取箭头回调时要在正确this的工厂中创建，直接对箭头`.call`不会改变其词法this，容易把测试执行器错误当产品故障。
- 目标分支默认值分别确认。本例16.1空背景返回{}，15.3/SP20返回undefined；不能为复用测试强制修改旧版本默认值。优先断言各分支的完整原行为。
- 未填工号前应用列表为空是正常前置；先走原账号change/blur取数再展开列表。跨版本验证的旧可选SSO404须保留并单列，不模拟成功，不据此声称SSO或整次登录已通过。正常关闭已确认只读技术提示与删除Vue弹窗DOM不是一回事，后者禁止。
- 不按`.test.js`后缀把所有文件直接交给Node。本仓`src/utils/cacheManager.test.js`是导出手工浏览器开发函数的模块，未配置ESM/浏览器上下文时直接node语法失败不等于新增产品失败；保留首轮失败，按真实测试入口分类，不为凑全绿修改无关代码。


## 隐藏 Dialog/Drawer 插槽编译的回归边界

DFHIS-32624 国产机验证：Vue 2 普通 default slot 在父 render 中求值，Dialog body 的 `rendered=false` 不等于父级没有创建 VNode。测试延迟插槽时必须同时覆盖 Vue 2.6/2.7 的关闭求值次数、首次打开、输入、命名 title/footer、关闭保留、销毁重开及最终清理。不能只断言模板含 `proxy:true`。

- 只转换 default body；命名插槽保持原位置。调用、过滤器、赋值、refs/children、转发插槽等保留原编译。属性过滤器 `:title="value | format"` 与文本过滤器都要测，不能只检查括号形式的函数调用。
- Drawer 的 destroy-on-close 在 `hide()/closeDrawer()` 路径置 `rendered=false`；测试只把 `visible=false` 会漏掉真实销毁分支。
- 历史 DOM 摘要变化时，用同一时段旧版/新版资源重放判断归因；同摘要与否不能用“应该是时间变化”来解释。可见文字摘要和原始 textContent 摘要分别记录，不互相替代。


## 微应用 MRU 恢复与性能取证

DFHIS-32624 验证：持久化 viewList 是历史页签记录，不等同本次运行已挂载实例。MRU 容量不足时用所有 viewIds 补位，会在刷新 active10 时额外启动隐藏12。挂载策略测试需区分“历史未访问”“本次已访问”“显式固定”，保留当前应用优先、访问实例保留、关闭记录过滤、去重、数量上限与关闭上限开关；不能为了冷启动速度丢失页签或卸载本次已访问草稿。

- 验收同时检查许可集合与实际容器内容：本次 active10、viewIds[12,10]、MRU空，修复后 allow空、隐藏12子节点0，页签列表仍保留。再验证12作为当前应用能够正常打开。
- 对长微任务归因时，联合时间线与 V8 CPU ProfileChunk 可以比单独 `(program)` 汇总获得更明确调用栈。本次 Chrome153 的 Profile 与 ProfileChunk 位于不同线程；按进程/采样 id 关联块，以 Profile 的采样线程匹配时间线，不能按块输出线程误配。保留 startTime、timeDeltas、samples、node/parent 及脚本位置元数据，避免记录页面业务内容。
- 采样、资源覆盖试验用于定位与兼容性；收益需在真实发布资产上按同一场景原生重测。局部脚本或 CPU 开销改善不等于全站倍率。


## 派生 getter 与持久化过滤的联合验证

DFHIS-32624 取证复现：主壳 menu/bingRenMenu getter 在读取时写 anNiuList 并删除 zuJianList，真实 Vue/Vuex 合成用例首次禁止标记为0，切换应用后再读却变成空按钮数组；appMenuList 的树筛选还覆盖源 sonMenus。修复必须验证重复读取、切换回读、历史持久化数据与冻结输入，不能只测首次结果。

不要仅凭某 mutation 更新的字段不在持久化 reducer 中，就认定过滤它安全。此次 SET_XIAO_XI_FL_LIST 的字段确实被投影排除，但该次序列化同时带上了此前 getter 改写的菜单字段。持久化契约需包含“读取派生 getter→提交后续 mutation”的顺序，记录快照差异路径（不记录业务值），先消除越过写入边界的修改，再考虑跳过序列化。核对实际 namespace：appInfo 未 namespaced，SET_CAN_SHU_LIST 为根类型；锁屏设置在 menu 下，不能按名字误归类。


该问题的已验证修复边界：只在患者菜单写入时归一化有地址记录，非地址分组的组件元数据原样保留；旧格式以纯投影兼容，已有 anNiuList 标记不被二次清空。丢失的缓存字段不能推测恢复，应由正常接口刷新补齐。菜单树过滤使用结构共享，冻结输入可读且未改变分支保留原引用。除了比较返回值，还用真实 Vuex 深度 watcher 断言 getter 读取及失效后重算不额外发出状态通知；允许真实 mutation 发出通知。


## Vue 2.7 销毁清理：保留实例排除观察标记

来源：DFHIS-32624，2026-09-28 弱机 qiankun 卸载重挂取证。共享 clean.mixin 按白名单删除实例自有属性，只保留旧版 `_isVue`，误删 Vue 2.7 可枚举的 `__v_skip`。已停止 computed watcher 的 deps 仍可能指向与活跃宿主共享的 Dep；迟到回调将已销毁实例放入响应式状态后，会递归观察这些 Watcher，使 `newDepIds` 变成响应式属性并触发 `addDep → depend` 栈溢出。

- 清理、序列化或复用 Vue 实例时，保留框架原有非响应式标记；Vue 2.7 依赖 `__v_skip`，不能把保留 `_isVue` 当成等价保护。不要用全局 markRaw 或冻结业务 DTO 代替实例边界修复。
- 销毁测试必须补真实运行时：宿主和子组件共享响应式对象，并各有已求值 computed；销毁子组件、执行延迟清理，再把迟到实例放入宿主数据、更新共享值。应保持宿主计算结果正确、旧实例无 `__ob__`、活跃 Watcher 的内部字段未被转成 getter。仅用伪造 `_watchers` 数组会漏掉这个问题。
- 同时验证 Vue 2.6/2.7。2.6 原本没有 `__v_skip` 时，不要求凭空添加；保留既有 `_isVue` 及原清理行为。检查所有当前分支的清理副本；不要拿原目录旧代码推断当前发布分支仍存在重复注册。
- 对重复清理钩子做实际消费端验证：多个钩子先后执行后，标记仍须保留。修复主壳一份不能证明其他未受注册保护的副本安全。
- 实例排除观察修复与事件订阅释放是两个问题。仍残留的全局监听必须单独计数、按拥有者清理，不能因为栈溢出消失就宣称监听或内存泄漏已解决。

### 同一白名单的第二个必留项：Vue 2.7 `_scope`（2026-11-16 实证）

`clean.mixin` 的 800ms 延迟清理按白名单删实例自有属性。Vue 2.7 的 `setCurrentInstance` 在生命周期 `callHook` 期间执行 `vm._scope.on()`（`vue.runtime.common.dev.js`），而 `$destroy` 只 `stop()` scope、不置空；白名单漏掉 `_scope` 后，任何迟到生命周期回调都抛 `TypeError: Cannot read properties of undefined (reading 'on')`，并把接下来 `new Vue()` 的弹窗（`$alert/$confirm`）一起带崩。栈形如 `chunk-framework` → `_init` → `new a` → 组件方法，很容易误判成弹窗组件缺陷。

- 定位顺序：先认栈——报错发生在**实例构造期**（`_init`/`new`）就不在业务关闭回调里找；再对照白名单，确认 `_scope`、`__v_skip` 是否都在保留名单。
- 受控复现（不依赖真实患者数据）：`vm.runInNewContext(读入 vue.runtime.common.dev.js + '\nmodule.exports.replayLifecycle = callHook$1')`，对挂 `clean.mixin` 的实例 `$destroy()`、推进 800ms 假定时器，再 `replayLifecycle(oldPage, 'deactivated')` 与 `new RuntimeVue()`。修复前两者都抛 `reading 'on'`，补 `_scope` 后都不抛——先跑出"删了就报错"的负向对照，再断言修后不报，否则测试是空转。
- 同时断言清理仍完成业务侧释放（`shell.rows === undefined`、`shell.__v_skip === true`），避免把"保留框架字段"写成"停止延迟清理"。Vue 2.6 无 `_scope`，不要求凭空添加。

- **SFC 方法抽取要防展开属性（2026-11-16 实证）**：用 `@babel/parser` 解析 `<script>` 的 `ExportDefaultDeclaration` 按 `node.key.name` 找方法时，`methods`/`props` 等对象常有 `...mixins` 展开（`SpreadElement`，`node.key === undefined`），抽取器自身抛 `Cannot read properties of undefined (reading 'name')`，极易被误读成产品缺陷。必须写成 `node => node.key && node.key.name === name`。
- **关闭/重开类行为要用真实 keep-alive 宿主（2026-11-16 实证）**：方法级 stub 只证明回调逻辑，覆盖不到「自动关闭 → 同患者重开 → 手动关闭」这条必现路径。用 `new Vue({render: h => h('keep-alive', [active ? h(Shell, {key: active, ...}) : h('div')])})` 承载被测壳，`RouteClose<key>` 事件里的 `next` 把 `active` 置空，重开时断言拿回**同一实例**（`shell._inactive` true→false、`_isDestroyed === false`、壳文本/缓存键），并补「取消关闭保留页面与监听」「关闭 A 不影响相邻 key B」两类反例。自动关闭走页面真实的 `closeTabBlockerCoordinator.requestClose()` + 假定时器推进，不要手写 `$destroy` 冒充；否则会漏掉 keep-alive 缓存与实例复用这一层。

## 懒布局插槽中的显式 this 回调导致表格单元格消失

来源：2026-09-30 门诊“医保信息”必现错位排查（无工单号）。真实组件在 `df-web-bui/src/packages/components/yi-bao-xx-ba/src/index.vue`，不是门诊仓本地组件。医疗类别、病种、关联诊断列使用 `:formatter="val => this.getXxx(val)"`；`df-utils-performance/compiler/layout-slots.cjs` 将 df-row/df-col 普通插槽变成 scoped slot 后，Vue 2 模板编译器把箭头中的 this 捕获为插槽函数的 this，非组件实例。非编辑态调用 formatter 抛 `this$1.getYiLiaoLbResult is not a function`，td 渲染失败只剩序号和操作按钮（按钮左移）；编辑态不走 formatter，故输入框反而正常。

- 单纯组件方法转发优先直接 `:formatter="getXxx"`，不要在模板回调中显式引用 this；不要用调列宽或强制 doLayout 掩盖渲染异常。
- 回归需经真实 `vue-template-compiler` + 生产 `layoutSlots` 模块 + `vue-template-es2015-compiler` 编译，然后实际消费 scoped slot、调用列 formatter；只编译成功不够，因为编译后的错误代码语法合法。
- 同测优化开/关、空行、已有值、字典未命中。此次旧代码仅优化开启时失败，改为方法绑定后 5 项通过；测试锚点 `df-web-bui/tests/unit/yi-bao-xx-ba-table-formatters.spec.js`。

## 原型图是 UI 判据：判定入口唯一，派生状态不能存组件本地 data

来源：2026-11-18 df-web-vte C08/C09 出血联动面板。用户拿原型图纠正「确认是/确认否/待确认」三态按钮不该存在，只要复选框。原实现把同一批手术出血条目渲染了两遍（量表勾选区 + 面板三态按钮），且面板的三态答案存在组件本地 `data`，与量表真实 `answers` 脱钩、不落库——徽标可与上方复选框长期矛盾，刷新即丢。

- 用户拿原型图纠正时，先**通读原型图并 grep 关键字**证明某控件到底存不存在，把「原型里没有」当成删除依据；不要按需求文档/契约/既有实现的推断保留自造控件。本例原型全文 0 次出现「确认是/确认否/待确认/非高危/联动」。
- 同一业务清单只渲染一次、判定入口只留一个；状态面板只做派生展示。派生状态（徽标、汇总、计数）必须由真实答案/接口数据算出来，禁止存组件本地状态。
- 多量表页签要按**固定 catalog code** 取判定数据，不按当前选中的页签取；否则医生切到参考量表（只看不判）会改变结论。本例固定 `SURGERY_BLEEDING`，HAS-BLED/IMPROVE 阳性不判高危。
- 交互改「未勾选」语义时，跟量表计分口径（未勾选即否）对齐，并在交付文档单列「口径变化需产品确认」，不能静默改结论。
- 回归必须编译**真实 SFC + 真实父组件接线**：断言面板不再渲染按钮/第二份清单、状态随父组件答案变化、切换参考量表不影响判定；只测纯函数会漏掉「props 接错」这一层。接线用例要做**变异校验**（把 props 改回旧写法，新测必须红），否则可能写出恒绿断言。

## 跨发版线移植修复后，目标线单测修复口径（2026-11-17 df-web-menzhenysz 15.3/16.1 实证）

用户原话：「15.3 和 16.1，那么多单元测试都失败，要仔细看一下，修复一下」——同一修复 cherry-pick 到多条发版线并推送后，目标线成批失败；只做「基线也红 / 不是本次引入」归因会被打回，必须逐条修到绿。

- **先分类再改，五类根因**：①抽取式测试缺模块级符号注入（`ReferenceError: getXiYaoDeniedMessage is not defined`、`cloneDeep is not defined`）→ 注入生产真实导入，不在测试里复制被测逻辑；②目标线真实契约已变（接口 4 参→5 参、禁用表达式追加 `isMzPatientRecordWriteDisabled`、字典过滤 `TINGYONGBZ === 0`）→ 断言对齐目标线真实契约，保留原意；③过期源码锚点（`// 5.3 DFHIS-32329` 已被重构删除）→ 换唯一新锚点，并保留 `start/end` 存在性断言；④路径/环境依赖（纯 node 套件按 `root.includes('df-web-menzhenysz')` 解析源码，worktree 目录叫 `tests-15.3` 就静默解析到错路径并 ENOENT；`editorLoaderGuard` 需要聚合布局的 `base/df-web-main`）→ 验证 worktree 用含仓名的 `df-web-menzhenysz-<线>` + 兄弟仓软链，不靠改断言绕过；⑤真生产缺陷 → 修生产并补回归。
- **真生产缺陷判别例**：16.1 `cmpXiChengCfNewTemp.handleYpMcChange` 已声明 `originalSnapshot` 且注释写明「恢复本行快照」意图（DFHIS-32784），catch 却仍「删行 + 补空行」丢用户已填内容 → 按行号 `this.$set(this.tableData, rowIndex, cloneDeep(originalSnapshot))` 恢复快照、`resolve(false)`、提示保留原行。判据是目标线已文档化的意图 + 调用方读取返回值，不是「测试红了就改生产」。
- **禁止**：删断言换绿灯、整段 mock 被测逻辑、把 worktree 目录名导致的 ENOENT 写成仓库缺陷。
- **收口**：每条线从最终提交重跑 Jest 全量 + 纯 node 全量 + 构建 + 改动文件定向 eslint；报告逐线列套件/用例数、每类根因，并把「测试修复」与「生产修复」分开写，不能把测试改绿写成业务已验收。
- 关联：合并后必须跑目标线全量并与基线逐用例 diff → `his-release-merge` 陷阱 22；目标线首屏绑定结构差异 → `dfhis-menzhenysz-frontend-map`「三线首屏绑定契约差异」节。
