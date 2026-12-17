---
name: dfhis-menzhenysz-post-save-print-hang
description: 门诊医生站点「完成 → 确定」后已弹「保存成功」、自动打印段卡死（全屏「拼命加载中」与「确定」转圈数分钟、零报错、不出纸）的判别口径与修法。覆盖多张检查申请单 Promise.all 并发冲撞旧桌面壳 DF.HIS.Launcher、pdfDfPrint 弹窗回调覆写与轮询重试雪崩、GetWinfomDataAsJson 壳通道无超时、隐藏态二次导出无超时、保存后收尾被打印锁死；修法＝串行（调用方逐份 await ＋ pdfDfPrint 实例 FIFO）＋有界（导出 15s／壳通道 60s／本地轮询 75 次与 18s／保存后打印 45s）＋服务端 html2pdfByFile 兜底 ＋ runPostSavePrint 收尾隔离。来源 DFHIS-33514（2026-12-10 宁远县人民医院，未合发布线、现场未复验）。触发词：打印卡死、拼命加载中请稍后、保存成功后遮罩不消失、确定按钮一直转圈、打印超时、pdfDfPrint 串行、检查申请单打印卡住、导引单打印、自动打印、confirmLoading 不复位、桌面壳打印通道超时。
---

# 门诊保存成功后自动打印卡死（并发冲撞旧壳 + 无界等待）

来源：DFHIS-33514（宁远县人民医院，客户诉求 `ORIGIN-11922`）。2026-12-10 交付，状态 `开发测试`，交接打印模块负责人；**未合任何发布线、现场未复验**。

- `df-web-menzhenysz`：宁远客户线 `release_2.15.3_SP20_261013_ny` → `feature-DFHIS-33514`，提交 `980a5ff6`
- `df-web-yewugymk`（业务公用模块）：`release_2.15.3_SP20_261013` → `feature-DFHIS-33514`，提交 `c52960f7`

证据等级：单测级。该单自述：`outpatientPrintConvergence.spec.js` 红测 9 失败/2 通过 → 11/11，全量 Jest 73 套件 753 用例通过；`tests/print/pdfPrintConvergence.test.js` 红测 → 7/7、零 `unhandledRejection`；两仓 `yarn build` 退出码 0（评审未复跑，只读了两份测试的用例标题）。下文标「已核」的是评审在工位源码直读到的，其余来自该单 PRD 与交付说明。

## 场景与分流判据

门诊医生开完检查点「完成」→ 第 1 步确认检查申请单「下一步」→ 第 2 步勾选单据「确定」。约 14 秒后弹出绿色「保存成功」，随后全屏「拼命加载中请稍后......」与「确定」按钮一直转圈，3 分半钟以上零报错、零打印窗口。

**先看「保存成功」是否已弹**：已弹说明病历与医嘱已落库、接诊锁已释放（患者其实已可缴费），卡的是之后的自动打印段。不要从后端保存接口、SQL 查起，也不要按下面两个同院单处理。

| 现象 | 分流 |
| --- | --- |
| 保存前卡在「病历组装中」 | `DFHIS-33283`，还没走到打印链 |
| Win7 WebView2「错误代码: Out of Memory」崩溃 | `dfhis-menzhenysz-print-memory-leak`（内存泄漏） |
| 已弹「保存成功」后才卡住、不出纸 | 本页 |

## 根因链（5 段叠加，单修一段不够）

自动打印的清单来自参数【诊间_病历自动打印】（`canShuList` 里的 JSON 数组，按 `DAYINLX` 分门诊病历、导诊单、检查/检验申请单、西成处方、草药处方、导引单、收费单等），由 `printMzBl` 逐项执行，每类是否真打由第 2 步的勾选状态决定（已核导引单、门诊病历两例）；入口在门急诊医生站主页面 `handleConfirm`，按参数【门诊病历_完成接诊是否关闭病人Tab页】分两条分支（已核）。

