# 药房对应默认药房唯一性与医生站组套/复制缺药房提示（DFHIS-33471）

> **状态（2026-12-08 后续评审时）**：候选阶段，**未推送、页面未验**；全仓业务终审已开始（`zy-util` 候选终审出 3 处缺陷，微修段 `zy-util-patch` 已出件）。已出件 13 份：`zhushujugl` 首件与二次件、`jichufw`、`zy-util` 首件与二次件、`zy-util-patch`、`zy-tc-main`、`zy-taocan-putong`、`zy-tc-cy-patch`、`zy-copy-kai`、`zy-copy-idx`、`zy-copy-yp-a`、`zy-copy-yp-b`。
> - `zhushujugl` 段已出件：仓 `df-web-zhushujugl`，基线 `a566b28a…`，候选 `19fe13cb…`，单测 exit 0，R1/R2 `pass`。
> - `jichufw` 段已出件（R1 `fix` 补后 R1/R2 `pass`）；新增 `zy-util` 段已二次出件（候选经全仓终审出 3 处缺陷，微修段 `zy-util-patch` 评审 `pass`、未出件）；`zy-tc-main` 段已出件；`zhushujugl` 段首件之后另有四轮评审 `fix`（四轮 `fix` 补后已重新出件，二次件候选 `e36e1809…`，R1/R2 `pass`）；`zy-taocan-putong` 段已出件（候选 `b7e5be8f…`）；`zy-tc-cy` 经补丁段 `zy-tc-cy-patch` 出件（R1 `fix` 补后 `pass`），新拆的 `zy-copy-kai`／`zy-copy-idx` 已出件；`zy-copy-yp` 拆成 `zy-copy-yp-a`（已出件，R1 `fix` 补后 `pass`）与 `zy-copy-yp-b`（已出件，R1／R2 `pass`）；`zhuyuanysz`、`zhuyuanysz-taocan` 仍在途、无出件，`zy-taocan-caoyao` 只有一条无结论的 glm-5.4 派发记录。详见第 6 节。
> - 标「合同取证」的内容来自工单 `PRD_AND_CODE_ANALYSIS.md` / `CONTINUITY.md`，**未回源核对源码**；标「评审回执」的内容读自 `his-deliver` 的 `result.json` / `delivery.json`。

## 1. 场景

- 来源：DFHIS-33471（商丘市立，`云HIS项目` / 病区医生站）。
- 现象：主数据应用管理「药房对应」可以保存出「没有默认药房」或「多条默认」的分组；病区医生站打开医嘱组套、选药、复制医嘱时因此弹出 `[kuCunYyId] 不可为空`、页面空白、或被静默选成第一间药房。
- 涉及仓：`df-web-zhushujugl`（药房对应三入口）、`df-mic-jichufw`（`saveDuiYingKsBqYf`）、`df-web-zhuyuanysz`（组套弹窗、独立套餐页、医嘱复制）。

## 2. 业务口径（合同取证）

- **分组键**：(应用 `yingYongId1`, 科室/病区 `keShiBqId`, `keShiBqBz`, 门诊/急诊/住院标志, 药品类型, 对应类型)。门诊＝0、住院＝1、急诊＝3。
- **保存规则**：按增量列表与库中存量合并后，每个受影响且仍有剩余行的分组**必须恰有 1 条** `moRenBz=1`；0 条或多条抛 `BusinessException` 且不落库。
- **放行边界**：删空整组或整科室允许保存；本次**未触碰**的其他科室/分组历史脏数据不阻塞保存。
- **前端三个入口都要校验**，发请求前拦截：`yaoFangDy.vue`（`pageModel=1`）、`yingYongXx.vue`（`pageModel!==1` 的 `yfdyTable`）、`setYingYong.vue`（`yfdyTable`）。提示要点名中文科室、门诊/住院/急诊、药品类型、对应类型。
- **医生站消费侧**：无对应药房 / 已配置但未设默认 / 已设默认（或有手选、既有药房）三种情况分别处理。前两种在**发请求前**提示并引导到「主数据管理 → 应用管理 → 药房对应」，不发空 `kuCunYyId`，不静默选非默认药房；颗粒剂独立判定；一律按科室优先配置取药房（传 `keShiId`）。成组复制时任一条缺药房则**整组**不进待提交列表，同批其他有效组照常复制。
- **不改的范围**（已排除）：`GY_KESHIBQYFYYDY` 与 `DTO_GY_DangQianYyDyYf` 字段已齐，不动 `df-his-api`、无 SQL；不动「应用对应」（`GY_YINGYONGDY` / `saveYingYongDyXx`），该页签同时承载手术/皮试/分诊/收费/排班等非药品对应，允许为空。

