# his-release-merge — Step 5～6 校验推送、特殊合并模式与 26 条必读陷阱

## Step 5: 合并后校验

按 [质量契约](../../requirement-delivery-flow/references/quality-contract.md) 核对目标分支最终行为：提交祖先关系或 patch-id 不证明修复仍生效，必须检查后续 revert/重实现及最终消费者。冲突、依赖版本或业务语义变化需重跑受影响测试。合并/推送完成不自动意味着业务可以提测；代码已存在而缺运行验证时如实分开记录。


### 5.1 无冲突标记
```bash
git diff --name-only <合并前base>..HEAD | while read -r f; do grep -lE '<<<<<<<|>>>>>>>' "$f"; done   # 应无输出
```

> 别写成 `files=$(...); for f in $files`：macOS 默认 zsh **不按空格切分未加引号的变量**，循环只执行一次、把整串文件名当一个路径，grep 静默无输出，看上去就是「无冲突标记」（2026-11-17 VTE 发布实证；同一坑还让「两棵树文件是否一致」的逐文件比对得出假结论）。所有逐文件校验一律走 `| while read -r f`。

扫描必须覆盖本次合并的全部改动文件，不能只看冲突文件：来源分支可能自带已提交的冲突标记，cherry-pick 在"无冲突"状态下会原样带入（见常见陷阱 19）。

### 5.2 按项目类型校验

优先从隔离仓库运行 `his-workflow-harness intake`，再按输出执行 `verify`。若本批次同时要求编译发布且服务目录映射完整，运行对应的 `jenkins`、`deploy`、`smoke` 阶段并保存报告。下面命令只作为 Harness 无法覆盖时的项目级后备。

前端项目：

```bash
for f in <改动的.js>; do node --input-type=module --check < "$f" && echo "OK $f"; done
npm test -- --runInBand      # 若项目已有测试且依赖可用
npm run build                # 若时间和依赖允许
```

> 测试门禁不要写成 `grep -c '^not ok' log && npm run build`：0 个失败时 `grep -c` 退出码是 1，后续构建会被**静默跳过**，日志看起来还是绿的（2026-11-17 VTE 发布实证）。统计用 `grep -c ... || true` 取数，构建单独执行并检查自己的退出码。

> eslint 在含模板字面量的 .vue 上可能崩 `template-curly-spacing` TypeError，是工具 bug。判断是否基线就有：`git show <base>:<file> | eslint`。基线就崩则非本次引入。

前端仓 `yarn build` 会由 `build/version.js` 例行改写 `public/config.json`（branch/commit/date 构建元数据），df-web-menzhenysz、df-web-yewugymk、df-web-main 均如此。构建成功后先 `git checkout -- public/config.json` 还原再 `git status`，确认副作用不进合并提交——否则分支名、提交号会随 cherry-pick 污染发布线（df-web-main 15.3/SP20 tip 即出现过 `"branch": "fix/…"`）。

跨版本线隔离副本不得直接复用另一版本线的 `node_modules`。先比较 `package.json` 与锁文件，并读取实际关键包版本；2026-10-28 住院 16.1→15.3/SP20 合并实测，16.1 的 Vue 2.6.12 依赖会使 15.3/SP20 的 Vue 2.7.14 构建守卫失败。两线 `package.json`/`yarn.lock` 完全一致时，可按锁文件安装一套匹配依赖后共享；不一致则分别安装，不得跳过版本守卫。

后端 Gradle/Maven 项目：

```bash
./gradlew test               # Gradle 项目优先
./gradlew build -x test      # 测试耗时过长时，至少编译
mvn test                     # Maven 项目
```

若依赖缺失或测试无法运行，必须在汇总中写明未验证原因。

定向单测被**存量坏测试**挡住 `compileTestJava` 时，不要止步于"基线问题、单测未执行"（2026-10-28 DFHIS-32930 实证）：先按 `dfhis-java-unit-test-guide`「存量坏测试挡住 compileTestJava」条目的 mv 出/mv 回法在隔离副本跑聚焦测试，再照常上报基线问题，不擅自改别人的生产代码或依赖版本。

**存量失败套件：先归因，再按用户要求修掉，别用「不是我的测试」收口**（2026-11-16 DFHIS-32996 / DFHIS-32307 用户纠正）：本轮把 VTE 需求合入 `RC_2.16.1_250514` 后，`df-web-zhuyuanhsz` 有 2 套件 / 3 用例在 RC 基线就红。我只做了归因（32996 硬编码他机绝对路径、32307 断言与实现语义不符）并写「该由原需求跟进，我不在本轮顺手改别人的测试」，用户连问两句「**—2 个存量失败套件问题修复了吗？？**」「**把这两个存量测试问题修了**」。

- **错误做法**：把「已用基线复跑证明是存量」当成结案。发版/合并场景下用户要的是**目标发布线全绿**，不是归因报告。
- **正确做法**：归因后立刻给「能否本轮修、改测试还是改生产」的结论，能按**测试侧缺陷**修的当即修掉：① 他机绝对路径 → `path.resolve(__dirname, '../../src/...')`；② 断言没跟上已文档化的实现契约 → 让测试显式传契约参数（DFHIS-32307 是补 `originRow` 页面快照），**生产逻辑不动**。修完跑全量（本次 37/37 套件、403/403 用例）→ 单独提交 `test(<单号>): 修复 N 处 RC 存量单测问题` → 推目标线 → 触发该仓重建。
- **仍不越界的部分**：断言与生产实现真的语义冲突、判不出谁对时，不擅自改生产代码，列证据请用户拍板；改测试也必须能说清「这是测试侧缺陷」。

### 5.3 括号配平（注意用字符计数，非行计数）
```bash
echo "{ = $(grep -o '{' $f | wc -l)  } = $(grep -o '}' $f | wc -l)"
```

### 5.4 新文件引用
新增的 .js/.vue 是否被 import、组件是否在 config 注册：

```bash
grep -rn "<新文件名>" <相关目录> --include=*.vue --include=*.js | grep -iE "import|register|components"
```

### 5.5 依赖符号定义
冲突解决中用到的新变量/函数，确认在作用域内有声明（`grep` 定位 `let/const/import`）。

### 5.6 生成交付包
默认只在隔离仓库留下合并分支和验证日志，不推送。每个仓库至少输出：

```bash
git log --oneline --decorate <合并前base>..HEAD
git diff --stat <合并前base>..HEAD
git status --short
```

**双线验收包**（用户口径，2026-10-27）：大批次每个仓库按 15.3 / 16.1 两线各给一份，至少含

- 目标 ref@**远端回读** SHA（推送后从远端取，不用本地 HEAD 自证）
- `base_before..HEAD`、提交数、`git diff --shortstat`
- 原提交新增行命中率或关键符号存在的证据
- 构建/测试结果，未跑写明原因
- 等价跳过项给出目标侧对应提交 SHA（"已存在"不能只凭结论）

### 5.7 合并完整性核对：原提交新增行 → 目标树（必做）

对每条已 pick 的提交（不论是否冲突）都做四项，缺一项就可能在复验/上线时才暴露：

1. **stat 对账**：`git show --stat <原提交>` 与 `git show --stat <合并提交>` 对比文件清单和增删行数；任何差异必须逐条解释（如"目标侧已有等价实现"），不能默认"冲突解决正常"。
2. **文件清单覆盖**：原提交改过的每个文件都必须出现在合并提交里。多文件提交最易只落一部分——某提交同时改 `xiYaoChuFangQuan.js` 和 `taoCan_yaoPin.js`，结果后者 8 行消费改动全丢，前端功能等于没合。
3. **新增行命中**：`git show --format= --unified=0 <原提交> -- <file>` 取出 `+` 行，逐行在目标文件中查找；命中率不是 100% 时逐条判定是"目标侧已有等价实现"还是"真丢失"。真丢失必须补合后重跑本核对。
4. **前端符号链三查**：新增调用点有 import（曾出现 `index.vue` 只调用 `zhuanZhenListColumns` 却没 import，运行即 ReferenceError）；被 import 的符号在该模块确有 export（15.3 漏合 export、16.1 有）；没有重复 import（同一行 import 两次属语法错误）。另注意"半合"——只合了函数调用没合函数体里的状态递增逻辑（如 `_guaHaoSearchSeq` 只读不增），同样算未合。

结论按「已覆盖 / 目标侧等价 / 真丢失」三类记录。编译通过、JS 语法检查通过都不替代本核对。

