# 门诊西成药打印剂量 daYinJl 与一次剂量 yiCiJl 落库不一致（DFHIS-33587）

**场景**：门诊医生站西成药处方，改了一次剂量后处方打印用量（`dayinjl`）是对的，但库里的「每次用量」（`yicijl`）还停在药品默认剂量。药房审方、合理用药提醒、处方点评、医保上传与外部接口读到的都是旧值。巩留现场同类记录 2,800 余条。

## 数据模型与判定口径

- 表 `df_lc_menzhen.mz_yizhu`：`dayinjl` varchar 存用户输入串、`yicijl` numeric 存单次数值、`yicijldw` 单位、`zuixiaodwjl` 折算最小单位剂量。
- `shujuly`：`11` 普通开立、`12` 组套套用、`13` 历史处方套用、`14` 原液皮试拆分（拆出的皮试行照抄主药）。
- 同步规则：常规正数 `yiCiJl = daYinJl`；分段 `a-b(-c)` 时 `yiCiJl = 0`；分数 `a/b` 时先把一次剂量单位 `yicijldw` 切成最小单位 `zuixiaodw`，再算最小单位剂量 `zuixiaodwjl`，且 `yiCiJl = zuixiaodwjl`。

## 错误做法（四处根因）

1. **频次待选提前返回误伤剂量同步**：`handleJlChange`（`cmpXiChengCfNewTemp.vue`）里 `keepPendingPinCi` 提前 `return` 的本意是「频次没选好时只停数量与金额计算、不清空行」（DFHIS-32784），但把 `yiCiJl` 同步写在了 `return` 之后；补选频次时只重算数量与折算，不补同步。保存过的记录已有有效频次、不触发提前返回，所以「保存后再改剂量」看起来正常——**测试只点套用／复制后不改剂量就保存，会漏掉这条主路径**。
2. **同步写在双 `await` 之后 + 切格不提交**：`editCell.vue` 的 `Tab` 键与 `cmpXiChengCfNewDxTableMixins.js` 的 `blurVirtualCell()` 没有先对活跃 `DxTextBox` 调 `blur()` 提交输入；改完剂量立刻保存会把新 `daYinJl` 和旧 `yiCiJl` 一起提交。
3. **分数剂量先算后切单位**：`a/b` 先按旧单位算 `zuixiaodwjl` 再切最小单位，实测 `yicijl=1.4286` 而 `zuixiaodwjl=0.5000`。
4. **后端套用与皮试拆分漏字段**：`df-bff-lingchuangmz` 的 `BaseMenZhenChuFangStrategy` 套用先填药品默认用量、只拷 `daYinJl` 漏拷 `yiCiJl` 与单位；`MenZhenChuFangServiceImpl`／`MzSupport` 原液皮试拆分照抄主药，`saveMenZhenBl` 保存前无兜底。

## 正确做法

- 以 `daYinJl` 为唯一权威输入，抽单一纯函数做同步（前端 `menZhenYiCiJlSync.js`、后端 `MenZhenYiZhuUtil` 同口径），在**校验通过后第一时间**执行：先于 `keepPendingPinCi` 提前返回、先于任何 `await`。
- `Tab`／关闭虚拟编辑格先 `blur()` 提交当前输入框；`handlePinCiChange`、`getDataSource()`、组套导出、AI `order.adjust`、后端套用／保存／皮试拆分全部接同一兜底。
- 兜底只覆盖未收费的 `New`／`Update` 西成药行；已收费、未变更、删除、退药负数量行不动。
- 修前端必须同批修后端：只补前端同步，后端套用与拆分仍会把默认值写回去。

## 排查与验证

- **排查 SQL 坑**：把 `dayinjl` 直接强转数字，遇到 `1/2`、`1-2-3` 这类写法会报错，排查语句要加纯数字过滤。
- 红测先行：先写链路级失败用例复现上述四类（无频次改剂量、异步竞态、分段、分数错算），再改码转绿。
- `df-bff-lingchuangmz` 定向后端单测：存量 `MenZhenBIngLiServiceImplGongXiangTfRkTest`、`MenZhenBIngLiServiceImplHerbalRefundTest` 引用 Mockito `MockedStatic`（工程为 Mockito 3.1.0）致全模块 `compileTestJava` 基线失败；用仓外 init script 只跑本次定向测试类，并核 JUnit XML 0 failure／0 skipped。

## 证据边界（2026-12-14）

- 工单记录：前端 `feature-DFHIS-33587` `e5e89e84d`（定向 89/89 PASS + 生产构建）、后端 `feature-DFHIS-33587` `1a4c798d`（定向 3/3 PASS），云效评论 `25026484`／`25028663`，已交接开发测试。本评审未复跑。
- 未在发布环境做浏览器与落库实测；巩留现场精确发布线未核实，`RC_2.16.1_250514`、`release_2.15.3_250515`、SP20、SP21 四条活跃线均含同款 `keepPendingPinCi` 缺陷，合线要覆盖现场实际线。
- 现场 2,854 条存量不一致记录未清洗（工单未授权），如需清洗另走数据变更 SQL 门禁。
- 客户名含「医共体」但工作项 `Project=云HIS项目`，按 HIS 流程走，不进 `df-ygt-*`。
