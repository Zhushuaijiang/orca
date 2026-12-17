---
name: dfhis-template-scope
description: 设计、修改或评审 DFHIS 病历模板多院区使用范围、mb_mobanksdz 持久化、实际/标准科室映射、新旧院区规则兼容、门诊/住院模板可见性、模板维护搜索树展开时使用。触发词：模板维护搜索、df-tree 展开、default-expanded-keys、nodesMap、id 碰撞、mb_mobanksdz。
---

# DFHIS 病历模板使用范围

这个技能固化模板库使用范围的数据口径和改动边界。事实来源为 DFHIS-32118（2026-08-21）的共享契约、模板服务、基础服务、前端调用链与只读数据核验。

## 数据口径

- `mb_mobanksdz` 表达模板的新使用范围：一个院区的“全院”用一条空 `keShiId` 记录表示；“指定科室”用该院区下多条明确 `keShiId` 记录表示。
- 表中 `keShiId` 是标准科室 ID，UI 选择的是实际科室 ID。保存和回显必须通过 `MB_MoBanBzKs` 转换；它的实际科室字段可以用 `|` 组合多个 ID。不得假设实际科室 ID 等于标准科室 ID。
- 指定科室时任一实际科室无标准科室对照，应阻止保存并返回可理解的业务错误，不能静默丢失授权。
- 临床业务科室需同时满足 `gy_zuzhidy.zuzhisx` 第 26 位为 `1` 和 `gy_keshi.xingzhisx` 第 2 位为 `1`，并限定院区、科室类别、未作废。

## 可见性优先级

1. 只要模板存在任一 `mb_mobanksdz` 记录，就完全以新配置为准：必须命中当前院区，且该院区是全院或命中当前标准科室。不再用旧 `mb_mobanxx_v2.yuanQuId` 额外收窄。
2. 只有完全没有新配置时才兜底旧字段：旧院区为空表示不限院区，有值时仅匹配该院区。
3. 普通医生模板、条件模板/批量入口和维护分页应共用同一优先级谓词，使用 `exists` 查询避免多行对照导致模板重复。维护分页没有科室上下文时只按院区检查，医疗使用入口必须检查科室。

## 契约和仓库边界

- 模板范围 DTO 属于共享 `df-his-api/mic-gy-mobanku-api`；组织科室过滤契约属于 `df-his-api/mic-gy-jichufw-api`。契约改动先进共享 API，再发布 API 制品和编译调用服务。
- 模板保存、回显和可见性在 `df-mic-mobanku`；临床业务科室过滤在 `df-mic-jichufw`；模板维护 UI 在 `df-web-mobanbjq`。
- 不修改业务仓已废弃的本地 API/DTO 副本，不通过改 Gradle 为本地 `project` 依赖来绕过未发布契约。

## 交付验证

- 单元测试至少覆盖：全院空科室、指定科室必选、实际/标准科室双向转换、无对照拒绝保存、新配置优先、旧院区兜底和查询不重复。
- 发布顺序是共享 API、基础/模板服务、前端。发布后用真实数据验证保存回显，再对比门诊、住院普通加载和批量入口。
- 如果当前账号无权读取 `mb_mobanksdz` 历史数据，记录证据限制并把历史样本兼容验收交给 DBA/QA；不猜测线上数据分布。

## 模板维护搜索树展开（DFHIS-32514）

df-web-mobanbjq `src/pages/jiChuWh/moBanWh/index.vue` 搜索后按 default-expanded-keys 展开命中分支失效——**分类节点 id（模板类型代码）与模板 id 同数值空间**，df-tree nodesMap 按 id 查找碰撞。修复 = 后端按名称过滤返回后 `$nextTick` 直接遍历树 store 节点，对所有含子节点节点置 expanded=true，不依赖 id 键查找；清空搜索恢复默认收起。**通用陷阱**：任何 df-tree/element-tree 混用两套 id 空间时 default-expanded-keys 均不可靠。

## 关联技能

- 同「多院区使用范围、空值=全部」设计模式的另一对象（报表中心 `gy_baobiaoxx.yuanqusy`）：`dfhis-report-campus-scope`。
