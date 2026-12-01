---
name: dfhis-bingan-fuyin-dj
description: >
  DFHIS 病案复印登记链路口径（DFHIS-33089 广丰区人民医院）。用于病历复印记录/复印登记查询/复印项目字典、
  fy_fuyindj/fy_fuyinmx/fy_fuyinxmzl 表链、df-mic-bingan FuYinController/FuYinDjService、df-web-bingangl
  /bing-an-fu-yin 与 /fu-yin-yi-lan-biao 两页、ba_bingrenjbxxshenhebz=2已编目患者范围、
  病案新页面门户菜单四件套、152/151 未发布时本地 jar+devServer 混合验证的需求或排障与复验。
  触发词：复印登记、病历复印、复印项目字典、已编目、shenhebz、fy_fuyindj、复印一览表。
---

# DFHIS 病案复印登记（DFHIS-33089）

2026-11-08 交付：`df-mic-bingan` `feature-DFHIS-33089` @98125f60、`df-web-bingangl` `feature-DFHIS-33089` @8196f7b。数据变更补三张业务表、登记号序列、24 条字典种子。**152 的 mic-bingan 镜像与 /apps/20 静态包尚未随本轮发布**，开发测试复验前先确认发版，否则 UI 复验走下文混合验证栈。

## 业务口径

- **患者范围**：`df_bingangl.ba_bingrenjbxx.shenhebz=2 = 2`，即病案「已编目」（枚举注释：已审核=已编目，HIS 已归档）——需求里说的「已归档 guidangbz=4」落库就是 shenhebz=2，别按字面找 guIdangbz 字段。服务端保存前对该状态二次校验。
- **复印项目字典门禁**：保存仅接受启用状态的字典项；主表/明细以**字典名称**落库（非 id）。停用项提交会被服务端拒绝——复验报「非法字典项」先查字典 tybz。
- **事务**：主表+明细同一 Spring 事务（JdbcTemplate 直写）；登记号取序列 `fy_fuyindj_dengjih_seq`（起始 443832，8 位补零显示如 0000443832），列上 unique 约束兜底。

## df-mic-bingan JDBC 契约坑（runtime 才暴露）

- JdbcTemplate 读列名是**大写**；前端传参日期要 `?::date` 显式转型；前后端 `id` 字段契约不一致会在保存/明细静默错位。改该仓 SQL 时三处一起核，别只对一处。

## 病案新页面门户菜单四件套（缺任一项菜单不显示）

152/医院环境新加业务页面，数据变更要同时补齐：

1. `gy_caidan` 菜单（2 条：复印登记查询 + 复印项目字典，yingyongid '200101'）；
2. `gy_gongneng` 功能记录（xitongid varchar(2) '20'）；
3. `gy_jueseqx` 病案管理角色权限；
4. 种子幂等 `INSERT ... SELECT ... WHERE NOT EXISTS`，caidanid 固定值，重复执行跳过。

本轮 152 就缺后三项——门户菜单不显示时按四件套逐项回读，不要只查前端路由。

## 未发布时的混合验证栈

151:8015 真门户登录 + sessionStorage `devDebug=test` 与 `df-web-bingangl=http://127.0.0.1:8005/` 挂本地子应用 devServer + `page.route('**/api/mic-bingan/fuYinDj/**')` 转发到本地 bootJar(127.0.0.1:8080)。完整脚本已收进 `dfhis-e2e-reuse` `scripts/DFHIS-33089/e2e/`（setup.js 登录/路由配方 + verify-main-flow.js 主流程）。发布后复验要撤掉 route 转发改打真实接口。

## 边界（复验时注意）

导出按钮随前端构建但未做 E2E 下载验证；截图患者为 152 合成测试患者。

## 关联

- push 显式 refspec 与 upstream 陷阱：`yunxiao-requirement-archiver` `references/delivery-workflow.md` Commit and push 条。
- E2E 脚本索引：`dfhis-e2e-reuse` `references/keepers.md` DFHIS-33089 行。
- 病案角色/菜单表链通用规则见 `dfhis-bingan-fuyin-stack` 类记忆与 `dfhis-menu-iframeview-blank`。
