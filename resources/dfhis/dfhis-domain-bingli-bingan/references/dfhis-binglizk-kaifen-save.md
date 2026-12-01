---
name: dfhis-binglizk-kaifen-save
description: 诊断 DFHIS 病历质控（科室运行质控）保存后扣分详情被清空/显示满分、手工保存不落库类缺陷时使用。覆盖 dtoState=UnChange 保存陷阱、getUpdateList 竞态覆盖快照、保存前快照配方。来源 DFHIS-32565（2026-09-23 宁远）。触发词：科室运行质控、扣分详情清空、质控保存满分、dtoState、getDtoState、binglizk、getPingFenXq、扣分不保存。
---

# 病历质控扣分保存链路

## 根因三连（DFHIS-32565）

1. **dtoState 陷阱**：df-mic-binglizk 手工保存只认 dtoState=New，`getDtoState()` 字段为空返回 UnChange → 无明细 ID 的新扣分**不插入但返回成功**。
2. **静默过滤**：手工批量保存套用了自动检查的"允许质控状态"过滤，被跳过的行仍回成功，页面重载成 100 分/0 缺陷。
3. **竞态覆盖**：发送提醒确认回调里再次 `getUpdateList`，与保存后 `getPingFenXq` 竞态，缺陷快照被空表覆盖。

## 修复口径

- 后端（df-mic-binglizk hotfix 9a658f41）：无明细 ID 按新增落库；手工保存不再静默过滤。
- 前端（df-web-binglizk 76ba9d76）：**保存前快照缺陷列表、回读后再弹发送窗**（消除竞态）。

测试锚：前端 `test/pingFenMxSave.test.js`（7 条）、后端 `ShouDongPingFenMxHelperTest.java`。

## 关联技能

- dtoState 状态机铁律（医嘱费用域同型陷阱）：`dfhis-yizhu-kaili`。
- 质控规则来源与 AI 质控调用链：`his-agent-platform-turns`（规则唯一权威源 = HIS 评分维护 BLZK_PingFenFl/BLZK_PingFenXm）。
- 病历质控与 CDR 病历夹文书多值过滤（`fuLeiMbLx`/`moBanLx` `|` 分隔）、父类分组展示与 `chooseZkBlPf` 评分联动：`dfhis-cdr-binglizk-document-display`。
- 洛宁早高峰自动评分（saveZiDongPf 分片锁）修复口径：`dfhis-luoning-morning-peak-patrol`。
