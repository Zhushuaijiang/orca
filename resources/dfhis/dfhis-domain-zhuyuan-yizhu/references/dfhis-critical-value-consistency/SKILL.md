---
name: dfhis-critical-value-consistency
description: 设计、修改或评审 DFHIS 危急值查看、接收、处理、超时重发、同报告自动同步、平台/LIS 推送接收与重复推送作废去重、右下角弹框消息撤销/同步处理后不关闭、危急值病人统计列表 JOIN 链路、统计导出漏接收医生/接收时间及 jyjc_weijizhi 查看/处理字段一致性时使用；覆盖参数“危急值_相同报告危急值自动同步危急值处理内容”、医生/护士双链路、超时清空副作用、统计列表数据不全/明细打不开和责任人防改写。触发词：危急值弹框重复、已作废危急值仍显示、推送危急值、作废危急值、撤销弹框消息、危急值消息同步处理、界面消息没有同步关闭、危急值统计、危急值病人统计、统计导出缺列、接收医生接收时间导出缺失、统计列表缺行、病历记录时间。
---

# DFHIS 危急值闭环一致性

处理危急值需求时，不要把“查看同步”“处理同步”和“超时重发”视为同一条链路。先分别核验入口、批量 ID 范围和最终持久化字段，再决定落点。

## 已验证口径

- 核心表：`jyjc_weijizhi`。
- 参数：`危急值_相同报告危急值自动同步危急值处理内容`；代码常量为 `Params.WJZ_ZDTBWJZNR`。值为 `1` 时，同一 `baoGaoDanId` 的未作废危急值参与同步；关闭时只处理当前记录。
- 医生处理字段：`huiFuYsId`、`huiFuYsXm`、`yiShengClNr`、`yiShengHfSj`、`yiShengClFs`。
- 医生查看/接收字段：`yiShengCkSj`、`chaKanYsId`、`chaKanYsXm`。页面“接收医生、医生接收时间”依赖这组字段，不等同于回复字段。
- 护士字段是独立链路：`huShiCkSj/chaKanHsId/chaKanHsXm` 与护士处理、接收字段不得误用医生口径。

## 修改检查

1. 在 `df-mic-cdr` 当前代码中同时追踪 `WeiJiZhiServiceImpl#huiFuWeiJiZhi`、`#chaKanWeiJiZhi`、超时重发入口及 `WeiJiZhiDslRepositoryImpl` 对应方法；历史提交或索引命中只能作为候选证据。
2. 医生查看三字段应由实际查看/接收入口建立。医生处理只能更新处理字段，不得无条件把已有 `yiShengCkSj/chaKanYsId/chaKanYsXm` 覆盖成处理医生；否则会把真实首次接收人改写。只有产品明确存在“未查看即可直接处理”且要求补接收人的场景时，才能对空值做条件补齐，并需单独验收不覆盖已有值。
3. 现有查看入口仅在 `yiShengCkSj` 为空时写入，参数为 1 时已由 DFHIS-24289 同步同报告未作废记录。首次查看一旦形成接收审计，后续查看、处理和超时重发都不得让字段重新变空或换人。
4. 参数关闭、单条处理、已作废排除以及护士处理分支必须保持现有兼容行为。
5. 若仅需内部持久化已有字段，不扩展项目本地 `mic-cdr-api` DTO/Req；确需契约变化时按 `yunxiao-requirement-archiver` 红线从共享 `df-his-api` 开始并给出发布/调用方编译计划。

## 超时重发副作用

- `WeiJiZhiServiceImpl#sendCsWcLWjzList` 会在发送超时消息后调用 `WeiJiZhiDslRepositoryImpl#updateChuLiCsTzSjByIdListAndTzSj`。DFHIS-32166 重打开时确认，该 Repository 更新除写 `chuLiCsTzSj` 外，还会把 `yiShengCkSj/chaKanYsId/chaKanYsXm` 清空。
- 典型缺陷路径：医生在临近超时时打开危急值并留下查看人/时间 → 随后超时重发清空三字段 → 再处理时页面出现接收医生/接收时间为空，或被后续查看者占用。
- 只在处理入口重新补写三字段属于结果兜底，不能替代对超时清空副作用的根因处置。修改前必须确认超时重发为何需要清空、消息重发是否真正依赖这些字段；若无必要，应保留已产生的接收历史。

