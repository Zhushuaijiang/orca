---
name: dfhis-zhenjian-guahao
description: DFHIS 门诊医生站诊间挂号（诊间_代挂号模式参数）改造要点。用于诊间挂号、代挂号、快速建档自动挂号、挂号校验、男性不能挂女性专科、GuiZeYqGz/jiaoYan、daiGuaHao/daiGuaHaoV2/daiGuaHao4/daiGuaHao6、V1–V6 模式、诊间挂号不占号源、统一支付/院内账户诊间缴费、诊间挂号报「服务端错误」/businessStackTraces/orElseThrow 排障相关需求或排障。
---

# DFHIS 诊间挂号（诊间_代挂号模式）改造要点

来源：DFHIS-32226（2026-08-27，西安儿童医院，V6 先支付后挂号、费用走 mz_guahaofy）全链路核实与实现。

## 权威落点（改前必看）

- 弹窗组件：df-web-bui `src/packages/components/zhen-jian-gua-hao/src/index.vue`（DfZhenJianGuaHao，读参数、V4 时校验院内账户；type="mzBingRenLb" 时把挂号交给宿主 emit `handlerGuaHao`）。
- **参数分支双入口（高频返工点）**：`诊间_代挂号模式` 的 switch 在 df-web-menzhenysz 两处重复维护——`src/pages/mzBingRenLb/mixins/model.js` 与 `src/pages/menZhenBl/components/BLListDrawer/BllistDrawerMixins/model.js`。新增/修改任何模式值（V7+、口径调整）必须两处同步，漏一处只影响单一入口。
- 模式语义（与需求正文核对过当前代码）：V1 走 daiGuaHao（mz_feiyong1/2）；V2/V3/V5 走 daiGuaHaoV2（返回 dtoMzGuaHaoFyList，前端转 mz_yizhu；V3 挂号后弹诊间结算、V5 直接 saveMenZhenBl）；V4 走 daiGuaHao4（院内账户直扣）；V6 走 daiGuaHao6（见下）。
- BFF：df-bff-guahaosf `GuaHaoController`（daiGuaHao/daiGuaHaoV2/daiGuaHao4/daiGuaHao6；公共构建 `buildDaiGuaHaoJsXx`/`buildDaiGuaHaoZhiFu`/`daiGuaHaoJieSuan`）。
- 微服务：df-mic-jj-menzhen `GuaHaoApplicationServiceImpl`（daiGuaHaoMs、createPaiBanByDaiGuaHao 自建诊间排班号源 9999 → 不占公共号源；guaHaoSfJs 事务内写 mz_guahao/mz_guahaofy/mz_shoufei/mz_jiesuan1）。
- **"不占号源"的真实边界（DFHIS-32226 实测）**：createPaiBanByDaiGuaHao 先按 科室+医生+日期(+出诊资格挂号类别) 匹配**任意在班排班**，匹配到常规排班时直接挂上去并占用其号源（序号+已挂号计数递增，满号还会被 guaHaoJy 限号阻断）；只有无匹配排班时才自建 9999。医生无"使用范围=3"出诊资格时连类别过滤都没有，必匹配常规排班。要严格不占号源需配置诊间专用挂号类别的出诊资格或改代码强制自建。
- 共享契约：DTO_DaiGuaHao_Rc 在 df-his-api/mic-jj-guahao-api（df-mic-jj-menzhen 仓内的同名模块已注释不构建，是废弃副本，禁止改）。

## 快速建档挂号校验（DFHIS-32683）

- 收费预结算/结算和诊间挂号弹窗走新规则引擎 `POST /cdss/GuiZeYqGz/jiaoYan`，模型 `MoXingEnum.GUAHAOJY`，场景 `gh1`。规则配置系统里的「男性不能挂女性专科」只在这条链上生效。
- 快速建档自动挂号原先不调该接口。V4/V6 的 `daiGuaHaoJieSuan` 只调旧 `guiZeJyApi.guaHaoJy`，Activiti 模型固定 `5001`，读不到新规则。旧接口保留，不能用它代替 gh1。
- 洛宁现场规则警示级别是「提醒」。诊间挂号和收费对任意命中都中断，不按预约弹窗的「提醒后可继续」。快速建档沿用中断。
- 前端两处 `guaHao()` 必须在 `checkGuaHao`、代挂号和 V6 支付之前校验。V1/V2 的 catch 会吞掉后端异常并改报「未获取到对应就诊信息」，只加后端不够。
- BFF 在 `daiGuaHao`、`daiGuaHaoV2`、`daiGuaHao3` 和 `daiGuaHaoJieSuan` 再校验。科室名称或病人 id 为空时不调用新校验。组参与诊间一致：`keShiMc`、`bingRenId`，有挂号类别才带 `guaHaoLb`。不改 `createGuaHaoJyRc`，不改 df-his-api。
- 村医 `df-web-cunyigzz` 有同名复制。系统字段是门急诊医生站时不要顺手改村医。