1. **多单并发冲撞**：`jianChaSqdTabs.print` 用 `Promise.all` 并发打多张检查申请单，`printMzBl` 里的导引单/导诊单/收费单又未 `await`；公用模块 `pdfDfPrint` 没有实例队列，多份同时进入单例 `ywgy-print`、同时调壳的 `ReportPrintPdfByHtml`，并覆写 `PrintListDialog`/`DialogIframe` 上的 `this.resolve`/`this.reject`——后到的覆盖先到的，先到的 Promise 永久孤悬。旧桌面壳 `DF.HIS.Launcher 2.1.1.0` 没有队列化 PDF 生成器，更易撞车（该单自述，评审未核壳源码）。
2. **隐藏态二次导出无界**：第 1 步 `getBingLiData` 刚导出过申请单版式 HTML，切到第 2 步后组件被 `v-show` 隐藏，`print()` 再向隐藏编辑器要 `getPreviewHtmlAsync`，无超时、无空值防护，控件不回调就永久挂起。
3. **永久不返回点**：`getGeXingHuaPz`/`checkDaYinJi` 是无 `try/catch` 的 `new Promise(async …)`；`sendNativeHostMsg` 只有 `DfWebView.sendMsg` 带超时，旧壳走的 `GetWinfomDataAsJson`/`GetWinFormDataAsJson` 没有超时；并发首载 `ywgy-print` 时后到的调用见 `usedCompList` 已含该组件名，直接跳过 `getLoadState`，`$nextTick` 回调里也没有 `try/catch`。
4. **轮询重试雪崩**：本地取 PDF 用 `getPdfContentWithRetry(config, 2, 3000)`，对同一个 `filePath` 轮询 2 轮 × 200 次（约 86–115 秒），末次拿到非法短 base64 不抛错；外层 `pdfDfPrint` 再递归 `MAX_RETRY_COUNT = 3`，合计 4 轮、静默 6–7.5 分钟，还延误了服务端 `html2pdfByFile` 兜底（修复前数字为该单自述）。
5. **保存后收尾被打印锁死**：`handleConfirm` 保存成功后把全屏 `resLoading` 与弹窗 `confirmLoading` 无上限绑在 `await printMzBl(...)` 上；打印抛错会被报成「操作失败，请重试」（实际已保存）；`jieSuanDialog.handleConfirm` 正常结束路径漏复位 `confirmLoading`。

## 修法：串行 + 有界 + 兜底 + 收尾隔离

- **错误做法**：加大轮询次数或重试轮数「等它打出来」；只在调用方加超时；只改其中一个仓。
- **正确做法**：四条规则都要有。

| 规则 | 落点与口径 |
| --- | --- |
| 串行 | 调用方 `jianChaSqdTabs.print` 改 `for…of` 逐份 `await`，单份失败只记名并提示、不阻断其余；公用模块 `pdfDfPrint` 顶层调用按实例 FIFO（`_pdfDfPrintQueue`），内部重试 `retryCount > 0` 直接执行不再入队，避免自锁；`printMzBl` 的导引单等改为 `await` 并在 `finally` 复位 loading |
| 有界 | 富文本导出 `getPreviewHtmlAsync` 默认 15s（`PREVIEW_HTML_DEFAULT_TIMEOUT_MS`），已有缓存时 5s；壳通道统一 `withHostTimeout`，默认 60s；本地 PDF 轮询 75 次与 18s 墙钟双封顶、只跑单轮；`pdfDfPrint` 的 `MAX_RETRY_COUNT` 降到 1；保存后自动打印整体 `runPostSavePrint` 默认 45s |
| 兜底 | 本地超时、非法 PDF、壳返回失败且带 `htmlContent` 且 `printType !== '4'` 时，立即切服务端 `getPdfBase64ByServe`（`html2pdfByFile`）；用户取消选打印机不重试 |
| 收尾隔离 | 保存成功后的打印用 `runPostSavePrint` 包装，超时或异常只提示「就诊已保存成功，但部分单据打印异常或超时，请稍后手动补打」，必关全屏遮罩、`finally` 复位 `confirmLoading`、继续刷新与收尾；超时后迟到的 rejection 要吞掉 |

三个容易踩的实现点：

