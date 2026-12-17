---
name: dfhis-yiji-huajia-bufei-lie
description: 设计、修改或评审 DFHIS 医技划价门诊「补费」列、补费行状态文案（未执行/已执行）、「更多」下拉，或排查新增费用「执行人」默认值时使用。记录住院划价已有补费列（蓝字「补」+ 费用状态「未记账」）这一参照实现、门诊划价现有状态文案、MZ_yizhu 双执行人字段 zhixingrnm/ZHIXINGREN、补费标识 shuJuLy=55、新增费用执行人被默认成开单医生的前端根因与改点、DFHIS-32865 的已交付实现（hotfix-DFHIS-32865 / 26c12e5）、补费执行按钮必须按 dtoState 判保存态而非 yiZhuBh，以及需求截图红箭头落点与需求文字所指列不一致时的取证口径。注意区分近似名技能：补录费用新增行的默认开单人/开单科室走 dfhis-yiji-huajia-bulufei-moren，本技能只管「补费」列展示、补费行状态与补费执行/取消执行。触发词：补费列、补费行状态、未执行/已执行、补费执行、补费取消执行、更多下拉、执行人默认、ZHIXINGREN、zhiXingRen、未保存行可执行、dtoState、DFHIS-32865。
---

# 医技划价补费列与补费行状态

来源：DFHIS-32865（2026-10-27 截图解析、代码取证与交付；2026-10-28 依赖修复后补齐运行态证据）。本技能记录**需求侧现状口径、代码根因、改动落点与已交付实现**；实现已推送 `hotfix-DFHIS-32865`（提交 26c12e5）。页面级运行态已用真实组件 + 构造数据取证（云效评论 23882877），但真实病人写操作链路（补费执行/取消执行落库回核）仍未覆盖，测试 5 项手工验证待完成，不得当作已验收结论。2026-10-28 已按用户指示流转「开发测试」并转交杨国栋（负责人与唯一参与者已核验，客户端变更字段已回写 hotfix-DFHIS-32865/26c12e5）；本单若被打回，先核该三条已裁决口径与「测试 5 项」是否仍成立。

## 页面现状（2026-10-27 截图）

| 位置 | 现状 |
| --- | --- |
| 门诊划价 主表「状态」列 | 红字「部分收费已执」、绿字「已收费已执行」，**没有**「未执行/已执行」文案 |
| 门诊划价 收费项目列表 | 列：序号、类型、收费状态、开单医生、开单科室、收费项目、规格、执行科室、单价、金额、数量、数量单位、可退数量、频次、操作；**无补费列**；收费状态仅「已收费（绿/蓝）/未收费（红）」 |
| 住院划价 收费项目列表 | **已有「补费」列**，值为蓝字「补」；同表费用状态列为红字「未记账」——门诊补费列可照此实现 |
| 门诊费用补录 | 列结构与门诊划价收费项目列表一致，无补费列、无「状态」列 |

- 「更多」按钮落位：需求标注在**底部操作按钮栏最右端、紧接「材料计费」之后**，不是顶部查询工具栏。同栏的「手工报告▾」是既有下拉样式参照；只有文字标注，没有下拉展开项截图。

## 数据口径

- 补费行标识 `shuJuLy=55`，与给药方式费用 `shuJuLy=17` 不是一回事，不要混用。
- `MZ_yizhu` 同时存在 `zhixingrnm` 与 `ZHIXINGREN` 两个执行人字段（大小写不同、可分别取值），执行日期为 `zhixingrq`。DFHIS-32865 观测到 2026-10-23 新增的费用行两字段被自动写入「系统管理员」「DBA」而 `zhixingrq` 为空；10-18 的 `shuJuLy=55` 旧行两字段为 null。判断「执行人默认为空」类缺陷时两个字段都要查，只看一个会误判。

## 执行人默认值根因与改动落点（DFHIS-32865 代码取证，2026-10-27）

> 取证阶段结论；实现已完成并推送，见下方「已交付实现」。页面运行态仍未验收。

