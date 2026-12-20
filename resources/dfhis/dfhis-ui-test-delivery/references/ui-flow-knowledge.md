# DFHIS UI flow knowledge

## 保存/删除缺陷必须复测原业务动作（DFHIS-31939，2026-11-01）

用户要求验证“删除医嘱后保存病历”时，发布成功、JAR 摘要一致、健康 UP、登录和列表查询只能算部署 smoke，不能据此结束任务。用户已明确要求在测试环境复测保存/删除，应使用命名测试患者和可追溯就诊执行所需业务动作并清理测试医嘱，不再自动降级成只读验证。回执、服务端回读、同日兄弟就诊隔离、重复删除幂等分开记录。

该次可复用配方：当前模板的 `codeMap` 按显示名找到主诉，再通过 `bindBingLiFieldTextData([{code,name,bingLiNr}])` 填入测试文本；不要改校验参数或只改 DOM。RichEdit 的可见占位文本可能被选择光标层遮挡，隐藏输入 iframe 的普通插入文本不一定提交到模型，应回读 `curBingLiRef.getDataSource()` 确认主诉确实非空。检验申请的必填多选框要选择真实选项，输入搜索文本不算已选值。

中断恢复先读测试对象台账和最后成功回执：已建档/已挂号就沿用，不能重跑整套造出更多就诊。保存接口的真实请求体是 `dtoMzYiZhus`、`dtoZjJiuZhenXx`，删除态兼容数字 `2` 与字符串 `Delete`；统计错键会误报“删除清单为空”。保存请求不记录 Authorization/Cookie 等鉴权头；接口重放使用当前内存凭据与新 requestID，明确它是补充幂等测试。

Treat entries as reusable candidates and revalidate visible UI in the selected environment.

## Browser-shell initialization

- The 152 shell reads `window.chrome.isDfHisLauncherStart` and otherwise probes `ws://127.0.0.1:17790/ws`.
- In the container, initialize `window.chrome.isDfHisLauncherStart = false` before navigation. This selects the real web fallback without faking a launcher, login, token, menu, or business context.
- A title plus HTTP 200 can still be a white screen when the launcher object is missing. Require visible body text and inspect the final screenshot.

## 病区医生站会诊查询（DFHIS-33012，2026-11-03）

- 151 门户登录时，先触发账号输入的失焦/密码框焦点，再打开 `请选择系统`；系统列表可能是 `.applicationPop .app-item` 抽屉，也可能是 `.el-select-dropdown li`，元素文本可能带编码，按包含「病区医生站」轮询定位。登录后从「菜单」进入「会诊查询」，核对可见业务页签和真实页面内容。
- 本轮测试账户登录后未出现选择科室弹窗，从菜单进入的会诊查询返回「科室ID不能为空」。这只能证明目标页面挂载，不能证明查询、详情或模式 3 业务交互；后续用有科室上下文的测试账户重验，切勿在浏览器脚本里伪造 `currentKeShi`。
- 两个独立构建包可在 Docker 浏览器中把 `/apps/00/` 与 `/apps/10/` 请求回源到本地只读静态服务，分别核验 JS/CSS 和实际菜单路由。网络资产加载与无挂载错误仍不能替代业务页查询通过。登录视频可能包含凭据，不录制；截图先遮蔽账号和病人明细，再人工检查。

## 病区护士站（120101）

### Login and ward selection

- URL candidate: `http://192.168.199.101:8015/`; prefer the current environment override, such as 152 at `http://192.168.1.151:8015/`.
- Login controls: `请输入账户/账号`, `请输入您的密码`, `请选择系统`, `【120101】病区护士站`, and `登 录`.
- The ward dialog is titled `选择病区`. Wait for it before choosing the currently visible exact `测试病区` or `测试病区2`; an immediate count can produce a false absence.

### Patient list tabs

- The `病人列表` page exposes `在院病人`, `出院病人`, `转科病人`, and `授权病人` entry tabs.
- For a rule in the shared patient operation handler, test direct `出院病人` and `转科病人` entry points when they expose the affected right-click action.

### 新版护理记录单：患者级目录入口

来源：2026-11-02 测试会话 `cb61dcce-6968-49c1-bfb1-34f631699a56`，152 门户 `attempt1c`/`attempt1f` 的真实导航、组件与只读编辑器回执；`df-web-zhuyuanhsz/src/pages/hu-li-wen-shu-hui-zong/children/LeftTabs.vue#handleNodeClick` 源码确认参数传递。

