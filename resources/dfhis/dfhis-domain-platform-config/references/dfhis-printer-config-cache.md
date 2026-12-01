---
name: dfhis-printer-config-cache
description: >-
  HIS 前端打印机选择与缓存体系：geXingHua 本机个性化（peiZhiMl='01'）权威配置、
  壳注入 LocalComputerInfo 打印机缓存（启动后不刷新）、遗留 localStorage
  LocalDanJuXxStore（无写入者）在公用打印组件 checkDaYinJi/getDanJuXx 中劫持
  用户选择的机制。排查"本地设置打印机不生效/任务发错打印机/打印机改名后仍用
  旧打印机"类缺陷时使用。Triggers: 打印机缓存, 本地设置打印机, 打印发错,
  PrintList, DefaultPrinter, LocalDanJuXxStore, 打印机个性化, daYinJi, checkDaYinJi,
  pdfDfPrint, 取消打印重复弹窗, 打印重试. 也用于该修复向 15.3/SP 等发布线移植时的
  测试适配（printWorkstationPz）与目标线是否已含修复的判断.
---

# HIS 前端打印机选择与缓存体系

来源：DFHIS-32800（宁波康养"本地设置打印机后存在缓存"）代码级排查，2026-10-20；
2026-10-21 实施会话 `7b721b36-1143-467b-9ff5-bd681b07f2bf` 补充定稿口径与行为测试证据；
监督交付会话 `b47305e6-4a4f-45d5-a93b-de86ac41a4cc` 独立测试发现取消后重复弹窗并修复。
下述根因描述修复前行为；修复规则见后文。截至 2026-11-26：修复已推送并合入 16.1、15.3
两条发布线，两条线均通过 Node 测试与完整 `yarn build`（见「发布线落地与移植」）；
真实页面、Windows 壳与硬件打印验收未做，不能据此宣称已发布或现场问题已消除。

## 权威配置：geXingHua 本机个性化

- "本地设置"弹窗在 df-web-main
  `src/components/layout/BasicLayout/portal/header/settings/right/localPrintSettings/index.vue`：
  `initData()` 读 `window.chrome.LocalComputerInfo.PrintList/DefaultPrinter/MacAddress`，
  submit 经 geXingHua saveList 落库（peiZhiMl='01' 单据配置，shiYongFw='1' 本机个性化，
  peiZhiDx=工作站 MAC，peiZhiSx=单据 ID，shuXingZhi=打印机名；dtoState 0=New/1=Update/3=UnChange）。
- 消费方是公用打印组件 df-web-yewugymk `src/components/print/index.vue`：
  `getGeXingHuaPz`（L680-717，按 MAC 查库）与 `saveGeXingHua`（L1027-1073，同参数回写）。

## 两层缓存劫持用户选择（DFHIS-32800 根因）

1. **壳启动缓存**：`window.chrome.LocalComputerInfo` 由 DF.HIS.Launcher（C# 壳）启动时注入，
   **前端从不刷新**。打印机改名/新增"副本1"后 PrintList 过期；`checkDaYinJi`（L889-1002）
   在个性化打印机不在（过期的）PrintList 时**静默回退 DefaultPrinter 并 saveGeXingHua 回写
   覆盖用户个性化**——用户设置被缓存吃掉且落库。
2. **遗留 localStorage `LocalDanJuXxStore`**：全库仅 7 处读取
   （df-web-cdr `MedicalAdviceDy.vue:178`；df-web-zhuyuanysz `yiZhuDy/index.vue:223`、
   `yiZhuDyDialog.vue:559,805`；df-web-yewugymk `batchPrint/index.vue:460`、
   `print/index.vue:664,1237`），**无任何现行写入者**（写入代码在旧 `src/packages/print/index.js`，
   已随组件化移除）→ 脏数据永不清理。`getDanJuXx`（L659-679）`localDanJuXx || res` 缓存
   优先于服务端；`checkDaYinJi` 无 DB 配置时沿用其 daYinJi，且 isLoacl 分支会把陈旧
   打印机名持久化到 DB；`pdfDfPrint`（L1237-1244、L1280）再次用其覆盖后下发
   `msgParams.printName`。

另有一个无关缓存 `localStorage.LocalPrintStore`（锐浪打印模板），排查时勿混入。

## 排查口径

- 症状"本地设置选了打印机 A，任务发到打印机 B"→ 先核 `checkDaYinJi` 的
  isInclude 回退分支，再查 LocalDanJuXxStore 是否带旧 danJuXx；控制台直接对照
  `localStorage.getItem('LocalDanJuXxStore')` 与 `window.chrome.LocalComputerInfo`。

## 修复规则：保留兼容字段，打印目标不得由缓存改写

**场景**：本机个性化打印机已改名或新增副本，壳 PrintList 尚未刷新；同时终端可能残留
LocalDanJuXxStore。以下口径来自 DFHIS-32800 定稿实施 brief 与通过的组件行为测试。

**错误做法**：整对象采用遗留缓存；个性化名称不在 PrintList 就静默选 DefaultPrinter
并回写；仅因 isLoacl 标记就把旧缓存打印机升级为数据库个性化。直接清掉全部缓存
也会丢失仍需兼容的宽高等字段。

**正确做法**：

- `getDanJuXx` 与 `pdfDfPrint` 两入口都保留缓存其他字段，单独用当前单据的
  daYinJi 覆盖缓存 daYinJi：前者当前值来自服务端，后者来自调用参数构造的单据。
  当前打印机为空也不能用旧缓存补上；不新增 isLoacl，且遗留 isLoacl 不得触发落库。
- 本机个性化（'01'）仍是最终打印目标的最高优先级。有非空 PrintList 而个性化
  名称不在其中时，等待已有 PrintListDialog 的显式选择；即使 DefaultPrinter 可用
  也不能替换。只有用户确认选择后才走原有保存逻辑；取消或弹窗失败必须 reject、
  复位并停止本次打印，不保存配置。
