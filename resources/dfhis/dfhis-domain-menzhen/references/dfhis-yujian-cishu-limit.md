---
name: dfhis-yujian-cishu-limit
description: 急诊预检分诊新增保存的次数与时限限制（参数【预检分诊_预检分诊次数限制】、自然天/滚动小时、提示/禁止双模式）链路与评审返工点。用于一天只能预检分诊一次、重复预检分诊、mz_yujianfz、saveYuJianXx、checkYuJianFzCiShu、YuJianFzCiShuLimitSupport、df-web-pishisy 新旧预检报告，以及 Spring Data 自定义 DSL Repository 双 Bean 排障。来源工单 DFHIS-33457（2026-12-08 最终源码与聚焦测试）。
---

# 急诊预检分诊次数与时限限制

## 1. 先找准真实入口

- 后端在 `df-mic-lc-menzhen`：`YuJianFenZServiceImpl.saveYuJianXx` → `checkBussinessBeforeSave`。知识卡 INP-066 记载的 `MenZhenBlServiceImpl.saveMenZhenBl` 是旧口径，不能拿它当当前急诊预检保存入口。
- 前端在 `df-web-pishisy`：`index.vue` 按 `route.meta.isNew` 切换 `yuJianBaoGaoNew.vue` 与 `yuJianBaoGao.vue`。两套组件都有 `saveYuJianXx`，改动必须同时接线；`df-web-menzhenysz` 中同名 API 仅声明、没有业务调用方。
- `saveSanFangYuJianFz` 是三方回写入口，`zhuanLiuGuan.vue` 携带已有预检记录 ID 属编辑链；本需求均未扩大修改。后续需求应重新核对范围，不能照搬排除结论。

## 2. 参数与统计口径

参数【预检分诊_预检分诊次数限制】格式为 `次数|控制方式|时限|时限单位`：控制方式 `1=提示、2=禁止`，单位支持 `天/小时`。本需求的兼容口径是空值、空白、字符串 `null` 或格式异常均不限制，不因坏配置阻断急诊保存。

- 统计表为 `df_lc_menzhen.mz_yujianfz`，只统计同院区、同患者、未作废的急诊预检记录（`yuJianFzBz=1`）；非急诊评估和作废记录不计入。
- 患者标识优先 `bingRenId`，无病人 ID 时可按 `jiuZhenKh`；两者都为空直接放行，不做全表扫描。
- `yuJianJlId` 非空是编辑已有记录（含暂存转完成），直接放行且不调用计数查询，避免记录被自己拦截。
- 达到上限的判定是 `existingCount >= maxCount`，不是保存后才超过上限。

### 时间窗不能混用

| 单位 | 正确窗口 | 结束边界 |
| --- | --- | --- |
| 天 | 从 `今天-(N-1)天` 的 00:00 到明天 00:00 | 结束不含，使用 `<` |
| 小时 | `[now-N小时, now]` 滚动窗口 | 结束包含，使用 `<=` |

**错误做法**：把“一天一次”实现成近 24 小时，或把自然天和滚动小时都写成 `<=`。**正确做法**：分别计算窗口并测试跨零点、恰在起点、恰在终点的样例。

## 3. 提示与禁止必须前后端分层闭环

- 模式 1：前端弹确认框，确定继续保存，取消不保存且保留表单；后端预检返回超限信息，但直接保存不能被后端误拦截。
- 模式 2：前端弹禁止提示、不调用保存且保留表单；后端 `checkBussinessBeforeSave` 还必须抛 `BusinessException`，防止调用方绕过预检接口直调 `saveYuJianXx`。
- 异步校验与弹窗期间要有防重入；两套新旧预检报告都覆盖“确认继续、取消保留表单、禁止不调用保存”。

**边界**：该实现没有分布式行锁，后端强校验能防绕过前端，但不等于极端同毫秒并发下的强串行保证。

## 4. 终审返工点

### 4.1 已继承 DSL 接口的主 Repository 不要再按 DSL 接口注入

- **场景**：`YuJianFzRepository` 已继承 `YuJianFzDslRepository`，同时 `YuJianFzDslRepositoryImpl` 也标有 `@Repository`。
- **错误做法**：Service 在既有 `yuJianFzRepository` 之外新增 `@Autowired YuJianFzDslRepository`。Spring 按类型会看到主 Repository 与 DSL 实现两个 Bean，启动时可能抛 `NoUniqueBeanDefinitionException`；纯 Mockito 单测不启动 Spring，双审和测试全绿也发现不了。
- **正确做法**：复用 `yuJianFzRepository.countYouXiaoYuJianFz(...)`，删除重复注入。新增 Repository 注入前先查接口继承链和实现类注解；单测通过不能冒充 Spring 上下文启动验证。

### 4.2 返回字段按数据语义拆分

- **错误做法**：把 `shiXian` 返回成 `"24小时"`，把 `shiXianDw` 返回成 `"提示"/"禁止"`，或只测内部 helper 的 Map。
- **正确做法**：`xianZhiCiShu`、`shiXian` 保持数值，`shiXianDw` 只返回 `天/小时`，`kongZhiFs` 单独返回控制方式；空规则使用约定的 `0/0/null`。Controller 测试从 `response.getReturnData()` 逐键断言完整七键响应，不能只验证内部 `toMap()` 后就宣布接口正确。

### 4.3 测试必须证明真实路径和副作用

- 提示模式除“不抛异常”外，还要 `verify(yuJianFzRepository).save(...)`，证明确实穿过校验到达保存。
- 编辑已有记录要验证 `never` 调用计数查询；禁止模式要验证直调保存仍抛异常且没有保存副作用。
- QueryDSL 条件至少覆盖急诊标志、作废排除、院区、病人 ID/卡号兜底、两种结束边界和排除自身 ID。只断言 helper 返回值或只编译，不足以证明 Controller、保存链与查询条件正确。

前端同值夹具和源码切片造成的假绿，统一见 `dfhis-frontend-unit-test-guide` 的“同值夹具与源码切片会造成假绿”，不在此重复。

## 5. 证据与边界

来源为 DFHIS-33457 最终仓内源码、`snapshot-backend-v2.md`、`CONTINUITY.md` 及 backend/backend-fix 的 `delivery.json`。最终聚焦验证覆盖后端参数、时间窗、直接保存与既有三方回归，以及前端双组件和既有权限场景；这些证据不等于医院整链 UI 或 Spring 全上下文启动验证。
