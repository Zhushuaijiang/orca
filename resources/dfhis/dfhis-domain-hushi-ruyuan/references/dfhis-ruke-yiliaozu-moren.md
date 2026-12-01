---
name: dfhis-ruke-yiliaozu-moren
description: 诊断、改造或评审 DFHIS 入科/安床时"默认医疗组"选错、默认到别的科室/病区医疗组、医生多医疗组时默认不可预期、改选主治医生后仍沿用上一位医生医疗组，以及职工资料—医疗组维护页排序/新增字段类需求时使用。覆盖病区护士站 DrawerRuKe 取 list[0] 根因、getPageZhiGongYiLiaoZu 无排序无上级科室、gy_yiliaozucy 与 gy_zuzhidy 的医疗组数据模型与顺序号归属、同逻辑 6 处调用方影响面（4 处需改、pishisy 2 处不改）、2026-10-27 用户已裁决的 D1-D4 口径（4 处入口统一、弹窗仅空值套默认、空值=无有效 id、无候选保持空），以及"默认值必须区分打开(init)与改选(change)入口"的返工教训。来源 DFHIS-32852（2026-10-27，镇平人民医院）：五仓已推送、云效已回写并转开发测试（刘淼），含独立测试发现的"换医生后沿用上一位医疗组"返工教训；接手先读本技能。
---

# 入科默认医疗组：链路、数据模型与决策陷阱

## 适用症状

- 护士办入科时默认医疗组与患者当前科室不对应（例：患者=口腔颌面外科一病区，默认=口腔颌面外科二病区医疗组）。
- 医生有多个医疗组时，每次默认哪个"看运气"，护士需手工改选。
- 需求要求"按入科科室取医疗组 / 增加顺序号 / 职工资料可维护顺序号"。

## 当前链路（已核对 RC_2.16.1_250514 代码）

前端 `df-web-zhuyuanhsz`（病区护士站）

- `src/components/ChuangWeiPai/children/DrawerRuKe.vue`
  - 打开抽屉约 200ms 后无条件 `handleZhuZhiYsChange(this.data)`（约 928 行），会重置医疗组。
  - 选择/初始化主治医生时请求 `getPageZhiGongYiLiaoZu`，只传 `zhiGongId + yuanQuId`（约 527-532 行），**不传科室**。
  - 回调直接 `this.data.yiLiaoZiD = list[0] ? list[0].yiLiaoZuId : null`（约 539-542 行）——**缺陷根因**，与患者科室无关。
  - 患者当前科室 = `this.data.dangQianKsId`（患者行字段，注释即"科室 id"；约 266/372 行用于主治医生筛选，782 行 `getZuZhiById` 取科室负责人）。
  - 保存直接用 `yiLiaoZuId`（约 589 行），保存链路无需改。
- 后端 `df-mic-jichufw`：`mic-gy-jichufw/.../zuzhijg/repository/impl/GyYiLiaoZuCyDslRepositoryImpl.java` 的 `findPageZhiGongYiLiaoZu`
  - join `gy_yiliaozucy → gy_zuzhidy(on yiLiaoZuId = zuZhiId) → gy_yuanqu`，**无 order by**，投影不含 `shangjiid`/`shunxuhao`。
  - 调用链：`ZhiGongGlServiceImpl` → `YiLiaoZuCyServiceImpl` → repository；HTTP `/gy-jichufw/zhiGongGl/getPageZhiGongYiLiaoZu`。
- 职工资料—医疗组维护：`df-web-zhushujugl` 的 `src/pages/yongHuQx/zhiGongGl/yiLiaoZuTab.vue`（经 `zhiGongGl.vue:647/672` 挂载，路由 `src/router/yongHuQx/index.js:30`）；现有列只有医疗组/组内角色/开始时间/操作，保存走 `/gy-jichufw/zhiGongGl/saveYiLiaoZuCy`。

