---
name: dfhis-menzhenzk-msg-cross-app-tab-404
description: 门诊医生站点击「门诊质控消息」的「处理」按钮后列表空白、产生重复页签，或再点一次整页 404 且页签不可关闭的根因链与修法（DFHIS-33547）。覆盖 df-web-main beforeAddTab 精确匹配菜单失败后克隆 activeCaiDan 导致跨微应用路由 404／不可关闭页签／重复页签的通用机制、不改门户壳靠 payload 全量覆盖的解法、df-web-menzhenysz handlerMenZhenZk 菜单元数据丢失与标题无数字前缀、df-web-binglizk menZhenZkPf mode=yisheng 静默过滤与非就诊医生提示、handleRowClick 传裸行对象致右侧明细空白，以及 msgSendDialog 补传结构化主键兼容历史消息正文解析。触发词：门诊质控消息、处理按钮404、重复页签、页签不可关闭、handlerMenZhenZk、beforeAddTab、activeCaiDan、menZhenZkPf、msgSendDialog、handleRowClick、跨微应用 $addTab、DFHIS-33547。
---

# 门诊质控消息点「处理」空白、双页签与 404（DFHIS-33547，已提交推送与双 dist 实门户 E2E，待合线）

## 状态

已提交推送需求分支并转「开发测试」（2026-12-12 核验）：`DFHIS-33547`（父单 `ORIGIN-11937`，基线 `origin/RC_2.16.1_250514`）已完成双仓提交与推送（`df-web-menzhenysz` `feature-DFHIS-33547` `686056c8`、`df-web-binglizk` `feature-DFHIS-33547` `0f23eff2`）、定向与存量单测、Node 18 生产构建、199 实门户双 dist 挂载 Playwright E2E（3 场景 PASS、3 张无遮挡脱敏截图）及两轮独立代码复审（首轮检出 5 项 P1 边界问题并全部修完，次轮 APPROVE）；云效已回写（评论 `24991817`/`24994416`/`24994608`），待合入客户运行线（`release_2.15.3_261204_yaqfybjy` / `release_2.15.3_250515`）部署后以真实医院数据复验。

## 场景

门诊医生站消息中心或右下角弹窗收到「门诊质控消息」后点击「处理」：
- 当前停在「病人列表」时点击 → 打开一个**没有关闭按钮 `×`** 的「门诊质控」页签，内容区整页 **404**；
- 当前已从菜单打开「门诊质控」时点击 → 顶栏多出**第 2 个**「门诊质控」页签，且左右两栏静默显示「无数据（共 0 个项目）」，既不定位消息患者，也不说明非就诊医生/隐藏条件原因；
- 菜单直接打开「门诊质控」查出记录时，首次加载自动选中首行后右侧缺陷明细仍为「无数据」。

## 根因链

1. **门户 `beforeAddTab` 跨微应用克隆 `activeCaiDan`（通用架构坑，源码直读 `df-web-main/.../portal/header/index.vue:230-254`）**：
   - 子应用调 `$addTab({ path, name, ...payload })` 时，门户先在 `appMenuList.menuTreeList` 里按 **严格等值 `item.menuAddress === path`** 查找菜单。
   - 只要 `path` 的 query 与菜单配置有丝毫差异（如 `diaoYongCs` 为空、拼接了定位参数），精确查找就失败；门户随即克隆 `this.activeCaiDan`，保留原激活页签的 `xiTongId`、`gongNengDtk`、`moRenDkBz`、`patientKey` 等元数据，并把 `caiDanKey` 改成 `menuItem.caiDanId + path`。
   - 后果分叉：当前是「病人列表」（`xiTongId='04'`、`moRenDkBz=1` 不可关闭）→ 落回 `df-web-menzhenysz` 路由表命中 `*` 进 `404.vue` 且无关闭 `×`；当前是已开菜单「门诊质控」（`caiDanKey = caiDanId`）→ 拼出的新 `caiDanKey` 与原键不同，多开第 2 个页签。