## 推送接收与作废消息撤销链路（DFHIS-32667，2026-09-30 洛宁）

- 链路：LIS/平台推送危急值 → `df-mic-waibujk` 接收转调 `df-mic-cdr` → `WeiJiZhiServiceImpl#saveWeiJiZhi`（全部 4 个推送入口都收敛到这里）。重复推送时按 `baoGaoDanId`+检验项目命中未作废旧记录：逐条作废旧记录、插入新记录（新 `weiJiZhiId`）。
- 缺陷模式：作废旧记录只改库、不撤销前端右下角弹框消息，平台每重推一次，医生站就多残留一条已作废弹框（既有撤销只存在于“危急值取消”链路 `zuoFeiWeiJiZhiByWeiJiZhiWbIds`）。排查“弹框重复/已作废仍显示”先查平台是否重复推送 + 作废分支是否撤消息。
- 正确做法：在作废循环后调用与取消链路同构的撤销——`dfMessageServiceApi.sendXMessageByYwZjId(MessageTypeEnum.HEYANWEIJIZHI.getMessageType(), weiJiZhiId)` 销毁弹框 + `dfMessageServiceApi.deleteMessage(weiJiZhiId)` 清消息记录，逐条 `.orElseThrow()` 保证失败可见。
- 未处理判定口径：`yiShengClFs` 为空或 = `WeiJIZhiYiShengClFsEnum.WEICHULI`(0)，且 `huShiClBz` 为空或 = 0（空值视同未处理，与查询条件 `yiShengClFs.eq(0).or(isNull)` 对齐）；已处理记录不撤，保留消息历史审计。

## 同报告同步处理后界面消息不关闭（DFHIS-33242，2026-11-22，15.3 已交付）

- 不要只在 `df-mic-cdr` 查处理范围。当前 15.3 `huiFuWeiJiZhi` 已对实际同步 ID 逐条 `setMessageFinished2` + `sendXMessageByYwZjId2`；后端发送关闭通知不等于右下角 UI 已消失。
- UI 真实所有者是 `df-web-main`：`portal/view/index.vue` 挂载 `hintView` 并混入 `msgMixins.js`，不是病区医生站子应用。`handlerReminder` 接收 X3 时有两种时序：回复弹窗打开时，`isWeiJiZhiCurrentKeShiBingQuMessage` 调 `handlerDealWith` 后提前返回，跳过按 `yeWuZjId` 删除；弹窗关闭时虽 splice 主 `messageList`，却未调用 `hintView.handlerList`，而子组件另有自己的 `list`，非 deep watch 不会可靠同步同引用数组。
- 正确修法：收口 X 消息删除方法，按“原分类 + yeWuZjId”精确删除并主动刷新 `hintView`；弹窗打开分支也先调用该方法，再继续原 `handlerDealWith`，不能为修消息残留而删掉打开弹窗所需的 X3 通知/刷新链。
- 验证门：用真实 `handlerReminder` 先分别复现“打开时不删”和“关闭后不刷新”，再覆盖乱序处理最下方一条、同报告全部关闭、无关消息保留及弹窗通知仍到达。本单修复前 2 个新场景均红，修复后 notice 9/9、message-center 28/28、完整单测和生产构建通过；远程 Docker Chrome 使用真实 hint-view + 最终 msgMixins 的两时序场景通过。证据为本地/沙箱合成消息与手工 X3 通知，不替代部署后的真实报告验收。
- 交付：`df-web-main` `feature-DFHIS-33242@3e127a91`（基线 `release_2.15.3_250515`），无需改后端、共享回复组件、契约或数据。可复用脚本见 `dfhis-e2e-reuse` 本机 keepers DFHIS-33242 行。

## 验证门禁

- 聚焦单测直接调用真实 Repository/Service，验证超时更新只写 `chuLiCsTzSj`、医生处理字段清单不包含查看三字段、批量 ID 条件以及护士分支回归。
- 验收数据至少覆盖：参数开/关、同报告两条以上、临近超时先查看后触发超时重发、超时后再处理、后续另一医生查看、已作废记录排除。
- 页面验收必须分别确认真实处理医生与真实首次接收医生；接收时间非空，超时重发、处理和后续查看均不改写首次接收审计。
- 重复推送作废弹框：未处理旧记录必须销毁弹框并删除消息；已处理不撤销；首推不发 X 消息；新弹框 ID 与旧 ID 隔离。

