---
name: dfhis-report-open-menu-encoding
description: 设计或实施 DFHIS「报表点击打开 HIS 菜单」能力移植时使用：sight-report-integration-demo 能力进 HIS、df-web-main 主应用接收报表事件下发给子应用、菜单内置编码、FN/USER/MENU 编码注册表、报表事件总线、首页仪表盘嵌报表、menu-context-status.csv 菜单编码清单。触发词：报表打开菜单、主应用下发消息、内置编码、FN 编码、USER 编码、gongNengId、报表事件、sight-report、首页仪表盘。
---

# DFHIS 报表点击打开菜单：主应用内置编码下发

场景：把 `sight-report-integration-demo`（签 URL → 嵌 iframe → 报表内点击发 `sight-report` 事件 → 宿主打开目标）移植到 HIS。目标链路：报表点击 → `df-web-main` 主应用接收事件 → 按稳定编码打开任意子应用的路由/菜单。以下结论来自 2026-09-22 全量调研（demo + df-web-main + 各子应用 + 全库菜单 CSV），**实施前按当时代码复核**。

## 核心口径：FN 来自前端路由，USER 来自医院自建功能

报表设计器面对两类目标，用前缀分开：

| 前缀 | 是什么 | 编码 | 谁维护 |
|---|---|---|---|
| `FN` | 产品页，前端仓库里已有 Vue 路由 | `FN:{xiTongId}:{path}` | 主应用内置目录，随前端路由生成 |
| `USER` | 医院/实施新增的功能和菜单 | `USER:{gongNengId}` | 主数据 `gy_gongneng` / `gy_caidan` |
| `MENU` | 当前登录人授权树上的那一行 | `MENU:{yingYongId}:{caiDanId}` | 运行时解析结果，给 Tab 和监控 |

`gongNengId` 是权限对象（`gy_jueseqx`），随应用实例复制而变：同一条「检验报告」路由 `/jianYanBg` 在不同系统上是 `0400000222` / `10170003` / `16010002`。产品页写 `gongNengId` 换药房、换医院会失效。

`FN` 从子应用 router 内置，例如药房 `src/router/module/menZhenFaYao.js` 的 `/MenZhenFaYao` → `FN:05:/MenZhenFaYao`。同一组件的产品变体把规范化 query 收进目录：`FN:05:/MenZhenFaYao?teShuBz=1`。事件里的行数据（处方号、病人 ID）放 payload.query，不写进编码。

`USER` 只用于目录里没有对应路由的目标：医院自建菜单、iframe/三方、MagicReport 菜单、Winform。当前 `yingYongId` 授权树按 `gongNengId` 找叶子；同一功能挂了多条菜单时用 `USER:{gongNengId}#{caiDanId}`。

医院菜单的 `ruKouDz` 能对上某条 `FN` 时，这条菜单是 **FN 的挂载**。报表仍填 `FN:`；解析日志带上落到的 `gongNengId` 和 `MENU:`。

打开时：`FN`/`USER` → 当前应用授权树 → `MENU:` + `fullPath` → 现有 `addTab`。监控三键一起记。`caiDanId` 只做落点，不做设计器主填写项（全库约 113 个应用实例、药房 46 个实例共用 `df-web-yaofang`，同一「门诊发药」caiDanId 各不相同）。

## HIS 已有半条链路（不要重造）

- 菜单型报表：`gongNengLy === 3` 或 `OutCallType === 3` → `IframeView/iframe-item.vue` → `getMagicReportEmbedUrl`（`df-web-main/src/utils/helper/magic-report/embedUrl.js`）签 `_s` → iframe 打开。
- 打开菜单：`globalEvent.emit('addTab')` → `createTabObj` → `/apps/{xiTongId}{ruKouDz}` → qiankun 切子应用。
- 子应用间打开已有 `openMenuByEvent` 机制。
- **缺的三块**：首页仪表盘（各工作站首页嵌报表）、报表→主应用的事件总线、编码注册表（这三块已于 2026-09-22 落地，见下节）。

菜单编码数据源：`performance-scan/artifacts/execution/menu-context-status.csv`（全库菜单固定编码清单，约 7407 条上下文 / 叶子 6809 / 应用 113 个，数字以当时导出为准）。

## 架构铁律

- 主应用是唯一枢纽：事件总线 + 编码注册表都放 `df-web-main`；各子应用不得各建一套监听或编码解析。

## 已落地（df-web-main，2026-09-22）

- 编码内核：`src/utils/helper/menu-capability/`（parse / catalog / resolve / dispatch）
- 事件总线：`main.js` `installReportMenuHost`，校验 origin + `sight-report` 后 `addTab`
- 首页：`pages/Home/index.vue` 嵌仪表盘；`PortalView` 用 `v-show` 保活 iframe，匹配 `/home` 与 `/appHome`
- 固定首页页签：`ensureHomeDashboardTab` 把「首页」钉在 tabsList 第 0 位，`moRenDkBz=1` 不能关；`findMenuTabIndex` 禁止用空 `caiDanKey` 把首页 SPLICE 掉
- 药房 FN 目录：`catalog.mjs` 系统 `05`；首页报表读应用 `shouYeBbId`，空则读系统，都空不钉首页（`?dashboardReportId=` 仅联调覆盖）
- 联调观测：浏览器 console 看 `window.__reportMenuDispatchLog`，逐条记编码（`FN:`/`USER:`）、落到的 `MENU:`、reportId、是否有权限——验收先看这里，别靠肉眼猜下发结果
- 单测：`yarn test:menu-capability`（`tests/menuCapability.test.mjs`）