2. **发送侧与跳转侧漏传元数据及患者定位参数**：
   - `df-web-menzhenysz/src/App.vue#handlerMenZhenZk` 原实现仅查硬编码应用 `'040101'` 判权限，丢弃匹配到的菜单对象 `son`，且从消息标题提取 `数字_` 后缀在 `msgSendDialog` 新标题（无 `数字_`）下得空串，仅传 `$addTab({ path, name })`，既不带目标子应用元数据也不带患者标识。
   - `df-web-binglizk/src/pages/zhiKongPf/msgSendDialog.vue#handleSend` 调 `sendMessage` 时未写入结构化就诊主键/业务主键（而消息表与 `Dto_Message_box` 已有对应字段，无需改后端与共享 API）。
3. **质控列表页静默过滤与裸行解包缺陷**：
   - `df-web-binglizk/src/pages/zhiKongPf/menZhenZkPf/index.vue` 在 `mode=yisheng` 下隐藏科室/医生/状态筛选框，且非科主任默认锁死当前登录账号为就诊医生；管理员或非就诊医生点消息时静默查空且无任何提示。
   - 列表加载完自动选中首行时传裸对象 `this.handleRowClick(this.tableData[0])`，而 `handleRowClick` 按 DevExtreme `@row-click` 事件形参读 `row?.data?.bingLiPfId`，导致首次加载右侧缺陷明细不触发查询。

## 错误做法与正确做法

- **错误做法**：
  - 跨微应用跳转只传 `$addTab({ path, name })`，依赖门户 `beforeAddTab` 反查菜单；
  - 为了修跨应用 404 去改 `df-web-main` 壳框架（扩大多院发版面），或去改 `df-his-api` / 后端接口加新入参；
  - 非就诊医生点质控消息时直接放开权限展示他人患者记录，或静默展示空表不告知原因与生效条件；
  - 新发消息补传结构化主键后，忘记兼容医院现场存量未带主键的历史消息正文。
- **正确做法**：
  - **不改门户壳、利用 `beforeAddTab` 末位展开 `...payload` 的机制**（`const route = { ...menuItem, query, ...payload }`）：跳转前按当前应用 ID（回退 `'040101'`）动态查找授权菜单，在 `payload` 中显式写全目标微应用与菜单元数据（`xiTongId: '21'`、`gongNengDtk: 'df-web-binglizk'`、`caiDanId`、`caiDanKey`、`menuAddress: path`、`ruKouDz: path`、`moRenDkBz: 0`、`patientKey: ''`、`iframeCs: null`、`tabType: 'tab'`、`homeDashboard: false`），并把固定 `caiDanKey` 保持与菜单页签一致以幂等复用单页签；重复点击同步广播 `locateMenZhenZkMessage` 事件。
  - **双源定位＋兼容历史消息**：`msgSendDialog` 新发消息同步填齐结构化就诊/业务主键；跳转与目标页优先读结构化主键，历史消息回退正则解析 `xiaoXiNr` 中的姓名、就诊卡号（兼容 `:`/`：`/`_`）与科室名。
  - **权属拦截与空态可读**：`mode=yisheng` 且非科主任遇到他人患者时，绝不把他人记录写入列表，以 toast＋列表提示条明确提示「你非{患者姓名}患者就诊医生不可查看，请联系{就诊医生姓名}医师」并展示当前生效筛选条件；本人/科主任因跨月或跨诊室未命中时按授权范围自动对齐重查；无记录时统一展示可读原因与生效筛选条件。
  - **统一解包行对象**：`handleRowClick` 兼容 `{ data: row }` 与裸 `row` 两种调用形态，保证自动选中首行与人工点击均能触发右侧明细加载。

## 独立复审边界防线（首轮 5 项 P1 返工加固，次轮 APPROVE）

