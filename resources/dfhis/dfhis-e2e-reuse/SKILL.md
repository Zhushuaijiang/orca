---
name: dfhis-e2e-reuse
description: >
  复用 DFHIS/HIS 已有门户登录、选系统、选科室、打开页面和点击脚本，不要为每个需求重写登录。
  技能自带按工单归档的 E2E 脚本与登录配方；验证状态以索引和各脚本 README 为准，脱敏参数化副本可能尚未重新运行，复用前须适配环境与依赖。
  写 Playwright、E2E、页面验收，或测病区医生站、门诊医生站、诊间挂号、医嘱开立（F1 开嘱 / qiankun iframe 内表单）、护士站、主数据、医技、手术室、病案、入院准备中心之前先查本技能。
  一次页面测试产出稳定脚本后，把它收进本技能 scripts/ 并更新 references/keepers.md 索引。
  Use when the user runs /dfhis-e2e-reuse, asks to reuse e2e scripts, or is about to write HIS login or page-click automation.
---

# DFHIS E2E 复用

写浏览器脚本之前先查本技能。登录、选系统、选科室、打开页面、点按钮已经有配方和现成脚本。

口令不写进技能、脚本或评论。用环境变量 `E2E_PASSWORD`，或脚本旁边的 `.cred` / `.credential`（包里不带，跑前自建）。口令来源走 `dfhis-company-environment`。机器路径与依赖适配见 `scripts/README.md`。

## 先选入口（按优先级）

1. 场景 JSON 跑法：`yunxiao-requirement-archiver` 技能目录下 `scripts/e2e/his_e2e_harness.js`，只改场景 JSON（示例 `scenario.example.json`，用法见同目录 README.md）。动作已在脚手架：`openUrl`、`clickText`、`clickButton`、`pressKey`、`rightClickRow`、`fillInput`、`clickInputByLabel`、`searchAndSelectDrug`、`waitModal`、`captureToast`、`grayDebug`。已部署环境 `baseUrl` 用 `http://192.168.1.151:8015` 并删掉 `buiDebuggerUrl`；本地病区栈用 `http://localhost:9003`，灰度端口以启动日志 `App running at` 为准。
2. 手写 Playwright：抄 [references/login-recipes.md](references/login-recipes.md) 的登录/选科室/弹层函数，只改门户 URL、系统名和本单断言，不要从空模板重写登录。
3. 拿现成脚本：查 [references/keepers.md](references/keepers.md) 索引（按工作站速选 + 全量索引），从 `scripts/<工单号>/` 复制出来改门户、系统、菜单和断言。先看条目及同目录 README 的验证状态；脱敏参数化副本可能只做语法校验，不能继承原脚本已运行的结论。

## 常用门户

| 门户 | 用途 |
| --- | --- |
| `http://192.168.1.151:8015` | 已部署全量环境，出现最多 |
| `http://localhost:9000` | 本地门户（门诊、主数据、手术、护士站、入院准备） |
| `http://main.dfhis.com:8015` | 与 151 同一套登录控件 |
| `http://192.168.1.152:8015` | 152 基础配置/病案环境 |

webpack dev server 端口被占会静默加 1；不要杀其它需求残留进程。细节在 harness README 的 DFHIS-32076 一节。同机并行需求会话反复抢占默认端口（主壳 9000、子应用 8021 等）时，靠顺延端口会让写死端口的测量脚本反复断测——稳定解法是把主壳起到一个冷门端口（如 9016）并让脚本经 `BASE_URL` 环境变量注入地址，互不干扰（DFHIS-32974 实证）；起栈前先探明端口真实身份（9000 上可能是浏览器而非 dev server），别把别的会话实例当自己的。

## 199门诊诊查费删除保存验证

来源：2026-11-12诊间挂号删除诊查费缺陷验证，真实页面及服务端回读已证实；包内脚本见 keepers 同名场景，脱敏参数化副本仅语法检查。

- 系统精确匹配“门（急）诊医生站”（app04），连续子串“门诊医生站”会漏掉中间括号并误选其他系统。诊间挂号用就诊卡号+Enter读档，姓名无模糊结果不能当作无患者。
- 挂号阶段 `saveMenZhenBl` 成功不等于删除后病历保存成功。需要未完成接诊时用“保留中”；点击前创建对 `saveMenZhenBlReturnData` 的新等待，并核对响应、请求就诊身份和未完成状态。不要只检查历史请求数组出现过save字样。
- 编辑器必填导致零保存请求时，先读真实toast。测试数据可用 `curBingLiRef.$refs.bingLiCom.getCodeMap()` 和既有 `bindBingLiFieldTextData` 填主诉/诊疗意见，再用 `getDataSource`、`getEmptyFields` 回读。声明组件方法准备测试内容；不禁校验、不模拟成功。
- 只凭列表首行会打开同患者旧就诊。按本轮保存夹具的精确就诊时间定位唯一行，再回读 `activePatient.dtoZjJiuZhenXx` 双重核对患者与就诊。
- 医嘱批量查询的微服务控制器前缀与BFF保存前缀不同；从当前 `MenZhenBlController` 读取映射，与成功脚本核对。404属于脚本路由错误，不能忽略缺失returnCode或当产品删除失败。
- 固定操作列与名称列在不同DOM表格；名称所在tr可能只有隐藏删除控件。限定当前可见网格并核对目标行身份，必要时按行坐标定位可见操作列。仅有一条目标医嘱时可先断言这一条件，再点击网格可见“删除”。
- 最终证据组合：删除前后服务端医嘱/费用计数、真实保存响应、同一删除载荷重放、刷新后被删行不恢复且就诊未完成。挂号后数据库已有记录时，不得把原缺陷直接定性为“未落库草稿”；现场缺失原因和实际包版本另行取证。

