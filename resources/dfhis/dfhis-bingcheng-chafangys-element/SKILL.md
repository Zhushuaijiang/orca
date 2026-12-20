---
name: dfhis-bingcheng-chafangys-element
description: 设计、修改或评审 DFHIS 病区医生站病程记录「病程信息」弹窗所选医生落库并自动填入病历元素（查房医师姓名）时使用；也用于病程模板内置元素按名称绑定、修改病程记录标题、批量新增病程、导入病历、病历元素库登记元素、给 ws_binglijl 记录加列、DTO_WS_BingLiJl 加字段的相关需求或排障。触发词：病程记录、查房医师、查房医师姓名、主治医师元素没自动提取、病程信息弹窗、修改病程记录标题、批量新增病程、编辑抬头、bianJiTt、insertCourse、contentData、moBanXuanZe、selectBingChengXx、BingChengBase、updateBingChengMc、mb_zsk_shujuyuan、ws_binglijl、DTO_WS_BingLiJl、chafangysxm、ZSK_ZhuZhiYS、元素树双击插入。来源工单 DFHIS-33378（2026-12-02 多轮独立复审后续修完成，塔城市人民医院；已交付开发测试）。
---

# 病程记录「查房医师姓名」元素自动提取

口径以本文件为唯一来源。状态：**多轮独立复审后的最终版本已交付开发测试**（2026-12-02）；最终改法、提交与返工教训见文末「最终修法与复审教训」。初版交付不能作为最终基线。

## 适用场景

- 病区医生站写查房记录：模板选择后弹「病程信息」，选了医生，标题前面带上了医生姓名，但正文里的医师元素还是空的占位符（没自动提取）。
- 事后在「修改病程记录标题」里换了修改人，正文里的医师不跟着变。
- 同类可复用：给病程模板新增一个「取本次弹窗所选值」的内置元素；给 `ws_binglijl` 记录加列并让保存、列表自动贯通；在病历元素库登记新元素。

## 错误做法

- 字面理解「自动提取 = 数据绑定」，去新增 `mb_shujubd` 数据绑定行 + 动态查询 SQL：这个值来自本次弹窗选择、不在库里可查；每个环境都要配 SQL，每次打开文书多一次 Feign 调用。
- 只改模板，把「主治医师」换成别的现有元素：现有医师元素的值是患者的主管/主治医师，不是本次所选医生。
- 先发服务、后加列：实体加了属性而列不存在，该实体的所有查询都会报列不存在。
- 只重编 `lc-bingliku`、不重编 `winbff-jichufw`：BFF 透传的是共享 DTO 的旧快照，保存时新字段被丢掉。契约与快照排障见 `dfhis-shared-api-contract`。
- 改业务仓里废弃的 `*-api` 副本（工作区红线）；以主检出（hnxx 线）的前端代码为准（`getShuJuBdData` 在 RC 返回的结构与 hnxx 线不同，一切以 RC 基线为准）。

## 页面归属与现状链路（RC 基线实读，转录自需求合同）

- 页面所有者是 `df-web-zhuyuanysz` 的 `src/pages/bingRenTabs/bingLiWenShu/`；门诊医生站 RC 线没有同型弹窗；连续记录、文书流程没有医生选择。
- 四个入口共用「病程信息」：
  - 模板选择：`dialog/moBanXuanZe/index.vue`（`setTemplate`，665-703）；
  - 批量新增病程：`components/wenShuTree/batchAdd/selectBingChengXx.vue`（`handleSubmit`，232-309）+ `batchAdd/index.vue`；
  - 导入病历：`components/wenShuTree/index.vue`（`selectBingLiXx`，1103-1125）；
  - 修改病程记录标题：`dialog/updateBingChengMc.vue`（76-131）+ `js/BingChengBase.js` 的 `updateBingChengMc`（2013-2050）。