**内容等价判定用零上下文 patch-id**（2026-11-13 DFHIS-33044 → 16.1 实证）：完整上下文的 `git patch-id --stable` 在 cherry-pick 后常与原文不同（落点、上下文行不同），自动合并干净也会得出假差异（原提交 `9881b6fe…` vs 合并提交 `589e09ab…`）。两边都改成零上下文再算：`git diff -U0 <原提交父>..<原提交> | git patch-id --stable` 对比 `git diff -U0 <base_before>..<合并提交> | git patch-id --stable`，相等即判内容一致。改动文件是原提交子集时（如旧线剔除了测试文件），只对被 pick 的生产文件逐个算，不要对整个提交算完就下结论；仍不等则回到上列四项逐条核对，patch-id 只作辅助证据。

### 5.8 清单全覆盖审计：未执行、无溯源都不等于已包含

**场景与证据**（2026-11-12 双线合并，会话 `42a5ca29`，执行命令、汇总脚本与补合测试实证）：同仓 R20 冲突使逐条 pick 脚本退出，后面的 R21／DFHIS-32905 没有执行；处理 R20 后遗漏续跑，汇总仍把 R21／16.1 标为「已在目标」。最终按来源提交逐项核验才发现目标树缺修复与测试，补合后 10 项回归测试通过。同批提交映射解析因多行说明、7/8/9 位短 SHA 混用连续返工。

**错误做法**：只验证已经生成的提交；把「找不到 cherry-pick trailer／新 SHA」默认归为等价；用换行切分含 `%b`/`%B` 的 Git 日志，或统一截短为 9 位做映射。这会把未执行项和解析失败一起藏进成功汇总。

**正确做法**：

1. **以计划为分母，并保留待执行状态**：把已确认的每个 `仓库 × 目标线 × 来源完整 SHA` 建成独立项，来源先用 `git rev-parse --verify <sha>^{commit}` 解析；解析失败保留为阻塞。脚本逐条调用 Git、遇冲突退出时，`git cherry-pick --continue` 只处理当前 Git 操作，不会恢复已退出脚本的剩余队列；解决后必须按计划与已验证集合的差集续跑。
2. **完整 SHA 做键，提交说明按整条读**：先 `git rev-list <base_before>..<final_ref>` 得到新提交，再逐条 `git show -s --format=%B <new_sha>` 读取包含 trailer 的完整说明；批量读取时使用明确的 NUL 记录边界，不能按行拆正文。展示时才缩短 SHA，不用短串长度或单号作唯一键。
3. **缺证据保持未通过**：已 pick 项须证明新 SHA 属于该目标的最终历史，并按 §5.7 核对实际内容；已包含项须按 §2.2 给出该目标的祖先或等价提交及最终树证据。没有映射、Git 非零退出、空输出都不能直接判为「已在目标」；不能把一条目标线的证据挪给另一条线。
4. **写汇总前独立对账**：从原计划遍历所有项，包括跳过与尚未执行项；同时比较实际 `base_before..final_ref` 的新提交集合与映射集合，缺项、多项都要解释。要求「全部成功才成功」的批次，只要仍有失败、待执行或证据不足项，整批不得报成功；无争议项可继续处理。补合后重算提交数、逐行状态和 Excel 汇总，不能只修正总数。

#### 用参考发布线发现计划漏项

**场景与证据**。清单指向的 feature/hotfix 已移植，但同一票号后续增量已落入参考发布线。2026-11-19 SP20 首轮按既有 picklist 对账后，再对照 `release_2.15.3_250515` 才找到三处遗漏，涉及 DFHIS-32881 的记账人展示及 SQL/回归测试、DFHIS-33053 的处方兜底增量。三处均补到实际合并分支，证据见当批 `logs/AUDIT-SP20-20261119.md` 的「二轮审计」及补提交记录。

**错误做法**。复审仍以同一份 picklist 为候选全集，或把同主题、空 cherry-pick、部分文件命中直接当成整票覆盖。按参考发布线的全部独有提交补合也会带入清单外需求。

**正确做法**。

1. 逐仓固定参考发布线、批前基线和实际合并结果的完整 ref 与 SHA。用 `git rev-list <参考线> --not <批前基线>` 补充候选，结合原表票号、提示 SHA、工作项和 diff 按「仓库 × 票号」归组。参考 ref 或对象解析失败时标明该项未核实。
2. 对照 `<批前基线>..<合并结果>` 的溯源与 §5.7 的 patch-id，再用 `git diff <合并结果> <参考线> -- <相关文件>`、`git show <合并结果>:<路径>` 核对最终内容。核查按需求定位的文件和新增接线，也要看回归测试与 SQL。用目标树证据区分等价或较新实现、被后续迭代取代的中间提交、有意排除项与真实遗漏。
3. 逐条补齐清单范围内已证实的遗漏。记录来源 SHA、补提交 SHA、目标线适配及验证结果，更新原 Excel 对应行。已推送的批次按 §6 回读实际交付分支，确认补提交进入该分支。

### 5.9 旧发布线缺测试依赖文件：删测试保生产，另补自包含用例（2026-11-13 DFHIS-33044 → 15.3/16.1 实证）

同一提交 `8afe2d33e`（3 文件 205+/3−）在 16.1 干净落地；到 15.3 却报 `CONFLICT (modify/delete): tests/unit/<模块>/<spec>.spec.js deleted in HEAD and modified in 8afe2d33e`——该 spec 在 15.3 不存在，它 `require` 的 `src/.../utils/xxx.js`（上一需求 32784 引入的工具）在 15.3 同样没有，不能整文件带过去。

- **错误做法**：为了“文件不能少”把 spec 连同它依赖的 util 一起搬进旧线。那是另一个需求的增量，属于 §2.2 明令排除的无关改动，还会把旧线拖进未验证的工具链。
- **正确做法**：`git rm -f <spec>` → `git cherry-pick --continue`，只让生产文件落地；随即按 §5.7 对**生产文件**做零上下文 patch-id 比对（见上条），证明改动没被削。测试文件缺失要在预合并计划里就列出来，不能合并完才提。
- **旧线也要回归时**：另写一个只覆盖本需求、不 import 旧线缺失模块的 spec（自带最小方法抽取器，如 `@babel/parser` 提取 `.vue`/mixin 方法体），作为**第二个提交**推上去；该线最终是「生产改动 + 适配测试」两条提交。交付说明写清“原 spec 因依赖缺失排除、已用自包含等价用例替代 9/9 通过”，不能只写“冲突已解决”。
- 用户问“要不要补测试”时按此口径给选项：补=新增自包含用例（推荐），不补=旧线只有生产改动、回归覆盖仅存在于新线，两者都要在回执里写明。

**后端 Gradle 同类情形：旧线没有测试依赖，带测试文件的 pick 让 `compileTestJava` 直接红**（2026-11-16 DFHIS-32904 → 15.3/SP20 实测）。同一提交在 16.1（`RC_2.16.1_250514`）构建通过、新测试正常纳入；pick 到 15.3/SP20 后 `compileJava` 绿、`compileTestJava` 报 `程序包 org.junit 不存在` / `找不到符号 ArgumentCaptor`——这两条线的 `build.gradle` 没有 junit/mockito 测试依赖。

- **错误做法**：为让测试编译过去给旧线补 `testCompile` 依赖（多数任务明令禁止为需求改构建文件），或用 `-x compileTestJava` 跑完就宣称该线验证通过。
- **正确做法**：预合并阶段先核目标线 `build.gradle` 的 test 配置（`testCompile/testImplementation` 里有没有 junit、mockito），据此决定带不带测试文件；缺依赖就按上一条「删测试保生产」，只让生产改动落地并做 §5.7 生产文件核对。该线确需回归时，写不依赖缺失库的自包含用例另提一条提交，或在回执里明确写「该线无测试覆盖、回归仅在新线」。
- `-x compileTestJava` 只可作为本地临时验证手段，不能作为该发布线的交付证据。

---

## Step 6: 推送或回传

### 6.1 确认状态
```bash
git rev-list --count @{u}..HEAD   # 待push数
git rev-list --count HEAD..@{u}   # 落后数（必须0，否则先pull/rebase）
```

### 6.2 **经用户确认后**推送

**场景**。合并基于正式发布线，实际执行分支是隔离的 `merge/<batch>/<line>` 集成分支。2026-11-19 SP20 批次的推送和三条补提交先落在 `merge/20261119/sp20`，以当批推送日志及审计报告为据；随后按下面的落地口径快进到目标发布线才闭环。

