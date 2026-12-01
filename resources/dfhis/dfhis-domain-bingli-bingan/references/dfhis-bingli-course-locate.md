---
name: dfhis-bingli-course-locate
description: 诊断或修改 DFHIS 病区医生站病历文书「个别病程/连续病历打开不显示、点击后显示其它时间记录、时间对不上」类缺陷时使用。覆盖连续病程视图 section 以病程时间字符串为主键、handleSameBingChengTime 相同时间偏移在树查询(全量)与打开查询(父类过滤)间不一致、scrollToCourse 静默失败、bingLiJlChange 按可变时间字段定位的根因链与按 bingLiJlId 定位的修复范式（对齐 WenShuBase）。来源 DFHIS-32713（2026-10-13 镇平人民）。触发词：转入记录不显示、病程记录打开空白、病历打开没显示、时间对不上、bingLiJlChange、scrollToCourse、handleSameBingChengTime、病程时间相同、连续病历定位。
---

# DFHIS 病程/连续病历点击定位链路口径

## 适用症状

病区医生站 → 病历文书 → 左侧病程记录树点击某条记录（典型：转入/转出记录）后，右侧不显示该记录或停在其它时间的记录上；树有节点、文档缺记录；用户反馈"两个时间对不上，少了左侧时间的病历记录"。

## 根因链（已证实，DFHIS-32713）

仓库 `df-web-zhuyuanysz`（病区医生站前端，病历文书页签所有者），均围绕 `src/pages/bingRenTabs/bingLiWenShu/`：

1. 连续病程视图把每条病程插成编辑器一个 section，**section code = `formatTimestamp(bingChengSj)`（可变显示字段，不是主键）**（js/BingChengBase.js insertCourse:435、xianShiBingChengJL:468）。
2. 病历树加载用**全量集合** `getWsBingLiJlsNew('', true, 0)`，点击打开用**父类模板类型过滤集合** `getWSBingLiJls(fuLeiMbLx,...)` 重新查（components/wenShuTree/index.vue:2221 vs :1894/:2560）；两次查询都跑 `handleSameBingChengTime`（index.vue:2521）对相同 bingChengSj 记录按 chuangJianSj 加 index 秒/分偏移——**集合不同 → 同一记录两次偏移可不一致**；树 label 用 jiLuSj 不受影响，所以树上时间看着正常。
3. 点击定位 `BingChengBase.bingLiJlChange` 按 `bingChengSj ===` 字符串相等找对象（BingChengBase.js:2387），`scrollToCourse` 找不到 section **静默 return**；`xianShiBingChengJL` 里 insertCourse 失败也只 console.error 跳过——两类失败都无提示，表现为"打开没显示"。
4. 兄弟实现对照：**WenShuBase（普通文书）按 bingLiJlId 定位是正确范式**（WenShuBase.js:1804）；LianXuBase（连续病历）按 jiLuSj 定位，同缺陷（LianXuBase.js:2180）。
5. `formatTimestamp`（js/utils.js:483）用 `moment(x,'YYYY-MM-DD HH:mm:ss')`，非法/空时间得 NaN，多条异常记录 section code 撞 "NaN" 会串记录。

## 修复范式（hotfix-DFHIS-32713，基于 RC_2.16.1_250514）

- utils.js 新增纯函数 `findCourseRecordById(list, record, timeField)`：优先 bingLiJlId，时间字段兜底，再兜底原记录；BingChengBase/LianXuBase 的 bingLiJlChange 改用它定位并用列表内记录的时间做 section code。
- scrollToCourse 返回 bool；点击路径定位失败时 `this.$message` 警告「xx内容异常，未能正常显示，请联系管理员处理」——静默失败必须改可见。
- 单测：tests/unit/courseRecordLocate.spec.js（jest，纯函数抽取测）。
- **不要**把 section 主键全面改 bingLiJlId（insert/delete/scroll/更新 10+ 处调用，超出缺陷最小修复）。

## 现场数据核查（ws_binglijl，PostgreSQL 列名全小写无下划线，wenjianid_nr 例外）

个别患者单条记录仍可能是数据问题（需求方常写"需要开发联机处理"），交付时附只读诊断 SQL 区分：

- `bingchengsj` 与其它父类记录相同 → 前端偏移不一致场景，代码修复即可，不改数据；
- `bingchengsj` 空/异常 → 联机修正为正确病程时间；
- `wenjianid_nr` 为空但 `wenshuzt` 已提交 → 内容丢失，需联机补内容（前端对此只能渲染空/跳过，代码救不回来）。

字段对照自 df-mic-bingliku `WS_BingLiJl.java` 注释（`WS_BINGLIJL~BINGCHENGSJ~varchar` 格式）；住院号查 zy_bingrenxx.zhuyuanhao。

## 关联技能

- dfhis-richedit-qiankun-sandbox：编辑器整体空白（window.Df 未加载）是另一类根因，先区分。
- dfhis-e2e-reuse：UI 验收脚本复用。
- dfhis-frontend-unit-test-guide：Vue CLI 4 + Jest 单测与纯函数抽取口径。
