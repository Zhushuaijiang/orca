# HIS 前端 e2e 脚手架（his_e2e_harness.js）

面向 exec 级（低端）模型的"填空式" e2e 工具：模型只需要写一个场景 JSON，不需要懂
qiankun iframe 嵌套、同源代理、弹窗时机、右键菜单归属 frame 等坑——这些已内建。

## 快速开始

```bash
mkdir -p {需求目录}/e2e && cd {需求目录}/e2e
npm init -y && npm install playwright-core        # 只装在需求目录，禁装产品仓库
cp {技能目录}/scripts/e2e/scenario.example.json scenario.json
# 按需修改 scenario.json（见下方字段说明）
E2E_PASSWORD=$(cat 凭据文件) NODE_PATH={需求目录}/e2e/node_modules \
  node {技能目录}/scripts/e2e/his_e2e_harness.js scenario.json
```

- `E2E_PASSWORD`：152 万能密码，按 `dfhis-company-environment` 技能只读查询 `gy_canshu` 获得，不回显。
- `NODE_PATH` 必须指向场景所在目录的 node_modules（harness 在技能目录，依赖从场景目录解析）。
- 输出：最后一行 `RESULT=<json>`（reads/toasts/screenshots/failed），截图在场景同级 `shots/`。
- 任何一步失败都会自动截 `FAILED-<步骤名>.png` 并继续输出 RESULT，失败信息在 `failed` 字段。

已有需求里的登录、打开页面和点击不要重写。先查技能 `dfhis-e2e-reuse`：工作站配方在 `SKILL.md`，每个需求一条首选路径在 `references/keepers.md`。测完留下稳定脚本时，更新那一行。`probe`、`step`、`explore` 是排查残留，不作为模板。

## 场景 JSON 字段

| 字段 | 说明 |
| --- | --- |
| `baseUrl` | 门户地址。已部署环境如 `http://192.168.1.151:8015`；本地栈如 `http://localhost:9003` |
| `buiDebuggerUrl` | 本地跨域栈必填（如 `//localhost:8037`）；已部署同源环境删除此字段 |
| `account` | 登录工号（默认 DBA），密码走 E2E_PASSWORD |
| `systemName` / `deptName` / `patientCard` | 系统名（如 病区医生站）、科室名、病人卡片床位文字（如 04床） |
| `expectUrlPart` | 进病人后的 URL 片段（如 yiZhuKaiLi），同时用于工作 frame 的 URL 约束。**仅限登录链（含开患者卡）自然落到的页面**；系统菜单页勿配，否则登录后 waitForURL 必超时（见文末 DFHIS-32969 坑） |
| `workFrameMarker` | 工作 frame 内的特征文本（如 F1开嘱）。qiankun 同源挂载时不需要 frame 查找也兼容 |
| `deferWorkFrame` | `true` 时跳过登录后的工作 frame 预定位，改由后续动作（waitText / 菜单导航 / openUrl）确立工作面；系统菜单页场景必配 |
| `blockRules` | 接口响应改写：`urlPart` 匹配 URL、`bodyAll` 全部命中 postData、`emptyDataWithKey` 指定置空项的判据 key。用于复现"字典缺失/未加载"场景，只置空不 abort |
| `rewriteRules` | 接口响应字段改写/字典项注入：`urlPart` 匹配 URL、`mapKey` 定位 returnData 下类别数组（如 `10333`）、`matchKey`/`matchValue`+`setFields` 改写命中项字段、`appendItem` 注入完整新项（按 matchKey 去重）。用于复现"现场新增字典项/配置错误"场景，只改 JSON 字段不 abort |
| `grayDebug` | devDebug 灰度挂载：`{name: 'df-web-xxx', url: '//127.0.0.1:8016'}`。入口 host 一律写 `127.0.0.1` 勿写 `localhost`（iframe 型挂载下 Chrome 解析 localhost 摇摆到 IPv6 ::1 会间歇性「拒绝连接」，DFHIS-32969 实证）。在线壳子（如 152 `http://192.168.1.151:8015`）+ 只起被改子应用 dev server，自动注入 sessionStorage devDebug 与关闭 web 安全 |
| `apiRewrite` | `{from, to}`：把匹配 `from` 的请求 URL 改写为 `to` 后继续（解决子应用 dev server 的 /api 代理写死错误后端，如指向 192.168.199.101 时改写回目标网关）。blockRules/rewriteRules 的 route.fetch 会自动联动改写 |
| `watchResponseText` | 全程嗅探响应体含指定文本的 /api 请求，url+状态码+片段记入 `reads.watchResponse`（定位报错接口用） |
| `actions` | 动作序列，见下表 |

