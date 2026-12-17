---
name: dfhis-domain-zhuyuan-yizhu
description: 东昉 HIS 住院医嘱开立（F1/dfhis-yizhu-kaili，含麻醉科/手麻医嘱组套套用临时西药跳急诊药房与混药房串库 DFHIS-33556、编辑已开立在用医嘱 yiZhuZt!=1 报住院无权限/停用/作废与药房免校验分流 getYaoPinSxXxNoCheckByJiaGeId DFHIS-33557）、成组医嘱收费状态、医嘱执行查询模式、西药处方权、抗菌药物越级审批、住院皮试同步、会诊医嘱、指定医生会诊同科室查不到与接受权限分离、临床路径审核链、危急值一致性、过敏史录入、高危警示标识、给药方式附加费计费及药房对应默认药房唯一性（医嘱组套/医嘱复制缺药房提示）的业务口径与排障索引。涉及住院医嘱、编辑在用医嘱住院无权限、麻醉科/手麻医嘱组套药房、处方权、皮试、会诊、过敏史、临床路径、药房对应默认药房或组套 [kuCunYyId] 不可为空需求/Bug 时触发，先查本索引再按需读取对应 references 文档。
---

# DFHIS 住院医嘱与临床诊疗领域知识库

本技能为 P2 领域母技能，按渐进式披露原则收编了原 **12** 个 `zhuyuan-yizhu` 相关专项技能（原全文与脚本均无损保留在 `references/` 下）。

## 使用方式

1. 先在下表按业务主题/症状定位具体专题文件，只读取命中的 1–2 个 `references/` 文档，避免把无关案例灌入上下文。
2. 涉及参数切换、数据库/Redis 缓存、单测、E2E 或发布门禁时，联动顶层底座技能 `dfhis-company-environment`、`his-workflow-harness`、`dfhis-data-change-sql`、`dfhis-reopen-lessons`。

## 收编专题索引

