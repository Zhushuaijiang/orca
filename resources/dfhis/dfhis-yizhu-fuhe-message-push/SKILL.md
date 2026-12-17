---
name: dfhis-yizhu-fuhe-message-push
description: 设计、修改或评审 DFHIS 住院医嘱复核成功后向执行科室医生推送右下角弹窗消息（消息类型 37「医嘱消息」、字典 10408 第 13 位「推送医嘱消息」）时使用；也用于在消息中心新增弹窗消息类型（sys_message_type / sys_message_strategy / MessageTypeEnum 登记）、按医嘱项目扩展属性位串 yizhuxmsx 控制推送、区分新嘱复核与停嘱复核、与 PiShiJgListener 同类的「复核后推消息」需求。触发词：医嘱复核弹窗、复核后提醒、推送医嘱消息、康复评估医嘱提醒、医嘱消息、xiaoxiflid 37、YIZHUXIAOXI、YiZhuFuHeMessageSupport、KangJunYiZhuFuHeCoordinator、消息中心新增类型、sys_message_strategy、yiZhuFuHeWithKangJunCheck。来源 DFHIS-33366（2026-12-01，海宁皮城康复医院，关联 ORIGIN-11817）。
---

# dfhis-yizhu-fuhe-message-push — 医嘱复核后弹窗消息

住院医嘱复核成功后，对勾选了「推送医嘱消息」扩展属性的新复核医嘱，向**医嘱执行科室有权限的医生**推右下角弹窗。配置与消息中心全部表驱动，前端零代码改动，只在复核入口挂一段推送。

## 1. 配置三件套（数据变更 SQL，PostgreSQL 幂等 DML，`tenantid = '0'`）

| 表 | 内容 | 作用 |
|---|---|---|
| `df_zhushuju.gy_daima` | `daimalb='10408'`（医嘱项目扩展属性）新增 `daimaid='13'`「推送医嘱消息」 | 医嘱项目维护复选框；勾选即写 `yz_yizhuxm.yizhuxmsx` 第 13 位 |
| `df_message.sys_message_type` | `xiaoxiflid='37'`、`fenleimc='医嘱消息'`、`jieshoufw=1` | 消息分类；`jieshoufw=1` 让医生能按科室配置接收范围 |
| `df_message.sys_message_strategy` | `xiaoxiflid='37'`、`youxiaosj=43200`、`jieshoudx='*'`、`youxianji=1`、`tixingfs=2`、`tixingjg=30`、`chulifs=2`、`tixingwz='11'` | 提醒方式与位置；`tixingwz` 首位为 `1` 才进消息提醒列表 |

- **写法坑**：两张 `sys_message_*` 表的首版脚本写了不存在的列 `shangjidm`、漏了非空列 `chuangjianren`。交付前按 152 真实列名核对非空列，并在回滚事务里跑一遍验语法；写法规范见 `dfhis-data-change-sql`。
- 另在 `df-his-api` 的 `mic-message-service-api` `MessageTypeEnum` 登记 `YIZHUXIAOXI("37")`（防编号冲突，只改 `origin/dev`，见 `dfhis-shared-api-contract`）；业务仓先用常量 `XIAO_XI_FL_ID = "37"`，保证快照未发布时离线构建与 Jenkins 仍可编译。

## 2. 为什么前端零改动

- 医嘱项目维护（`df-web-zhushujugl` `yiZhuZiDian/yiZhuXmComp/yiZhuXmDialog.vue`）：动态拉 `10408` 字典，按 `parseInt(daiMaId) - 1` 映射到 `yizhuxmsx` 位下标，`daimaid='13'` 自动落到下标 12。
- 门户（`df-web-main`）：`hint-view.vue` / `msgMixins.js` 消费 WebSocket 推送出右下角弹窗；`messageTable.vue` 展示 `tiXingWz[0] == '1'` 的分类；`xiaoXiGl.vue` 按 `jieshoufw = 1` 展示「所有权限科室」。策略 `chulics` 置空时点「立即处理」只标记已读，不做跨应用校验。

## 3. 后端挂载点与必守规则

