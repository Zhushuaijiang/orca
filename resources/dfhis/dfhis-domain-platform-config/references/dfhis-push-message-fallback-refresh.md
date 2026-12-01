---
name: dfhis-push-message-fallback-refresh
description: 诊断 DFHIS 护士站医嘱提醒不弹窗/计数不刷新，或为推送类消息链路设计兜底刷新时使用。覆盖 XINYIZHU 推送链路、消息服务异步吞异常、websocket 断线丢消息、可见性感知轮询配方。来源 DFHIS-32506（2026-09-19 岳西）。触发词：医嘱提醒不弹窗、新停医嘱、XINYIZHU、yiZhuNotice、提醒不刷新、websocket 丢消息兜底、推送丢消息。
---

# 推送消息兜底刷新配方

## 唯一刷新链路（DFHIS-32506 实证）

医生提交医嘱 → 消息服务 XINYIZHU 推送 → df-web-main `msgMixins.js` handlerYiZhuChange → df-web-zhuyuanhsz App.vue → `$busMain getYiZhuCount`。

两个不可靠点：消息服务**异步吞异常**（MessageController.java:69-85）；websocket 断线重连期间**丢消息**。任何"偶发不弹/不刷新"缺陷先怀疑链路丢失而非页面逻辑。

## 兜底刷新配方（yiZhuNotice/index.vue）

- 60s 兜底轮询，`document.visibilityState==='visible'` 才刷（后台页签不打服务端）。
- `visibilitychange` 恢复可见立即补刷一次。
- 计数获取失败**保留旧值 + 告警**，不抛未处理 Promise。
- 参数【住院护士_新/停医嘱提醒显示】获取失败不中断初始化。
- 销毁时清理定时器与监听。

## 关联技能

- 危急值推送/弹框撤销（消息销毁同族）：`dfhis-critical-value-consistency`。
- 医嘱开立域：`dfhis-yizhu-kaili`。
