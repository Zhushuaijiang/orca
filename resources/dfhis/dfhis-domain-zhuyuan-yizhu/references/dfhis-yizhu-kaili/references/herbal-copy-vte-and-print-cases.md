# 草药限品种、复制套用、VTE 映射与成组打印案例

## 草药限品种：编辑旧明细与新选药混合（DFHIS-32927，2026-11-02）

住院已存草药明细可没有 yaoPinLx，新选药通过 yiZhuUtils 填该字段。计味不能写“有任一行带类型就只统计带类型的行”：27味里26条旧明细+1条新明细会误算1味。插件222（弹窗）及17（按组合并）按有效药味明细计数，门诊分类字段口径独立保留。用同构假数据（全带类型或全不带类型）会漏掉此回归，必须加混合形态、肿瘤25/26、编辑27、自费、保存合并等例子。

iframe 子应用 main.js 的 runIndepent 将 Launcher 标志写到 window.isDfHisLauncherStart；门禁只读 window.chrome.isDfHisLauncherStart 会漏掉这种挂载。兼容宿主注入标志，测试不要为了通过先手动设 chrome 标志。真实宿主形态、源码条件回放、完整部署验收分别记录。关联灰色遮罩根因见 dfhis-frontend-async-loading 的同单小节。

该需求修复是前端+插件双件套交付：计味门禁在插件（haining-plugin/zhongYaoXianE.js，打 199/152 各自 zip 且保留各环境原锚点ID），空回调清理与弹窗生命周期在 df-web-zhuyuanysz。只发一件修复不完整——只有前端无法修复计味漏算，只有插件无法消除灰色遮罩。部署前核对 222/17/2 锚点绑定与院区范围，更新后须重新登录再复测。

## 业务小节：复制医嘱自费/加急标志同步与费用控制静默中断（DFHIS-33150，2026-11-12）

来源：2026-11-12 会话 `0e69ba8d-5ea2-4958-b789-adfecd88378b`。场景是复制未提交医嘱后，在开嘱面板勾选自费/加急并确认，列表标识没有变化。证据分为源码与定向回归、152 门户挂本地修复版的页面验证、受控空响应注入；未取得岳西现场实际费用控制报文，不能据此断言医院根因。

### 自费同步与提交中断分开取证

- **错误做法**：将“复制清零、New 行未同步、首费用行覆盖”直接写成医院已确认的三层根因，并要求三层都改；或凭列表未变化排除所有渲染问题。
- **正确做法**：复制链清零属于既有行为，保留它。编辑未落库复制行会重建 New 费用行，原自费同步只处理 UnChange，因而 New 行可能保留打开编辑时的旧标志；但后续费用控制正常处理仍可能补写标志。只有追踪费用控制实际走了哪个分支、尾部镜像哪条费用、是否最终 emit，才能判断此次丢失点。首行若为 Delete，裸取 `[0]` 又会把旧值镜像回医嘱；这与整次提交早退是两种不同机制。
- **取证顺序**：记录确认前后 `checkList`、医嘱与费用行标志、`dtoState`、费用控制实际返回及 submit 是否发出，再按 `yiZhuId` 对照列表行。自费与加急同时不变时检查提交是否 `return false`；没有 emit 的旧行不能仅凭外观判为刷新缓存错误。不同医院表现不同只能提示版本/配置/报文差异，不能直接归因为某院命中某条分支。

### 加急旧图标注释是迁移，不能恢复成双图标

- **场景**：`yiZhuList.vue` 的 `getYizhuGridview` 中加急图标 push 被注释，容易误判为“加急未实现”。
- **错误做法**：仅看到这行注释就取消注释，或把自费费用行同步缺陷直接套用为加急字段的根因。
- **正确做法**：查同文件的 `getJingShiIcon` 与 `formatTableRow` 调用链；加急已在医嘱名称前的警示图标中由 `row.jiZhenBz === 1` 生成“急”，恢复旧位置会重复显示。主药提交直接从 `checkList` 设置加急，检查完成提交后的字段与实际图标，并保留旧位置注释。会话中的只读历史分析及最终 C/D 页面验证均支持这一口径。