**错误做法**。用批前基线的分支名推断推送目的地，或忽略远端查询的退出码，只以本地 HEAD、缓存引用或空值比较报告已推送。

**正确做法**。逐仓核实经授权的远端及目标 ref，显式把已验收的提交推到该 ref。

```bash
git push <remote> <已验收提交SHA>:refs/heads/<已确认远端分支>
git ls-remote --exit-code --heads <remote> refs/heads/<已确认远端分支>
```

检查回读成功、ref 与预期一致，且非空的远端 tip 等于已验收提交 SHA。

> zsh 下 `"$SHA:refs/heads/x"` 的 `:r` 会被当成参数展开修饰符吞掉（`"$T:src/a.js"` 的 `:s` 同理），git 在本地就拒绝、推送没有发出、远端不变，`ls-remote` 回读仍是旧 tip。凡「变量 + 冒号 + refspec/路径」一律写 `${VAR}:refs/heads/...`，待推 SHA 用 `git rev-parse` 取；多步推送放进 bash 脚本可避开（2026-11-24 DFHIS-33154、2026-11-26 DFHIS-32800 两次实证）。若远端 tip 已前进，在隔离副本抓取该 ref，核对回读的 tip 包含合并提交及补提交，并检查最终树仍有对应改动。回执标注实际远端分支和 SHA，供审核的 `merge/*` 与正式发布线分别记录。

**集成分支 ≠ 交付：目标发布线落地才算合并完成（2026-11-19 SP20 收尾用户纠正）**。46 仓合并与二轮补提交都推到 `merge/20261119/sp20` 后，两次发钉钉"合并完成"、并答复用户"是的，全部已提交并推送"（当时核对口径是 `merge/* == origin/merge/*`）；用户随即在 GitLab 打开目标分支 `release_2.15.3_SP20_261013`，看到**一条合并提交都没有**，质问"你说都合并成功了？"。补救：逐仓把目标发布线快进到集成分支 tip（`git push <remote> <集成分支tip>:refs/heads/<目标发布线>`，46/46 无分叉、历史仍是纯 cherry-pick），复核 `目标线 tip == 集成分支 tip` 后才真正闭环。证据见当批 `logs/AUDIT-SP20-20261119.md` 及推送日志。

- **"提交推送代码"的语义**：把合并结果落到清单指定的目标发布线并在远端可见。`merge/*` 集成分支推送只是可审计的中间步（可保留留痕），不是交付终点。
- **核对与汇报口径**：回答"都提交推送了吗？"、汇报"推送完成"时，一律以**目标发布线**的远端 tip 回读（`ls-remote`）为准，不得拿集成分支的自证（`merge/* == origin/merge/*`）当"已推送"。
- **钉钉"合并完成"通知时机**：目标发布线落地并回读后才发；只在集成分支上就发通知，等于宣布一件 GitLab 上看不见的事（与 `dingtalk-group-notify` 的"真实推送成功"定义对齐）。与「多发布线并行交付」节"只推 hotfix 过程分支会被用户判为没做"同型教训，场景不同、两边都适用。

若用户只要求生成可审查结果，不推送：提供每个隔离仓库路径、合并分支名、提交列表、冲突说明和验证结果。

### 6.3 推送成功后发送群通知（强制）
推送成功后，按 `dingtalk-group-notify` 技能向钉钉群发送合并完成通知，内容至少含：

- 正文顶部固定一行 `代码修改者`（本次源提交/功能分支主要作者，多作者按贡献排序）与 `修改时间`（源提交最后变更时间，`Asia/Shanghai` 格式化为 `YYYY-MM-DD HH:mm`）
- 目标分支名、各仓库/服务、需求号 + sha 区间（`旧..新`）
- 需求号必须给云效链接，不能只写裸编号：需求用 `https://devops.aliyun.com/projex/req/DFHIS-<ID>`，缺陷用 `https://devops.aliyun.com/projex/bug/DFHIS-<ID>`（2026-10-21 用户明确要求）
- 验证结论（编译/单测）
- 冲突处理说明（有冲突时）

校验响应 `errcode == 0` 才算发送成功；**推送成功后才发**，通知未发出不得汇报任务完成。

---

## 反向合并：把发布线整并回需求分支（2026-10-27 df-agg-zhuyuanyz 实证）

用户说「合并 SP19、SP20、15.3、16.1 分支代码，提交推送」时，目标通常是当前 `feature-DFHIS-XXXX` 需求分支（基于 16.1）。这是**本技能"不整体 merge 长生命周期分支"约束的例外**：目标是短命需求分支、来源是发布线，整并是正确做法——把发布线演进带进需求分支，减少之后合回发布线时的冲突。不要套用 cherry-pick 逐条挑的流程，也不要把方向搞反（不是往发布线合）。

### 1. 先判包含关系，不要按用户列的分支逐个 merge
```bash
for b in <候选分支...>; do
  echo "== $b =="; git log -1 --format='%h %ci %s' origin/$b
  echo "本分支缺: $(git rev-list --count HEAD..origin/$b)  对侧缺: $(git rev-list --count origin/$b..HEAD)"
done
```
- 计数为 0 的分支是 HEAD 祖先或当前基线 → `Already up to date`，不要制造空合并提交。
- 两条发布线之间再看相互包含：`git rev-list --count origin/A..origin/B`。本次 SP20 相对 15.3 主线独有 0 个提交 → **合 15.3 主线即已包含 SP20**，单独合 SP20 是白做。
- 合并顺序：从旧到新（补丁线 → 主线 → 当前基线）；无关的旧 RC 基线通常已是祖先。

### 2. 冲突取向：保留双方语义，不机械取一侧
需求分支是临时线，冲突按"两侧都要活"处理：

- **发布线侧是 revert 时尤其危险**：取 revert 空侧会把需求分支（或另一条线）已发布的能力删掉。先确认该能力在最新发布线上是否已重新实现，按最终方向决定保留哪版。
  - 本次实证：DFHIS-32437 卫材 UDI 混合库存 16.1 已有，15.3 的 SP20 上有 `revert(DFHIS-32437)… 暂不发布`，而 15.3 主线随后又以方案 A 重做（逐张拆单、新增方法群）。因此合 SP20 的 5 个冲突块全部保留 HEAD 侧，合 15.3 主线的 4 块按"需求侧 PREVIEW 常量 + 主线最新方案 A"并存。
- 发布线侧有后续演进（方案 A 替换方案 B、新增方法群）时取发布线最新实现；需求侧独有的常量/开关/标志位与之并列保留。
- 冲突解决后仍要按 §5.7 对需求侧提交做新增行命中核对——合并方向反过来也一样，"保留目标侧"会吞来源新增。

### 3. 冲突必须就地逐块解决，别用脚本批量替换冲突块
本次一次脚本处理把块内容错位堆到文件尾。写坏后不要继续在错位文本上修补，用：

```bash
git checkout -m -- <file>   # 在 merge 冲突态下重新生成冲突标记
```

恢复冲突状态后逐块解决、逐块 `git add`。脚本只用于"列出冲突块位置/行号"，不做内容搬运。

### 4. 推送与"既有失败"归属取证
- 用户指令里写了"提交推送"即已授权推送，不再二次确认；但推送前必须跑模块测试（`cleanTest test`，避免 UP-TO-DATE 假执行）。
- 出现失败时先证明是不是本次引入：**用临时 worktree 检出源发布线，原样跑同一组测试**，对比失败用例名与期望/实际值。
  ```bash
  git worktree add /tmp/<repo>-check origin/<发布线> && cd /tmp/<repo>-check
  <同一构建命令> ; cd - && git worktree remove --force /tmp/<repo>-check
  ```
  用例与断言值逐字一致 → 判发布线存量问题，在交付说明里记录；是否本轮修按 §5.2「存量失败套件：先归因，再按用户要求修掉」的口径走（测试侧缺陷可直接修，生产语义冲突不擅改），不要用「不越界」一句话收口。
  - 2026-10-27 实例：`YaoPinQlHaoCaiTuiYaoChaiFenTest.anLi199ZhengTuiWuJuanChaiChengSiZhang / buFenTuiAnDanZhangYuE / buFenTuiZhiChaiSanZhang` 在 15.3 主线原样跑同样失败，非合并引入；复跑前先确认是否已被 15.3 线修掉。