- 根因（代码层）：医生下拉 `props {key:'ZHIGONGID', value:'ZHIGONGXM'}`，选中后整行进 `formData.yiSheng`，但只在模板类型「编辑抬头」`bianJiTt=1`（或未定义走默认分支）时把 `ZHIGONGXM` 拼进标题，医生 ID 被丢弃；记录没有对应列；修改标题弹窗只回姓名。
- 保存链按名拷贝：前端 `getBaoCunSJ` 深拷贝整条记录提交 → `winbff-jichufw/bingli/saveBingLiJl`（BFF 原样透传共享 DTO）→ `lc-bingliku` `BingLiJlController.saveBingLiJl` → `ConverterUtil.beanConverter(DTO, DO)` → `beanConverter(DO, 实体)` → `bingLiJlRepository.save`；批量新增 `saveBingLiJlList` 直接 `beanConverter(DTO, 实体)`。版本链保存：旧行作废、插新行。
- 列表 `getBingRenBlJl/getBingLiJlByConditions` 用 `DfProjections.bean(DTO, 实体根, ...)`：实体加属性即自动带出，服务层、仓储不用改（先例 DFHIS-30220 给 `ws_binglijl` 加 `waiBuId/laiYuan`，提交 `a0f4b344`，只改共享 DTO + DO + 实体）。

## 病程内置元素按名称绑定机制

- 插入病程：`BingChengBase.selectTemplate` → `addBingLiJlRecord` → `bingLiByMoBanID` → `showMbKjNR` → `showMoBanYeMeiNR`（827-942）：`contentData = [{name, text}, ...]` 加数据绑定结果后交给 `insertCourse`，按元素名称填值。「病程标题 / 记录时间 / 病程时间」就是前端直接提供的三个内置元素。
- 打开未完成病程（`wenshuzt===0`，`xianShiBingChengJL` 471-587）每次都重绑；已完成的不重绑。
- 「修改病程记录标题」现状只改内存记录与文档，随下一次保存落库，不触发即时保存（对「病程标题」元素同样如此）。
- 已运行期证实（DFHIS-33378 交付轮）：真实 RichEdit 里同一病程插入两个「查房医师姓名」元素后按名绑定，两个元素都被填入同一姓名（`fieldCount=2`，读回值一致），同名多元素可被一次绑定。

## 病历元素库与设计器

- 元素库是 `df_bingli.mb_zsk_shujuyuan`。152 现网「主治医师」`xiangmudm=ZSK_ZhuZhiYS`，文本型系统元素（`xitongbz=1`），同目录还有「主管医师」「住院医师」。
- 模板设计器 `df-web-mobanbjq` 的 `moBanWh/compoments/editorDesign.vue`（RC 388-420）只能从元素树双击插入：`inputFields.create(pos, {code: xiangmudm, name: xiangmumc, ...})`。**必须先登记元素**，模板维护人员才能把它放进病程模板；医院模板换成新元素属实施配置，不是代码交付物。

## 方案口径（决策台账 D-01 至 D-07）

1. **记录加两列**：`df_bingli.ws_binglijl.chafangysxm varchar(200)`（查房医师姓名）、`chafangysid varchar(50)`（查房医师ID），均可空。列类型口径取 152 现网同类列：姓名类 `jilurenxm/xiugairenxm/shenherenxm` 均 varchar(200)，ID 类 `jiluren/xiugairen/shenheren` 均 varchar(50)。实体、DO、共享 DTO 用同名驼峰属性 `chaFangYsXm`、`chaFangYsId`。
2. **元素登记**：「查房医师姓名」登记为系统文本元素，与「主治医师」同目录同属性，幂等 insert；运行期按元素名称绑定，不新增数据绑定服务或动态查询 SQL。
3. **绑定条件**：只有医生姓名被拼进标题时（`bianJiTt=1` 或默认分支）才保存并绑定；`bianJiTt=0/2` 医生不可选，两列为空、不绑定，避免把上一个模板残留的选择带进不该带医生的病程。
4. **修改病程记录标题**：沿用「随保存落库」的现状语义，只新增「重绑该病程内全部查房医师姓名元素 + 更新记录两字段」；弹窗 `props.key` 要改成 `ZHIGONGID` 才能拿到 ID；清空修改人则元素与两列一并清空。
5. **契约先行**：先改共享仓 `df-his-api`（`dev`）`mic-lc-bingliku-api` 的 `DTO_WS_BingLiJl`，发布 SNAPSHOT 后消费方重新编译。
6. **导入病历**：复用同一「病程信息」弹窗，保存两列，并在弹窗分支内把第 0 节全部「查房医师姓名」元素重绑为本次所选医生；只落字段会让完成态导入的正文仍保留源记录医生。
7. **范围**：只限病区医生站；「选择历史病历」新增病程的路径不选医生，不改；不改保存时机，不新增参数和开关。