- **场景**：系统菜单找不到单份新版护理记录单，或地址栏仍是护理文书汇总页。
- **错误做法**：反复搜全局菜单、猜裸路由直接打开，或只凭原始菜单描述符绕过患者可见目录；按地址栏未出现表格路由就判挂载失败。
- **正确做法**：登录病区护士站 → 选择测试病区 → 从病人列表打开命名测试患者 → 患者级“护理表单” → 当前可用目录中 `ruKouDz` 为 `/hu-li-ji-lu-dan-table` 的非批量节点。若用组件直驱，必须传真实节点给 `LeftTabs.handleNodeClick(node)`；该方法依赖 `diaoYongCs`，按当前 `routeQuery` 解码 `UrlParamList` 后向父组件发事件，不能只传路径或伪造患者参数。实际可见性和权限须在所选环境重验。
- **判断打开成功**：枚举有效 frame，在可见 `.nursing-record-table` 中确认 `NursingRecordTable` 实例及数据；外层仍可显示 `/hu-li-wen-shu-hui-zong`。无行时先核当前患者、单据与日期过滤，按测试对象历史范围放宽查询，不据此判产品失败，也不写库造数据。
- **配置与证据边界**：从真实 `flatColumns`/`editConfig` 核对字符类型、单选控件及 `optionsRight`，不能假定环境一定有报障项目1132。value 与 label 相同的等价项目只证明其实际执行过的行为，不能证明差异配置正确；差异配置另标 blocked 或用 synthetic 补充。本来源只完成导航、挂载与只读下拉检查，未证明保存闭环。
- **目录定位失败不等于目录或配置不存在（2026-11-02 测试纠正）**：患者级护理表单目录中，用 `getByText(name).first().isVisible()` 检查两个单据标题均返回 false，测试一度误报「可见目录不存在、配置缺失」；复核真实截图发现标题可见。正确做法：把定位范围收窄到可见目录容器，检查同名匹配项是否至少有一个可见节点，点击后再从实际 `flatColumns`/`editConfig` 核对项目；尚未打开的单据只记「入口/配置未验证」。隐藏副本导致首匹配不可见仅是可能原因，未经 DOM 检查不得当成已证实根因。来源：同会话 `FINAL_TEST_REPORT.md`「尝试台账及纠正」，已打开的1006单据无1132，其余两单据未验证。

### 护理记录版本保存与恢复验收

来源：2026-11-02 护理单续验的真实请求/列表/明细回读，以及当前 `df-mic-bingliku` 的 `HuLiJlServiceImpl.processHuLiJlUpdate/processHuLiJlNew` 和 `HuLiJlMxServiceImpl`；恢复后独立会话关闭重开已通过。证据等级：源码及运行实测已证实。

- `saveHuLiJl` 编辑会作废旧主记录，再生成新主键；`yuanHuLiJlId` 指向前一版本，`huLiJlBh` 保持逻辑记录批次，现有非空明细编辑保留 `huLiJlMxBh`。不要把“保存后必须仍查到原主键”写成验收前提，也不要因旧主键不在活动列表就断言保存失败或记录丢失。清空可将原明细标为Delete，后端返回的新主记录没有该项目明细；不能把“清空后必须仍有一条空明细”当成成功前提。
- 写入前检查实际业务回执契约。该接口成功回执为 `returnCode=1`，查询列表在 `returnData.list`；HTTP200或不存在 `success=false` 不足以证明成功。
- 恢复只沿真实后端已证明的版本链进行：单次请求固定当前已核验版本、患者、单据、项目及明细，保存后要求唯一新版本，并通过独立明细查询核对前一版本指针、记录批次、现存明细批次、时间及目标值。清空后确证目标明细不存在时，只允许在同一已证实逻辑记录内重建该项目：请求须为该项目New且不带他人明细ID，父业务字段仍按授权前快照冻结，其他记录和项目不变；新的明细批号如实记入版本台账。空记录尚未编辑时 `handleMainJl` 可能返回undefined，不能直接读 `.main`；不得为生成守卫基线伪造产品编辑结果。不能按第一行、相同文本或新出现的ID盲目选记录。审计版本保留与原字符/数值恢复分别说明，兼容jsonValue变化另记，不宣称物理历史抹除或整行逐字节还原。
- 真实页签重开要证明组件实例变化并重新查询。`RightTabs.vue` 根节点是 `df-tabs`，只扫描元素 `__vue__` 可能拿到内层控件而漏掉业务父组件；从可见种子沿 `$parent` 找实际 `RightTabs`，调用其现有关闭入口后，通过真实 `LeftTabs` 目录节点重开。不要删除弹窗或页签DOM代替业务关闭。
- 首次写入后的恢复优先于后续测试。已确认后端恢复、仅重开断言未闭合时，先用独立只读会话补重开，不重复保存来“确认”。保存、独立回读、重开和恢复分别记录结果。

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

## 病区医生站新建会诊（DFHIS-33292，2026-11-23）

- 在 151 真实门户双击患者卡后，如出现“选择开单科室”，先锁定可见 `.df-dialog__wrapper/.el-dialog__wrapper`，在弹窗内选择“当前登录科室”或“患者所属科室”并确定；全文标题定位容易命中隐藏副本，未选择时确定按钮不可用。
- 共享 BUI 最终 dist 可随用例目录上传到远端容器，由测试脚本在容器内启动只读静态服务，并把 `/apps/00/**` 回源该服务；默认浏览器安全即可，不需要 Mac 端口或关闭安全策略。
- 邀请科室要定位真实 `input[placeholder="请选择科室"]`，逐键输入输入码（如 TTKMZ），点击候选后必须再按 Enter。仅用 `fill()` 或只点候选可能只显示文本/高亮，`yaoQingKsId` 仍为空。
- 普通/急诊类型切换会按既有行为重置邀请科室，验证两种类型时应在切换后重新选择科室。目标断言应同时覆盖真实属性 API 的 plusId/zuZhiId、项目 ID 顺序、组件默认选中与禁用状态，不能只截图。