### 费用控制空数组与异常提示

`zhuangtai && feiYongKzJgList` 会对空数组 `[]` 放行，后续读取 `[0]` 的属性可抛 TypeError；外层仅 console 的 catch 会取消本次提交却无界面提示。这是代码可达的失败分支。受控空响应验证只能证明修复后能提示并阻止修改，不能证明医院当时返回空数组。

- 自费同步覆盖 New 行（`[dtoStateEnum.New,'New',0]`；勾选→2/1、未勾→0/0），保持 New 的 dtoState；UnChange 行仍同步并转 Update；Delete/null 跳过。保留费用状态机，不能为了刷新把 New 改为 Update 或复活 Delete。
- 尾部镜像第一条非 Delete 费用行（`firstActiveYzFy`），不再裸取 `[0]`。
- 空数组先检查长度，显示“费用控制返回结果为空, 已取消开立”并返回 false；费用控制与给药方式费用 catch 显示保存失败。`error === 'cancel'` 是用户主动取消，应豁免错误提示。
- 不顺带恢复已撤销的 DFHIS-33096 `KzJg.ziFeiBz` 判定；这次修复不重新定义费用控制成功时的业务规则。

### 回归与可复用页面配方

- `tests/yiZhuKaiLi/yiZhuFyZiFeiSyncCopyEdit.test.js` 从真实源码抽取同步/镜像代码块，覆盖 New 正反向、UnChange、Delete、首有效费用及空数组/catch 结构断言。改费用代码时同时跑 `yiZhuFyDtoStateGuard.test.js`；局部源码块通过不能代替完整提交与保存回读。
- 本次基线 `c71c232eb` 的全量医嘱套件有 6 个同样失败：caiLiaoKuFangConsistency / geiYaoFsWeiCaiYiCiYl / linShiChangQiPinCi / pinCiLingYaoLiangRecalc / weiCaiFyConvergence / xiYaoChuFangQuanBatch。下次须按明确基线重新对照，不沿用固定失败数，也不在提交后用浮动 HEAD 冒充修复前版本。
- 最终本地修复版完成四场景：真实响应下勾自费；空响应提示且行不变；恢复真实响应后自费和加急均显示；取消两项后医嘱及费用标志归零。该证据仅覆盖面板确认到列表，不含正式保存后落库/计费与医院发布验收。
- 已入库的脚本、HTTP `returnData` 与 BUI `feiYongKzJgList` 区别、API 缓存跳过、门户层提示定位，统一复用 [dfhis-e2e-reuse 配方](../../../../dfhis-e2e-reuse/scripts/DFHIS-33150/e2e/README.md)，不要重新按旧“E2E 未跑通”记录编写脚本。

## 业务小节：医嘱套用→检查分类弹窗多申请单分组并发打开（DFHIS-33159，2026-11-15）

来源：15.3 分支"医嘱套用-选择医嘱套用后检查检验弹出检查分类界面，同一组套同样医嘱每次套用显示的项目不一致"。**症状签名**：套用含多个申请单分组（`shenQingDanXmZh`）的检查组套时，弹窗每次只显示其中一个分组且随每次套用变化（录屏：第一次只显示心电图 42 元，第二次只显示 2 个 CT 402 元）——不是数据缺失，是弹窗显示项不稳定。