## 3. 基线缺陷点（合同取证，修复前红测已复现其中 4 项）

- **后端**：`YingYongKsBqYdDyServiceImpl.saveDuiYingKsBqYf` 对 `moRenBz` 零校验。
- **`df-web-zhushujugl`**：`yaoFangDy.vue` 的 `validateTable` 只检当前科室，且 `saveData` 在提交前就 `delete item.oriData`（校验失败后行无法原样重提）；另两个入口无校验。
- **`df-web-zhuyuanysz`**：
  - `yiZhuTaoCanMain.vue` 的 `created()` 先 `handleEventYiZhuTcRefresh` 后 `getYkfData`，首开自动加载组套时药房对应数据未就绪。
  - `yiZhuTaoCanMxCaoYao.vue` 的 `bindYiZhuTcMxData` 在 `initYaoFangList` 之前，对空的默认草药房直接调 `getYaoPinSxXxbyJiaGeId(null, …)`；`getYingYongDyXx` 调 `getFaYaoShouFeiXx` 未传 `keShiId`；`initYaoFangList` 无默认时强选 `selectYaoFangList[0]`。
  - `yiZhuTaoCanMxPuTong.vue` 硬编码取默认西药房且不判空。
  - `caoYaoDialog` 的 `zhuanFang` 对空药房列表直接 `.includes` 抛错。
  - `taoCan_yaoPin.js` 的 `newTaoCanYaoPinYiZhu` 缺配置时取 `yingYongIdList[0]` 抛错；`newTaoCanYaoPinYiZhuPl`（复制，`shuJuLy=13`）只过滤失败的辅药，留下**同组部分复制**。
  - `yiZhuKaiLi/index.vue` 的 `processKuCunPd` 对可能为 null 的药房列表直接展开抛 `TypeError`。

## 4. 评审返工点（评审回执，k3.1-pro）

1. **`zhushujugl` R1 `fix`（候选 `5a53efa3…`）**：`setYingYong` 入口把可用的名称映射丢弃了，错误提示里没有中文科室/药品类型。
   - 正确做法：把 labelMaps 一路传进校验；测试补**真实 `beforeYfdySave`** 的消息断言，不要只测抽出来的校验函数。
   - 补后 R1/R2 `pass`（`19fe13cb…`）。
2. **`jichufw` R1 `fix`**：生产逻辑无偏差（校验位于所有写操作之前，旧/新分组键、删空分组、存量合并、未触碰脏分组均有处理，`compileJava` 与现有测试通过），缺口在测试——**删掉保存前校验调用、或删掉保存入口全部正向写库逻辑，现有测试仍基本通过**，验收不了「通过并落库」「通过并调 `deleteAll`」两个场景。
   - 正确做法：补经 `saveDuiYingKsBqYf` 的正向 update / delete（及适用的新增）用例，并断言写库调用。

**共性教训**：「只加一道校验、不改主流程」的改动，测试必须含正向路径并断言真实副作用，否则变异（删校验、删写库）检不出；错误提示类测试要走真实入口，覆盖名称映射是否传到。

## 5. 验收与排障要点

- 复现用例（合同红测）：复制含两条西药＋一条成药的成组医嘱，应用级有默认成药房但疼痛科独立配置无成药房 → 期望点名具体药品、按科室生效配置提示、该组 3 条全部不进待提交列表。
- 容易漏的反例：门诊标志 0 被当成缺失；跨组移动默认行导致旧分组失去默认；删默认留非默认；切到另一科室后漏检已改科室；校验失败后 `oriData` 丢失。
- 基线红测脚本用 `git show` 提取 `a5b62342c` 与 `a566b28a` 的真实方法执行（`a566b28a` 为 `df-web-zhushujugl` 基线，`a5b62342c` 归属未核）。

## 6. 后续轮次进度（2026-12-08 13:09 之后，均为评审回执，未回源核对）

