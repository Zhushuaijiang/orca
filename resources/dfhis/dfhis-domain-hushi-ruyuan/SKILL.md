---
name: dfhis-domain-hushi-ruyuan
description: 东昉 HIS 入院登记科室一致、住院证（预约单）状态防覆写与入院登记历史住院记录拦截（取消住院后旧住院证被未刷新页面保存覆写回待登记、入院登记点保存静默无反应、oldBingRenZyId 分支、ruYuanDjJc 检测）、入科默认医疗组、入院准备中心（打印标志/补充导入/转院费用日期）、母婴同步入院日期与床位标识、病区皮试床位列表、今日出院天数、出院列表空结算、出院检查校验链、护理记录单编辑保存链（含已审核/已CA签名记录禁删、取消审核三级权限、顶部删除按钮权限，以及复制已审核行防污染原行、末页删空返null回退上一页、删已保存行保留草稿，DFHIS-33448）及体温单（图表点样式/大便 5011）的业务口径与排障索引。涉及入出院、护士站、入院准备中心、母婴、护理或体温单需求/Bug 时触发，先查本索引再按需读取对应 references 文档。
---

# DFHIS 入出院、入院准备中心与护理领域知识库

本技能为 P2 领域母技能，按渐进式披露原则收编了原 **14** 个 `hushi-ruyuan` 相关专项技能（原全文与脚本均无损保留在 `references/` 下）。

## 使用方式

1. 先在下表按业务主题/症状定位具体专题文件，只读取命中的 1–2 个 `references/` 文档，避免把无关案例灌入上下文。
2. 涉及参数切换、数据库/Redis 缓存、单测、E2E 或发布门禁时，联动顶层底座技能 `dfhis-company-environment`、`his-workflow-harness`、`dfhis-data-change-sql`、`dfhis-reopen-lessons`。

## 收编专题索引

