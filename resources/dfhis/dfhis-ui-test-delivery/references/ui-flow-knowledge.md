# DFHIS UI flow knowledge

Treat entries as reusable candidates and revalidate visible UI in the selected environment.

## 199 原质控页面正向链路（2026-10-17，DFHIS-31942）

- DF原MessageBox确定按钮在`nativeEnterToConfirm()`中检查`entered`；只有`afterEnter()`才置true。可见、enabled及Playwright几何稳定不能替代该动画门禁，过早鼠标点击会无声忽略，原业务仍idle且controller未创建。实际点击前从弹窗DOM/Vue祖先只读等待`entered===true`或明确after-enter完成，再点原按钮；不调用内部确认函数、不写entered、不包装$confirm来改变调度。源码单一事实：`web/df-web-base/df-ui/src/packages/message-box/src/main.vue`。本轮0模型探针与失败报告见qc-ai `artifacts/his-qc-no-deductions-20261018/start-probe*/`；最终真实门禁验收以之后报告为准，不用本源码解释预报成功。
- 复用病历质控正常门户登录和全院运行质控评分菜单。评分页以实际`.bingrenTop`的Vue父链找到同时具备`pingFenTab`和`generateBtnAiZk`的组件；先逐字段核患者、就诊、质控类型及真实规则表，再允许用户已批准的一次原页面动作。导航复用入口和本机未入包候选见dfhis-e2e-reuse的`.keepers.local.md`，不把固定病例脚本直接同步团队。
- `generateBtnAiZk({fromAgent:true})`与原APP桥复用同一方法，但不是Electron鼠标点击或ACK验收。AI建议保存/页面回填、正式评分保存是不同动作；正式保存接口须禁止，并读回正式评分/明细与执行前一致。返回成功及建议数量不证明全部规则通过或临床结论正确。
- 地址有效标志、更新枚举、元数据探针和发布制品门禁的单一规范见`his-agent-platform-architecture/references/his-qc-login-config-recurrence.md`，此处不重复维护。
- 2026-10-18实际后台页面验收：AI质控按钮由`rightActiveName==='AiPingFen'`控制，仅切换到实际AI标签后才存在。先定位`[role="tab"]`的AI标签并真实点击、断言选中状态，再定位原按钮；不要把原评分标签下找不到AI按钮误判为产品发布丢失，也不通过写Vue状态跳过导航。隐私遮挡CSS若隐藏了控件，定位先用CSS/文本查询再只恢复目标控件及其子节点的可见性，不改权限/业务状态；保留该测试夹具局限。
- 全请求route拦截跨页面导航时，已取消请求的`route.continue()`可能报`Fetch.continueRequest: Invalid InterceptionId`，未处理的Promise会直接终止Node，连finally报告也来不及写。仅对明确的导航取消/页面关闭分类收口，其他拦截错误计数并使验收失败；模型/业务错误不吞掉。独立保存脱敏stage/请求计数，旧失败证据原样保留。无报告不等于无模型调用：本次须只读统计节点任务入口访问记录并确认日志本身有流量，核模型start=0后才允许新的测试提交；一旦start已发出，先恢复同任务/核对写入，不能新建任务来掩盖旧结果。证据：qc-ai `artifacts/his-qc-background-20261018/real-ui*/`。
- 本轮最终脚本经真实鼠标与线上后端验证9/9，导航索引见`.keepers.local.md`。区分AI建议保存和正式评分/临床写入：runner通用allowMutations=false不能推断所有下游服务零写入；`build_report.py`默认“否（默认安全模式）”必须用实际合同和服务回执补正。本轮34条获准AI建议保存并读回，正式保存0、正式基线不变；不要为了保留“只读”标签隐瞒获准建议写入，也不把它升级为正式保存授权。

## 199 SP20 患者桥灰度验收（2026-10-17，DFHIS-31942）