| 原技能名 / 专题 | 适用场景与触发口径 | 详细文档 |
| --- | --- | --- |
| `dfhis-antimicrobial-yueji` | DFHIS 越级使用抗菌药审批域（门诊+住院）的表字段口径、仓链路地图与复用过滤模式。用于设计/修改/评审越级抗菌药审批流程、越级处方收费/发药/结算拦截、antimicrobialExUse 融合审批界面、yueJiQk 越级标志、yz_bingrenyzf... | [dfhis-antimicrobial-yueji](references/dfhis-antimicrobial-yueji.md) |
| `dfhis-chengzu-yizhu-shoufei-zt` | 诊断、修改或评审 DFHIS 门诊合并申请单（成组检查/检验）收费状态（mz_yizhu.shoufeibz / 医生站“已收/已退”）不一致时使用。覆盖收费 menZhenJs 整组置1、作废 menZhenZf 整组清0、退费 tuiFeiTongBu 只... | [dfhis-chengzu-yizhu-shoufei-zt](references/dfhis-chengzu-yizhu-shoufei-zt.md) |
| `dfhis-consultation-orders` | 设计、修改或评审 DFHIS 会诊单（门诊/病区医生站）相关功能时使用：指定医生会诊同科室查不到、科室全员查看与接受权限分离、共享弹窗三态（被邀/发起/只读）与职工科室权限校验（DFHIS-33614，feature 已推、运行态待验）；接受/接受并完成时生成医嘱与费用的参数、共享会诊组件（hui-zhen-sq）、护士站右键查看会诊申请单无反应/弹窗不显示（懒挂载 ref、getHuiZhenDialogInstance... | [dfhis-consultation-orders](references/dfhis-consultation-orders.md) |
| `dfhis-critical-value-consistency` | 设计、修改或评审 DFHIS 危急值查看、接收、处理、超时重发、同报告自动同步、平台/LIS 推送接收与重复推送作废去重、右下角弹框消息撤销/同步处理后不关闭、危急值病人统计列表 JOIN 链路、统计导出漏接收医生/接收时间及 jyjc_weijizhi 查看... | [dfhis-critical-value-consistency](references/dfhis-critical-value-consistency/SKILL.md) |
| `dfhis-gaowei-jingshi-label` | DFHIS 高警示药品“警”字标识（jingShiBs 首位 1/2/3＝A/B/C 级）的全站渲染口径与“入口×等级×阶段漏改”重开模式。用于高警示药品标识不显示、保存后才显示、颜色或字色不对、A/B/C 级未区分、护士站医嘱执行/药品请领缺“警”字，或给全... | [dfhis-gaowei-jingshi-label](references/dfhis-gaowei-jingshi-label.md) |
| `dfhis-geiyaofs-fujiafei-jifei` | DFHIS 门诊处方自动费用生成链路口径：给药方式附加费计费（GY_GEIYAOFSJFXM.MENZHENJFFS 门诊计费方式、按天计费分组、跨就诊校验、草药按贴数每项数量系数）+ 皮试参数费用与医嘱当前状态 yizhudqzt null 契约 + fil... | [dfhis-geiyaofs-fujiafei-jifei](references/dfhis-geiyaofs-fujiafei-jifei.md) |
| `dfhis-guominshi-luru` | 处理 DFHIS 过敏史录入与下游校验时使用。覆盖 df-web-main 的 guoMinS 弹窗、按过敏源或药品目录录入、首条记录录不上、jiLuLy/jiluly 来源和 yaopinid 含义、门诊和住院药物过敏提示与禁开、过敏史药品目录数据集，以及病... | [dfhis-guominshi-luru](references/dfhis-guominshi-luru.md) |
| `dfhis-lujing-shenhe-chain` | DFHIS 临床路径（病种维护 bingZhongWh / 路径维护 luJingWh）审核链口径。用于临床路径药师审核/路径审核的单行与批量审核、取消审核、病种定义页多选与批量按钮、CP_LuJing 审核字段（yaoShiShBz/luJingShBz/t... | [dfhis-lujing-shenhe-chain](references/dfhis-lujing-shenhe-chain.md) |
| `dfhis-xiyao-chufangquan` | 开发或排障 DFHIS 西药处方权控制（中医不能开西医医嘱、资质字典新增处方权、批量开立处方权拦截）时使用。覆盖参数启用口径、资质字典 01010219/01010220、yaoPinLx=1 西药口径、getYaoPingKlQx 收口位置、批量接口失败原因... | [dfhis-xiyao-chufangquan](references/dfhis-xiyao-chufangquan.md) |
| `dfhis-yizhu-kaili` | DFHIS 住院医生站医嘱开立（yiZhuKaiLi，df-web-zhuyuanysz / df-mic-lc-zhuyuan）核心链路口径与改动铁律。用于开立/编辑/保存/删除医嘱、医嘱费用（bingRenYzFyList）、药品/辅药/给药方式、诊疗医嘱、麻醉科/手麻医嘱组套套用住院西药房临时西药跳急诊药房与混药房串库（DFHIS-33556）、编辑已开立在用医嘱（yiZhuZt!=1）报住院无权限/停用/作废与药房免校验端点 getYaoPinSxXxNoCheckByJiaGeId（DFHIS-33557）... | [dfhis-yizhu-kaili](references/dfhis-yizhu-kaili/SKILL.md) |
| `dfhis-yizhu-zhixing-chaxun-moshi` | DFHIS 住院医嘱执行/病区护士站医嘱查询的科室范围口径与【医嘱执行_医嘱查询模式】参数（0/1/2），以及【医嘱开立_用药科室使用方式】门控。用于医嘱执行列表漏查、按执行科室或给药执行科室查询、当前病区对应科室、扩展查询模式、参数说明 SQL 维护、模式 ... | [dfhis-yizhu-zhixing-chaxun-moshi](references/dfhis-yizhu-zhixing-chaxun-moshi.md) |
| `dfhis-zhiliaodan-danren-print-route` | DFHIS 治疗单(单人)打印链路在发布线间的分叉：16.1 合入 DFHIS-33179 后默认走 MagicReport 并置空 `yiZhuIdList`/`yiZhuZxIdList`，SP20/15.3 仍走传统锐浪；改治疗单(单人)数据或打印映射时先按线判引擎。来源 DFHIS-33481（2026-12-09，评审 P1，未实机验证）。 | [dfhis-zhiliaodan-danren-print-route](references/dfhis-zhiliaodan-danren-print-route.md) |
| `dfhis-zhuyuan-pishi-sync` | DFHIS 住院病区护士站皮试结果录入、皮试批次号修改与同药品医嘱有效天数同步链路口径。用于皮试结果录入（piShiJgLr）、修改皮试批次号串改/联动其他医嘱、参数「医嘱处理_皮试结果录入同步相同药品有效天数」（piShiYiZhuYxTs）设为 0 仍同步... | [dfhis-zhuyuan-pishi-sync](references/dfhis-zhuyuan-pishi-sync.md) |
| `dfhis-yaofang-duiying-moren-weiyi` | 主数据「药房对应」默认药房唯一性（每组必须且仅一条默认）及其在病区医生站的消费口径：医嘱组套弹窗/独立套餐页/医嘱复制缺药房时发请求前提示、不静默选第一间药房、成组复制整组拦截。用于 `[kuCunYyId] 不可为空`、未设默认药房、组套首开空白、复制后同组只进一部分、药房对应可保存出无默认/双默认。来源 DFHIS-33471（2026-12-08，候选阶段未推送）。 | [dfhis-yaofang-duiying-moren-weiyi](references/dfhis-yaofang-duiying-moren-weiyi.md) |
