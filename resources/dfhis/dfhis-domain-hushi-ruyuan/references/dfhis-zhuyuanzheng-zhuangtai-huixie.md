# 住院证（预约单）状态防覆写与入院登记历史住院记录拦截

来源：DFHIS-33415（2026-12-03，镇平人民医院，系统「住院收费」）。母技能：`dfhis-domain-hushi-ruyuan`。

**适用场景**：取消住院或出院后旧住院证被未刷新页面保存覆写回「待登记」；收费处重新办入院时点保存静默无反应；`ruYuanDjJc`/`ruYuanDj` 对同一 `yuYueId` 命中历史住院记录、单值查询多条抛 `NonUniqueResultException`；入院准备中心预入院回写预约单被状态校验误拦。

## 1. 现象链（三处缺陷串成一条）

1. **源头（df-mic-jj-zhuyuan `YuYueBrServiceImpl.save()` 的 `dtoState=Update` 分支）**：不回查库中当前状态，直接整行 `save` 覆盖，且 `yuYueRq == null` 时强制把 `yuYueZt` 置 0。门诊医生在未刷新的门诊病历页改住院证（如换病区）保存时，前端提交的是旧快照 `yuYueZt=0`，于是把已取消（3）/已入院（2）的预约单写回待登记（0）。
2. **检测与登记（`BingRenXxController.ruYuanDj()` / `ruYuanDjJc()`）**：原用 `ObjectUtil.isNotNull(yuYueId)`（空串也查库）加单值查询 `ZyBingRenXxRepository.findByYuYueId()`，命中已取消住院、已出院的旧住院记录仍按成功返回 `oldBingRenZyId`；同一 `yuYueId` 有多条住院记录时有单值查询异常风险；预约单本身已是 3/2 时也不拦。
3. **前端（df-web-zhuyuansf `src/pages/zhuYuanYw/ruYuanDj/minix/ruYuanDjSave.js`，`ruYuanDjJc` 与 `ruYuanDj` 两处 `oldBingRenZyId` 分支）**：只处理 `zaiYuanZt` 预入院（-1，走 confirm + `zhuanRuYuan`）和在院（0，`$alert`），遇到预出院（1）、出院（2）或未知值时直接关 loading 返回，界面表现为点击保存毫无反应。枚举定义在同目录 `utils.js`。

**调用链**：门诊病历保存住院证 → `/winbff-zhuyuansf/ruYuanZbZx/saveRuYuanZbZxXx` → `/chuangWeiZx/saveYuYueBingRen` → `YuYueBrServiceImpl.save()`；入院登记 → `POST /api/jj-zhuyuan/bingRenXx/ruYuanDjJc`（检测）→ `ruYuanDj`（登记）。

## 2. 口径

- 表：`df_jj_zhuyuan.zy_yuyuebr`（住院证/预约单）、`df_jj_zhuyuan.zy_bingrenxx`（住院记录，`yuyueid` 在取消住院后仍保留）。
- `zy_yuyuebr.yuYueZt`：0 待登记、1 已登记、2 已入院、3 已取消（取消住院 `quXiaoZhuYuan` 置 3）；`dengJiBz` 默认 0，库中存在原值 9 的情况（含义未核）。
- `zy_bingrenxx.zaiYuanZt`：-1 预入院、0 在院、1 预出院、2 出院；`quXiaoRyBz=1` 表示取消入院。
- **住院证是一次性单据**：取消住院或出院后不可复用，同一 `yuYueId` 再办入院须明确拦截并区分原因提示（已取消住院 / 已出院 / 预出院）。
- 预入院（-1）与在院（0）保持原返回协议：仍返回 `oldBingRenZyId + zaiYuanZt`，由前端照旧处理。

## 3. 修法（三仓三处）

- **后端 save**：Update 时先查库取原记录。库中 `yuYueZt` 非待登记（且不属于预入院回写）→ 直接抛带中文提示的 `BusinessException`，不落库。库中为待登记的普通修改 → 允许改业务字段，但状态字段以库中为准（前端传 `yuYueZt`/`dengJiBz` 一律不采信，入参 `dengJiBz` 为 null 时保留库中原值）。
- **必须精准放行的唯一例外**：入院准备中心 `RuYuanZbZxController.yuRuYuan` 先调 `ruYuanDj` 把预约单置 2，紧接着用 `dtoState=Update, yuYueZt=1, bingRenZyId` 非空再调 `saveYuYueBingRen`，且该 `bingRenZyId` 对应未取消的预入院记录（`zaiYuanZt=-1`）→ 识别为预入院回写并放行。改这段校验前先盘全 `saveYuYueBingRen` 调用方（`YuYueBrStrategy`、`RuYuanZbZxController.yuRuYuan`、df-sapi），否则会把入院准备中心预入院流程一起拦死。
- **诊断重写顺序**：`ChuangWeiZxController.saveYuYueBingRen()` 原先先删后写诊断、再调 `save()`。状态校验一旦抛错，预约单没被覆写但原诊断已被删。正确顺序是先校验通过，再重写诊断。
- **检测与登记**：改用集合查询 `findAllByYuYueId(yuYueId)`；空串 `yuYueId` 不查库；未取消的预入院（-1）或在院（0）记录 → 保持原返回；存在未取消的预出院（1）、已取消住院（`quXiaoRyBz=1`）或已出院（2）记录 → 禁止复用并抛区分原因的提示；预约单本身为 3 或 2 时同样拦截。`ruYuanDjJc` 与 `ruYuanDj` 两处必须走同一套判断，只改检测不改登记会被绕过。
- **前端**：两处 `oldBingRenZyId` 分支对预出院、出院及未知状态一律弹明确提示，再关 loading 并复位 `saveEnd=true`。分支判断抽成纯函数（`existingAdmissionAlert.js`）便于单测，并用「后端先发、前端灰度未发」的兼容口径覆盖未知值兜底。

