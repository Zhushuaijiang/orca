---
name: dfhis-dumajing-tongyishu
description: DFHIS 门诊毒麻精类药品外带签署知情同意书链路口径。用于参数【病历_开立毒麻精药品自动弹出同意书】、duLiFl 2/3/5、保存完成后自动生成并打开病历文书、autoOpenMoBanDm、mb_shujubd 绑定药品名称、同意书不弹/重复弹/关闭后门诊 tab 不关等需求或排障。触发词：毒麻精、毒麻精外带、知情同意书、同意书自动弹出、DMJYPZQTYS、duLiFl、病历文书弹窗、外带签署。
---

# DFHIS 门诊毒麻精外带知情同意书

来源：DFHIS-33043（裕安妇幼保健院，2026-11-05），`df-web-menzhenysz` 分支 `feature-DFHIS-33043`，提交 `8b0c56447`。

## 需求口径

- 参数【病历_开立毒麻精药品自动弹出同意书】= `毒理分类ID（多个用|分隔）&病历文书模板代码`，默认空=不开启。示例 `2|3|5&DMJYPZQTYS`。
- 毒理分类 `duLiFl`：1 毒性、2 麻醉、3 精神1、5 精神2（`df_yaokufang.gy_dulifl`）。需求口语说“外带”，但修改要求没有外带标识；落地按本次保存处方命中 `duLiFl` 即弹，不要自行加外带判断。
- 触发时机是**门诊保存完成/诊间支付完成之后**，不是打开病历页时。医生保存、打印、签名、患者签名沿用病历文书能力。
- 文书里的药品名称由模板 `mb_shujubd` 数据绑定生成，前端不拼药品名。

## 链路

1. `src/pages/menZhenBl/index.vue` 的 `runAfterSaveExtensions` 先跑 `runDuMaJingTongYiShuAfterSaveExtension`，未打开同意书才跑 `runJianKangJyAfterSaveExtension`（健康教育）。`runAfterSaveExtensions` 只有三个调用点：完成接诊且参数【门诊病历_完成接诊是否关闭病人Tab页】=1 的分支、诊间支付两个分支；普通「保存病历」按钮和完成接诊的不关 tab 分支都不调用它。`currentContext.skipJianKangJyAfterSaveExtension=true` 只影响保存 mixin 里的健康教育早开，毒麻精扩展仍会执行。
2. `src/pages/menZhenBl/services/duMaJingTongYiShuService.js`：
   - `parseDuMaJingTongYiShuCanShu`：按 `&` 拆模板代码、按 `|` 拆毒理分类并 trim；任一段为空视为不开启。
   - `hasDuMaJingTongYiShuDrug`：遍历 `currentContext.ResponseEntity.dtoMzChuFangList` 和 `dtoMzCaoYaoCf` 的 `dtoMzYiZhuKlList`；处方头和明细的 `dtoState` 命中 `[Delete, 'Delete', 2, '2']` 都跳过；`String(duLiFl)` 与参数列表比较。
   - `hasDuMaJingTongYiShuPending`：弹窗被占用时判断“本次确实命中、需要提示补签”。
   - `handleDuMaJingTongYiShuAfterSave`：依次守卫 `noCanShu` / `noDrug` / `noJiuZhenId`，查同模板已完成文书，再打开弹窗。
3. 已完成文书跳过：`getWsBingLiJlByConditions({ 就诊ID, menZhenZyBz: 1, moBanDm, zuoFeiBz: 0, pageIndex: 1, pageSize: 999 })`，列表项完成状态 !== 0 视为已完成。查询失败必须 `.catch(() => false)` 按未签处理，宁可再弹一次也不漏签。
4. 打开弹窗复用 `openJianKangJyWenShuDialog(就诊ID, moBanDm)`：先 `getBasicsBingRenXx` + `getMainGettersActivePatient` 把门诊病人上下文写入预约住院 store，再 `loadJianKangJyChildApp` 打开 `df-web-zhuyuanysz` 的 `/mz_<就诊ID>/bingLiWenShu`，query 带 `autoOpenMoBanDm` 和 `autoOpenMoBanDmJiuZhenId`。zhuyuanysz 的 `autoOpenSave` 自动生成文书；同模板未完成文书会复用，不会重复生成。
5. 关闭协调：真正打开同意书时向 `menZhenBlCloseTabCoordinator` 注册毒麻精 blocker；`showJianKangJyChildDialog` 的 watcher 关闭时必须**同时释放健康教育和毒麻精两个 blocker**。

同类“保存后自动弹病历文书”需求可复用这套骨架：参数解析 → 命中判断 → 同模板已完成跳过 → `autoOpenMoBanDm` 打开 → blocker 协调关闭；只替换参数名和命中条件。

