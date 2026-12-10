---
name: dfhis-external-prescription-pagination
description: 设计、修改或评审 DFHIS 传统及电子外配处方列表分页、流转按需查询、读卡与自动查询三级明细和 PDF 预览时使用；涉及 waiPeiChuFangCx、dianZiChuFangSc、chuFangDaYin、DaiJianCf 时先核实本口径。
---

# 外配处方分页与按需装配

来源：DFHIS-32375（2026-09-08），当前源码、HIS 专家证据、真实 QueryDSL/H2 测试及隔离浏览器验证；不代表已生产发布。

## 粒度与过滤

- `YF_DaiJianCf` 主键为 `daiJianCfId`，同一 `chuFangId` 可有多条配送/发药状态记录。按处方分页应先分组取当前页处方键，再保留该页全部匹配摘要；不能只取最新或首条记录。count 按处方数，摘要行数可大于 pageSize。历史空处方 ID 按记录主键独立处理；住院 `ZY-发药序号-组号` 复合 ID 不拆改。
- 两阶段都保留原始日期/门住/患者等过滤，避免第二阶段带入范围外同处方记录。流转列表按选中处方完整加载，不能按摘要分页截断。
- 电子外配字典 10400 的排除条件前移至 count/limit 时必须保留 `waiPeiLx IS NULL`，不能用裸 NOT IN 改掉原空类型语义。科室范围 null 表示不限、空集合表示无可见科室；审核与范围需在分页前应用。
- QueryDSL 分组 CASE 的固定拼接前缀要保证 SELECT/GROUP BY/ORDER BY 生成相同表达式；将前缀重复绑定为不同参数会导致真实数据库拒绝分组。DFHIS-32375 用不含用户输入的固定 SQL 字面量解决；参数值仍正常绑定，须用真实 Hibernate/数据库验证，不能只 mock JPAQuery。

## 当前页面与异步边界

- `df-web-menzhenysz/src/pages/waiPeiChuFangCx` 为传统页；`dianZiChuFangSc` 为电子自动查询，需保留当页首条预览；`chuFangDaYin` 为读卡页，原来不自动选中。
- 自动页的 `getWaiPeiChuFangMxXxByChuFangId` 函数实际 URL 是 `winbff-linchuangmz/menZhenChuFang/getChuFangMxXxByChuFangId`。定位/网络拦截按 request URL，不按 JS 函数名猜服务端路由。
- 翻页请求开始时不要将分页器 total 临时置零，部分组件会把 currentPage 强制归一；新查询主动回首页、失败时再收敛总数，并测试当前可见页码。
- 旧 PDF 组件有异步 DOM 渲染，不能简单用变化的 key 销毁重建来防串图。可保持实例、串行渲染、在每个异步回调检查请求代次并隐藏过期图；详情与预览未就绪不进入打印/上传。单纯 Promise 代次守卫不能中止已开始的共享组件内部渲染。
- keep-alive 门户可能留有多个隐藏分页器。UI 断言限定当前可见组件；截图等数据网格 loading/empty 占位消失后再取。公共浏览器桥接错误完整留存、按准确栈归类，不能清空所有 console 来掩盖业务错误。

## 代煎 OAPI 的合并完整性

来源：DFHIS-32375 续接基线修复（2026-09-08）。旧 RC 曾保留新 HTTP 用例却回退生产调用：47f786df2 的冲突在 29be3b934 清理时误选旧实现，572d2716c 又删测试辅助代码。核查同需求原分支 dc66a869f 后确认完整调用链同时具备一次配置读取规则，不能只补 import，或把上传包装断言改成旧数组求通过。

- 遇到同类冲突，核对生产真正入口是否委托新 helper，测试方法/辅助设施/提交来源是否配套；不能用孤立 helper 单测声称调用链正确。
- 该版本上传体为 chuFangList 包装，撤销为 chuFangId；统一 HttpHelper 透传 tenantId/yuanQuId，非 2xx 响应仍解析业务结果，超时/连接失败为结果未知。恢复时须与当前团队权威分支再核对，不凭历史技能改变现网协议；勿恢复明文处方请求/响应日志。
- 原配置规则取请求上下文应用 ID，规范化后仅读取一次，基础服务负责回退；不能用旧 release 树整体覆盖为调用方前两位 fallback。测试须从真正入口到本地合成 HTTP 服务验证，且明确不等于第三方现网联调。

## 验证与契约

验证同处方多记录、空 ID、范围内外混合、稳定排序、跨页无漏重、空页无下游、流转顺序、多医嘱多费用金额一致、默认首条和快速切换。模拟 API 的 UI 证据不能替代真实数据库或生产性能实测。