- **`jichufw` 段已出件**（revision `6c00577e…`）：R1 `fix` 补齐后 dispatch 22/23 R1/R2 `pass`。
  - `saveDuiYingKsBqYf` 对 null/空/无增量列表直接成功；增量分流后、`saveAll`/`update`/`deleteAll` 之前直接调 `validateDefaultSelections`。
  - 存量合并＝`findByYingYongId1`（处理 null 返回）＋`findAllById` 回补；按规定六元组键分组（trim、`keShiBqBz` 空值归一化）；删除行归旧组、更新行归旧组＋新组、新增临时键归新组；只检查 `touchedGroups`，空分组跳过。
  - 必填项缺失、非法标志在写库前抛 `BusinessException`；落库顺序、`idSupplier`、Java 8、JUnit 4 约束均满足。
  - 补的测试：公共入口新增、同批默认切换 update、整组删除 deleteAll 的正向落库断言，以及多类拦截后「无写库」断言。
- **`zhushujugl` 段首件（`2d410728…`）之后已返修四轮**，`delivery.json` 仍是首件、未重新出件：
  3. **R1 `fix`（dispatch 22）**：19 个场景全绿，但没有挑战门诊/急诊/住院标志的**允许值集合**，源码里存在可直接绕过该校验的反例。补后 dispatch 25 `pass`——加白名单 `ALLOWED_MEN_ZHEN_ZY_BZ`、`isRowComplete`、中文错误提示与独立回归场景（20/20）；回执另确认：门诊 0 分组、跨科室与当前科室（`forceCheckKeShiIds`）强制检查、删空整组放行、真实字典键＋内置兜底、id 与向导瞬态键防误判均已落实；提交行用 `allList` 浅拷贝构造，校验通过后才剔除**副本**的 `oriData` 并置更新状态，不破坏原行。
  4. **R2 `fix`（dispatch 26）**：需求要求收集 `deletedRows` 的分组，只有 `forceCheckKeShiIds` 行才限定为完整行；删除行上有个字段**不属于四元分组键**（科室、标志、药品类型、对应类型），删除行不应因此失去分组校验——现状可绕过「删除默认行、留下非默认行必须拦截」。正确做法：按可用的分组字段收集删除行分组，并补对应入口回归测试。
5. **第三轮评审 `fix`（dispatch 29，返修在途）**：上一轮「删除行缺非分组字段」已修，但**剩余行统计**仍不符合契约「在 `activeRows` 中汇总剩余行，剩余 0 行才放行」——实现把「这行缺非分组必填字段」当成了「这行已不存在」。
   - 反例：科室 A 已被本次删除操作触碰，不属于应放行的「未触碰的历史脏科室」；保存后 A 的非默认行仍在、默认行被删，唯一性被破坏。
   - 正确做法：按分组键（科室、标志、药品类型、对应类型）统计**实际剩余行**，剩 0 行才跳过校验；在 `zhushujugl-unit-tests` 补「跨科室入口删默认行、留非默认行」的回归。
6. **第四轮评审 `fix`（dispatch 33，返修在途；其前 dispatch 32 `pass`）**：剩余行统计已修（24/24 场景通过），但**删除行的分组收集漏了「跨组修改后再删除」**。
   - 反例：同组原有默认行 D 与非默认行 N；D 保存前先把对应类型改到另一分组、再被删除，N 未修改。删除删掉的是服务器**旧分组**里的 D，所以旧分组也是被触碰分组，应统计到「N 剩 1 行且默认数 0」并拦截。现状：`validateYaoFangDySave` 只对 `activeRows` 中的非新增行执行 `parseOriRow` 收集旧分组，删除行只有 `removedRows.forEach(row => addTouchedGroup(row))`，按**当前（新）分组**记；N 因未修改且不属于强制检查科室被跳过，新分组在 `activeRows` 中剩 0 行放行 ⇒ 保存后旧分组留下无默认药房的非默认行。入口：页面删除用 `{ ...scope.row, dtoState: 2 }`，保留改后的分组字段与 `oriData`，路径真实可达。
   - 正确做法：删除行的分组要**同时收集「当前分组」与 `oriData` 记录的旧分组**；在 `zhushujugl-unit-tests` 补「跨组修改后再删除」场景（现有 24 个场景只覆盖直接删除、仍在 `activeRows` 中的跨组修改）。
   - **已闭合（同日晚轮复核）**：dispatch 34 的返修（首路路由未出正文，自动回退 `workbuddy/glm-5.4`）在删除行循环里对 `parseOriRow(row)` 解析出的旧行也执行 `addTouchedGroup`，并补入口级回归场景；dispatch 36（R1）、37（R2）均 `pass`，回执确认跨组修改后删除会同时收集 `oriData` 记录的旧分组。见下方「`zhushujugl` 二次出件」。