## 字段大小写双契约陷阱（weiJIZhiNr vs weiJiZhiNr）

- 共享危急值回复弹窗 `df-web-yewugymk/src/components/weiJiZhiCl/dialog/bingRenXx.vue` 有两类数据源：危急值处理链路（df-mic-cdr `DTO_JyJc_WeiJiZhi`）返回 `weiJIZhiNr`（大写 Z）；病历质控危急值统计（df-bff-binglizk `DTO_WeiJiZhiBr`，经 `$yewugymk.openWeiJiZhi` 钻取）返回 `weiJiZhiNr`（小写 z）。
- 单侧改大小写必破另一侧：DFHIS-30469（29f47ed3）改小写修好统计、弄坏处理弹窗，引发 DFHIS-32416（2026-09-09）；统一由 `src/utils/weiJiZhiNrText.js` 大写优先、小写兜底。
- 改危急值相关字段显示时，先确认当前入口的数据来源 DTO 是哪一个，禁止凭单一入口截图断言字段名。

## 危急值病人统计列表：JOIN 链路与作废丢行（DFHIS-32808，2026-10-20 黄岩三院，已交付）

- 链路：df-web-binglizk `bingRenCx/weiJiZhiBrTj.vue`（路由 `/bingRenCx/weiJiZhiBrTj`）→ BFF `getWeiJiZhiBrTj` → df-mic-binglizk `LinChuangYwDslRepositoryImpl#getWeiJiZhiBrTj`（同仓 `getWeiJiZhiBr` 无 JOIN，可作条数对照）。
- JOIN 链（DFHIS-30469 为"病历记录时间/签名时间"两列引入，本单是同页面继 32416 后第三次回归）：`V_JYJC_WeiJiZhi qw` leftJoin `V_WS_ShenQingDanJlDy qwsqd` ON `qw.weiJiZhiId = qwsqd.shenQingDanId`，再 leftJoin `V_WS_BingLiJl` ON `qwsqd.bingLiJlId`，select 取 `jiLuSj→bingLiJlSj`、`qianMingSj→bingLiQmSj`。这两列页面在展示，不能为省 JOIN 直接删。
- 反直觉口径：危急值类型的申请单对应记录，其 `shenQingDanId` 字段存的就是 `weiJiZhiId`（申请单对照弹窗 `shenQingDanDy/index.vue:217-222` 类型→ID 字段映射表 `'危急值': 'weiJiZhiId'`）。按字段名直觉假设"申请单ID 只存申请单ID"会读错 JOIN 语义。
- 缺行根因：`qwsqd.zuoFeiBz`（未作废 or null）过滤写在 WHERE——LEFT JOIN 右表条件进 WHERE 等价 INNER，"对应记录全部已作废"的危急值整行丢失（HAR 实测三月窗口 30+ 条只回 8 条，幸存 8 条全有病历时间、无重复，互证）。作废来源：删除病历时 `zuoFeiList` 把该文书对应记录全部作废（`BingLiJlServiceImpl` ~:850-900）。修复方向：过滤移入 ON（先例 `.on(a.eq(b).and(cond))`，`YiZhuZxDslRepositoryImpl:3527`）。
- 一对多风险：`V_WS_ShenQingDanJlDy` 的 @Id 是 `shenQingDanDyId`，JOIN 键 `shenQingDanId` 非主键；放宽过滤前必须先裁决一对多时病历时间取哪条（最新/最早），否则统计列表出重复行。
- 明细打不开 bug：`weiJiZhiBrTj.vue:475` 传 `weiJiZhiId: row.yeWuZjId`，但统计接口 DTO（`DTO_LCZY_WeiJiZhiBr`）无 `yeWuZjId`、有 `weiJiZhiId`——应传 `row.weiJiZhiId`。
- 关联结构验证用代码实体类 @Table/@Id；152 实时库 ZK 视图实存（2026-11-03 实证 `df_yiliaogl.v_zk_jyjc_weijizhi`，69 列，relkind=v）——旧记录"152 无 ZK 视图"是大小写/schema 未折叠误判，教训见统计导出节。
- 状态（2026-10-20 三审更新，覆盖二审"未交付"口径，本单已交付闭环）：双仓 hotfix-DFHIS-32808 已推送——df-mic-binglizk `1a88bbcd`、df-web-binglizk `3971f28`（基线 RC_2.16.1_250514，远端 ls-remote 核验一致）；E2E 第 20 跑 PASS（152 在线壳 qiankun 灰度集成，可复用脚本与登录链要点见 `dfhis-e2e-reuse` keepers DFHIS-32808 行，口令值只在 `~/.dfhis-e2e-env`）；后端 gradle 编译 + 新单测 1/1、前端 43/43 + lint + build + ui-review 全绿；harness 门禁另存在 results.xml 格式缺口（见 `his-workflow-harness`）。云效已回写并读回验证：评论 `23721964`、3 张裁剪附件、客户端/服务端变更与数据变更=无（--append）、移交杨国栋、状态开发测试。剩余开放环仅 D-003：其前提"152 库无 V_ZK_* 视图"已于 2026-11-03 消除（视图实存于 df_yiliaogl schema），同窗口条数对比可直接在 152 做，无需等黄岩三院现场库。

