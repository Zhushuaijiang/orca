---
name: dfhis-yuanqu-cross-campus-leak
description: 诊断 DFHIS 多院区客户在 HIS 页面看到其他院区数据（就诊记录、手术记录串院区）时使用。覆盖前端漏传 yuanQuId、后端 populateQuanXianReq 只填查询权限不填院区、getJiuZhenXxByConditions 的可选院区过滤、门诊费用补录 menZhenFeiYongBl 同页双查询对照、补录页 13/27/1/2 四类入口与 shouShuDanId 外部入口、手术查询无院区参数时的改法边界、Node 直跑真实 handleChange 的诊断验证。触发词：其他院区、跨院区、院区过滤、yuanQuId、门诊费用补录、选择接诊病人、就诊记录串院区、能搜出别的院区、laiYuan=27、shouShuDanId。
---

# 跨院区数据串排查（HIS 页面）

来源：DFHIS-32851（2026-10-22，巩留医共体，门诊费用补录搜出其他院区就诊记录）。当次只完成定位，未改代码、未提交，修复方案未定稿。同日第 1 轮独立审核复核：仍无实现快照（目标仓无 32851 分支、归档只有完成提示、无合同/diff/验证报告），结论 changes_requested。下文区分【已核实】与【待核实】，下次不要把它当已交付结论；接手先按下方定位核实现状，勿假定已修。

## 快速定位：同页对照法

同一页面里通常已经存在带院区过滤的查询；漏配的那一处就是根因。

```sh
cd <前端仓> && grep -rn "yuanQuId" src/pages/<页面>/
```

逐个查询入参比对：写 `yuanQuId: this.appInfo.yuanQuId` 的是既有约定，没写的多半是漏配。

【已核实】门诊费用补录 `df-web-yijigl/src/pages/menZhenFeiYongBl/index.vue`：

- 487 行附近另一处就诊查询带 `yuanQuId: this.appInfo.yuanQuId`（带 `jiuZhenIds` 的那次调用）；
- 605 行附近 `jiuZhenBrXz`「选择接诊病人」的 `parms = {bingRenIds, jiuZhenValidDays: 1, fetchZhuSuoYinXx: 1, fetchZhenDuan: 1}` 不带 → 串院区；
- 591 行 `getListShouShuXxByBingRenId(bingRenId)` 手术查询只有病人 ID。

前端院区值来源：`this.appInfo.yuanQuId`（即 `store.state.config.currentYingYongXx.yuanQuId`）。请求头虽然带 `YuanQuId`，后端不会据此自动过滤。

## 后端事实（已核实）

- `getJiuZhenXxByConditions`：前端 `src/apis/lc-menzhenjz/bingRenXx.js` → `/lc-menzhenjz/bingRenXx/getJiuZhenXxByConditions`；实现 `df-mic-lc-menzhen/mic-lc-menzhenjz` `BingRenXxServiceImpl`。请求对象 `MzJiuZhenXxReq` 有 `yuanQuId`，repository 用 `.eq(jzxx.yuanQuId, req.getYuanQuId())`，属「传了才过滤」的可选条件。
- 「不传 = 不过滤」的判据不是「QueryDSL 一般跳过 null」这种猜法，而是现场事实：不传院区时仍能返回其他院区记录；若 `eq` 对 null 也拼条件，结果会是 0 行。用数据反推，别只读条件构造器源码就下结论。
- `processReqParams → populateQuanXianReq(MzJiuZhenXxReq)` 只按【查询权限】填 `quanXianKsIds/quanXianYsIds`，**不填院区**。怀疑「网关/权限已自动带院区」时先排掉这条。
- `getListShouShuXxByBingRenId`（`src/apis/lc-shenqingdanzx/shouShuXx.js`）只接 `bingRenId`，没有院区参数。

## 改法边界

