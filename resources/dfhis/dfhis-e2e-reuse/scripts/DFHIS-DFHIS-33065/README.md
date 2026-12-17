# DFHIS-DFHIS-33065 主壳（df-web-main）本地修复壳 runtime E2E 配方

需求：病历质控（应用21）门诊取消归档审核「查看病历」无反应 → 修复落主壳 `src/store/modules/tab.js`（addPatientTab 空菜单回退）。2026-11-05 用本配方完成 runtime 冒烟：点「查看病历」出现患者页签+门诊病历1，同患者二次点击（findTab 分支）无新报错，控制台无 `xiTongId` TypeError。

## 什么时候用

凡是要在本地验证**主壳（df-web-main）改动**、且需要带着真实登录态+子系统挂载跑通页面链路的场景。基线 origin/release_2.15.3_250515（RC 线），Node 22 构建。

## 为什么不再走 devServer（loadWebBui 悬置白页陷阱）

`main.js:50` `Promise.all([loadWebBui(), new IndexedDb])` —— `src/plugins/df-bui.js` 的 `loadWebBui()`（约 56-92 行）在 BUI 入口不可达时**只弹 `Message.info('web-bui 服务异常')`，外层 Promise 永不 resolve/reject** → `Promise.all` 永不结算 → `render()` 永不执行 → #app 空、/login 白页。dev 配置里 web-bui（应用00）entry 指向 localhost 不可达，因此**壳永远白页**；152 直登能活只是因为 /apps/00 是可达的同源部署件。细支陷阱：若给 00 做本地 qiankun stub HTML，QC 子应用 boot 时 `Vue.use(window.DFBuiUtils)`，stub 的 onMount payload 必须给**带 install() 的 BUIUtils 对象**，否则子应用 `died in LOADING_SOURCE_CODE: window.DFBuiUtils.install is not a function`。32937 时代「dev 下 web-bui 不可达壳照常可用」的旧结论已失效。诊断抓手：boot 日志停在「开始智能预加载」后、无「数据库初始化完毕」必查这组 Promise。

另外 devServer 反复起停后 /login 曾出现死白页，重启 devServer 无效，最终证实与本差距无关（负载期链路自状态问题）；同一架构下 prod 静态壳路线完全稳定，不必再纠缠 devServer。

## 跑法（三份脚本）

1. **构建壳**：worktree 内 `npx vue-cli-service build --mode test`（Node 22，~35s；dist 被 gitignore 不污染树）。`.env.test` 是 `NODE_ENV=production + VUE_APP_ISNEW=true`——apps.prod.new 的 entry 被rewrite 为同源 `/apps/<xiTongId>/`，配合反代天然成立。
2. **起本地栈**：`node static_serve.cjs`（监听 :9100；`SHELL_DIST` 指向你的 dist，`SHELL_PORT` 可改）。静态服务 dist + SPA fallback；`/api/**`→152:9000（去 /api 前缀）；`/apps/**`→152:8015**保持同路径**（子应用 JSON/资源同源拉取，零 CORS，真 BUI 也随 /apps/00 反代入口加载，不需要 stub）。
3. **导登录态**：`node token_dump.cjs`（口令从 `DFHIS_E2E_CREDENTIAL_FILE`，默认 `~/.dfhis-e2e-env`，0600）→ 152 直登 + 选「病历质控」→ dump sessionStorage 到本地 `token-dump.json`。**token-dump.json 是活凭据，只留本地，不随包/不上传；过期重跑即可**。（RC_2.16.1 登录：账号 fill 后必须 `press('Tab')` 等 ~2.6s 失焦，等 yonghuChange 解析员工，否则点登录永远停留 /login；钉钉 OAuth 的 QR HTTP 200 是后台噪声不是阻塞。）
4. **跑冒烟**：`node smoke_inject_prod.cjs`（`PLAYWRIGHT_PATH` 指向任意现成的 playwright-core，如 `DFHIS-32918/e2e/node_modules/playwright-core`）。脚本自动注入 token、把列表日期窗改写到 2020-01-01~当天（152 上默认 7 天窗口普遍无数据），产出 `result.json` + `1*.png`。判定只认 `result.json`：`firstClickOutcome=navigated`、`secondClickDone=true`、`xiTongIdTypeErrors=[]`。

## 三个额外陷阱

- **不能直跳菜单深链**：直接 `goto /apps/21/...` 会被 152 nginx 对不存在路径 SPA fallback 回**线上 RC 主壳的 index.html**（其脚本引用 RC bundle 哈希，经 :9100 全 404→HTML 当 JS→`Unexpected token <`）——测成了线上壳而不是本地产物。必须先 `goto /`（本地壳自身 index.html），等 #app 出 children，再 `history.pushState(MENU_URL)+dispatchEvent(new PopStateEvent('popstate'))` 让 vue-router 内部导航。
- **qiankun 挂载判据**：子应用直接 mount 到 `#apps-<id>` 容器，**不是** `<micro-app>`/`<qiankun-app>` custom element；探测用 `#apps-21` innerHTML 长度。
- **噪声分离**：本地链路 console 常驻 `/apps/04`（门诊医生站）152 侧 chunk 的 `keShiId null` TypeError、ws 心跳、web-bui 降级 toast——断言按目标文件/应用过滤，别把固有噪声记成失败。

## 适配

- playwright-core 路径、dist 路径、凭据文件都用环境变量覆盖；机制见本目录脚本头部与 `scripts/README.md`。
- 菜单 URL（`menZhenQxGdSh`）与「查看病历」文案是本单业务断言，复用到其他主壳需求时改 MENU_URL/点击文案/断言三处即可。
- 本目录不用 `.cred`；token-dump.json 由步骤 3 现场生成。