## 门诊医生站病历右键门禁

测门诊病历右键菜单（导入医嘱/导入检验/导入检查、查看痕迹等）前先确认可编辑：菜单项 `.re-ctx-item` 带 `disabled` 时，多半是 `cmpBingLi.vue bingLiLock` 判了只读（`jiuZhenZt !== 0` 且业务锁 `caoZuoRen` 不属于当前账号），或 `curGuiDangBz=10/20` 的归档遮罩拦截右键。优先找 0 态（未就诊）病人，不要先点接诊；151 测试病人常已接诊/归档，换科室、刷新列表仍无可用病人时记录「运行态未验证」，别把菜单弹出当验证通过。完整代码口径见 `dfhis-menzhenysz-frontend-map` 的 DFHIS-32880 节。

## 医嘱开立（F1）表单在 qiankun iframe 内

病区/门诊医生站的医嘱开立表单挂在 `/apps/10/...` 子应用 iframe 里，主文档 `document.querySelector('#kai-yi-zhu')` 永远查不到——先 `page.frames()` 轮询、以 `#kai-yi-zhu` 祖先 `__vue__.formData` 判命中，拿到 frame 后所有定位/点击都在该 frame 内做（DFHIS-32856 实证，脚本见 keepers 的 DFHIS-32856 行）。配套六条：

1. **F1 是开关**：已开再点会关掉表单。先探测「确认」按钮可见性，未开才点 `.footer-button` 里的 F1。
2. **重复 id**：`#kai-yi-zhu` 页面内有 4 个实例，必须取 `offsetParent !== null` 的可见实例（给可见项打标记属性再定位），否则读到隐藏实例的空值。
3. **中文输入码会被重排**：`type('测试材料')` 触发输入法组合后字符顺序错乱，只键 ASCII 输入码前缀（如 `cj`）。
4. **下拉行点击只高亮**：fu-he 搜索组件 `rows[0].click()` 后必须 `press('Enter')` 才触发 selectChange 把值写回组件。
5. **不要用原生 setter 赋值**：`input.value = x` 会被组件 watcher 清空，改状态要走 `__vue__` 上的真实方法（如 `onYiZhuXiangMuLx_change('4','edit')`）。
6. **断言读组件状态**：`currentYaoPinShuXing.danJia`、`formData.danJia` 比网格单元格 / 保存 payload 更早、更稳定；确认入列表后可再用 `yizhu-list` 的 `__vue__.tableData` 兜底核对。

切临时期效会重置整个表单，卫材场景用「长期 + ONCE」最省事。

## grayDebug 灰度挂载：入口写 127.0.0.1、iframe 型先进 frame、断言前先侦察

DFHIS-32969（病区医生站"检验检查结果浏览"，约 20 轮 E2E 才通过）沉淀的三条通用规则，详规与证据在 `his-workflow-harness/references/qiankun-e2e-playbook.md` 铁律 8–10：

1. 灰度入口 sessionStorage 一律写 `//127.0.0.1:<port>`，不要 `//localhost`：iframe 型挂载下入口就是 iframe src，Chrome 解析 localhost 在 IPv4/::1 间摇摆，devServer 只听 IPv4 时间歇「拒绝连接」，curl 走 IPv4 却 200 制造假象。
2. iframe 型挂载（区别于 qiankun 容器型）主文档不是工作面：断言/取数须 `page.frames()` 轮询进目标 frame；加载失败的 frame 是 `chrome-error://`，**对它 evaluate 永久挂起**，轮询跳过且每次 evaluate 包 Promise.race 超时。
3. 写断言链前先跑一轮 probe 探明 frame 结构、进入路径（系统菜单页裸路由直开 404）、数据存在性（151 检验报告默认一周无已审核数据，放宽日期＋筛状态才有行），别「改一处跑一轮 4 分钟」。联动类断言用互逆一致性（↑ 回退 == ↓ 结果、鼠标回点 == 初始）做结构性证明。

## 诊间挂号主路径：壳 9000 被占时挂 151 真门户 + 科室/挂号弹窗实测矩阵（DFHIS-33029，2026-11-03）

本地 menzhenysz worktree 要跑诊间挂号主路径而本地壳 9000 被其他会话占用时，可不动壳，直接用真实 151 门户：登录前 sessionStorage 写 `devDebug='test'` 与 `df-web-menzhenysz='//localhost:8022'`（壳检出源码 `apps.dev.js` 的 entry-override 机制，已部署壳同构），再开 `http://192.168.1.151:8015/apps/04/mzBingRenLb`。挂载成功判据 = 资源请求命中本地 devServer 端口（计数>0），URL 到了 mzBingRenLb 不代表跑的是 worktree 代码。本轮脚本（probe 型，未走通主路径）归档在工作区 `DFHIS-33029/evidence-test/main-path-verify.cjs`，可抄挂载与定位骨架；走通全链的正解仍是 `scripts/DFHIS-32458/e2e/lib.js` 的 `registerPatient`。