- `.portal-menu-button` 在选科弹窗未关闭时也可见，不能作为选科成功判据。真实登录后等待 `.df-dialog:visible,.el-dialog:visible` 的“选择科室”，在弹窗过滤框输入精确测试科室、选中该行、点确定，并等待弹窗隐藏。不要让“测试住院科室”被模糊的测试患者正则匹配。
- 仅选择短、无空白、且不含科/病区/医院/检查/检验的既有测试患者名称；可传精确命名主体。卡片视图从该名称上溯最近 `.is-card` 双击，不要取整个多卡片祖先。无符合主体时停止，不新增入院或挂号。
- devDebug灰度的 `df-web-bui` entry 需保留 `/apps/00/` 相对路径，或明确使用buiDebuggerUrl。住院 `loadWebBui` 会自己拼上origin；写入绝对URL会产生 `origin+origin/apps/00/`，工具桥注册可能仍成功，但业务编辑页一直加载，不能据此宣称整个子应用验收通过。其他子应用按实际app-map处理。
- SP20住院生产包可将 `app.<hash>.js` 放在dist根，不一定在js目录。灰度路由必须按精确内容哈希解析相应构建文件，不能误取在线旧包。保留真实后台和登录鉴权，不伪造token或患者上下文。
- 患者初始化200、工具session200和实际工具ACK/卡片结果是三层证据。先证明卡片真实可读，再验证来源切换/刷新；重启后允许旧session409，但必须随后自动重新初始化/注册200并重新读取。JSON仅记录布尔/计数/合同状态，禁止保存患者ID、病历正文或请求token。
- 最新可复用脚本候选见dfhis-e2e-reuse的DFHIS-31942/node-bootstrap行；应用、loopback隧道/认证代理由受控外层提供，验毕关闭代理、SSH反向隧道和Electron临时CDP端口。不要为验收刷新医生已有未保存HIS页面。

## Browser-shell initialization

- The 152 shell reads `window.chrome.isDfHisLauncherStart` and otherwise probes `ws://127.0.0.1:17790/ws`.
- Run an unaltered browser first. For a separate business-flow control, the container may initialize `window.chrome.isDfHisLauncherStart = false` before navigation to select web fallback without faking a launcher/login/token/menu/business context. This initialization is a test fixture, not proof of ordinary-browser or Safari compatibility; preserve and report both results independently.
- A title plus HTTP 200 can still be a white screen when the launcher object is missing. Require visible body text and inspect the final screenshot.
- 2026-10-17 user reported Safari blank login at199.101:8015. Unaltered Chrome121 without`window.chrome` reproduced HTTP200/all21 referenced assets200/no pageerror but body text0 and all4 login controls hidden; the separate initialized control showed all4. The actual deployed main bundle contained7 direct`window.chrome.isDfHisLauncherStart`reads, and Login/index.vue computed logo/title/background read it without a guard. Vue-render failures need not surface as pageerror. Do not dismiss this as cache/network or claim prior initialized E2E covered it. Evidence:`/Users/jianzhu/his-login-diagnosis-20261017-NzobAd/DFHIS-31942/reports/login-diagnosis.json`; diagnosis only, not a deployed frontend fix.
- Subsequent code fix was pushed to16.1/15.3/SP20 and passed6 isolated compiled-bundle login-page/system-selection cases; publication was explicitly deferred by the user, so do not turn those local override results into online Safari recovery. Component/branch-default regression details live once in`dfhis-frontend-unit-test-guide`under主壳浏览器对象缺失与原生品牌兼容回归. Evidence:`/Users/jianzhu/his-login-diagnosis-20261017-NzobAd/verification.md`.
- On macOS, a running Chrome bundle can be an invisible headless automation instance with temporary`--user-data-dir`and`--no-startup-window`. Before deleting a profile or killing Chrome, inspect only sanitized startup flags and distinguish it from the normal user instance. In the same incident,`open -n -a 'Google Chrome' --args --new-window about:blank`started a normal instance without stopping the automation or resetting user data; browser extension reconnected and visible login controls were verified. Bundle-ID GUI selection may hit the invisible instance; use a known PID when the supported native interface is ambiguous. Do not use broad`pkill Chrome`or erase the user's profile.

## 病区护士站（120101）

### Login and ward selection

- URL candidate: `http://192.168.199.101:8015/`; prefer the current environment override, such as 152 at `http://192.168.1.151:8015/`.
- Login controls: `请输入账户/账号`, `请输入您的密码`, `请选择系统`, `【120101】病区护士站`, and `登 录`.
- The ward dialog is titled `选择病区`. Wait for it before choosing the currently visible exact `测试病区` or `测试病区2`; an immediate count can produce a false absence.

### Patient list tabs

- The `病人列表` page exposes `在院病人`, `出院病人`, `转科病人`, and `授权病人` entry tabs.
- For a rule in the shared patient operation handler, test direct `出院病人` and `转科病人` entry points when they expose the affected right-click action.

