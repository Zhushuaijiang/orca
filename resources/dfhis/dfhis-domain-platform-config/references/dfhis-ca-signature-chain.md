---
name: dfhis-ca-signature-chain
description: DFHIS 浏览器侧 CA 电子签名链路口径。用于在任何 df-web-* 子应用（含 qiankun 微应用，如 VTE/评估单/同意书）里实现"保存即签名/签名/取消签名/手写板签名"时定位真实签名能力：它不是 npm 包，是隐藏 qiankun 子应用 df-web-yewugymk 暴露的 $yewugymk.caHelper，底层经 WebView2 WinForm 宿主对象调本机 DLL；签名记录落库走后端 CaApi.saveAllQianMingJl；含 VTE documentSigner 宿主桥契约（batchSign/signed 判定/禁止关闭即成功/签名后临床提示去术语与去刷屏）与 6 张 ca_qianmingxx_* 签名信息表 qianmingyzhash 字段 DDL 扩容口径。触发词：CA 签名、电子签名、caHelper、saveAllQianMingJl、caSignData、executeAnchorPluginAction、医患签名锚点、手写板签名、signBoard、病历文书签名、同意书签名、保存即签名、签名记录、取消签名、documentSigner、batchSign、batchCaSignature、文书版本签名、待写 RTF 直接勾选、医护签名按钮缺失、批签菜单权限、批签误报无权限、签名授权实时查询、图片签名、职工签名图、不调 CA 不调锚点、批签后文书消失、批签刷新、批签后自动生成病程、签名后病程不生成、签名事实 RECORDED、SIGNED 归一、this.bff 不存在、VTE 已签仍可编辑、已签锁定、护士站签名按钮、护士站误显取消签名、工位角色、workstationRole、hasRoleSigned、formatPostSignMessage、mapBatchSignOutcome、documentSignatureReadbackMessage、签名后临床提示文案、开发术语、宿主逐份刷屏、d577611、qianmingyzhash、ca_qianmingxx_、时间戳票据超长、value too long for type character varying(200)。设计/修改/评审任何 df-web-* 的 CA 签名链路前先读本技能；做「签名后联动」（审核登记/病程/打印门禁）或处理 CA 签名表落库超长也先读。
---

# DFHIS 浏览器侧 CA 电子签名链路

来源：VTE「保存即签名」前端跨仓调研（2026-11-14，df-web-vte teammate 研究）；证据代码仓 `dongfang/his/web/**`。

## 一句话结论

DFHIS 的 CA 客户端**不是 npm 包**，而是**宿主能力**：主应用 `df-web-main` 挂了一个隐藏 qiankun 子应用 `df-web-yewugymk`（业务公用模块），对外暴露 `$yewugymk.caHelper(...)`；底层经 **WebView2 WinForm 宿主对象** 调本机 DLL 完成签名，签名记录由后端 `CaApi.saveAllQianMingJl`（Feign，`lc-bingliku`）落库。

## 三层结构

| 层 | 位置 | 说明 |
|---|---|---|
| 门面 | `df-web-yewugymk/src/components/caHelper/index.vue` + `utils/index.js` | `$yewugymk.caHelper('<方法名>', ...args)`；可用方法见下文 |
| 桥 | `df-web-yewugymk/src/components/caHelper/utils/index.js` `getWinFormDataAsJson()` | `window.chrome.webview.hostObjects.webBrowserObj.GetWinFormDataAsJson`，**只在 DF HIS WinForm 壳（WebView2）内可用**，纯浏览器 reject「请在客户端中打开」 |
| 落库 | 后端 `BingLiJlController#saveBingLiOrShenQingDan` 单文书保存（`POST /bingLiJl/saveBingLiOrShenQingDan`，`@Transactional`） | 同一事务内：存 `ws_binglijl` → `caService.saveAll` 写 `ca_qianmingxx_ws` → `caService.saveAllQianMingJl` 写 `ca_qianmingjl`；签名载体随 `DTO_WS_BingLiJl` 的 `qianMingXx`/`qianMingJlList` 一起 POST。`CaApi.saveAllQianMingJl` 只是其中一张表的 Feign 入口，单独调它不写文书、也不写 `ca_qianmingxx_ws` |

关键实现：`utils/index.js` `caSignData4Winform` 组 `config={ msgDllName:'DF.HIS.Launcher.CaQianMing', msgDllClassName:'CAManagement_hnyy', msgFunctionName:'CA_SignData', msgParams:{...} }`。新通道 `caSignDataNew` 走 `$yewugymk.executeAnchorPluginAction({ maoDianDm:'41', ... })`（锚点「医患签名」），由参数 `公用_CA签名模式` 切换；**新通道不依赖 WebView2 hostObjects，是插件化入口，对独立 qiankun 子应用最相关**。

签名返回 `returnData`：`signDataList[i]` 含 `caSignValue`（签名值）/`caSignTimestamp`/`wenJianId`/`hashValue`/`signLogId`；原始数据/大签名值经 OSS（`doUploadsBase64`，目录 `CAYZWJ`）换成文件 ID 上行。

**返回层级别读错**：底层 `utils/index.js caQianMing` 返回 `{returnCode, returnMsg, returnData:{signDataList}}`；**高层 `caHelper('caQianMing', …)` 与批量签名方法已解包**，调用方拿到的是 `signDataList` 数组（文书代码直接取 `[0]`），不能再读 `.returnData`。

