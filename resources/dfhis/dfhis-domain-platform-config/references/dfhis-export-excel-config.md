---
name: dfhis-export-excel-config
description: DFHIS 配置表驱动的动态 SQL Excel 导出机制（gy_exportexcelwh + DongTaiCxService.queryBySql）与"导出口径和列表页分叉"缺陷模式。用于列表导出不完整/导出行数比列表少/导出为空只有表头/导出列不可控/导出要跟随列表筛选条件/新增导出列或导出标识/zhixingsql 排障。触发词：导出、exportExcel、biaoShi、biaoshi、gy_exportexcelwh、zhixingsql、queryBySql、导出不完整、导出空表、表头0行、导出口径、列控制、列设置、导出配置弹窗、导出跟随列设置、df-export-btn、DfExportBtn、职工管理导出、exportZhiGongGl。来源 DFHIS-32809（2026-10-20，海宁皮城康复医院职工管理导出 102→62；2026-11-05 追加导出空表回填缺陷与 A 方案列控制）。
---

# HIS 配置表驱动导出机制与导出口径分叉缺陷

来源：DFHIS-32809 海宁皮城"职工管理导出数据不完整"（列表 102 条、导出仅 62 条），一次交付双仓修复。

## 链路口径

- **前端**：各列表页导出函数（如 `df-web-zhushujugl` `zhiGongGl.vue` `exportZhiGongGl()`）拼 `etype = 'biaoShi=' + <标识>`（quanBu/zhiYeYs/yiBaoHs…），POST `/gy-jichufw/export/exportExcel?<etype>`，`responseType: 'blob'`。**同名 `exportExcel` 在多个 api 文件有副本**（`apis/yongHuGlQX/zhiGongGl.js` 副本不带 data body，`apis/jichushuju/jiBingWh.js` 副本带）——页面实际 import 哪份以页面 import 语句为准（zhiGongGl.vue 用的是 jiBingWh.js 那份），别按同目录文件名推断。
- **后端**：`ExportController` `/export/exportExcel`（biaoShi + fuLeiXmId + paramMap body）→ `ExportExcelWhServiceImpl`（df-mic-jichufw/mic-gy-jichufw）按 biaoShi 读配置 `df_zhushuju.gy_exportexcelwh` → `DongTaiCxServiceImpl.queryBySql` 把 `zhixingsql` 里 `{key}` 占位符替换为 paramMap 值 → `jdbcTemplate.queryForList(sql)` → 按模板列输出 `ExcelUtil.downLoadExcel(response, fileName, columnList, dataList, ifXuHao)`（静态方法、SXSSFWorkbook，单测可直接配 MockHttpServletResponse 解析回读）。
- **配置表**：`df_zhushuju.gy_exportexcelwh`，列 `biaoshi/filename/columns/ifhavexuhao/zhixingsql/tenantid`（列名是 `filename` 不是 `file_name`；quanBu 这类全局标识是 tenantid=0 单行）。列头是 `columns` 里的竖线分隔中文名；SQL 里中文列别名要带双引号。
- **列表页对照链**：Vue + GraphQL（如 `getZhiGongByPage`）→ BFF DataFetcher（orderBys 按竖线 split、onlyRenShiKs/suoDingBz 空串跳过否则 Integer）→ Feign → Service.getPage → QueryDSL `findPage`（含 `createDataScopeExpression` 数据权限）。

## 缺陷模式：配置 SQL 硬过滤 + 前端不传查询条件 → 导出比列表少

- 根因（DFHIS-32809 实证）：`zhixingsql` 硬编码 `... is not null` 过滤（科室/科室名/工号/姓名/身份证号非空 + `zhigonglb in ('1','2')`），比 findPage 严；且前端导出不带任何当前查询条件（queryParam 里的 queryString/zglbs/zgxzs/key 等全没传），两套口径必然分叉。
- 错误做法：只改配置 SQL 补过滤（仍是两套口径，下次再分叉）；或前端拉全量数据自己生成 Excel（丢数据权限、重复实现列映射）。
- 正确做法（DFHIS-32809 已交付模式）：新增**专用导出端点**（`POST /export/exportZhiGongGl?biaoShi=` + body paramMap），后端复用列表同源查询——Repository 抽 `buildZhiGongDaQuery(param)` 供 findPage/findList 共用（javadoc 注明"列表页与导出共用同一构建逻辑，避免两侧过滤口径再次分叉"），先查 ID 再按模板列需求分批查详情（500/批、`?` 占位符参数化 in 查询，杜绝拼接 SQL）；前端仅 quanBu 标准路径改调新端点并传 `{...queryParam}`。
- **兼容回退**：biaoShi 非标准标识、或租户已定制模板列（columns ≠ 标准 11 列）时，自动回退原配置 SQL 路径——zhiYeYs/yiBaoHs 与租户定制导出零回归；paramMap 为空 = 默认口径，等价原行为。数据补丁需求随之消失（标准路径不再读 zhixingsql）。

## 缺陷模式：两段式同源导出回填键静默丢行（表头齐全、0 数据行）

