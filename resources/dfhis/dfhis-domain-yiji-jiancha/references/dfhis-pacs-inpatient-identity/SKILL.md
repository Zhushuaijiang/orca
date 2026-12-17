---
name: dfhis-pacs-inpatient-identity
description: 诊断、修改或评审 DFHIS 住院检查申请传 PACS 时科室、病区、床位串用其他住院记录类问题时使用；覆盖 bingRenId 与 bingRenZyId 身份边界、同患者多次住院关联和 PACS 申请单病人信息填充。
---

# DFHIS PACS 住院身份边界

用于住院检查申请发送给 PACS 时，患者正确但科室、病区、床位或住院次数来自另一条住院记录的场景。先确认当前链路；不要把本技能直接套到门诊、撤销/删除消息或厂商特有接口。

## 身份口径

- `bingRenId` 是患者院内主档标识，多次门诊、住院可相同；适合查询身份证、性别、民族等患者基础信息。
- `bingRenZyId` 是一次住院的流水标识，每次住院不同；科室、病区、床位、住院次数等住院专有信息必须按它关联。
- 不能按 `bingRenId` 查询多条住院记录后用 `(v1, v2) -> v1`、排序第一条或任意一条作为当前住院信息。结果顺序不是业务身份。
- 当前 `bingRenZyId` 查不到时应明确阻断并记录该流水，不能回退到同患者其他住院记录。

## 已验证链路

普通住院检查新增消息的候选链路是：

`df-sapi/mic-sapi/JianChaShiJianGzListener.jianChaSqdCreateMsg`
→ `JianChaGlApi.populateJianChaSqd`
→ `df-agg-jiancha/JianChaSqdDelegate.populatePatientsDetailsAndFenLeiXinxi`。

在当前代码中验证后再修改。正确的数据拼装边界是：

1. 门诊/住院申请单仍可按 `bingRenId` 分组填充患者基础信息。
2. 仅从住院申请单收集非空 `bingRenZyId`。
3. 使用共享 `df-his-api` 的 `com.df.cbhis.mic.jj.zhuyuan.api.BingRenXxApi.getListByBingRenZyIdList` 批查。
4. 结果按 `DTO_ZY_BingRenXx.getBingRenZyId` 建图。
5. 每张申请单用自身 `bingRenZyId` 取当前科室、病区、床位和住院次数。

共享接口已存在时只改业务实现和测试，不改项目内废弃 `*-api`、DTO、Req、Feign 或构建依赖。若共享接口在目标基线不存在，按 `yunxiao-requirement-archiver` 的契约红线先走 `df-his-api` 发布与调用方编译计划。

## 回归门禁

至少覆盖以下场景：

- 同一 `bingRenId` 有两个不同 `bingRenZyId`，两条住院记录都被保留而不是合并为一条。
- 实际调用共享 API 的方法和参数均为 `getListByBingRenZyIdList` / 住院流水集合。
- 当前申请单只填入自身住院流水对应的科室、病区、床位和住院次数。
- 当前住院流水不存在时明确失败，不串用另一条住院记录。

运行聚焦测试、受影响模块编译和真实打包；发布后再以同患者多次住院且病区不同的数据核对 PACS 实际出参。

## 事故来源

DFHIS-32185：患者当前科室/病区为 NICU，但 PACS 收到“产科护理”。根因是 `JianChaSqdDelegate` 按 `bingRenId` 查询并合并多次住院记录，随后按患者主档填充住院专有字段；改为 `bingRenZyId` 全链路关联后，4 个聚焦回归场景和模块 `build/bootJar` 通过。

## 关联技能

- 云效归档、隔离 worktree、提交与回写：`yunxiao-requirement-archiver`
- JDK/Gradle、测试和构建证据：`his-workflow-harness`
- Java 测试结构：`dfhis-java-unit-test-guide`
