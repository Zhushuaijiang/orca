---
name: dfhis-menu-query-scope
description: DFHIS 菜单调用参数（chaXunQx/bingQuBz/diaoYongCs）与 gy_shujuqx 数据权限决定查询范围（全院/科室/个人）的链路口径。用于"同一功能按登录人查全院或权限内"、菜单多配、菜单参数替代方案、DFHIS-31767 后续推广（费用录入/病人综合查询/归档质控/门诊日志前端等）相关需求或排障。来源 DFHIS-31767（2026-09-03）。
---

# DFHIS 菜单查询范围：菜单参数 vs 数据权限

## 现状链路（已证实）

- "全院/权限内"传统做法：同一功能配多个菜单，在 `gy_caidan.rukoudz` 里写死 URL query 区分：`?chaXunQx=0|1`（0/1=全院, 2=科室, 3=个人）、`?bingQuBz=0`、或 `?diaoYongCs=100_xxx`。
- 菜单树接口 `POST /gy-jichufw/GongNengQx/getCaiDanByYongHuIdAndYingYongId` 下发 ruKouDz+diaoYongCs；df-web-main `utils/index.js createTabObj` 拼 fullPath 原样保留 query；页面用 `$route.query.chaXunQx` 取值。
- 152 库规模：有效菜单 6113，1979 条带 diaoyongcs；全院双菜单实例：病例库、门诊病历检索、门诊日志、住院费用录入、病人综合查询、归档质控等。

## DFHIS-31767 落地的新机制（feature-DFHIS-31767，2026-09-03 交付开发测试）

平台能力在 df-mic-jichufw：
- `ShuJuQxApi.resolveQueryScope(gongNengId, yongHuId)`（Feign 纯新增）+ `POST /shuJuQx/resolveQueryScope`（服务间）+ `POST /shuJuQx/getDangQianYhQueryScope`（前端经网关，headers 取 CaiDanId/DangQianYhId）。
- 返回 `DTO_GY_ShuJuQxQueryScope{chaXunQx, quanXianKsIds, quanXianYsIds}`；gy_shujuqx 无配置 → data=null，调用方回退现状。
- 映射（ShuJuQxServiceImpl.resolveQueryScope）：lb 1/2/3/4/5→全院1（院区由既有 getShuJuQxYuanQuList 授权院区兜底）；6/8→科室2+配置科室；7→科室2（走职工授权科室）；9→个人3+配置人员；10→个人3+当前用户；混合取最大范围 1>2>3。
- 解析优先级（所有接入点统一）：菜单参数优先（旧菜单兼容）→ gy_shujuqx → 保持现有默认/前端传值。

已接入试点：
- df-mic-binglizk `BingRenCxServiceImpl`：secureBingRenZyIdQuery（按住院ID）菜单无参数时由抛错改为回退 shujuqx；列表路径新增 `applyServerSideListQueryScope`（headers 不全=服务间调用→现状不变）。
- df-mic-lc-menzhen `BingRenXxServiceImpl.getMenZhenJiuZhenRz`：门诊病历检索+门诊日志同一入口接入。
- 前端 df-web-binglizk bingLiKu.vue / df-web-menzhenysz menZhenBlCx.vue：路由无 chaXunQx 时调 getDangQianYhQueryScope，null/异常回退默认 '1'；有参数不调接口。
- df-web-zhushujugl 菜单维护"数据权限"页签顶部有引导提示。

## 关键坑

1. **menZhenBlCx.vue（门诊病历检索）主查询走门诊日志接口** `getMenZhenRz`（BFF df-bff-lingchuangmz `/bingRenXinXi/getMenZhenRz` → mic `getMenZhenJiuZhenRz(DTO_ZJ_JiuZhenRzReq)`），不是 MzJiuZhenXxReq 链路。MzJiuZhenXxReq（getJiuZhenXxByConditions）被 BFF 十余条异菜单链路消费，不能按"当前菜单"解析范围。
2. **gy_shujuqx 运行时兜底主要是院区维度**；科室维度存量走 `zhiGongGlApi.getZhiGongQuanXianKs` 职工授权科室；指定科室(6/8)/指定人(9) 的配置对象由 resolveQueryScope 下发 quanXianKsIds/quanXianYsIds，populateQuanXianReq 不得覆盖已设值。
3. **mic-gy-jichufw-api 3.0.0-SNAPSHOT 的分支源码可能比远程 SNAPSHOT jar 旧**（RC_2.16.1_250514 分支缺 kangfu DTO/yuanQuId 但 service 依赖它）。本地编译下游仓需把"远程 jar + 新增类"合并后 `gradle :mic-gy-jichufw-api:install` 到 mavenLocal，并用 init 脚本强制 mavenLocal 优先（实例：DFHIS-31767/mavenlocal-jichufw-api.init.gradle）。该仓 api 模块用老式 maven 插件，没有 publishToMavenLocal，等价任务是 `install`。
4. 前端'4'（急诊护士站个人）只允许菜单路由传入，接口返回白名单不含 '4'。
5. menZhenRz.vue（门诊日志）前端未接入新机制（后端已覆盖数据范围），页面显隐在"无参数菜单+数据权限"下可能与实际范围不一致，推广时需同模式补前端。

## 推广清单（尚未接入，按同一模式）

住院费用录入（/FeiYongLr?bingQuBz=0，df-web-zhuyuansf）、病人综合查询（/BingRenZhCx?bingQuBz=0）、全院归档质控（diaoYongCs=100_xxx）、MzJiuZhenXxReq 链路（需先梳理 BFF 调用方菜单归属）。存量双菜单只兼容不清理，由实施逐步合并。

## 关联技能

- 同页（bingLiKu.vue）与同服务 `BingRenCxServiceImpl` 的诊断筛选重复患者去重口径：`dfhis-binglizk-bingren-cx-dedup`。