## caHelper 可用方法

`checkCaQianMingQX / checkCaQianMingQX4BingQu / checkQianMingHj / caQianMing / getQianMingData / getQianMingPic / getCaPic / signBoard / checkQianMingPic / saveAllQianMingPic / saveUserQianMingPic`。签名类型枚举 `utils/caEnum.js` `duiCaYingLxType`：**病历文书 = 2**，门诊病历 = 3，病案首页 = 4，住院医嘱 = 1。

## 子应用怎么拿到 caHelper

- 医生站：`window.top.document.getElementById('yewugymk-app').__vue__`（`lc/df-web-zhuyuanysz/src/main.js`）抓共享 window 里的 vue 实例。
- `df-web-yibaogl`/`cw/df-web-guahaosf`：`window.$yewugymk`。
- **新微应用推荐**：让宿主 `loadMicroApp` 的 qiankun props 显式传 `caHelper`/`executeAnchorPluginAction` 惰性函数，与 `getRequestHeaders`/`authProvider` 同机制（见 VTE `src/integrations/host-headers.mjs`「只认函数、拒绝快照」范式）。

## VTE documentSigner 宿主桥契约（已落地，2026-11-14）

VTE 把 `documentSigner` 作为 qiankun props 能力注入（取代早期 `caSigner` 草案），宿主桥再调用 `$yewugymk.batchCaSignature`。契约见 `df-web-vte/src/integrations/host-ca.mjs`、`src/adapters/workbench-sign.mjs` 和 `docs/VTE_P12_CA_SIGNATURE.md`。

**注入形态**——对象或惰性函数两种；对象要求四项齐全，缺任一 → 签名按钮禁用 + 显示缺失项：

```js
{ contractVersion: 1, supportsDocumentScope: true, scene: 'doctor'|'patient', batchSign(request): Promise }
```

- `scene` 由宿主声明，**VTE 绝不按登录人/页面猜角色**；`batchSign` 只在用户点击时惰性调用，同一时刻只允许一个签名窗口（宿主无需并发去重）。
- **惰性 provider 的两个接线环节（2026-11-18 三轮返工沉淀）**：宿主公用模块的就绪事件可能晚于子应用渲染。错误做法是挂载时对 `() => signer` 函数跑对象校验（`contractVersion` 读不到 → 丢弃 → 按钮永久停在 INTEGRATION-PENDING）。正确做法分两处：① qiankun props 透传层（`integrations/host-ca.mjs`/`main.js` 的 `resolveDocumentSignerFromProps`）原样接受 `Object|Function`，不提前归一化；② 组件层（`App.vue`）把 source 放进自己的响应式 `documentSignerBinding`，`provide` 暴露的 `vteDocumentSigner` 是函数包装——`typeof source === 'function' ? source() : source`。provider 自带 `subscribe(cb)` 时 watcher 要监听就绪事件并**替换整个绑定对象**（`Object.freeze({source})` 重新赋值，不是原地改字段），销毁/换源时取消订阅。验证签名入口可用必须真实门户点击到弹窗出现，只验证线上包指纹不算交付（第一轮只验指纹被用户复现打回）。**包装层数必须等于解包层数**（2026-11-19 又发现一层）：修好 props 层之后 `App.vue` 又给已解包的 provider 包了一层函数，而工作台只解一层，仍把函数当签名对象校验——152 现场表现为按钮继续灰、提示「documentSigner 必须是对象」。每加一层 provider 包装就在消费端同步解包一次，回归要断言「最终拿到的是带 `contractVersion` 的对象」，不是「props 里有函数」。

**request（仅 7 键，无 role/tenant/CA 载荷/证书材料）**：`contractVersion, requestId(crypto.randomUUID), encounterId(=context.encounter.id), patientId(=context.bingRenId), scene, documentIds[], preselectedDocumentIds[]`。**`documentIds` 是文书版本 id（`binglijlid`/documentVersionId），绝不发文书族 id**；它是 VTE 显式枚举的限定范围（当前就诊已加载修订），不是"按 encounter 全量签"；`preselectedDocumentIds ⊆ documentIds` 作批量窗口默认勾选。

**response**：`{ contractVersion:1, requestId(必须回显), outcome:'closed'|'cancelled'|'failed', documents?:[{documentId,status:'signed'|'skipped'|'failed'|'unknown',message?}], message? }`。

**signed 判定铁律（曾被宿主纠正过）**：逐份 `signed` **必须同时满足 `success===true` 且返回新文书版本 id**（`newDocumentVersionId`，兼容 `documentVersionId`）；缺任一 → `unknown`。`closed`（无论是否带 documents）、`cancelled`、无逐份结果、`contractVersion≠1`、requestId 不回显/错配、batchSign 抛异常——**一律 outcome=unknown，即"结果未确认"**。

**「禁止关闭即成功」**：所有 outcome（含 closed）与逐份结果都只作提示，前端不得据此显示"已签/成功/已核验"；任何有效响应后**立即重调 assessment/timeline 等权威读接口，以刷新读回为唯一事实**。宿主应在落签且读接口可见新状态后再 resolve batchSign，否则刷新读回仍显示未签。

