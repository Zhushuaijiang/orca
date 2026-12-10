---
name: dfhis-domain-frontend-ui
description: 东昉 HIS 前端专项（dfhis-menzhenysz-frontend-map 门诊前端全图、DevExtreme 右键裁切/DateBox 空值/keep-alive 灰块/渲染回调安全/dx-table 焦点操作）、df-ui 组件复用、金额精度、列头筛选、滚动边界、异步加载、表格行批量刷新失效、BUI 表单配置、日期约束、菜单 iframeview 空白、富文本 qiankun 沙箱、跨应用患者上下文、患者横幅合并、扫码选人及锚点插件（maodian）的业务口径与排障索引。
---

# DFHIS 前端框架、DevExtreme 与微前端交互领域知识库

本技能为 P2 领域母技能，按渐进式披露原则收编了原 **20** 个 `frontend-ui` 相关专项技能（原全文与脚本均无损保留在 `references/` 下）。

## 使用方式

1. 先在下表按业务主题/症状定位具体专题文件，只读取命中的 1–2 个 `references/` 文档，避免把无关案例灌入上下文。
2. 涉及参数切换、数据库/Redis 缓存、单测、E2E 或发布门禁时，联动顶层底座技能 `dfhis-company-environment`、`his-workflow-harness`、`dfhis-data-change-sql`、`dfhis-reopen-lessons`。

## 收编专题索引

