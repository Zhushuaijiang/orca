---
name: dfhis-jianchabg-standalone-window
description: 设计、修改或评审 DFHIS 病区/门诊医生站"检查报告"按钮三方报告 URL 打开载体（iframe 内嵌 vs 客户端独立窗口 vs 浏览器新窗）时使用。覆盖 jianChaBg 组件链路、openNewWinformUrl→OpenNewClientProgress 客户端独立窗口契约、检查报告_打开模式参数（0 内置/1 外部/2 exe）口径、$yewugymk 缺失按钮静默无反应、三方站不支持 iframe 内嵌需单独窗口类需求。触发词：检查报告按钮、单独弹框、单独窗口、不支持内嵌、三方报告 URL、openNewWinformUrl、OpenNewClientProgress、检查报告_打开模式、jianChaBg、yewugymk。
---

# DFHIS 检查报告打开载体与客户端独立窗口契约

来源 DFHIS-33083（海宁皮城康复医院，2026-11-08 交付）：三方报告站不支持 iframe 内嵌，系统内（客户端）打开落到三方登录页；体云侧回复"做兼容，支持单独窗口打开"，HIS 侧把客户端载体从 iframe 弹框改为独立窗口。同类"三方 URL 别内嵌了"需求可直接复用本契约。

## 链路口径（以当时代码复核）

- 页面归属：`df-web-zhuyuanysz` 病区医生站，路由 `src/router/module/bingRenRoute.js` 的 `JianChaBg`，组件 `src/pages/bingRenTabs/jianChaBg/index.vue` 的 `openJianChaBg`。
- 报告 URL 来源：锚点插件经 `$yewugymk.executeAnchorPluginAction` 返回 `res.ResponseEntity.dizhi`（报告/影像各一个插件，85/96，具体号以当时代码为准），取不到时回退 `this.<地址字段>`；两处皆空提示"没有相应的检查报告地址信息"。
- 客户端判定：`window.top.chrome.isDfHisLauncherStart`（注意 `dfhis-yizhu-kaili` 记载的独立挂载写 `window.isDfHisLauncherStart` 的差异，门禁别只读一处）。

## 载体三分支（DFHIS-33083 交付后）

1. 客户端（isDfHisLauncherStart=true）：`this.openNewWinformUrl(url)` 拉起独立窗口——**不再有 tuWen iframe 弹框分支**。
2. 浏览器：`window.open(url)`（新标签，即客户认知里"浏览器打开正常"）。
3. 空 URL：`$message.warning('没有相应的检查报告地址信息')` 并 return，不开空白窗。

错误做法：为新需求另造 iframe 弹框或通信通道；正确做法：复用既有 `openNewWinformUrl`。

## openNewWinformUrl → OpenNewClientProgress 契约（复用配方）

组件方法 `openNewWinformUrl(urlString)` 的实现是向壳发消息：

```js
window.top.chrome.webview.postMessage({
  msgType: 1,
  msgContent: JSON.stringify({ msgOperation: 'OpenNewClientProgress', msgParams: url })
})
```

`OpenNewClientProgress`（操作说明-打开新的客户端进程）由 Launcher 消费并开独立 Chrome 窗口。任何"客户端内单独窗口打开外部 URL"都走这条消息，不需要新协议。运行验证即断言 postMessage 收到该 operation 且 `msgParams` 等于 URL（E2E 配方与脚本见 `dfhis-e2e-reuse` keepers.md DFHIS-33083 行）。

## 检查报告_打开模式参数口径（别误当开关）

`gy_canshu` 公共参数 `检查报告_打开模式`（yingyongid '00'）文档语义 0=内置浏览器 / 1=外部浏览器，但历史代码只消费 `'2'`（exe，煤机医院场景，用于影像路径）；0/1 无人消费。DFHIS-33083 的客户端单独窗口是**无条件分支，不受该参数控制**——排障或复测时不要找"哪个医院配了 1 所以行为不同"。

## 陷阱

- **`$yewugymk` 缺失 → 按钮静默无反应**：本地 dev 壳的 `df-web-yewugymk` 微应用 qiankun 加载失败（"You need to export lifecycle functions in df-web-yewugymk entry"）时 `$yewugymk` undefined，点检查报告按钮无任何弹窗报错，像是"点了没反应"。E2E 需对组件实例打桩 `executeAnchorPluginAction: async () => ({ responseEntity: { pluginLength: 0 }, isSuccess: true, returnMsg: '' })`；调试时先在 `__vue__` 上查 `hasYewugymk`。
- **`$message` 文案断言被环境提示框吃掉**：环境告警 dialog 可能在 page 和多个 frame 各有一份，断言提示文案前要在所有 frame 里清掉（`.df-utils-message-wrapper/.el-message/.v-modal`）。
- **152 测试患者报告列表常无数据**（住院 BFF 报"病人id[…]不存在"或列表空），页面内拿不到真实报告 URL：运行验证用注入代表性三方 URL 的 synthetic 断言（result.json 标 synthetic=true），真实三方登录态留待客户/联调环境复核，交付评论须写明该边界。