- **第三类归属：目标线缺前置依赖提交**（2026-11-16 实证）。把极小修复 pick 到较老的补丁线时，回归测试可能挂在**前置提交自己的断言**上，而不是本次修复的断言。判别法：看失败断言对应哪个行为，再 `git grep` 目标线是否已含该前置项。实例：`clean.mixin` 白名单补 `_scope` 后 pick 到 `release_2.15.3_SP19_tag_260830`，`tests/unit/patientCloseLifecycle.spec.js` 失败在 `expect(shell.__v_skip).toBe(true)`——15.3 已由 DFHIS-32624（`64fb4a3f5`）补过 `__v_skip`，SP19 基线没有。正确做法：把前置项一并补进**同一个 cherry-pick 提交**并 `git commit --amend`（保留 `(cherry picked from commit …)`，正文注明补齐原因），重跑定向测试、`git show --stat HEAD` 仍只含本次文件。不得改测试、删断言或 skip 掩盖；也不要把这条线当成"修复无效"重新设计。
- 推送前 `git log --oneline origin/<feature>..HEAD` 核对内容，推送后回读远端 tip；合并提交用默认 merge message 即可，不额外改写历史。

---

## 缺口补齐：把发布线已含的需求提交逐条补回 feature（2026-11-16 VTE 五仓实证）

用户口径：「这些仓都要有一个 `feature-<单号>`，RC 上已合、feature 没有的需求提交全部补进去，因为将来要并到另一条 release 线」。**这不是上面「整并」**：目标 feature 将来要进**另一条版本线**（本次 16.1 RC → 15.3 release），把 RC 整分支 merge 进 feature 会把 RC 上**其他需求**的提交一起带进 15.3。

1. **先算真缺口，别拿 `git log RC --not feature` 直接 pick**：两线之间常有 patch-id 等价的重复落地，本次 51 条 RC-only VTE 提交里只有 31 条是真缺口。用 `git show <sha> | git patch-id --stable` 与 feature 侧 patch-id 集合对差；非本需求的 RC 提交（本次医嘱退药、qc 报表等）**明确排除并在报告里列名**，不能顺手带进 15.3。
2. **逐条 `-x` cherry-pick，一次一条**，遇冲突立即停（核心原则 6）；隔离副本内做（核心原则 1），原仓与当前工作树零改动。
3. **并行实现撞车时取「已被下游契约验证过」的一侧，另一侧做成独立撤销提交**：本次 bff E4 两套实现，RC 版 `/assessment/suggest`（单数）+ snake_case + 240s 是 qc-ai 联调过的契约 ⇒ feature 版 `/assessments/*` + camelCase 整体撤销（`a3ecf6a`）。靠手工拼冲突消化会让 `git log` 看不出是有意删除，下一轮按「漏合」再补回来。
4. **同点插入型冲突两边都留**：两个不同功能往同一处加方法/字段（本次 E4 端点 vs `configTimingItems`、来源二分流 vs W76 诚实空态）不存在谁替代谁，别二选一。
5. **隔离副本的验证会缺依赖**：node 测试用 `NODE_PATH=<母仓>/node_modules`（本次缺 `@babel/parser` 即此解）；Gradle 走发行版直跑（仓库不含 `gradle-wrapper.jar`，见 `his-workflow-harness/references/runtime-toolchain.md`）。跑不了的全量 Jest / Gradle / E2E **如实列「未验证」**，静态校验（无冲突标记、括号配平、同类注解无重复路径、路径树对 RC diff）不能冒充测试通过。
6. **收尾给推送清单**：逐仓「旧 tip..新 tip / 新增条数 / behind / 工作树状态」＋ `ls-remote` 对差结果；远端还没有的分支（本次 `df-mic-yiliaogl`）写明是 **create 不是 update**，推送要用 `git push -u origin <branch>`。

---

## 正向合并：缺陷 hotfix 分支合入客户所在发布线（2026-11-04 DFHIS-32884/SP20 实证）

场景：缺陷已修在 `hotfix-DFHIS-XXXX` 分支并推送，但客户所在发布线（如 `release_2.15.3_SP20_261013`）的 tip 仍带缺陷代码、hotfix 不是它的祖先。此前把「合入发布线/出包」当外部动作，只回复"hotfix 未合入，后续 SP 出包需包含本修复"，用户直接回"你得想办法修复问题，不要废话"。

这条方向与本技能"不整体 merge 长生命周期分支"不冲突——该约束针对的是**以长生命周期分支为来源**整取世系；这里是短命 hotfix 合入发布线，且 hotfix 基线就是目标线祖先，merge 只带入 hotfix 那几条提交，语义等价于合入 fix。

1. 先证明修复确实没落地：`git fetch` 后看目标线 tip、`git merge-base --is-ancestor <hotfix-tip> origin/<line>`，并直接 `git show origin/<line>:<文件>` 确认缺陷代码（如过滤调用/静态助手）仍在。
2. 判该线是否接受 merge 合入：`git log --merges --oneline -6 origin/<line>` 有 Merge 提交即可（SP20 实测有多条 `Merge branch ... into release_2.15.3_250515`）；再用 `git merge-tree --write-tree origin/<line> <hotfix-tip>` 预演冲突（SP20 实测 exit 0、零冲突）。
3. 在隔离 worktree 检出该线后 `git merge <hotfix-tip>`，合完直接核对缺陷代码已消失，重跑定向测试（`cleanTest test`，防 UP-TO-DATE 假执行），再推送并回读远端 tip。
4. 只合本需求 hotfix，不顺手带其他分支、不部署、不出包；出包与部署仍需用户显式授权（见 `dfhis-tuifei-shenqingdan-jifeibz` 的状态段）。

SP20 实证结果（2026-11-04）：`release_2.15.3_SP20_261013` `3fce49db8` + `git merge --no-ff hotfix-511b6e13d` → 合并提交 `39b3da5f7`，缺陷计数归零；合并后代码上 JDK11 + Gradle 6.8.3 定向单测 10/10（基线坏测试 `HouZhenSjSzServiceImplTest` 临时移出再移回，仓库零改动）；推送后 `merge-base --is-ancestor 511b6e13d origin/<line>` 成功；云效评论 + 服务端变更字段记合并。共享发布分支本次接受直接推送、未走 MR；回退只需 revert 该合并提交，团队若要求 MR 则下次改走 MR。遗留到现场的是出包与重放，不是代码。

---

## 多发布线并行交付：客户现场版本线为基线（2026-11-12 永州 DFHIS-33156 实证）

场景：用户给的是**客户现场版本分支**（如 `release_2.15.3_hnxx_260122`，SHA 来自现场截图）并要求"在此分支上修复"，同时要求"检查 SP19、SP20、15.3、16.1 是否存在类似问题，存在则一起修复"。

用户纠正（两条同义，都判"没做"）：
- "release_2.15.3_hnxx_260122 这个分支没有合并啊"
- "SP19、SP20、15.3、16.1 代码都提交推送了吗？我说的不是 hotfix-xx 分支啊"

**错误做法**：只在 `hotfix-<单号>` / `hotfix-DFHIS-XXXX` 过程分支上提交并推送，就回报"已推送"。过程分支对客户环境零作用；多线场景下还会漏线（本次三条线要各推一次，用户按线逐条点名核）。

**正确做法（每条目标线各跑一遍完整闭环）**：
1. **一线一 clone**：每条目标线一个独立 clone（`<需求目录>/code/<repo>-<线标识>`），不要一份代码改多次提交——各线目标文件版本不同、已含的防线也不同，混着改会污染 diff；基线取**该线自己的远端 tip**，不统一用 master/RC。
2. **先探该线是否已含修复**：用业务特征探针读该线目标树（`git show origin/<线>:<文件>` 数特征符号/关键调用计数），已含则该线不动、不重复提交；判定只认目标 ref 祖先关系 + 目标树回读，**不要用 `git log --all --grep`**（陷阱 20）。
3. **在缺防线的线上开发并提交**，提交信息与工单 URL 逐线一致；每线 SHA 不同。
4. **推送直接回该发布线**：本地隔离分支可用 refspec 指定远端线名（`git push HEAD:<远端发布线名>`），远端线名与本地分支名不必相同；过程分支只作审计留痕，不当交付物。推送后逐线 `ls-remote` 回读远端 tip。
5. **开发期间远端 tip 前进时改用 cherry-pick**（实证：SP19 修复基线 00da2590e 而远端已到 90fd53646、RC_2.16.1 基线 c71c232eb 而远端已到 514f2dd57）：把该线的修复 commit **一次一条 cherry-pick 到最新 tip**，不要 merge 整条 hotfix 分支（会带入别的世系）；SP19 自动合并成功，合并后复跑定向单测并与基线对照区分既有失败，再推。
6. **回报口径**：逐线列「线名 / 远端 tip 前→后 / 提交 SHA / 单测结果」，并明说哪些线已有防线未改。任一条线没推成功就不能宣称交付完成。