- 就诊查询：前端补 `yuanQuId: this.appInfo.yuanQuId` 即可，跟同页既有写法一致，不动契约。
- 手术查询：`ShouShuXxDslRepositoryImpl:728` 只按 `bingRenId` + `menZhenZyBz` + `zhuangTaiBz` 过滤，没有院区条件。`SM_ShouShuXx` 实体与返回的 `DTO_SM_ShouShuXx` 都已带 `yuanQuId`（2026-10-22 已核实），前端在展示和 `checkShouShu` 自动选中前按 DTO 过滤即可，不必改共享 `df-his-api` 的 Feign 签名；若要求服务端过滤，才评估 api 发布与全调用方编译。
- 范围必须覆盖补录页所有入口，只修 `diaoYongCs=13` 的就诊查询会漏掉需求原文点名的“手术信息”：
  - 普通就诊 `diaoYongCs=13`：606 行 `parms` 不带 `yuanQuId`，617 行只按就诊状态过滤；
  - 外部指定就诊 `$route.query.laiYuan==='27'`：608-614 行在结果里直接 `find(jiuZhenId)` 后 `checkJiuZhenXx`，不先过滤院区就会直接选中外院就诊；
  - 关联手术/麻醉费用录入 `diaoYongCs=1/2`：591 行只传 `bingRenId`；
  - 外部指定手术 `$route.query.shouShuDanId`：596-599 行在未过滤列表中 `find` 后 `checkShouShu`，同样要先过滤再自动选中。
- 别用「页面隐藏/前端二次筛选」冒充修复：就诊查询接口本身支持院区，必须在请求里传 `yuanQuId`；手术接口没有院区参数，前端按 DTO 过滤是当前契约下的边界方案，交付说明要写明“服务端未过滤”。无论哪种，选中/自动选中入口都不能绕过过滤。
- 上游入口可能同样漏配：【待核实】`df-web-pishisy` 输液管理打开费用补录时自己查的就诊记录也不带院区。需求只点名一个页面时，先判断是否同一业务动作，写进范围或明确排除。

## 验证：Node 直跑真实 handleChange

场景：只有 RC 源码、没有可登录环境或不想跑全量构建，需要证明补录页有没有带院区、哪些入口会选中外院数据。

错误做法：只 grep 模板/data 里有没有 `yuanQuId` 就下结论；或起完整壳登录手点，慢且容易把环境噪音当结论。

正确做法：

- 从 `.vue` 源码切出 `async handleChange (val) {` 到 `// 关闭按钮` 之间的真实方法体；
- 用 `new Function('duKaZtEnum','diaoYongCsEnum',...,'return ({'+methodSource+'}).handleChange')` 注入桩依赖；
- 桩 `getJiuZhenXxByConditions` 记录入参并按 `req.yuanQuId` 模拟服务端过滤；桩 `getListShouShuXxByBingRenId` 记录入参并返回 A/B 两院区手术；
- 合成同一患者 A/B 两院区数据，context 给 `diaoYongCs`、`appInfo.yuanQuId='A'`、`$route.query`，分别断言：13 只显示 A、`laiYuan=27` 不自动选中 B、`diaoYongCs=1/2` 手术列表只显示 A；
- 2026-10-22 基线实测 4/4 失败：13 请求无 `yuanQuId` 且两院区都显示；27 直接选中 B；1/2 手术入参只有 `bingRenId`、两院区都显示。

证据边界：这是“当前前端行为”的诊断证据，桩接口不代表真实服务端返回；不能替代最终 SHA 的接口、SQL、构建和真实页面验收。报告里要注明“内存桩、合成数据、未连真实业务接口”。

## 与相邻口径的关系

- 门诊划价那边院区是否可跨，受【门诊医嘱_允许跨院区开立医嘱】等参数影响，不要一刀切全加过滤（见 `dfhis-yiji-jin-xian-xianshi`）。
- 住院医嘱开立的给药科室/执行科室跨院区是**参数开关型且已实现过滤**（【住院医嘱_允许跨院区开立医嘱】，inputs.js 科室半区联动，YUANQUID 严格相等）——现场"能选别的院区科室"先按版本/参数/字典四项取证归因，勿按本技能"漏配"套路再加过滤；口径见 `dfhis-yizhu-kaili`。
- 报表/病案的按院区可见是另一套口径（`yuanqusy`、菜单数据权限），不要套用本技能。

## 关联技能

- HIS 需求被 claim 标成 `ygt-harness` 时先判归属：`ygt`《Project Routing Gate》。
- 同模块费用录入/补录入口与默认值：`dfhis-yiji-huajia-bulufei-moren`。
- 病案页面按院区查询三件套（含权限兜底）：`dfhis-bingan-yuanqu-query-pattern`。
