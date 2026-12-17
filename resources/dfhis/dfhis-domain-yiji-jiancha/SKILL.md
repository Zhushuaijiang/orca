---
name: dfhis-domain-yiji-jiancha
description: 东昉 HIS 检查手工成组、检查部位与申请单一致性、检查申请单纸张与打印双链路丢码、检查报告独立窗口、检验互斥、检验检查出院补计费豁免、微生物药敏报告、PACS 住院身份与四视图 SQL、医技划价（分页/套餐/补费列/默认补录费/滚动性能/仅显示行/按项目跨患者批量执行 DFHIS-33623）及手麻 SAPI 接口、检验免费项目退费不撤销申请单的业务口径与排障索引。涉及检查、检验、PACS、医技划价（含按项目批量执行）或手麻需求/Bug，或住院退费费用全退后免费检验申请单被撤销、医技划价无法继续执行（DFHIS-33560）时触发，先查本索引再按需读取对应 references 文档。
---

# DFHIS 医技、检查检验、PACS 与手麻领域知识库

本技能为 P2 领域母技能，按渐进式披露原则收编了原 **17** 个 `yiji-jiancha` 相关专项技能（原全文与脚本均无损保留在 `references/` 下）。

## 使用方式

1. 先在下表按业务主题/症状定位具体专题文件，只读取命中的 1–2 个 `references/` 文档，避免把无关案例灌入上下文。
2. 涉及参数切换、数据库/Redis 缓存、单测、E2E 或发布门禁时，联动顶层底座技能 `dfhis-company-environment`、`his-workflow-harness`、`dfhis-data-change-sql`、`dfhis-reopen-lessons`。

## 收编专题索引