## actions 步骤类型

| 步骤 | 关键字段 | 说明 |
| --- | --- | --- |
| 打开 | `openUrl` | 登录态下直达任意路由（相对路径按 baseUrl 拼接），用于带 query 直开业务页（如三方挂接 `sanFangFlag=1`）；跳转后按 `workFrameMarker` 重新定位工作 frame |
| 等待 | `waitMs` | 固定等待 |
| 关弹窗 | `waitModal` + `modalButton` | 文本探测模态弹窗并点按钮，可重复处理（如 选择开单科室） |
| 等文本 | `waitText`（可 `timeoutMs`） | 等工作 frame 内出现文本 |
| 等表格行 | `waitGridRow` | 等 dx-data-row 含指定文本 |
| 点文本 | `clickText`（可 `exact`/`which:last`） | 工作 frame 优先，自动回退其它 frame/主文档 |
| 点按钮 | `clickButton`（可 `which:last`/`soft`） | getByRole button；`soft:true` 时点击失败仅记日志不中断 |
| 热键 | `pressKey`（可 `clickAt:[x,y]`） | 先点 iframe 区域聚焦再按键（F1~F10 适用） |
| 右键行 | `rightClickRow`（可 `menuText`） | dx-data-row 右键，自动校验菜单弹出并重试 3 次 |
| 抓提示 | `captureToast` | 3 秒内轮询页面是否出现指定提示文本，结果进 `toasts` |
| 读字段 | `readFieldByLabel` + `as` | 按 form-item label 读 input 值（如 执行频次），结果进 `reads` |
| 点输入框 | `clickInputByLabel`（可 `postWaitMs`） | 按 form-item label 点击其中的 input，用于打开只读下拉（如 手术名称） |
| 读行 | `readRow` + `as` | 读含指定文本的表格行全文，结果进 `reads` |
| 填输入框 | `fillInput:{placeholder,value}` | 按 placeholder 填弹窗搜索框等输入框 |
| 截图 | `screenshot` | 命名截图到 shots/ |
| 等元素 | `waitSelector:{selector}`（可 `timeoutMs`/`soft`） | 等工作 frame 内元素可见；`soft` 时只把结果记入 `reads` 不抛错 |
| 等可编辑 | `waitEditable:{selector}`（可 `timeoutMs`/`modalButton`） | 轮询直到输入框可编辑：期间持续清扫拦截弹窗（点确定），面板未开自动按 F1 重开，连续两次"可编辑且无弹窗"才放行 |
| 搜索选药 | `searchAndSelectDrug:{keyword|keywords[], namePart}`（可 `timeoutMs`/`checkPart`） | F1 复合搜索选药：自动开"包含无库存"开关→真实点击搜索框→清空→键入拼音码→Enter 选首行→校验选中值，失败换关键字重试 |
| 确保下拉项 | `ensureOption:{label, optionText}`（可 `timeoutMs`） | 确保 form-item 下拉已展开且选项可见（df-select 点击是 toggle，按可见性判断是否补点） |
| 鼠标点文本 | `mouseClickText:{text}`（可 `exact:false`/`maxCells`/`postWaitMs`） | 工作 frame 内找可见叶子级文本元素，换算 iframe 偏移后真实鼠标点击（dx 弹层选项与主列表 DOM 无法区分时用，maxCells 按行单元格数过滤） |
| 勾选行 | `clickRowCheck`（可 `timeoutMs`） | 勾选含指定文本的 dx-data-row 的 selection 复选框（真实鼠标点击） |
| 跨frame侦察 | `probeAllFrames:{js, as}` | 在主页与所有 frame 分别执行 js，结果按 frame URL 归集进 `reads`（定位跨 frame 弹层） |
| 执行JS | `evalJs` + `as` | 工作 frame 内执行 JS 表达式/函数体，return 值进 `reads`（仅侦察用途） |
| 点xpath | `clickXpath:{xpath}`（可 `timeoutMs`/`which:last`） | 工作 frame 内按 xpath 点击（force），区分弹层选项与主列表同名文本 |
| 派发点文本 | `evalClickText`（可 `postWaitMs`） | 工作 frame 内找可见最内层含文本元素，dispatchEvent 派发真实点击（绕过 actionability 检查） |
| 点选择器 | `clickSelector:{selector}`（可 `hasText`/`which:last`/`force`） | 工作 frame 内按 CSS 选择器点击 |
| 键入文本 | `typeText:{selector, value}`（可 `waitMs`） | 点击输入框→移除防自动填充 readonly→逐键键入（触发完整事件链） |

