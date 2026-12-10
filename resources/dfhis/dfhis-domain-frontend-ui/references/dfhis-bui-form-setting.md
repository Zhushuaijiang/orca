---
name: dfhis-bui-form-setting
description: DFHIS 前端"加展示字段+默认隐藏+用户自配置"交付模式与 BUI 表单设置/表格列设置机制。用于表单设置（form-setting、peiZhiXx、getPeiZhi/savePzXx）、表格列显示设置持久化（df-x-table key-name、df-dx-table grid-view-name）、新增列遇已有/旧布局错序或不可见、visibleIndex、BUI parseColumnsPure/applyColumnConfigPure、新增字段默认隐藏、DTO 加字段后列表接口该字段恒为空、QueryDSL 投影漏字段、BFF 透传未生效、字典驱动显示值（gy_daima/gy_daimalb、getByDaiMaLb）等需求或排障。来源 DFHIS-32096 / DFHIS-32549（2026-09）、2026-11-03 门诊医技划价收费时间独立测试。
---

# DFHIS 加字段默认隐藏与自配置展示

需求模式：实体加展示字段，界面默认隐藏，用户可在"表单设置/列设置"里自行开启。已出现两次（DFHIS-32096 儿童医院加字段+表单配置、DFHIS-32549 MDT 会诊紧急程度/会诊方式），机制先对齐再动手。

## BUI 表单设置组件（df-web-bui form-setting）

- 组件：`web/base/df-web-bui/src/packages/components/form-setting/`；读写走 `getPeiZhi`/`savePzXx`，固定 `fenZuId: '表单界面配置'`、`yingYongId: '00'`；业务间隔离靠 `peiZhiConfig` 传入的独立 peiZhiId，不要共用。
- 存储：`peiZhiNr` = `JSON.stringify(params)`；保存与回显按 `prop` 并集合并（`unionWith(..., (a,b) => a.prop === b.prop)`），用户配置覆盖同 prop 默认项。
- 新增/更新由 `zhuJianId` 是否已存在判定 dtoState（New/Update）；"恢复默认"= 存空数组再与默认项合并，不是删除配置记录。

## 表格列显示设置持久化

- df-x-table（ysz 类页面）：`key-name`（如 `key-name="puTongHuiZhenTable"`）是列设置持久化键。
- df-dx-table（hsz 类页面）：用 `grid-view-name`（如 `putongHuiZhenCloumn`）。
- 新列要默认隐藏时必须在列设置机制里给默认值，只改 columns 数组挡不住用户侧已存的列设置。

### 新增列与既有布局的顺序（2026-11-03 独立测试复现并返工）

- **场景**：门诊医技划价的执行项目表、同页“按项目”表新增“收费时间”，要求紧随已有“收费人”，用户可能保存过旧列布局。本机配置和应用/系统配置走 BUI 不同分支：`df-web-bui/src/packages/components/dx-table/src/gridViewColumnsLayout.js` 的 `parseColumnsPure` 对本机直接应用配置，对服务端配置先 `checkDiffColumn` 再 `applyColumnConfigPure`；本机配置优先，服务端选择应用→系统→全局。业务页若又通过 `customizeColumns` 合并自己的列配置，也要核对该回调是否接到**每一张**目标表。
- **错误做法**：只检查业务 `columns` 数组中相邻两列，或只运行页面自身的 `customizeColumns` 单元测试，就认定旧布局下可见顺序正确。独立测试把“收费人”旧位置设为 `visibleIndex=0`、下一列设为 `1`，发现新列在本机布局下没有 `visibleIndex`，应用/系统布局下落到 `2`；三种情况都没有紧随收费人。另一张“按项目”表当时未接业务列兼容回调。
- **正确做法**：逐个核对目标 `grid-view-name`、业务回调接线和实际最终列数组；旧布局缺新字段时，在最终渲染列中给新列有效位置并顺延后续可见列，保留原有列相对顺序、模板与显式隐藏配置，不改写用户已存布局；无布局与已包含新字段的布局也要保持原行为。回归必须调用真实 BUI `parseColumnsPure`/`applyColumnConfigPure`，分别覆盖本机、应用、系统优先级及业务层二次合并，断言最终 `visibleIndex`、可见性与两张表接线。仅模板编译或业务回调的孤立测试不足以证明最终顺序。来源：2026-11-03 Orca implementation 与独立 testing 回执；实施方二轮修复已为两张表接入共用回调。独立 testing 最终回执确认真实 BUI 本机/应用/系统旧布局与业务回调接线通过，152 门户灰度加载后的双入口真实页面截图均显示“收费时间”紧随“收费人”；线上 BFF 尚未部署，真实已收费时间值与未收费空值仍须部署后复测，不能把列位置验收等同于数据验收。

## 后端贯通（DTO 加字段不会全自动）

- 保存链 ConverterUtil 按名映射，自动贯通。
- QueryDSL 列表投影是**手工逐字段**构造（会诊实例 `HuiZhenDanDslRepositoryImpl`，域内细节见 `dfhis-consultation-orders`）——漏加则列表接口该字段恒 null，前端展示必打回。
- BFF 直接透传共享 DTO（如 df-bff-lingchuanggy），需随新 SNAPSHOT 重建发布，否则运行时仍用旧 DTO。
- 契约红线：共享 DTO/Feign 只改权威 `df-his-api`，业务仓本地副本不动，见 `yunxiao-requirement-archiver` 代码红线。

## 字典驱动显示值