## 三处"修改主治医生"弹窗（2026-10-27 逐行取证）

- `df-web-zhuyuanysz` 两个 `xiuGaiZhuZhiDialog.vue`（`src/pages/bingRenTabs/bingAnShouYeNew/children/` 与 `src/pages/bingRenTabs/bingAnShouYe/children/`，两文件内容一致）：同样调用 `getPageZhiGongYiLiaoZu({pageIndex:1,pageSize:9999,zhiGongId})`；`watch.visible` 打开时把 `patient` 深拷贝到 `data`，并以 `data.yiLiaoZiD`/`data.yiLiaoZm`（患者既有医疗组）作为第二/三参调用 `handleZhuZhiYsChange`；既有值分支 `if (!!id && !!Mc)` 写 `data.yiLiaoObj`，否则 `list[0]`；提交取 `data.yiLiaoObj.yiLiaoZuId`，`yiLiaoZiD` 必填。当前科室取 `this.patient.dangQianKsId`。
- `df-web-zhuyuanhsz` `dialog/xiuGaiZhuZhiYs.vue`：`created()` 用 `props.data`（菜单 handler 传入的病人行，含 `dangQianKsId`）调 `handleZhuZhiYsChange`，接口与 `pageSize:9999` 同上。
- **既有缺陷（实施 D3 时必须一并修）**：`xiuGaiZhuZhiYs.vue` 的既有值判断写成 `(id !== null || id !== '') && (Mc !== null || Mc !== '')`，两个 `||` 恒为真——空串/空医疗组患者被当作"已有值"保留 `{yiLiaoZuId:'',yiLiaoZuMc:''}`，默认分支永远不执行。正确判据是"去空格后 id 非空"。
- 4 处入口（入科 DrawerRuKe + 上述 3 个弹窗）按用户裁决 D1 统一规则；`df-web-pishisy` 两处不取 `list[0]`，本期不改，但共享接口加排序后展示顺序变化仍须列入回归。

## 数据模型（152 环境 df_his 实测，2026-10-27；组织表在 df_zhushuju，住院病人表在 df_jj_zhuyuan）

- `gy_yiliaozucy`（表注释"公用_医疗组2"= 医生-医疗组关系行）：`yiliaozucyid, yiliaozuid, zhigongid, xiugairen, xiugaisj, zuneijs, kaishisj, chuangjianren, chuangjiansj, tenantid`，主键 `(yiliaozucyid, yiliaozuid, zhigongid)`。**改造前没有 shunxuhao**（DFHIS-32852 起新增 `integer` 可空列，需先执行数据脚本；存量值仍为空，按 `nulls last` 处理）。
- `gy_zuzhidy`（组织节点，schema `df_zhushuju`）：有 `shangjiid`（上级ID，默认值 `'0'` 是根哨兵，不是所有医疗组都能命中有效上级）与 `shunxuhao`；`zuzhilx`：1 科室、2 护理单元、3 医疗组。医疗组挂在科室节点下 → 医疗组 `shangjiid` 即科室 id，可与 `dangQianKsId` 直接比较（依据：组织维护页 `df-web-zhushujugl/src/pages/yuanQuKs/zuZhiGl/keShi.vue` 注释"科室和医疗组是上下级关系，不可能是平级关系"）。
- 152 样本（2026-10-27 只读 SQL）：`gy_zuzhidy` 中 `zuzhilx='3'` 且上级可匹配的医疗组共 18 个，上级 **18/18 均为科室(1)**；住院病人表 `zy_bingrenxx` 共 1398 行，`dangqianksid` 非空 1398，按 id 关联 `gy_zuzhidy` 后 **1398/1398 均为科室(1)**。结论：该院数据下"医疗组上级科室 = 患者当前科室"可命中；但这是内连接样本，不代表全库/其他院区（`shangjiid='0'` 的组未纳入）。
- **schema 易错点**：`zy_bingrenxx` 属于 **`df_jj_zhuyuan`**（表注释"住院_病人信息"，主键 `bingrenzyid`），不在 `df_zhushuju`；直接写 `df_zhushuju.zy_bingrenxx` 会 not_found。`dangqianksid` 为 `varchar(50)`，`gy_zuzhidy.zuzhiid` 为 `varchar(20)`，跨 schema、无外键——只是"可能业务关联"，SQL 能命中不等于契约级外键；`zy_bingrenxx` 另有 `yiliaozid`/`yiliaozm` 表示患者归属医疗组，统计医疗组分布应改用它而不是 `dangqianksid`。
- 取证通道：本机无 `psql`，用 his MCP `query_live_table_schema` / `query_live_table_schema(table, column)` 查实表；读结果注意 `evidence_scope`——`catalog_verified=true` 只代表列存在，不代表存量值已抽样。需要行数/分布时 `run_readonly_sql` 若报 `Error POSTing to endpoint`（工具侧不可用，不是 SQL 错），可退到 `dfhis_agent_chat` 传**只读 SQL** 并明确"给实际数字、缺权限直说不要猜"；单次常超 120s，且即使 `timeout_seconds` 设 900，客户端也会在 120s 时把调用转入后台任务，要等完成通知再取结果（不要重复发问）；拿到的数字再与 schema 交叉核对。

