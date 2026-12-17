---
name: dfhis-sapi-jifei-zhuyuanjfdjf
description: 扩展或排障 df-sapi 第三方住院计费单接口 /jiFei/zhuYuanJfdJf（药敏试验补计费、手麻/SPD/检验/检查计费）时使用。覆盖 shuJuLy 3=检验 4=检查 口径、shouFeiFs 映射、入参优先不变量、测试锚。来源 DFHIS-32548（2026-09-21 西安儿童）。触发词：zhuYuanJfdJf、药敏试验补计费、shouFeiFs、shuJuLy 检验 检查、zy_jifeidan、df-sapi 计费、细菌培养补计费。
---

# df-sapi 住院计费单接口（zhuYuanJfdJf）

链路：df-sapi `mic-sapi` `/jiFei/zhuYuanJfdJf` → `jiFeiServiceImpl.createJiFeiDan`（入参 `JiFeiDanReq`），落 `zy_jifeidan`。

## 字段口径（DFHIS-32548 扩展后）

- `shuJuLy`：1/2=手麻/SPD（默认 shouFeiFs="9"）；**3=检验、4=检查**（32548 新增，落 `zy_jifeidan.shu_zi_2`）。
- `shouFeiFs`：9 手麻 / 7 检查 / 8 检验（String，落 `zy_jifeidan.shou_fei_fs`）。
- **不变量**：入参有值优先、未传维持原默认逻辑；feiYongLx 仅 shuJuLy=1/2 赋值；ShenQingLy 维持现状；yiZhuId 透传（药敏费挂检验医嘱）。

## 测试与构建

- 测试锚 `JiFeiServiceImplShouFeiFsTest`（7 例）。
- mic-sapi 构建：OpenJDK 11 + Gradle 6.9.4；worktree 下需 `-x :mic-sapi:generateGitProperties`。
- 本地消费 df-his-api SNAPSHOT 的缓存 jar 坑见项目记忆 dfhis-api-snapshot-local-verify（mavenLocal 不优先解析，须覆盖 gradle 缓存 jar）。

## 关联技能

- 共享契约与 snapshot 发布：`dfhis-shared-api-contract`。
- df-sapi wire 格式事实：`dfhis-dfsapi-waibujk-wire-format`；本地 SNAPSHOT 验证：项目记忆 `dfhis-api-snapshot-local-verify`。
- 手麻入网查询接口（药品字典分页 / 手术申请 404 / ICD10）：`dfhis-shouma-sapi-interface`。