关联技能：共享 Feign/DTO 修改归 `dfhis-shared-api-contract`；真实浏览器与写操作安全用 `dfhis-ui-test-delivery`；门诊页面真身定位用 `dfhis-menzhenysz-frontend-map`；交付门禁用 `yunxiao-requirement-archiver`。df-sapi 入网药品字典分页（pageIndex/pageSize）不是外配处方分页，见 `dfhis-shouma-sapi-interface`。

## 医保目录院外处方链路（DFHIS-32329，岳西，2026-09-18 交付）

- 口径：院外（医保电子处方目录）药品 = mz_yizhu/yz_bingrenyz 的 yizhulx/yizhufl=27（文本）+ shujuly=**46**（需求原文写 45，45 已被 df-web-zhuyuanysz 一类一码卫材拆分 yiLeiYiMaUtils.js 占用，改 46）；jiageid/yizhuxmid 空，guojiaybbm/guojiaybmc 落医保编码/名称（两表 1.5.3 已有列），无医嘱费用。
- 门诊：保存走 saveMenZhenBl 新增 dtoMzYuanWaiCf（DTO_ZJ_BingRenJzXx，契约在 df-his-api mic-lc-menzhenjz-api）；mic saveYuanWaiChuFang 负责 >5 自动分方与已审（shenHeJg）/已传（zhongXinLsh）锁定；前端 menzhenysz cmpYuanWaiCf（cmpChuFangNew 页签）。
- 住院：医嘱级（不建处方主表）；yz_bingrenyzfjxx 加 waipeilx/审核 shenHeJg*/撤销 cheXiao* 字段（DTO 在 df-his-api mic-lc-zhuyuan-api）；写回端点 /bingRenYz/updateWaiPeiShenHe、/updateWaiPeiCheXiao（撤销清空 yiBaoZxLsh 恢复可编辑）；前端 zhuyuanysz yuanWaiChuFang 弹窗。
- BFF 端点：winbff-linchuangmz/yuanWaiChuFang/{getPageListDzCfYp,getYuanWaiChangYongYp,getYuanWaiLiShiCf}；winbff-linchuangzy/dianZiCf/{updateWaiPeiShenHe,updateWaiPeiCheXiao,getYuanWaiLiShiYz}（BFF 用本地 Feign 兜底，契约 jar 未含这三个端点，后续可收敛）。
- 目录来源：yb_dianzicfypml（DTO_YB_DianZiCfYpMl），各省医保服务 dianZiCfYpXz 下载落库（浙江实际调 7211、安徽 7110，URL 同为 /fixmedins/circDrugQuery）；安徽 df-mic-yibao-anhuisz 本需求补齐。安徽报文字段名按浙江假设，上线前需实测核对。
- 参数：【医嘱_院外电子处方录入模式】（04/10 两应用，默认 1 关闭=现状）、【医嘱_院外处方单据名称】（04，空=普通西药处方）。
- 打印外配 tab（yiZhuDy.vue）后端查询条件全是 AND，27+46 与领药方式10 是前端双查询按 yiZhuId 去重合并。

## 住院上传视图与模拟环境验收（DFHIS-32329 重打开，2026-11-03）

- 住院视图 `v_yb_dzcf_chufangmxxx` 的 Java 实体/DTO 类型必须与 SQL 列类型逐列一致。`main_medc_flag/urgt_flag/medc_days` 是 `Integer`，可空标志不能用 `''::text`，否则 JDBC 在 `getChuFangMxXxListByChuFangId` 报 `Bad value for type int : ""`，7101 尚未发出；用 `null::integer`，并通过真实 `getYbDianZiCf` 和上传入口复测，不能只执行视图 SELECT 或 mock Converter。
- 当前取数口径：`drug_cnt=coalesce(yiciyl,jiliang)`，`medc_days=coalesce(yongyaots,1)::integer`，`prsc_dr_cert_type='1'`。验收要同时保存非1天、重开回显、核对医保入参、真实上传回执及 `yz_bingrenyzfjxx` 流水号，不能把数据库视图值当成上传已成功。
- 当前部署可能由一个 `/dianZiCf/ybDianZiCfSc` 接口编排 7101/7102/7103，并返回包含三段标记的 `hi_rxno`；E2E 不应写死三个分步 URL。 df 表格按 `.yw-tabs tr:visible` 的 `.df-checkbox` 勾选，避免命中隐藏旧表。
- 模拟医保 `/7104` 404 属于模拟端点缺失证据，不是 HIS 参数错误。已上传医嘱会被删除守卫正确拦截；不得用直改数据库或内部写回接口伪造撤销成功。交接时单列环境阻断和带独立标记的待清理记录，待端点可用后走“处方撤销上传 -> cheXiaoYzListNew”清理。