- **`zy-util` 段已二次出件**（首件 `da4a4b3b…`；二次件 revision `a773c327…`，候选 `12eec10c…`，dispatch 13/14 R1/R2 `pass`）。`df-web-zhuyuanysz` 的纯函数规则层，内容据该段 `delivery.json` 转述、未读 diff：
  - 六个函数：`normalizeYaoFangId`／`getYaoFangConfigMeta`／`diagnoseYaoFangConfig`／`resolveCaoYaoTaoCanYaoFangYyId`／`resolveDrugOrderYaoFangYyId`／`partitionCopyDrugOrdersByYaoFang`；工具源码**零 import**（既有测试用 `new Function` 加载源码，引入 import 即坏）。
  - 三态诊断 `UNCONFIGURED`／`NO_DEFAULT`／有效：提示点名科室、药房类型、药品名与价格 ID，并带路径「主数据管理 → 应用管理 → 药房对应」；显式 null 不抛错。
  - 草药房按执行科室匹配：`selectYaoFangList` 选项的真实键与 `zhiXingKsId` 并存（以源码为准）；**`rawZxKsIdList` 与 `rawList` 按下标对齐，先 `filter(Boolean)` 再取下标会静默配错药房**（过滤后的列表只用于行内药房存在性校验）；无默认**不强选 `list[0]`**；空串手选不误命中缺键选项；颗粒剂药房独立解析。
  - 复制分组：任一条失败**整组剔除**并点名药品，其余有效组保留；空 `zuHao` 逐条隔离不互删；非复制只剔除失败条；提示去重保序。
  - 实现首路 `magpie/zhipu/glm-5.4` 思考阶段超预算未进正文（422s），流水线自动回退 `workbuddy` 路由出件。
- **`zy-tc-main` 段已出件**（revision `9e8d40f9…`，候选 `7c0ceeb9…`，dispatch 5/6 R1/R2 `pass`）：医嘱组套弹窗与独立套餐页的草药套用守卫——向草药明细组件传 `current-ke-shi`；`created()` **先 `getYkfData` 再 `handleEventYiZhuTcRefresh`**（顺序颠倒则首开拿不到药房配置）；`handleTaoYongClick` 无有效药房时弹三态 warning 并直接 return，**既不 emit `parentEventYiZhuTcTaoYong` 也不调 `saveYiZhuTc`**；有效来源＝子组件 `resolveCurrentYaoFangYyId()`／手选 `yaoFangXx`／默认药房回退；**颗粒剂药房独立判定**——普通住院草药房已配置而颗粒剂药房未配置时仍须拦截。
- **`zy-util-patch` 段（2026-12-08 晚轮新增，在途）**：`zy-util` 二次件（候选 `12eec10c…`，R1/R2 `pass`）经全仓业务终审出 3 处缺陷，另起三行微修段（`plan-zy-util-patch.json` / `snapshot-zy-util-patch.md`，基于 `12eec10c`，严禁重写未改动代码），内容据快照转述：
  - `diagnoseYaoFangConfig` 的 `INDETERMINATE` 分支提示用了 `drugName` 而不是 `drugPrefix`，提示里缺价格 ID。
  - `resolveCaoYaoTaoCanYaoFangYyId` 的 `options.find(item => item && …)` 缺 `item &&` 防空。
  - `partitionCopyDrugOrdersByYaoFang` 调 `diagnoseYaoFangConfig({}, …)` 把真实配置对象换成了空对象——「已配置药房但未设默认（`NO_DEFAULT`）」在复制分流时被误报为 `UNCONFIGURED`。
  - 回归补测三条：`NO_DEFAULT` 复制成药时断言 `failures[0].diagnosis.code === 'NO_DEFAULT'` 且提示含药品名／价格 ID；`INDETERMINATE` 提示含价格 ID；`selectYaoFangList` 含 `null` 元素不抛 `TypeError`。
  - **教训（补充第 4 节）**：两轮独立评审 `pass` 不等于调用点正确——终审查出的是调用点把真实配置对象写成 `{}`。评审与测试都要沿调用点用真实入参把三态（`UNCONFIGURED` / `NO_DEFAULT` / 有效）各走一遍；只测纯函数自身、或只用单一状态的数据走复制分流入口，查不出这类实参错误。
  - dispatch 7（R1）、8（R2）均 `pass`，已出件：仓 `df-web-zhuyuanysz`，输入＝`zy-util` 二次件候选 `12eec10c…`，候选 `da9d3b4b…`；`zy-util-test`、`zy-consistency-test` 均 exit 0（回执另确认零 import、未重写未改动代码）。