## 决策陷阱（DFHIS-32852 实证）

1. **需求原文点名的表/字段可能不存在于实表**。原文写"医疗组成员表 gy_yiliaozucy 增加 shunxuhao"，但 152 实表无该列；而组织节点表 `gy_zuzhidy` 本就有 `shunxuhao`。写 PRD/DDL 前先查实表，别按需求原文直接出 `add column`。本轮讨论（round5/6）已按需求原文收敛为 **`gy_yiliaozucy` 新增 `shunxuhao`**，不再复用 `gy_zuzhidy.shunxuhao`；round6 已返回 `ready_to_build` 并按此实施。
2. **两种顺序号语义不可由实现方裁决**：`gy_yiliaozucy` 上 = "每个医生对自己的多个医疗组排序"（关系级）；`gy_zuzhidy` 上 = "组织节点全局排序"（会影响组织树/其他列表）。二者影响面不同，属于产品/数据 owner 决策；讨论结果为 `needs_clarification` 时必须保留未决项，不得用"需求原文写了"当裁决依据，也不得多数票通过。本轮已收敛到 `gy_yiliaozucy`（见陷阱 1），此条保留用于识别后续再次摇摆。
3. **排序变化有静默影响面**：同一接口还被 `df-web-zhuyuanhsz/.../ChuangWeiPai/dialog/xiuGaiZhuZhiYs.vue`、`df-web-zhuyuanysz/.../xiuGaiZhuZhiDialog.vue`（两处）使用，均按 `list[0]` 或返回顺序取默认——这 3 处加上 `DrawerRuKe` 即 D1 的 4 处统一入口。`df-web-pishisy/.../xiuGaiRuGuanXx.vue` 与 `RuKeFrom.vue` 经 round3 代码核对**不取 `list[0]`**，本期不改，但共享接口加 `ORDER BY` 后其展示顺序仍可能变化，必须列入回归。
4. **共享契约**：`DTO_GY_YiLiaoZuCy` 在共享 `df-his-api/mic-gy-jichufw-api`（业务仓内同名 api 模块 `compile project` 已注释，是废弃副本）。加字段须发 `com.df.cbhis:mic-gy-jichufw-api:3.0.0-SNAPSHOT` 并记录发布/调用方编译计划，规则见 `dfhis-shared-api-contract`。
5. **讨论模型会给出互相矛盾的实表结论**：DFHIS-32852 的 research 说 `gy_yiliaozucy` 没有 `shunxuhao`、应复用 `gy_zuzhidy`，architecture 主张新增列并出 DDL。列是否存在只能以实时 `pg_catalog`/schema_data 为准，调用方行为只能以仓库代码 grep 为准；讨论回执用来暴露缺口，不用来裁决事实，更不能用两票一致代替用户决策。