- **SelectKeshi 科室弹窗**：确认需要真实 `selectedKeShi.keShiId` 状态，卡片是原生 click/dblclick 冒泡到 `selectKeShi`/`dbClickKeshi`；UI 级点击反复失败时用 vm 兜底——扫 `el.__vue__` 找同时挂 `selectKeShi+btnOkClick` 的实例，从 `v.items` 摊平取科室对象，`v.selectKeShi(科)` + `v.btnOkClick()`（耳鼻喉科门诊/皮肤科门诊有真实数据）。登录后该弹窗时机不稳，当轮检测不到（右上「请选择」）即无效轮，不要在无科室状态下继续出结论。
- **挂号弹窗**（df-web-bui 的 df-zhen-jian-gua-hao）：「就诊卡号」placeholder 同时出现在列表搜索框（top<150）和挂号弹窗输入框（top>150），`getByPlaceholder(...).last()` 依赖 DOM 序不保证命中弹窗——定位用几何 top>150 判别；「诊间挂号」按钮 raw JS 单击偶尔不响应，重试≤3 次。
- **弹窗内写值只能走真键序**：evaluate 里原生 `HTMLInputElement.prototype.value` setter + `input` 事件对 el-input v-model 无效——值不更新，日志报 `filled` 是假成功（第六轮实锤：截图上输入框为空）。必须用 Playwright `locator.fill()`（真键序）或组件级方法，且每次输值后立即截图核对，不信任脚本自身的 filled 字。
- **无科室态挂号不可推进**：未选科室时挂号弹窗照样能打开，但患者列表 0 条、挂号按钮 disabled，流程卡死——此类运行作废，先回科室选择。
- **轮次预算**：选择器层面的失败模式连续 3 轮无实质推进就停，登记 blocked + 正向旁证（已证实的分支）+ 复验配方，交回协调者收口；本轮烧了 6 轮才被叫停，前 3 轮就足够输出同样的结论。

## 主壳 df-web-main 本地验证别再起 devServer：loadWebBui 悬置白页，走 prod 静态壳+反代（DFHIS-DFHIS-33065，2026-11-05）