**签名后临床提示双红线（2026-11-27，`d577611` 精简）**：`df-web-vte/src/adapters/workbench-sign.mjs`（`mapBatchSignOutcome`:262-324、`formatPostSignMessage`:327-349）与 `src/views/workbench/v25-model.mjs`（`documentSignatureReadbackMessage`:318-327）面向临床的提示条必须同时守住两条红线：
1. **去开发术语、去宿主逐份刷屏**：提示正文禁出现 `宿主`/`权威数据`/`逐份结果`/`刷新读回`，也不把宿主逐份明细拼进文案（逐份 `documents` 仅保留在 `mapBatchSignOutcome` 结构化返回值供程序使用）。
2. **精简文案后仍绝不把关窗说成成功**：禁出现 `成功`/`已核验`/`签署成功`/`已签署`；窗口返回时只提示「签名窗口已关闭 / 已取消文书签名 / 文书签名未完成（原因）/ 文书签名结果暂未确认，正在刷新签名状态。」。刷新完成后，评估单（`Workbench.vue` `handleSign`:1721-1728）与同意书（`handleConsentSign`:2291-2296）共用 `formatPostSignMessage`：HIS 回读已为 `RECORDED` 时省去冗余关窗前缀、直接陈述 `HIS 已记录 N 条文书签名（…）。`；仅 `state !== 'RECORDED'` 时才加简洁动作前缀再拼回读结果（`当前文书暂无签名记录。` / `暂时无法确认` / `本次未回读`）。回归：`tests/unit/workbench-p12-document-signature.test.mjs:178-231,860-861`、`tests/unit/workbench-document-signature-readback.test.mjs:192-206`（2026-11-27 降级评审仅核源码与单测文本，未执行测试、未核 152 实机验收）。

**限定范围查空时保留弹窗。** 显示无可签文书或待写原件提示。自动关窗曾让用户看到窗口一闪即逝。符合条件的 VTE 待写 RTF 可直接勾选，见下文批签前准备。

**异步保护。** 缺就诊 ID、患者 ID 或限定文书列表时直接提示。发起签名时固定就诊、患者、评估修订及评估单版本，并保存本轮候选文书 ID。上下文切换后丢弃迟到结果。同意书集合的后台刷新只影响下一轮，将集合拼入 `signScopeKey` 会静默废弃正在进行的签名。读取同意书失败且上下文仍有效时，提示并仅签评估单。VTE 只消费宿主签名结果并通过 HIS 回读确认。

## 现有病历文书签名流程（模板）

`lc/df-web-zhuyuanysz/src/pages/bingRenTabs/bingLiWenShu/js/WenShuBase.js`：

1. `checkCaQianMingQX` 判 CA 是否启用 → 未启用降级 `wenZiQianMing`（文字签名）。
2. `checkQianMingHj` 探 CA 环境（`operationType=0` 只探不签）。
3. `caQianMing`（`duiCaYingLxType.病历文书`，`getQianMingParams([bingLiJl])`，`userId`）真签 → 先 `chaRuCaTuPian` 插签名图 → 移动签名补图。
4. `getQianMingJlParams` 组 `qianMingJlList` → `saveBingLiOrShenQingDan` 落库（后端同事务写 `ca_qianmingxx_ws` + `ca_qianmingjl`，见下节；不是单独调 `CaApi.saveAllQianMingJl`）。

**「保存即签名」= 把第 3 步串到草稿/文书 `save` 成功之后。**

**服务层直调会丢签名**（2026-11-14 VTE P1.1 实证）：`ca_qianmingxx_ws` / `ca_qianmingjl` 与文书 outbox 是在 `BingLiJlController` 的单文书保存接口里写的，`BingLiJlService` 的同名保存方法本身不写签名。别的模块嵌入 CDR 保存时只调 Service（VTE 的 `HisVteDocumentWriter` 即如此），文书能存但签名/事件静默缺失。正确做法：需要签名的文书走 Controller 层能力或补齐这两段写入，并用「保存后查签名表」的断言证明。

### 签名落库的完整入口（2026-11-14 源码核实，`mic-lc-bingliku`）

- **文书 + 两张签名表在同一事务**：`BingLiJlController#saveBingLiOrShenQingDan`（`@Transactional`）先 `bingLiJlService.saveBingLiOrShenQingDan(document)` 拿到 `binglijlid`，再把 `dtoWsBingLiJl.getQianMingXx()` 的作废标志置 0、`setJiLuId(binglijlid)` 后 `caService.saveAll(...)` 写 `ca_qianmingxx_ws`；`getQianMingJlList()` 非空则 `caService.saveAllQianMingJl(...)` 写 `ca_qianmingjl`。**签名载体必须放在 `DTO_WS_BingLiJl` 上随文书一起提交**——不存在「先存文书、再单独补签名」的同事务路径。
- **`saveBingLiJlList` 不写签名**：controller 里对应的签名段已被注释（约 185–197 行），service 只落 `ws_binglijl`；批量/列表保存入口不要指望它带签名。
- **`CaApi.saveAllQianMingJl` 不是集成入口**：它只写 `ca_qianmingjl`，不管 `ca_qianmingxx_ws`、也不管 `ws_binglijl` 本体；单独用要自己先存文书拿 `binglijlid`、再补两张表，三步无同事务，且 `jiLuId/caozuolx/qianMingNrId` 都要自己拼对。
- **`ca_qianmingjl` 字段语义（别与 ws 混）**：`caozuolx` = `1` 新增 / `2` 删除（**不是** `ws_binglijl.caozuolx` 的「新增/修改」）；签名人类型 `qianMingLx` = `1` 医生 CA / `2` 病人手写板 / `3` 医生文字签名；应用类型 `xiangMuLx` = `2` 病历文书；`jiLuId` = `binglijlid`（CA 侧记录 id）；`xinZengShiBlJlId` = 文书族 id（跨版本不变）；`wenJianId` = 签名内容/签名后文件的 OSS 文件 id；`menZhenZyBz` = `0` 急诊 / `1` 门诊 / `2` 住院。