### Consultation query

- Navigation candidate: `菜单` → `会诊查询`; wait for `请输入患者姓名`.
- Historical data may require widening the first date input to `2026-03-01`, selecting exact status `发起`, and querying by patient name.
- DFHIS-31774 verified datum: `测试318`, inpatient number `26000034`, `zaiYuanZt=2`, consultation date 2026-03-18. Revalidate before reuse.

### Safe fee-entry assertion

- Right-click the patient row/card and choose exact `费用录入`.
- A blocking case must assert the prompt and absence of the fee-entry dialog or `/FeiYongLr` route.
- A regression case may open fee entry and close it without entering projects or clicking save, submit, or charge.

## DFHIS-31774 execution lessons

- `出院病人` is a direct patient-list tab. Its observed right-click menu did not contain `费用录入`; verify absence directly instead of expecting a post-click alert.
- For `转科病人`, widen visible `开始日期/结束日期`, select `转出/转入` as needed, then query.
- DevExtreme virtual grids can attach hidden duplicate rows. Scroll the target into view and reacquire a visible cell instead of blindly using `.first`.
- Verified blocked datum: `测试体温单 / 25007050 / zaiYuanZt=2`. Verified regression datum: `测试王 / 26000062 / zaiYuanZt=0`. Revalidate both before reuse.
- If no visible `zaiYuanZt=1` datum exists, keep the case collected and mark it skipped with the exact prerequisite; do not mutate the database to manufacture a pass.
- Run every case with safe reachable data. Report totals against generated cases, not only collected automated tests.

## 病区医生站 / 医嘱开立（DFHIS-32753）

入口：壳 `df-web-main`（web-bui）→ 住院 → 病区医生站（应用 id `10`）。业务路由
`/apps/10/<bingRenKey>/<tab>`；本需求用 `.../yiZhuKaiLi`（医嘱开立）。

### Frame / 路由

- 壳在 origin 根，业务应用挂在 `/apps/10/` 下（`publicPath` 替换）。壳会请求 `/apps/10//config.json`
  （双斜杠）——`route` 拦截时**必须先归一化重复斜杠**，否则永远命中不了本地产物而静默回落到远端。
  没有扩展名的路径要回 `index.html`（history 路由），有扩展名的未命中路径用 `route.continue()` 放行。
- 业务页在**独立 frame** 内。工作 frame 的判据：`frame.url()` 含目标 `bingRenKey`。
  用 `input#kai-yi-zhu` 找 frame 是可行的，但**不能**用它判断 F1 面板是否展开（见下）。
- 自证在测本地产物：统计 `served` 集合里 `app.<hash>.js` 的实际文件名，与部署包比对。

### 导航（必须走壳自己的确定性入口，不要坐标点击）

- **选科室**：科室弹窗表格行点击不会写入选中态（`tr` 不获得选中 class），点「确定」因此无效果。
  改为调壳 store action `st.dispatch('handleSetPosition', {yingYongId, position})`（与
  `positionInfo/quickChoosePosition` 同路径）。`officesList` 由壳异步拉取；若浏览器 profile 已持久化岗位，
  它会一直为空——此时以「病人列表能命中目标病人」作为已进入正确病区的可观察证据。
- **开病人**：病人列表是 DevExtreme 网格，**真实鼠标事件到不了该区域**（所有 frame 的 document
  捕获监听均为空）。改为从网格组件 `$props` 取真实行对象，再
  `window.globalEvent.emit('openPatientTab', row)`（壳自己的打开病人通道，与双击同路径）。
  住院病人判据：`row.menZhenZyBz === '2'`。

### F1 开嘱面板

- 打开：点页脚 `div.footer-button` 中文本匹配 `F1(开嘱|费用)` 的按钮。
- **`input#kai-yi-zhu` 始终在 DOM 里，不是面板展开的证据**：面板关闭时
  `index.vue:81` 给根容器打 `border:none; height:0; margin:0; padding:0; overflow:hidden`，
  而 Playwright 的可见性判定不看祖先裁剪 → 假阳性。正确判据：
  `document.querySelector('.kaizhu-wrapper').getBoundingClientRect().height > 50`。
- 面板内的「取消」只清空表单、**不收起面板**（高度仍 > 50）。要收起还需把页面 `kaiZhuShow` 置假
  （等价于 `v-model` 的收起分支）。