- 字典两张表：类别 `gy_daimalb` + 明细 `gy_daima`（dMId 主键、daiMaId/daiMaLb/daiMaMc、使用范围标志），schema 在 `df_zhushuju`；前端经 `getByDaiMaLb('<类别id>')` 取（df-mic-jichufw JiChuZdController）。
- 字典种子 INSERT 先例：DFHIS-32099（带 tenantid、确定性 dmid、幂等守卫）；加列 DDL 先例：DFHIS-32020（各服务 `src/main/docs/sql/` 下，schema 按现场、生产 Oracle 时按注释改写）。

## 职工选择器必填

来源：DFHIS-32594 预入院登记责任护士。`df-ui` 表单设置的 `required` 用默认必填规则，空对象 `{ZHIGONGID:'',ZHIGONGXM:''}` 会被当成已填。页面若要让表单设置必填生效，保存前按对象值是否都为空拦截；隐藏字段和条件必填不成立时不拦截。不要只靠星号。

## 关联

- `dfhis-consultation-orders`：会诊域口径与本模式的会诊实例。
- `dfhis-frontend-table-column-filter`：列头**筛选**（filter-change/服务端过滤），与列**显示设置**是两回事。
- `dfhis-frontend-unit-test-guide`：门诊医技划价 `test:unit` 注册约束和收费时间跨时区测试见「例外仓：df-web-yijigl」。
- `dfhis-dongtaicx-dropdown`：df-web-bui 组件经 `window.DFBuiUtils` 运行时共享、独立发版即多站生效的机制。


## 表单设置重复插槽与懒布局编译（2026-10-26）

DFHIS-32624：df-ui 的 form/src/form.vue 在页面与设置抽屉重复渲染默认 slot，row/col 读取 $slots.default；df-utils compiler/layout-slots.cjs 把布局转 scopedSlots 后，Vue2 的 _normalized 缓存使第二实例未建立普通插槽代理。真实 Vue2.6/2.7 反例和199真实页面资产替换对照均证实：旧版抽屉首次/重开0字段，候选15.3构建15/15字段。候选方案在编译器沿parent识别df-form/df-common-form（含PascalCase）并排除其中布局；data-df-eager-slots仅作用于当前布局节点。用户本地更新后仍失败的具体执行链当次尚未取得，不能将候选通过写成用户现场已修复。

- 用户明确“本地调试仍失败”，先取本地项目、实际依赖别名、插件入口和最终render；另一环境config.json或线上资产只证明那个环境，不能用来否定用户的本地反馈。
- 门诊性能包依赖是 @df_scope/df-utils-performance 的 npm alias，更新原包名称不自动证明该alias已更新。发布时核对现有dist-tag和消费者精确版本，发布回读分别检查dist-tag ls、packument/@latest解析以及实际下载tarball，三者不一致须如实记录，不能只凭发布命令成功判断默认更新可用。
- Vue compileToFunctions 的模板缓存忽略modules，优化开/关同模板可能复用前一份结果。对照测试用compile后new Function执行实际render/staticRenderFns；且必须补真实Form/Drawer和完整消费端构建页面验证，不能仅靠布局模拟组件。

- 本次用户8022实际进程复核：package.json写perf8时，node_modules的performance别名仍perf6，普通df-utils才升级；后续两份实际安装perf7并重启后，使用同一8022与同一路由验证首次/重开15字段、点击标签属性回显成功。必须同时核对package.json、yarn.lock对应别名条目、require.resolve及已安装package.json，禁止将普通包版本冒充别名版本。用户随后确认双依赖同步升级可用，正式三线按该已验证组合统一perf8；这不代表已证明原名升级是修复必要条件。
- dev server的public/config.json可能保留上次生产构建日期和分支，不能据此判断当前serve源代码或插件版本。以实际监听端口进程cwd、安装包、编译输出与浏览器资源为证据。


## 嵌套弹窗内属性面板外飘、透明（DFHIS-32624，2026-10-26）

第二处已复现偏差：快速建档Dialog居中transform令内部Drawer的fixed定位以Dialog为包含块，但Form属性面板通过v-append-to-body移至body并按视口fixed，导致左右两栏坐标系不同，面板透明叠在病人列表上。真实1600宽窗口：抽屉right1300、面板right1600，panelInDrawer=false。

最终改df-ui form/src/form.vue：保留Drawer原挂载（保留调用页面祖先CSS），移除属性面板v-append-to-body及独立zIndex同步，用同一抽屉内部flex两栏，预览flex1/min-width0/overflow:auto，属性栏18%/min-width240/白底/overflow:auto。不要仅把整张Drawer append-to-body：实测会让门诊首页依赖.jiBenXxForm祖先的样式丢失、字段变成竖排，虽DOM计数通过仍是视觉回归。旧方案perf5为中间版本，最终perf6。

同时df-row/df-col优先调用$scopedSlots.default，缺失时回退$slots.default，兼容重复使用的已编译懒插槽。真实Vue2.6/2.7正常slot和同VNode二次渲染回归通过；仅编译器排除表单不能覆盖已有旧编译产物。

回归看真实截图与几何、普通首页15字段及原排版、快速建档两栏边界、标签属性回显、关闭重开/外层关闭无遗留；属性栏较长时保留内部滚动。截图mask仅罩当前抽屉输入，不mask背景整张data-row，否则遮挡层会覆盖前景证据。该站df-ui由df-web-main共享源码入口提供，需升级主壳的df-ui并重建；只更新门诊df-utils不会更新面板布局。
