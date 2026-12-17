---
name: dfhis-outpatient-amount-consistency
description: "处理 DFHIS 门诊医生站顶部药品、检查治疗、合计、今日药费跨就诊累计，与处方或收费处金额不一致、退药/退费负数量行被当正数、分币尾差、草药多剂舍入问题时使用。注意：检查/诊疗项目开单价与保存后结算价不一致（费用控制重取价、调价记录 V_GY_SHOUFEITJJL、取证 SQL 列名）不在本技能维护，正本为 `dfhis-domain-feiyong-yibao` 的 `references/dfhis-feiyongkz-non-drug-reprice.md`（不是顶层独立技能，需经该母技能索引读取）。"
---

# DFHIS 门诊金额一致性

先固定收费处计算口径，再定位门诊医生站实际渲染页面与金额调用链；不可仅凭截图修改展示格式。

## 已验证口径

- 对草药多剂处方，费用明细中的单帖 `jieSuanJe` 必须逐笔乘 `chuFangTs`，每笔按分 `ROUND_HALF_UP` 后再汇总；不可先将单帖金额总和乘剂数再统一舍入。
- 西成药固定按 1 剂处理，但同样应对每笔有效费用按分舍入后汇总。
- 保留既有的删除、自备、外配医嘱过滤。金额计算优先使用费用明细实际结算金额字段，除非收费端当前代码明确采用其他字段。

## 退药/退费行：数量为负、结算金额却存正（2026-11-18 实证）

**现象**：担保病人退药后，门诊医生站把数量 -1 的退药行显示成 +34.83，与 +1 行并列，总价 133.81；同一批费用在收费结算里该行是 -34.83、合计 90.83，差额恰为 2×34.83。

**数据口径**：后端退药/退费造费用时（`ChuFangYiZhuServiceImpl.initTuiYaoYzFy`、`FaTuiYaoAppServiceImpl.newYiZhuFeiYong/List`）只把 `shuliang` 取负，`jiesuanje/danjia/jinjiaje/pifaje/...` 原样复制为正。收费端展示与合计按 `danjia × shuliang`（草药再 × 贴数）重算，所以收费侧天然正确；医生站直接对存储的 `jiesuanje` 求和，退药就被当正数多计一次。

**正确做法**：在展示层做纯函数归一，仅当 `jiesuanje > 0 && shuliang < 0` 时返回 `-jiesuanje`，其余（已存负数、正数、缺失、非法值）原样返回。四处必须用同一函数，避免同屏两套口径：

1. `src/pages/menZhenBl/utils/menZhenYaoPinJinE.js` 的逐笔汇总（顶部药品金额）；
2. `components/cmpXiChengCfNewTemp/cmpXiChengCfNewTemp.vue` 加载时的行金额 reduce；
3. `components/cmpXiChengCfNewTemp/cmpXiChengCfNewDxTableMixins.js` 的 `jieSuanJeSum`（处方总价 / `calculateSelectedRow` 的 `totalValue`）；
4. `mixins/menZhenInit.js` 的检查治疗与合计（`sumBy(..., 归一函数)`）。

**不要**改后端存储符号或做数据迁移：存储金额被医保、发票、报表消费，历史行也改不到；归一在展示层可立即覆盖历史数据，且退药行加载后是 UnChange/不可编辑，保存报文不受影响。原有逐笔按分 `ROUND_HALF_UP`、草药贴数、删除/自备/外配过滤全部保留，不要为修符号改成全局 `danjia × shuliang` 重算。

**分次草药退费还必须按每条费用自己的贴数计算**（2026-11-18 DFHIS-32406 补修）：退 1 再退 6 后，负记录已经 `chuFangTs=1`，患者头若仍按原处方 7 贴汇总会再次放大。`menZhenYaoPinJinE` 逐笔取 `fee.chuFangTs`（空值才回退处方贴数），并配合上面的符号归一；不能只过滤当前表格负行就宣布患者头金额修好。回归同时覆盖退 1 后净额、退 1+6 后净额 0，以及负金额存正/存负两种历史形态。

**保存基线也要同口径过滤负行**（2026-11-18 DFHIS-32406 最终闭环）：只在表格绑定/展示层过滤负退药行还不够。`bindYpCyDataSource` 的 `originalCyData`（保存基线）若仍含负行，保存时会把负行当成“已删除”写回，并让单帖金额再次按负数量累加。正确做法是绑定表格与保存基线使用同一 `数量>0` 过滤；不要改父组件共享的 `originalChuFangData`，只在子组件自己的基线副本上过滤。回归需真实打开历史处方读 `originalCyData`/`tableData` 的负数行数与合计，不能只看页面渲染。

**组件归属**：合并开方模式（`chuFangKlMs=2`）的西成药真身是 `cmpChuFangNew -> cmpXiChengCfNewTemp/cmpXiChengCfNewTemp.vue`；外层 `components/cmpXiChengCfNew.vue` 已废弃，改错文件会“改了没效果”。

**验收**：行金额 -34.83、药品净额 64.15、检查 26.68、合计 90.83 与收费一致；单测用截图数字复算。运行态按 `dfhis-menzhenysz-frontend-map` 的 151 配方挂本地包（devDebug 填子应用地址，dev server 端口被占用会自动顺延，按实际端口填），打开真实就诊后调页面方法读费用明细复算；不点保存/收费/退药，也不为凑样本造临床数据。

## 定位与交付检查