2026-11-05 DFHIS-32809 152 实证：列表 `zhiGongGl/getPage` total=518，导出 `exportZhiGongGl?quanBu` 返回 200、3737B、解包只有表头。

- 现象与"新端点没部署/404 写进 xlsx"完全同形，**先判部署、再判回填映射**。用 `pg_stat_user_tables` 前后增量区分（见记忆 `his-152-server-side-blackbox-forensics`）：第一阶段（`gy_zhongks` idx_scan +520）与第二阶段（`gy_zizhigl` 全扫 +2）都有增量 → 两段 SQL 都执行了，断点在"取到行之后"；若登记 SQL 根本没被扫，才是部署/路由问题。
- 已证实断点：`row.get("zhigongid")` 取键全为 null，原实现 `continue` 静默丢行 → dataList 空 → 只写表头（列表同源、配置列匹配、未走回退均已排除）。参数形态不是原因：空 body、去分页、去排序、空 key 五种入参结果字节级一致。
- **取键为 null 的成因未直接证实，别当已证根因引用**：`61d809230`/`838cc669b`/RC tip `efc94499d`/HEAD 的源码都有 `a.zhigongid as zhigongid`，部署镜像理论上应含该别名，"部署 jar 是旧源码或现场定制 SQL"只是待验证假设。修复按防御式取键落地即可，不要再围绕"SQL 少别名"反复改 SQL。
- 修复模板（8ea7a270e）：① 取键 `zhigongid` 优先、缺失回退 `"院内编码(必填)"` 列（该列本身就是职工ID）；② 取不到键的行用占位键保留，全部取不到时按明细顺序整体兜底输出；③ 首次取键失败打 WARN 打出实际列名，取数/输出各打 INFO（列表命中 N / 明细 M / 写出 K）；④ 单测补"无 zhigongid 别名仍按顺序输出"与"全无键按明细顺序兜底"两例（回归 8/8）。
- 反面教材：首版修复 9fe2c2b3f 把方向定在"参数兼容数组形式"，对空表无效，只保留为无害加固——没有运行时证据前不要改参数解析。

## 列控制与同源口径的现状（2026-11-05）

- 标准同源路径只在 `biaoShi == quanBu` **且** `columns` 完全等于后端硬编码 `ZHI_GONG_EXPORT_COLUMNS`（11 列）时启用；现场/租户一旦定制列，`exportZhiGongGl` 自动回落 `exportExcel` 配置 SQL 路径（`ExportExcelWhServiceImpl` 的 `exportZhiGongGl` 开头判定）。
- 因此服务端路径下"导出行数=列表行数"与"导出列可定制"互斥：改 `gy_exportexcelwh.columns` 会同时把口径切回旧 SQL。列表页虽有列设置（`zhiGongGl.vue` 的 `customCol`/`openColSettingModel`），旧导出不读取它；A 方案改造后由前端 `df-export-btn` 读取（见下节）。
- `gy_exportexcelwh` 没有任何维护界面（2026-11-05 核实）：`df-web-zhushujugl` 全仓零引用 `addExportWh`/`exportExcelWh`/`gy_exportexcelwh`；`ExportController` 只有一个无调用方的 `POST /export/addExportWh`（仅新增、无查询/改/删）；152 `gy_caidan` 无导出相关菜单。要"列可维护"只能新建 CRUD+页面（B 方案），或直接走 A 方案不建界面。
- 做"导出列可控制"需求时，先按现场选路径：① **A 方案（2026-11-05 用户选定，推荐）**用 df-web-bui 的 `df-export-btn` 跟随页面列设置、客户端导出，见下节；② 若必须服务端导出，则把 columns 变成**渲染选择**（同源取回全字段后按配置裁剪/排序），不要再把 columns 当开关触发回退；动手前先确认现场是否已定制列。

## 列可控导出的既定实现：复用 df-web-bui 的 `df-export-btn`（A 方案）

