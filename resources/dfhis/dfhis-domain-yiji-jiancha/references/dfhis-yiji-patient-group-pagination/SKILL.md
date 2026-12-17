---
name: dfhis-yiji-patient-group-pagination
description: 设计、修改或评审 DFHIS 医技管理检查划价、检验执行的患者列表分页、分组键、组内申请单完整性与就诊身份保真。用于 df-web-yijigl、df-bff-lingchuanggy、df-mic-shengqingdan 及共享 df-his-api 相关改动。
---

# DFHIS 医技患者组分页

来源：DFHIS-32381（2026-09-08）。

## 稳定业务口径

- 患者表的分页单位是“患者展示组”，不是申请单行。先稳定取得当前页患者 key，再回查这些 key 下符合原筛选条件的全部申请单；`totalRows` 表示患者组总数。
- 门诊检查、门诊检验按 `bingRenId` 展示；住院检验按 `bingRenZyId` 展示；住院检查沿用 `bingRenId` 展示。
- 住院检查同一患者可能包含多次住院。展示时可以属于同一 `bingRenId` 组，但每张申请单必须保留并使用自己的 `bingRenZyId`，床位、费用和执行上下文也必须按该申请单身份取得。
- 门诊同一患者多次就诊时，每张申请单的 `jiuZhenId` 不得被患者组首行覆盖。同名不同患者不得按姓名合并。
- 住院“出院不展示”等既有过滤必须在患者组计数/分页前形成同一查询范围；禁止在分页后删除明细而保留原总数。

## 实现边界

- 优先新增医技专用患者组分页契约，避免改变通用申请单分页接口语义。
- 契约变更先落共享 `df-his-api`，再由 MIC 实现、BFF 消费，最后前端消费 `pageIndex/pageSize/totalRows`；不得只改服务仓内停用的 API/DTO/Feign 副本，不得切本地 project 依赖。
- 默认页大小使用合理小页（DFHIS-32381 为 20）；禁止用 999/9999 伪装全量。
- 空科室、授权与状态过滤沿用检查/检验各自既有语义，不把一个分支的保护条件机械复制到另一个分支。
- 本规则不授权重做患者主索引归并，也不扩大可见医疗数据范围。

## 验证重点

- 后端至少验证：超过一页、同患者多申请、同名不同 key、门诊多 `jiuZhenId`、住院检查多 `bingRenZyId`、住院检验按住院记录分组、空结果及过滤后总数一致。
- BFF 断言分页元数据和每张申请身份没有丢失；前端 fixture 的字段名必须从共享 DTO 复制，并验证换页请求不是 999/9999。
- UI 验收需在真实门户挂载检查划价/检验执行业务页，验证患者分页、选中组的完整申请单和控制台；构建或静态代码不能替代最终页面证据。

## 已知残留（2026-10-27 DFHIS-32925 排查确认）

- 医技划价病人列表 `zyHuaJiaBingRenLb.vue` 仍硬编码 `pageSize: 999`，且 `:use-fetch="false"` 手动加载**绕过 df-bui 列表契约的 pageSize 钳制/告警**（DFHIS-32626/32624 只覆盖 use-fetch 路径）——钳制契约管不到手动加载路径，审查全量加载须直接查 `getQueryParams` 硬编码。后端 `getPageZhuYuanYiJiHuaJiaBr` 已支持分页参数，是该口径前端消费的未完成点（滚动卡顿缺陷排查与完整证据见 `dfhis-yiji-huajia-scroll-performance`，未闭环）。

## 关联技能

- 同模块不同缺陷——门诊无给药方式费用的「仅显示行」与执行后状态列刷新（`jinXianXianShiBz`、`repaintChangesOnly`）：`dfhis-yiji-jin-xian-xianshi`。
- 同仓共用组件 menZhenFeiYongLr 的新增行默认开单人/科室参数与多入口影响面：`dfhis-yiji-huajia-bulufei-moren`。
- 医技划价页滚动卡顿的渲染负担清单与排查方法：`dfhis-yiji-huajia-scroll-performance`。