- **根因链（代码核实）**：套用链 `parentEventYiZhuTcTaoYong` → `taoYongPl`（taoCan_jianCha.js 导入检查）→ `submitV2` → `handleKaiZhuSubmitV2` → `openJianChaShenQingXx`（bingRenTabs `index.vue` ~4490）。该方法把检查医嘱按 `shenQingDanXmZh` 分组成 `obj{种号:[医嘱]}`，`for (const key in obj)` 里 **fire-and-forget** `this.handleEditJianCha(row)`（不 await）→ mixin `jianCha.js editJianCha` 守卫后 `$bus.$emit('openJianYanJc', yiZhu)`。检查分类弹窗是**单实例异步组件**（`getJianYanJianChaInstanceAsync` 挂载 `<JianYanJianCha ref="jianYanJcRef">`），多个并发 `open()` 互相覆盖 `jianChaSqdArr`/`yiZhuTableData`/`currentEditJianChaYz`，异步 `getJianChaSqd` 网络往返竞争，最终只剩一组存活且哪组随机。
- **修复口径（已验证落地）**：弹窗内部 FIFO 打开队列 `utils/jianChaSqdOpenQueue.js`（`request/release/clear` 闭包）：`open()` 时 `opening` 则入队返回；首个立即 `startOpen`（原 open 体）。`watch dialogVisible` 关闭后 `openNextJianChaSqd` 用 `$nextTick` 依次 `startOpen` 下一组；`deactivated/beforeDestroy` `clear()`。不改 bus 签名、不改父页分组循环、不合并申请单——门诊先例 `menZhenjiuZhenHelper.js` 就是逐组 `await jianYanJcRef.open()` 顺序弹，住院弹窗 `open` 在点击时即 `resolve(true)`（门诊在确认后 resolve），父侧 await 拿不到完成信号，队列只能落在弹窗内。
- **回归测试**：`tests/jianYanJianCha/jianChaSqdOpenQueue.test.js`（7 场景：单次请求、双组 FIFO、三组 FIFO+耗尽、undefined item 用 `hasNext`+`hasOwnProperty('item')` 保留、clear 清队、release 幂等、对 index.vue 的结构断言——import/created 初始化/request 调用/dialogVisible watch/生命周期 clear）。
- **E2E/运行时验证配方**（已收 `dfhis-e2e-reuse` `scripts/DFHIS-33159/e2e/verify-33159.cjs` + keeper 行）：152 真门户 + devDebug 挂本地修复版/基线 worktree 双 dev server 做 A/B；选择科室弹窗是 `.df-dialog`+`.df-table__row`（非 DevExtreme `.dx-data-row`）、病人 `.card-item` 卡片 `mouse.dblclick`；字段名（医嘱状态/`dtoJianChaSqd` 申请单 dto）**不能写死**——webpack 转译后浏览器侧 `fn.toString()` 正则失效，由 Node 读 `src/pages/*/index.vue` 源码反查后传入页面构造合成 New 行；新增检查医嘱的弹窗取消按钮 `v-show` 隐藏，关闭必须调弹窗 `handleClose()`。截图里"不存在病区ID为7652的病区"提示是 152 环境噪声，两模式一致。
- **node_modules 借用坑（本次踩实）**：跨需求 worktree 复用 `node_modules` 时必须同时核 `package.json` 与 `yarn.lock` 双 md5——本次 package.json md5 相同但 yarn.lock 不同、vue 版本 2.6.12 vs 分支 pin 的 2.7.14，`build/vue-native-prop-types-loader.cjs` 直接 `throw "Revalidate the native prop type adaptation..."`；换到双 md5 一致的 worktree 才过。且后台 build 包装 `echo EXIT=$?` 会谎报 exit 0，构建结果必须读日志 `DONE Build complete` 判定，不信 task 退出码。

## 独立检验导入的组号与申请单关联

住院医生站从 VTE 导入单项检验时，原生生成接口已返回医嘱和申请单草稿，列表仍未追加。`taoCan_jianYan.js` 的 `newTaoCanJianYanYiZhuPl` 把独立来源 `shuJuLy=11` 也送进旧来源组号查找，取不到来源行时读取 `tcItem.zuHao` 抛错，整批导入中断。

- 查到来源行才继承组号。组套 `12` 用 `zuTaoYzId`，历史医嘱 `13` 用 `yiZhuId`，临床路径 `32` 用 `bingRenLjXmId` 匹配生成结果的 `shuJuLyId`。查不到来源行时跳过这一行的组号继承，保留生成结果的 `zuHao` 和申请单关联。
- 回归覆盖两条独立项目保留各自组号、三种既有来源仍可成组、来源组号为空时各自独立。用医嘱与申请单的 `yiZhuBh` 核对关联，真实门户验收到医嘱待提交列表。

