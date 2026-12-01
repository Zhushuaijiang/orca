---
name: dfhis-lis-report-writeback
description: DFHIS 接收 LIS 检验报告的回写链路口径、补传清单核查与现场排障路径。用于 LIS 检验报告不能回传/回写 HIS、检验报告同步失败、批量报告在 HIS 看不到、HIS 宕机后报告补传、LIS 后台手工改申请单状态后报告同步报错、截图只显示「数据库异常：SQL执行错误！可能原因：主键冲突或类型不匹配、字段值长度超出等」、想知道运维平台「申请单重发/批量补发」能不能补报告、要回答「HIS 对报告回写做了什么校验」、要定补传清单或逐笔回读报告、或要区分报告回写失败与同窗口异步诊疗计费锁冲突时使用。触发词：saveJianYanBg、saveFeiJianYanBg、getJianYanBg、/LIS/sendJianYanSqd、LisApplicationResendAdapter、updateJianYanSqdZtOdin、exceptionContent、yj_jianyanbg、报告补传、申请单批量补发、手工改状态、未接收直接报告。锁冲突本身的判别与清理见 dfhis-seata-orphan-lock。来源 ORIGIN-11824（2026-11-29 岳西县中医院宕机；2026-12-01 定稿）。
---

# LIS 检验报告回写链路与排障口径

## 场景

HIS 宕机后 LIS 申请单状态异常，现场从 LIS 后台手工改状态让检验科出报告；之后这批报告同步 HIS 报「数据库异常：SQL执行错误…」，HIS 里看不到报告内容。现场问：不改代码怎么补、要不要在运维平台点「批量补发」、HIS 到底校验了什么、问题到底怎么产生的。

岳西定稿结论：**不是 HIS 的校验，也不是报文缺字段**，是宕机留下的 Seata 孤儿锁挡住了链路第一步（申请单状态更新）。判别、清理、防复发见 `dfhis-seata-orphan-lock`；本技能只管链路、校验、补传清单与补传顺序。

## 5 分钟首轮分流铁律（防误查一整天）

1. **先抓真实堆栈，不猜「LIS 手工改状态」或「字段超长/主键冲突」**：`SQL执行错误！可能原因：主键冲突或类型不匹配…` 只是公共包外包装；HIS `/LIS/saveJianYanBg` 全链路**不校验申请单原状态，也不感知 LIS 是否手工改过状态**。若现场只有 ToDesk 终端，直接加载 `todesk-remote-terminal` 拉 Loki 下游异常：
   - 命中 `LockConflictException: get global lock fail` → 立即转 `dfhis-seata-orphan-lock` 按 15 分钟止血 SOP 清孤儿锁，锁清零前不做任何补传；
   - 命中 `PSQLException`（带列名/约束名）或 CDR `保存检验报告或明细出现异常` → 再查报文非空列（见下文表结构）。
2. **绝不点运维平台「申请单查询 → 批量补发」**：那是 HIS→LIS 重推申请单（`sendJianYanSqd`），方向相反且会重置计费与状态字段。
3. **定补传清单只认 `/df-sapi/LIS/getJianYanBg` 模糊回读（`shenQingDIdLike`）**：不靠 LIS/HIS 日志时间戳硬凑配对（跨时钟偏差 25s、亚秒级并发请求极易错位），多申请单报告（`jianYanSqdId` 逗号串）按单号精确查 `shenQingDId` 必漏，一律用 `shenQingDIdLike` 核实 HIS 当前无有效报告（`jianYanZt=1 && quXiaoSj IS NULL`）才纳入补传。

## 错误做法

