---
name: dfhis-bingan-field-propagation-chain
description: 给 zy_bingrenxx / ba_bingrenjbxx 加字段并要求全链路（医生站保存→病案接收→编目回显）透传时使用。覆盖三 DTO 同步、jj QueryDSL 投影显式列、bingan jk DTO BeanUtils 自动复制、编目 dataAdapter 白名单映射、shenHeBingAnSyList 类级事务不能用于批量审核、df-permit-button defaultPermit=false 的 E2E 验证边界。来源 DFHIS-33075（2026-11-17 康乐县人民医院）。触发词：病案首页字段、住院医疗类型、zhuyuanyllx、病案接收字段、批量审核、shenHeBingAnSyList、DTO_ZY_BA_Patient、BingAnPatientFields、Ba_Jk_BingRenJbXx、编目 dataAdapter、newInterfaceDataToOldFormat、extractBingRenJbXx。
---

# 病案字段全链路透传口径

## 1. 七跳链路图（任何新字段都要全改）

医生站首页「保存」与「病案接收」是**两条独立路径**，新字段两条都得过：

```
A. 医生站保存（df-web-zhuyuanysz → df-mic-jj-zhuyuan → zy_bingrenxx）
   前端 form → POST saveBingRenXx
   DTO_ZY_BA_BingRenXx (api) → BingAnSyController 显式 setter → ZY_BingRenXx (entity)

B. 病案接收（jj RPC → bingan jk → ba_bingrenjbxx）
   ZY_BingRenXx + QZY_BingRenXx
   → BingAnPatientFields（jj QueryDSL 显式投影，列名映射必须加）
   → DTO_ZY_BA_Patient (api)
   → Ba_Jk_BingRenJbXx（bingan 接收中间 DTO，BeanUtils.copyProperties **按属性名自动复制**）
   → BA_BINGRENJBXX (bingan 实体)

C. 病案编目（bingan → 前端 → 保存）
   BA_BINGRENJBXX → DTO_BA_BingAnSy → dataAdapter.convertToGetBingAnBingRenXxByIdFormat (前端)
   保存反向：新结构 → dataAdapter.extractBingRenJbXx / newInterfaceDataToOldFormat (白名单)
   → POST baoCunBingAnSy → BaBingAnSyReq → BA_BINGRENJBXX
```

**红线**：B 与 C 的复制语义不一样——
- B 段 BeanUtils 按**属性名**自动复制（jk DTO 和 BA 实体只要字段同名就会带上）；
- C 段 dataAdapter 是**白名单映射**（`newInterfaceDataToOldFormat`/`extractBingRenJbXx` 里逐字段手写），漏加字段会**静默丢弃**，无报错。

## 2. 后端三个 DTO 必须同改

字段进 `df-his-api/mic-jj-zhuyuan-api` 时三个 DTO 都加，漏一个就会在对应链路 silent drop：

| DTO | 服务的链路 | 漏改后果 |
| --- | --- | --- |
| `DTO_ZY_BingRenXx` | 医生站**加载**首页 (`getBingAnBingRenXxById`) | 打开首页字段空，但保存过 |
| `DTO_ZY_BA_BingRenXx` | 医生站**保存**首页 (`saveBingRenXx`) | 选择后保存丢值，DB 仍空 |
| `DTO_ZY_BA_Patient` | 病案**接收** (`BingAnJieShouApi`) | 医生站录的值不会进 ba_bingrenjbxx |

外加 `BingAnPatientFields`（jj 侧 QueryDSL 投影）显式声明投影列，否则 `DTO_ZY_BA_Patient` 该字段永远 null。

## 3. 批量审核不要复用 `shenHeBingAnSyList`

`BingAnSyCzServiceImpl.shenHeBingAnSyList` 是**类级 `@Transactional`**——任一行抛异常整个批回滚，且无法在每条之间插锚点。

**正确做法**：前端循环 `shenHeBingAnSy`，每条独立调用 + 锚点（`病案管理病案首页审核前`，回退 105），按行聚合成功/失败，已成功行不回滚、失败行附住院号明细。批量**不**做编码界面的单份交互（`saveBaSy`、`validateSw` 死亡确认、自动上架、`shenHeBingAnSyYb` 医保编辑模式）。

## 4. `df-permit-button` `defaultPermit=false` 的验证边界

- 按钮**默认隐藏**（渲染为注释节点 `$el.nodeType===8`），仅在角色授权后可见。
- 权限定义**自动注册**（按钮挂载时由 df-permit-button 推送到权限服务），但默认未授予任何角色。
- 152 共享库只读 → 不能写 `gy_jueseqx` 授权 → E2E 只能拿到「未授权时按钮为注释节点」作为权限生效证据；正路径（授权→显示→点击→审核）**留给 QA/现场**验证，并在 PRD/评论中明示。
- 权限键 `permit-name`/`permit-key` 用中文「病案编目审核」类业务名，不写英文 key。

## 5. 编目页 iframe 与 dataAdapter

- 编目详情打开病案首页是 **iframe**（`childDialog.vue` 在 `appName==='df-web-zhuyuanysz'` 时不挂 qiankun 容器），文本在主文档断言不到，必须 `page.$$('iframe')` + `contentFrame()` 进帧。细节看 `bingan-bianmu-iframe-bui-e2e` 记忆。
- 编目保存的字段复制不在后端，而在前端 `df-web-zhuyuanysz/.../bingAnBianMuNew/services/dataAdapter.js` 的 `extractBingRenJbXx`/`newInterfaceDataToOldFormat`，**两个方向都要加**：新结构→老结构（保存）和老结构→新结构（回显）。

## 6. 构建与环境坑

- `df-web-bingangl` 的 `node_modules` 常是符号链接到外置盘 worktree，`yarn build --report` 会跑飞；解法是复制到本地 `.nm-local`（untracked）再 `yarn build:new`（详见 `df-web-bingangl-local-build` 记忆）。
- 后端仓 `df-mic-jj-zhuyuan`/`df-mic-bingan` 本机仅 JDK21，整仓 gradle 不可用；退化「定向 javac + JUnitCore」直跑测试即可（参见 `dfhis-java-unit-test-guide`）。
- 数据变更走 `dfhis-data-change-sql`：DDL 用 `ADD COLUMN IF NOT EXISTS`，列注释带枚举口径（`住院医疗类型 1住院 2日间手术`）。
- 152 共享库只读 → 新加列**无法现场验证持久化**，验证只能到「152 壳 + 灰度挂本地 dist + UI 层断言」；落库留 ready_to_verify，PRD 明示「DDL 未在共享环境执行」。

## 关联

- 病案按院区查询：`dfhis-bingan-yuanqu-query-pattern`
- 病案接收/归档状态：`dfhis-bingan-jieshou-guiangbz`
- 病案首页字典带出字段：`dfhis-binganshouye-zidian-lock`
- 编目 iframe/bui E2E：`bingan-bianmu-iframe-bui-e2e`（memory）
- 共享契约发布：`dfhis-shared-api-contract`
- df-web-bingangl 本地构建：`df-web-bingangl-local-build`（memory）