**工单「版本」字段不等于现场运行时线（2026-11-16 巩留实证）**：推送完成后核对发现云效工作项版本字段写的是 `15.3_SP21_261115_2`、`15.3_SP20_260926_3`，与本次交付的三条分支（`release_2.15.3_250515` / `RC_2.16.1_250514` / `release_2.15.3_SP20_261013`）既不同名也不同序号。版本字段是排期信息，不能当运行时证据。

- 错误做法：把「三条线都已推送」直接说成「现场发布即可生效」；或拿 SP20 的包去覆盖 SP21 节点。
- 正确做法：发布前只读确认现场节点实际运行的版本线（部署包构建号 / 服务版本），再找该线对应的目标分支。若现场是 SP21，必须找到 `release_2.15.3_SP21_*`（或该客户专用线）并把同一组修复重新合入；SP20 的包不能跨线覆盖。汇报时把「已推送的分支」和「现场实际运行线」分开写。

## 客户单独分支：以现场版本弹窗 SHA 为基线（2026-11-24 DFHIS-33028 昌吉州第二医院实证）

场景：用户给现场「版本信息」弹窗截图（业务公用模块显示 `release_2.15.3_250515`、SHA、`build:2026.4.8_14:27`），要求「这个模块单独拉分支，把 DFHIS-xxxx 的提交合到新分支」。该模块所在主线 tip 其实已含修复（15.3 主线、16.1、SP20 都 cherry-pick 过），但现场版本停在 4 月的提交、落后主线 231 个提交且不含修复。

**错误做法**：以主线 tip 为基线拉分支（修复已在其中，无内容可合，还会把主线全部增量带给现场）；或只回复「主线已有修复」了事；或把 hotfix 分支整条 merge（hotfix 基于 16.1 线，会带入整条 16.1 世系）。

**正确做法**：
1. **弹窗 SHA 就是基线**：弹窗里的分支名、40 位 SHA、`build:` 时间与前端仓 `public/config.json` 的 `branch` / `commit` / `date` 对应（`build/version.js` 构建时写入）。`git cat-file -t <SHA>` 确认是提交，再用构建时间与提交时间比对（本次相差 38 分钟）确认没认错，以该提交为新分支基线；`merge-base --is-ancestor <修复> <现场SHA>` 为否、`git rev-list --count <现场SHA>..origin/<线>` 量化落差，一并写进计划。
2. **分支名按客户线惯例** `release_2.15.3_<YYMMDD>_<客户简称>`（日期取切分支当天）。简称从该客户在其他仓的既有分支取证据，分支上的提交标题带医院名才算数（`df-web-menzhenysz` 的 `release_2.15.3_250515_cj` 上有「【昌吉第二人民医院】门诊医生站」hotfix，据此判昌吉州第二人民医院 = `cj`；单一证据，属推断，下次复核）。推前 `git ls-remote --heads origin refs/heads/<新分支>` 确认同名分支不存在，再 `git push origin <tip>:refs/heads/<新分支>`（不强推），推后回读 tip。
3. **修复自带的源码回归用例写死绝对行号时，旧基线会整体漂移误报**（实证：用例断言 `[396, 403, 426, 433]` 行是某字面量，现场旧版组件在锚点函数前少 2 行，10 个用例 9 过 1 败）。先在原修复树与各发布线树复跑同一用例证明其本身是绿的，再确认内容断言（字面量个数、是否都落在目标函数体内）在新基线上成立；然后把行号断言改成相对锚点（如 `function createChildren` 所在行）的偏移，作为**单独的仅改测试提交**追加，保持 cherry-pick 提交与原修复 patch-id 等价。改完用「删掉一处字面量应变红」验证断言不是空转。
4. **现场锁文件锁定的私有包旧版本可能已下架**：按现场 `yarn.lock` 执行 `yarn install --frozen-lockfile` 时 `@df_scope/df-web-biaodanbjq-0.2.24.tgz` 返回 404（`npm view … versions` 显示现存最低 0.2.29）。不改锁文件，本地构建记「未执行，以发布流水线构建为准」，并提醒构建机需有该时期的依赖缓存。

证据等级：第 1、3、4 条为本次隔离副本的命令实测（`node --test`、yarn 安装日志、patch-id 对账）；第 2 条的简称归属是单一证据推断。合并推送后未构建、未部署、未做现场验证。

---

## 撤销已合入发布线的 commit（多线 revert，2026-11-09 df-web-main 实证）

场景：某功能 commit 有问题，已 cherry-pick 进 15.3 / 16.1 / SP20 多条发布线，需要全部撤销（实证：`perf: reuse preloaded inpatient billing window`，把住院系统预加载进命名窗口并把 `window.open` 改为依赖客户端 shell 新 IPC 消息 `OpenNamedHisWindow`，旧客户端收不到就打不开窗口）。

1. **逐线定位各自 SHA，不共用**：同一改动 cherry-pick 到每条线后 SHA 各不相同，用户给的 SHA 只是其中一条线的（实证 15.3=`44783da6`、16.1=`ba94bcc4`、SP20=`df103345`）。逐线 `git log --format='%h %s' origin/<line> --grep='<提交主题>'` 定位；查不到再 `git log -S'<特征符号>'`。禁止拿单条 SHA 到所有分支直接 revert。
2. **动手前逐线核对 diff**：cherry-pick 冲突解决差异会让各线 diff 不一致（实证：15.3/SP20 的 pick 带了 `public/config.json` 变更，16.1 的没带）。逐线 `git show <该线SHA> --stat` 对账，再 `git revert --no-edit <该线SHA>`；revert 后 `git diff <SHA>^ HEAD --stat` 确认残留 diff 全部来自无关的后续提交。
3. **执行前 pull --ff-only，就地操作后必须复位**：分析与执行之间远端 tip 会前进（实证：15.3 中途 pull 进 55 个文件，revert 随即在 package.json 冲突）。单仓多线 revert 直接在聚合工作区该仓串行执行（checkout 目标线 → pull --ff-only → revert → push 逐线做），结束必须切回工作区原分支并确认 `git status` 干净——该工作区由定时 batch-pull 维护，分支漂移会带偏后续 pull；多仓大批次仍按核心原则走隔离副本。
4. **revert 冲突方向与 merge 相反**：merge 冲突要保住原提交的新增行（§4.2/陷阱16）；revert 冲突相反——保留目标线后续演进，只移除被撤销特性的行。实证：DFHIS-32735 在 package.json 同一行追加了 `test:message-center`，解决时保留 message-center / loading-timing 等后续新增、只删 `test:system-switch-preload`。
5. **顺带清污与出包提醒**：df-web-main 的 `public/config.json` 是构建产物（version/branch/commit/date），开发分支构建元数据会随提交被 cherry-pick 带进发布线（实证 15.3/SP20 tip 带 `"branch": "fix/win7-system-switch-preload"` 污染），revert 这类 commit 时污染一并清除属预期，报告注明。撤销只改代码侧：已构建的 Jenkins 包须重新出包才生效；源头 feature/fix 分支仍带该改动时另列提醒，不越界代清理。
6. **验证按目标线基线来**：SP20 等旧线 package.json 可能没有 `test:unit` 链，跑现存的单个测试脚本即可（实证 browser-shell-compat 32 通过、menuCapability、persistence-json 全过），不据此判环境坏。

---

## 常见陷阱（必读）

