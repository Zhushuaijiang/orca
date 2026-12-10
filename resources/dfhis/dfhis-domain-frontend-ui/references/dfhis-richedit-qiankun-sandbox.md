---
name: dfhis-richedit-qiankun-sandbox
description: 诊断/修改 DFHIS 门诊病历/病历文书编辑器区域空白（仅剩"病历"标题、右侧模板列表正常、编辑器不创建）类问题时使用。根因口径：qiankun speedy 沙箱把动态加载的 df.richedit.min.js 包顶层 var Df 困成 eval 函数局部变量，window.Df 永远 undefined，initLoadEditor 的 window.Df.localization.locale('zh') 抛 TypeError，且 bingLiComCache 把 rejected initPromise 单例 memoize 导致本次会话无法自愈。触发词：门诊病历空白、病历不显示、病历编辑器空白、df.richedit.min.js、window.Df、Cannot read properties of undefined (reading 'localization')、病历编辑组件缓存初始化失败、病历预览预加载失败、qiankun 沙箱 var 导出、initLoadEditor、bingLiComCache、moBan.js。来源：152 环境实证（2026-09-26）。
---

# 病历编辑器 qiankun 沙箱 var Df 陷阱

来源：152 环境门诊病历空白实证定位（2026-09-26，Playwright 复现 + 修复方案端到端验证通过）。同链路适用于任何 qiankun 门户内的病历文书编辑器。

## 症状定界

- 门诊病历页病历区空白：仅剩"病历"标题，右侧模板列表正常，编辑器 DOM 不创建。
- 控制台核心错误：`[Editor runtime] TypeError: Cannot read properties of undefined (reading 'localization')`，伴生 `病历编辑组件缓存初始化失败` / `病历预览预加载失败`。
- **先看控制台有没有 localization TypeError，再核对 CDN 文件 Last-Modified**——这两条就能定界到本陷阱，别再按权限/参数/模板排查。
- **不适用**：诊断/处方/检查治疗表格也同时空，或点「接诊」后整页恢复 → 不是本陷阱，按 `dfhis-menzhenysz-frontend-map`「整页空白」与「点接诊立刻恢复」两节查共享初始化链/就诊上下文。

## 根因链（已实证）

1. 子应用（df-web-menzhenysz 等）经 `src/utils/moBan.js initLoadEditor` 动态 `<script>` 加载 `{cdn地址}/cdn/emr-editor/df.richedit.min.js?v={病历文书_病历控件版本}`。
2. qiankun `sandbox:{speedy:true}`（df-web-main child-view.vue，2022 年至今未变）拦截动态脚本 → fetch+eval 执行，包装为 `function(window){with(window){...}}` → 包顶层 `var Df` 成函数局部变量，**window.Df 永远 undefined**（webpack5 `var` 库导出方式与沙箱 eval 包装不兼容；老的 UMD/`window.Df=` 挂载包能穿透 proxy 可读）。
3. `initLoadEditor` onload 后执行 `window.Df.localization.locale('zh')` 抛 TypeError。
4. `bingLiComCache.init()` 的 **rejected initPromise 被单例 memoize**，之后 initEditor 永远失败 → 编辑器不创建，且本次会话无法自愈（刷新页面才可恢复）。

触发点（152）：CDN（MinIO 192.168.1.154:9000）上的 df.richedit.min.js 在 2026-09-21 被替换（54 开发环境同日同步），高度怀疑换包改变了导出方式。**同一 CDN 文件被换可在不改任何代码的情况下让现网病历突然空白**——接到"病历突然不显示"先查 CDN 文件 Last-Modified。

## 实证方法（152 Playwright）

- 沙箱内加载后 DOM 无 script 标签、`window.Df` undefined；主世界真 script 标签加载同一文件正常定义 `window.Df`；门户主世界预加载后子应用沙箱读 `window.Df` 穿透命中，日志变为 `df.richedit.min.js已加载过` → `病历编辑组件缓存初始化完成` → `病历预览预加载完成`，全链路恢复。
- 复现脚本坑：152 门户**登录后直接跳业务 URL 会被弹回登录页**，必须先在工作台选「门诊医生站」系统进上下文再导航（任何 152 门户 Playwright 取证通用）。
- 取证脚本留存：/tmp/152probe/（repro 系列、sandbox-test.js、netwatch.js、fix-verify.js；/tmp 会清，重要脚本应另存）。

## 修复口径