## 签名场景分流（别混）

- 评估单/病历文书 CA 签：`caQianMing`（职工 CA）。
- **HIS 原生图片签名（不调 CA、不走锚点 155）**：`WenShuBase` 的签名分支以 `isPic` 区分——`isPic` 为真时取当前职工签名图（`getQianMingFileBytes(yongHuId)`），用 RichEdit 在签名域 `insertPicture` 插图（base64 前缀 `data:image/jpeg;base64,`，尺寸取 `病历文书_签名图片大小`，默认 `60|20`，元素/模板 `tuPianDx` 可覆盖），是否开放由 `病历文书_图片签名启用` 控制；`isPic` 为假才走 `getCAQianMingTuPian`（CA）。批签弹窗 `action()` 会读取这两个参数。VTE 限定范围内的签名按钮及落款方式见下文。
- 患者手写板签名（知情同意书等）：`signBoard` / `signBoard4Winform`，`maoDianDm` 同为 41。
- 移动签名：`isMobileCa`/`mobileSignature/yiDongQian.js`。
- **知情同意书不是独立服务**：`df-web-zhuyuanysz` 全仓 grep 无 `tongYishu/zhiqing/consent` API——同意书就是病历文书（`bingLiJl` + `gy_mobanku` 模板）+ 签名记录表（`ca_qianmingjl` 手写板分支），不要为它另建外部合同/E1 链路。

## 批量签名能力复用边界（2026-11-14 源码调研；2026-11-18 修订）

医生站「批量签名」入口是 `$yewugymk.batchCaSignature(data)`（`df-web-yewugymk/src/App.vue` 加载 `components/batchCaSignature`，`action(data)` 按就诊查询全部病历后打开弹窗）：

- **普通模式按就诊重新查询，限定模式按文书版本筛选。** 原生普通入口传就诊、患者、门住院类型等上下文，并按病历来源 `'4'`／`'13'` 列出候选。VTE 走宿主的限定范围扩展，使用 `documentIds` 和 `preselectedDocumentIds` 打开弹窗。用户在弹窗中选择并发起签名。内部 `signature(type='2', 操作类型=1, row)` 传单行时会把选中集重置为这一行。
- **医生/患者两条分支**：医生按钮 `signature('1',1)`、患者按钮 `signature('2',1)`，撤销用第二参数 `2`；批量共同走**锚点 155**，以 `shiYongCj: type` 区分医生/患者。**同意书的患者签字不能由医生 CA 替代**（患者手写板是独立分支）。
- **Promise 只表示弹窗结束，不表示逐份落库成功**：关闭弹窗会无条件 `resolve({message:'批量签名完成'})`；失败列表只用于质控通知范围，没有逐份成功/失败结果契约。需要「签哪几份/每份结果」的模块（如 VTE `documentSigner` 的 `documentIds`/`preselectedDocumentIds`）必须由宿主先扩展公用组件，不能假定现成支持文书数组。
- **单文书 CA 与批量是两套前置**：单文书先 `checkCaQianMingQX`（CA 启用判断）再 `checkQianMingHj`（探环境）；批量组件自身不复用这两项、交给锚点 155 执行——设备/CA 校验完整性要看锚点实现。

**2026-11-18 VTE 接入时新确认的批签组件 4 个具体缺陷（改公用组件前必读）**：

1. **新旧版本 ID 错位**：送签时已为文书分配新 `bingLiJlId`，但 `selectData` 行对象仍持旧 ID；插件返回后代码用新 ID 在 `selectData` 中查找，报 `TypeError: Cannot set properties of undefined`。修法：送签时记录新旧 ID 映射，回写按映射定位行（`index.vue:860` 附近）。
2. **医护签名明细参数错位**：`getQianMingJlParams` 构造签名明细时，操作类型被传进了代签人参数位置，导致操作者空/类型错。修法：第三参（代签人）留空、第四参传新增操作类型（`index.vue:869/1061` 附近）。
3. **限定范围选中行与实际送签版本可能不一致**：按文书族过滤分组时，命中组保留整行但实际签署取该行第一个版本；目标版本排第二时签错对象。修法：把送签版本落实到单份版本 ID，送签前再次校验实际送签集合在允许范围内。
4. **第二人签署产生新版本后，回读只查当前版本的签名记录**：医生先签、护士后审时，旧版本签名在新版本查不到 → VTE 判无医生签名不能打印。修法：按文书族（`xinZengShiBlJlId`）而非单版本查签名明细，跨版本只沿批签中间记录证明的追加关系回溯。

**Why**：该组件原本只支持「医生站按就诊打开勾选」场景，VTE 是首个接入限定文书范围/逐份回执的调用方；设计评审+代码 review 两轮才暴露这 4 个具体陷阱。