报表点击 payload：`{ action: 'open-menu', code: 'FN:05:/MenZhenFaYao', query: { chuFangId } }`

## 首页按应用实例区分

同一系统（`xiTongId`，如药房 `05`）下有多个应用实例（`yingYongId`：050101 门诊西药房、050102 门诊中药房）。首页报表按 **应用 → 系统 → 不显示**：

1. 应用管理 `gy_yingyong.shouYeBbId`
2. 系统管理 `gy_xitongxx.shouYeBbId`
3. 两级都空：不钉「首页」、不嵌看板

配置入口在基础设置应用管理/系统管理的「首页看板」下拉。嵌报表时带上 `yingYongId`、`xiTongId`、`yuanQuId`。

## 首页看板配置口径（应用 → 系统 → 不显示）

配置入口在基础设置 **应用管理 / 系统管理**，下拉选 MagicReport 报表（复用菜单维护 `gongNengLy=3` 选择器：显示 `BAOBIAOMC`，存 `WENJIANMC`）。

取值：

1. 当前应用 `gy_yingyong` 配了首页报表 → 用应用的
2. 应用未配 → 用所属系统 `gy_xitongxx` 的
3. 两级都空 → **不钉「首页」页签、不嵌看板**

编辑页底部现有 **URL** 是 `diaoYongCs` 外挂地址，仅「系统类型=外部系统」可填，内部 HIS 应用是灰的，首页看板要另开「首页看板」字段。

报表服务器仍用全院参数 `公用_MagicReport配置`（domain/appId/appSecret）。看板点击事件仍填 `FN:{xiTongId}:{path}`。

院区差异优先用嵌入参数 `yuanQuId` 在同一张看板上过滤。`HOME_DASHBOARDS` / `?dashboardReportId=` 只给联调。`公用_应用首页报表` 不再作为现场配置入口。

## 报表首页必须固定、不能关

药房等 `homePath=/appHome` 的系统不会走 `addDefaultOpenTab`，原先首页只靠路由渲染，一点菜单 `Home` 就被卸掉。交付口径：

1. **应用或系统配了首页报表** 才钉「首页」页签（`caiDanId=HOME_DASHBOARD_{yingYongId}`，`moRenDkBz=1`，无关闭按钮）。两级都空则不钉、不嵌看板。
2. 报表点击打开业务页后，首页页签仍在最左侧；点回去时仪表盘 iframe 还在（`v-show`，不要 `v-if`）。
3. 查找已开页签时，首页和其他菜单的空 `caiDanKey` 不能对上，否则 `SPLICE_TABS_LIST` 会把首页替换成业务页。
4. 首页上子应用可能还没挂载，`position.need` 的 `show-position` 没人听。`addTab` 仍要 `addMenuTab`，不能只 `load-apps` 把页签吞掉。

## 病人二级菜单

`gongNengLb` 2/3/4 是病人页签下的功能，`caiDanLx=2` 是右侧按钮。不能走顶栏 `addTab`。

报表 payload 必须带就诊身份：`jiuZhenId`（门诊）或 `bingRenZyId`（住院）。主应用先 `addPatientTab` 打开病人，再把目标功能挂到该病人的 `tabsList`（路径 `/apps/{xiTongId}/{mz|zy}_{id}/{path}`）。右侧 EVENT 菜单走现有 `openMenuByEvent`。

```json
{ "action": "open-menu", "code": "FN:04:/menZhenBl", "query": { "jiuZhenId": "就诊ID" } }
```

## 当前进度与刻意不做（2026-09-22）

152 本地联调已用发布看板 `6ab21721f820e3309d3ba9cb`（门诊西药房联调首页）跑通浏览器闭环：钉住「首页」、点「打开门诊发药」出「处方发药」页签、首页仍在且不可关、切回首页 iframe 仍在。

验收口径（门诊西药房打样）：

1. `/apps/05/appHome?openAppId=050101` 顶栏有不可关闭的「首页」，内容是该药房仪表盘。
2. 点报表单元格出「处方发药」Tab，落 `/apps/05/MenZhenFaYao`，「首页」页签仍在最左。
3. `window.__reportMenuDispatchLog` 里有 `FN:05:/MenZhenFaYao` 和落到的 `MENU:050101:…`。
4. 无权限时提示，不盲跳路由。

病人二级菜单（`FN:04:/menZhenBl` + `jiuZhenId`）作为同期加测，不挡收口。

刻意不做（后续期）：全量子应用 FN 目录（现仅药房 `05`，其他系统仍可按路由解析、目录后补）；监控落库（现仅 console 日志）；`appSecret` 从浏览器挪到 BFF 签名（沿用原有嵌入的签法）。

## 关联技能

- 签名/时钟：`dfhis-magic-report-embed-sign`（同主题前置，位于 grok 侧技能库，未同步到本库时按名查找）
- 菜单 iframe 空白排障：`dfhis-menu-iframeview-blank`
- 需求证据化六维：`his-evidence-prompt-guide`；内网联调环境：`dfhis-company-environment`