| 原技能名 / 专题 | 适用场景与触发口径 | 详细文档 |
| --- | --- | --- |
| `dfhis-inspection-order-grouping` | 设计、修改或评审 DFHIS 门诊/住院检查开单的手工成组、拆组、组号、同计价项目合并、独立检查申请单和组内执行科室/加急/频次同步、检查申请单模板数据绑定入参（安排时间/安排设备）时使用；覆盖前端检查弹窗与门诊/住院 BFF 配对改造。触发词：检查申请单、安... | [dfhis-inspection-order-grouping](references/dfhis-inspection-order-grouping/SKILL.md) |
| `dfhis-jiancha-buwei-sqd-consistency` | 处理 DFHIS 病区/门诊医生站“检查医嘱选多个部位后删除部分部位，提交的检查申请单仍显示全部部位/项目”类缺陷时使用。覆盖 jianChaSqdArr 与医嘱组不同步的根因链、删除后重算请求被 catch 吞掉、重算请求 yiZhuFl 硬编码走错策略（v... | [dfhis-jiancha-buwei-sqd-consistency](references/dfhis-jiancha-buwei-sqd-consistency.md) |
| `dfhis-jiancha-sqd-paper-size` | 排查/修改 DFHIS 检查申请单与医嘱打印→申请单的打印纸张不生效（选 A4 打出 A5、纸张与文书页面不同步、批量打印混合纸张、按申请单原始大小默认勾选）时使用。覆盖 RichEdit paperSize 应用链、浏览器/壳双分支打印、参数【申请单_批量打... | [dfhis-jiancha-sqd-paper-size](references/dfhis-jiancha-sqd-paper-size.md) |
| `dfhis-jianchabg-standalone-window` | 设计、修改或评审 DFHIS 病区/门诊医生站"检查报告"按钮三方报告 URL 打开载体（iframe 内嵌 vs 客户端独立窗口 vs 浏览器新窗）时使用。覆盖 jianChaBg 组件链路、openNewWinformUrl→OpenNewClientPr... | [dfhis-jianchabg-standalone-window](references/dfhis-jianchabg-standalone-window.md) |
| `dfhis-jianchasqd-print-chain` | 排查 DFHIS 门诊检查申请单"预览有码、打印丢二维码/条形码"类缺陷时使用。覆盖 shenQingDanScBz 双链路分流（BUI 文书链/锐浪链）、客户端模板Pdf落盘取证二分、printHide 配置根因、df.richedit 本地 Playwri... | [dfhis-jianchasqd-print-chain](references/dfhis-jianchasqd-print-chain.md) |
| `dfhis-jiancha-sqd-jiaopian-sl` | 排查/修改 DFHIS 门诊或住院医生站检查申请单模板「胶片数量」空白、占位符未回填、勾选/取消胶片后数量不刷新，或给模板类申请单新增取值字段时使用。覆盖门诊与住院两套 `setDocData` 独立实现须同步、住院按费用行汇总、正文与页眉双写且早于后置 `shuJuBangDingArr`、仅落 SP20 未合 15.3/16.1/SP21。触发词：胶片数量、胶片数量未提取到、setDocData、jianChaSqdMbData、getJiaoPianSl、DFHIS-32726、DFHIS-33532 | [dfhis-jiancha-sqd-jiaopian-sl](references/dfhis-jiancha-sqd-jiaopian-sl.md) |
| `dfhis-jianyan-huchi` | 诊断或修改 DFHIS 病区医生站检验互斥规则分开开立能绕过、同时开立才能拦截。覆盖当天开始时间的已有检验、已保存 dtoState、执行中状态，以及检验检查确定、复制、路径导入、套餐套用。触发词：检验互斥、互斥规则无效果、分开开立、开始时间是当前、DFHIS... | [dfhis-jianyan-huchi](references/dfhis-jianyan-huchi.md) |
| `dfhis-jianyan-mianfei-tuifei-buxiaochu` | 排查/修改 DFHIS 住院退费（病区退费、退费申请审核、医技单笔及批量退费）费用全退时免费检验申请单也被撤销、医技划价无法继续执行时使用。覆盖免费项目属性判定（字典 10404 `daimaid=2` → `jianyanxmsx` 第 2 位为 1）、`jianYanFyQtClTcc`/`jianYanFyQtClCommit` Seata TCC 一阶段过滤与二阶段 LIS "102" 推送按快照取交集、Redis 快照 key 带 branchId、Commit/Rollback 终态机与重试幂等、空回滚防迟到 Try 悬挂、在用住院过滤、500 分批与 RPC null 拦截、五字段精确回滚。触发词：免费检验退费、免费项目、费用全退撤销申请单、cheXiaoBz、102 撤销、TCC 重试重复推 LIS、空回滚、COMMITTED、DFHIS-33560 | [dfhis-jianyan-mianfei-tuifei-buxiaochu](references/dfhis-jianyan-mianfei-tuifei-buxiaochu.md) |
| `dfhis-jianyan-jiancha-chuyuan-jifei` | 排查或修改 DFHIS 检验/检查报告回写链的补计费与出院豁免时使用。覆盖三方（医联智慧/KayiCloud）推送已审核报告因"病人已出院"整体失败（40001）、yiJiJiFei/yiJiJiFeiV2 调用点穷尽性分类、zaiYuanZt==2 豁免守卫... | [dfhis-jianyan-jiancha-chuyuan-jifei](references/dfhis-jianyan-jiancha-chuyuan-jifei.md) |
| `dfhis-lis-report-writeback` | LIS 检验报告回写 HIS 链路（`/LIS/saveJianYanBg`）、HIS 校验清单、统一 SQL 错误文案穿透、`shenQingDIdLike` 模糊回读定补传清单及带住院计费门禁的串行补传模板（独立顶层技能）。 | [dfhis-lis-report-writeback](../dfhis-lis-report-writeback/SKILL.md) |
| `dfhis-micro-report-yaomin` | 设计、修改或评审 DFHIS 病历夹检验报告的微生物/药敏（耐药性、方法）展示时使用。覆盖 yj_jianyanbgmx 的 naiyaoxing/FANGFA 字段、weiShengWuBz=1 微生物判定、df-mic-cdr DO_Yj_JianYanB... | [dfhis-micro-report-yaomin](references/dfhis-micro-report-yaomin.md) |
| `dfhis-pacs-inpatient-identity` | 诊断、修改或评审 DFHIS 住院检查申请传 PACS 时科室、病区、床位串用其他住院记录类问题时使用；覆盖 bingRenId 与 bingRenZyId 身份边界、同患者多次住院关联和 PACS 申请单病人信息填充。 | [dfhis-pacs-inpatient-identity](references/dfhis-pacs-inpatient-identity/SKILL.md) |
| `dfhis-pacs-view-sql` | "用于 DFHIS/HIS PACS 四视图 SQL 的设计、修订、字段血缘复核和第三方数据库交付；当需求出现 v_pacs_patientinfo、v_pacs_examineinfo、视图sql(修正版)或 PACS 检查接口时触发。" | [dfhis-pacs-view-sql](references/dfhis-pacs-view-sql/SKILL.md) |
| `dfhis-shouma-sapi-interface` | 排查/修改手麻（麻醉）系统对接的 DFHIS 外部查询接口时使用。覆盖 /OAPI 网关下 df-sapi mic-sapi 与 df-oapi MagicAPI 的层判定、药品字典 getListYaoPinZd 分页参数 pageIndex/pageSiz... | [dfhis-shouma-sapi-interface](references/dfhis-shouma-sapi-interface.md) |
| `dfhis-yiji-huajia-bufei-lie` | 设计、修改或评审 DFHIS 医技划价门诊「补费」列、补费行状态文案（未执行/已执行）、「更多」下拉，或排查新增费用「执行人」默认值时使用。记录住院划价已有补费列（蓝字「补」+ 费用状态「未记账」）这一参照实现、门诊划价现有状态文案、MZ_yizhu 双执行人... | [dfhis-yiji-huajia-bufei-lie](references/dfhis-yiji-huajia-bufei-lie.md) |
| `dfhis-yiji-huajia-bulufei-moren` | 设计、修改或评审 DFHIS 医技划价/检查划价/门诊费用补录的费用录入新增行默认开单人、开单科室（参数「医技划价_补录费用默认开单人/开单科室」），以及费用执行科室默认值（参数「住院手术费用录入_执行科室取法」与收费项目默认执行科室守卫，DFHIS-3291... | [dfhis-yiji-huajia-bulufei-moren](references/dfhis-yiji-huajia-bulufei-moren.md) |
| `dfhis-yiji-huajia-scroll-performance` | 排查或修复 DFHIS 医技划价（df-web-yijigl）滚动条滚动卡顿、掉帧、需多次滑动、横向滚动条拖动反复回弹（"抽抽"）类性能与交互缺陷。覆盖住院/门诊病人列表与执行项目明细表的 pageSize 999 全量、column-auto-width 逐...；另含 DFHIS-33496：右侧固定列加 `DxMasterDetail` 明细行时，明细不随横向滚动，用 CSS 变量把 `scrollLeft` 同步给固定覆层、不回写滚动条；触发词：明细不随滚动、固定列明细、横向划动、药品不跟随费用、DxMasterDetail、content-fixed | [dfhis-yiji-huajia-scroll-performance](references/dfhis-yiji-huajia-scroll-performance.md) |
| `dfhis-yiji-huajia-taocan` | DFHIS 医技划价（df-web-yijigl）「套餐」入口与套用链路口径。用于门诊/住院划价增加或排查套餐按钮、套餐弹窗套用后不生效、taoYongHandler 事件、shouFeiTc/护理费用组套、df-web-zhushujugl 跨应用回调、门诊... | [dfhis-yiji-huajia-taocan](references/dfhis-yiji-huajia-taocan.md) |
| `dfhis-yiji-jin-xian-xianshi` | 诊断或修改 DFHIS 医技划价门诊里无给药方式费用的西药成药仅显示行，以及执行/取消执行后状态列不刷新。覆盖按天计费后多组输液只有一组有费用、给药执行科室、主药归组、jinXianXianShiBz、类型显示药品、zhuangTaiMc 与 menZhenZ... | [dfhis-yiji-jin-xian-xianshi](references/dfhis-yiji-jin-xian-xianshi.md) |
| `dfhis-yiji-patient-group-pagination` | 设计、修改或评审 DFHIS 医技管理检查划价、检验执行的患者列表分页、分组键、组内申请单完整性与就诊身份保真。用于 df-web-yijigl、df-bff-lingchuanggy、df-mic-shengqingdan 及共享 df-his-api 相关... | [dfhis-yiji-patient-group-pagination](references/dfhis-yiji-patient-group-pagination/SKILL.md) |
| `dfhis-yiji-batch-zhixing` | 设计、修改或评审 DFHIS 医技划价门诊/住院「按项目」跨患者批量执行时使用。覆盖按钮权限默认隐藏、后端成组补齐、住院检验申请单 ID 转条码、逐患者在院状态与锁集合、执行时间仅按日期禁未来、手输 blur 竞态及 `zhiXingTcc` 未开放 `zhiXingSj` 契约边界。触发词：医技批量执行、按项目批量执行、跨患者执行、`jianYanSqdId`、`zhiXingTcc`、DFHIS-33623。 | [dfhis-yiji-batch-zhixing](references/dfhis-yiji-batch-zhixing.md) |