**How to apply**：改动 `batchCaSignature/index.vue` 或 `batchSignatureScope.js` 前先读对应行号源码；接入方需要逐份结果时，必须由调用方在宿主侧补充新旧 ID 映射与逐份回执适配，不能指望组件自身提供。

### 限定范围批签后刷新保留已签文书

用户发现签完刷新后，已签文书从批签弹窗消失。HIS 回读确认原版本已作废，同一文书族的新版本有效且签名已落库。弹窗仍按开窗时的版本 ID 筛选有效文书，漏掉了签后的新版本。

- 在 `batchCaSignature/index.vue` 逐份核对 HIS 回读。只有返回 `SIGNED`，文书版本、文书族和当前签名职工均吻合，才在刷新前用新版本替换 `scopeDocumentIds` 和 `scopePreselectedIds` 中对应的旧版本。维持原有患者、就诊和文书范围，未签成的文书保留原范围。逐份回执继续用 `sourceDocumentId` 对应原请求，用 `signedDocumentId` 携带签后版本。
- 回归走点签后的真实列表刷新方法。验证多份文书中只签一份时仍保留其他文书、已签状态可见且预选跟随新版本，以及限定仅一份时签完仍显示在弹窗内。2026-11-20 在 152 真实门户点开批签并核对了预选。该轮在业务写入前拦截请求，签后换版本与列表保留的证据仍来自脱敏接口数据重放。依据为会话 `01a1ee05` 第 19150、19225、19237、19419、23566 行。

### VTE 待写文书直接勾选与「医护签名」按钮

用户连续打回两版。第一版保留了弹窗，却要求逐份打开原件保存。第二版可以勾选文书，弹窗里仍只有「取消」。接入原生批签时需分别验证文书可选、签名按钮可用和实际落签。

- **版式在用户点签名时准备。** `batchSignatureScope.js` 先按限定版本 ID、本次住院、患者和有效状态筛选。已有正文及文书族 ID 的 VTE 评估单、出血评估和同意书，符合普通 RTF 条件时可在待写状态进入原生多选列表，当前评估单可预选。仅在用户发起签名后重新读取和核对所选版本。旧版锚点分支用 HIS RichEdit 为缺版式的原件生成 HTML，经文件存储及 PDF 转换送锚点 155。由原生批签保存签后新版本，确认成功后再调用文书完成接口。准备失败、取消或结果未确认时沿用实际回执。
- **按钮跟随真实的病历文书授权，不能从缓存上下文推断「无权限」。** `DfPermitButton` 默认按当前菜单查 `医生签名`；VTE 菜单缺按钮配置时会隐藏按钮，即使同一账号在原生「病历文书」已有授权。**中间版本**用 `scopedStaffSignaturePermission.js` 读公用弹窗缓存的应用/页签上下文（`/bingLiWenShu` 页签已授予本人的权限）兜底，缓存取不到就落到「缺少权限」——152 超级管理员被误报无权限，用户当场质疑「我授权的是超级管理员角色啊」。**正确做法**：打开弹窗时按当前登录人 + 工作站向 HIS **实时查询**授权（`3e561a74` 实时读取，其前身 `57b115eb` 沿用当前工作站权限），点击签名前再核一次；查询失败提示「授权读取失败」这类独立文案，**只有 HIS 明确返回拒绝才提示缺少权限**。行内和底部「医护签名」及点击处理共用这一判定。回归要覆盖：有授权可点、显式拒绝提示缺权限、接口读取失败提示读取失败、刚生成的未签行。
- **批签弹窗签名入口的最终口径＝一个「CA签名」按钮（2026-11-19 晚用户拍板，覆盖上一条中间口径）**。演进：先做 CA/锚点单入口被打回 → 补成「医护签名＋图片签名」两条入口 → 用户最终澄清「CA 签名就是图片签名或者文字签名，只不过没有调用第三方的 CA……只要一个 CA 签名的按钮就行了」，并要求照住院医生站「病历文书」的原生签名实现（`WenShuBase` 的 `isPic` 分流）。最终版：弹窗只保留**一个「CA签名」按钮**，按参数 `病历文书_图片签名启用` 分流——开启时取职工签名图插入所选文书，关闭时先做职工验证再批量写入姓名；两种方式都随签后正文保存并写 HIS 签名记录。已发布 152 并核对线上版本。续接时勿再按「两条入口」实现。
- **签名值空值也会传到入库层（2026-11-19 真机点签实证）**：批签构造签名明细时，图片/姓名签名未取到值仍会组出缺数据库必填字段的记录，签名记录落库失败（文书正文已保存、签名表写入被非空约束挡下）。修法：对照医生站单份签名（`WenShuBase`）的提交格式在病历库补齐原生签名字段，并用带同样非空约束的 PostgreSQL 验证写入与回读。
- **验收分别核对多选、按钮和回读。** 152 用户反馈证实了可勾选但按钮缺失；之后又分别暴露「缓存取不到→误报无权限」与「只有 CA 入口」两类问题。最终版已用真实 `DfPermitButton` 编译产物验证授权/拒绝两种渲染，用实际 HIS 文书控件 + 合成签名图验证连续签署与重开 RTF 显示（患者签名栏保持原样），并核对线上加载的批签分块。**152 门户当次连不上，真实账号点签与落库仍未复验**，汇报按此边界写。（其后 2026-11-19 晚已完成真实账号点签：暴露并修复签名记录空值入库缺陷，PostgreSQL 写入回读通过；批签弹窗同步收敛为单「CA签名」按钮，见上文最终口径。）依据为会话 `01a1ee05` 第 14740、15230、15573、15577、15836、16528 行及其后末段（16532–18810 行）。