- 产品里「导出配置」弹窗不是自研：全局组件 `df-export-btn` 由 df-web-bui 提供（源码 `df-web-bui/src/packages/components/export-btn`），随 bui 全局注册，业务仓 `node_modules` 里搜不到；参考实现是门诊医生站 `menZhenRz.vue` 的 `<df-export-btn v-bind="exportConfigFetch" />`。152 部署的 bui bundle 已包含该组件，子应用可直接用。
- 组件契约：配置对象 `{ fileTitle, btnConfig:{text,size}, getColumns(): [{dataField, caption, visible}], formatItem(row) => ({[dataField]: 显示值}), fetchApi({pageIndex,pageSize}) => ({list,totalRows,pageCount,pageIndex}) }`。组件按 `pageCount` 分页拉全量后在浏览器端用 xlsx 生成（`excelJsExport`/`makeupFile`），弹窗自带选列、需要分组字段、需要小计字段、表头预览；设置 `exportViewName` 时走通用 dataLayout（`getList(exportViewName,'export','export',yingYongId)`）按用户持久化配置，不设置则每次默认（menZhenRz 未设置）。
- 落地模式（DFHIS-32809 2026-11-05 已跑通 UI 验收）：页面放隐藏 `<df-export-btn ref="xxx" v-bind="cfg" style="display:none" />`，原「导出」命令的 `quanBu` 分支改调 `this.$refs.xxx.exportHandle()`；`getColumns` 直接映射页面列设置 `customCol`（`dataField`/`ziDuanZwm`）；`fetchApi` 复用列表同一 GraphQL 查询与同一 `queryParam`，只替换 `pageIndex/pageSize`，`totalRows` 取 `pageInfo.totalRows`；`formatItem` 用页面同一个 `getSource` 翻译字典列，保证所见即所导。非 `quanBu`（如执业医师/医保护士）继续走服务端配置 SQL，两套路径并存。
- 选型口径：用户 2026-11-05 在「导出跟随页面列设置（A）」与「新建导出维护界面（B）」中选 A。客户端导出适合几百行级（152 约 518 行、海宁现场 102 行）；上万行导出不要用客户端全量拉取，保留服务端同源导出。
- 错误做法：为列控制新建导出维护界面（B）——重复已有全局组件；或直接改 `gy_exportexcelwh.columns`——会把服务端路径切回旧 SQL、丢同源行数口径。
- 运行时验收（前端需求未部署也能做）：Playwright 用 `ctx.route('**/apps/19/**')` 把 zhushujugl（`/apps/19`）回源到本地 `dist`（含 index.html），152 门户 `192.168.1.151:8015` 用 DBA 登录 → 基础配置管理系统 → 菜单 用户管理/职工管理 → 导入/导出 → 导出；断言弹窗出现「导出配置/需要分组字段/需要小计字段」、列复选框来自页面列、表头预览正确；再捕获 `download` 解包 xlsx 核对实际勾选列与行数（按实际勾选断言，别假设全选）。

## 排障与验证口径

- 声明"改好/可转测"前必须自己用真实登录态调接口验证（列表与导出同参对照、解包 xlsx 计数）；没做运行时验证只能标"未验证 + 阻塞点"，不得转开发测试（2026-11-05 用户纠正，见 MEMORY.md 同名条目）。
- 改/评配置 SQL 前先从 HIS MCP `run_readonly_sql` 读 152 实时库现行 `zhixingsql` 与 columns（PostgreSQL 192.168.1.154/df_his，152 环境），别按文档猜。
- 本地 152 库无客户（如海宁）数据时，"列表 N=导出 N"终验只能在客户/测试环境完成——归档记为非阻塞决策（验收安排），单测+build+回退路径测试先行，勿伪造现场验证结论。
- `jdbcTemplate.queryForList(String, Object...)` varargs 单测的 Mockito 匹配坑见 `dfhis-java-unit-test-guide`（Mockito 3.1.0 需末位 `<Object>any()`）。
- Excel 序号列（ifhavexuhao）是数值单元格，解析回读断言用 `getNumericCellValue`。
- **新增导出端点被"重开/导出为空"时的第一排查项是部署而非代码**（DFHIS-32809 2026-11-04 实证）：152 `build_app_img`/`publish_app` 复用 `/root/his-prod/<app>/source`，共享 RC 任务会用同目录重发 RC 镜像把分支镜像覆盖回基线。前端按新端点发请求、后端跑的是不含该端点的旧 jar 返回 404，前端把 404 blob 写进 xlsx = **标准表头正常但 0 数据行**。只校验 git HEAD 不够，需 `unzip -p jar <Impl.class> | strings | grep -c <新方法名> > 0` 三件套断言（见 `dfhis-company-environment` 152 发布口径）。先用 HIS MCP 在 152 库实测新 SQL 能命中真实 ID 自证代码，再判部署。

## 关联

- 隔离 worktree、`-x generateGitProperties`、QueryDSL 生成物污染等构建坑：`dfhis-java-unit-test-guide`。
- 病案 HQMS/DRGS/病案首页导出是**视图 + QueryDSL 分页**，不走 `gy_exportexcelwh`/`queryBySql`，见 `dfhis-hqms-bingan-export`；遇到“病案/导出条数”先分清这两套机制。
- 病历质控的危急值病人统计导出走固定列的 `lc-binglizk` 服务入口，接收时间格式与验收见 `dfhis-critical-value-consistency`，不套用本技能的配置 SQL 路径。
- 前端 Node 18/corepack yarn/node_modules 复用与 public/config.json 还原：`dfhis-company-environment/references/runtime-toolchain.md`。
- 交付基准：DFHIS-32809 `df-mic-jichufw@hotfix-DFHIS-32809=61d809230`、`df-web-zhushujugl@hotfix-DFHIS-32809=3675b051`（2026-10-20，单测 4/4、全模块与 RC 基线对照零回归）。2026-11-05 追加：同 hotfix 线再叠加 `9fe2c2b3f`（无效加固）+ `8ea7a270e`（回填键修复，服务端单测 8/8）+ 前端 `bd0d8404`（A 方案导出配置）。前端本地 dist 覆盖实测：导出 519 行=表头+518 数据（列表 total=518），取消勾选“手机号”后表头不含该列，性别/职工类别/职工性质已翻译为显示值。RC 发布线尚未包含 `8ea7a270e`/`bd0d8404`，152 或现场复测前必须先合并/拣选并按“三件套”校验 jar。