1. 对 UI 页面以路由、组件导入及金额事件/状态链路确认真实仓库；截图中的系统名称不能作为仓库归属证据。
2. 收费端若以 `round(费用单价 × 数量 × 剂数, 2).sum()` 计算，前端汇总顺序必须等价；使用十进制库，避免浮点累积误差。
3. 回归测试至少覆盖：多剂草药的逐笔舍入尾差、分厘西成药、删除/自备/外配过滤，以及空费用兼容。
4. 前端构建和静态 UI 门禁不取代运行时业务验收。若没有安全测试患者/处方，明确记录 UI 验收阻断，不创建、收费、发药或修改临床数据来制造测试样本。

来源：DFHIS-32181（2026-08-26）。附件中的 15 味、2 剂草药单帖金额合计 43.7877；先汇总后乘剂数显示 87.58，而逐笔先舍入后汇总为处方/收费一致的 87.61。

退药正负号口径来源：2026-11-18 15.3 线（`origin/release_2.15.3_250515`）门诊医生站退药金额缺陷（担保病人，数量 -1 行被显示为 +34.83、收费侧 -34.83、合计差 69.66）。该线 `menZhenYaoPinJinE.js`、`cmpXiChengCfNewTemp.vue`、`cmpXiChengCfNewDxTableMixins.js`、`menZhenInit.js` 的金额写法与 RC 线一致，回移植时按函数名而非行号定位。

草药主记录与明细贴数不一致（`MZ_FEIYONG1` 仍为旧贴数、`MZ_FEIYONG2` 已是新贴数，退费/退药失败）见 `dfhis-herbal-prescription-dose-consistency`。

住院侧病区护士站日费用清单汇总（分组键含自付比例拆残行、feiYongQdOpt 回填双算、小计≠合计）见 `dfhis-daily-fee-statement`（2026-10-30 起为正本，原 `dfhis-ri-feiyong-qd-summary` 已并入）。

## 门诊患者头“今日药费”跨就诊累计（DFHIS-33291，2026-11-23）

- **取数口径**：用服务器自然日的就诊日期，而非客户端时钟；先以 `getJiuZhenXxByConditions` 按 `bingRenIds`、当日 `jiuZhenRqStartTime/EndTime` 查同一患者全部就诊，再以 `pageChuFangByConditions` 按 `jiuZhenId` 逐就诊取处方。不得传当前医生、科室或结算状态过滤；共享 `df-his-api` 的 `MzChuFangReq` 已有这些字段，不需要新增契约。不得用 `moment(systemDate)` 隐式兜底服务器日期：`moment(undefined)` 会取客户端当前时间，`moment(null)` 与 `moment('')` 为无效日期；必须在构造查询前显式拒绝 `undefined/null/''` 及其他非法日期，让上游失败显示 `--`，不能误算成客户端“今日”的 0 元。
- **金额口径**：处方类型 1/2 走西成药，3 走草药，其他类型不计；把分页返回的 `dtoMzYiZhuList` 适配为 `dtoMzYiZhuKlList` 后复用 `getMenZhenYaoPinJinE`，继续逐笔按分舍入、费用自身贴数、退费负数归一、删除/作废/自备/外配过滤。查询失败或 `totalRows > 当前list长度` 时显示 `--`，不能把截断或失败显示成 0 元。
- **配置缺口**：`df-web-main` 的 `patient-info.vue` 遇到已有 `_MZ_BINGREN_TITLE` 自定义 JSON 时会完全采用它，只改默认 `patient-config.js` 不会显示新字段。必须只补缺失的 `jinRiYaoFei` 并保留用户已有项/显隐设置；急诊 `jiZhenBz=1` 与药品、检查、合计一起隐藏今日药费。
- **配置编辑器真身**：`/apps/80/xiTongPz` 的门诊病人抬头字段树属于 `df-web-biaodangl/src/pages/jiChuGn/xiTongPz/children/bingRenTitleSettings.vue` 与 `data/defaultSettings.js`。新增可配置字段必须同时修改主壳和该仓；旧自定义 JSON 在编辑器读取时也要补缺失字段，不能只改主壳。复审遗漏此仓会让“今日药费”无法配置；证据为 DFHIS-33291 配置 UI `e2e/runtime-config/result.json`。
- **更新缺口**：主壳 `UPDATE_PATIENT_INFO` 整体替换 `menZhenInTime`，今日药费不能发裸字段覆盖药品、检查、合计；门诊侧需先合并再发。打开患者、保存成功、删除成功刷新，并用请求代际避免旧响应覆盖新患者。
- **UI 证据**：断言要用 `:visible`，不能只用 DOM count；整行患者头可能把目标字段裁在右侧，需直接截 `.df-patient-info-item-wrapper[title="今日药费: 50"]` 字段容器。真实壳 + 本地主壳/门诊 dist + 浏览器侧只读接口构造可证明查询与展示链，不等于现场真实多就诊数据或部署后验收。

## 检查/诊疗项目金额 ≠ 标准价：保存前费用控制重取价（DFHIS-33322）

> 本节内容已并入正本 [`dfhis-domain-feiyong-yibao` 的 `dfhis-feiyongkz-non-drug-reprice`](../../../dfhis-domain-feiyong-yibao/references/dfhis-feiyongkz-non-drug-reprice.md)（2026-11-26 已交付 `hotfix-DFHIS-33322` 并补全 SP20 仓归属、`resolveTiaoJiaDanJia` 区间修复与取证 SQL 列名规则；2026-11-27 技能库整理去重）。此处仅保留指针，不再维护旧版未定稿正文。
> 2026-12-08 技能库整理更正：原指针 `../dfhis-feiyongkz-non-drug-reprice/SKILL.md` 解析到本母技能（`dfhis-domain-menzhen`）下不存在的路径；正本实际归属另一母技能 `dfhis-domain-feiyong-yibao` 且为 `.md` 形式，须经该母技能索引读取。