| 原技能名 / 专题 | 适用场景与触发口径 | 详细文档 |
| --- | --- | --- |
| `dfhis-bui-form-setting` | DFHIS 前端"加展示字段+默认隐藏+用户自配置"交付模式与 BUI 表单设置/表格列设置机制。用于表单设置（form-setting、peiZhiXx、getPeiZhi/savePzXx）、表格列显示设置持久化（df-x-table key-name、d... | [dfhis-bui-form-setting](references/dfhis-bui-form-setting.md) |
| `dfhis-cross-app-patient-context` | DFHIS 微前端跨子应用带患者打开页面的链路口径。用于入院准备中心(ruyuanzbzx)/护士站等非医生站工作站要打开医生站患者级页面（检验检查报告 /JianYanAndJianChaBg、病历文书等）、loadChildApp 弹窗子应用缺 activ... | [dfhis-cross-app-patient-context](references/dfhis-cross-app-patient-context.md) |
| `dfhis-datetime-picker-constraint` | DFHIS 前端 df-date-picker（df-ui 的 Element 分支，type=datetime）做时间约束的正确做法与 selectableRange 陷阱。用于「某时间不能早于/不能晚于另一时间」「限制可选日期或时刻」「诊断时间不晚于报告时... | [dfhis-datetime-picker-constraint](references/dfhis-datetime-picker-constraint.md) |
| `dfhis-devextreme-context-menu-clip` | 诊断或修复 DevExtreme（df-dx-table / dxDataGrid）右键菜单项过多时内容显示不全、被窗口底部裁切、没有滚动条的问题。触发词：右键菜单显示不全、右键菜单没有滚动条、菜单项看不到点不到、弹层被裁切、菜单超出窗口、dx-context... | [dfhis-devextreme-context-menu-clip](references/dfhis-devextreme-context-menu-clip.md) |
| `dfhis-devextreme-datebox-empty-value` | 诊断/修改 DFHIS 前端（df-web-*、qiankun 壳 df-web-main 全局注册 DevExtreme 22.1.8 / devextreme-vue 22.2.3）中 DxDateBox "控件为空时点选日历选不上/不回填" 类问题时使用... | [dfhis-devextreme-datebox-empty-value](references/dfhis-devextreme-datebox-empty-value.md) |
| `dfhis-devextreme-keepalive-mosaic` | 诊断或修改 DFHIS/HIS 切换菜单、keep-alive 回来后 DevExtreme 表格正文变成灰块/马赛克/白块，表头仍正常。也覆盖服务端分页表或短维护列表被加成 virtual 后、数据行下方出现骨架灰条。覆盖病区护士站病人列表、df-dx-ta... | [dfhis-devextreme-keepalive-mosaic](references/dfhis-devextreme-keepalive-mosaic.md) |
| `dfhis-devextreme-render-callback-safety` | 诊断、修改或审计 DFHIS/HIS DevExtreme 渲染回调异常导致的跨表布局故障，或复盘根因未证实、多轮返工。触发词：医保结算后表头丢失、医保后跨表故障、跨表串坏、新患者列宽均分、固定操作列错位、customizeText、toDecimalScal... | [dfhis-devextreme-render-callback-safety](references/dfhis-devextreme-render-callback-safety/SKILL.md) |
| `dfhis-df-ui-component-reuse` | DFHIS 前端（df-web-*、Vue 2.x）新建/改造页面与表单时优先复用现有组件库的纪律。默认交互控件一律用 `@df_scope/df-ui`（df-button/df-select/df-input/df-checkbox/df-switch/d... | [dfhis-df-ui-component-reuse](references/dfhis-df-ui-component-reuse.md) |
| `dfhis-dx-table-focused-operation` | 诊断或修改 DFHIS df-dx-table/DevExtreme 表格焦点问题：键盘上下键只移动高亮而右侧详情不联动、选中行操作按钮被遮罩，或手术费用新增行后收费项目真实输入框未获焦点。触发词：focused-row-changed、焦点行键盘导航、新增行... | [dfhis-dx-table-focused-operation](references/dfhis-dx-table-focused-operation.md) |
| `dfhis-frontend-amount-precision` | DFHIS 前端（df-web-*）金额显示小数位口径与 Number.prototype.toDecimalScalePlaces 陷阱。当需求要求金额固定保留 1 位/2 位小数、页面金额出现 4~7 位小数或位数随医院变化、日均费用/单价/合计显示异常，... | [dfhis-frontend-amount-precision](references/dfhis-frontend-amount-precision.md) |
| `dfhis-frontend-async-loading` | 诊断、修改或评审 DFHIS/HIS Vue 页面中全屏 loading、保存中遮罩与异步交互弹窗（open/confirm/cancel Promise）互相覆盖、页面一直转圈、弹窗不可操作、取消后不收敛或重复提交时使用；也用于列表-明细联动、连续点击/快速... | [dfhis-frontend-async-loading](references/dfhis-frontend-async-loading/SKILL.md) |
| `dfhis-frontend-scroll-boundaries` | 诊断、修改或评审 DFHIS/HIS Vue、qiankun、keep-alive 页面中的嵌套滚动边界、scrollIntoView 祖先联动、鼠标无法回顶、点击锚点才恢复、全局容器选择器串页、表格/列表底部末行或底部分页栏与横向滚动条被裁切（flex 高度... | [dfhis-frontend-scroll-boundaries](references/dfhis-frontend-scroll-boundaries/SKILL.md) |
| `dfhis-frontend-table-column-filter` | DFHIS 前端（df-web-*、df-ui/element fork）表格"列头筛选/按列筛选数据"类需求的落地口径。当需求要求表格列筛选、列头漏斗过滤、按列过滤服务端分页数据、df-x-table/df-table-column filters/filt... | [dfhis-frontend-table-column-filter](references/dfhis-frontend-table-column-filter.md) |
| `dfhis-grid-row-watch-batch-stale-ui` | 诊断 DFHIS/HIS Vue 列表“数据已更新但界面不刷新、必须 F5 整页刷新才正常”的缺陷，尤其是提交医嘱/保存/执行后状态列仍显示旧值、全量重建数据源后表格停在上一次渲染。覆盖 DFHIS-32624 性能底座 @df_scope/df-utils ... | [dfhis-grid-row-watch-batch-stale-ui](references/dfhis-grid-row-watch-batch-stale-ui.md) |
| `dfhis-maodian-anchor-plugin` | 开发或排障 DFHIS 锚点/第三方插件宿主机制时使用。覆盖锚点出入参契约字典（Nextcloud「A1-锚点出入参规则说明.md」~230 锚点，定位与字段/书写陷阱）、gy_maodian 锚点登记三件套（MaoDianEnum 枚举+SQL+宿主接入）、... | [dfhis-maodian-anchor-plugin](references/dfhis-maodian-anchor-plugin.md) |
| `dfhis-menu-iframeview-blank` | DFHIS 菜单挂接打开空白（/main/iframeView）的定界与修复口径。用于"菜单配置了但点开空白/白页"、病人右侧打开正常但菜单打开不行、菜单对接三方接口 URL（LIS/PACS 厂商 web 程序，iframe 调用参数 OutCallType... | [dfhis-menu-iframeview-blank](references/dfhis-menu-iframeview-blank.md) |
| `dfhis-menzhenysz-frontend-map` | DFHIS 门诊医生站前端仓（df-web-menzhenysz）代码地图与陷阱。用于门诊医生站需求/卡顿/性能/加载慢、模板数据绑定 getShuJuBdSjs 缺键 eq(null) 报错/诊间挂号跳接诊、诊间挂号弹窗 E2E 自动化障碍、门诊手术申请 O... | [dfhis-menzhenysz-frontend-map](references/dfhis-menzhenysz-frontend-map/SKILL.md) |
| `dfhis-patient-header-zy-merge` | 诊断 DFHIS 患者导航栏（患者头）住院字段空白、某入口打开患者后住院医生等字段不显示时使用。覆盖行快照空值覆盖接口权威值的根因链、mergeZyBingRenXx 合并口径、参数【床位排显示主治医生或住院医生】按应用隔离、组件库 _ZY_BINGREN_T... | [dfhis-patient-header-zy-merge](references/dfhis-patient-header-zy-merge.md) |
| `dfhis-richedit-qiankun-sandbox` | 诊断/修改 DFHIS 门诊病历/病历文书编辑器区域空白（仅剩"病历"标题、右侧模板列表正常、编辑器不创建）类问题时使用。根因口径：qiankun speedy 沙箱把动态加载的 df.richedit.min.js 包顶层 var Df 困成 eval 函数... | [dfhis-richedit-qiankun-sandbox](references/dfhis-richedit-qiankun-sandbox.md) |
| `dfhis-scan-patient-select` | 诊断 DFHIS 扫码/读卡连续输入串患者（划价扫码识别到上一患者、条码拼在姓名后）类缺陷时使用。覆盖"上一姓名+条码"只按条码查询、扫码安全回车模式、选中后 blur 陷阱、df-ui 版本依赖。来源 DFHIS-32562（2026-09-23 南阳南石住... | [dfhis-scan-patient-select](references/dfhis-scan-patient-select.md) |