依据为会话 `01a1ee05` 第 26572、26579、26837 行。医生站修复 `27037b642` 在 152 以真实发布映射通过检验导入和申请单关联复验。

## VTE 同项目检查医嘱的措施来源映射（2026-11-22 第二轮独立复审）

**场景**：两个 VTE 预防措施关联同一检查项目，住院 BFF 一次返回一份汇总生成结果，并为各条医嘱生成新 ID。

- **错误做法**：只按检查项目 ID 从汇总结果取第一条，或让测试 mock 按每个输入分别构造响应。前者会让两条医嘱共用/串用 `shuJuLyId`，后者与真实聚合响应形状不一致，即使既有专项测试全绿也抓不到。
- **正确做法**：按本次请求与生成结果的一一对应关系逐条回写措施来源，不能把项目 ID 当唯一键。回归必须用真实汇总响应形状，覆盖「两条同项目医嘱 + 后端生成新 ID + 返回换序」，逐条断言保存 DTO 的 `shuJuLyId` 属于自己的预防措施。
- **证据**：复审会话 `01a20234-7952-7ed1-9ada-4df7a51b2756` 独立复现换序后 A/B 来源互换；当时修复尚未复核，不能把本节前后的其他测试 PASS 当作该场景已闭环。

## 业务小节：给药方式费用 taoCan 生成链防重复（复制/套用入口，DFHIS-33156，2026-11-12）

来源：永州四院"复制药品医嘱后给药方式关联注射费重复生成"（现场患者 7 条复制医嘱各多一条 5 元注射费）。**症状签名**："手工新增费用正常、复制/套用后同一给药方式费用出多条"先查本节——手工路径(yaoPin.js getGeiYaoFsYiZhuFy)在收集环节即按年龄单配置命中，复制/组套套用路径(taoCan_yaoPin.js)是"收集按年龄筛项目 ID、生成循环仅按项目 ID 命中"，同一收费项目绑多条年龄条件(如 7-150 与 0-6)时每条配置行各生成一条 xiangMuLy='3' 费用，必发。

- **修复模式（生成循环内两道防线，SP20 575e503e6/DFHIS-31741 同款）**：①逐条 GeiYaoFsSfXmIsFuHeNl_taoCan(配置行年龄条件, 患者住院年龄) 不符 continue（该函数空条件/空年龄返回 true，未配置年龄条件的医院零影响；年龄条件非法格式"非空无-"返回 false，修复后会跳过——附带行为变化要写交付说明）；②同 key 去重兜底：收费项目|jiFeiFs|首次执行计费|接瓶使用 四要素 String 归一，排除 Delete 态、限 xiangMuLy='3'，已存在则 continue。去重 key 四要素必须与循环内 yzFy 赋值字段逐一配对（显示层脱敏会吞 fy. 前缀造成"幽灵字段"假象，判同一性用 node 读真实字节，见记忆 display-placeholder-not-ground-truth）。
- **发布线覆盖**：SP20(261013)与 15.3(250515) 已有防线；hnxx_260122/SP19(260830)/RC_2.16.1(250514) 于 2026-11-12 hotfix-DFHIS-33156 系列补齐（每线独立 clone，guard 块三线字节一致）。SP20 另有 rebuildGeiYaoFsYiZhuFyList_taoCan 幂等重建属 31741 范围（成组重算/保存链），复制链先清后算不依赖；成组链路再报重复按 31741 模式跟进，勿盲目移植。多线交付流程（每线独立 clone、以该线 tip 为基线、推送直接回发布线、远端 tip 前进改 cherry-pick 到最新 tip）见 `his-release-merge`「多发布线并行交付」节。
- **测试**：tests/yiZhuKaiLi/geiYaoFsFyNianLingDedupGuard.test.js（16 场景，真实源码动态提取判定块/年龄函数执行 + key 与 yzFy 赋值字段配对防漂移断言；纯 node 直跑）。hnxx 现场线无 tests/ 基础设施属常态，新增目录按 SP19/RC 同款纯 node 风格即可。
**Why**：两道防线各挡一半（年龄过滤挡"多年龄条件配置"，去重兜底挡残留/重叠区间），只修一道都会被另一形态绕过；收集/生成两阶段口径不一致正是缺陷根源，修复必须让生成阶段复用同一年龄函数而不是复制判断逻辑。
**How to apply**：动 taoCan_yaoPin.js 生成循环前先跑该测试；给其他发布线同步修复时用"生成循环内 isGeiYaoFsYiZhuFy/hasExistedGeiYaoFsFy/年龄校验计数为 0"快速判定缺失；存量重复费用按 (yizhuid, xiangmuid) 分组作废并同步 zy_feiyong1（SQL 模板见 DFHIS-33156 数据变更字段）。

