# activePatient 竞态、私服解锁与整页空白排查

## activePatient 全局竞态与快照口径（DFHIS-32627，2026-09-28）

`activePatient` 是全局 Vuex（`store/modules/config.js`，`main.js` 切病人时 `config/SET_PATIENT` 整体替换），所有 keep-alive 病人页实例共享；路由 `:key="$route.fullPath"`（`components/base/bingRen.vue`）只隔离组件实例，**不隔离 activePatient**。任何长异步链（几十个 await）中途读 `this.activePatient` 都可能拿到切换后的新病人。

- 已知埋点与修复：DFHIS-30986 修了 `StepOfAddTableDataRow`；DFHIS-32627 修了处方/医嘱/费用生成主链——`captureMzPatientIdentity()` 入口快照，`generateXiChengCf` 首个 await 前拍快照并透传 `generateChuFang`/`generateYiZhu`（尾参缺省自快照），费用控制 `StepYzKlOfFeiYongKz`/`StepOfFeiYongKzBatch` 优先取医嘱自身身份字段。回归锚点 `tests/menZhenBl/mzPatientIdentitySnapshot.test.js`。
- 后端兜底：`df-bff-lingchuangmz MenZhenBIngLiServiceImpl.checkBeforSaveMenZhenBl` 校验处方头↔医嘱↔就诊三者 jiuZhenId 一致（"就诊ID不一致，不能保存，请刷新病人重试!"），看到该报错即走本口径排查前端竞态。
- 改门诊任何"await 之后读 activePatient 身份字段"的代码前先想切病人；新增长异步链必须入口快照。
- 实证补例（DFHIS-DFHIS-33084，2026-11-06，宁远人医）：①病历调阅 `openBingLiViewEvent` 旧版在 await 取住院号/aesEncode 后拼 iframe 参数，偶发串另一患者；②初始化窗口 `hasActiveBingRenId` 只判有无 ID、不判是否当前路由就诊，路由先到时用上一患者快照初始化病历页。两处修复（路由就诊 ID 身份工具 patientPageOwnership.js + 镜像对号等待 + 调阅快照边界校验，`feature-DFHIS-33084` commit 330a5b585）的完整口径见 `dfhis-cross-app-patient-context` DFHIS-DFHIS-33084 节，勿在此重复维护。
- 构建注意：本仓用 `yarn install --frozen-lockfile`（npm 会因 df-web-biaodanbjq 的 peer `@df_scope/df-bui@1.2.1062` 已从私有 registry 下架而 ETARGET）；**别把这条当死局——根 `package.json` 显式补私服最新版 df-bui 即可解锁（yarn 1 只告警），见下节「私服依赖断供解锁与收费数量修复残留」**；Node 22 下 ESLint 对 mengZhenCommonHelper.js 等巨型文件内部崩溃（template-curly-spacing），属基线环境问题，勿误判为改动引入。
- 构建副作用：`yarn build` 会改写 `public/config.json` 的 `date/branch/commit` 构建戳，构建后出现 `M public/config.json` 属预期，交付提交前须 `git checkout -- public/config.json` 还原（否则踩"不得为需求修改构建文件"红线）。同族副作用：corepack 会给 package.json 追加 `packageManager` 字段（DFHIS-32821 实证），同样要还原。
- RC 顶端锁文件死链（DFHIS-32862，2026-10-22 实证）：`origin/RC_2.16.1_250514` 顶端 678cab3a4 是 Revert DFHIS-32683，把 yarn.lock 还原回 `@df_scope/df-utils@0.8.47`，该 tarball 已从私服下架（Bearer 探测 404，现存最早 0.8.51）——任何人在该基线 `yarn install --frozen-lockfile` 必失败，非个人环境问题。可行的构建验证：复用 DFHIS-32821 worktree 的 node_modules（df-utils 0.8.56，私服现存）直接 `yarn build`（Node 18.20.8），不改锁文件并在交付中注明依赖替换口径；Node 22 直构同样可行（DFHIS-32980，2026-11-01 实证：df-utils 0.8.56-perf.8 的既有 node_modules，Node v22.23.3 `yarn build` 25.7s 成功，无需 legacy-provider）。
- jest 基线既有失败：RC_2.16.1_250514 上全量 jest 恒为 414/415，失败套件 `tests/unit/menZhenBl/initialRecordLoad.spec.js:110`（`expect(load).not.toHaveBeenCalled()`，缺 ref 分支），与业务改动无关；判定归属用 `git stash -u → 复跑该套件 → git stash pop` 基线对照，勿浪费时间修它（DFHIS-32664，2026-09-30 证实）。另有 `tests/menZhenBl/menZhenBlPermitButton.test.js` 在该基线 exit 1（"检查中"按钮 disabled 锚点漂移，2026-10-22 stash 对照证实既有）。纯 node 基线失败完整名单共 4 个：`editorLoaderGuard`、`menZhenBlPermitButton`、`stepOfKaiLiQxPd`、`yaoPinSelectionPerf`——在 pristine `313a0ccf1` 独立 worktree 同样失败（DFHIS-32880，2026-10-27 对照确认）；跑全量纯 node 时按此名单跳过，勿逐个当本次回归排查。**jest 失败名单随基线漂移（DFHIS-32902，2026-10-30 基线 63c7fb34b 实测）**：menZhenBl 目录全量 jest 已是 4 套件 63 例存量失败（`stepOfKaiLiQxPd`、`bingLiComReadiness`、`menZhenPinCi`、`initialRecordLoad`），不再是单一套件；判定法=在基线 commit 的 detached 临时 worktree 复跑全量，diff 失败集合逐行一致才算存量（worktree 复跑比 stash 更适合多文件改动场景）。名单以当次基线对照为准，勿沿用历史名单下结论。基线 worktree 无法重装依赖（锁文件死链，见上条），复跑须 `ln -sn "$PWD/node_modules" <worktree>/node_modules` 复用主仓 node_modules，再按失败套件名正则定向复跑（DFHIS-32980，2026-11-01 实证：基线 63c7fb34b 同样 4 套件 63 例，与 32902 结论一致）。