- 症状：门诊费用补录 / 门诊医技划价新增费用行的 `ZHIXINGREN/ZHIXINGRENXM` 默认等于开单医生，需求要求新增行为空。
- 根因在共用组件 `df-web-yijigl/src/components/base/menZhenFeiYongLr/js/luRuMethod.js`：`setShouFeiXmXxHandler`（约 4166-4167）与 `setShouFeiXmXx`（约 4293-4294）把 `zhiXingRenXm/zhiXingRen` 赋成 `kaiDanYsXm/kaiDanYs`。收费项目开立 `shouFeiXmKaiLi`、套餐开立 `taoCanKaiLi` 最终都汇入这两条新增费用路径。
- 同一组件里药品/卫材开立与 `addRow` 本来就把执行人置 `''`（约 2100-2101、2848-2849、3670-3671）；不要由单点现象推断整个组件都默认执行人，先定位具体分支。
- 置空范围必须按行类型收窄：本需求只对 `shuJuLy ∈ {25 费用补录, 55 医技费用录入}` 置空，手术 27、麻醉 28 及 `undefined` 保持原默认。`menZhenFeiYongLr` 被医技划价、检查划价、门诊费用补录三个门诊入口共用，无条件置空会误伤其他业务。
- **执行人 ≠ 开单人/开单科室**：DFHIS-32814 改的是 `kaiDanYs/kaiDanKs` 默认参数体系，与 `zhiXingRen` 无关。同一组件出现「默认值不对」类缺陷时先核对字段，避免沿用上一单的结论。
- 保存链路：前端 API → `df-mic-lc-menzhen` 的 `saveMenZhenYiJIFy` → MZ_YIZHU 落库；BFF 与微服务不重写执行人（前端传什么存什么）。取消执行清空执行人走 `MzYiZhuDslRepositoryImpl:975-976` set null。
- 空值口径：`MzYiZhuDslRepositoryImpl:2559` 用 `zhiXingRen.isNull().or(isEmpty())`，写 `''` 与 `null` 对下游等价，置空不必执着于 null。
- `zhiXingBz` 权威取值仅 `0=未执行 / 1=已执行`（`EnumUtil.ZhiXingBzEnum`），没有第三态；DTO 中 `shuJuLy`/`zhiXingBz` 为 `Integer`，比较前先 `Number()` 归一。
- `shuJuLyEnum.js` 权威值：25=费用补录、55=医技费用录入（补费）、27=手术、28=麻醉；另有 11/12/13 等门诊开立链路。判断一行是不是补费行时用枚举，不要只看 `shuJuLyId` 或入口名称。
- 列表数据：`getListYIZhuFyByYiZhuBh` → `DfProjections.bean(DO_MZ_YiZhu_Kl.class, mZYiZhu, yiFy)` 取整实体，行自带 `shuJuLy/zhiXingBz/yiZhuBh`；门诊费用录入加载行 `return {...item, ...}` 也保留原始字段。执行项目行 DTO `DTO_BFF_ZhiXingXm` 只有 `shuJuLyId`、缺 `shuJuLy`，补费列若依赖该 DTO 需在 BFF 本地 DTO 补字段（不属 df-his-api 契约变更）。
- 按钮落点：「材料计费」在动态锚点按钮列表 `df-PermitButtonList`（buttonList:1231）内，「更多」应作为其后的兄弟节点放在 footer 右侧容器；「手工报告▾」是现成的 df-dropdown 样式参照。选中行来自下方收费项目列表，`luRuMethod.js:5039` 的 `getChecked()` 可取勾选行。

## 已交付实现（2026-10-27，DFHIS-32865）

- 仓库/分支/提交：`df-web-yijigl` 的 `hotfix-DFHIS-32865`（基于 `origin/RC_2.16.1_250514`），提交 `26c12e5`，9 文件 +502/−5；未改后端、`df-his-api`、构建与锁文件。
- 执行人置空：新增 `resolveZhiXingRenDefault(row)` / `resolveZhiXingRenXmDefault(row)`，`Number(row.shuJuLy) === 25 || === 55` 返回 `''`，其余（27/28、`null`/未赋值）保持原默认。判定放在新增费用入口，不在 `menZhenFeiYongLr` 里无条件置空。
- 补费列开关：组件新增 `showBuFeiColumn`（默认 `false`），只有医技划价门诊 `mzHuaJiaMingXi4ZhiXingXm` 传 `true`；检查划价、门诊费用补录 UI 不变。列位置照住院划价的「类型」之后。
- 渲染口径：补费列在 `row.shuJuLy === 55` 时显示蓝字「补」（#4B89FF）；收费状态列追加「未执行」红 /「已执行」绿，按 `zhiXingBz` 判定，`NULL` 按未执行显示。
- 「更多」下拉：放在底部操作栏「材料计费」右侧；补费执行 / 取消执行按勾选行逐行判定，只提交 `shuJuLy === 55` 的目标行，非补费行静默忽略。
- 列表列配置在组件内 `currentColumnConfig`（约 826 起），不是 `columnsConfig.js`；新增列改这里。
- 本需求已裁决的口径：截图 04 红字「部分」箭头指「类型」列但需求三条诉求无对应条目 → **不实现，仅交付说明**；存量已落库、执行人被默认为开单医生的 25/55 行 → **不订正，仅新数据生效**；同时勾选补费行与非补费行 → **非补费行静默忽略**。重开本单时先核这三条是否被推翻。