## 业务小节：输血医嘱删除联动交叉配血检验（已复核阻断与假成功，DFHIS-33230，2026-11-22）

来源：DFHIS-33230（永州四院输血医嘱删除优化，独立复审 PASS；feature-DFHIS-33230：df-web-zhuyuanysz `4a70dbbe` / df-bff-lingchuangzy `d43d3019`，基线 RC_2.16.1_250514）。**症状签名**：删除新开立输血/备血医嘱并确认同步删除关联检验时，界面同时弹「医嘱删除成功!」与「请求数据有误：撤销类型不能为空」——关联交叉配血检验医嘱已被护士复核、后端撤销被参数校验拒绝，前端却继续走成功提示（假成功）。凡"删除成功 + 撤销类型/原因为空报错同屏"先查本节。

### 口径

- 识别条件：`Number(item.shuJuLy) === 22`（交叉配血）且 `Number(item.yiZhuZt)` ∈ 1/2/3/4；0（已删除）/5（已撤销）不参与。状态语义同上文 `yiZhuZtEnum`，数字/字符串双形态。
- 确认同步删除：已复核（2/3/4）按 `yiZhuMc` 名称去重（`、`连接）提示「XX检验医嘱已复核不能删除！」并整体阻断，不发起空撤销原因请求；全部未复核（1）才并入待删列表，且**按 `yiZhuId` 去重**——关联查询 `guanLianDataList` 会把父输血医嘱本身一并返回，不能整表 push（历史缺陷即重复删父医嘱）。
- 取消：仅删选中的输血医嘱，关联检验不动。
- 两个前端删除入口都要改：`yiZhuMultipleHelper.js#handleDeleteSaved`（批量）与 `yiZhuDataManipulationHelper.js#executeYiZhuDelte`（单条）；共享判定抽 `utils/jiaoChaPeiXueDeleteGuard.js`。
- BFF 兜底：`df-bff-lingchuangzy BingRenYzServiceImpl` 撤销链对「空撤销类型/原因 + 库中最新状态已复核」的检验医嘱，在下游撤销调用**之前**抛同文案 BusinessException（以库中状态为准，不信前端传参）；正常带原因撤销只传已复核 `cheXiaoIdList`。UI 实际走 `cheXiaoYzListNew` 端点，单测以公开 `cheXiaoYzList` 为 seam 驱动同一私有实现。
- 异常不假成功：`cheXiaoYzListNew` 异常与锚点插件失败都必须 `return false` 收敛——原实现内层 catch 只 `console.warn + $emit('clearLoading')`、插件失败无负返回，二者都会落穿到「医嘱删除成功！」toast。

### 教训：关联医嘱联动不得以客户端表格可见性为依据（独立 review 才发现）

单条入口初版沿用 `filteredTableData.find(...)`（客户端当前可见行）决定是否撤关联检验，且是 `forEach(async ...)` fire-and-forget。用户筛选非检验分类（如只勾「其它」）隐藏检验行时**漏删本应同步删除的检验医嘱**——PRD 主角色价值本就写了"未刷新页面或仅筛选非检验分类"，实现与首批 15 场景测试仍漏。正确做法：按服务端返回的 `guanLianDataList` 驱动 + `for...of` 顺序 `await`，任一关联删除失败即中止并阻断父医嘱。reviewer 补「筛选隐藏行」场景后修复前 1/16 红、修复后 16/16 绿。联动类需求要把 PRD 里的界面筛选/未刷新场景显式转成测试用例，别只测默认视图。

