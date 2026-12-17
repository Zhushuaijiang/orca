# 门诊医生站接诊/打印链路内存泄漏（WebView2 Out of Memory）

来源：DFHIS-33488（宁远，`df-web-menzhenysz` 客户线 `origin/release_2.15.3_SP20_261013_ny`，2026-12-09 交付 `feature-DFHIS-33488` 单条提交 `f145c112`，13 文件 `+1509/-56`，状态 `ready_to_verify`、`runtime_ui: not_verified`）。

证据等级：单测级证据（基线红测 13/13 失败、修后 12 套件 134/134 通过），未在 Win7 现场复现原始 OOM，不能据此断言是现场唯一根因。本页收该单 `CONTINUITY.md` 与 `delivery-comment.md` 记录的事实；逐文件改法细节以工单目录 `DFHIS-33488/` 和提交 `f145c112` 为准。

## 场景
Win7 + 旧桌面壳 `DF.HIS.Launcher 2.1.1.0`，门诊接诊与完成打印单据过程中 Edge/WebView2 报「错误代码: Out of Memory」。截图是 WebView2 渲染进程 OOM，先排除后端/SQL，不要从微服务查起。

## 排查口径（先排除已修项，再动手）
- **错误做法**：看到打印卡死/内存上涨就去改 `df-web-yewugymk` `pdfDfPrint` 重试或 `df-web-main` `logUtils.js` 日志。
- **正确做法**：先核客户线基线。SP20 已有 `MAX_RETRY_COUNT=3` 且 `htmlContent: ''`、`debouncedAddLog`，两者都不是泄漏源；`src/components/MenZhen/js/utils.js` `mergeImage` 全仓零调用。
- **易误判**：`bingLiCom`/`cmpTiZhen` 里的 `activePatient` 不是实时共享的 Vuex 引用——混入 `menZhenPatientInit` 在本地 `cloneDeep` 出快照 `activePatientTemp`。真实错配是患者镜像晚于 `mounted` 到达，`bind*undefined` 被永久留在快照里；非患者路由/覆写同理会滞留。

## 4 类确定性泄漏定位表（来源：该单 `delivery-comment.md` §2，按交付说明与单测，未实机复验）

| # | 泄漏类 | 落点 | 修法要点 |
|---|---|---|---|
| 1 | 回迁患者壳延迟退役 | `src/App.vue`、`src/components/base/bingRen.vue`、`src/store/modules/config.js` | 关闭患者壳先登记 `pendingRetireKeys`，等 `$router.afterEach` 离开该 `patientKey` 后再 `retirePatientShell`，防止门户 `nextTick` 跳转前重渲染造成 `keep-alive` cache miss 重建孤儿患者壳；`SET_KEEP_ALIVE_LIST` 加浅比较，未变不换引用 |
| 2 | 全局 `$bus` 事件滞留 | `src/components/MenZhen/bingLiCom.vue`、`src/pages/menZhenBl/components/cmpTiZhen.vue` | `mounted` 记录实际注册的事件名（`_bound*Event`），`beforeDestroy` 按原事件名精准 `$off`；机制见上「易误判」 |
| 3 | `Df.RichEdit` 打印/预览生命周期 | `bingLiPrintPreviewCom.vue`、`jianChaSqdCom.vue`、`src/pages/kaiLiZm/components/zmsPrintPreview.vue` | 硬编码编辑器 `id` 改每实例唯一；`initEditor` 单飞；每个 `await`/`.then` 之后判组件已销毁与 `!this.editor`；写全局 `bingLiPreviewCache` 前校验组件仍持有模板；`dispose()` 各自 `try/catch` 并清空大对象引用 |
| 4 | 调试用全局引用 | `cmpJianChaCz/jianChaCzModel.js`、`cmpXiChengCfNewTemp/cmpXiChengCfNewDxTableMixins.js` | 移除 `window.dxTable`/`window.dxTableRef`，延迟回调补销毁守卫 |

- **平台侧旁证（该单未改）**：`df-webbrowser` 未显式传 `--js-flags="--expose-gc"`；`df-web-main` 的 `clearMemory` 依赖 `window.gc`、只覆盖系统 `10`/`12` 不含门诊 `04`、阈值 `> 3GB`，门诊端不会触发。Win7 32 位走 `webview2_108/x86`，渲染进程硬上限约 1.4–2GB。前端与客户端都升级后仍缓慢涨内存时另单评估。
- **多发布线合入提示**：按该单交付说明，客户线 `SP20_261013_ny` 缺共享三线（`SP20`/`15.3`/`RC_2.16.1`）已有的 `46c46f989`（延迟退役 5 个文件），修复提交里含这段回迁；合入共享三线时只挑其余文件与新增单测 `outpatientMemoryLeakCleanup.spec.js`，不要整条 cherry-pick（分支本就从宁远线切出，合宁远线不受影响）。评审未在 git 上复核该片段归属。

## 缺陷模式（独立聚焦评审第 1 轮 NEEDS_FIX 打回，第 2 轮清零）
- 病历打印预览 `bingLiPrintPreviewCom`：销毁与异步回调存在竞态，迟到的回调污染全局 `bingLiPreviewCache`（P1）。
- `zmsPrintPreview`：异步回调缺 `!this.editor` 守卫（P1）。
- `setMoBanData`：Promise 的 `this.resolve` 可能二次抛错（P2）。
- `bingLiCom`：`editor.dispose()` 缺 `try/catch`，一个编辑器销毁失败会中断整批清理（P2）。

同类需求评审清单：
1. 组件销毁后仍可能触发的回调（定时器、Promise、事件）是否逐个判销毁？
2. 模块级/全局缓存会不会被已销毁组件的迟到回调写入？
3. `dispose()` 是否容错，避免中断后续清理？

## 验证套路
- 先写红测 `outpatientMemoryLeakCleanup.spec.js`（修复前 13/13 失败），修后跑全量 Jest（12 套件 134 用例）+ 纯 Node `tests/base/bingRenKeepAliveKey.test.js` + `yarn build` 退出码 0（Node 22 / Yarn 1）。
- 临时 `node_modules` 软链与 `dist/` 用完即清，`public/config.json` 还原后再提交。
- 页面效果未实机验证：交付时只推了 `feature-DFHIS-33488`，未合入任何发布线；待办顺序是开发测试环境主路径复验（连续接诊/切换/关闭 10–20 位病人后内存趋稳）→ 合入宁远线 → 现场补核 Win7 位数与客户端编译日期。
