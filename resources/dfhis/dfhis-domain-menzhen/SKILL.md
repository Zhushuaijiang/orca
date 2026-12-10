---
name: dfhis-domain-menzhen
description: 东昉 HIS 门诊医生站、挂号排班/转诊、诊间挂号与诊间支付、门诊处方（外配处方分页/颗粒剂打印/毒麻精同意书/打印诊断）、门诊退诊/慢特病/自费切换/预占价格过滤、金额与数量一致性、门诊病历归档打印门禁、输液执行同步、体检计费及重复提醒模式4的业务口径与排障索引。涉及上述任一门诊或挂号需求/Bug 时触发，先查本索引再按需读取对应 references 文档。
---

# DFHIS 门诊、挂号与处方业务领域知识库

本技能为 P2 领域母技能，按渐进式披露原则收编了原 **18** 个 `menzhen` 相关专项技能（原全文与脚本均无损保留在 `references/` 下）。

## 使用方式

1. 先在下表按业务主题/症状定位具体专题文件，只读取命中的 1–2 个 `references/` 文档，避免把无关案例灌入上下文。
2. 涉及参数切换、数据库/Redis 缓存、单测、E2E 或发布门禁时，联动顶层底座技能 `dfhis-company-environment`、`his-workflow-harness`、`dfhis-data-change-sql`、`dfhis-reopen-lessons`。

## 收编专题索引