- **`zhushujugl` 二次出件**（revision `cdb2d5c1…`）：source 是云效评论 `24860227`（含药房对应页截图），从基线 `a566b28a…` 起整段重跑，回执链 5 次 implement（首件＋4 轮 `fix`）到候选 `e36e1809…`；`zhushujugl-unit-tests` exit 0，R1/R2 `pass`。
- **`zy-taocan-putong` 段已出件**（revision `74963ae7…`，仓 `df-web-zhuyuanysz`，候选 `b7e5be8f…`，dispatch 11/12 R1/R2 `pass`）：source「需求 1/2 & 验收 1」，`taocan-putong-guard-tests`（六个场景）与 `taocan-regression-tests` 均 exit 0；守卫点未读 diff，不下结论。
- **`zy-tc-cy-patch` 段已出件**（revision `2700a0f3…`，仓 `df-web-zhuyuanysz`，候选 `9763b059…`，source「需求 1/2 & 验收 1（基于 26c398ba 增量收口）」）：implement 输入 `26c398ba…` → 首版 `3da8f204…` 被 R1 判 `fix` → 补后 `9763b059…` 的 R1/R2 `pass`；`zy-tc-cy-guard`（两次）与 `zy-tc-cy-reg` 均 exit 0。**R1 `fix`（可复用的返工点）**：entry＝`src/pages/zyYiZhuTaoCan/components/yiZhuTaoCanMxCaoYao.vue` 的 `bindYiZhuTcMxData`；trigger＝`showYaoFangSelect='1'`、明细行尚无 `zhiXingKsId`，且 `this.yaoFangXx` 命中 `selectYaoFangList` 中**非首项**药房；expected＝`matchedYaoFang` 存在时按原请求同时回填三个字段（执行科室标识与 `yaoFangYyId` 等）；actual＝`tableData.map` 里只给 `item.zhiXingKsId` 和执行科室字段赋值，漏了 `item.yaoFangYyId`，该字段仍为空或保留旧值。**教训**：按匹配项回填明细行时，同一个 `map` 内要把「匹配项的全部字段」一次回填齐，漏一个就会让该列空着或留旧值；测试必须覆盖「命中非首项 + 明细行该列为空」的组合——命中首项或该列已有值时，旧值会掩盖漏填。
- **`zy-copy-kai` 段已出件**（revision `7e4b956d…`，候选 `605472e3…`）：source「需求 1/2 & 验收 1」，implement 输入＝`zy-util` 二次件候选 `12eec10c…`，`zy-copy-kai-guard`（两次）与 `zy-copy-kai-reg` exit 0，R1/R2 `pass`、无 `fix`。
- **`zy-copy-idx` 段已出件**（revision `98f15ce2…`，候选 `73c5d62a…`）：source「需求 1/2」，implement 输入同为 `12eec10c…`，`zy-copy-idx-guard`（两次）exit 0，R1/R2 `pass`、无 `fix`。`zy-copy-kai`／`zy-copy-idx` 的 diff 未读，内容不下结论。
- **`zy-copy-yp-a` 段已出件**（revision `71e83e19…`，仓 `df-web-zhuyuanysz`，候选 `9e10a5bb…`，source「需求 1/2 & 验收 2/3（单条与批量查药前置判空）」）：implement 输入＝`zy-util-patch` 候选 `da9d3b4b…`；首版 `14e4904b…` 被 R1（dispatch 12）判 `fix`，补后 `9e10a5bb…` 的 R1/R2 `pass`；`zy-copy-yp-a-guard`（两次）与 `zy-copy-yp-geiyaoks` 均 exit 0。原 `zy-copy-yp` 已拆为 `zy-copy-yp-a`（本段）与 `zy-copy-yp-b`（dispatch 2 在途）。
  - **R1 `fix`（可复用的返工点）**：entry＝`getListYaoPinBatch`；trigger＝`yiZhuList` **同时含皮试项与非皮试项**且 `kuCunYyId` 无效；expected＝标记全部非皮试项、按首条非皮试项告警、不调 `getListYaoPinSxXxbyJiaGeId`，并在后续 `for` 循环里跳过非皮试项、继续正常处理皮试项；actual＝`else` 分支只设了 `_yaoFangFailed`，混合批次不整体 `return []`，但非皮试项仍进通用循环，候选没有任何基于 `_yaoFangFailed` 的 `continue`/跳过，循环入口照样给这些项写费用序号。评审 `rationale`：两个既有检查都 exit 0，但 `copyYaoPinSingleGuard.test.js` 的用例结构恰好绕开了风险指定的混合批次——缺失药房用例在循环前就 `return`，皮试用例里又没有失败的非皮试项，所以日志绿不能证明混合批次符合验收。
  - **教训**：批次里「部分项失败」的守卫，标记了失败项之后必须在下层循环里真的跳过它们；测试必须有一条「失败项与正常项混在同一批」的用例——全失败批次往往被提前 `return` 短路、全成功批次不触发标记，两种纯批次都绿恰恰证明不了混合批次。**错误做法**：只加标记字段就认为已拦截。**正确做法**：标记＋跳过成对实现；用例至少三类（全失败提前返回／全成功／混合），混合用例要断言失败项没有产生后续副作用（如费用序号）。