- 页面组件 vm（持有内存未保存医嘱列表 `$refs.YiZhuList.yiZhuList`）通过 F1 vm 的 Vue `$parent`
  链上溯获得；F1 vm 由 `.kaizhu-wrapper.__vue__` 拿到。
- F1 面板「确认」只写内存列表（`index.vue#handleKaiZhuSubmit` 仅写 `$refs.YiZhuList.yiZhuList`），
  服务端写入只发生在页面级**保存 / 提交医嘱**。验证时点「确认」即可，**永不点保存/提交医嘱**。
- **期效 radio 的可见文案是 `长期` / `临时`**（不是「临时医嘱」）。在真实 `input[type=radio]` 上派发 `click()`。

### 表单控件驱动方式（合成输入对这些组件无效）

- 选药 `DfFuHeYiZhuSouSuo` 的 popper 在合成输入下永不渲染。改为调组件自身
  `$refs.fuHeSearch.handleSearch(kw)` 取真实候选 → 再调面板自身 `vm.handleSelect(item)`。
- `df-page-select`（给药方式 / 频次）同样驱动不了真实下拉，改为
  `vm.onGeiYaoFsInput(item)`（等价模板 `@input`）、`vm.pinCiChange()`（等价模板 `@change`）。
- 单次剂量：写 `vm.formData.jiLiang` 后 `await vm.onJiLiangBlur()`。
- **给药方式必须按 `GEIYAOFSID` 匹配**：字典里「静滴」是「续静滴」的子串，按名称精确匹配有歧义。
- 给药方式下拉本身是过滤后的：`kaiZhu.vue` 拉字典后
  `filter(d => d.SHIYONGCFLX.charAt(0) === '1' || d.SHIYONGCFLX.charAt(1) === '1')`。
- 面板告警通道：`checkYiZhuTimeValidate` 走 `window.DfUi.Message`，**不是** `vm.$message`；两者都要 patch 才能不漏。
- `beforeBuildYiZhu` 是选药时构建的 ~121 键对象，只在选药与 `submit_yaoPin` 内部重建，不要假设它跟随表单实时更新。

### 陷阱：「确认」后列表不增长——库存不足弹窗（组件弹窗，不是 $confirm）

`submit_yaoPin` → `checkKuCun([yiZhu])`；命中库存不足时 `checkKuCun` **不返回**，而是把 `resolve`
作为回调 `$emit` 出去，最终由 `dialog/kuCunTips.vue` 的 `open()` 返回
`new Promise(resolve => { this.resolve = resolve })`。**不点该弹窗，Promise 永不 settle，
未保存医嘱列表不增长**（应用正常交互，不是缺陷）：

```js
// mixins/yaoPin.js:2586 / 5330 / index.vue:7846 / dialog/kuCunTips.vue
const kuCunConfirm = await this.checkKuCun([yiZhu]); if (kuCunConfirm === '0') return this.clearLoading()
return new Promise((resolve) => { this.$emit('ku-chun-bu-zu', kuCunBzList, yiZhuList, resolve) })
async kuCunBuZu (...) { const res = await this.$refs.KuCunTips.open(...); resolve(res) }
submit () { this.resolve(this.totalYzList) }   // 「确定」→ 流程继续
close ()  { this.resolve('0') }                // 「取消」→ submit_yaoPin 直接 clearLoading 返回
```

- 点主按钮**「确定」**继续；**不要点「取消」**。该弹窗只做内存确认，不落库。
- 定位方式：按可见 `button` 文本 `/^确\s*定$/` 找候选，再从按钮向上找**最近的、innerText 含
  「库存不足提示」的祖先** = 弹窗根节点（标题与按钮的最近公共祖先）。标题/表格/截图都从这里取。
- **排查同类「无网络活动却卡住」的正确手法**：用 `addInitScript` 包一层 `window.Promise`，
  记录每个**显式构造**的 Promise 的构造栈（`async` 函数用的是内建 `%Promise%`，不受影响）。
  卡住时 dump 未 settle 的栈，即可直接读出 `checkKuCun ← submit_yaoPin ← submit` 这样的调用链。
  只探 `vm.$confirm` 会漏掉这类**组件弹窗**；只看过滤后的 API 日志会误判成「没有请求挂起」。

### 本环境已验证数据（复用前请重新只读校验）