### 批签弹窗「取消签名」：签前凭据按版本保留，两入口同一撤签事务（2026-11-19/20，会话 `01a1ee05`）

场景：用户要求批签弹窗能撤本人签名（区别于底部关闭弹窗的「取消」）。实现中暴露两层问题：原生批签的中间记录在下一次签署前会**覆盖上一份签名的凭据**；VTE 工作台原有撤签入口把已签正文原样写进替代版本，签名记录作废后**正文里签名图仍残留**（用户截图实锤：Wells-DVT 状态已清、正文仍有图）。

- **撤签语义 = 恢复签前原件 + 作废签名记录，同一事务**：撤本人最近一次签名时，用 HIS 保存的签前版本在病历库同一事务里恢复正文并作废对应签名记录；按 HIS 权限只处理本人签名，连续两次签署可按顺序逐次撤回。
- **每个签后版本保留自己的签前凭据**：中间记录按版本独立保存（勿复用单条「最新一次」记录），撤签按凭据恢复，保护未撤的已有签名与原件；并发重复撤签请求与写入失败须回滚。
- **两个撤签入口必须走同一条原生撤签事务**：调用方自建「把已签正文写进替代版本」式撤签必留正文残留。存量残留文书按 `dfhis-data-change-sql` 口径修复：恢复签前正文、保留历史版本与签名记录，修后同住院次复查清零。
- **入口边界**：普通病历批签继续走原有锚点 155；只有 VTE 医护批签入口启用 HIS 原生签名与「取消签名」。两入口已在 152 实点验证（普通批签确认调用到锚点 155），厂商插件实际落签未实测。

### 批签后自动生成病程：只对「本次新进入 RECORDED」的评估触发（2026-11-24，`64a7960`）

VTE 工作台「医护签名」完成并刷新读回后，对**本次新签**的评估逐份调 `POST assessment/progress-note/generate`（只传住院就诊作用域 + `assessmentId`；服务端读系统设置「自动生成病程」`progress-note-setting` 的 `templateCode`，经 `mb_shujubd` 取数生成）。首版 `cc7cd09`（11-23 晚）用例全绿，真实签名后却不生成病程，被测试回归打回（提交说明标「第 5 点回归」），次晨 `64a7960` 修复。两处根因都是「页面真实管线」与「手写口径/测试替身」不一致：

- **签名事实只认 `documentSignatureState(...).recorded`，不比对状态字符串。** 服务端回读是 `SIGNED`，进页面前经 `mapRevision` 归一为 `RECORDED`（`src/views/workbench/v25-model.mjs`）。首版 `collectProgressNoteTargets` 比对 `'SIGNED'`，真实管线里永远不命中。`UNKNOWN` / 未回读（null）是「无法确认」，既不算已签，也不能降级成未签。同一坑第二次（首次为 11-20 `05cdb84` 评估卡回显）。
- **目标 = 签名后 `RECORDED` 且签名前不是 `RECORDED` 的评估。** 签名前快照取 `handleSign` 刷新后的 `workspace.assessmentRevisions`。签名前已签的评估（含当前激活评估）不是本次新签名，不重复生成；不要「额外补入当前激活且已签的评估」，否则宿主取消或未签时会重复生成。批量签多张、或改签非当前量表时全部纳入。
- **BFF 一律用组件注入的 `vteHttp` 经 `createWorkbenchBff({ http })` 组装**（`this.realHttp()`）。`Workbench.vue` 没有 `this.bff` 成员；首版传 `bff: this.bff`，`triggerProgressNotesAfterSign` 遇到空依赖直接静默返回，签名回读文案照常显示，看不出病程没触发。审核登记、撤签、病程三条写路径同一组装方式。
- 每份生成前后核对 `isContextCurrent()`，患者/就诊切换即中止；生成失败只进提示文案，不影响已陈述的签名回读结果。非住院就诊、缺 `assessmentId` 在客户端直接拒绝（`VTE_WORKBENCH_NODE_INPATIENT_ONLY` / `VTE_WORKBENCH_MISSING_ASSESSMENT`）。

**How to apply**：做任何「签名后联动」（审核登记、病程、打印门禁）前，先确认签名状态值是否经 `mapRevision` 归一，判定统一调 `documentSignatureState`，不在业务模块另写状态字符串。新增工作台写路径时先核对该 handler 实际持有的依赖（`Workbench.vue` 里搜 `realHttp`），不要假设存在 `this.bff`。回归写法见 `dfhis-frontend-unit-test-guide`「例外仓：df-web-vte 的 Node 内置 test runner」节的「夹具取映射后的页面真实枚举」条。