## 私服依赖断供解锁与收费数量修复残留（DFHIS-33059 评审，2026-11-12）

**一、df-bui 断供不是死局（用户纠正口径：「发现 bui 包拉取失败，使用最新的 bui 包即可」）**

- 场景：交付评论把 `yarn install` 失败写成「依赖解析阻断/未验证」并据此停工；实际是私服缺 `@df_scope/df-bui@1.2.1062`（`df-web-biaodanbjq@0.2.29` 的 exact peer），而私服仍有更新版本（当时 1.2.1068）。
- 错误做法：照抄「构建被依赖阻断」的结论停工、跳过单测与构建就宣称「已交付待验证」，或反复试装那个已下架的精确版本。
- 正确做法：先 `npm view @df_scope/df-bui versions` 查私服可用版本 → 根 `package.json` 显式加 `"@df_scope/df-bui": "<私服最新版>"` → `yarn install` 通过（yarn 1 对 peer 不匹配只告警不阻断，npm 才 ETARGET fail）；锁文件 +772 行是 df-bui 传递依赖合并去重，属预期；Node 22 直构通过，无需 openssl-legacy-provider。依赖升级与业务修复分两次提交更清楚（本次依赖升级 `592b39045`、业务修复 `b0744ca4c`）。完整配方见记忆 `dfweb-menzhenysz-dfbui-unblock-and-baseline-jest`。
- 基线 jest 归属对照的省事做法（依赖已就绪的主仓 worktree 内做，无需软链 node_modules）：`git stash push -u package.json yarn.lock -m 唯一tag` → detach 基线提交 → `npx jest <失败套件>` → 回分支 → `stash apply <sha>`（按 tag 找回被 drop 的 stash）。基线名单仍以当次对照为准（feature 分支基线 60cef36df 亦为 4 套件 63 例）。

**二、`resolveYiZhuQuantity` 修复后的残留覆盖路径（静态审计推断，未现场验证；四入口修法见后文 DFHIS-33076 节）**