- 病人 `周泽鸽`，`bingRenZyId=158330`；初始内存未保存医嘱行数 374。
- 给药方式绑定卫材（`df_zhushuju.gy_geiyaofsjfxm`，`xiangmulx='4'` 且 `zhuyuanjffs<>0`）**仅三条**，
  卫材 id 在 `shoufeixm` 列（不是 `jiageid`）：
  `静滴 6972 → 4776688 一次性使用穿刺针(shuliang 2)`、
  `续静滴 6973 → 4769789 一次性使用吸痰管(shuliang 1)`、
  `头皮静滴 6971 → 4774004 一次性胃管(shuliang 1)`。
- **但这三条里只有 6973 能在页面上选到**：`df_zhushuju.gy_geiyaofs.zuofeibz` 对 6972 与 6971 均为 `1`（已作废），
  给药方式字典不下发作废项——运行时页面字典 84 项中只有 `6973:续静滴`。
  排查这类「字典里查得到、页面上选不到」时，**先查 `zuofeibz`**，不要误判成前端过滤或脚本问题。
  （页面另有一层过滤：`SHIYONGCFLX` 首位或次位为 `'1'`；三条都是 `'1100'`，都过这一层。）
- 「临时可使用长期频次」（`df_zhushuju.gy_pinci`：`pincilx∈{1,3,4}` 且 `linshiksybz=1` 且未作废）
  在本环境**只有 `BID(YIRICS=2)` 与 `TID(YIRICS=3)`**；`QD(1)`/`QID(4)` 的 `linshiksybz=0`。
  所以「缺陷乘数 YIRICS」在本环境可取的缺陷值只有 2 与 3——用同一绑定配不同频次来覆盖乘数变量，
  比依赖多个绑定更可靠。
- 卫材医嘱行判据：`yiZhuFl=14` 且 `shuJuLy=17`，`guanLianYzId` = 主药 `yiZhuId`，
  **`yiZhuXmId` = 绑定的 `shoufeixm`**（用它做绑定匹配，比名称子串稳）；
  名称字段可能是 `yiZhuXmMc`/`yiZhuMc`/`yaoPinMc` 之一，断言时按序兜底。
- 本环境该病人（`周泽鸽`）所开主药 `0.9%氯化钠注射液` 库存为 0，**每个用例都会弹「库存不足提示」**（见上）。

### 截图证据：新行在列表末尾，必须先把网格滚到底

- 医嘱列表是 DevExtreme 虚拟滚动，**新增（未保存）行追加在列表末尾，不滚到底就不会渲染**。
  不滚动直接截网格 → 截到的是中间的历史行，看着「列表没变化」，实际新行已在内存里。
- 滚到底：取网格内 `.dx-scrollable-container`，置 `scrollTop = scrollHeight` 并
  `dispatchEvent(new Event('scroll', {bubbles: true}))`（DevExtreme 监听原生 scroll 事件），
  等 2–3 秒再截图。
- 更稳的双重证据：**内存对象**给出精确数值（`yiCiJl`/`yiCiYl`/`daYinJl`/`zhiXingYl`/费用行 `shuLiang`），
  **滚到底后的 DOM 行文本**证明这些值确实渲染在页面上。两者都留，别只用其中一种。
- **不要用 `page.screenshot({clip})` 拍网格特写**：Playwright 的 `clip` 用**页面坐标**，而在 qiankun
  子应用 frame 内 `getBoundingClientRect()` 返回的是**frame 视口坐标**，两者差一个滚动偏移；
  实测特写会稳定落到目标行**上方约 2–3 行**，看着像"列表没变化"。直接整视口截图即可稳定拍到网格底部的新行。
- 三个网格选择器片段（滚动 / 读行 / 特写）必须共用**同一个** `GRID_SEL` 常量；各写一份
  `[.dx-datagrid, .df-table, ...]` 会各挑到不同容器。

### 生成医嘱行的期效由频次类型重算，不取界面单选（`source-confirmed`，既有 DFHIS-32116 逻辑）

界面「医嘱期效」radio 不是生成行期效的最终来源。提交时 `mixins/yaoPin.js:2292`：

```js
if (isLinShiKsyPinCiForm(this.formData)) { yiZhu.changQiLsBz = 2; yiZhu.linShiKsyBz = 1 }   // 取界面选择
else { yiZhu.changQiLsBz = PINCILX === 2 || 领药方式 === '8' || 出院带药 ? 2 : 1; yiZhu.linShiKsyBz = 0 }
```