| 原技能名 / 专题 | 适用场景与触发口径 | 详细文档 |
| --- | --- | --- |
| `dfhis-admission-dept-consistency` | 诊断、修改或评审 DFHIS 入院登记/入科后患者科室与入院登记科室不一致（科室被"重置"为住院证科室）类问题时使用。覆盖入科/分配床位/修改入院时间不写科室的后端口径、入院登记保存时科室下拉对象与 ruYuanKsId 标量同步缺失、显示与入库不一致的定界方... | [dfhis-admission-dept-consistency](references/dfhis-admission-dept-consistency.md) |
| `dfhis-zhuyuanzheng-zhuangtai-huixie` | 诊断或修改 DFHIS 住院证（预约单 `zy_yuyuebr`）状态被覆写、入院登记点保存静默无反应、`ruYuanDjJc`/`ruYuanDj` 命中历史住院记录或单值查询多条异常时使用。覆盖 `yuYueZt`（0 待登记/1 已登记/2 已入院/3 已取消）与 `zaiYuanZt`（-1 预入院/0 在院/1 预出院/2 出院）口径、`YuYueBrServiceImpl.save` Update 回查校验、入院准备中心预入院回写唯一放行、诊断先删后写顺序、前端两处 `oldBingRenZyId` 分支补齐弹窗。来源 DFHIS-33415。 | [dfhis-zhuyuanzheng-zhuangtai-huixie](references/dfhis-zhuyuanzheng-zhuangtai-huixie.md) |
| `dfhis-chuyuan-list-null-settlement` | 诊断或修改 DFHIS 病区医生站出院病人列表查询报服务端错误、java.lang.NullPointerException。覆盖 getListChuangWeiPaiWeb、getZhuYuanPatientDetails、zy_jiesuan1 空结算序... | [dfhis-chuyuan-list-null-settlement](references/dfhis-chuyuan-list-null-settlement.md) |
| `dfhis-chuyuanjc-jiaoyan-chain` | DFHIS 病区护士站出院/预出院弹窗与出院检测问题链路代码地图。用于改出院检测问题列表、未请领药品取消请领、待撤销医嘱撤销、未复核医嘱费用复核、预出院批量处理、chu-yuan-jc/yu-chu-yuan-gl 组件、jiaoYanXmId 校验项相关需求... | [dfhis-chuyuanjc-jiaoyan-chain](references/dfhis-chuyuanjc-jiaoyan-chain.md) |
| `dfhis-huli-jilu-edit-save-chain` | DFHIS 病区护士站护理记录单（df-web-zhuyuanhsz / hu-li-ji-lu-dan-table）已审核/已CA签名记录禁删、取消审核三级权限与顶部删除按钮权限（DFHIS-33448，双仓已推送；152 实测返工 3 项提交 `e8b558b0f` 已过门下省 L1 快审 `item:120` 并入 16.1 RC 线、SP20 待补合复验；含复制已审核/CA行深拷贝重置态防污染原行、末页删空返 `null` 回退上一页、删已保存行保留未保存草稿）、单元格编辑→同步→保存→回读显示链路口径与陷阱，以及打印链拓扑... | [dfhis-huli-jilu-edit-save-chain](references/dfhis-huli-jilu-edit-save-chain.md) |
| `dfhis-jinri-chuyuan-tianshu` | 诊断或修改 DFHIS 护士站今日出院弹窗住院天数与出院病人在院天数、床位牌不一致。覆盖 getDay、首次入科 shouCiRkRq、入院 ruYuanRq、出院 chuYuanRq、预出院 yuChuYrQ。触发词：今日出院、住院天数、在院天数、住几晚、r... | [dfhis-jinri-chuyuan-tianshu](references/dfhis-jinri-chuyuan-tianshu.md) |
| `dfhis-maternal-infant-bed-markers` | 处理 DFHIS/HIS 住院床位可视化看板、病区护士站床位牌或在院病人列表的产妇/新生儿标识、母婴关系、多胎性别图标、标识配置位置及底部筛选人数时使用。覆盖 gy_chuangweipaibs 配置与 BiaoShiLxEnum 枚举缺口、zy_yinger... | [dfhis-maternal-infant-bed-markers](references/dfhis-maternal-infant-bed-markers.md) |
| `dfhis-muying-tongbu-ruyuanrq` | 排障 DFHIS 母婴（新生儿）同步误写字段、病案新生儿病历生成报"出生日期不可晚于入院日期"卡"生成中"时使用。覆盖婴儿入院日期恒等于出生日期口径、updateBingRenXx 母婴同步循环、分床/转科兄弟入口遗留、费用类别性质联动参数。来源 DFHIS-... | [dfhis-muying-tongbu-ruyuanrq](references/dfhis-muying-tongbu-ruyuanrq.md) |
| `dfhis-pishisy-bed-patient-list` | DFHIS 急诊预检分诊/护士站 df-web-pishisy「病人列表按科室病区」床位牌页的口径与缺陷模式。用于该菜单打开后一个患者都没有/列表空白、双击床位卡报"undefined未存在挂号记录"、双击打开病人报错、空床与未挂号患者提示混淆、ChuangW... | [dfhis-pishisy-bed-patient-list](references/dfhis-pishisy-bed-patient-list.md) |
| `dfhis-ruke-yiliaozu-moren` | 诊断、改造或评审 DFHIS 入科/安床时"默认医疗组"选错、默认到别的科室/病区医疗组、医生多医疗组时默认不可预期、改选主治医生后仍沿用上一位医生医疗组，以及职工资料—医疗组维护页排序/新增字段类需求时使用。覆盖病区护士站 DrawerRuKe 取 list... | [dfhis-ruke-yiliaozu-moren](references/dfhis-ruke-yiliaozu-moren.md) |
| `dfhis-ruyuan-zb-dayinbz` | 诊断或修改 DFHIS 入院准备中心开立的医嘱转入院后在医嘱单上不显示、复核人/护士签名缺失、预入院表单必填对空护士无效时使用。覆盖 yz_bingrenyz.daYinBz 为空、中间表 YZ_BingRenYz_RyZbZx 无打印标志、yuRuYuan ... | [dfhis-ruyuan-zb-dayinbz](references/dfhis-ruyuan-zb-dayinbz.md) |
| `dfhis-ruyuanzb-buchong-import` | 设计或修改 DFHIS 入院准备中心预入院患者补充检查/检验导入时使用。覆盖 yj_jianyansqd_ryzbzx/yj_jianchasqd_ryzbzx 中间表 zhuanYiBz 状态机、转移链路复用、三方推送 yeWuLx=51010 只推新转移单... | [dfhis-ruyuanzb-buchong-import](references/dfhis-ruyuanzb-buchong-import.md) |
| `dfhis-ruyuanzb-zhuanyuan-feiyongrq` | 开发或排障 DFHIS 预入院（入院准备中心）费用转入院后发生日期/计费日期不同步时使用。覆盖预入院计费时序、bingRenZhuanRy 唯一落库路径、参数【入院准备中心_转入院是否同步费用日期】、母婴费用行关联口径、fashengrq/jifeirq 双列... | [dfhis-ruyuanzb-zhuanyuan-feiyongrq](references/dfhis-ruyuanzb-zhuanyuan-feiyongrq.md) |
| `dfhis-tiwendan-chart-pointstyle` | 排障 DFHIS 体温单图表 pointStyle 点样式（CircleCross2 不生效/点不可见）时使用。覆盖 Painter.js drawPoint 分支、stroke 属性断链、缺省回落曲线色、无头 Chrome 渲染对比验证。来源 DFHIS-3... | [dfhis-tiwendan-chart-pointstyle](references/dfhis-tiwendan-chart-pointstyle.md) |
| `dfhis-tiwendan-dabian-5011` | 修改、排障或评审 DFHIS 体温单大便项目（shuJuXmId=5011 / XML VS5011）录入、保存校验与展示格式时使用。覆盖左侧测量方式自定义字符（如 ※/失禁）与大便/灌肠分流、允许空次数保存（getDaBianSaveFlags）、默认格式化... | [dfhis-tiwendan-dabian-5011](references/dfhis-tiwendan-dabian-5011.md) |