**证据与边界**：来源＝DFHIS-32963「第 5 点」回归提交 `64a7960` 的提交说明＋代码复核（`src/views/workbench/document-actions.mjs` 的 `collectProgressNoteTargets`/`triggerProgressNotesAfterSign`、`Workbench.vue` 的 `handleSign`、`src/adapters/workbench.bff.mjs` 的 `generateProgressNote`）＋ `tests/unit/workbench-progress-note.test.mjs`；提交自述 `npm test` 855/855、构建通过。评审未执行测试；152 发布与真实门户点签后病程落库未核实；服务端生成实现与幂等（回包 `alreadyExisted`）口径未复核。

### 签名锁定与工位角色（2026-11-24，`a0b7e45` #23 → `d89a80f` → `062e6d3` #29/#30）

场景：VTE 工作台同一份评估上分医生签名与护士签名/审核两个角色，页面可能开在医生站或病区护士站。测试连续打回：护士站在「医生已签、护士未签」时误显「取消签名」（#23）；同一管理员账号在医生站签完切到护士站仍误显（`d89a80f`）；护士先签后医生站被误锁（Review #1/#2）；HIS CA 已签但页面仍可编辑保存（#29）；护士站顶栏出现医生签名按钮（#30）。

错误做法：

1. **签名事实里有当前登录人工号就判「本人已签」（按 `actorId` 跨角色兜底）。** 同一账号（如 CS系统管理员）两个工位都能登录，医生站签完切到护士站就被当成护士已签。
2. **只看 `revision.state === 'signed'` 或 VTE 回执判锁定。** HIS CA 签名回读 `documentSignature.state === 'RECORDED'` 时，VTE 状态机可能仍是 `draft`、`signatureReceipts` 为空，页面看着能改，后端门禁拒绝后刷新还原。
3. **把「HIS 有签名记录」直接当成「医生已签」。** 仅护士 CA 签名时事实全是 `actorRole: 'nurse'`，医生站因此被锁、显示不了「签名」。

正确做法（`src/views/workbench/display.mjs`、`src/views/workbench/v25-model.mjs`、`src/views/Workbench.vue`）：

1. **角色只认宿主上下文** `context.workstationRole`（`'nurse'`，否则一律 `'doctor'`），不在前端按登录人或页面推断。
2. **锁定** `isRevisionLockedByDoctor(revision)`：VTE 快照已签（`state === 'signed'` 或有 `role === 'doctor'` 的回执）→ 锁；或 HIS 回读 RECORDED 且签名事实**不是全部** `actorRole === 'nurse'` → 锁。锁的是该修订的编辑与保存（`AssessmentTabs.vue` `activeSigned` → `activeReadonly`），不锁新增草稿和审核。
3. **本工位是否已签** `hasRoleSigned(revision, { workstationRole })`，`signatureActionState` 的 `locked` 按它走：
   - 护士站：护士已签（回执，或 CA 事实 `actorRole === 'nurse'`）或已审核（`review.reviewedAt` / `review.status === 'reviewed'`）才算已签；医生已签不算。
   - 医生站：`isRevisionLockedByDoctor` 为真即已签；HIS 未回读 RECORDED 且快照未签＝未签；RECORDED 但全是护士签名＝未签。
   - 未传工位角色时回落 `RECORDED || 快照已签`。
   - 入参 `actorId` 保留但不参与判定，**不要加回任何按工号的兜底**。
4. **工位分工**：医生站＝签名/取消签名，不显示「审核」；护士站＝顶栏不出签名/取消签名按钮（`v-if="workstationRole !== 'nurse'"`），只留「审核」，护士站的 `handleSign` 直接转 `handleReview`（调后端审核接口落 `vte_pgrz` REVIEW 行，不弹医生 CA 窗口）。
5. **签名人展示** `getRevisionSigners(revision)`：合并 VTE 回执（须有 `signedAt` 或 `verificationState === 'verified'`）、HIS CA 签名事实（仅 RECORDED 时）和护士审核记录；CA 姓名可补齐只有工号的回执。左侧节点用 `getGroupSigners(group)` 分别聚合医生、护士签名，缺位显示「—」。

回归判据：`tests/unit/vte-issues-19-23.test.mjs`「Issue 23」（医生已签护士未签 → 护士站 `locked=false`；同工号 `DOC-1` 切护士站仍 `false`；护士签后 `true`）、`tests/unit/vte-issues-24-26-regressions.test.mjs`「Review #1 & #2」（仅护士签名 → 医生站 `locked=false`；CA 姓名补齐）、`tests/unit/vte-issues-27-35-regressions.test.mjs`「#29」（RECORDED 且 `state: 'draft'` → `activeReadonly === true`）与「#30」（两处 `v-if`）。夹具写法（必须含同一账号两种工位）见 `dfhis-frontend-unit-test-guide`「角色类判定的夹具必须含『同一账号、两种工位』」条。

证据与边界：来源＝DFHIS-32963 测试反馈提交 `a0b7e45`、`d89a80f`、`062e6d3`（标题取自 `.git/logs/HEAD`）＋ HEAD `5c293e9` 源码复核＋回归用例文本；评审无 transcript、未执行测试，152 发布与真实门户验收未核实。

## 归档口径（配套）

归档是**病案级**不是评估级：`winbff-linchuangzy/bingAnGl/bingLiGd` 按 `bingRenZyIdList` + `keShiId` 批量归档整份病案。单份文书/评估单的"归档"按钮应复用该病案归档，不要新建评估级归档端点；医嘱写入走 `lc-zhuyuan/bingRenYz`（不是 `agg-zhuyuanyz`，后者只读价格）。