- 把 LIS 日志里的「可能原因：主键冲突/类型不匹配/字段超长」当根因，直接按主键冲突或字段截断去修数据。这句话是统一文案，同一文案历史上对应过 Seata `LockConflictException: get global lock fail`，也对应过 PostgreSQL 非空约束违规。
- 把运维平台「申请单查询 → 批量补发」当成报告补传。它是 HIS→LIS 的申请单重发，方向相反，还会重置申请单报文的计费和状态字段，把现场刚修好的 LIS 申请状态再搅乱。
- 用「标本接收」「申请单状态更新」「申请单重推」接口代替报告补传。
- 整批盲目重放报告：报告重发是「作废旧有效报告 + 插入新记录（每次新 ID）」，住院报告还会再触发一次医技计费。
- 看到工单写了「LIS 手工改过状态」就去 HIS 里找「识别手工改状态并拒绝」的代码——没有这种校验；也别把「跳过流程后报文缺执行/审核字段」当主嫌疑（岳西已撤下该假设）。
- 按工单截图里的失败行数定影响范围。岳西截图 14 笔，按用户确认的时间窗全天统计是失败 44 次、需补传 43 份；用户纠正了起始时间（7 点多）就以纠正后的为准。
- 假设一份报告只对应一张申请单。入参的申请单字段是逗号分隔，一份报告对应同一条码下 1～6 张申请单。
- 按时间就近把 LIS 日志的失败与 HIS 请求配对后就当补传清单。相隔不到 1 秒的两个请求会错位，岳西曾把一笔其实成功的报告列进清单。**补传清单只认「按申请单回读 HIS 当前无有效报告」**。
- 锁没清就补传，或在没有库权限时绕过访问控制去清锁。30 日 LIS 自动重试与人工补传各一次，都撞在同一把锁上。
- 根因未证实就把带处置建议的结论发成云效正式评论。岳西两条已发评论（「不需要清锁」「由 LIS 厂家单笔补传」）后来都被推翻；云效评论不能删除，只能追加更正。
- 把知识卡 INP-004/INP-111 的候选链或 MCP `search_chain/search_func/find_error` 的命中当现行代码；本次这几个工具对具体故障零有效命中，必须读源码。

## 正确做法：先认清链路和顺序

以下为 2026-11-30 在 `RC_2.16.1_250514` 的源码回读（df-sapi `ba04b203`、df-agg-service `1936eff1`、df-mic-cdr `7fc9dc95`）。

```text
LIS(.NET MEDINFO.LIMS.HisDongFangSync.API，本机无源码)
 → POST /LIS/saveJianYanBg            df-sapi JianYanController:146-157（inboundInteractionLogger.capture("LIS","检验报告回写","REPORT",…)）
      经网关的完整路由 /df-sapi/LIS/saveJianYanBg；「报告入参」日志＝报文 JSON＋请求头 JSON
 → jianYanApi.saveJianYanBg           agg-jianyantmgl-api JianYanApi:112
 → JianYanServiceImpl.saveJianYanBg   agg-jianyantmgl-service:850-928（851 行 //@GlobalTransactional 已注释）
     ① 非体检先处理申请单报告状态     :874 → 692-737（自带 @GlobalTransactional）
          baoGaoLx=1/2 初步·中间报告 → shenQingBz=12；其他/空 → 3 终审
          updateJianYanSqdZt → 门诊医嘱 updateYiZhuZt / 住院医嘱 jianYanChuBuBg·终审报告 → 住院条码 updateTiaoMaZt("180"/"190")
     ② 住院按条码回查申请单并触发医技计费 :876-913（失败前缀「检验报告医技计费失败: 」）；门诊按 tiaoMa 回查
     ③ createJianYanBg :1123-1280：新 jiLuId、jianyanzt=1、chuangjiansj=now、shenqingdid=申请单ID逗号串、门诊/住院另一就诊ID置 "*"
     ④ jianYanBgApi.saveFeiJianYanBg :924
 → mic-cdr JianYanBgController.saveFeiJianYanBg :341-350（本地 @Transactional）
 → JianYanBgServiceImpl.saveJianYanBg :786-822：样本号空→拒绝；按样本号 Redis 锁，抢不到→「存在相同样本号的报告单正在操作」
 → saveJianYanBgAndMx :824-841（本地 @Transactional）：按样本号查有效报告→作废→save 主表→明细回填 jiluid/jilumxid→saveAll
```

由此得到的口径：

