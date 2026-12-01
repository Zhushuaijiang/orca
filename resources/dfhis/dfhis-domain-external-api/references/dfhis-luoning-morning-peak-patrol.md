---
name: dfhis-luoning-morning-peak-patrol
description: 洛宁县人民医院早高峰卡顿日志巡检（每日对照分析）。当用户给出 D:/MacRestore/Downloads/output-洛宁 下的 multi_YYYYMMDD_* 采集目录、要求"分析今天日志/服务情况"、更新洛宁早高峰排查报告、对照 DFHIS-32195 专项、判断某问题是否已修复或是否要新开单时使用。含采集数据结构坑（Top20 采样限制）、噪声清单、跨天问题基线与判定口径。
---

# 洛宁早高峰日志巡检（每日对照分析）

洛宁早高峰卡顿是**持续多日的对照排查专项**（云效专项 DFHIS-32195），每天用现场采集的多服务日志目录做一次增量分析，不改产品代码、不直接开单。历史报告都在 `D:/MacRestore/Downloads/output-洛宁/`（如 `洛宁 9.20早高峰卡顿排查报告.md`），**最新一期报告是权威基线**——本技能只写方法与口径，不复制每期数字。

## 任务模式

用户给当天采集目录 `multi_YYYYMMDD_HHMMSS_xxxx` → 对照上一期报告 → 在同目录产出 `洛宁 MM.DD早高峰卡顿排查报告.md`。报告固定骨架：先说结论 → 与上期"必须改"清单逐条对照（三列以上日期对比表）→ 已有单仍旧形态 → 新加重项 → 内存/错误条数（声明不立项）→ 只写增量的建议 → 值班一句话对照表。

分析步骤：先读最新一期报告拿"必须修复项 + 已有单 + 噪声"三张清单，再读当天 `summary.md/json` 确认时间窗口与服务清单（**各天窗口起点可能不同：有 07:00 起也有 08:00 起，结束时刻也不同，比较前先对齐**），然后逐服务读 `report.md`，疑点再去 `skywalking_traces.json` 原文挖。

## 采集数据结构与坑（每次都适用）

- 目录结构：`summary.md`/`summary.json`（窗口、内存曲线）+ 每服务子目录（`report.md` 自动汇总 + `skywalking_traces.json` 原始 trace）。
- **每服务只采 Top20 最慢 trace + 20 条错误 trace**。某接口当天没人点或排名靠后就不在 `report.md` 里——"没出现"≠"已修复"，待开单不能因此关闭。慢 trace 排名靠后时（如账簿 ZhangBu 排 #11）report.md 的 SQL 明细只覆盖前几名，需去 json 原文取该条 span 的 SQL。
- **grep 接口名会被字段名污染**（如 grep `zhangBu` 会命中 `mingXiZhang` 字段，噪声极大）。正确做法：用 Python 解析 `skywalking_traces.json`，按 endpoint 名精确提取耗时列表，再对比。
- 固定采集缺口（每期都在，报告里要声明）：Loki 全部 `WinError 10061` 连不上、PostgreSQL 未配置、无 heap dump。结论可用来源只有 **SkyWalking Top20 + 错误 Trace + VictoriaLogs**。**没有 dump 就禁止下"锁等待/内存泄漏"结论**；采集工具判的"疑似泄漏"（堆持续爬坡）只能写成大任务顶上去，不按泄漏立项。
- **采集包只有服务端日志**（`multi_*` 下全是 `agg-*`/`cdr` 等服务子目录），无任何客户端产物（客户端打印、DF.HIS.Launcher、本地控件痕迹）。客户端类问题（如打印丢码 DFHIS-32650）**不要在采集包里找证据**，须单独向现场发取证清单（取证点口径见记忆 `dfhis-jianchasqd-print-chain`）。
- 区分"慢但成功"与"慢且失败"：同一任务从成功变失败（如报卡任务后来 `PSQLException: An I/O error occurred while sending to the backend` 断库连接）是加重，不是同等级。反过来，断连接不是每天都有——某天"没断连接"也不等于问题缓解，只说明这次没把连接打掉。
- **新出现的慢接口先对整点任务时间窗再定性**：与整点任务运行窗重叠的，先当任务副作用，不新开单（先例：09:01 `getListLiShiYiZhu` 连续 23～28 秒，正叠在 09:00 费用上传 551 秒的运行窗上；周日同接口只有 10 秒）。处理方式是写进错峰验收项——"错峰后此接口应回落到十几秒以内"，验收时回看是否回落。
- 周日/节假日门诊量低：某条查询当天只有几秒**不能当已修复**，报告要写明参考价值有限（先例：周日自动评分 6.6 秒，周一打回 42.7 秒）。

## 跨天问题基线（截至 2026-09-21，判断时以最新报告刷新）

**必须修复跟踪清单（不要因为一天没出现就拿掉）：**