**上线顺序硬约束**：数据变更（加列 + 元素登记）→ 发布 API 快照 → 发布 `lc-bingliku` 与 `winbff-jichufw` → 发布前端 → 模板放置元素。

## 验收矩阵（写测试前对齐）

| 场景 | 期望 |
| --- | --- |
| 模板选择选医生（`bianJiTt=1`） | 标题为「医生 + 模板名」，`chaFangYsXm/chaFangYsId` 为所选值；`bianJiTt=0/2` 时两字段为空 |
| 批量新增、导入病历的病程信息弹窗 | 弹窗结果带两字段；待保存 DTO 两字段为所选医生，非病程类型为空 |
| 新增病程绑定元素 | `insertCourse` 收到的 `contentData` 含 `{name:'查房医师姓名', text:姓名}`；未透传医生时不含该项 |
| 打开未完成病程重绑 | `wenshuzt=0` 且 `chaFangYsXm` 非空时提供绑定项；姓名为空或 `wenshuzt≠0` 时不提供 |
| 修改病程标题换人 | 节内多个同名元素全部设为新姓名，「病程标题」仍被设置，记录两字段同步更新；清空修改人则元素与两字段清空 |
| 兼容 | 模板无该元素、未选医生、历史病历路径、连续记录、文书流程行为与现状一致 |
| 后端 | 真实 Hibernate + H2 下列 `chafangysxm/chafangysid` 往返一致；保存链按名拷贝到实体；共享契约候选 `javap` 能看到四个 getter/setter |
| 数据变更脚本 | 任意已含「主治医师」元素的环境执行两次均成功，两列存在、元素恰 1 行 |

## 本地验证注意

- 主检出 `df-web-zhuyuanysz` 当前在 hnxx 线（`release_2.15.3_hnxx_260122`），`node_modules` 按 hnxx 线安装（vue 2.7.14）；RC 锁 vue 2.6.12 且缺 `@df_scope/df-bui`，jest 需 mock 该模块。基线文件要先导出到任务目录再核对。
- 测试形态：纯函数用 `node:test`，方法与组件用 jest（真实方法 + mock 依赖）；数据变更脚本在本地 PG 执行两次验幂等。
- 本机 JDK 8（`~/.local/bin/gradle` 封装 Gradle 6.8.3）、JDK 11 可用；沙箱内 `df-his-api`、`df-mic-bingliku` 能否离线 Gradle 构建尚未探测。

## 关联技能

- `dfhis-wenshu-tree-bottom-clip`：同一页面（`df-web-zhuyuanysz` 病历文书 `BingLiWenShu` / `WenShuTree`）的布局裁切与无 Jest 仓的样式回归写法。
- `dfhis-shared-api-contract`：共享 DTO 加属性的契约仓归属、快照发布与消费方重编。
- `dfhis-data-change-sql`：加列 DDL 与元素登记 insert 的数据变更字段写法。
- `dfhis-cross-app-patient-context`、`dfhis-richedit-qiankun-sandbox`：病历文书跨应用打开与编辑器空白类问题。

## 证据与边界

- 来源：工单 `DFHIS-33378` 的 `PRD_AND_CODE_ANALYSIS.md`、`CONTINUITY.md` 及最终仓内源码。2026-12-01 初版交付后，多轮独立复审又用边界样例打回；以下只认 2026-12-02 最终提交。
- 最终提交：df-web-zhuyuanysz `feature-DFHIS-33378` = `b183bffccd81019dfbf9790200e0ac7b3bce1e04`；df-mic-bingliku 同分支 = `0b3397e59fbaebc9e9b38ebebc9b577e19993fca`；df-his-api `dev` = `34c2e710de70e5bcf9eede572ffdbfe32e864d9e`。初版 `0a187a9e5` / `9dc3b337` 及中间提交均不是最终基线。
- 最终云效交付评论为 `24701199`。测试环境执行 SQL、部署 lc-bingliku/winbff-jichufw 与前端后的医院整链 UI 复验仍未完成；塔城模板放置新元素属实施配置。
- F3/F4 属基线既有交互，F7 受历史病历 BFF DTO 契约限制，不在本需求擅自扩大处理。