`isLinShiKsyPinCiForm`（`utils/linShiChangQiPinCi.js:39`）= 临时 + 长期频次(`PINCILX=1`)且
`LINSHIKSYBZ=1` + 领药方式≠8 + 非出院带药。

- **界面选`临时`、频次却不是"临时可使用"（QD/QID 的 `LINSHIKSYBZ=0`）时，生成行实际是`长期`。**
  断言期效要读**生成行**的 `changQiLsBz`，别读 `formData.changQiLsBz`——后者在提交前一直是界面值（实测
  `formData.changQiLsBz="2"` 而生成行 `changQiLsBz=1`），只看表单会得出错误结论。
- 因此"临时 + 非临时可使用频次"这种组合**在生成行上不存在**，无法作为用例的实际执行场景；
  这类用例要按实际生成值（长期）描述，或改选 BID/TID 才真正落在临时分支。

## 152 检查申请单纸张回归（DFHIS-32807，2026-10-20）

- 已验证：正常登录病区医生站 → 可见选科弹窗确定 → 既有测试患者双击 → app 10 frame 内“选择开单科室”确定 → 检查医嘱右键“查看申请单”。本次真实鼠标可用，无需写 Vue 状态或删除遮罩。
- “全部”同时存在可见和隐藏副本，`getByText('全部').last()`可能命中隐藏项；限定 `label:visible`。旧截图的检查项目可能不在“在用”筛选中，应切到可见“全部”，仅保留“检查”，用真实既有行，不造临床数据。
- 灰度包要归一化 `/apps/10//` 并核对实际 app 哈希及 config SHA。预加载下载 app.js 不代表页面挂载，另断言 frame 内真实医嘱行与申请单编辑器。
- 文书原始尺寸应读实际已保存申请单的 pageSize；模板维护界面当前设置不是历史文书已经重新生成的证据。取消当前纸张单选后捕获真实 PDF Blob，读取 MediaBox 与打开前 pageSize 比较；只留几何数据，不留含患者内容 PDF。
- 可复用自动化与证据：需求工作区 `DFHIS-32807/evidence/ui-test/DFHIS-32807/automation/verify.cjs`。独立 SDK 反例覆盖与真实文书链路分开报告；Linux 壳 HTML→PDF 不等于 Windows 壳出纸。


## 急诊预检分诊预检清单（DFHIS-32776，2026-10-21，152/151 壳子）

- 登录壳子 `http://192.168.1.151:8015/`，系统抽屉选【急诊预检分诊】，科室选择弹窗选【急诊科】；落盘路由 `/apps/27/yuJianFenZhenNew`（旧入口 `/apps/27/yuJianFenZhen`）。
- 默认停在**预检报告**页签；预检清单查询栏（分诊科室）要先点 `.df-tabs__item` 文本“预检清单”切过去。右侧报告表单里也有一个“分诊科室: 请选择”，按文本找标签会误命中，查询栏必须限定 `.fenZhenKs`。
- 勾选/选择下拉（df-select）在 teleport 层，Playwright locator 点击报 “Element is not visible”；用 `MouseEvent('mousedown'/'mouseup'/'click')` 在页面内派发即可稳定选中，选项容器是 `.df-select-dropdown__item`。
- 预检清单与预检报告各有一个 `.dx-datagrid`，`.dx-data-row` 会串数据；要按 `innerText` 含目标表头（如“电话号码”）挑出目标表格再读行。
- 导出按钮打开“导出配置”弹窗，勾选列后点弹窗内“保存”才会生成文件；导出复用 `getTableListFetch`，请求体带 `pageIndex=1/pageSize=100/fenZhenksId`，下载得到 `预检清单.xlsx`（sharedStrings 可直接核对表头）。
- 最终分支灰度：`sessionStorage.devDebug='test'` + `sessionStorage['df-web-pishisy']='//<host>:<port>'`；151 壳子的 `app.63536037.js` 里可确认该键名。灰度资产与 `/api` 都走壳子同源网关，接口不会落到子应用 dev server 的 proxy。
- 最终分支未部署时，在 UI 沙箱容器内自托管 dist（`127.0.0.1:8100`，CORS `*`）再灰度加载，不要指向 Mac 的 LAN 地址；容器内 `localhost` 不是 Mac。实现与断言时序见 `ui-execution.md` 同名小节。
