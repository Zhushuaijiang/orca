# Safe UI execution

- Confirm URL, account, system, department/ward, and safe subject before execution.
- Prefer existing records and read-only queries; never change production-like data to fit a case.
- Prefer role, label, placeholder, exact scoped text, then stable application attributes.
- Capture the decisive assertion and a failure screenshot; close the context to finalize video.
- In a pure browser container, initialize `window.chrome.isDfHisLauncherStart = false` before navigation; this selects the web fallback without faking launcher commands, login, or tokens.
- Redact passwords, tokens, cookies, and authorization headers from logs and network evidence.
- Stop before Save, Submit, Charge, Dispense, Refund, or another mutation without explicit authority, a named test subject, and cleanup.

## 远端容器用同源静态映射挂载最终 dist

来源：2026-11-02 护理记录单测试会话 `cb61dcce-6968-49c1-bfb1-34f631699a56`；`attempt1f-152-readonly-editor` 的 observation、served-bundle 与网络回执证实真实门户挂载及只读编辑器检查。

- **场景**：浏览器在远端 Docker 内，需用在线门户验证本次最终构建包，保持浏览器默认同源保护。
- **错误做法**：把容器的 localhost 当 Mac 地址；静态服务可达便认定页面集成完成；为挂包直接关闭浏览器安全控制。
- **正确做法**：把最终 `dist/` 随 artifact 放入沙箱，在 Playwright context 内只拦截门户同源的专用静态前缀，如 `<portal-origin>/__nursing_bundle/`，用本地文件原字节 `route.fulfill` 并设置正确 MIME。导航前在该门户源注入 `devDebug=test`、`df-web-zhuyuanhsz=<portal-origin>/__nursing_bundle/`；其他子应用按源码确认真实 app name。覆盖 entry、config、CSS、JS 与懒加载 route chunk；未命中的静态资产报错，不用 index.html 假装 JS/CSS 成功。
- **取证**：保留构建时 HEAD、业务 diff 摘要、dist 清单及每个实际交付文件的 SHA-256；同时断言目标微应用可见挂载、业务组件及最终截图。登录、菜单、患者与业务查询仍走原后端；静态资源替换不能被写成业务接口已模拟，也不证明最终包已部署到服务器。
- **边界**：本来源证明了真实门户导航、最终包挂载和只读下拉检查；保存、后端同主键回读、关闭重开必须另有真实执行回执。合成业务响应或组件内存夹具单列 synthetic。

## DevExtreme 新增行编辑器的迟到夺焦

来源：2026-11-03 云 HIS 手术费用录入焦点修复。隔离构建接入 151 主壳的真实浏览器日志和前后版本对照：旧版调用编辑器 `focus()` 后，收费项目 input 先取得焦点，随后同一编辑器根 DIV 的 `focus()` 夺焦；一帧后的检查早于这次夺焦。新版监听根节点后续 `focusin`，下一帧恢复 input，实测 200ms 与 2200ms 焦点均在 input，直接键入成功。

- **排查**：分别记录 `editor.focus()`、原生 `HTMLElement.focus()` 和捕获阶段 `focusin` 的调用顺序；检查 `document.activeElement` 是否为目标行真实 input、是否只读、是否仍在该行单元格内。在表格完成编辑器挂载后再测 200ms 和 2 秒以上的稳定焦点，不能把表格 cell 高亮或首次一帧 input 焦点当成通过。
- **修复约束**：只针对观察到的根节点夺焦安排一次恢复；恢复前复核行身份、患者/手术上下文、编辑资格及 input 仍在当前单元格。用户已离开编辑器时撤销监听，避免异步补焦把人从其他字段拉回；监听设置有限时清理。
- **测试边界**：JSDOM 对程序触发的根节点焦点可能不自动发出浏览器实测的 `focusin`，单测若显式派发该事件须标为浏览器时序模拟，最终仍用真实主壳运行时焦点和实际键入验证。未保存的模拟行若临时绕过前端校验来触发物理回车，只证明键盘事件、追加和聚焦链，不能宣称真实收费项目选择或完整业务校验通过。