- 组套套用（`menZhenjiuZhenHelper.js` 两处 switch）与历史导入（`cmpJianChaCz/cmpJianChaCz.vue` 的 `importLiShiCz`）在费用初始化前仍执行 `currentContext.<业务数量> = (currentContext.daYinJl)?.toDecimalScalePlaces(1,3)`——**用 daYinJl 覆盖写回业务数量**，打印剂量为空或 0 时会把四入口修复抵消回 1；常用医嘱导入 `buildMenZhenYiZhuGenerateReq` 仍用 `Number(item.daYinJl || 1)`。行号随线漂移，按函数名定位。
- 费用行兜底残留：`StepOfSetShouFeiXm`、`StepYzKlOfFeiYongKz`、`stepOfSetTaoCanXm4ZhenLiao`、`StepOfSetTaoCanXm`、`BllistDrawerMixins/model.js`、病人列表页 `mixins/model.js`、`cmpJianChaCz/mixinsEditTable.js` 的费用行数量仍有 `|| 1` 与「零值兜底成 1」。`yiZhuQuantity.spec.js` 只覆盖纯函数——「业务数量为 0 不回退为 1」这条用例**不代表费用行的 0 不会被兜底成 1**。
- 未解矛盾（须现场报文取证）：`StepOfGenerateShouFei` 对 `dtoYiZhu.daYinJl <= 0` 直接 `continue` 跳过收费，保存校验也要求 daYinJl > 0 且与 regYaoPinSl 一致——与「打印剂量为空导致数量被兜底成 1」的根因说法冲突，须判清现场 daYinJl 是真为空还是 0。

**三、评审「改到点了」的读法（工具单测通过 ≠ 闭环）**

- 必须串读四段：医嘱行数量 → 费用行数量（`StepOfSetShouFeiXm` 等初始化）→ 收费报文（`StepOfGenerateShouFei` 取费用行数量）→ 界面 tooltip / 收费业务查询显示的数量。任一段断开就写「主链路改到点、未闭环」，并把组套套用 / 历史导入 / 常用医嘱导入（打印剂量为空或 0）、数量 0 与负数退费列入测试侧清单。
- 证据分级：静态审计=推断/未验证；纯函数单测只证明工具本身；真实收费与收费查询回读=已证实。
- 组件库升级（df-bui 1.2.1062 → 1.2.1068）属基线变更，检查治疗与表单设计器基础交互须一并回归，并写入交接评论。

## DFHIS-32282 已修复的串行链（勿再报同一问题）

- `mzBingRenLb/index.vue` getBingLiMb：中/西医模板正文已 Promise.all 并行。
- `mzBingRenLb/mixins/model.js` setZhenJianBool：角色用户查询已 Promise.all（原 N+1 串行）。
- `menZhenBl/mixins/menZhenInit.js` initDict：已 `[canShuInit→getInitData] ∥ ziDianInit ∥ initZhiGongQx ∥ getDaiMaLbList`；**getInitData 依赖 canShuInit 写入的 shouFeiXmIdList 计算属性（费用类别参数），不可全并行**。
- `menZhenBl/index.vue` created：参数/字典/归档状态已 Promise.all；getPeiZhiData 提前。
- `df-web-main/src/apis/bingRen.js` getBasicsBingRenXx：主接口返回后慢特病/身份/担保三段已 Promise.all（各自 try/catch、写不同字段）。

## 归档遮罩会拦住病历右键（DFHIS-32408）

`menZhenBl/index.vue` 在 `curGuiDangBz === 10 || 20` 时渲染 `.men-zhen-bl-model`（`position:absolute; z-index:999`）盖住整页。只改 `bingLiCom.setRightMenuDisable` 让「查看痕迹」不 disabled 不够：右键打在遮罩上，编辑器 `contextMenuShowing` 收不到。正确做法：遮罩左键继续拦截（防归档后改诊断/处方），右键 mousedown 临时 `pointer-events:none` 把真实 contextmenu 交给编辑器。工具函数 `src/pages/menZhenBl/utils/archiveOverlayContextMenu.js`。

## 双击已就诊病人病历空白，要点接诊才出内容

症状：病人列表双击打开后顶部是「病历预览模式，请点击接诊按钮进行编辑！」，正文、病历模板（无数据）、合计金额都是空的；点底部「接诊」后才出现。截图环境 `release_2.15.3_250515`。