- **状态先落、报告后落，且不在同一个全局事务里**。外层全局事务被注释，申请单/医嘱状态更新各自提交。报告保存失败时，申请单可能已经是「已审核」而报告不存在——排查和补传后都要分别核对申请单状态与报告，不能假设一起回滚。
- **第一步带全局事务，会锁申请单行；住院再锁条码行**。岳西 44 次失败里 43 次停在第一步的申请单锁、1 次停在住院条码锁，都发生在医嘱更新、住院计费、CDR 保存之前，所以补传后这些动作才第一次真正执行。
- **多申请单报告整份重发**，验收时逐个申请单回读；相同样本串行处理。
- **报告重发 = 替换版本**：生成新 `jiluid`，旧的有效报告被作废。RC 代码按样本号作废；作废范围的现行口径（DFHIS-33362 后为样本号+病人ID）、撞号风险与残余问题见 `dfhis-jianyan-report-void-scope`，不在本技能重复。
- **住院报告重发会再走医技计费**，下游是否防重未核实，补传前后要核对医嘱、费用和患者在院/出院状态。
- **主表/明细在 CDR 的同一个本地事务里**，正常情况下一起回滚；现场版本和宕机时的落库状态仍要只读核查。

## HIS 实际做了哪些校验（回答「HIS 拦了什么」）

| 位置 | 校验 | 提示 |
|---|---|---|
| df-sapi 入口 | 报告与明细非空 | 检验报告相关数据或者明细不能为空 |
| agg `createJianYanBg` | 明细非空（普通报告/微生物报告各一处） | 普通报告中明细为空 / 检验项目明细不能为空 |
| `mic-lc-shenqingdanzx` `JianYanSqdServiceImpl.updateJianYanSqdZt:2016-2067` | 按申请单 ID 必须查得到 | 没有查询到相关的检验申请单 |
| CDR `saveJianYanBg` | 样本号非空；相同样本号串行 | 保存检验报告[…]样本号为空 / 存在相同样本号的报告单正在操作 |
| 数据库（152 标准结构） | 报告主表、明细表非空约束 | 见下 |

- 申请单状态更新是**直接 set**，没有「原状态必须是已接收/已采集/已执行」的条件（`JianYanSqdDslRepositoryImpl:624-632` 终审、`:658-664` 初步）。作废/未启用过滤只作用于返回列表，终审更新用的是未过滤列表。
- `JianYanSqdLifeServiceImpl` 里的「未接收不能报告」断言是注释状态，且不在本链路上，不能拿它当现行校验。
- 住院「检验医嘱自动同步执行」参数开启时，终审报告会补写医嘱执行记录（`BingRenYzServiceImpl:4305-4310` → `YiZhuZxDslRepositoryImpl.updateZhiXingZt:2585-2635`）：只更新同组未执行记录，更新 0 行不报错，执行人为空跳过——不是状态拦截。
- 门诊医嘱同样是直接更新（`ChuFangYiZhuServiceImpl:6672-6743` → `MzYiZhuDslRepositoryImpl:2579`）。
- **HIS 不读取、也不校验「LIS 是否手工改过状态」**。手工改状态只能作为时间相关线索，不能直接当技术根因。

`df_cdr.yj_jianyanbg` 标准非空列（2026-11-30 在 152 实时 catalog 只读核验，不代表现场）：`jiluid`、`yangbenhao`、`bingrenid`、`jiuzhenid`、`bingrenzyid`、`menzhenzybz`、`zhixingsj`、`zhixingrenxm`、`zhixingren`、`yangbenlx`、`yangbenlxmc`、`jianchamd`、`jianyanzt`、`shenherenxm`、`shenheren`、`zhixingksmc`、`zhixingksid`、`chuangjiansj`。`df_cdr.yj_jianyanbgmx` 非空列：`jilumxid`、`jiluid`、`yangbenhao`、`shiyanxmid`。两表除主键外没有唯一约束（没有「样本号唯一」）。代码显式兜底的只有 `jiluid`、`jianyanzt`、`chuangjiansj`（及可空的 `jieshousj`）和就诊 ID 的 `"*"`，其余依赖 LIS 报文——这是通用排查项，岳西这批失败没有走到这一步。