## V6 口径（DFHIS-32226 交付）

- 费用：界面勾选（需【诊间挂号_代挂号界面显示展示模式】=2，否则前端明确提示并中止）→ `getDaiShouFeiGhFyByPaiBanSzId`（V4 同源，自费 zhuanZiFeiBz=1 口径）过滤。
- 支付：应付=Σ结算价-Σ优惠-Σ医保前期核减（前后端同口径，前端纯函数 `src/pages/mzBingRenLb/utils/daiGuaHaoV6Pay.js`）；0 元直接结算；有院内账户且余额足弹选择；统一支付走 `$yewugymk.thirdPayAction('pay')`（渠道=字典 10073 中 biaoZhiWei3=1 且非【门诊收费_帐户对应支付方式】的第一条），HIS 结算失败自动 `thirdPayAction('refund')` 退费（tongYiTf 口径）。
- daiGuaHao6 入参在 DTO_DaiGuaHao_Rc 基础上新增 zhiFuFs/jiaoYiLsH/shangHuDdH/zhiFuQd（BFF 自有 winbff-guahaosf-api 模块，不动 df-his-api）。
- **高频坑（DFHIS-32226 测试反馈，2026-09-01）**：微服务 guaHaoJs 的 menZhenDjId 等参数带 Seata TCC `@BusinessActionContextParameter`，seata 1.4.2 `ActionInterceptorHandler` 要求注解参数非 null，BFF 透传 null（诊间患者尚无门诊登记，前端两入口 `menZhenDjId: xxx || null`）即抛 `params can not null`；BFF 组装跨服务入参时 nullable 标量字段必须空安全归一（修复 a9e7b97c：`normalizeMenZhenDjId` null→""）。

## 排障：daiGuaHaoV2 报「服务端错误，请联系技术人员处理」（2026-09-20 实例）

- 场景：前端调 `/winbff-guahaosf/GuaHao/daiGuaHaoV2` 只拿到通用 `returnMessage:"服务端错误"` + businessStackTraces，顶帧 `com.df.cbhis.utility.result.ResponseMessage#orElseThrow@127`。这句通用文案 = BFF 某处 `.orElseThrow()` 打在非成功的下游 ResponseMessage 上，**下游真实错误信息被吞**，客户端永远看不到根因。
- 定位路径：businessStackTraces 第 2/3 帧即出错调用点及其调用者。部署 jar 与本地源码可能差几行（本例差约 2 行）——用同一方法内两个帧（`sendGuaHaoMessage@2382` ← `daiGuaHaoV2@2337`）做统一偏移校准后再对回本地源码，不要拿单帧行号硬套。
- 本例结论（行号校准后确认）：`guaHaoApi.daiGuaHaoMs`（mic-jj-guahao 挂号落库）**已成功返回**，失败点是 `sendGuaHaoMessage` 里 `jiuZhenApi.updateJiuZhenXxByConditions(jiuZhenXx).orElseThrow()`（同步 ZJ_JiuZhenXx 就诊信息到 mic-lc-menzhenjz）。**即报错时挂号可能已成功落库**——排障或让用户重试前必须先查 mz_guahao / ZJ_JiuZhenXx，防止重复挂号。
- 真实根因要去下游微服务日志找：拿请求参数里的 `requestID`（或 SkyWalking trace）查 mic-lc-menzhenjz 日志，BFF 侧只看代码定位不到。
- `com.df.cbhis` 基础框架类（utility 的 `ResponseMessage`、dfcore 异常处理器等）源码不在 his/code 仓，只在 `~/.gradle/caches/modules-2/files-2.1/com.df.cbhis/utility/2.0.0-SNAPSHOT/<hash>/utility-2.0.0-SNAPSHOT.jar`，用 `javap -c -p` 反编译看；禁止 `find /Users/...` 全 home 扫描定位（会卡死会话）。

## 关联技能

- `yunxiao-requirement-archiver`（交付流程）、`his-workflow-harness`（构建验证）、`dfhis-reopen-lessons`（交付自查）。