## 危急值病人统计：急诊 0 的全部/门诊口径（DFHIS-33072，2026-11-06 镇平，代码已交付）

- 症状与规则：`menzhenzybz=0` 是急诊，急诊归门诊；不选门诊/住院（全部）必须查 `0/1/2`，仅门诊查 `0/1`，仅住院查 `2`。页面仍只有门诊、住院两个复选框，不要为了表达急诊另加第三个选项。
- 当前 RC 回源链路：`weiJiZhiBrTj.vue` -> `POST /lc-binglizk/bingRenCx/getWeiJiZhiBrTj` -> `BingRenCxServiceImpl` -> `LinChuangYwDslRepositoryImpl#getWeiJiZhiBrTj`，是页面直连 mic，不要沿用旧 BFF 候选直接改仓。打印取数与 `weiJiZhiBrTjExport` 均复用该查询。
- 缺陷形态：全部只 `in(1,2)`、门诊走 `eq(1)` 会把急诊排除。最小修复是在 Repository 将全部改为 `in(0,1,2)`、门诊改为 `in(0,1)`，住院与空类型不变；不改 DTO/Req/Feign、页面或数据。
- 验证与边界：feature-DFHIS-33072@30ed9645 已推送；真实 Repository 条件单测 4/4（全部/门诊/住院/空类型），Hibernate + H2 合成数据主查询 3/3（分别返回 0/1/2、0/1、2），模块 295 例全绿。镇平在线接口/UI 未验收，不能把本地结果写成现场已恢复。

## 危急值病人统计导出：入口、列顺序与日期格式（2026-11-03，代码已推送）