## 缺口/待确认（复用前先核）

- `getQianMingParams` 组装细节（`dtoCAQianMingParam.bingLiJlList` 字段）在 `WenShuBase.js`/`RichEditBase.js`，接入前照抄其文书分支。
- 子应用是否在 WinForm 壳内决定通道：壳内可 `caSignData4Winform`，壳外只能 `executeAnchorPluginAction` 锚点通道——锚点通道是否需壳内插件运行时待确认。
- `df-web-signature-service` 是 AI 语音/模板服务，**与 CA 电子签名无关**，别认错。
- **152 表存在性口径**：`df_bingli.ca_qianmingxx_ws` 与 `df_bingli.ca_qianmingjl` 两张表都存在；只读账号直接查 `ca_qianmingjl` 会 `permission denied`——这是授权问题，不是缺表，别据此判「签名记录表未建」。

## 签名摘要列 `qianmingyzhash` 超长：纯 DDL 扩容为 text（DFHIS-33333，2026-11-26）

- **场景**：宁远县人民医院使用深圳小信科技/医信签 CA，医嘱提交等 CA 签名落库报 `value too long for type character varying(200)`。CA 客户端在 `hashValue` 里回传的不是摘要，而是完整 RFC 3161 / 国密 SM2 可信时间戳响应报文（单次 2572 字符，换证或多级证书链可能超过 4096），而 6 张 `ca_qianmingxx_*` 表的 `qianmingyzhash` 列是 `varchar(200)`。
- **表职责区分（勿与 `ca_qianmingjl` 混淆）**：全产品仅有 6 张按业务域拆分的 CA 签名信息表（均含 `qianmingyzhash` 列）——`df_lc_zhuyuan.ca_qianmingxx_zy`、`df_lc_menzhen.ca_qianmingxx_mz`、`df_bingli.ca_qianmingxx_ws`、`df_jj_zhuyuan.ca_qianmingxx_ba`、`df_yaokufang.ca_qianmingxx_ykf`、`df_yiliaogl.ca_qianmingxx_ylgl`；上文三层结构表中的 `ca_qianmingjl`（`CaApi.saveAllQianMingJl`）是签名记录日志表，与 `ca_qianmingxx_*` 同事务落库、职责不同，并非命名矛盾。
- **正确做法**：纯数据库变更——6 张表的 `qianmingyzhash` 统一 `ALTER TABLE IF EXISTS <schema>.<table> ALTER COLUMN qianmingyzhash TYPE text;`，前后端零改动。按 `dfhis-data-change-sql` 坑 9（本单 v1→v2 Code Review 返工实证）：①6 表分属 6 个独立 owner，脚本头部须注明超管（`postgres`）或分 schema owner 执行与低峰期 `ACCESS EXCLUSIVE` 锁提示；②`ALTER TABLE IF EXISTS` 对未部署的可选 `df_yiliaogl` schema 返回 NOTICE 跳过不中断（PG 14.8 / 13.23 实测）；③文末只读校验查 `pg_attribute` + `pg_class` + `pg_namespace`（`format_type(a.atttypid, a.atttypmod)`），不要查 `information_schema.columns`（非超管账号在 `local-152` 实测会静默漏掉 `df_yiliaogl.ca_qianmingxx_ylgl`，由 5 行补齐到 6 行）。不要按院区改成更大的 `varchar(n)`——厂商报文长度不固定，会复发（推断，工单未评估此方案）。
- **改动前只核三件事**（只读即可，本单实测口径）：①全仓只有上述 6 张 `ca_qianmingxx_*` 实体表，JPA Entity 与 `df-his-api` DTO 的 `qianMingYzHash` 均为无长度注解的 `String`，前端 `df-web-yewugymk/src/components/caHelper/utils/index.js:858,885` 直接透传、无截断或长度校验；②`pg_attribute` 查列型——`local-152` 6 张表齐全，`local-standard` 只有 5 张（不含可选的 `df_yiliaogl`），全库无第 7 张含该列的表；③`pg_depend`/`pg_rewrite` 视图依赖 0 行、`pg_indexes` 索引引用 0 行，改类型无阻塞。
- **验收**：目标库执行后按脚本末尾 `pg_catalog` 只读 `SELECT` 核对全部已部署表 `column_type = text`，再在用医信签/小信 CA 的院区复验住院医嘱等签名落库。
- **边界**：已核读交付脚本 `DFHIS-33333/sql/ca_qianmingyzhash_to_text_v2.sql` 与 `PRD_AND_CODE_ANALYSIS.md`（状态 `ready_to_verify`），未连库、未核云效远端附件；宁远现场执行结果未回传。CA 客户端摘要语义或转存 OSS 是留待后续的优化项，不在本次范围。

## 关联技能

- `dfhis-vte-workbench-score-authority`（VTE 多量表节点模块文书/签名隔离与防 `liveScaleResults` 覆盖丢失，`64eb707` → `dd55f0f`）
- `dfhis-wenshu-signature-dialog`（签名格弹窗归属/回车，交互层）
- `dfhis-cross-app-patient-context`（qiankun 跨子应用 props/宿主注入范式）
- `dfhis-richedit-qiankun-sandbox`（qiankun 沙箱对外部脚本全局变量的坑）