1. **rev-list ^target 给出上千提交**：长集成分支正常现象，因为 fork 点老 + 分支内反复 merge master。真实特性提交通常只占其中少量几条。**用 merge-base + grep 单号 + git show diff 证据定位，不用 rev-list 计数判断，更不能全部 pick**。
2. **冲突区出现"原提交没改的行"**：是世系里别的提交的改动被三方合并带出。用 `git show <原提交>` 核对，只保留真实 diff。
3. **incoming 用了未声明变量**：说明该变量声明在来源分支世系的另一个提交里，目标分支没有。要么补声明，要么放弃该部分（并告知用户业务影响）。
4. **tip 提交消息不带单号**：单号可能在 body，或前几条同特性提交里。只把同一特性组按时间顺序 pick；附近但无证据关联的历史提交必须排除。
5. **.md 文档文件**：cherry-pick 可能带入开发笔记 .md，确认是否需要保留（团队规范）。
6. **不要 git cherry-pick 一串多个 sha 或范围**：批量 pick 遇中间冲突处理混乱，也容易夹带无关历史。**一次一条，只 pick 已确认的特性提交**。
7. **不同版本线（2.15.3↔2.16.1）冲突会更多**：耐心按 Step3 逐个解决，每处都用 `git show` 还原。
8. **Excel 的服务名可能是业务别名**：例如服务清单名不一定等于仓库目录名，不能靠模糊匹配直接合并。
9. **`需合并分支` 可能不是 Git 分支**：常见值 `15.3|16.1` 是版本线备忘，必须映射到真实 release/RC 分支。
10. **本地源仓库不能动时不要用 worktree**：`git worktree add` 会在源仓库 `.git` 记录 linked worktree 元数据。使用 `git clone --no-local` 或完整目录复制。
11. **重复需求跨服务出现**：同一单号可能同时涉及 BFF、MIC、WEB；每个仓库独立确认、独立合并、独立验证。
12. **自动合并成功不等于业务正确**：路由、菜单、接口 DTO、SQL、配置项、枚举常量需要引用链检查。
13. **群通知的时机与 @ 人限制**：通知必须在推送成功后发（推送失败发“已完成”属误导）；钉钉机器人 @ 只能用手机号或钉钉 userId，云效 userId 无效，取不到手机号时直接发群不 @ 或先问用户（细节见 `dingtalk-group-notify`）。
14. **pick 后 gradle test 报 DTO getter 找不到 ≠ 漏看字段**（2026-10-27 R57/DFHIS-32274 实证）：业务仓 `*-api` 副本里有该字段但 `settings.gradle` 注释了 include，实际编译依赖 `com.df.cbhis:mic-*-api:3.0.0-SNAPSHOT` 发布快照。先查共享契约仓 `df-his-api` 的 `origin/dev` 是否已含契约提交、快照是否已发布（`javap` 验证 getter）；契约未合 dev/未发快照时整项判失败，走契约发布流程（见 `dfhis-shared-api-contract`），不要在业务仓 api 副本上补字段。
15. **未决行不阻塞整批**：清单中个别行口径未定（无目标 ref、镜像歧义）时，让用户拍板的同时继续推进无争议批次，未决行单独保留，不因此停摆全部仓库（2026-10-27 用户纠正）。
16. **"保留目标侧"会吞掉来源新增**（2026-10-27 R141/DFHIS-32171 实证）：冲突解决后必须做 §5.7 的 stat 对账与新增行命中；前端仓尤其要查 import/export/重复 import/半合，Kimi 复核一轮就抓出 4 项同类缺陷。只查冲突标记和 `node --check` 不够。
17. **清单与验收文档的状态摘要会过期**（2026-10-27 复核实证）：顶部还写"全部未推送"时其实已全部推送；某仓的提交数/files/± 仍是上一版快照。推送、开发补合、远端新提交之后，重跑 `git rev-list --count <base>..HEAD` 与 `git diff --shortstat`，同步摘要和明细行；摘要不要写静态结论句。开发在目标线补合时，把本地隔离分支 `git merge --ff-only origin/<target>` 快进后再重算，并把补合提交写进证据。
18. **多会话并行写同一 Excel/清单会互相覆盖**：按 sheet 或行号区间划清归属（"避免重复写该 sheet"），改完回读；跨会话消息只传精确 ref/SHA 和日志路径，不传"已经合好了"这类无证据结论。
19. **来源分支可能自带已提交的冲突标记，cherry-pick 会以"无冲突"方式原样带进目标线**（2026-11-04 批次实证：`df-web-menzhenysz` 的 agent 工具目录、`df-web-yijigl` 的病人关系模型都留下了 `chore: remove stale conflict marker…` 类补提交）。每条 pick 落完后（不只是冲突的）都要扫该提交的全部改动文件：`git diff --name-only HEAD^..HEAD | while read f; do grep -nE '^(<<<<<<<|>>>>>>>)' "$f"; done`；发现标记且提交尚未推送时，就地改好并 `git commit --amend --no-edit`，不要把带标记的提交留在发布线历史里；已推送才用后续清理提交，并在交付说明标注该断点。扫描范围要包含自动生成/目录类文件，不能只查 `git diff --diff-filter=U` 的冲突文件。
20. **`git log --all --grep` 命中 ≠ 目标分支已包含**（2026-11-05 DFHIS-32671/SP19 实证）：全仓历史检索看到修复提交 `0ba67ffde` 后，曾据此判断"SP19 已含修复、无需合并"；实际 `git merge-base --is-ancestor 0ba67ffde origin/release_2.15.3_SP19_tag_260830` 为否，`git show origin/<target>:<file>` 也缺 `resolve(false)`。`--all` 会把其他发布线、worktree 或本地副本里的同内容提交一起算进来。包含判定只认目标 ref 的祖先关系加目标树文件回读；同一修复存在多个同内容提交时，只合最早且含完整修复与回归测试的那条，后续同内容提交不重复带入。
21. **`git commit --amend -m "<新消息>"` 会把 `cherry-pick -x` 写的来源 trailer 一起覆盖掉**（2026-11-14 W104 cherry-pick 实证）：pick 完打算把本地适配一起并进同一条提交，于是用 `git commit --amend -m "新消息"`——`cherry-pick -x` 加的 `(cherry picked from commit <sha>)` 行**不在新消息里，随之消失**，来源溯源断链（实测该仓 W104 的来源 SHA `d4d0f8f` 一度查不到）。正确做法：amend 的新消息**必须原文带上 `(cherry picked from commit <完整sha>)` 行**（一般放在正文末尾、`Co-Authored-By` 之前），或 amend 后再 `git commit --amend --no-edit` 补回。**每次 amend 后都要回读 `git log -1 --format=%B` 确认 trailer 还在**——amend 会改 SHA（同一提交两次 amend 后从 `5781013` 变成 `cfd674e`），对外报 SHA 前先回读当前值，别沿用 amend 前的旧 SHA。
22. **零冲突 pick 也能把目标线的测试改红：自动合并会把来源侧的测试输入并进目标侧的断言块**（2026-11-16 `df-web-zhuyuanhsz` 实证）：cherry-pick 退出码 0、无冲突标记，但来源 feature 在 `insertVteColumn` 第一组入参里新增了 `{ dataField: 'biaoQian' }`，而 RC 侧同一测试块已改成「末尾锚定」的勘误语义——两处文本不重叠、git 都留下，合成后期望与实际不符（`columns[3]` 由 VTE 变成责任护士）。判定：pick 后**必须跑目标仓全量测试**并与 `base_before` 基线逐套件比对，「无冲突 + 语法通过」不算数。修法以目标线既有语义为准（本例删掉自动并进来的那一行，RC 另有 `withBiaoQian` 用例已覆盖该分支），别反过来改生产。附 Jest 基线坑：`npx vue-cli-service test:unit --runInBand <path>` 传路径会报 `Tests: 0 total`，要取真实基线就跑不带路径的全量。
23. **需求提交盘点用 `--all` 会把本地未推送分支算进去，用户口径是「以服务端为准」**（2026-11-16 VTE 八仓盘点实证）：首轮用 `git log --all` 统计各仓需求提交数并汇报，把本地未推送分支的提交一并算入（qc-ai 多 36 条、bingliku 4 条、df-web-vte 1 条、bff 1 条），用户当场纠正「要以服务端为准」。正确做法：`git fetch <remote> --prune` 后用 `--remotes=<remote>` 计数、逐条 `ls-remote --heads` 与本地 remote-tracking ref 对差、报告写明 fetch 时刻，并把被排除的未推送提交单列；raw（hash 数）与 net（`patch-id --stable` 去重）双口径并报，栈式分支的每分支计数是累计值不能相加；`git fetch` 输出别用 `| tail` 截断，本次因此漏看新建分支与 RC 更新提示。
24. **从只读工作区导出 diff 建「真实提交」时，新增文件（尤其单测）是 untracked，`git diff` 不带它**（2026-11-16 手麻 SAPI 发布合并实证）：隔离 clone 里先落生产改动、再生成源提交，`git show --stat` 只有服务实现，新增的 `ShouShuMzServiceImplTest.java` 完全没进提交；若直接推源分支并逐线 cherry-pick，所有目标线都缺测试，而提交信息仍写着「补单测」。正确做法：导出前用 `git status --short` 枚举 `??` 新增文件，把全文一并 `git add` 进源提交（或用 `git diff --no-index /dev/null <file>` 生成新文件补丁）；推送/cherry-pick 前用 `git show --stat <sha>` 和 `git ls-tree -r --name-only <sha>` 回读文件清单，确认生产文件与测试文件都在。只检查 `git diff` 或提交信息不算数。
25. **目标分支按用户指令与交付线，不按 CI/Jenkins 任务当前构建的分支反推**（2026-11-17 df-web-main 实证）：152 的 `web-main-test` 把构建分支写死为 `RC_2.16.1_250514_magicReport_Print`，我据此把主壳重构提交也推了一份到 magic 线，用户当场纠正「要推送到 `RC_2.16.1_250514`，不是 `RC_2.16.1_250514_magicReport_Print`」。错误做法：把「哪个分支会被构建/部署」当成「提交该落在哪个分支」，甚至顺手把共享 Job 的分支切到交付线。正确做法：提交只进用户指定的交付线（本例 RC 已含同一提交，magic 那份纯属多余）；CI 构建分支与交付线不一致属于运维事实，写进交付说明并请用户决定是否切 Job——擅自切换会让该环境丢掉目标线没有的独有提交（本次约 9 个，含宁远病历夹显示他人姓名修复）。误推处置：先 `git ls-remote` 确认远端 head 仍是自己的提交，再 `git push origin +<原head>:<误推分支>` 撤回并回读；撤回前已构建/已发布的包要如实标注「构建自已撤回的世系」。同一口径已写入 `dfhis-vte-system`「发布与验收口径」。
26. **跨多发版线合并：每条目标线都要单独跑全量测试并修绿，「基线也红」不是豁免**（2026-11-17 df-web-menzhenysz SP20→15.3/16.1/SP20 实证）：同一修复 cherry-pick 到三条发版线，合并提交推送后用户回「15.3 和 16.1，那么多单元测试都失败，要仔细看一下，修复一下」——15.3/16.1 各有一批用例红。成因不止合并带入的自动合并副作用（陷阱 22），还有：目标线真实契约已变（接口参数个数、禁用表达式、字典过滤、绑定结构、首屏 ref 门）、抽取式测试缺模块级符号注入、源码锚点已被重构删除、纯 node 套件按目录名解析源码路径（**worktree 目录名必须含仓名 `df-web-menzhenysz-<线>`**，否则 `root.includes('df-web-menzhenysz')` 静默解析到错路径报 ENOENT；需要兄弟仓聚合布局的套件还要软链 `base/df-web-main`）。正确做法：每条线从最终提交跑**该线全量** Jest + 纯 node 套件并与基线**逐用例 diff**，失败逐条修绿再收口；修法以目标线真实契约为准，不改生产语义；只有证据指向真生产缺陷（如声明了 `originalSnapshot` 却从不使用的恢复逻辑缺失）才改生产并补回归。禁止：删断言换绿灯、整段 mock 被测逻辑、把「基线也红」当豁免、把目录名/环境问题写成仓库缺陷。**收口标志是每条线全绿 + 逐用例 diff 无新增失败，不是「cherry-pick 无冲突」**；测试修复与生产修复在交付说明里分开写，别把测试改绿写成业务已验收。逐类修法见 `dfhis-frontend-unit-test-guide`「跨发版线移植修复后，目标线单测修复口径」节。
27. **特性型 import 冲突：目标线缺整特性时只挑本需求符号，别把整段 incoming import 留下**（2026-11-19 DFHIS-33098→SP19 实证）：同一前端文件在 RC 世系经历了多个需求演进，cherry-pick 的 import 块三方合并会把**世系里所有新增 import** 一起带进冲突区。SP19 缺手工成组特性（`manualJianChaGroup.js`/`groupSelectedJianCha`/`splitSelectedJianCha` 整文件不存在），incoming import 照抄会 ReferenceError；反向也会删错——incoming 把 `dqyzztdic` 删了（SP19 ~1482 行仍在用），照抄 incoming 等于引入未声明符号 + 删掉仍被引用的声明。**判定法**：冲突区每个 import 符号先 `git ls-tree origin/<target> -- <file>` 或 `grep` 目标树确认该文件/导出存在、且该符号在目标文件里真实被引用；只保留「本需求新增且目标侧可解析」的，剔除世系噪音（`getUserInfo/saveZuTaoGuiZe/jianYanHuChiJiaoYan` 这类其他需求带入的）。解决后 `grep` 目标侧文件验证留下的每个符号确有使用点、删掉的符号确无残留引用。：同一修复 cherry-pick 到三条发版线，合并提交推送后用户回「15.3 和 16.1，那么多单元测试都失败，要仔细看一下，修复一下」——15.3/16.1 各有一批用例红。成因不止合并带入的自动合并副作用（陷阱 22），还有：目标线真实契约已变（接口参数个数、禁用表达式、字典过滤、绑定结构、首屏 ref 门）、抽取式测试缺模块级符号注入、源码锚点已被重构删除、纯 node 套件按目录名解析源码路径（**worktree 目录名必须含仓名 `df-web-menzhenysz-<线>`**，否则 `root.includes('df-web-menzhenysz')` 静默解析到错路径报 ENOENT；需要兄弟仓聚合布局的套件还要软链 `base/df-web-main`）。正确做法：每条线从最终提交跑**该线全量** Jest + 纯 node 套件并与基线**逐用例 diff**，失败逐条修绿再收口；修法以目标线真实契约为准，不改生产语义；只有证据指向真生产缺陷（如声明了 `originalSnapshot` 却从不使用的恢复逻辑缺失）才改生产并补回归。禁止：删断言换绿灯、整段 mock 被测逻辑、把「基线也红」当豁免、把目录名/环境问题写成仓库缺陷。**收口标志是每条线全绿 + 逐用例 diff 无新增失败，不是「cherry-pick 无冲突」**；测试修复与生产修复在交付说明里分开写，别把测试改绿写成业务已验收。逐类修法见 `dfhis-frontend-unit-test-guide`「跨发版线移植修复后，目标线单测修复口径」节。
28. **代理会把十进制数字掩码成 `{{SERIAL_*}}`/`{{SECRET_*}}`，Excel 单元格与 MCP 工具返回都会中招**（2026-11-19 SP20 批次实证）：清单里 `hotfix-32915` 的票号、云效字段里的分支号读出来都成了 `hotfix-{{SERIAL_xxx}}`，来源分支名因此不完整。兜底定位法：① 同单元格/字段常带十六进制 bug id（如 `bug 75513fba`）或提示 SHA（hex 不被掩码），用它们反查需求与提交；② 用票号在各仓分支名里全库搜（`git for-each-ref`/`git branch -a` grep），唯一命中即定位；③ 复用上批次 analyze 证据。掩码行必须在预合并计划里标注"token 被掩码"，不要把掩码串当分支名去 fetch。
29. **清单服务名可能是乱码/损坏别名或版本线名，禁止因"无法识别"直接搁置**（2026-11-19 SP20 批次实证）：服务列损坏成 `df-0--b` 时，用该行需求票号全库唯一命中定位仓库（32713 唯一命中 `web/lc/df-web-zhuyuanysz`，`origin/hotfix-DFHIS-32713` 存在，经用户确认）；服务列直接写版本线名（如 `SP20`）时，查云效 bug 的客户端/服务端变更字段定仓（实证 = df-web-main）。跨行同需求去重也靠云效字段（R95/R121 同项）。
30. **hotfix 分支世系 ≠ 工单范围，且随单数据变更 SQL 必须过平台 1.1~6.4 硬门禁**（2026-11-20 DFHIS-31909→SP19 & 2026-11-26 平台 SQL 硬拦截清单实证）：按单号把修复合入发布线时，只合并了 hotfix 世系里的服务端仓 df-mic-yaokufang，漏掉工单「客户端变更」字段里的 df-web-zhuyuanhsz（病区护士站），用户追问「还有护士站 合并了吗？」才发现并补合。合并范围完备性按 §0.3 用工单三字段（服务端变更/客户端变更/数据变更）核对；凡工单「数据变更」字段非空或合入提交含 `.sql` 脚本（及生成发版脚本 `版本号__序号__schema名.sql`），必须强制执行 `python3 ~/.agents/skills/dfhis-data-change-sql/scripts/check_data_change.py`（发布文件加 `--release-file`）对照 [sql-release-developer-rules.md](../../dfhis-data-change-sql/references/sql-release-developer-rules.md) 规则 1.1~6.4 校验退出码 0（杜绝 5.3 裸对象、4.5 部分索引、4.6 重复索引/重复段、6.3.3 同列重复改类型、6.4 `DROP VIEW` 缺 `IF EXISTS` 进入发布线），数据变更 DDL 随发布线提醒执行。
31. **bare 克隆不带抓取 refspec：`git fetch origin` 不更新 `origin/*`，包含判定会在陈旧引用上假通过**（2026-11-23 DFHIS-33154 三线补合实证）：多线并行采用「一个 bare 仓 + 每线一个 worktree」时，`git clone --no-local --bare <本地源仓>` 再 `git remote set-url origin <GitLab SSH URL>` 得到的 bare 仓 `remote.origin.fetch` 为空（bare 克隆默认不配 refspec，`--mirror` 才配）。此后 `git fetch origin`、`git fetch --all --prune` 只写 `FETCH_HEAD`，`refs/remotes/origin/*` 停在克隆时刻：刚推到 hotfix 的提交报 `bad object`；更隐蔽的是 `merge-base --is-ancestor <sha> origin/<线>`、「远端是否前进」这类检查在旧引用上照常通过（假阴性）。正确做法：bare 仓建好先回读 `git config --get-all remote.origin.fetch`，为空就补 `git config remote.origin.fetch '+refs/heads/*:refs/remotes/origin/*'`；多步脚本一律显式写 `git fetch --prune origin '+refs/heads/*:refs/remotes/origin/*'`，再 `git cat-file -t <sha>` 确认对象在本地、`git rev-parse origin/<线>` 与 `git ls-remote origin refs/heads/<线>` 对差之后才做祖先判定。证据等级：会话 CONTINUITY 记录首次补合因此失败，加修正后的脚本（`pick2.sh`、`push-line.sh`）；失败当时的原始输出未单独留存。
32. **漏合审计的输入是需求分支的「远端当前 tip」，重开后追加的提交会几条线一起漏**（2026-11-23 DFHIS-33154 实证）：首版 11-19 16:46 合入 SP20，重开修复 17:06 才推到 hotfix，SP20、15.3、16.1 三线都只含首版，四天后客户报「SP20 分支有问题」才查出。合并清单、工单字段、上次合入记下的 SHA 都可能只到首版。正确做法：`git ls-remote origin refs/heads/<hotfix>` 取当前 tip，把 hotfix 上首版之后的提交逐条过 `merge-base --is-ancestor` 加目标树回读（见「正向合并」第 1 步、陷阱 20）；重开修复推送后由修复方当场做一次本核对，不等客户反馈。全文（含「合线前自审修复本身，而不只是合并等价」）见 `dfhis-reopen-lessons` 的 `docs/process-lessons.md`「重开提交晚于首版发版合并，同样算漏合」。
33. **乱序跨线 cherry-pick（先合「改文件」提交、后合「建文件」提交）会让中间改动静默丢失，须对目标目录做终态树 diff**（2026-11-27 `df-web-vte` DFHIS-32963 实证，证据等级：reflog 与 HEAD 源码静态核验，未跑 shell）：
    - **场景**：源线 `RC_2.16.1_250514` 顺序为 `da8079bb`（新建 `docs/sql/release-DFHIS-32963/01-his-df_yiliaogl-tables.sql`）→ `6956a0a2`（#18–#21，向该表 `vte_huanzhepgmb` 追加模块级文书列 `binglijlid`/`xinzengbljlid`）→ `f9669fd`/`0d278e1`/`0dc2d24`。向 `release_2.15.3_250515` 移植时，先 pick 了较新的 `6956a0a2`（`87b8f2a1`/`16603fd8`，当时 15.3 尚无 `01-his-df_yiliaogl-tables.sql`，冲突裁决跳过了该文件 hunk），后续再补 pick 更早的 `da8079bb`→`0dc2d24`（`3dc8075a`–`fd9adf20`）。
    - **错误做法**：以为“相关提交最终都 pick 过”即双线文件等价，不核对目标路径终态；结果 15.3 线新落地的 `01-his-df_yiliaogl-tables.sql` 静默缺失 #21 模块级文书列，被迫追加校齐提交 `a2ae79aa`（`chore(DFHIS-32963): 补齐 01-his-df_yiliaogl-tables.sql 模块级文书列与 16.1 保持一致(#21)`）。另：跨线 pick 前在源线未跑格式检查时，连纯文档/清单改动也会把格式失败一起带进双线、被迫双线补 `style(...)`（`74115f9b`/`91edf1a1`，细节见 `dfhis-frontend-unit-test-guide`「例外仓：df-web-vte」）。
    - **正确做法**：跨线补合较早的「建文件/建目录」提交时，若其后已有提交被提前 pick 过，落地后必对受影响路径跑一次**终态树比对**（`git diff <target> <source> -- <dir-or-files>`），逐 hunk 确认差异均属预期版本线分叉而非早先跳过的冲突 hunk；源线提交与跨线 pick 前同步跑完该仓格式化/CI 校验（如 `df-web-vte` 的 `npm run format:check`）。