已就诊（`jiuZhenZt` 不是未看诊）双击只 `openPatientTab`，病历页 `SetJieZhenData` → `btnJieZhen()`（不传 true）走预览分支。两条坑：

- 预览分支必须 `await this.refreshNow()`，不能 `await this.refresh()`。`refresh` 是 lodash debounce，包装器立刻返回，本次就诊数据还没绑上。过期、无接诊权限的提前返回同样要等 `refreshNow`。归档且参数【门诊病历_归档提交后是否限制操作】=1 时，数据落地后 `btnData.jiezhen` 置 true（藏接诊按钮），否则保持 false（继续预览）。
- `bingLiCom.getTemplateData` 在编辑器未创建时不能直接 return。要记下 `_pendingTemplateBinding`，`initEditor` 创建/复用成功后 `flushPendingTemplateBinding`。否则预览绑定先到、控件后到，正文被丢掉，只有之后再点接诊才会重绑。
- 模板列表依赖参数【门诊病历_病历模版选择功能】。`bindBingLiDataSource` 若早于 `cmpBingLi.getCanShu`，会把列表写成空；参数返回后若已有 `dtoJiuZhenXx.jiuZhenId` 且列表仍空，要再拉一次。

回归：`tests/unit/menZhenBl/receptionPreviewReady.spec.js`、`tests/unit/menZhenBl/bingLiComReadiness.spec.js`。

SP20 上还有第四个原因：进入时就诊 DTO 未就绪（只等到 `bingRenId`）＋初始化链先重置后静默，表现为「整页空（含诊断/处方表格）、点接诊立刻恢复」，见下节「点『接诊』立刻恢复」。别把本节三条当穷尽。

## 整页空白：病历 + 诊断 + 处方表格同时空（2026-11-17 SP20 现场只读排查）

症状：病人列表和外层壳正常，病历正文空白、诊断网格「无数据」、处方/检查治疗表格也不出；控制台同时有 `Cannot read properties of null (reading 'xiTongSj')` 和 `df.richedit.min.js` 链上的 `MutationObserver.observe` 非 Node 报错。

**归因顺序（错误做法：只盯编辑器，或只盯某一个异常）**

1. **先查共享初始化链，不要先盯编辑器。** 病历、诊断、处方都来自同一个共享病历对象：`menZhenjiuZhenHelper.js` 的 `jieZhenPath` 在请求前（SP20 约 1132 行）先把共享对象重置成「就诊 null + 各数组空」，约 1220 行才把响应整体写回，1239 行才并行绑病历/体征/诊断，1252 行 `triggerLazyLoad` 才挂表格。写回前中断、或 1239 任一绑定失败，都会停在「外壳在、整页空」。内层 `catch`（约 1294）只 `resLoading?.close()`，不记录也不抛出 → 界面表现为「已加载完但全空」。行号随分支漂移，复用前按机制对当前 HEAD 核实。
2. **`xiTongSj` 是体征绑定空指针，不等于根因。** `cmpTiZhen.vue` 的 `bindTiZhenDataSource` 把 async 回调塞进 `$nextTick` 且**不 return**，异常只以 unhandled rejection 出现，父级 `Promise.all` 照常 resolve → 它不能解释同批诊断/处方网格为空，也不能当「阻断其它绑定」的证据。`mergeTiZhenWithPingGu` 把 `null` 归一成 `{}`（truthy），使空值保护失效；真正炸点是内层就诊为 `null` 时的 `xiTongSj`（若外层对象本身为 null，报错属性会是内层键名，可据此分流）。
3. **诊断网格另有「先清后建」路径**：`cmpZhenDuanNew.vue` 的 `bindZdDataSource` 空数据分支先 `splice` 清空 `tableData` 再 `addTableDataRow()`；后者在 `activePatient` 内层就诊快照缺失时读 `bingRenId` 抛错 → 旧行已清、新行没建成。报错属性是 `bingRenId`，与 `xiTongSj` 是不同空对象，不能混为一谈。
4. **`MutationObserver` 不在本仓源码里**（`git grep` 无字面量），来自宿主注入（桌面客户端/扩展）。编辑器在 observe 报错后仍打印 `initEditor`/`created.ready`，说明创建没被它中断。不要为此改 `df.richedit.min.js` 全局吞异常，先在现场抓 observe 实参与完整栈。