- `pdfDfPrint` 的「本地超时 → 服务端兜底」分支靠错误文案 `本地打印服务响应超时` 触发，改 `withHostTimeout` 的文案会让兜底静默失效。
- 页面传入的是 `{ timeoutMs: this.postSavePrintTimeoutMs }`，但仓内没有定义这个属性，实际走默认 45s；要按现场调时长，在页面或混入里定义它即可。
- 评审推断（未实测）：18s 是每次轮询之间的墙钟检查，单次壳调用自身最长 60s，真正的硬上界是保存后的 45s 总时限。

## 移植与合线

- **两仓同批合**。只合医生站仓（串行＋超时）能消掉大部分症状，但公用模块的并发首载竞态与壳通道无超时仍在；只合公用模块时，调用方仍并发、遮罩仍锁死。
- `df-web-yewugymk` 是全院打印入口：队列化后多单改为逐张出纸，前一张慢会顺延后面的。评审只核了 PDF 链（`pdfDfPrint`），`print()` 入口的锐浪/MagicReport 分流（`printByReportSDK`）未核；带这两类改造的线合入前，先对 `App.vue`、`components/print/index.vue`、`utils/nativeHost.js` 三个文件做只读预检。
- 与 `dfhis-menzhenysz-print-memory-leak` 的口径不冲突：那边「`pdfDfPrint` 重试不是内存泄漏源」仍然成立；在本页它是卡死时长（6–7.5 分钟）的放大器。两个症状，不要互相套用。

## 现场取证与判据

- 录屏时间线按「点确定 → 全屏遮罩 → 保存成功 → 卡住时长」四点记，卡住起点在「保存成功」之后才归本页。
- 核桌面壳版本别只看主程序：`updateFiles` 里可能躺着未生效的新包，同版本号也不保证同实现，见 `dfhis-domain-external-api` 的 `dfhis-launcher-real-shell-verify` 与 `dfhis-company-environment` 的 `win7-webview-performance`。
- 桌面壳 `Logs/`（GB18030）按「保存成功」时刻对齐；客户端 `%systemdrive%\模板Pdf\{时间戳}.html` 的落盘份数可判断走到了哪一步（取证法见 `dfhis-yiji-jiancha` 的 `dfhis-jianchasqd-print-chain`）。
- 待现场判据：多张检查申请单＋门诊导引单连续点「完成 → 确定」逐张出纸、遮罩自动关闭；拔打印机或制造壳异常时，在超时窗口内释放遮罩并提示已保存可补打。

## 评审清单（同类改动）

1. 有没有 `new Promise(async …)` 没包 `try/catch`？
2. 每个 `await` 有没有超时，或上层有没有总时限？
3. 并发调用会不会覆写单例或弹窗上的 `resolve`/`reject`？重入 `open` 与 `beforeDestroy` 有没有收敛前一个 Promise？
4. 保存成功后的任何失败，会不会被报成「操作失败」？
5. 队列内的递归重试会不会再次入队造成自锁？
6. 超时后迟到的 rejection 有没有被吞掉（零 `unhandledRejection`）？

## 证据边界

- 评审直读（工位源码，提交后状态）：两仓工位 reflog 各 1 条 `commit:`，SHA 与该单记录一致；`src/utils/postSavePrintGuard.js` 全文；`print/index.vue` 的 `getPdfContentWithRetry` 与 `pdfDfPrint`；`nativeHost.js` 的 `withHostTimeout`/`sendNativeHostMsg`；`App.vue` 的 `ensurePrintComponentLoaded`/`getLoadState`；`jianChaSqdTabs.print` 的串行循环、`jianChaSqdCom.print` 的缓存回退；`moBan.js` 的导出超时；门急诊页 `handleConfirm` 两条分支；`jieSuanDialog` 的 `finally` 复位；`printMzBl` 导引单分支的 `await`；`PrintListDialog`/`DialogIframe` 重入时丢弃前一个 Promise 的命中行；两份新测试的用例标题。
- 该单自述、未复跑：红绿与全量测试数字、构建退出码、推送与云效回读、交接。
- 未核：修复前的轮询与重试数字、`printMzBl` 导诊单与收费单两处的改法、`getGeXingHuaPz`/`checkDaYinJi` 的异常捕获、桌面壳「2.1.1.0 无队列、2.2 才有」的说法、与同仓其他在途单的合线冲突面；工单目录未见独立评审落盘件。
