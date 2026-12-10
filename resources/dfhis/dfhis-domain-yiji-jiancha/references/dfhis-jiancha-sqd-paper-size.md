---
name: dfhis-jiancha-sqd-paper-size
description: 排查/修改 DFHIS 检查申请单与医嘱打印→申请单的打印纸张不生效（选 A4 打出 A5、纸张与文书页面不同步、批量打印混合纸张、按申请单原始大小默认勾选）时使用。覆盖 RichEdit paperSize 应用链、浏览器/壳双分支打印、参数【申请单_批量打印默认纸张设置】口径。触发词：检查申请单打印纸张、A4 A5、纸张不对、按申请单原始大小、按申请纸张、批量打印默认纸张、paperSize、printDocument、PrintMode.Pdf、pdfDfPrint、@page size、jianChaSqdBatchPrint、yiZhuJianChaSqdDialog、jianChaSqd、医嘱打印 申请单、DFHIS-32807。
---

# 检查申请单打印纸张（A4/A5）链路与参数口径

来源：DFHIS-32807（2026-10-19~20 会话，152 环境实测通过：A4/A5 选择后 PDF 输出尺寸与预览均正常，四条版本线交付）。

## 症状定界

- 界面选了 A4 模板，打印出的 PDF 仍是 A5；选 A4/A5 输出都一样。
- 或：批量打印混合 A4/A5 申请单时被统一成同一纸张输出。
- 先确认是哪个入口（见入口矩阵），再核【申请单_批量打印默认纸张设置】参数现值（如 152 = `A5|双面水平打印`，界面默认选 A5 属参数行为，不是缺陷）。

## 根因（已实证）

1. `section.paperSize` 只是纸张类型枚举；`getObjectKeyV2(PaperSize, section.paperSize)` 只读出名称，**不会重设文书页面实际宽高**。`|| 11` 默认 A5 不是根因，别往默认值上修。
2. 弹窗选择的 `this.pageType` 原来没有写回文书各节：浏览器分支直接 `this.editor.printDocument()`，选择完全没用上；壳分支只传纸张参数、不同步文书宽高。
3. **批量入口返工（2026-10-20）**：用户从 F9「医嘱打印→申请单」选择原始大小时提示「请用专用浏览器打开」，同入口 A4/A5 可预览。错误做法是用右键「查看申请单」的通过结果代替批量入口验收；实际 `yiZhuDy.vue#printShengQingDan` 原始模式直接调用壳接口，且异常分支只报错，没有 A4/A5 分支的预览回退。证据：需求工作区 `DFHIS-32807/batch-browser-release/report.md`，补修提交 `1b22d6a22`（RC 对应 `f40d20224`）；正确分流见下文第 5 项。

## 修复口径

打印前、在浏览器/壳分支判断**之前**统一执行：

1. 明确选择 A4/A5 时，对文书每一节 `section.paperSize = PaperSize[this.pageType]`，让控件重新计算实际页面宽高（保留横向设置）；选择「按申请单原始大小」时保留实际 `pageSize`，按宽高识别纸张，不依赖可能与宽高不一致的 `paperSize` 枚举（9=A4、11=A5）。未选纸张的 A4 模板、横向 A5 模板都曾因枚举漂移打错纸。
2. 浏览器分支：`this.editor.printDocument(Df.RichEdit.PrintMode.Pdf)`——PDF 打印模式才吃页面尺寸。
3. 壳分支：导出 HTML 显式 `@page { size: A4 portrait; }`，并 `pdfDfPrint({ htmlContent, pageType })` 同步传纸张参数，保证文书布局、HTML 页面尺寸、纸张参数三者一致。
4. 批量混合 A4/A5：逐张按各自申请单的纸张尺寸处理，不能统一成一个 paperSize。
5. F9 批量原始模式先判断 `window.top.chrome?.isDfHisLauncherStart`：无 `chrome` 或标志为 false 时逐项调用 `printJianCha` 打开既有预览并传入 `ORIGINAL_PAPER`，不能调用依赖专用壳的 `printPdfByWenJianBatch`。发起预览处保持待回写 ID 列表为空，打开、取消或预览失败均不能标记已打印；真正打印由对应入口处理。壳模式才逐份调用批量接口，并只回写成功项。不要把此规则扩成所有 PDF 路径均不回写：`jianChaSqd.vue#printEditors` 的直接 PDF 路径另按已完成项处理。

## 打印入口覆盖矩阵（df-web-zhuyuanysz）

以下路径以 `src/pages/` 为根；「已修改」范围依据会话末段 2026-10-21 核查的需求分支 `f46fd1220`，不代表所有同名打印页都已改造。

| 入口 | 文件 | 该版本未配置时的纸张回退 |
|---|---|---|
| 医嘱打印/F9→申请单，批量发起方 | `bingRenTabs/yiZhuKaiLi/dialog/yiZhuDy.vue` | `ORIGINAL_PAPER`，已修改 |
| 医嘱列表打开的申请单文书弹窗 | `bingRenTabs/yiZhuKaiLi/dialog/yiZhuJianChaSqdDialog.vue` | `ORIGINAL_PAPER`，已修改 |
| 开立检查后申请单弹窗 | `bingRenTabs/yiZhuKaiLi/dialog/jianChaSqd.vue` | `ORIGINAL_PAPER`，已修改 |
| 独立检查申请单批量打印页 | `jianChaSqdBatchPrint/index.vue` | 仍为 `paperSize: 'A5'`（:244），未接上述公共解析器 |