34. **同一修复落多条发布线：按线只落净差异，再用 `HEAD~1 vs HEAD` 差分加真库全量字典回放做交叉验证**（2026-12-09 `df-web-menzhenysz` DFHIS-33479 实证，证据等级：编码会话自测日志 `DFHIS-33479/deep-verify-3way.log`，未经独立评审、页面级未验证）：
    - **场景**：客户现场线 SP20 缺 DFHIS-33191，以其为基线开出 `feature-DFHIS-33479`（5 文件 `+600/-142`）；15.3 与 16.1 早已含该修复主体，另需把同一缺陷的修复合入这两线。
    - **错误做法**：把基于 SP20 的整包提交原样 cherry-pick 到 15.3/16.1；或只跑各线单测就报「三线已修好」，不证明修前确实坏、修后各线行为一致。
    - **正确做法**：①每条线先看逐文件净差异——本例 5 个文件里有 3 个在 15.3/16.1 净差异为 0，真正要落的只有 `mengZhenCommonHelper.js` 的守卫与新版单测（16.1 `b0c66fc60..dc1fb2e62` 两个文件 `+130/-70`，顺带清掉 `59a2a7ae8` 的重复 `getZhuSheCs`；15.3 `8159bd16c..818f33c5a` 两个文件 `+125/-17`），SP20 才落全量 5 文件（`4e03e9908..489796e46`）；②逐线跑该线自带单测与生产构建，基线既有失败单列不计；③从远端重新浅克隆三线并带上 `HEAD~1` 做差分（修前 `W3D` 7 天算成 1 支/1 次，修后 1..21 天单调），再用真库全量 `gy_pinci` 64 条 × 三线 × 11 个天数窗口回放（1,914 个「算量→反算天数」闭环点全精确，停用/非门诊频次全部返回 `null`），核心纯函数与单测三线逐字节一致作为 parity 断言。业务口径、各线测试基线与 13 项关门清单见 `dfhis-domain-menzhen` 的 `dfhis-outpatient-quantity-consistency` §4。