| 问题 | 关键口径 |
| --- | --- |
| 传染病报卡小时任务 `chuanRanBingJySc` | `select * from emr_ex_lab[_item]` 时间窗扫到次日，整点跑十几分钟，可把 PG 连接跑断（断连接不是每天都有）；与费用上传同整点叠加。**修复口径（DFHIS-32530，762327ab 系）**：OAPI 脚本错峰拆批（08:00–10:30 跳过、60 分钟/500 条/90 秒）、水位表 crb_upload_watermark 必建（空小时水位推到本批结束时间否则低峰重复同一小时）；OAPI 锁陷阱见 `dfhis-oapi-magicapi-write` |
| 预占解冻脏数据 | 医嘱 ID 至少 4 条（114841941 / 114841781 / 116396165 / 116396333）+ 材料费用 `96408771`，**清单在增长**（9.21 又见检验条码链路费用 `96926814`），每 5-10 分钟循环失败；**每天清数前从当天错误日志现查全量 ID，新脏数据并进同一清数单不另开**；修预占短路时顺带清数，不要改 23512 日期窗。**修复口径（DFHIS-32529）**：定时任务脏数据短路基线，三个回归坑——①非界面入口 `/yuZhanKuCunJd` 0/2 条时仍抛原错误不静默成功；②进程内 `yuZhanKcJieDongByConditions`（发药/作废/UDI 解冻）未解冻集合非空必须抛"批量解冻失败"；③卫材失败集合只按**医嘱费用 ID** 匹配，带医嘱 ID 会误伤同医嘱另一条费用 |
| 住院费用上传 `feiYongScDdNew` | XXL-JOB 整点触发，每天 8-11 分钟，曾连续多天漏看（只盯上期点名项会漏）——**每天要主动重扫整点任务清单** |
| 药库账簿 `getPageZhangBuCxYkfMxzAndWeiJiZhang` | 2 分钟级全表 COUNT；"有人点才出现"，单子保留。**修复口径（DFHIS-32528，ebf3b4b0）**：禁态=`SELECT COUNT(1) FROM (SELECT t.* FROM (整段UNION))` 包全量子查询（COUNT 70.8s）；修复=按记账/未记账分支分别 COUNT 求和 + 列表 UNION ALL offset/limit；纯函数 ZhangBuMingXiZhangPageSql 单测拦截旧 SQL 形态；顺手修 pageSize 非法误写 pageIndex；**禁止用缩小默认日期窗冒充修好** |
| 汉字库逐字查 `hanZiKu/getByStringMap` | 单条 SQL 毫秒级，耗时在逐字往返次数，方向是批量查。**修复口径（DFHIS-32531，73fb55ac）**：去重后 `findAllById`（500 分片，xt_hanziku PK=hanzi 走 IN）+ 词组多音字 `findByHanZiIn`（xt_hanziku2，词组如丹参/人参/重组/参加，测试不能只覆盖"银行"型）；按原 code 装配、空列表不查库。中医仓同名类是维护 Mapper 无此方法，勿混淆 |
| 未入科 30 秒 / 自动评分 | 未触发≠已修复，等有人点开再抓。**修复口径（DFHIS-32532）**：未入科 getWeiRukeBr 空病区空科室立即空列表 + 附加信息按住院次 Map 回填（df-agg-chuangweigl 4b428c08 + df-mic-jj-zhuyuan 32b6d889）；自动评分 saveZiDongPf 单次上限 10 人、按患者分片加解锁、**锁冲突必须释放本批已加的锁**（否则前序患者锁挂 120 秒租约）、08:00–10:30 拒绝全量、**早高峰窗口按 Asia/Shanghai 判断不跟 JVM 默认时区** |

**噪声清单（不要按条数/现象立项）：** `panDuanZhiGongBjQx` 30-40ms 权限拒绝刷屏；网关/基础服务几千条错误 Trace；`updateJianChaStatus` 80-90ms 业务拒绝；门诊保存病历"待删除的医嘱费用不存在"是正确性缺陷，不进 32195。

**先核现场、不当 HIS 性能单：** 河南医保专线超时（形态会变：有全天 300s 明细审核簇，也有早 8 点 60s 簇，夹国家接口业务报错）；电子发票 /dianZiFp、码上放心 /maShangFx、检验互认 /jianYanHr 的 30s 级超时（外部）；打印挂宜阳模板（走 32386）。

**已有云效单，分析时先确认修复是否已发到洛宁，不开重复单：** 32197/32357（参数逐条查 gy_canshu）、32201（动态查询/下拉）、32377/32369/32205（待请领）、32386（打印宜阳模板）、专项 32195。

## 关联技能

- `dfhis-oapi-magicapi-write`：报卡任务的 RedisLockUtil 锁语义陷阱与 OAPI 增量发布。
- `dfhis-jianchasqd-print-chain`：客户端类问题（打印丢码）不在采集包里找证据，取证清单见该技能。
- `yunxiao-requirement-archiver`：查云效单状态、确认发布范围。
- `his-workflow-harness`：环境/SkyWalking 通用排查手段。
