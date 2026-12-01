---
name: dfhis-dfsapi-waibujk-wire-format
description: 排查 df-sapi 外部接口（waibujk）第三方推送/撤销报文字段格式争议时使用。覆盖 wire 格式与日志渲染的区别、自定义时间转换器死代码、出网恒毫秒数字、PACS_PT 撤销 DTO 与取证配方、jinE 字段名不一致、同值四种日志渲染。来源 ORIGIN-11194（2026-09-22~23 岳西，现场已证实断点在平台转发段）。触发词：PACS_PT、撤销 时间戳、chuShengRq、kaiDanRq、PacsOperationPT、出网报文、updateUrl、时间戳单位、df-sapi 推送格式。
---

# df-sapi 外部接口 wire 格式事实

`df-sapi` `SendHttpRequest`（PACS/PIS/心电共用推送通道，Spring 5.2.8 + Jackson 2.10.2）的已证实事实——涉及"第三方报文字段格式"争议先读这里再动手：

## 核心事实

1. **自定义时间转换器是死代码**：参数"第三方请求_是否启用自定义时间消息转换器"=1 挂的 `yyyy-MM-dd HH:mm:ss` converter 被 `getMessageConverters().add()` 追加在 RestTemplate 默认 Jackson converter **之后**，Content-Type 协商永远选中前者。出网日期**恒为毫秒数字**，与该参数无关。
2. **日志渲染 ≠ wire 报文**：HIS 日志 `业务系统:{}推送数据msgList:{}` 用 fastjson `WriteDateUseDateFormat` 渲染成字符串；同一日期值在日志里有 4 种长相（fastjson 字符串 / Date.toString / fastjson 默认毫秒 / wire 原文毫秒）。对账先按数值换算对齐。**拿日志渲染串在 Apipost 重放得 500（字符串转 Int64 失败）是误导性证据**——ORIGIN-11194 曾因此两轮错误归因"HIS 发字符串"。
3. **取证日志名串业务**：所有第三方推送共用同一 RestTemplate，出网报文拦截器只在启动后第一次使用时注册，捕获当时业务的日志名（首笔若是检验，之后 PACS/心电的 wire 日志全挂在 LIS 名下）。判业务只看 **URL + 报文体**（jianChaSqdId），不看日志名。
4. **住院撤销 jinE 恒 null = 字段名不一致**（已修，SP15 fedc3aab）：OMP_O09 查询返回 `DTO_YJ_JianChaSqd` 金额字段叫 `feiYongHj`，与报文 `jinE` 不同名复制不上；门诊用 `DTO_YJ_JianChaSqdAndNr`（同名）正常。修复=入口回填 + `groupDataSend` 汇聚点 null→0 兜底。PACS(.NET) 逐字段串行校验：修好一个还会报下一个。

## PACS_PT 撤销专项（ORIGIN-11194）

- 撤销/删除报文用 PT 专用 `DTO_PtJianChaSqdMsgSend`（继承共享 DTO_JianChaSqdMsgSend），仅 chuShengRq/kaiDanRq 以 `@JsonFormat(shape=NUMBER)` 输出毫秒；新增/撤销同一 DTO 同一序列化路径，出网恒数字毫秒。
- nacos `df.waiBujk.pacs.jiancha` 下 `xinZengUrl`（新增）/`updateUrl`（撤销）双接口两套模型；shenQingDanZt 510/501。
- 现场取证结论（2026-09-23 岳西）：撤销单 2722235 出网 `"chuShengRq":1091462400000`，**HIS 侧清白已现场证实，断点在平台→PACS 转发段**；时间戳单位风险：接口文档只写"时间戳"未给单位（当前毫秒=Jackson 默认/13 位样例/.NET 惯例），若平台要秒/tick 只需改一处注解。

## 取证与实验配方

- 部署只加"实际出网报文"日志的取证版（不改行为），按申请单号对账三行：`实际出网报文` / `推送PACS消息前的数据` / `业务系统:PACS推送数据msgList`。成败判定看 `推送PACS消息后的返回信息`（returnCode/exceptionContent）；全链路日志按 jianChaSqdId 一次搜全。
- 本地 wire 实验：gradle 缓存 jar 拼显式 classpath（spring-web/core/beans/jcl + jackson 2.10.2 + agg-jianchagl-api + utility + hutool + slf4j-api）+ `com.sun.net.httpserver.HttpServer` 收包实测。测试配方见归档 ORIGIN-11194 的 run-wire-log-test.init.gradle / run-pt-delete-timestamp-test.init.gradle。分支 release_2.15.3_SP15_tag_260511（6690ad66）+ hotfix-ORIGIN-11194（07668dc9）。

## 关联技能

- 入网方向（三方→HIS）报告回写链计费与出院豁免：`dfhis-jianyan-jiancha-chuyuan-jifei`。
- 入网查询接口（手麻药品字典分页 / 手术申请 404 / ICD10）：`dfhis-shouma-sapi-interface`。
- jinE 教训正文在 `dfhis-reopen-lessons`；契约/snapshot 口径：`dfhis-shared-api-contract`。注意 dfhis-oapi-* 是 MagicAPI 二开，不覆盖 df-sapi。