## 差分验收推荐做法

同一场景跑两遍：先对已部署旧包（baseUrl 指向测试环境）跑出缺陷现象，
再对本地修复包（baseUrl 指向本地门户）跑出修复后现象，两份 RESULT 对比即为验收证据。
字典类缺陷用 `blockRules` 把对应字典响应置空来制造必现条件。

## 本地渲染栈前置（仅本地验收时需要）

详见 `references/verification-and-evidence.md` 的"iframe 模式子应用的同源渲染"一节：
子应用 `-new` 模式启动（publicPath=/apps/xx）、门户 apps.dev.js 改同源 entry、
门户 vue.config.js 增加 /apps/xx 代理（target 用 127.0.0.1）、bui 用 buiDebuggerUrl 指定。

## 坑：本地 dev server 端口静默顺延导致假阴性（DFHIS-32076）

- webpack dev server 端口被占时**不会报错，静默改用 port+1**（vue-cli 默认 auto）。本机 8016 被其它需求残留 dev server 占用时，新 server 实际起在 8017，curl 8016 返回 200 但那是**别人的旧代码**——grayDebug/探针若指向 8016 会按旧代码跑出假阴性（本次 `func is not a function` 复现两轮，清 cache 无效的真因在此）。
- 起 dev server **之前**先扫端口占用：`lsof -nP -i :<port> -sTCP:LISTEN`，有占用就直接换端口，避免启动后才发现静默顺延。
- 起 dev server 后必须核对：`lsof -nP -i :<port> -sTCP:LISTEN` 拿 PID，`lsof -p <PID> | awk '$4=="cwd"'` 确认 cwd 是当前需求 worktree；grayDebug sessionStorage 里的端口以启动日志 `App running at` 实际端口为准。不要杀其它需求残留的 dev server 进程，换端口绕开即可。

## 坑：住院医生站 F1 开嘱已知坑（DFHIS-32098）

- **dev server /api 代理可能写死错后端**：子应用 dev server 的 proxy 配置可能指向旧环境（如 192.168.199.101），页面能开但接口全错。场景顶层配 `apiRewrite: {from, to}` 把 /api 请求改写回目标网关（blockRules/rewriteRules 的 route.fetch 会联动改写，无需额外处理）。
- **起 dev server 前先扫端口**：见上节 DFHIS-32076——先 `lsof -nP -i :<port> -sTCP:LISTEN` 确认无占用再起，避免静默顺延到 port+1 后 grayDebug 指向别人旧代码。
- **F1 搜索框 readonly 是防自动填充假象**：`input#kai-yi-zhu` 带 readonly 防自动填充，原子 fill 无效。用 `searchAndSelectDrug` 步骤（真实点击聚焦→清空→逐键键入拼音码→Enter 选首行→校验选中值→失败重试），或 `typeText`（点击后移除 readonly 再逐键键入）。
- **抗菌药有连锁必填弹窗**：甲硝唑等抗菌药选中后弹未标星的必填弹窗，且连锁触发"项目适用范围"弹窗，步骤难以稳定编排。测试辅药选用维生素C（拼音码 wss）/脂溶性维生素（wsszsy）规避。
- **waitEditable 恢复分支不要点"取消"**：F1 面板的"取消"会误关整个面板；harness 的恢复分支只做"面板未开则按 F1 重开"，输入框只读/禁用时继续轮询清扫弹窗即可。