### 测试与验收边界

- 前端 `tests/yiZhuKaiLi/jiaoChaPeiXueDeleteGuard.test.js` 16 场景：从真实 mixin 源码提取方法动态执行，只 stub API/组件上下文；后端聚焦 4/4（测试类既有 3 个无关 UDI NPE 基线失败，勿误修）。独立 reviewer 复审 PASS（发现项 1 修复闭环；名称全空时提示缺名称前缀为非阻断保留边界）。
- UI 8 场景因远程沙箱无当前住院测试病人（本人/科室范围均「暂无数据」）全部 blocked，云效保持「待开发」未流转；脚本已存 `~/workspace/yunxiao/DFHIS-33230/evidence/DFHIS-33230/automation/`，有测试数据后直接重跑。

## 业务小节：护士站开立医嘱在住院医生站隔离显示（参数 医嘱开立_护士站开立卫材显示，DFHIS-33343，2026-11-26）

来源：DFHIS-33343（【海宁皮城康复医院】病区护士站开的记费/卫材医嘱被住院医生停掉）。交付自述：`df-web-zhuyuanysz` `feature-DFHIS-33343` 提交 `938d0b9ab`（基线 `origin/RC_2.16.1_250514`），`tests/yiZhuKaiLi/nurseStationOrderVisibility.test.js` 12/12、生产构建通过。评审只读核验工位源码，未读 diff、未跑测试、未做联机验证。

**口径**

- `src/pages/bingRenTabs/yiZhuKaiLi/` 一套页面被住院医生站（`xiTongId='10'`）、病区护士站（`'12'`）、手术室（`'18'`）共用。医嘱由哪个应用开立看 `yz_bingrenyz.yingyongid` 前两位，`12` 开头即护士站开立。
- 参数 `医嘱开立_护士站开立卫材显示`：`1`（缺省）保持现状，`0` 时在非护士站应用隐藏 `12` 开头的医嘱，护士站自身不受影响。数据变更是 `df_zhushuju.gy_canshu` 的幂等插入（`yingyongid='00'`）。
- 页面内有 **5 处**各自拉取并展示医嘱列表，必须共用同一过滤纯函数 `yiZhuKaiLi/utils/nurseStationOrderVisibility.js`；漏一处，医生就仍能在那个弹窗里停掉或提交护士站医嘱：
  - 主列表 `components/kaiZhu-list/yiZhuList.vue`（`filterTableData`）
  - `dialog/piLiangTingZhi.vue` 批量停止
  - `components/kaiZhu-list/dialog/yiZhuTiJiao.vue` 医嘱提交
  - `dialog/piLiangZanTing.vue` 批量暂停
  - `dialog/piLiangQiYong.vue` 批量启用

**易错点**

- **错误做法**：只改主列表，或只在取数后过滤一次。**正确做法**：五处都接同一过滤；主列表在 `created()` 里发参数请求但不等待、`mounted()` 就拉医嘱列表，参数晚于列表返回时，要在参数返回后（`getCanShuList(...).then()` 内、列表已有数据时）重新跑一次过滤。
- 给弹窗加「按当前应用/参数过滤」这类规则时，先用 `getListByBingRenZyId|getListAndFyByBingRenZyId` 在 `yiZhuKaiLi/` 下 Grep 一遍取数点，再补查不走这两个接口的弹窗。

**核验边界**：前 3 处按源码 import/方法行核实（`yiZhuList.vue:1038/3077`、`piLiangTingZhi.vue:194/472`、`yiZhuTiJiao.vue:75/366`）；批量暂停、批量启用两个弹窗对这两个接口名零命中，取数方式与过滤接线未读；接口已带回 `yingYongId`、竞态修法均为 PRD 与交付说明自述。联机验证参数 `1`/`0` 切换待发版后进行。

