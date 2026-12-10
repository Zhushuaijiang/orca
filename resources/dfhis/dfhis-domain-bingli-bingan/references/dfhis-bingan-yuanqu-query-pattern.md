---
name: dfhis-bingan-yuanqu-query-pattern
description: DFHIS 病案系统（df-web-bingangl/df-mic-bingan）按院区查询的既定三件套模式与病历退回管理页签结构时使用。覆盖 yuan-qu-select-public、yuanQuIdList fail-closed 兜底、BA_JK_BINGRENJBXX.yuanQuId、mic-bingan-api 契约发布、退回/退回记录双页签同步陷阱。来源 DFHIS-32658（2026-09-30 巩留医共体）、DFHIS-33186（2026-11-26）。触发词：病历退回 院区、按院区查询、yuanQuIdList、getYuanQuList、病案 院区权限、病历退回管理、病案编目 未命中提示、guidangbz、医生未提交、病案室未接收、请接收、yuan-qu-select-public 单选。
---

# 病案系统按院区查询模式

## 页面/链路归属

df-web-bingangl（web/ylgl，路由 `/bingLiTuiHuiGl` → pages/bingLiTuiHuiGl，页内两页签"病历退回/退回记录"）→ 网关直连 df-mic-bingan `/mic-bingan/bingAnSy/*`（BFF 不经手）→ 契约在共享 df-his-api `mic-bingan-api`（业务仓内 mic-bingan-api 模块已注释废弃，勿改）。YGT intake 会把病案需求误路由到 main，真实归属是 DFHIS 仓。

## 按院区查询三件套（新页面加院区过滤时照抄）

1. 前端：`yuan-qu-select-public` 组件（全局注册，选项来自 `/gy-jichufw/shuJuQx/getShuJuQxYuanQuList` = 菜单数据权限院区，与后端 `shuJuQxApi.getYuanQuList()` 同源）；multiple + 默认空数组；配 `xxxYuanQuIdParams` computed（'id' 引号拼接串）喂科室/职工级联选择器，**各页签用自己的**（32658 前退回记录页签错用了病历退回页签的选择，属隐性 bug；退回记录页签的科室/退回人级联也要跟随本页签院区）。
2. service：req.yuanQuIdList 空 → `shuJuQxApi.getYuanQuList().orElseThrow()` 兜底（fail-closed，权限接口异常整体报错不放开过滤）；非空透传。纯函数模式看 `BingAnShJlServiceImpl.chooseYuanQuIdList`（包级静态，可直接复用+直测，勿 mock）。
3. repository：`CollUtil.isNotEmpty(req.getYuanQuIdList())` 时 `Q实体.yuanQuId.in(...)`；退回日志查询 join `Ba_Jk_BingRenJbXx`（表 BA_JK_BINGRENJBXX，有 yuanQuId）。

## 契约与演化

- 32658 在 `BingRenThRzReq` 新增 `List yuanQuIdList`（d870f585，mic-bingan-api 2.0.1-SNAPSHOT，uploadArchives 发布后回读远端 jar 验证；本地消费坑见 dfhis-api-snapshot-local-verify 类配方，df-his-api 无独立 Jenkins job、随调用方编译生效）。
- 病历退回页签的院区过滤是 DFHIS-28252（多院区模式）加的；退回记录页签同需求漏加，32658 补齐——查"病案+院区"类需求先 diff 两个页签是否同步。

## 病案编目住院号/扫码未命中的提示口径（DFHIS-33186，2026-11-26）

场景：`df-web-bingangl/src/pages/bing-li-gui-dang/index.vue` 输入住院号（开启参数「病案管理_启用病人住院ID查询」时为住院号/住院ID）回车未查到数据。错误做法：一律提示「医生未提交」，提示语写成「请接受」。正确做法：按患者真实状态给提示（纯函数 `shaoMaHint.js`，单测 `tests/bing-li-gui-dang/shaoMaHint.test.js`）：

| `zy_bingrenxx.guidangbz` | 含义 | 提示 |
| --- | --- | --- |
| `0` 或空 | 医生未提交 | `【住院号：XXXXXX】医生未提交，请联系医生提交` |
| `2` | 医生已提交、病案室未接收 | `【住院号：XXXXXX】医生已提交，病案室未接收，请接收！` |
| `3`（`shenHeBz=1`，在已编目/高级筛选下未命中） | 已接收、待编目 | 提示已接收（待编目） |
| `4`（`shenHeBz=2`） | 已编目 | 提示已编目，不得错报医生未提交 |
| 查不到 / 无院区权限 | — | 未找到该患者信息 |

- 术语：归档流程是医生「提交」→ 病案室「接收」→「编目」；测试评论 24473778 把首版提示里的「请接受」改为「请接收」。
- 同住院号多次住院且状态混合时，不被历史已编目掩盖当次的未接收/未提交。
- 不要为此直调 `/jj-zhuyuan/bingRenXx/getBingRenXxByConditions`：`yuanQuIdList` 为空时不补院区权限（越权风险）、不过滤取消入院、不返回 `shenHeBz`，且额外查床位/护理/诊断。
- `yuan-qu-select-public` **单选模式**下 `yuanQuIdList` 是字符串而非数组，上面三件套的「multiple + 默认空数组」只对多选成立；消费方先归一化（该页用 `normalizeYuanQuIdList()`）。
- 验证：152 真机 E2E（151 门户 + 本地 `:8065` 挂本地 dist，零接口打桩），样本住院号 `00001244`（`guidangbz=2`）、`0000000111`（`0`）、`0000000015`（空）、`00001156`（`4`）、`NOEXIST999999`。
- 证据等级：该工单 `CONTINUITY.md` 自述（提交 `8e0db7ef` 已推送，10/10 业务断言），沉淀时未重读源码、未跑测试。

## 关联技能

- HQMS/病案导出（`/hqms` 页面、exportByDoms、5000 分片）：`dfhis-hqms-bingan-export`。
- 同"数据权限决定查询范围"模式的菜单/查询参数侧：`dfhis-menu-query-scope`。
- 共享契约仓与 snapshot 发布：`dfhis-shared-api-contract`。
- feature 基线：df-mic-bingan / df-web-bingangl 基于 `RC_2.16.1_250514`，df-his-api 基于 `dev`。