## 已裁决口径（2026-10-27 用户，按此实施；覆盖此前未决项）

- **D1 入口范围**：4 处入口统一套用新规则——入科 `DrawerRuKe` + 住院护士站 `xiuGaiZhuZhiYs` + 住院医生站两个 `xiuGaiZhuZhiDialog`。`df-web-pishisy` 两处不取 `list[0]`，本期不改。
- **D2 已有医疗组是否覆盖**：三处"修改主治医生"弹窗**仅空值套默认**，非空保留原值、不重算；入科抽屉维持"打开即按规则重置一次"（入科本身是尚未确定归属的场景）。
- **D3 "空"的判定**：null、undefined、空串（含纯空格）、对象存在但 `yiLiaoZuId` 为空，均算空并套默认；只有去空格后非空 id 才保留。
- **D4 医生无任何候选医疗组**：保持空，不写入脏 id。入科沿用"XX尚未维护医疗组"提示；护士站修改弹窗允许留空；医生站弹窗由原有"医疗组必填"校验阻断保存。
- **工程口径（讨论沿用，非用户裁决）**：顺序号 `nulls last` + 关系主键作次键；发布顺序 api → 后端 → 前端；`pageSize` 各入口均 9999（单医生全量）；`saveYiLiaoZuCy` 走 DTO→实体→JPA，新增字段即可持久化；默认值计算用同签名纯函数在两个前端仓各放一份，不抽跨仓包。
- **实现边界**：`xiuGaiZhuZhiYs` 只替换 `list[0]` 分支，不改"事件带 id/Mc"分支语义；其恒真判断按 D3 一并修（见上）。

## 实施与验证状态（2026-10-27 已交付开发测试，待环境验收）

round6 返回 `ready_to_build` 后派发 implementation worker，独立测试首轮判 FAIL（6 项必测通过，但发现 M1：换医生后沿用上一位医生的医疗组），修复后复测通过，五仓已推送、分支均为 `feature-DFHIS-32852`：

- `df-his-api` `c9f1393f`：`DTO_GY_YiLiaoZuCy` 新增 `shunXuHao`(Integer) 与 `shangJiId`(String)。
- `df-mic-jichufw` `840321279`：实体 `GY_YiLiaoZuCy` 加 `shunXuHao`、DO 加两字段；`GyYiLiaoZuCyDslRepositoryImpl#findPageZhiGongYiLiaoZu` 投影两列并 `order by shunxuhao asc nulls last, yiliaozucyid asc`；`docs/sql/DFHIS-32852.sql` 幂等加列（`integer`、可空、带注释）。
- `df-web-zhuyuanhsz` `29a38a65`：新增 `src/components/ChuangWeiPai/utils/yiLiaoZuDefault.js` 纯函数（`pickDefaultYiLiaoZu`/`pickMinShunXuHao`），`DrawerRuKe.vue` 与 `dialog/xiuGaiZhuZhiYs.vue` 调用（含 D3 恒真判断修正；该弹窗与 ysz 两个弹窗按 M1 加 init/change 入口隔离）。
- `df-web-zhuyuanysz` `41f983bb7`：两个 `xiuGaiZhuZhiDialog.vue` 各用本仓同构纯函数，不抽跨仓包。
- `df-web-zhushujugl` `ca7be9c8`：`yiLiaoZuTab.vue` 增加"顺序号"列（数字输入、editableColumns、addRow 默认值）。

已取得的验证证据（可复跑）：