## 最终修法与复审教训

前端保留 `js/chaFangYs.js` 统一取值与绑定；模板选择、批量新增、导入、新增记录、打开未完成病程、修改标题均透传结构化医生。后端仍是共享 DTO、DO、实体各加 `chaFangYsXm/chaFangYsId`，服务层、仓储和 BFF 不另写映射；数据变更只保留 PostgreSQL 脚本。

| 场景 | 已证实会导致返工的错误做法 | 最终正确做法 |
| --- | --- | --- |
| 修改病程标题 | 用 `indexOf(模板类型名)`、固定姓名长度或字符串前缀直接拆标题；打印名与类型名不同就会清空医生或残缺标题 | 优先使用已存结构化医生。旧记录两列为空且原标题不能可靠对应当前模板打印名/类型名时，显示完整原标题，让书写人确认不含医师的病程名称；同一模板后缀可提供建议，取消则不写记录 |
| 无操作、同名换 ID、模板无对应元素 | 只比较姓名或只监听正文元素变化；同名换 ID、纯元数据变化会漏保存，无操作也可能新增版本 | 医生变化同时比较姓名和 ID；无变化直接返回。纯元数据变化也设置行级 `chaFangYsDirty` 与文档 modified，即使模板没有「病程标题」和「查房医师姓名」元素，保存、关闭和打印仍能识别 |
| 较早保存回执与较新的医生修改交错 | 任一保存成功就 `resetAllCourse` 清全局 modified；较晚修改仍在待保存列表，关闭守卫却显示未修改 | `isModify()` 同时读取文档 modified 和每条记录的 `chaFangYsDirty`；回执只在姓名、ID 仍与当前行一致时清除该行脏标记。必须测「旧请求晚回、新修改先到」及第二次成功后的解除 |
| 导入病历 | 只把两个新字段放进记录，不重绑正文 | 弹窗分支内重绑第 0 节全部「查房医师姓名」元素；导入按完成态保存也不能留下源记录医生 |
| 元素登记 SQL | 只要同码同名的作废行存在，`NOT EXISTS` 就跳过插入；末尾查询又把作废行算作成功 | 判重和回读都限定本租户、系统元素且未作废。存在匹配的作废行时只恢复它并保留原主键和已配置属性，否则新增；真实 PG 分别跑「恢复」「新增」两条分支各两次 |
| 评审与验收 | 首轮合同、流水线双审和构建全绿就结案，只测正常新增路径 | 把每次独立复审的原始边界样例保留为回归，在同一最终提交上证明修前失败、修后通过，并复跑 lint、构建、SQL 实跑和原独立复审脚本；新增问题继续走修订计划，不在交付仓手改绕过 |

**最终验证基线**：合同 47/47、本单 Jest 11/11、Node 7/7、后端 4/4、lint、前端生产构建通过；PostgreSQL 16 两条元素登记分支各执行两次均幂等。全量前端 974 通过、8 失败，失败集中在 `dfaiInpatientSavedEventPath` 与 `antimicrobialApprovalLevel`，未修改基线同样失败，不能写成「全量测试全绿」。真实 Vue/DF UI 弹窗配模拟职工目录验证了确认、取消、手输路径，不等同医院端到端。

**其他复用坑**：
- 本地 dist 静态服务必须代理 `/api` 到真实网关，并确认接口返回 JSON；只做 SPA 回退会让接口收到 HTML，页面表现为「暂无数据 + 提示 undefined/服务错误」。
- Playwright 里给 `evaluate` 传「字符串函数 + arg」参数不生效，目标值要内联进表达式字符串。
- df-web-zhuyuanysz RC 构建有 Vue 版本守卫：用其它线的 node_modules（Vue 2.7.14）会被拒绝，必须按 RC 锁文件安装依赖。
- his-deliver 计划若没给正确标识符和真实 import 样例，编码模型会反复猜错（本次 `DfProjections` 包名连错两轮）；评审发现测试被弱化时，应修计划补上下文，不是继续让模型猜。