**证据边界**：截图只能证「视图空」，不能证「患者数据丢失」；两个异常不能因为同时出现就合并成单一根因。现场客户端壳日志怎么读（目录、GB18030、先还原时间线）见 `dfhis-company-environment`「现场客户端壳日志取证」。

### 点「接诊」立刻恢复：进入时就诊 DTO 未就绪（2026-11-17 SP20 现场补充）

**判据**：整页空（病历正文 + 诊断两表「无数据」+ 处方/检查治疗不展开），底部「接诊」一点就全部出现 → 自动打开链在患者就诊上下文未就绪时启动，失败被静默吞掉且不自愈。不是编辑器问题，也不一定是接口故障；只有编辑器区空、诊断/处方正常才转 `dfhis-richedit-qiankun-sandbox`。

**两条链的差别（SP20 @ 9a732e96a，行号随发版线漂移，按机制核实）**：

- 自动链：`initializeRecordView`（`menZhenInit.js` 约 157）只等 `_initializationReadyPromise` + 首屏 ref；`initDictWhenPatientReady`（约 185-223）只等 `bingRenXx.bingRenId`——基本信息到、`dtoJiuZhenXx` 未到也放行，且不重新快照；`initJiuZhenBl`（约 412）普通分支直接取**全局** `activePatientData.dtoJiuZhenXx.jiuZhenId`（无判空、无路由归属校验）；`SetJieZhenData`（约 509）丢掉入参、实际调无参 `btnJieZhen()`。
- 手动接诊：`index.vue` 约 337 按钮 → `btnJieZhen(true)`，先 `getJiuZhenXxByJiuZhenId(...)` 重取就诊 DTO、合并写回本页快照并 `emit('updatePatientInfo')`（约 2343-2350），之后才走解锁/加锁与 `jieZhenPath`（约 2472/2559）。上下文一定完整，所以一次就好——这是「接诊能修好」的机制，不要当巧合。

**为什么整页空且不自愈**：`jieZhenPath` 入口先把共享对象换成空壳（就诊 null、各数组 []，约 1132-1173），取数成功才整体写回（约 1220），再并行 4 项 `bind*DataSource`（约 1239-1244）并 `triggerLazyLoad()`（约 1252）。写回前失败 → 停在空壳；任一绑定失败 → 表格不挂载。`refreshNow`（`menZhenInit.js` 约 377-383）与内层 catch（约 1294）都只 `close()` 遮罩，不记日志、不重抛、不重试；`activated()`（`index.vue` 约 929）不重跑初始化，watch 只回填快照不触发重载 → 只有人工点接诊能再进一次。

**现场佐证**：「病历预览模式」横幅条件是 `!btnData.jiezhen`（`index.vue` 约 41），横幅还在=接诊流程没走完，不是数据状态；诊断两表「无数据」+ 处方/检查治疗不展开 = `triggerLazyLoad()` 未执行，不是各表格各自加载失败。

**分流补充**：真正销毁时 `index.vue` 约 996 把整个共享对象置 null；运行中 reset 只让就诊字段为 null、对象本身还在——用这一点区分「死实例」与「初始化中断」。

**壳侧触发链（df-web-main SP20，2026-11-17 只读核实，可达性≠本次根因）**：关闭**非当前**患者页签时，壳会先把当前患者导航到首页、再 `nextTick` 跳回原路径（`portal/header/tabs/index.vue` 约 202），而患者头由 `activeTab.tabType` 决定、不会消失（`portal/view/index.vue` 约 43）——**「患者头还在」不能排除病历页刚经历切出/重新激活**，关闭别的患者页签后整页空优先对照这条重入链。另两条同族异步索引缺陷：`tab.js` `switchPatientTab` 在 `await createBingRenStore` 前捕获 `activeTabIndex`，await 后仍按旧索引取 `activeTab` 并 `REPLACE_TAB`（约 563/618/664/687；`settled` 只防同一操作重复结算，不防不同操作互相覆盖）；手动关闭 `next` 闭包沿用关闭时的 `index/active` 快照（`tabs/index.vue` 约 97），异步确认期间列表变化会删错页签，`onDelTab` 查不到时 `splice(-1,1)` 会删最后一个（`tab.js` 约 254，未证实现场触发）。