## LIS 状态推送链

`/updateJianYanSqdZtOdin`（POST）→ agg `JianYanService.updateJianYanSqdZt(...)`（961-1029）→ `JianYanCaoZuoLxEnum.ofLisCode(操作码)`：`1 打印、2 采集、3 送检、4 接收、5 审核、6 取消审核、7 退单、8 报告打印、9 执行`。宕机期间这条链开启的全局事务回滚未完成，就是孤儿锁的来源。清锁之后，同一原因失败的状态推送、取消条码操作不会自动补，要由 LIS/科室确认后按需重做。

## 排障路径

1. **定时间窗与范围**：以用户确认的起止时间全天统计请求数、成功数、失败数；恢复后的新报告是否正常。新报告也失败 = 当前链路仍有故障，先修链路，不补传。**反之切忌踩坑：新报告全部成功 ≠ 旧单孤儿锁已消失！** 新报告操作的是新申请单主键，旧单若命中 `get global lock fail` 必须先清孤儿锁再补传。
2. **给每笔失败归路径**：按「请求/requestId → 实际服务 → 最深层堆栈」，不要把同窗口的锁、CDC/Flink 等异常未建立关联就拼成一个根因。`returnMessage` 只是外包装，根因在 `exceptionContent`、`exceptionPosition`、`businessStackTraces`：
   - 原始 `JpaSystemException`/`PSQLException`（带列名）→ 按列名定位：申请单/医嘱状态更新、条码、住院医技计费，或报告主明细插入。
   - `保存检验报告或明细出现异常[…]` → 落在 CDR 主明细保存。CDR 把 `saveJianYanBgAndMx` 里的任何异常都改抛成这句业务异常且不带原始 cause，要看 CDR 服务日志里的原始堆栈。
   - `LockConflictException: get global lock fail` → 转 `dfhis-seata-orphan-lock`：只读确认孤儿锁 → 授权清理 → 回读残留为 0，再补传。
   - df-sapi 访问日志只有路径、长度和耗时，没有响应正文。**没有下游异常日志不等于没有调用下游，也不能反推执行成功。**
3. **定补传清单（只认回读）**：用只读接口 `/LIS/getJianYanBg`，请求体 `{"shenQingDIdLike":<申请单ID>,"isNeedBaoGaoMx":0|1,"pageIndex":1,"pageSize":100}`，结果在 `returnData.list`。**`shenQingDId` 是整串精确匹配**：主表 `shenqingdid` 是逗号串，多申请单报告按单个申请单号精确查不到，精确查不到不等于没有报告——必须用 `shenQingDIdLike` 模糊匹配，再逐条核对申请单号（岳西 12-01 曾把一份正常报告误记为异常）；有效报告 = `jianYanZt=1` 且 `quXiaoSj IS NULL`。分三类：有有效报告且明细齐全→不重发；没有有效报告→补传候选；主表有明细无、多条有效报告、HIS 已有报告但标志有差异→单独核查，不重发。
4. **补传顺序**：先 1 份门诊单申请单报告并验收（报告内容、明细、申请单状态、临床页面可见）→ 再 1 份住院并核对费用与在院/出院状态 → 串行补其余，多申请单整份重发、逐个申请单回读 → 与 LIS 当日已签名报告清单对账。补传由 LIS 厂家重发，或由开发按 HIS「报告入参」日志里的原始报文经同一接口 `/df-sapi/LIS/saveJianYanBg` 串行发。
5. **写盘与外发**：原始报文、异常内容、请求头里可能有患者数据和令牌，只在内存里解析，输出计数、字段名、时间；截图只截需要的区域，外发前脱敏。

只读核查模板（`shenqingdid` 是逗号分隔的多个申请单 ID，精确相等会漏，必要时改用包含匹配）：