## 必须避开的坑

- **只释放健康教育 blocker（高）**：草稿只 `removeBlocker(健康教育 key)`，同意书关闭后毒麻精 blocker 永挂，门诊 tab 永不关闭。watcher 里两个 key 都要释放；测试要断言源码接线。
- **普通保存/不关 tab 接诊不触发（范围坑）**：普通「保存病历」在 `menZhenjiuZhenHelper.js` 保存成功后只直接调 `triggerJianKangJyWenShuByContext`；完成接诊在【门诊病历_完成接诊是否关闭病人Tab页】≠1 的分支也不调 `runAfterSaveExtensions`。只测完成接诊关 tab/支付会漏掉这两条路径。若需求要求保存即弹，必须在普通保存出口和完成接诊不关 tab 分支补调 `runDuMaJingTongYiShuAfterSaveExtension`（或统一保存出口），并补对应测试。
- **弹窗被其他文书占用时静默返回已打开（高）**：`showJianKangJyChildDialog` 为 true 时，先比较当前弹窗 `jianKangJyChildDialogConfig.routeTo.query.autoOpenMoBanDm` 与参数模板代码：相同=同意书已打开，注册 blocker 并返回 `alreadyOpened`；不同=被其他文书占用，命中参数+毒理分类时提示“请先完成当前文书，毒麻精知情同意书可稍后在病历文书模块打开签署”，返回 `{ opened: false, reason: 'dialogBusy' }`。不要假装已打开（会跳过健康教育且漏签），也不要加 blocker（不阻断医生当前文书）。
- **删除态漏判**：处方头和明细两层都要排除 `2`/`'2'`/`Delete`，否则删掉毒麻精药品后仍弹同意书。
- **不要自己生成文书**：复用 `autoOpenMoBanDm`，不要再手工调创建接口；已完成判断只用于跳过，不用于创建。
- **参数没登记**：新参数必须加进 `menZhenInit.js` 的 `canShuArr` 白名单，否则 `canShuList` 恒 undefined、功能静默不生效。
- **SQL 写法**：`df_zhushuju.gy_canshu` 只登记公共默认值（`yingyongid='00'`、`tenantid='0'`、`canshuzhi=''`），用 `INSERT ... SELECT ... WHERE NOT EXISTS` 幂等，不要 `BEGIN/COMMIT`，不要覆盖应用级已有配置；规范见 `dfhis-data-change-sql`。

## 测试与验收

- 定向 Jest 12/12：参数解析、删除态、命中/未命中、已完成跳过、弹窗占用分支、源码接线（watcher 释放两个 blocker）。
- 全量 Jest 按 `dfhis-menzhenysz-frontend-map` 的基线 worktree 对照法判定；本次 63 项失败与干净 HEAD 一致，不是本次引入。
- 构建 Node 18 `yarn build` / `yarn build:new`；构建后还原 `public/config.json` 构建戳。
- 152 环境（2026-11-05 交付时）没有启用的门诊知情同意书模板，也没有该模板的 `mb_shujubd` 药品名称绑定，参数默认空。复验 AC 必须先配齐三要素：参数值（如 `2|3|5&模板代码`）、启用的门诊知情同意书模板、`mb_shujubd` 药品名称绑定；再走“保存→弹同意书→保存/打印/签名→患者签名→再次保存不重复弹”。
- 灰度验证：151 门户挂本地 `//localhost:8027` 的 df-web-menzhenysz bundle，打开真实 `mz_<就诊ID>/menZhenBl`，用真实 Vuex 参数和就诊 ID 调扩展；断言返回 `opened=true`、子应用路由 query 带 `autoOpenMoBanDm`、再次打开 `ws_binglijl` 只有 1 条。验证产生的文书用 `deleteBingLiJl` 作废；UI 自动化可能留下未就诊挂号/就诊记录，交付时如实说明。
- 前端-only 需求：云效「服务端变更」保持空；`update_yunxiao_completion_fields.py` 因空字段 exit 1 属已知回读误报，不要写“无”占位（见 `yunxiao-requirement-archiver`）。

## 关联技能

- `dfhis-menzhenysz-frontend-map`：menZhenBl 代码地图、关闭协调器、构建/Jest 基线。
- `dfhis-wenshu-signature-dialog`：`bingLiWenShu` 签名确认/职工验证弹窗归属。
- `dfhis-cross-app-patient-context`：门诊打开住院医生站子应用的患者上下文透传。
- `dfhis-data-change-sql`：参数 SQL 交付格式。
- `dfhis-frontend-unit-test-guide`：本仓 Jest/纯 node 测试约定。
- `dfhis-qingling-caoyao-dulifl`：duLiFl 字典位串（1毒/2麻/3精一/5精二）。