- **科主任跨科越权边界**：`mode=yisheng` 下科主任仅允许查看**本科室**患者（`isAuthorizedToViewVisit` 须校验 `visitKeShiId === currentKeShiId`），不得越权查看外科室他人患者；自动对齐科室（`allowCrossDeptAlign`）仅对就诊医生本人放开，科主任只对齐日期不切科室。
- **明确就诊 ID 严格匹配、严禁退化错配**：消息携带明确就诊 ID 时，`pickTargetRow` 仅返回严格匹配该就诊 ID 的行；列表未命中必须返回 `null` 触发诊断与范围对齐，严禁回退 `list[0]` 错配到同卡号他次就诊。
- **路由路径归一化与首点防重查**：比较消息跳转路径与 `$route.fullPath` 时须先解码并按 query 键名排序（`normalizeRoutePathForCompare` / `isSameRoutePath`），避免编码或参数顺序差异导致漏重定位或重复查询；组件首次挂载 300ms 窗口内忽略同路径重复广播事件。
- **跨微应用 `window.globalEvent.emit` 无监听拒 Promise**：门户 `globalEvent.emit` 在目标微应用尚未挂载、尚无监听器时会返回 rejected Promise；发送方须 `Promise.resolve(window.globalEvent.emit(...)).catch(() => {})` 收敛，防首次点击产生未捕获异常。
- **当前医生显示名回退口径**：199 等环境 `userInfo` 并非恒有 `yongHuXm`，生效筛选条件拼装须按 `yongHuXm || zhiGongXm || 姓名字段 || decodeJwtTokenInfo.yongHuXm` 回退，避免界面退回裸工号。

## 199 实门户双 dist 挂载 E2E 配方与证据边界

- **双子应用同源挂载写法**：在 199 门户同时挂载 `/apps/04`（`df-web-menzhenysz`）与 `/apps/21`（`df-web-binglizk`）本地 `dist` 时，对无扩展名子路由 document 请求必须 `route.continue()` 放行走门户壳，仅把静态资源与 `index.html` 转到本地静态服务（实测 `local04Hits=15`、`local21Hits=10`）。
- **「选择科室」弹窗清场**：登录后与跨应用首点消息后，门户可能弹出 `.df-dialog` / `.el-dialog` 的「选择科室」弹窗遮挡主区，须自动识别标题并点「确定」消隐后再取证截图。
- **已直读核实**：`df-web-main` `beforeAddTab`、双仓最终提交 reflog（`df-web-menzhenysz` `686056c8`、`df-web-binglizk` `0f23eff2`）、`outpatientQcMessage.js`、`messageLocator.js`、`App.vue#handlerMenZhenZk`、`msgSendDialog.vue#handleSend`、两套单测源码与 `evidence/e2e-report.json`（3 场景 PASS：非就诊医生连点 3 次单页签＋警告条＋0 行、就诊医生连点 3 次定位＋右侧 2 条缺陷明细、患者不存在信息条＋筛选条件）。
- **交付记录自述**：定向单测（7/7、10/10）与存量单测（10/10）执行日志、ESLint 与 UI 规范 0 违规、Node 18 双仓生产构建、两轮独立复审（终审 APPROVE）及云效回读。
- **验证边界（未完成项）**：199 实门户 E2E 真实验证了壳路由、双本地 dist 加载、单页签复用与提示渲染，但消息与质控业务接口使用了脱敏 `route.fulfill` 模拟响应；待合入客户运行线（`release_2.15.3_261204_yaqfybjy` / `release_2.15.3_250515`）并部署后，在现场真实数据与角色账号上完成发版后最终验收。

## 关联技能

- `dfhis-domain-menzhen`：门诊医生站（`df-web-menzhenysz`）壳入口与消息监听域。
- `dfhis-domain-frontend-ui`：门户 `df-web-main` 微前端页签与 UI 规范。
- `his-release-merge`：后续向 15.3 / 客户线与 16.1 合入。