```sql
select b.jiluid, b.shenqingdid, b.yangbenhao, b.jianyanzt, b.baogaolx,
       count(mx.jiluid) as mingxi_count
from df_cdr.yj_jianyanbg b
left join df_cdr.yj_jianyanbgmx mx on mx.jiluid = b.jiluid
where b.shenqingdid = :shenqingdid
group by b.jiluid, b.shenqingdid, b.yangbenhao, b.jianyanzt, b.baogaolx;
```

## 内置开箱探针与安全补传模板（配合 `todesk-remote-terminal`）

严禁再从零手写几十轮 PowerShell 探针或按时间戳硬凑配对，直接使用本技能 `templates/` 下的预检模板：

| 文件 | 用途 |
|---|---|
| `templates/lis_report_triage_probe.ps1` | 只读定清单探针：从 Loki 截取 `df-sapi` `报告入参` 首段报文 JSON（自动剥离末尾请求头 JSON），拆分逗号串 `jianYanSqdId`，调 `/df-sapi/LIS/getJianYanBg` 按 `shenQingDIdLike` 模糊回读 + 逗号词元精确核对，生成 `$global:lisReplayCases`（区分 `MISSING` 门诊/住院、`HAS_VALID` 与 `PARTIAL_ANOMALY`） |
| `templates/lis_report_safe_replay.ps1` | 带门禁的串行补传模板：清锁核验归零后使用，内置会话级防重入 `$global:lisReplayAttempted`、住院默认门禁 `$allowInpatientReplay = $false`（核对计费与在院基线后才显式放开）、补传前二次零报告核对及补传后明细数/申请单 `shenHeBz=1` 逐项验收，首笔异常即 `break` 熔断 |
| `scripts/verify_lis_templates.py` | 离线自检器（`--json`）：验证报文+请求头连写 JSON 剥离算法、逗号串 `shenQingDId` 有效报告过滤逻辑及全部 `.ps1` 模板的 `pscheck.py` 语法门禁 |

## 现场登录与只读回读

- 网关 401 = 没有有效会话，走正常登录链：`/winbff-jichufw/Login/...` → `/df-authorization/oauth/token`，令牌在 `returnData.accessToken.accessToken`。不伪造令牌，口令不进命令行和文档。
- 只读接口：`POST /lc-shenqingdanzx/jianYanSqd/getById?jianYanSqdId=<id>`；`POST /lc-menzhenjz/menZhenBl/getYiZhuByYiZhuId?yiZhuId=<id>`。
- 入参与回读的字段对应：报告入参的申请单字段 `jianYanSqdId` ↔ `shenQingDId`；门诊/急诊/住院 `0` 急诊、`1` 门诊、`2` 住院。

## 接口方向对照（df-sapi `JianYanController`）

| 方向 | 接口 | 用途 |
|---|---|---|
| LIS→HIS | `/LIS/saveJianYanBg` | 检验报告及明细回写 |
| LIS→HIS | `/updateJianYanSqdZtOdin` | LIS 推送申请单状态（操作码见上） |
| 只读 | `/LIS/getJianYanBg` | 按申请单回读报告，定补传清单用 |
| HIS→LIS | `/LIS/sendJianYanSqd`、`/LIS/jianYanSend` | 申请单重发 / 申请单推送 |
| 状态更新 | `/LIS/updateJianYanSqdBgZt`、`/LIS/UpdateJianYanSqdZt`、`/LIS/sendJianYanSqdZt` | 申请单状态，不是报告 |

运维平台「申请单查询 → 批量补发」走 df-sapi `applicationresend/LisApplicationResendAdapter`：`supports` 只认 `JIAN_YAN` + `PUSH`，`:72` 调 `transport.sendJianYanSqd`，`:109-112` 重置报文的 `jiFeiBz`（住院 0 / 门诊 1）、`zhuYuanCs=1`、`shenQingDanZt`（住院已打印 / 门诊新开立）；下游 `lis/service/impl/JianYanSqdServiceImpl:394-425` → `lisHttpSendSupport.jianYanSqdtuishong`（注释原文「将处理好的数据推送给第三方检验」）。