- **统一入口**：病区护士站与病区医生站的医嘱复核都走 `POST /bingRenYz/yiZhuFuHeWithKangJunCheck` → `df-bff-lingchuangzy` `KangJunYiZhuFuHeCoordinator.fuHe`；推送逻辑放独立支撑类（`YiZhuFuHeMessageSupport`），`build.gradle` 无需加依赖。
- **必须在复核前取快照区分「新嘱复核」与「停嘱复核」**：临时医嘱（`changqilsbz = 2`）复核后 `yizhuzt` 由 `1`（未确认）直接变 `4`（已停），长期医嘱由 `1` 变 `2`，停嘱复核前是 `2` 或 `3`——复核后再查状态分不出来。做法：调用 `yiZhuFuHeWithResult` 之前保留未确认且 `yiZhuXmId` 非空的医嘱（会诊必审开关为 1 时复用已查的 `yiZhuMap`，否则安全补查并吞异常）。
- **剔除复核失败的医嘱**：以 `yiZhuFuHeWithResult` 返回的失败 ID 为准（含抗菌药会诊拦下的），只给成功的新嘱推送。
- **扩展属性位校验**：批量 `yiZhuXmApi.getListYzXmByIdList`，判 `yiZhuXmSx != null && length() >= 13 && charAt(12) == '1'`；无命中直接结束。
- **分类有效性**：沿用 `PiShiJgListener` 口径，`messageManagerApi.getXiaoXiFl(null)` 确认 `37` 存在且未作废（SQL 未执行的库要静默跳过）。
- **消息体**：`Sys_Message`（`xiaoXiFlId="37"`、`yeWuZjId=yiZhuId`、带 `bingRenZyId`/`bingRenId`）+ `Sys_Message_Object`（`duiXiangLb=4` 科室、`duiXiangId=执行科室`、`zhiGongLb="1"` 医生）。接收人由 `df-mic-message` 按科室查有权限医生，再按 `sys_message_config` 排除主动关闭者，不用自己查人。
- **文案**：`<科室>病人【<姓名> <住院号>】 新增<医嘱名称>医嘱，请及时执行！`（姓名、住院号、科室、医嘱名逐级回退到医嘱行/医嘱项目，不以「医嘱」结尾才补「医嘱」两字）。
- **异常隔离**：单条发送与整体入口都 `try/catch` + `log.error`，推送失败不得影响同批其余医嘱和复核事务。

## 4. 排除过的方案

- **监听 MQ `OMP^O09`**：152 库 `df_opm.mq_routingkey_queue` 确认 `winbff-linchuangzy` 无消费权限；且临时医嘱复核后直接变已停状态，消费侧无法可靠区分新嘱与停嘱复核。
- **在 `df-mic-lc-zhuyuan` 内直接拼消息**：微服务禁止跨领域引入 `mic-jj-zhuyuan-api` 依赖（`dfhis-shared-api-contract`）。
- **改前端**：医嘱项目维护、门户弹窗、消息列表、接收范围配置全部由字典与消息表驱动。

## 5. 证据与边界

- 已交付：`df-his-api` `c9c57564`（已快进 `origin/dev`）、`df-bff-lingchuangzy` `5cb5c593`（`feature-DFHIS-33366`），状态开发测试。
- 已验证：`KangJunYiZhuFuHeCoordinatorTest` 5 项、`YiZhuFuHeMessageSupportTest` 20 项、`MessageTypeEnumTest` 离线 Gradle 全部通过；152 库医嘱状态跃迁为查库实证。
- **未验证**：真实端到端弹窗（需测试环境部署 `df-bff-lingchuangzy` 并执行 SQL 后复测）。
- 本页口径转录自工单任务记录 `PRD_AND_CODE_ANALYSIS.md`，评审轮未重读源码；测试回传后回补本节。

关联技能：`dfhis-shared-api-contract`（契约归属）、`dfhis-data-change-sql`（脚本写法）、`his-deliver`（交付流水线）、`dfhis-critical-value-consistency`（同属界面弹框消息的另一条链）。