### 复现坑：未保存行不能靠 yiZhuBh 判可执行

- **错误做法**：用 `row.yiZhuBh` 是否有值判断该行已保存、可执行补费。`addRow`（`luRuMethod.js:1965`）在新增未保存行时就会赋 `dtoState: New` 并预分配 `yiZhuBh: res.mz_yizhu` 序列号，导致刚加、尚未保存的 55 行也显示为可执行。
- **正确做法**：按 `dtoState` 判保存态（`dtoStateEnum.UnChange` 才是已保存），未保存行禁用「补费执行 / 取消执行」并给出悬浮提示「请先保存」。该缺陷是测试 worker 在实现复核中发现的（F1），复现脚本从 `enabled=true` 变 `false` 才算修复。
- 补费列插槽和「更多」菜单项都要加 `showBuFeiColumn` 守卫，否则其他共用 `menZhenFeiYongLr` 的入口会渲染出多余列/菜单项。
- 验证边界（2026-10-28 依赖修复后终版，推翻 10-27 的「未跑」结论）：`@df_scope/df-utils@0.8.47` 已从私服下架，本地取最新稳定版 0.8.56 `--no-save` 覆盖、还原 `yarn.lock`（完整修复链路见记忆 `df-web-yijigl-local-verify-stack`）后：`npm run test:unit` 10 个用例文件全过（含此前跑不了的 appEventLifecycle）、`npm run build` exit 0（回写的 `public/config.json` 已还原）、定向 ESLint 新增文件 0 错误。页面级运行态经 151 壳 devDebug 灰度挂载本地 dev server 取证：补费列渲染（蓝「补」+ 未执行红/已执行绿）、「更多」按钮四组合可用性、执行人置空（25/55 空、27/28 对照保持开单医生）。仍未覆盖：真实病人写操作与回库核验，测试需手工验证 5 项（新增执行人为空/补费列/补费执行后执行人=登录人/取消执行后清空/混合勾选仅影响补费行）。
- 数据侧只读核验（152）：`MZ_yizhu` 的 `shujuly/zhixingbz/yizhubh` 字段存在，`shuJuLy=55` 有存量数据，`zhiXingBz` 存在 `NULL`，前端按未执行兜底。

## 截图标注解读（错误做法 / 正确做法）

- **改哪张表**：01/04/05 的红框/箭头都落在**下方「收费项目列表」**（费用录入表），不是上方执行项目表；本次两个独立视觉解读交叉一致后才推翻了先按上方表改的方案。判断落点时同时确认「哪张表 + 哪一列」，不要只看列名。
- **错误**：把红箭头落点直接当成需求所指列。05 号图的「未执行」箭头画在收费项目列表「收费状态」单元格上，而需求文字说的是补费行「状态」列——两者不是同一列，按落点改就会改错列。
- **正确**：解析报告同时写明「标注落在哪一列」和「需求文字指哪一列」，不一致的单列为待确认项；没有成品样式截图时不要自定红/绿字、字号与位置，明确向需求方补图，或按同栏既有样式（如「手工报告▾」）实现并在交付说明里写明假设。

## 关联技能

- 补录费用默认开单人/开单科室（同组件 `menZhenFeiYongLr` 的默认值体系）：`dfhis-yiji-huajia-bulufei-moren`。
- 门诊划价状态列 `zhuangTaiMc`/`menZhenZtMc` 与执行后不刷新：`dfhis-yiji-jin-xian-xianshi`。
- 卫材数量三源口径：`dfhis-yiji-huajia-weicai-shuliang-sanyuan`。