- 纯函数 node 断言覆盖单组、科室唯一命中、多条取最小、无命中回退、全空取首条、空科室、空列表、顺序号 0，以及 M1 场景（打开自动默认 → 改选新医生 → 结果必须为新医生候选）。
- `df-web-zhuyuanysz` 单测 13/13；两仓 util sha256 一致。
- 后端 `df-his-api` 安装 api 制品、`df-mic-jichufw` 强制重编译均 `BUILD SUCCESSFUL`；回读 jar 确认 DTO 含 `shunXuHao`、`shangJiId`。
- SQL 在临时 PostgreSQL 16 连续执行两次：第二次报"列已存在"即幂等成立，列类型/可空/注释回读正确。
- **`df-web-zhuyuanhsz` 锁 `@df_scope/df-utils@0.8.47`（已下架 404）无法 install/build**，该仓只用纯函数 node 断言 + 静态核对，交付时须如实标注这条限制，不得写成"前端构建通过"。

云效回写：评论 `23866544`；服务端/客户端/数据变更字段 append；状态 `开发测试`；负责人+唯一参与人 刘淼（`64f15a53b952f74d4f77277b`），回读通过。

发布顺序（交付评论已写明）：**先执行数据变更脚本 → 再发布 df-his-api 的 api 制品与 df-mic-jichufw → 最后发布三个前端包**。列不存在时后端新投影会直接报错，勿先发服务端。

## 返工教训：默认值必须区分入口（M1，DFHIS-32852）

- **错误做法**：把"打开弹窗套默认"和"用户改选主治医生后重算"当成同一条路径，统一走"已有值保留"分支。结果：打开时自动带出上一位医生的医疗组后，改选新医生时该值被当作既有值保留，保存会提交不属于新医生的医疗组。
- **正确做法**：给默认值入口加显式标志（`entry: 'init' | 'change'`）。`init` 且去空格后 id 非空 → 保留患者既有组；`init` 且为空、或 `change` → 一律按**新医生**候选重算。别靠"当前值是否存在"推断用户意图。
- **测试**：只测"打开时默认对不对"不足以发现此缺陷，必须覆盖 `打开自动带默认 → 改选医生 → 提交` 的组合路径。
- 附带两个易错点：id 比较统一 `String(x).trim()`（科室 id 可能是数字/字符串/带空格）；候选里找不到既有 id 时回填原名称或入参名称，不要写 `undefined`。

## 未决项（截至 2026-10-27 交付，接手勿当已验）

- 开发测试环境尚未执行 `DFHIS-32852.sql`、未发布后端与前端包，页面验收未做；接手先确认脚本已执行再发布。
- `dangQianKsId` 在 152 样本全为科室，但其他院区若存病区 id 需先映射；空值时按 D3/D4 兜底。
- `gy_yiliaozucy.shunxuhao` 的 DDL 已落 `docs/sql/DFHIS-32852.sql` 并写入云效「数据变更」字段；`com.df.cbhis:mic-gy-jichufw-api:3.0.0-SNAPSHOT` 的发布/调用方编译计划需在发布时确认。
- 共享接口加了 `ORDER BY`，`df-web-pishisy` 两处不改但顺序可能变化，回归清单里必须有它。

## 需求原文既定规则（供实现参照，与上文 D1-D4/工程口径冲突时以后者为准）

单组直接默认 → 多组按"上级科室=患者当前科室"过滤 → 命中多个取顺序号最小 → 无命中取全部组中顺序号最小 → 顺序号为空按 `nulls last` + 关系主键次键取第一条；职工资料—医疗组维护增加顺序号维护。三处修改弹窗按 D2 仅在无有效 id（D3）时套默认，入科抽屉仍打开即重置一次。

## 关联技能

- `dfhis-admission-dept-consistency`（入科链路不写科室的既有定界，常与本主题同单出现）
- `dfhis-zhushujugl-zizhi`（同仓 `df-web-zhushujugl` + `mic-gy-jichufw` 的本地 UI/build 验证配方）
- `dfhis-shared-api-contract`（契约发布口径）
- `dfhis-data-change-sql`（PG 幂等数据变更脚本写法）