## 统一文案的出处与判别力

- 文案由公共包 `dfcore-spring-boot-starter` 的 `BaseGlobalExceptionHandler` 设置：`handleJpaSystemException` →「数据库异常: SQL执行错误！可能原因：主键冲突或类型不匹配、字段值长度超出等」；同文件 `handleDataIntegrityViolationException` →「数据库异常: SQL违反数据完整性异常！…」。该处理器读的是 2026-11-25 的归档克隆（`~/workspace/yunxiao/DFHIS-32951/merge-20261125/starter-clone/…`），当前依赖源码与现场版本未核。
- 不能用文案反推异常类型：历史归档里非空约束违规也出现过「SQL执行错误」文案（`~/workspace/yunxiao/_index-audit-20261112/verified/raw/9f0a5b9e…_description.txt`），Seata 锁冲突见同目录 `e8b3d9fd…_description.txt`。

## 定位代码的坑

- 检验聚合服务有两份：读 `backend/df-agg-service/agg-jianyantmgl-service`；`backend/lc/df-agg-jianyan` 是行号不同的旧副本，不要混用。
- CDR 源码在 `backend/lc/df-mic-cdr/mic-cdr/src/main/java/com/df/cbhis/cdr/…`（包名是 `com.df.cbhis.cdr`，不是 `com.df.cdr`）。
- 全后端搜 `updateJianYanSqdZt|getListJianYanSqdByConditions` 输出约 30KB 被截存，直接缩到 `df-mic-shengqingdan`。
- 入口已知时直接读上面列出的几个文件即可；本次派后台 Explore 做全库追踪 12 分钟无产出，停掉后主会话几分钟读完。
- HIS MCP 的表结构环境只有 152（公司开发）和 184，没有医院现场库；152 结构只能证明标准结构。

## 证据与边界

- 来源：ORIGIN-11824（transcript `221e7d54`），代码、现场日志、Nacos 配置及终版文档回读；记录在 `/Users/jianzhu/workspace/yunxiao/ORIGIN-11824/CONTINUITY.md`。未改产品代码、未发布。
- **根因已定稿**（配置 + 源码 + 日志三面证据）：宕机遗留的 Seata 孤儿锁，详见 `dfhis-seata-orphan-lock`。早期两个假设已撤下——「手工改状态 → CDR 必填字段缺失」「住院异步诊疗计费锁冲突是报告失败原因」（后者是同窗口另一条路径）。
- 2026-12-01 更新：现场 Seata 三张表的只读结果已回来，与日志推算一致（事务表 0 行、孤儿锁 171 行，只在申请单/条码/申请单日志三张表；明细见 `dfhis-seata-orphan-lock`）。**HIS 接收报告不校验申请单当前状态**（代码：agg `JianYanServiceImpl.java:691-737、850-928`，本地仓 HEAD）——清锁后重传与 LIS 是否手工改过状态无关，这一条尚未实测。仍未证实：现场部署版本、Seata 版本与本地代码是否一致；一笔「HIS 已有报告但标志有差异」的业务判定；住院 34 份补传的计费与出院风险（医技计费是否幂等未查）。**截至 2026-12-01 11:00 恢复 0 笔**：两次补传实测（11-30 20:36、12-01 07:41）都在锁未清时进行，均撞同一把锁、无状态变化；补传后的验收未做过。
- 云效评论 `24647566`、`24661261` 口径已过时，不能当终版结论；更正稿 `YUNXIAO_COMMENT_DRAFT.md` 在归档目录，用户明确说「评论到云效」才发。
- 相关技能：`dfhis-seata-orphan-lock`（锁冲突判别与清理）、`todesk-remote-terminal`（ToDesk 远程 PowerShell 取证与补传执行器）、`dfhis-jianyan-report-void-scope`（作废范围、真实库回滚测试）、`dfhis-critical-value-consistency`（危急值按报告单号判重）、`dfhis-company-environment`（环境与日志通道）、`his-evidence-prompt-guide`（证据分级）。