## 4. 排查步骤

1. 查库确认预约单当前状态与历史住院记录：`zy_yuyuebr.yuYueZt=0` 且 `zy_bingrenxx` 存在同 `yuyueid` 的行，按 `zaiYuanZt`、`quXiaoRyBz` 分类计数（镇平现场 323 条：316 正常出院、5 取消住院、2 在院）。
2. 点保存无反应时，先看 `ruYuanDjJc` 响应里的 `oldBingRenZyId` 与 `zaiYuanZt`，再对照前端分支是否覆盖该状态；提示缺失属于前端分支漏处理，不属于接口超时。
3. 预约单被写回 0 时，查保存请求的 `dtoState` 与 `yuYueZt`（旧快照特征是 `dtoState=Update, yuYueZt=0, dengJiBz=0`），定位到 `saveYuYueBingRen` 调用链。

## 5. 证据与边界

- 现象、现场时间线与影响面计数来自工单原文（创建方带只读库实测）；根因定位由主会话红测确认：修复前直接执行前端两处分支，`zaiYuanZt=2/1/99` 均只输出关 loading；后端源码确认 Update 无状态校验、检测接口对 `zaiYuanZt=2` 直接返回成功。
- 候选经 his-deliver 分三段交付（df-web-zhuyuansf 一段；df-mic-jj-zhuyuan 两微步），各段 checks 退出码 0、两轮独立评审 pass（sandbox-exec）。
- **已交付（2026-12-03；依据工单目录 `CONTINUITY.md` 与 `delivery-comment.txt` 的回读记录，评审时未另核远端与云效）**：两仓各一条提交，分支 `feature-DFHIS-33415`，基于 `origin/RC_2.16.1_250514`——`df-mic-jj-zhuyuan` `c7094567faa169dd64b5be622e6a54339157158e`、`df-web-zhuyuansf` `bf76bce39495ed7dc1b960b6e3e60681374d1b9b`，提交信息为工单 URL；云效评论 `24762561`，流程 `新 -> 待修复 -> 开发测试`，数据变更留空。
- 本地验证：后端 JDK 8（Zulu 8u504）+ Gradle 6.8.3 离线，`:mic-jj-zhuyuan:compileJava` 通过，定向单测 35/35（`YuYueBrServiceImplSaveStateTest` 13、`BingRenXxControllerYuYueCheckTest` 17、存量 `YuYueBrServiceImplZhuanRyFeiYongRqTest` 5）；前端 Node v22 `node --test tests/unit/ruYuanDj/*.test.mjs` 44/44（新增 `existingAdmissionAlert.test.mjs` 13、存量 31）。
- **该模块全量 `compileTestJava` 在 JDK 8 下跑不通**：存量 `FeiYongControllerHzByConditionsSupplementTest` 用了无参 `orElseThrow()`（JDK 10 起才有）。验证时按类名定向编译并跑单测，不要为了全量变绿去改它或 `build.gradle`。
- 前端实现细节：统一提示抽成纯函数 `src/pages/zhuYuanYw/ruYuanDj/utils/existingAdmissionAlert.js`，在 `ruYuanDjSave.js` 的 `ruYuanDjJc` 与 `ruYuanDj` 回调两处接入；优先展示后端非空 `message`，第二处弹窗前先关 loading（否则提示被遮罩挡住），并保留 `djFlag=false` 与 `bingRenZyId` 回填，不破坏医保回滚。
- 未做：页面交互与端到端（`runtime_ui: not_verified`，待测试环境部署后复验「取消住院后旧页保存被拦且状态不回 0」「入院准备中心预入院不受影响」「收费处选到历史预约单点保存有明确提示」）、存量 323 条脏数据的清洗 SQL（需现场另行评估审批）、线上回归。
- 相关：`dfhis-admission-dept-consistency`（入院登记科室一致）、`dfhis-ruyuanzb-*`（入院准备中心预入院与转入院）。