**现场恢复（不改子应用代码）**：门户 df-web-main 主世界预加载编辑器脚本——读 cdn地址 参数、在 qiankun start 前用原生 DOM `<script>` 加载；子应用沙箱读 `window.Df` 穿透命中，`已加载过` 短路。注意门户 CSP `script-src 'self'` 是否强制（152 为 report-only，不拦；若某院 enforce 需把 CDN 域加进白名单）。或由控件组重发 window 挂载版（UMD）到 CDN。

**根治 initLoadEditor（子应用侧）**：
- `loadJs` 补 `onerror`（现状 404 时 promise 永远挂起，页面无任何报错线索）；
- `bingLiComCache.init` 失败不得缓存拒绝态（rejected promise 不可 memoize，否则一次失败整会话报废）；
- 沙箱内加载后校验 `window.Df?.RichEdit`，缺失则回退主世界加载。

## 关联

- `dfhis-menzhenysz-frontend-map`：门诊医生站代码地图（病历页固定延时、bingLiComCache 缓存锚点）。
- `dfhis-bingli-course-locate`：病区医生站病程/连续病历「点击某条记录不显示/串到其它时间记录」定位链路口径（section 以病程时间为主键 + 两次查询偏移不一致 + 静默失败），与本技能的编辑器整体空白根因互斥，先区分。
- `dfhis-frontend-async-loading`：异步弹窗/遮罩类前端排障。
- `dfhis-ui-test-delivery` / `his-workflow-harness`：152 等环境的浏览器取证流程。
- `dfhis-jiancha-sqd-paper-size`：RichEdit 打印输出纸张尺寸（A4/A5）应用链——本技能管编辑器能否创建加载，彼技能管打印纸张不生效。

## 2026-09-26 同日正式发布补充：公共资产执行规则

已在兆芯真机再次直接调用实际BingLiCom.initEditor复现localization TypeError，且编辑器DOM=0。此前性能测试仅查page.isShowBingLiDelay/网格可见会误将空白编辑器当就绪，必须加真实editor实例、正文document.length、编辑器DOM及表格可见行断言。

读取qiankun 2.10.16的dynamicAppend/common.js确认：excludeAssetFilter命中时走rawDOMAppendOrInsertBefore，可保留原生顶层var Df的window导出，无需提前无条件下载。已在df-web-main的6个start/loadMicroApp入口统一使用isNativeEditorAsset：只匹配HTTP(S)资源pathname以/cdn/emr-editor/df.richedit.min.js结尾；不匹配查询串里伪造的路径、其他脚本、data/blob URL；childDialog原有排除条件继续保留。SDK作为共享全局执行，其他子应用脚本继续沙箱化。

正式RC main90e44257（Jenkins#664）/menzhen0a4cd653（#1230），门诊initPromise失败时仅释放当前对应promise，允许同会话重试，旧请求失败不能覆盖新promise。28套251项门诊回归通过；实际发布后病历正文显示、document.length=779、编辑器DOM986、处方/处置表格可见并完成跨患者往返。完整冷缓存会话恢复14.60秒样本，不能沿用空白编辑器时的旧性能结论，也不能外推全站2倍。证据：D:/MacRestore/workspace/his-architecture-perf-20260926/architecture/ARCHITECTURE.md。

## 2026-09-26 补充：编辑器存在但正文为空的异步就绪竞态

须与上文 `window.Df` 缺失区分：若真实 `editor` 已创建、DOM存在、`isInitialized=true`，但 `document.length=1`、`bingLiJzBz=false`，同时 `bingLiDataList` 和模板 `fileContent` 非空，应检查“数据先于SDK创建到达”的绑定丢失。`BingLiCom.getTemplateData` 原先在 `!this.editor` 时直接return；并行提速/弱CPU/资源延迟会使绑定先执行，后续init成功没有补做。

152实证：仅在自有测试副本延迟initEditor3秒，记录到bind时hasEditor=false、随后initdone=true，但正文始终为空；对该副本补做现有getTemplateData即恢复。正确修复是每实例保留最新待绑定参数、编辑器创建/复用后消费一次、销毁时清除，资源await后复查组件存活及已存在实例；不要恢复无条件重复绑定，也不要加固定延时。RC门诊f539e2d4，Jenkins#1233，新镜像2026.09.26.22.48.05；同条件修复后先defer再重放、文档长度793。39套357项测试通过，覆盖提前绑定/最新请求/销毁/并发初始化。

内容核验必须同一输入：原用户草稿与新会话可能持有不同RTF，不能拿两者的文本差异直接判回归，更不能覆盖草稿。本次保留了不一致对照，并在同一测试实例、同一绑定数据上执行原版getTemplateData，正文SHA一致；只有哈希/长度入证据，不保存患者正文。性能统计也必须把SDK已创建但正文未绑定的样本排除。