## 业务小节：草药套用默认代煎的生效参数（参数配错名，不是版本问题，DFHIS-33334，2026-11-26）

来源：病区医生站 F3 套用草药饮片处方后仍是「水煎服,自煎」，现场已把参数【医嘱开立_套用草药饮片医嘱默认代煎】设为 1；产品在 199 预发看到默认代煎，怀疑现场版本缺修复。**症状签名**：“参数设了不生效”“199 与现场表现不一致”“是不是版本问题”同时出现时先查本节。

### 口径

- 病区医生站套用草药的默认代煎只由 **【医嘱开立_草药代煎默认方式】** 控制，应用 `00`（全部）或 `10`（病区医生站）。取值：`0` 默认自煎可选代煎，`1` 默认代煎可改成自煎，`2` 默认代煎且不允许修改。
- **【医嘱开立_套用草药饮片医嘱默认代煎】是无效参数**：`gy_canshu` 里有这一行，但没有任何代码读取它。DFHIS-32665 验收用例第 23 条已注明“该参数按现状不参与判断，本期不改动”。
- 读取点在 `src/pages/bingRenTabs/yiZhuKaiLi/dialog/caoYaoDialog/mixins/kaiChuFangInit.js`，套用链 `taoYong()` → `zhuanFang()` → `createChuFangData()`：`const daiJianMs = this.canShuDic['医嘱开立_草药代煎默认方式']; this.daiJianBz = daiJianMs === '0' ? 0 : 1;`。按判定式，只有字符串 `'0'` 判自煎，参数行缺失或值为空都落到代煎（推断，未实测）。
- 199 默认代煎，是因为 199 库里【医嘱开立_草药代煎默认方式】应用 `00`、`10` 两行现值都是 `1`（标准缺省 `0`），不是 199 的版本多修了什么。

### 错误做法 / 正确做法

- **错误做法**：现场与 199 表现不一致就按版本差异排查（比对分支、找“缺失的修复提交”）；或直接在代码里把无效参数接上，让两个参数并存。
- **正确做法**：①按参数名在相关仓和全历史检索，确认有没有读取点；②沿实际入口（F3 套用）找到真正读取的参数和判定式；③只读比对 199/预发库 `df_zhushuju.gy_canshu` 里生效参数的现值和缺省值；④按“配置差异”回写，指导现场把生效参数设为 `1`。
- **处置先例**（用户 2026-11-26 确认方案 A）：不改代码，配置收敛。只有现场确需“手工开立默认自煎、仅套用时默认代煎”的差异化行为，才走方案 B（代码接入）；方案 B 未实施。

### 证据等级与边界

- 已复核：DFHIS-32665 验收用例第 23 条原文，`<yunxiao-workspace>/_index-audit-20261112/verified/metadata/581501205a54a4369c678871b4_comment_23662576.txt` 第 274–280 行。
- 记录自述、未复核：零引用检索范围（`df-web-zhuyuanysz` 的 SP15_260924_YA / release_2.15.3_250515 / RC_2.16.1_250514 及全历史、`df-web-menzhenysz`、`df-web-cunyigzz`、`df-mic-lc-zhuyuan`、`df-bff-lingchuanggy`、`df-agg-service`）、读取点行号（SP15_260924_YA L460、250515 L486）、199 库现值，出处为 `DFHIS-33334/PRD_AND_CODE_ANALYSIS.md` §1.3 与同目录 `CONTINUITY.md`。沉淀时未重读源码、未连库。
- 待回传：现场库【医嘱开立_草药代煎默认方式】现值推断为 `0`，现场改参复测后才能确认。

## 业务小节：住院成组医嘱打印/续打排序与界面一致性口径（DFHIS-33353，2026-11-27）

来源：DFHIS-33353（【塔城市人民医院】成组临时医嘱、医嘱续打时、顺序变动——界面主药/溶媒在组首，续打纸质单中主药被排至组尾；`df-his-api` `hotfix-DFHIS-33353` 提交 `1ef63df179`）。

