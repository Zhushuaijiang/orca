---
name: dfhis-bingli-zhikong-dingshi
description: 开发或配置 DFHIS 病案定时质控任务（全院归档病历自动评分 dingShiZiDongJianCha）时使用。覆盖圈人口径 shenHeSj、已质控跳过判定、质控人归属、任务由各院任务管理自配的架构边界。来源 DFHIS-32589（2026-09-25 宜阳）。触发词：病案质控、定时自动检查、全院归档质控评分、dingShiZiDongJianCha、saveZiDongPf、zhiKongLxId、病案定时任务。
---

# 病案定时质控任务

## 接口与参数

`POST /bingLiPf/dingShiZiDongJianCha`（任务地址 `http://winbff-binglizk:8080/bingLiPf/dingShiZiDongJianCha`）：

- 必填 `zhiKongLxId`、`zhiGongId`（质控人，传**职工 id 形态**）；可选 `zhiGongXm`、`tianShu`（默认 3，按执行时刻向前滚动 N 天、含两端）。
- Cron 建议 `0 0 0 * * ?`，超时 7200 秒。

## 圈人与跳过口径

- 圈人 = `ba_bingrenjbxx.shenHeSj`（编目审核时间，审核写入/取消审核清空）落在近 N 天。
- 已质控判定 = `blzk_binglipf WHERE bingrenjzid=ba_bingrenjbxx.hisbrzyid AND zhikonglxid=入参 AND zuofeibz=0` 有未作废评分则整单跳过；其余复用现有 `saveZiDongPf`。
- 质控人归属：参数传的职工 id 同时写质控员+扣分人；**手工点自动检查不传质控人、按登录人记账**；AI 质控/阿里自动检测的中文标识不覆盖。

## 架构边界

- 选人放 winbff-binglizk（同时持有病案与病历质控客户端，lc-binglizk 无病案接口），评分调 lc-binglizk；不改业务表。
- **启动不给全院自动注册任务**——任务由各院任务管理自行配置（宜阳：zhiKongLxId=7、zhiGongId=蔡俊利职工 id，id 不写死代码）。

## 关联技能

- 自动评分分片锁/早高峰窗口：`dfhis-luoning-morning-peak-patrol`（saveZiDongPf 治理）。
- 病历质控扣分保存链路：`dfhis-binglizk-kaifen-save`；AI 质控调用链：`his-agent-platform-turns`。
- 评分项目引用了不存在/已作废规则（`HIS_QC_ORIGINAL_RULE_SOURCE_UNAVAILABLE`）、质控类型共享（5→6）、qc-ai 免凭证 ETL 通道：`dfhis-qc-rule-source-integrity`。