**错误做法**：把「整页空」当编辑器问题；把「患者头还在 / 组件实例还在」当就诊上下文完整；把控制台里同时出现的某个异常直接当根因（见上节四条分流）。

**修复状态（2026-11-17 分支 `fix/sp20-record-context-ready`，提交 `160b456b2`；用户要求并入 15.3 / 16.1 / SP20 三线，未现场验收）**：原四条方向已实现为「页归属冻结键 + 请求代际 + 先取数后替换」，机制、残余风险与回归锚点见下节「修复落地」。DFHIS-33084 的 `hasActiveBingRenId` 与本条的就诊 DTO 就绪门已合并进同一函数：既判「镜像对不对号」，也判「就诊 DTO 是否到位」。

**探针保真**：用真实方法 + 替身注入失败时，先读真实被调方的错误语义——`getYiShengZhenChaFei` 等真实方法内部 `catch(e){ resolve([]) }`，向它注入 rejection 不代表真实失败路径；本轮首版探针因此高估了「诊查费失败」可达性，改为就诊接口失败、驱动真实 `refreshNow` 后才成立。合成替身结果不得写成现场根因。

### 修复落地：页归属冻结键 + 请求代际 + 先取数后替换（2026-11-17，分支 fix/sp20-record-context-ready）

**状态**：已在 SP20 @ 9a732e96a 基线上改完并补单测；独立审查确认 3 条残余缺陷后进入第二轮，已提交 `160b456b2`；用户随后要求并入 15.3 / 16.1 / SP20 三线，**未现场验收**。残余清单仍按待办处理，别当穷尽。

**核心不变量**：keep-alive 缓存的患者页只认「自己容器键」对应的那次就诊，不认全局路由和全局镜像的当前值。落地件：

- 新增 `src/utils/patientPageOwnership.js`：`getPatientPageVisitId(vm)` 沿 `$parent` 找 `BingRen` 组件的 `currentBingRenKey`（`mz_<visitId>`）——**不是** `vm.$route.params.bingRenKey`（缓存页的 route 可能已指向别的患者）；`ownsPatientVisit(patient, visitId)` 同时校验 `bingRenXx.bingRenId`、`dtoZjJiuZhenXx` 与 `visit.bingRenId` 一致性，缺一即 false。
- `menZhenPatientInit.js`：`created` 冻结 `_patientPageVisitId`；`activePatientData` watcher 只接受本页就诊的镜像，首次就绪整份快照，已建快照只回填缺失的 `dtoZjJiuZhenXx`（保留本地编辑）；镜像属于别的页签时 created 先给 `{bingRenXx:{}}` 壳，等本页镜像到达再补。
- `menZhenInit.js`：`hasActiveBingRenId` 在 DFHIS-33084 判据上并入路由对号（`bingRenKey === 'mz_' + _patientPageVisitId`）与 `ownsPatientVisit`；`waitForActiveBingRenId(timeoutMs)` 用 watch + 定时 + destroy 三路收敛（传 `null`=一直等但销毁即退出）；`ensureRecordInitialization`/`loadInitialRecordView` 收敛为单入口；`activated` 仅在 `_recordLoadCompleteVisitId` 与当前就诊不一致时重跑。`index.vue` created 用 `while (!hasActiveBingRenId())` + `waitForActiveBingRenId(null)` 做进入就绪门（约 867）。
- `menZhenjiuZhenHelper.js` 的 `jieZhenPath` 反转成**先取数、校验、再替换**：请求代际 `_recordLoadRequest` + `isCurrent()`（销毁/失活/代际不符即 false）+ `assertCurrent()`；响应内就诊为 null 或与当前就诊不符 → 抛「病历返回数据不完整或与当前就诊不一致，请重试」，不再整体写回空壳（约 1143-1159）。`_recordLoadCompleteVisitId` 只在 4 个 bind 全部成功后写入（约 1304），失败路径清空（约 1200）。
- `cmpTiZhen.vue` 的 `bindTiZhenDataSource(jiuZhenTzXx, isFromMaoDian, record = this.curJiuZhenBl)`：显式接收本次病历对象（不再让回调读可能已被换掉的组件状态），回调保持 async 并由父级 await，上下文失效返回 `false` 哨兵；调用方 `res[1] === false` 抛「体征绑定上下文已失效，请重试」——空指针不再只以 unhandled rejection 出现。
- `index.vue` 自动预览与手动接诊共用一个在途入口 `_jieZhenPending`（约 2304）：同类型重复点击复用任务；手动接诊排在在途预览之后而不是被吞；预览失败后的只读回退也算在途任务。