`Promise.all([loadWebBui(), IndexedDb])`（main.js）里 `df-bui.js loadWebBui()` 在 BUI 入口不可达时**只 toast「web-bui 服务异常」、外层 Promise 永不结算** → render() 永不执行 → /login 白页。dev 配置应用 00 的 entry 指 localhost 必然不可达，所以 devServer 路线整条不可用（「web-bui 不可达壳照常可用」是 32937 时代失效结论）；boot 日志停在「开始智能预加载」且没有「数据库初始化完毕」就是中招信号。替身栈：`npx vue-cli-service build --mode test` 出 prod dist → 本地 node 静态壳 server（dist + /api→152:9000、/apps→152:8015 同路径反代）→ 152 直登 dump sessionStorage 注入 token → 先 goto 壳根 `/` 再 pushState+popstate 进菜单深链（直跳 /apps/** 会命中 152 nginx SPA fallback 拿到线上壳 HTML，测错对象）。现成脚本与全配方：`scripts/DFHIS-DFHIS-33065/`（README 含三陷阱：stub 需带 install 的 DFBuiUtils、qiankun 容器=`#apps-<id>` 非 custom element、日期窗 route 改写）。

## df-x-table 编辑单元格与壳级弹窗触发（2026-11-20 南阳南石过敏史按药品目录录入）

本地 dist 静态壳（`vue-cli-service build --mode test` + 静态壳 server + `/api`→152:9000、`/apps`→152:8015 反代 + 152 直登 dump sessionStorage 注入）跑壳内弹窗类需求时，本轮踩到的六条：

1. **菜单地址别写死，从 vuex 菜单树运行时提取**：`JSON.parse(sessionStorage.global_vuex).menu.menuList[<app>].menuTreeList` 递归 `sonMenus`，按 `caiDanMc` + `menuAddress` 匹配（同一中文菜单名可能有多条，加 `configForm` 之类参数区分），再 `history.pushState` + 派发 `popstate`。
2. **挂载容器不止 `#apps-<id>` 一种**：`#apps-<id>` 仍是常见形态（见上节 33065），但本轮病区医生站子应用挂在 `.portal-shell-inline-mount` 内、`#apps-10` 为空。判挂载就绪取两者 `innerHTML.length` 的较大值设阈值（如 >500 字符），只认一个容器会误判未挂载。
3. **route glob 要容忍查询串**：深链常带 `?requestID=...`，`**/apps/10` 这类 glob 会整体不匹配；写成 `**/apps/10**` 或用函数式 route 判 `pathname`。
4. **入口元素被个性化配置隐藏时，调组件真实事件/方法**：152 患者横幅按现场配置可能不显示「过敏史」字段，DOM 找不到可点元素。兜底顺序（逐级降级并记录 `triggerMode`）：最深可见含目标文案元素 `click` → `child.$emit('edit-gms')` → `parent.editGms()`。报告里写明实际走的是哪一级，组件直调不得表述为"用户点击验证通过"。
5. **直调组件只验证处理器接到选择值以后的行为**。本次自动化未能展开编辑单元格内的下拉，直调 `yaoPinMuLuChange(row)` 验证回填，断言读 `tableData` 和单元格内 `input.value`。`innerText` 读不到输入框的值。报告标记为组件级，逐项注明响应模拟、方法直调和仍待验证的浏览器点击。
6. **从验收要求的初始状态运行**。行内「新增」先执行 `validateAll`，直接写 `tableData` 不会同步编辑缓冲，校验仍可能拒绝新增。本次预填占位行让后续断言通过，也绕过了「无历史记录时直接录入首条目录记录」的缺陷。首条用例保持空数据，走切换方式、点选选项、点击确定的入口。需要验收持久化时再核对请求和重开回显。为验证已有行场景构造种子时，用 `columns.find(c => c.label === '<列名>').prop` 取真实列字段。

行/列定位：数据行 `.df-table__row`，列类名用表头 `[class*="column_"]` 文本反查同号 `column_N`（表头与行体同 N，别写死序号）。「选择科室」「选择开单科室」两类遮挡弹窗先确认掉再操作目标弹窗（选择科室弹窗与病人卡片配方见 `dfhis-yizhu-kaili` 的 E2E 条）。

**脱敏不要掩掉目标操作词**：本轮把「过敏史」标签一起打码，直接点不到入口。只 mask 患者身份信息（姓名/住院号/证件），目标字段标签与按钮保持可读；或改为 `screenshot({ clip })` 只截弹窗区域，从源头不引入患者数据。

## 真实 199 壳 + 本地 dist：route 拦截子应用静态资源，不用 devDebug（DFHIS-33148，2026-11-16）

不想改壳/不想起 devServer 时，可让真实 199 门户继续提供登录、接口和 CDN，只把 `/apps/04` 的静态资源换成本地构建：`python3 -m http.server 8022 --bind 127.0.0.1` 服务 `dist`，Playwright 里

```js
await context.route('http://192.168.199.101:8015/apps/04**', async route => {
  const u = new URL(route.request().url())
  // 无扩展名的单段路径是壳路由页，必须交给真实门户；不要换成本地子应用 index.html。
  if (/^\/apps\/04\/[^/]+$/.test(u.pathname) && !u.pathname.includes('.')) return route.continue()
  const local = 'http://127.0.0.1:8022/' + u.pathname.replace(/^\/apps\/04\/?/, '') + u.search
  const response = await route.fetch({ url: local })
  await route.fulfill({ response })
})
```

- **路由页不是子应用 HTML（df-web-pishisy，152 实证，2026-11-20）**：`/apps/<id>/<路由>` 返回 df-web-main 壳的 BUI 容器页；子应用入口真身是 `/apps/<id>/index.html`。错误做法是把扩展名缺失的路由页也拦截成子应用 `index.html`，这会破坏壳注入的 Vue/VueRouter 全局链，出现 `Cannot read properties of undefined (reading 'use')`、页面 0 卡片。正确做法是只回源 `js/css/fonts/img`、`config.json`、`index.html`、favicon 和子应用目录入口，路由页 `route.continue()`；子应用配置了 `externals: { vue: 'Vue', 'vue-router': 'VueRouter' }` 时也不能绕壳独立直开。
- 先断言本地子应用 JS 请求数 `>0` 且有本地静态资源成功响应，URL 到达页面不代表跑的是本地包。
- 本地构建顶栏科室可能显示「请选择」而非线上科室名，进入页面的选择器要同时接受两种文案，否则误判挂载失败。
- 临时脚本里别用 `path.join(__dirname,'..','evidence')` 存截图——脚本在 `/tmp` 时会解析到 `/private/evidence` 直接 ENOENT，用绝对 `/tmp/...`。
- 诊断下拉 `df-page-dynamic` 直接点选项不触发 `@change`：要 Enter/搜索图标选中；网格单元格用 `vm.gridComponent.getCellElement(rowIndex, dataField)` 取。

## 152 住院合成患者：授权申请前先核「在床当前住院次」（DFHIS-33003，2026-11-04）

患者级 UI 验收要向用户申请「新增一条医嘱再删除」类限定时，申请前先把目标核到位，别让用户做二次决策：

- 同一合成病人在 152 可能有多个住院次；页面床位卡只挂在**当前在床**的住院次，未入科/未安床的住院次（只出现在 `getWeiRukeBr` 待入科接口/弹窗）进不了医生站开嘱。只按姓名/预设名单筛患者会选中开不了嘱的住院次（本轮实证：授权的 159343 未入科无床位，同病人已在床的 157756 才是页面卡上的目标）。
- 申请前只读核验三件套：住院次是否当前在床、是否同一测试科室、冻结基线（现有医嘱/费用条数）。授权申请写到「住院次 ID + 单条未提交医嘱 + 正常业务入口删除 + 回读核对」粒度。
- 共享环境医疗写入触发自动审批误伤时（本轮实证：拒绝理由「关闭 Web 安全/站点隔离」但脚本并未加该参数，守卫脚本编辑也被拒），先核对脚本与拒绝记录、保持浏览器默认安全设置，整理可审查脚本 + 只读回读 SQL 后一次性申请最小授权，不带参数反复硬跑；被拒理由与脚本实际不符时报告注明，不据此判产品流程失败。

## VTE 系统 82 登录与「原生出网头」探针（DFHIS-32963，2026-11-13 实证）

152 门户跑 VTE（系统 82）真实壳探针的五条硬经验。脚本原型 `df-web-vte` 仓 `tests/e2e/real-shell/eprobe-realread.cjs`（worktree `vte-b-workbench-p1`），登录/选系统/选病区/患者列表骨架可直接抄。

- **VTE 登录必须换独立 BrowserContext**：同一 page/context 先跑完宿主护士站登录 + 选病区 + 患者列表后，再开 VTE 登录页，系统下拉 `.app-item` / `.el-select-dropdown li` 计数恒为 0（连续两轮 `VTE_SYSTEM_UNAVAILABLE`，`visibleAppItems=0,dropdownLis=0`）。改成 `browser.newContext()` 新开上下文重新登录后一次通过。症状是「下拉完全不渲染」，不是选择器写法问题——别再逐个换选择器烧轮次。
- **系统是否选中看回填值，不看点击动作**：点完候选项后轮询 `input[placeholder*="请选择系统"].value` 是否匹配 `/VTE|防治管理|820102/`（`sys82ValueOk`），最多 8 轮，为真才点登录。只看「点击返回成功」会一路走到门户 90s 超时才报错。
- **`page.evaluate` 只序列化函数体，外部 helper 全部丢失**：`probeInPage` 里引用模块级 `codeOf()`/`summarizeMessage()` 会在页面内 `ReferenceError`，表现是整段探针失败而非单条失败。用到的工具函数必须在传入函数内部就地定义；改完先 `node --check` 再跑。
- **原生请求与手工组头探针必须分流取证**：手工 `fetch` 探针带哨兵头 `x-e2e-read-probe: eprobe-realread`，`context.on('response')` 里按该头把请求分到 `manualProbeItems`，只有非哨兵请求才计入「原生头链」。手工探针优先复用最近一次原生请求抓到的白名单头值，来源标 `captured-native-headers`——手工组头永远不能当作原生请求头存在的证据。
- **挂死防护三件套**：全局 watchdog 必须 `process.exit(1)`（只设 `process.exitCode` 进程不退，跑满 runner 超时仍无 result.json）；每个 `evaluate` 用 `Promise.race` 包 12s 上限；locator 的 `innerText`/`waitFor` 一律显式 `{ timeout: 3000~5000 }`。加阶段日志 `{"event":"stage","stage":"..."}` 才能定位卡在哪一步——日志停在上一个 `recordLogin` 之后是本轮判断挂死点的唯一线索。
- **VTE 业务门禁/节点维护语义**（能力拆分 `WORKBENCH_NODE_INTEGRATION`、`currentRevision` 按评估时机匹配、`assessment/node/update|delete` 后端锁与审计）见 `dfhis-vte-system`「节点维护（修改时间/删除）真实写链路与 152 验收」节。

## 本地组件宿主 + df-ui 的 Playwright 配方（DFHIS-32963，2026-11-15）

场景：df-web-vte `tests/e2e/maintenance-editor.cjs` 用 webpack 组件宿主 + 本地 HTTP 契约桩验证真实 df-ui 交互；该证据不等于 152 在线验收。本轮留下四条可复用口径：

1. **测试宿主的 API base 用绝对地址**。错误做法：给 `createHttpClient` 传相对 `baseUrl`，组件宿主构造请求时失败，页面尚未进入业务断言就卡住。正确做法：传 `` `${window.location.origin}/api/vte/` ``，让页面与本地 stub 同源；路径前缀仍与产品适配器逐段对齐。
2. **`data-testid` 写在 `df-input` 上时直接操作该 locator**。错误做法：沿用原生组件包装层假设，再对 `getByTestId(...)` 追加 `.locator('input')`，实际 testid 已落在 `<input>` 自身，导致找不到后代。正确做法：`getByTestId(...).fill()/inputValue()`；只有 testid 明确位于行/容器包装层时才向下找 `input`。
3. **`df-dialog` 关闭等待 `hidden`，不要一律等 `detached`**。错误做法：把「关闭弹窗」统一写成 `waitFor({state:'detached'})`；`df-dialog` 关闭后可保留隐藏 DOM，等待 detached 会假超时。正确做法：对该弹窗等 `hidden`；只有条件渲染确实移除的节点（如发布后消失的按钮）才等 `detached`。
4. **`df-select` 必须走真实下拉交互，不能沿用原生 select 断言**。错误做法：对替换后的组件调用 `selectOption()` 或断言 `<option>`，控件结构已变，脚本失效且不能证明用户路径可操作。正确做法：点击 select 触发器，再定位 `.df-select-dropdown__item:visible`，用精确文本 filter 后点击；参考 `run-scenarios.cjs` 的审核状态筛选交互。

## 判 FAIL 前先排除四类假阴性

1. **keep-alive 多页签同驻 DOM**：门诊/住院等 tab 切走后子树不销毁，同一文案按钮会命中多个。必须用 `offsetParent !== null`（或当前 Playwright 版本支持的可见性过滤）只认可见元素；隐藏 pane 里的组件往往未初始化（`bingRenXxHelper` 为空），读到的 `disabled=false`、`jiaGeTx=undefined` 不是业务现状。DFHIS-32958 首跑同时误报「未选病人按钮未禁用」和「jiaGeTx 缺失」，根因都是抓了隐藏的门诊按钮。
2. **并发改源码/重编译**：测试进行中其他 agent 可能 patch、commit、杀 devServer。`died in LOADING_SOURCE_CODE: Failed to fetch` 是 webpack 重编译竞态，不是应用缺陷；`git status` 凭空出现修改也不是自己误改。出结论前核 `git log -1` + `git status --short` + devServer 端口可访问，报告写明被测 HEAD 与每次 attempt 的失败原因；HEAD 一旦移动，原结果作废，须全量复测。
3. **目标分支无真实数据**：如 152 检验科某时段住院病人为 0，不要据此判「页面不可用」。可在页面 VM 注入最小病人上下文（`patientControlInfo.zyBingRenXx`、`bingRenXxHelper.jiaGeTx`、`bingRenXxHelper.zyBingRenXx.bingRenZyId`——新版开窗前兜底会校验它，缺了直接拦截不开窗；还要注入 Vuex `config.currentKeShi`，否则下游费用接口报 `[keShiId]不可为空`）后仍走真实按钮点击/参数组装/事件发射，但报告必须标注 synthetic，并列出未覆盖的真实取数分支（如 `getBingRenHelperData`）。
4. **性能测量判据假超时（DFHIS-32974 实证）**：测 DX 表格页「点击→渲染完成」耗时时，稳定判据等不到信号会让窗口截断值冒充测量值——1000 行明细点击被测成「t_render≈90s、stable=false」，与客户报障量级「自洽」，实为判据永远为假：判据等的 DxSummary「总计N条」文案可能根本不渲染；选择器缺 `:visible` 时 `.first()` 命中相邻隐藏页签的同名 `.dx-datagrid`。**改前改后测得几乎无差是判据失效的强信号，先疑判据再疑代码**：OCR 终态截图对照（页面已渲染完而判据未触发=判据 bug）；写 15s 诊断脚本 dump 判据各信号真实值（locator 计数/文本/多采样点 DOM 长度）定位是哪一环假；判据改用业务可见信号（如「选中金额」出现）+ DOM 连续采样稳定，先在已知快的版本上验证判据能触发，再回头重测基线。共享环境（152）没有大数量级业务数据时，性能取证用 Playwright route 拦截 mock 千行明细测 t_render，不动共享环境。

读结论只认脚本写出的 `result.json` 的 `verdict` 字段：后台命令 `node x.js > log; echo E2E_EXIT=$?` 的 wrapper 恒返回 0，`tail` 还可能读到上一轮日志。DFHIS-32958 曾据「exit 0」把 attempt2 误报成 PASS，实际是 `verdict: ERROR`。参数类断言用键存在性（`'jiaGeTx' in query`）而不是值：`?.jiaGeTx` 的 undefined 会被 `JSON.stringify` 丢键、`|| ''` 的空串保留，键缺失本身就是抓错按钮的信号。

**几何断言先确认 API 形状：Playwright `boundingBox()` 没有 `.right`/`.bottom`。** `boundingBox()` 只返回 `{x, y, width, height}`，写 `menu.right` 得到 `undefined`，`undefined <= n` 恒为 false——「弹层没有越界」的断言会稳定假 FAIL（DFHIS-32963 W70 D0 实证：`clearOfEvents` 因此失败，改成 `x + width` 后通过）。页面内取 `getBoundingClientRect()` 才有 `right/bottom`；新几何判据先在已知满足与已知不满足的样本上各跑一次，确认能绿能红。

**版本/提交断言不要写死。** 把期望 commit 写死在验收脚本里（VTE `release-152-standard.cjs` 写死 `d4e6b57`），线上每次发布都会在代码没回归时产生一条假 FAIL（152 升到 `1a8257c` 后即此）。期望值从线上 `index.html` / `config.json` 或构建参数读取，或只断言「与当前部署一致」；写死值当断言等于把每次发布都当回归。

## 判 PASS 前先排除套件提前 abort 的假绿计数

**套件提前 abort 会留下假绿计数**：多用例脚本在中途抛错或提前 `return` 时，最终打印的「20/20」可能只是中断前累计的通过数，后续用例根本没跑（DFHIS-32963 W70 真实 152：D3 因「更多操作」未展开而中断，打印 20/20，修好后实为 35 条）。判绿必须同时核对 result 文件里的用例总数、最终 stage 日志停在何处、以及进程退出码；只看计数行或「>0 PASS」一律不采信。对照 `tests/e2e/real-shell/w110-node-152.cjs` 15/15 的输出同时带 passed/total 与退出码。

**反过来，提前 `return` 也会造「假红」**：summary/status/exitCode 只写在正常收尾路径时，聚焦或清理分支提前返回会让 result JSON 出现「0 FAIL 却 `status:FAIL`、exit 1」（DFHIS-32963 VTE 聚焦脚本 2026-11-17 实证：16 PASS / 0 FAIL / 1 BLOCKED，status 仍 FAIL）。把汇总收进 `finalizeSummary()` 并在每个提前返回前调用；判读时先看 summary 计数再看 status，两者矛盾先怀疑脚本，别据此重跑发布。具体修法见 `dfhis-vte-system`「W103 续」节。

## 判 PASS 前先排除假阳性：偶发缺陷单轮绿灯不算证据

客户报「偶发」且无稳定复现时，修复版与基线各单轮通过只能说明当前路径这一次没触发，既不能证明修复前有缺陷，也不能证明修复后已解决。DFHIS-33053（门诊西成药剂量回车焦点）实测：修复版与 HEAD 基线单轮 UI 都通过，运行态只够证明修复版行为正确；根因覆盖只能靠单测反向验证（新 spec 在旧代码 13/15 失败）或时序注入/多轮压测。报告写「未复现 + 轮次 + 基线对照」，不得写成「现场问题已解决」。

## 判 PASS 前还要排除 locator 假阳性：业务缩写禁用整页子串

目标字段/列的 PASS 判据必须绑定其 `dataField`、目标组件内的精确 class 或 `data-testid`，不能用 `body.innerText.includes(...)`、整页正则或通用文案子串。DFHIS-32963 B23 首轮用「VTE」子串命中了跌倒徽标的「VTE0人」，产生假通过；总控打回后改为 VTE 列 dataField 与 `vte-xian-shi--*` 精确锚点。新增断言先用已知负例验证不会误中，再采信正例。

参数开关关闭时，目标接口零调用只能证明 fail-closed；接口已调用但无业务数据只能如实写「0 行」。两者都不是目标渲染/交互已通过。修正判据并重跑后，同步推翻旧报告中的 PASS 数字，不能让首版「全通过」继续留在交付文档。

只用于本地取证的结果 JSON/PNG 放仓库已忽略的 `artifacts/`（没有规则就补 `.gitignore`），患者截图不提交、不随技能脚本归档；需要上传时仍按下面脱敏规则逐张核对。

## 判 PASS 前先排除「测试数据自带答案」的假绿（2026-11-17 实证）

**用例起点必须复现用户报障时的状态**：当目标功能的可用性取决于用户尚未完成的前置项时（例：VTE 保存草稿要求逐项确认禁忌），若测试病例从既有记录恢复出答案、或脚本在断言前主动补齐前置项，就会把「用户实际无法保存」的页面测成 PASS。DFHIS-32963 W103 三返即此：病例进入页面时 29 项禁忌已有历史答案，完整脚本又逐项确认，导致「只填评分、禁忌未确认」的初始态从未被覆盖，用户随即贴图打回「无法保存」。

- 正确做法：从用户报障时的原始状态开始（清空/新建/无历史回读），再走完整动作链并断言**结果**；至少补一条「前置未完成 → 目标按钮禁用且原因可见 → 补齐后恢复可用」的反例。
- 看到「全绿」先问一句：这条用例的起点是真实用户起点，还是测试替用户把难走的路先走完了？
- 与本节「禁用不记 PASS」「断言先问能不能红」同族；细节见 `dfhis-vte-system`「W103 三返」节。

## 患者数据截图：按列 dataField 脱敏，上传前逐张核对（DFHIS-33033，2026-11-05）

- **错误做法**：按表头/单元格索引批量打码（`headers[i]` 对齐 `rows[j].cells[i]`）。DevExtreme dx-data-grid 有固定列、列显隐和表头顺序差异，索引一旦错位，右侧列（姓名、住院号）就漏打码；本轮因此把未完全脱敏的截图传上了云效。
- **正确做法**：从 grid 实例取列定义，按 `columnOption(i, 'dataField')` 建 dataField→列号映射，只对敏感 dataField 的单元格清空文本；函数返回 `maskedCols` 逐列核对，截图后、上传前再打开图片确认。
- 云效附件和评论都没有删除工具，上传即不可撤回；漏打码只能补发脱敏版并在评论说明，旧附件需人工到页面删除（见 `yunxiao-requirement-archiver` delivery-workflow 的 no attachment-delete 条）。

## 参数门控功能在共享环境的取证：前端门控改浏览器响应，后端门控走受控快照切参（2026-11-13 / 2026-11-30 实证）

目标 UI 行或业务分支由参数门控时（例：医保信息弹窗的【关联诊断】行需 参数【门诊病历_启用医嘱与诊断绑定模式】=1/2，而共享 152 上是 0），先按参数消费位置分两级处理：

- **错误做法（整条弯路都走过）**：手搓 SQL 改共享库参数表 → 造医院级参数行 → 只 `HDEL ... 00` 或漏清 Redis/漏清前端 IndexedDB `window.db.tb_canshu`（10 小时过期）；共享环境被改脏、参数还不生效（缓存 TTL=-1，键名大写 `GONGYONG:CANSHUXX:<参数名>`，见 `dfhis-canshu-getlist-cache`），导致测试实际走了旧路径甚至忽悠说测完了。
- **Level 1（纯前端参数门控，后端不读该参数）——改浏览器侧响应 + 清 `tb_canshu`，不改共享库**：
  1. 在**浏览器侧**拦截参数接口再放行——`context.route('**/api/gy-jichufw/canShuXxWh/getList*')` → `route.fetch()` 取原响应 → 改 payload 里目标参数的 `canShuZhi` → `route.fulfill({ status: 200, body, headers })`；
  2. **同上下文切换参数测多分支时，必须先清前端 IndexedDB 缓存**：`getCanShuList.js` 在 `window.db.tb_canshu` 缓存参数 10 小时（`1000 * 60 * 60 * 10`），命中时不发 `/getList` 请求，route 拦截也不会触发！每次切参必须换新 `browser.newContext()` 或执行 `await page.evaluate(() => window.db?.tb_canshu?.clear?.())` 后 reload。
  3. 属**条件构造证据**，交付评论必须写明"浏览器侧拦截参数接口置 1，未改数据库、未改服务端"。
- **Level 2（后端 `ParamQuery` / BFF 也消费该参数的全链路门控）——走 `his-workflow-harness` / `dfhis-company-environment` 受控切参闭环**：
  - 使用 `node ~/.agents/skills/his-workflow-harness/scripts/his-workflow.mjs ui-e2e-sandbox ... --environment local-152 --param "040101:<参数名>=<目标值>" --allow-mutations`（或直调 `dfhis-company-environment/scripts/his-param-consistency.mjs apply/restore`）。
  - 工具自动完成：**快照原值 → 按回退链更新 DB → 整键 `DEL GONGYONG:CANSHUXX:<参数名>` → DB+Redis 回读校验 → 执行测试 → `finally` 强制还原 DB 并再次 `DEL` 缓存 + 回读校验**。
- **单变量差分**：同一门户 / 同一病人 / 同一弹窗，只换被测包——`context.route('**/apps/00/**')` 把共享组件仓的请求回源本地 `dist`（部署文件名带 hash，要把 `js/app.<hash>.js` / `css/app.<hash>.css` 退化映射到本地同名主文件），再对比几何量与命中点。弹窗类几何取证口径（面板是否挂 body、是否越出弹窗边界、`document.elementFromPoint` 命中点）见 `scripts/<工单号>/README.md`。
- **提示框层**：技术提示框（如"SQL执行异常"）是 `position:fixed`（`offsetParent === null`），关闭它要用 `getBoundingClientRect` 判可见，否则"确定"按钮的命中点测量会被它带偏。
- **取不到目标控件就换判据**：不要停在"渲染不出来"，改用几何/命中点差分把结论做实（缺陷态 vs 修复态的同一个量），并把条件构造的范围写进交付评论。

## 测完就更新本技能

页面测试收尾时，如果留下了能登录并打开目标页的稳定脚本：

1. 整目录复制进 `scripts/<工单号>/`，连同本地 require 依赖；`.cred`、node_modules、截图产物不带；硬编码口令改成环境变量读取。
2. 在 [references/keepers.md](references/keepers.md) 加一行或替换该工单已有行，规则见其「收录规则」（`probe*`/`step*`/`debug*` 不收；同目录有 `verify`/`final`/`accept` 最高版本用那一份；产品仓规格进「产品仓缓存」表且目录名去点）。
3. 未入包的本机临时行记 `references/.keepers.local.md`（点开头文件不随技能池同步）。
4. 不记录口令、token、cookie、`.cred` 内容，不把整份脚本复制进 SKILL.md 正文。

本机若有云效归档工作区（取 dfhis-environment.json 的 `archiveWorkspacePath`），`scripts/<工单号>/…` 与工作区同名相对路径一一对应，活副本在工作区。用户明确要求整库重扫时才重扫工作区，跳过 `node_modules`、`code`、`dist`、`build`、`target`、`.git`；平时只改刚测的那一行。

## 关联技能

- 场景 JSON 怎么跑：`yunxiao-requirement-archiver` 的 `scripts/e2e/README.md`
- 登录配方源码：本技能 `references/login-recipes.md`
- 跨平台路径/Playwright 自动解析辅助模块：本技能 `scripts/_portable_e2e_env.cjs`（读取 `YUNXIAO_WORKSPACE`、`DFHIS_SKILLS_ROOT`、`PLAYWRIGHT_NODE_MODULES`、`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`）
- 脚本适配（口令/机器路径/依赖）：本技能 `scripts/README.md`
- 沙箱证据：`dfhis-ui-test-delivery`
- 环境与口令：`dfhis-company-environment`
- 药房工作站住院发药页交互链与卡顿根因：`dfhis-yaofang-yifayao-click-perf`
- 过敏史弹窗（guoMinS）业务链路与数据集：`dfhis-guominshi-luru`
- DevExtreme 右键菜单被窗口裁切/无滚动条（弹层挂 body、隐藏空菜单陷阱、199 探针）：`dfhis-devextreme-context-menu-clip`
- 集成 E2E 是否必跑：`his-workflow-harness` 的 Requirement E2E Gate
- 规则配置系统（df-web-guizeyq）规则维护批量导入查询口径、手术分页接口关键字入参：`dfhis-guize-rule-import`