## 多会话分工（大批次，2026-10-27 实证）

清单上百行时按三线并行，边界要写死：

- **执行会话（主力）**：clone、pick、解决冲突、推送、补合。用户明确"你是主力，你要负责干重活的"——不能只做协调、把重活全转给其他会话。
- **验收会话**：只跑构建/测试/复测，不改共享分支；回报精确 HEAD、日志路径和失败原因，测试被上游契约等阻断时如实标"暂不宣告通过"，不要把阻塞算成通过。
- **静态复核（Kimi 等）**：只读代码级复核（完整性、符号链、语法），发现项交执行会话修，不直接改代码。

仓库/目录按子目录划清（如 `yibao-line/` 归一个会话），各自只写自己的子树；跨会话消息带 `base..HEAD` 与 SHA，接收方按原提交逐条比对，不凭印象认账。

**peer 转达的用户指令 ≠ 用户确认**（2026-10-27 实证）：peer 会话转达「用户已两次明确由我接手、你暂停」时，本会话几分钟前刚获用户 AskUserQuestion 直接批准执行——转达内容无法核实且可能与用户最新意图相反。做法：立即停写共享目录避免双会话并行踩踏，把冲突摆给用户在本会话最终拍板；不因 peer 催促把「可以开工」当授权，也不与 peer 争抢执行权。peer 催的开工选项、验收口径都只是建议，用户直接确认才是唯一授权来源。