- **`zy-copy-yp-b` 段已出件**（revision `b8d37bcf…`，仓 `df-web-zhuyuanysz`，候选 `a9c91f6ad77b3373c8a874f00e1bf73677978ec1`，R1／R2 `pass`）：`zy-copy-yp-b-guard`、前段 guard 与给药执行科室 30 例均 exit 0。成组复制的运行时回滚不能只检查生成后的主/辅药列表——失败辅药可能根本没进入这些列表；必须从源参数的主药与辅药集合并集收集 `_yaoFangFailed`，规范化 `zuHao` 后在 `updateZhuFuYao` 前整组剔除。空 `zuHao` 独立医嘱互不误删，非复制流程不做整组回滚。**测试反例**：让辅药在源对象上被标记失败且生成函数返回 false，断言未报错主药也不进入待提交列表；只断言输出列表会漏掉这条路径。
- `zhuyuanysz-taocan`、`zhuyuanysz` 仍只有编码派发、无出件；`zy-taocan-caoyao` 只有一条无结论的 glm-5.4 派发记录（2026-12-08 后续复核，`delivery.json` 共 13 份）。

**共性教训（补充第 4 节）**：唯一性校验的测试除了「正向路径＋真实副作用」，还要覆盖两类边界——①**输入域**：枚举型键（门诊/急诊/住院标志）必须是显式白名单，非法值不得被归一化成合法分组；②**行类型**：删除行、更新行、新增行的分组归属各自成组，删除行不能因为「行不完整」就被排除在校验之外，否则「删默认留非默认」漏检；③**剩余判定**：一个分组「还剩几行」只能按分组键统计实际剩余行（剩 0 行才放行），不能用「这行缺非分组必填字段」推断「这行已不存在」——被本次操作触碰过的科室，不属于可放行的未触碰历史脏数据；④**删除行的分组归属**：一行可能先改分组再被删除，删除作用于服务器上的**旧分组**，所以触及分组要同时收集当前分组与 `oriData` 记录的旧分组，测试要覆盖「跨组修改后再删除」这种两次操作的组合状态。

## 7. 待补（后续轮次）

- `zy-util-patch` 二次件（候选 `da9d3b4b…`）的终审复查结果，以及它与 `zy-taocan-putong` 候选（`b7e5be8f…`）同仓并存时的落地顺序；`zy-copy-idx`／`zy-copy-kai`／`zy-copy-yp-a`／`zy-copy-yp-b` 已出件；`zy-tc-cy`、`zy-taocan-caoyao` 的内容与出件情况仍待核；`zy-taocan-putong` 的守卫点（未读 diff）；`zhuyuanysz`、`zhuyuanysz-taocan` 出件后的候选提交号与评审结论；`zy-util` 段首件与二次件之间为何重做（dispatch 7–12 无带结论的记录，原因未核）。
- 全仓业务终审结论、推送分支、页面实测结果、合入发布线情况。