## 坑：系统菜单页场景配置——expectUrlPart 误配与直达路由 404（DFHIS-32969）

场景：目标页是**系统菜单页**（登录+选系统+选科室后落患者列表 appHome，需点「菜单」→菜单项进入，如病区医生站"检验检查结果浏览"），不是患者级页面。v1/v2 两轮空跑都栽在把患者级页面的配置习惯套到菜单页上：

- **`expectUrlPart` 只能配"登录链自然落到的路由"**：harness 在登录/选科室（/开患者卡）后立刻 `page.waitForURL(**/*expectUrlPart**)`（60s）。患者级页面（`patientCard` → `yiZhuKaiLi`）可用；系统菜单页登录后落 appHome，永远等不到目标路由 → 60s 超时。失败形态隐蔽：RESULT 的 reads/screenshots 全空、`failed:null`，超时栈只在日志头部（`waiting for navigation to "**/*<路由>**"`），解析脚本只看 RESULT 会误判"没跑"。
- **`openUrl` 直达系统菜单页裸路由会被壳 404**：壳路由表不认识未注册的子应用路由（`/jianYanJianChaJieGuoLiuLang` 直开落壳 404 页，失败截图证实）。openUrl 只对壳已注册入口可靠（如三方挂接 `sanFangFlag=1`）；系统菜单页必须走真实菜单路径。
- **正确配方**：顶层不配 `expectUrlPart`/`workFrameMarker`/`patientCard`，配 `deferWorkFrame: true`；登录后 `waitMs` 稳定 → `clickText:"菜单"` → 等面板 → `evalClickText:"<完整菜单名>"` 进入 → `waitText` 页面骨架文本（如"开单日期"）确立页面就绪。
- **iframe 型挂载的边界（后续轮实证，本条修正上一版）**：上条"qiankun 同源挂载时主文档即工作面"只对容器型挂载成立；**该菜单页实测是 iframe 型挂载**（grayDebug 入口成为 iframe src），主文档不是工作面，waitText/evalJs 必须进目标 frame 跑。场景 JSON 在这种页面卡死：work frame 只有 `openUrl` 能重定位，而菜单页 openUrl 恰好 404。最终放弃场景 JSON，改用独立 Playwright 脚本 `page.frames()` 轮询＋frame 内断言通过（`dfhis-e2e-reuse/scripts/DFHIS-32969/verify-keyboard-linkage.js`）。
- **菜单文本必须用面板里的完整名且连续**：`clickText:"检验检查浏览"` 对实际文本"检验检查结果浏览"不命中（子串中间隔了"结果"两字，不是 exact 问题）；clickText 不中时换 `evalClickText` 派发点击（run3 实证）。
- 附：凭据文件里的变量名是 `DFHIS_PASSWORD`，跑 harness 前要映射成 `E2E_PASSWORD`，否则动作全不执行且无报错（v1 空跑根因之一）。
- 状态（终版）：本节配方修正了 v1 空跑 / v2 waitForURL 超时 / v3 菜单文本不连续三轮；v4 之后又排掉两坑——grayDebug 入口 `//localhost` 被 Chrome 摇摆解析到 IPv6 ::1 间歇「拒绝连接」（改 `//127.0.0.1` 解决）、对 `chrome-error://` frame 的 evaluate 永久挂起（轮询跳过＋Promise.race 超时）。通用铁律已入 `his-workflow-harness/references/qiankun-e2e-playbook.md`；**复用该页验证直接用上述 keeper 脚本，不要再从场景 JSON 重走**。