**技能勘误（2026-10-21，DFHIS-32807）**：旧技能把独立批量页算入「三个已修改入口」，遗漏真正发起 F9 批量的 `yiZhuDy.vue`，并误称各入口默认已统一。正确做法是检索参数全部消费方，核对调用方→弹窗→打印分支；先核实入口和分支版本，再陈述覆盖范围。独立批量页的参数历史为 DFHIS-17601（2024-02-01，febb53718）；医嘱打印参数历史为 DFHIS-18158（2024-02-21，af709811e）；`jianChaSqd.vue` 为 DFHIS-18147（2024-04-09），不要把历史接参时间当作本轮完成证明。

## 参数【申请单_批量打印默认纸张设置】

- 2024 年就存在的老参数，DFHIS-32807 未新增参数；值格式 `纸张|打印方式`，如 `A5|双面水平打印`。
- 新增选项 `按申请纸张`：参数配它时界面默认勾选「按申请单原始大小」。
- **默认值须按层和入口解释**：前端读参请求未给该参数传 `defaultValue`，不能据此前端代码断言数据库初始化默认值。公共函数 `jianChaPaper.js:getDefaultPaperSetting(value, fallback = 'A4')` 的形参默认虽为 A4，三个已修改入口都显式传入 `ORIGINAL_PAPER = '按申请纸张'`，因此未配置/空值/不识别值时有效回退为「按申请单原始大小」；有效 A4/A5 配置仍优先，用户临时选择覆盖初始选择。独立批量页仍回退 A5，见入口矩阵。
- 场景与错误做法：2026-10-21 用户追问代码默认值时，尾段源码核查发现此前「各入口已统一」结论范围过大。下次同时检查组件初始值、参数解析、调用处显式 fallback、父组件传值，不能只读工具函数 `fallback = 'A4'` 就回答 A4，也不能把环境配置 A5 当代码默认值。
- 代码只管未配置分支；改环境参数须用户拍板（本次152未改，仍为 A5）。

## 复测澄清口径（2026-10-21，云效评论 23739488）

- 「按申请单原始大小」读的是**已保存申请单固化的页面尺寸**：修改模板后历史单据尺寸不变是正确行为。错误口径：把「输出应跟随最新模板重新计算」当预期，或把「改模板后老单子没变」报成缺陷。
- 用户手动选 A4/A5/原始大小只作用于本次打印，不回写参数值；参数默认在每次打开弹窗时重新生效。
- 现场希望默认原始大小：参数纸张段配 `按申请纸张`、打印方式段保留（如 `按申请纸张|双面水平打印`）。只给配置改法，参数值由用户/现场拍板，不代改。

## 回归检查

浏览器 PDF 与壳 HTML→PDF 均核对实际页尺寸：A4→A5→A4 连续切换、多节文书、横向页面、未选纸张的 A4 与横向 A5 模板、混合 A4/A5 顺序与部分失败。壳原始纸张批量路径由 `jianChaPaper.js:printOriginalPapers` 逐份识别并发送，失败只标记已成功项，禁止把整批都标已打印。除右键入口外，必须从 F9「医嘱打印→申请单」实测；无 chrome/普通浏览器/专用壳三种条件分别验证，并断言浏览器打开预览不调用壳接口、不回写打印状态。组件方法回归 `tests/yiZhuKaiLi/jianChaBrowserBatch.test.cjs` 已覆盖该分流、预览失败与部分成功；纸张尺寸另见 `jianChaPaper.test.cjs`、`jianChaSqdPaperSize.browser.cjs`。

## 交付注意

- 用户说"到 152 测一下"＝交付必须包含 Jenkins 覆盖发布（直接覆盖即可，不必请示）；只编译归档不算交付。
- 152 专用 Jenkins 任务（`web-zhuyuanysz-<标记>-<提交>-compile/publish`）带源码提交校验，校验值要用**完整 SHA**——配短 SHA 会误判停构建。
- 修复迭代后必须把新提交同步推到**本需求已动过的全部分支**（32807 足迹：15.3 `release_2.15.3_250515`、16.1 `RC_2.16.1_250514`、SP20 `release_2.15.3_SP20_261013`、XJQT `release_2.15.3_SP18_260917_XJQT` + `feature-DFHIS-32807`），别只推当前线。
- 浏览器验证通过 ≠ 壳端验收：Windows 壳真实打印机出纸需现场验证后才能声明完整通过。

## 关联

- `dfhis-printer-config-cache`：打印机选择与缓存劫持（任务发错打印机），与本技能的纸张尺寸互补——先分清"发错打印机"还是"纸张不对"。
- `dfhis-richedit-qiankun-sandbox`：RichEdit 编辑器加载/沙箱问题（编辑器不创建、正文空白），本技能只管打印输出尺寸。
- `dfhis-inspection-order-grouping`：检查申请单成组/拆组业务口径；入口覆盖矩阵方法论同源。
