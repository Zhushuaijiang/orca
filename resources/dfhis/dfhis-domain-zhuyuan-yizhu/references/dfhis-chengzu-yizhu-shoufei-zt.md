---
name: dfhis-chengzu-yizhu-shoufei-zt
description: 诊断、修改或评审 DFHIS 门诊合并申请单（成组检查/检验）收费状态（mz_yizhu.shoufeibz / 医生站“已收/已退”）不一致时使用。覆盖收费 menZhenJs 整组置1、作废 menZhenZf 整组清0、退费 tuiFeiTongBu 只逐条回写导致无费用子医嘱残留已收的三链路不对称，以及 cmpJianChaCz 成组回填死代码陷阱（成组回填只在 shouFeiBz1 为 null 时生效）。触发词：全部退费后费用状态未更新、一个项目已退另一个已收、合并申请单退费、shoufeibz 不同步、成组医嘱收费标志、chengZuYzId、OMP_Z03、DFHIS-32908。
---

# 门诊成组医嘱收费状态（shoufeibz）同步

来源：DFHIS-32908（陕西商南县中医院，2026-10-27）。开立两个 CT 合并为一个申请单 → 一起收费 → 全部退费，有费用的项目显示“已退”，无费用的子项目仍显示“已收”。

## 业务口径

- 金额权威是费用行 `df_lc_menzhen.mz_yizhufy`；`mz_yizhu.shoufeibz` 只表示该医嘱**是否被计费**，两者是双口径，接受并存。
- 合并申请单的成组检查/检验（`yiZhuLx` 23=检查、22=检验）费用只挂在其中一条医嘱上，但收费会把整组置为已收费。所以“整组费用全部退完”后，组内所有医嘱的收费状态都应回落。
- 部分退（组净额≠0）保持现状，不做组汇总。
- 存量历史残留数据不回填，只修增量。

## 三条链路的不对称（根因）

后端 `df-mic-lc-menzhen` / `mic-lc-menzhenjz`，行号按 RC_2.16.1_250514 核实：

1. **收费会扩到整组**：`ChuFangYiZhuServiceImpl.menZhenJs`（约 5154-5240）对 `yiZhuLx ∈ {22,23}` 取 `chengZuYzId`，调 `mzYiZhuRepository.menZhenYiJiJs`（`MzYiZhuDslRepositoryImpl` 约 1949）执行 `update mz_yizhu set shoufeibz=1, kezhixingbz=1 where chengzuyzid in (...)`。
2. **作废也会扩到整组**：`menZhenZf`（约 5969-6010，OMP_Z04）用 `getListJcYzAndYjLrYz` 取整组，统一 `shouFeiBz=0`。
3. **退费不扩组**：`MenZhenFyListenter` OMP_Z03 → `tuiFeiTongBu`（约 7033-7072）→ `updateShouFeiXx` 只按退费消息里的 `yiZhuId/yiZhuFyId` 逐条回写，没有按组收尾 → 无费用子医嘱永远停在 1。

**不要依赖 OMP_Z03 消息里的 `chengZuYzId`**：实测非空率不足，必须用 `yiZhuId` 回查 `MZ_YiZhu` 拿组键。

## 后端修复模式（已落地，hotfix-DFHIS-32908 / 5b0bb6462）

在 `tuiFeiTongBu` 同事务末尾新增私有方法 `tongBuChengZuTuiFeiShouFeiBz(list)`：

1. 消息 `yiZhuId` → `findAllByYiZhuIdIn` 回查医嘱，只保留 22/23 且 `chengZuYzId` 非空的组键。
2. `findByChengZuYzIdIn` 取组内医嘱，`listByYiZhuIds` 取组内全部费用行。
3. 触发条件（全部满足）：组内 `shoufeibz=1` 的费用行 `shuliang` 净额 = 0，且存在 `shuliang < 0` 的退费负行。
4. 只回写同时满足的组内医嘱：`shoufeibz=1`、**自身没有任何 `mz_yizhufy` 行**、`shuJuLy != 医技费用录入`。
5. 条件更新 `update where yiZhuId in (...) and shouFeiBz=1` 保证幂等；不改 `mz_yizhufy` 任何字段。
6. 补收后回到 1 由既有 `menZhenJs → menZhenYiJiJs` 整组回写负责，不要为本需求新增反向逻辑。

**错误做法**：

- 只改前端显示：库里仍是已收，重收判断、统计、其他终端继续错。
- 退费时把整组无差别清 0：会误伤“有费用的主医嘱”和部分退场景。
- 看到组内主医嘱无费用就按“主医嘱”特判：152 数据里无费用行的那条是组内 `chengZuYzId` 自身，结构与商南“第二条无费用”不同，规则要按“自身无费用行”而不是按主次。

## 前端显示（df-web-menzhenysz）

真实文件是 `src/pages/menZhenBl/components/cmpJianChaCz/cmpJianChaCz.vue`（外层同名 `.vue` 是废弃副本）。逐行推导 `shouFeiBz1`：

- 有 `dtoMzYiZhuFyList`：按费用行推导 0 未收 / 1 已收 / 2 待退 / 3 部分退 / 4 已退；文案映射见 `cmpJianChaCz/constants.js`（4=已退）。
- 无费用明细：`item.shouFeiBz1 = Number(item.shouFeiBz === 1)`（约 :3500）→ 只要有收费标志就显示“已收”。

**陷阱**：紧随其后的既有“成组回填”块只在 `shouFeiBz1` 为 null/undefined/'' 时才生效，而上一行刚把它赋成 0/1，**该回填块永远不命中**。不要在既有块里加判断，应在逐行推导结束后调用独立纯函数：

- `cmpJianChaCz/jianChaChengZuShouFeiZt.js`：按 `chengZuYzId` 汇总组内费用行；组内存在待退 → 返回 undefined；有已退行且 `已收数量+已退数量=0` → 4；只回填“22/23 + 成组 + 自身无费用行 + shouFeiBz1 ∈ {0,1,null,undefined,''}` 的行，其余保持原逻辑。
- 接线点 `cmpJianChaCz.vue:3506` `applyChengZuShouFeiZt(cloneYzList)`，必须在逐行推导之后、成组主医嘱回填之前。

## 验证锚点

- 后端 `ChuFangYiZhuServiceImplChengZuTuiFeiTest`（6 项：命中、部分退不动、无负行不动、无费用主医嘱不动、幂等条件、消息缺组键）。
- 前端 `tests/unit/menZhenBl/jianChaChengZuShouFeiZt.spec.js`（11 项）。
- 数据对照（152 只读）：成组 `chengzuyzid=102452073`，5 条医嘱；102452073 自身 0 条 `mz_yizhufy` 且 `shoufeibz=1`；其余 4 条各有 +1/-1（`shoufeibz=1, tuifeibz=1`），净额 0 → 应命中回写。
- 运行态：必须在部署本次后端的联调环境跑通“两 CT 一起收费 → 全部退费 → 医生站两个都显示已退 → 重收后回到已收”；只过单测/构建不算验收。

## 关联技能

- 同一条 OMP_Z03 链的申请单中心 `jifeibz` 回清、负明细过滤、跨版本漂移：`dfhis-tuifei-shenqingdan-jifeibz`
- 成组键与手工成组、申请单拆分/合并口径：`dfhis-inspection-order-grouping`
- 门诊医生站前端仓地图与同名废弃副本：`dfhis-menzhenysz-frontend-map`
- 门诊金额（非状态）一致性：`dfhis-outpatient-amount-consistency`