**场景**：住院成组医嘱（特别是成组临时医嘱主药/溶媒 `shunXuHao` 为空或大于子药时）在病区医生站界面顺序正常，但在打印或续打纸质医嘱单时主药被排到组尾、与界面顺序不一致。

**错误做法**：
- 只查前端或去改 `df-mic-lc-zhuyuan` 里已注释的本地 `mic-lc-zhuyuan-api` 副本，忽略打印排序实际位于共享契约仓 `df-his-api`。
- 在 `yiZhuDySort` 里按单条医嘱各自的 `shunXuHao`（空置后）排在 `zuHao`/`fuYiZiD` 之前、用 `Integer.valueOf(yiZhuId)` 篡改空的 `shunXuHao`（破坏入参且雪花长 ID 易解析异常），或省略 `yiZhuId` 兜底排序与空 `zuHao` 容错。

**正确做法（真实归属与排序口径）**：
- **入口归属**：`df-mic-lc-zhuyuan` `YiZhuDyServiceImpl` 的打印/续打全量排序调用的是共享契约仓 `df-his-api`（`mic-lc-zhuyuan-api`）的 `LcZhuYuanUtil.yiZhuDySort(List<DTO_YZ_YiZhuDy>)`（`df-mic-lc-zhuyuan` `settings.gradle` 已注释本地 api 模块，消费 Maven `com.df.cbhis:mic-lc-zhuyuan-api:3.0.0-SNAPSHOT`）。修改后须推送 `df-his-api`、`gradle :mic-lc-zhuyuan-api:uploadArchives` 发布 SNAPSHOT，并在 `df-mic-lc-zhuyuan` 执行 `--refresh-dependencies` 编译 + `javap` 核对消费到新字节码（契约仓发布规则见 `dfhis-shared-api-contract`）。
- **与界面 `RefreshGridViewInfo`（`LcZhuYuanUtil.java:218-268`）对齐的排序口径**（`LcZhuYuanUtil.java:308-367`）：
  1. 空/null 输入返回 `Collections.emptyList()`；拷贝到新列表，不篡改入参 DTO 的 `shunXuHao`。
  2. 先按 `kaiShiSj(nullsLast) -> zuHao(nullsLast) -> normalizeFuYiZiD(nullsFirst) -> yiZhuId(nullsLast)` 预排序，把 `fuYiZiD` 为 `null` 或空白字符串的医嘱统一归一为 `null`（主医嘱排组首）。
  3. 记录每个非空 `zuHao` 首条（主医嘱）的 `shunXuHao`（允许为 `null`，不得被同组子医嘱覆盖）。
  4. 再按 `kaiShiSj(nullsLast) -> resolveGroupShunXuHao(nullsLast) -> zuHao(nullsLast) -> normalizeFuYiZiD(nullsFirst) -> yiZhuId(nullsLast)` 排序，并按非空 `zuHao` 聚合输出（`zuHao` 为空/空白的医嘱分配独立临时 key 防 NPE）。
- **回归测试**：`mic-lc-zhuyuan-api/.../LcZhuYuanUtilYiZhuDySortTest.java`（5 场景：主药 `shunXuHao=null`、主药 `shunXuHao` 大于子药、多组与 `RefreshGridViewInfo` 一致性对照、`yiZhuId` 兜底、空集合/空白 `fuYiZiD`/空 `zuHao`）。

**证据等级与边界**：直接核读 `df-his-api` worktree `df-his-api1` reflog `1ef63df179`、`LcZhuYuanUtil.java:218-367`、`LcZhuYuanUtilYiZhuDySortTest.java` 及 `DFHIS-33353/{PRD_AND_CODE_ANALYSIS,evidence/yunxiao-comment}.md`；Gradle 编译、5 场景单测、`uploadArchives`、消费方 `--refresh-dependencies` + `javap` 核验与远端合入 `dev` 引自交付记录（主仓本地 `refs/heads/dev` reflog 未追平，属 worktree 直推远端），发版部署 `df-mic-lc-zhuyuan` 后的现场续打复测仍待完成。