- 场景：同一 `/bingRenCx/weiJiZhiBrTj` 页面列表已有“接收医生”“接收时间”，导出表在“发送时间”后直接跳到“处理医生”。页面 `weiJiZhiBrTj.vue` 的实际导出调用经 `apis/bingLiZk/bingRenCx.js` 指向 `POST /lc-binglizk/bingRenCx/weiJiZhiBrTjExport`；同仓 `apis/zhongDianBr/index.js` 还有 BFF 导出端点，但该页面未 import 它。上节的 BFF 列表查询链不等于本节的导出链。
- 错误做法：按名称相近的 BFF 导出端点改错仓库；只加 Excel 表头或只改本地 `*-api` DTO；以“处理医生/时间”填补“接收医生/时间”。列表原有接收值来自医生查看字段，和处理字段是两次不同的动作。
- 正确做法：从页面 import 追到实际导出端点。`mic-lc-binglizk` 的 `BingRenCxServiceImpl` 复用列表查询并转换成内部 `DO_LCGY_WeiJiZhiBrTjExcel`；`ExcelExportSupport` 按模型字段声明顺序写单元格。补列时必须在模型“发送时间”和“处理医生”之间加入接收姓名与接收时间，并同步在相同位置插入两个表头；用生成的 Excel 验证已接收值、未接收空值、时间转换及后续列不串位，保留原筛选口径。
- 日期转换陷阱（2026-11-03 真实 Excel 字节回读证实）：列表 DTO 的医生查看时间是 `Date`，内部 Excel 模型同名字段是 `String`。`ConverterUtil.listConverter` 直接转换时，普通 `Date` 被写成 `Tue Oct 20 09:18:47 CST 2026`，SQL `Timestamp` 被写成 `2026-10-21 14:05:06.0`；两者都不等于页面的秒级 `yyyy-MM-dd HH:mm:ss`。第一次真实文件测试 6 项中 3 项因此失败。内部导出 Service 在转换后用原 DTO 的日期与 `DateUtil.format(receivedAt, NORM_DATETIME_PATTERN)` 覆盖对应导出行的接收时间，null 保持空值；不得假定 Date 到 String 的隐式转换有页面格式，也不要以处理时间替代接收时间。
- 本地预验方法（部署前门禁）：用生产 `weiJiZhiBrTjExport` 走 `ConverterUtil`、`ExcelExportSupport`、`ExcelUtil` 生成响应字节，POI 回读表头 19 列、普通 Date、Timestamp、空值、双行接收记录对应关系、后续列和筛选/分页；本地聚焦测试 JDK 11/Gradle 6.8.3。注意这只是本地回读，不能替代部署后的真实导出验收（见下）。
- 缺视图误判教训（2026-11-03 纠偏）：上游简报/旧证据记"152 开发库缺 V_ZK_JYJC_WEIJIZHI"，实测视图实存——MCP `query_live_table_schema` 精确名查 not_found 是因 PG 把未加引号标识符折叠为小写，且视图在 `df_yiliaogl` schema（实体 `@Table(name="V_ZK_JYJC_WEIJIZHI")` 不带 schema，靠 search_path 命中）。接到"某环境缺表/视图"结论先别采信，用 `select relname from pg_class where relname=lower('V_ZK_JYJC_WEIJIZHI')`（或 `relname ilike '%weijizhi%'`）带 schema 限定重查再下结论。另：df_zhushuju 账号对 df_yiliaogl 视图无授权（JDBC 直查被拒），数据探测改走页面接口；184 元数据通道报 environment_identity_mismatch（配置指向 154）不可用。
- 交付闭环（2026-11-03 部署+真实导出验收）：经 Jenkins 任务 deploy-DFHIS-33020-152 将 feature-DFHIS-33020@1c17cec5 部署到 152 测试环境（镜像 lc-binglizk:2026.11.03.21.07.00，源码 sha 钉死，Pod 就绪、网关 health UP，未碰 RC/生产）；151:8015 新安县人民医院页面同筛选真实导出 xls——表头 19 列，"接收医生/接收时间"位于"发送时间"与"处理医生"之间，3 行与列表接口逐行对照（值/空值/秒级格式）全部一致；脱敏截图与脱敏 Excel 归档于 /Users/jianzhu/workspace/yunxiao/DFHIS-33020/evidence/（导出验收报告 weiJiZhiBrTj-export-verify-report.txt）；云效已流转开发测试并交接在职开发。可复用导出验收脚本见 `dfhis-e2e-reuse` keepers DFHIS-33020 行。

事故来源：DFHIS-32166。历史 DFHIS-24289 的“查看时同步”已合入当前 RC；重打开反馈进一步确认真正触发条件是超时重发清空查看三字段。首轮只在处理入口补写字段，虽然能兜底处理后的展示，却没有先消除超时任务破坏已存在接收历史的根因，还会把首次接收人覆盖成处理医生；最终修复必须同时停止超时清空并撤销无条件覆盖兜底。

## QC 精确取证接口（2026-10-26 实证）

getListByBingRenIdList 会按条码补改报告 ID/时间，不能用于与 ETL 原表精确比对。使用共享 df-his-api 的 getWeiJiZhiByConditions，限定患者及 jiuZhenId，核对 totalRows、行数、每行归属；活跃行口径 zuofeibz=0 或 NULL。原医生处理方式 0未处理、1已处理、2继续观察、3无需处理、4其他，不可只按非零当已处理。医生查看和护士处理不能替代医生处理。正例原字段摘要与源一致、同患者不同不存在就诊返回0已验证。0条登记不证明从未发生临床事件。证据：BFF55ff291/qc-ai69af2ed5，docs/verification/qc-evidence-20261026。