- 区分两种空列表语义：**未开启本地校验**时，PrintList 为空或无 LocalComputerInfo
  仍按既有行为直用个性化；**开启本地校验**后，应保留原校验，校验异常且无可用列表
  时中止并复位。不能把“空列表一律拒绝”或“空列表一律通过”当成通用规则。
- 保持 PrintCheckFs2（公用_是否开启本地打印机校验）与打印预览路径；不能为处理
  过期壳列表而关闭校验，也不能扩展成全库缓存清理。

**验证方法**：组件测试应检查最终下发的 `msgParams.printName`，并覆盖服务端/传入
打印机与缓存冲突、个性化命中/未命中、用户确认仅保存一次、取消/失败复位、遗留
isLoacl 不落库、空列表/无壳、开启校验等分支；只测合并 helper 不足以证明两个入口接线正确。
首轮 `test/printerCachePriority.test.js` 13/13 通过；后续独立测试补全 PDF 入口，发现下述
重试缺陷，修复后 17/17、`test/nativeHost.test.js` 1/1 均通过（Node v18.20.8，exit code 0）。
这类 vm/mock 证据不替代 Windows 壳和真实打印机验收。

## PDF 取消必须穿透上层重试，完整入口测试不可省略

**场景**：移除默认打印机静默回退、改为等待用户选择后，`checkDaYinJi` 的拒绝会进入
`pdfDfPrint` 上层通用重试。来源：上述监督交付会话，独立 testing 的失败输出及修复后
协调者复跑，属于已复现的组件行为证据，未证明医院现场卡死的原因。

**错误做法**：只验证 `checkDaYinJi` 取消时 reject、复位、不保存，就判定打印已停止；
或在 PDF 入口测试中 mock 掉真实打印机校验。原 13 项全绿后，完整链路断言仍出现
`4 !== 1`：通用 catch 把取消当作瞬时异常，初次加三次重试累计打开四次选择窗。

**正确做法**：在 `pdfDfPrint` catch 的重试分支之前识别用户取消和无可用打印机列表，
立即向调用方 reject，保留原有 PDF 生成/获取失败重试。此次实现识别
`message.startsWith('打印机选择取消')` 与 `message === '未获取到可用打印机列表'`；
若后续调整错误文案，须同步检查生产方与消费方的终止判定。

**验证**：从真实 `pdfDfPrint` 入口调用并保留真实 `checkDaYinJi`，只替换壳/弹窗等外部
依赖；覆盖个性化直达最终 `msgParams.printName`、列表过期后选择且只保存一次、取消及
弹窗失败向外拒绝。取消场景必须断言弹窗恰好一次、无重试等待、不下发、不落库且状态复位；
不能仅断言最终 Promise reject，因为重试耗尽后也会 reject。

## 发布线落地与移植（2026-10-21 / 2026-11-26）

**场景**：同一修复要合入 16.1、15.3、SP 等发布线；各线 `print/index.vue` 有差异，提交 SHA 各不相同。

- **落地现状**：16.1 线 `RC_2.16.1_250514` 于 2026-10-21 快进合入「修复本体 + 依赖升级」两个提交；
  15.3 线 `release_2.15.3_250515` 于 2026-11-26 只 `cherry-pick -x` 修复本体（零冲突，stable patch-id
  与原提交一致）并加 1 行测试适配。SP 线未合（当时远端无 SP21 分支）。
- **错误做法**：把 feature 分支整体 fast-forward 进发布线——会把依赖升级等非需求提交一并带入；
  或把测试原样搬过去就跑，加载阶段全挂后去改业务代码。
- **正确做法**：
  - 用户说「合并到 15.3/16.1/SP 分支」即发布线合并，走 `his-release-merge`：只挑需求实际提交，
    推后 `ls-remote` 回读，发钉钉合并通知。16.1 那次没走该流程、没发通知，15.3 才补齐。
  - 依赖升级不随修复移植：16.1 基线锁文件钉的 `@df_scope/df-utils@0.8.47` 已从私服删除（带认证
    404），按用户口径升到 0.8.56 才能安装构建（口径见 `~/.agents/memory/MEMORY.md`「锁文件钉死的
    私服包已被删除」）；15.3 本就是 0.8.56，移植时只挑修复提交。
  - **移植到含 `printWorkstationPz` 的线必须补测试 mock**：`test/printerCachePriority.test.js` 的
    加载器断言组件每个 `require` 都在 `moduleMocks`；15.3 的 `print/index.vue` 顶部多一行
    `require('./printWorkstationPz')`（配套 getGeXingHuaPz 重写版），照搬测试会 15/17 在加载阶段
    失败（报「未模拟模块：./printWorkstationPz」）。该模块是零依赖 CommonJS，直接注入真实模块：
    `'./printWorkstationPz': require('../src/components/print/printWorkstationPz')`。
  - 移植前先判目标线是否已含：`git grep -c mergeLocalDanJuCache <线> -- src/components/print/index.vue`
    （>0 即已含）。
  - 验证：按目标线自己的锁文件装依赖，先在目标线原 tip 取全量测试基线，再比较合并后有无新增
    失败；`yarn build` 会回写 `public/config.json`，提交前还原。
- **证据边界**：两条线均有 Node 测试 + 完整 `yarn build` exit 0；真实页面、Windows 壳与真实打印机
  验收仍未做。

## 关联

- `dfhis-jiancha-sqd-paper-size`：检查申请单/医嘱打印申请单的**纸张尺寸**（A4/A5、按申请单原始大小）链路与参数口径——"发错打印机"走本技能，"纸张不对"走彼技能。