| 原技能名 / 专题 | 适用场景与触发口径 | 详细文档 |
| --- | --- | --- |
| `dfhis-chongfu-tixing-mode4` | DFHIS 门诊/住院检验检查开立「医嘱重复提醒模式」参数链路与 =4 弹窗提醒（只提醒不拦截）口径。用于门诊医生站检查分类弹窗/组套套用出现重复检验检查提醒、gy_canshu「医嘱重复提醒模式」翻参、winbff-linchuanggy 查重接口（chon... | [dfhis-chongfu-tixing-mode4](references/dfhis-chongfu-tixing-mode4.md) |
| `dfhis-dumajing-tongyishu` | DFHIS 门诊毒麻精类药品外带签署知情同意书链路口径。用于参数【病历_开立毒麻精药品自动弹出同意书】、duLiFl 2/3/5、保存完成后自动生成并打开病历文书、autoOpenMoBanDm、mb_shujubd 绑定药品名称、同意书不弹/重复弹/关闭后门... | [dfhis-dumajing-tongyishu](references/dfhis-dumajing-tongyishu.md) |
| `dfhis-external-prescription-pagination` | 设计、修改或评审 DFHIS 传统及电子外配处方列表分页、流转按需查询、读卡与自动查询三级明细和 PDF 预览时使用；涉及 waiPeiChuFangCx、dianZiChuFangSc、chuFangDaYin、DaiJianCf 时先核实本口径。 | [dfhis-external-prescription-pagination](references/dfhis-external-prescription-pagination.md) |
| `dfhis-granule-prescription-print` | DFHIS 颗粒剂草药处方打印链路口径。用于设计、修改或评审颗粒剂/饮片处方打印分流、参数【医嘱_颗粒剂处方单据对象名称】、zhongYaoCfLx 中药处方类型（0饮片/1颗粒/2膏方）、草药处方打印单据对象名称（danJuDxMc）、报表管理-单据管理（G... | [dfhis-granule-prescription-print](references/dfhis-granule-prescription-print.md) |
| `dfhis-guahao-scheduling` | DFHIS 门诊挂号排班与候诊号源口径。用于挂号时间设置、候诊时间（快速/分区）、今日排班生成号源、 候诊从 0 点累计、开诊取错、mz_guahaopb/mz_guahaosj/mz_houzhensjsz、DFHIS-32208/31808、 SP18 与... | [dfhis-guahao-scheduling](references/dfhis-guahao-scheduling.md) |
| `dfhis-guahao-zhuanzhen-list` | 诊断或修改 DFHIS 挂号收费挂号查询在窗口转诊后仍只显示原挂号科室。覆盖是否转诊、转诊后的科室、jiLuLy=3 就诊、mz_jk_zhuanzhen 与转诊日志字段误用。来源 DFHIS-32575（2026-09-23 婺源）。触发词：挂号转诊、转诊后... | [dfhis-guahao-zhuanzhen-list](references/dfhis-guahao-zhuanzhen-list.md) |
| `dfhis-menzhen-bl-guidang-print-gate` | 设计或修改 DFHIS 门诊归档病历打印控制（归档后不允许门诊医生打印）时使用。覆盖参数【病历_控制不能打印的归档状态】、guidangbz/yishengblgdbz 状态语义、门控收口点 bingLiPrintPreviewCom.printBingLiD... | [dfhis-menzhen-bl-guidang-print-gate](references/dfhis-menzhen-bl-guidang-print-gate.md) |
| `dfhis-menzhen-jiuzhen-zifei-switch` | DFHIS 门诊就诊级自费切换链路口径（zj_jiuzhenxx.zifeibz）。用于门诊接诊自费切换、病人列表自费标识列、患者头部自费标志入口、权限点【门诊就诊_选择患者自费结算】、就诊级 ziFeiBz/zifeibz 下发与写入、mz_yizhu/mz... | [dfhis-menzhen-jiuzhen-zifei-switch](references/dfhis-menzhen-jiuzhen-zifei-switch.md) |
| `dfhis-menzhen-yuzhan-price-filter` | DFHIS 门诊预占库存"过滤字段清空"嵌套条件缺陷模式：按批号选药（门诊发药_临床开立项目选择模式=2）时零售价未按【预占库存_诊间开药是否按零售价选择药品】清空，库存按零售价精确等值过滤后有库存仍报"预占库存不足"。用于门诊医生站预占库存不足误报、按批号/... | [dfhis-menzhen-yuzhan-price-filter](references/dfhis-menzhen-yuzhan-price-filter.md) |
| `dfhis-outpatient-amount-consistency` | "处理 DFHIS 门诊医生站顶部药品、检查治疗、合计、今日药费跨就诊累计，与处方或收费处金额不一致、退药/退费负数量行被当正数、分币尾差、草药多剂舍入问题时使用。注意：检查/诊疗项目开单价与保存后结算价不一致（费用控制重取价、调价记录 V_GY_SHOUFE... | [dfhis-outpatient-amount-consistency](references/dfhis-outpatient-amount-consistency/SKILL.md) |
| `dfhis-outpatient-mantebing` | 诊断或修改 DFHIS 门诊医生站病人栏慢特病/慢病不显示。覆盖壳层 getBasicsBingRenXx、menManTbzMcAll、医保病人信息 yibaobrxx、费用类别 feiyonglbid 与医疗保险 ID。客户名含医共体时仍先核对是不是 HI... | [dfhis-outpatient-mantebing](references/dfhis-outpatient-mantebing.md) |
| `dfhis-outpatient-quantity-consistency` | DFHIS 门诊医生站"医嘱数量 vs 费用明细收费数量"不一致类需求的判定口径与供应链路。收费类医嘱（yiZhuLx=91）的费用行在前端创建期一次性从医嘱数量拷贝（空值兜底 1），后端不重算，数量一致性完全依赖前端提交链；先排除"按计价单位计费"的正常换算... | [dfhis-outpatient-quantity-consistency](references/dfhis-outpatient-quantity-consistency.md) |
| `dfhis-outpatient-tuizhen` | 诊断、修改或评审 DFHIS 门诊退诊。覆盖病人列表右键退诊、jiuZhenXxTz、tuiZhenJc 有效收费拦截、tuiZhenShanChu 自动删除未收费医嘱、数据来源 24 诊间代收挂号诊疗费，以及参数【门诊退诊_已存在有效医嘱允许退诊】。触发词：... | [dfhis-outpatient-tuizhen](references/dfhis-outpatient-tuizhen.md) |
| `dfhis-physical-exam-charge-consistency` | 设计、修改或评审 DFHIS 门诊体检费用在预结算、正式结算、外部体检计费、自费转医保和全退再收中的重复收费防护与状态一致性时使用。 | [dfhis-physical-exam-charge-consistency](references/dfhis-physical-exam-charge-consistency/SKILL.md) |
| `dfhis-prescription-print-diagnosis` | DFHIS 门诊处方打印"临床诊断 linChuangZhenDuan / 绑定诊断 linChuangBdZhenDuan"双字段链路口径，与处方笺医师 CA 签名图（Akaidanys）渲染链路。用于门诊/药房处方笺打印缺诊断、外配处方上传 PDF 诊断空... | [dfhis-prescription-print-diagnosis](references/dfhis-prescription-print-diagnosis.md) |
| `dfhis-shuye-execution-sync` | 诊断或修改 DFHIS 门诊输液管理执行、取消执行与医技给药费用状态不一致。覆盖 /shuYeGuanLi、sy_shuyezxjl 执行标志 3、数据来源 17/21、ADT_A60 费用消息必须带执行标志。触发词：输液管理取消执行、给药方式费用未执行、医技... | [dfhis-shuye-execution-sync](references/dfhis-shuye-execution-sync.md) |
| `dfhis-zhenjian-guahao` | DFHIS 门诊医生站诊间挂号（诊间_代挂号模式参数）改造要点。用于诊间挂号、代挂号、快速建档自动挂号、挂号校验、男性不能挂女性专科、GuiZeYqGz/jiaoYan、daiGuaHao/daiGuaHaoV2/daiGuaHao4/daiGuaHao6、V... | [dfhis-zhenjian-guahao](references/dfhis-zhenjian-guahao.md) |
| `dfhis-zhenjian-payment-shake` | 诊断或修改 DFHIS 门诊医生站诊间支付弹窗晃动、费用主从表高度来回变、血压超范围后弹窗出现滚动条。覆盖 df-zhen-jian-jie-suan 明细表 height auto、结算步剩余高度。触发词：诊间支付晃动、诊间结算晃、费用明细追高、血压红字撑出... | [dfhis-zhenjian-payment-shake](references/dfhis-zhenjian-payment-shake.md) |