**三线合并（15.3 / 16.1 / SP20，2026-11-17）**：16.1 线已有同职责工具 `src/pages/menZhenBl/utils/patientPageOwnership.js`（DFHIS-33084，导出 `getPatientPageVisitId` / `isCurrentPatientPage`），本修复新增的是 `src/utils/patientPageOwnership.js`（导出 `getPatientPageVisitId` / `ownsPatientVisit`）。合并前先比对目标线现有实现，导入用别名，不要整份覆盖或再添一份同名工具；回归断言写成 `get(?:Patient|Record)?PageVisitId` 兼容两条命名。跨线比对与合并用独立工作区（`~/orca/workspaces/his-release-merge/sp20-record-context-20261117`：baseline-15.3 / baseline-16.1 / baseline-SP20 + 合并副本），不在原仓直接切分支。

**独立审查已确认的残余（第二轮目标，别当已修）**：①套用历史病历（taoYong）路径不写 `_recordLoadCompleteVisitId` → 切页签回来会重载并覆盖未保存的套用内容；②记录已被替换后某个 bind 失败 → 新旧混合态，`activated` 守卫只比完成标记，不会恢复；③`{bingRenXx:{}}` 壳不会重跑 `cmpTiZhen` 的 created/mounted 一次性初始化——年龄初始化拿不到数据，`$bus.$on('bindTiZhenDataSource' + this.activePatient.dtoZjJiuZhenXx?.jiuZhenId, ...)`（约 497）会用 `undefined` 拼 key 订阅；④子组件内模板/编辑器的异步写入仍无代际守卫（存量竞态，本次未引入也未修）。

**回归锚点**：`tests/unit/menZhenBl/patientPageOwnership.spec.js`、`recordLoadSafety.spec.js`（代际竞态/空响应拒绝/bind false 哨兵，用 `tests/support/sourceMethodTestUtil.js` 抽真实方法体）、`recordTemplatePromise.spec.js`、`refreshOwnership.spec.js`、`menZhenBlInitPatientGuard.spec.js`、`initialRecordLoad.spec.js`、`receptionLoadRejection.spec.js`、`receptionPreviewReady.spec.js`。SP20 干净基线自带 3 个失败：`bingLiComReadiness.spec.js` 报 `mountMenZhenBingLiToolbar is not a function`——归因前先用 `git archive HEAD` 建基线跑同一 spec；`mengZhenCommonHelper.js` 在 Node 22 下 ESLint 内部崩溃同样是存量。

**错误做法**：把「单测全绿 + 自审 diff」当「不要遗漏」的证明——首版修复报告后独立审查仍确认 3 条残余。涉及共享初始化链的修复，审查要按三类反例逐条打：哪条路径不写完成标记、哪个 bind 失败后状态不可恢复、哪个一次性初始化不会重跑。

### 三线首屏绑定契约差异与跨线落点（15.3 / 16.1 / SP20，2026-11-17 跨线合并实证）

三条发版线**同名方法语义不同**，把 SP20 的实现整段搬到 16.1 / 15.3 会改坏目标线；冲突解法必须按目标线真实契约重写，不能「取 ours」了事。

- **目标线与基线**：15.3 = `release_2.15.3_250515`（@4653364bd）、16.1 = `RC_2.16.1_250514`（@cf7a02827）、SP20 = `release_2.15.3_SP20_261013`（@b74a9610b）。跨线比对与合并在独立工作区做（`~/orca/workspaces/his-release-merge/sp20-record-context-20261117`：baseline-15.3 / baseline-16.1 / baseline-SP20 + 合并副本），不在原仓切分支。
- **首屏绑定结构（`jieZhenPath`）**：
  - SP20 / 15.3 走**懒绑**：`pendingChuFangBind` / `pendingJianChaCzBind` 记待绑任务，`triggerLazyLoad()` 才挂表格；`taoYongPath` 前要 `await this.ensureSectionReady('jianChaCz')` / `await this.ensureSectionReady('chuFang')` 等延迟挂载区域真的挂上再绑，否则 `bindJianChaCzDataSource` 拿到 undefined。
  - 16.1 走**并行两段**：`coreBindPromise = Promise.all([bindBingLiDataSource, bindTiZhenDataSource, bindZdDataSource(西医), bindZdDataSource(中医)])`、`tableBindPromise = Promise.all([bindChuFangDataSource, bindJianChaCzDataSource])`；`await coreBindPromise` 后即关全屏遮罩，表格区各用局部 loading。把 16.1 的并行绑搬进 SP20 会绕过 `triggerLazyLoad()`，处方/检查治疗不再挂载；把 SP20 的懒绑搬进 16.1 同理失效。
  - 16.1 **并行两段的未观察拒绝**（2026-11-17 合并实证）：`tableBindPromise` 可能在 `await coreBindPromise` 之前就 reject；若一直等到核心成功后才 `await`，这段拒绝在此期间处于「未观察」状态，Node 22 会把 unhandled rejection 升级为进程级崩溃（jest 直接无 JSON 输出、整套用例无声失败）。修法：并行处立即 `tableBindPromise.catch(() => {})` 标记为已观察，**同时保留原 Promise** 供后续 `await` 继续把原错误传播给调用方；回归用独立子进程监听 `unhandledRejection` 断言为空，不能只在同一个 jest 进程里断言。
  - 16.1 首屏 ref 门：`curJianChaCzRef`（检查治疗）**无条件**必需，`curChuangRef`（成药/草药处方组件）只在 `chuFangKlMs` 为 1/2 时存在（`cmpChufang` / `cmpChuFangNew` 二选一）；跨线写首屏绑定单测时按此口径注入 refs，缺 ref 会同步抛错，同样会被 Node 22 升级成打断 worker 的 unhandled rejection。
  - 16.1 独有标志：`cmpBingLi.vue` 的 `updateMoBan` 用 `this.pendingMoBanChangeSync = true` + `$nextTick` 内 `this.$refs.bingLiCom.bindBingLiData(...)` 表示模板变更在途（SP20 无此标志）。冲突解法要保留目标线语义，否则破坏 16.1 的模板变更同步。
- **体征模板取数路径（同名方法、不同实现）**：15.3（DFHIS-32905）的 `cmpTiZhen.setBingLiMbDataSource` 用 `resolveTiZhenTemplateParams({就诊, currentKeShi})` + `bingLiComCache.getBingLiMb`，params 为空则 warn「就诊数据未就绪，跳过体征模板解析」并 return，try/catch 吞错；SP20 仍是 mixin `this.getBingLiMb()` 并把错误向上抛。**冲突取目标线较新的实现**（15.3/16.1 保 DFHIS-32905 版），不要用源线旧实现覆盖。
- **Promise 反模式**：`new Promise(async executor => { … })` 会把 executor 内的 rejection 吞成**永久 pending**（`mengZhenCommonHelper.js` 的 `getBingLiMb` 曾如此，取模板永不 settle，上层 await 死等）。改成直接 async 函数、失败 reject。
- **错误做法**：把源线 `jieZhenPath` / `setBingLiMbDataSource` 整段贴进目标线，冲突块一律按 ours 取。**正确做法**：冲突处先 `git show origin/<目标线>:<文件>` 读目标线当前实现，逐块按目标线契约重写，再按 `his-release-merge` §5.7 做新增行命中核对、§5.10 做「目标线基线 vs 合并分支」逐用例 diff。

