---
name: dfhis-antimicrobial-yueji
description: DFHIS 越级使用抗菌药审批域（门诊+住院）的表字段口径、仓链路地图与复用过滤模式。用于设计/修改/评审越级抗菌药审批流程、越级处方收费/发药/结算拦截、antimicrobialExUse 融合审批界面、yueJiQk 越级标志、yz_bingrenyzfjxx 或 mz_yizhu 审批字段、越级未审核控制参数、门诊抗菌药申请单弹窗、抗菌药物信息填写参数时使用。触发词：越级、抗菌药、抗菌药物、抗菌药申请单、越级使用、越级审批、越级未审核、yueJiQk、antimicrobialExUse、启用抗菌药物信息填写、kangJunYyYly。
---

# DFHIS 越级抗菌药审批域口径

来源需求链（同域五连，说明该域持续有新需求）：DFHIS-32308（门诊越级标志写入 mz_yizhu）→ DFHIS-32434/32440（住院审批列表 + 特殊级越级卡复核）→ DFHIS-32547（门诊越级审批流程 + 收费/发药/结算全链路拦截 + 融合审批界面）→ DFHIS-32566（门诊开抗菌药弹住院同款申请单，参数开关，2026-09-20 交付）。

## 仓链路地图（8 仓）

| 环节 | 仓库/位置 |
| --- | --- |
| 契约 | df-his-api：DTO_MZ_YiZhu / DTO_MZ_YiZhu_Kl 加审批字段，DTO_YueJiKangJyYz 加 bingRenLx/jiuZhenKh |
| 融合审批核心 | df-mic-lc-zhuyuan：`getListYueJiKangJyYzByConditions` 按 bingRenLx 组装 zy+mz union（BingRenYzDslRepositoryImpl），审批/取消按 bingRenLx 分流，门诊分支写 mz_yizhu |
| 住院 BFF | df-bff-lingchuangzy：查询接口 + 住院行就诊卡号回填（DTO_ZY_BingRenXx.jiuZhenKh） |
| 门诊服务 | df-mic-lc-menzhen：mz_yizhu 模型审批列；待收费查询投影补 shenPiJg |
| 收费 BFF | df-bff-guahaosf：越级过滤 checkYiZhuYueJi（仿皮试 checkYiZhuPs） |
| 药房 | df-mic-yaokufang：待发药过滤（读 yf_yizhusqd，见下） |
| 审批前端 | df-web-zhuyuanysz `/antimicrobialExUse`（/apps/10，xiTongRoute.js） |
| 收费前端 | df-web-guahaosf 收费工作台 bingRenDk.js 提示展示（与 piShiTs 同点位） |

## 数据口径（单一事实）

- **住院**：`yz_bingrenyz.yueJiQk in (ZYYJ1, ZYYJ2)`，innerJoin 附加信息表 **`yz_bingrenyzfjxx`** 存审批结果；fjxx 在医嘱保存时逐条创建、shenPiJg 默认 0；取消审核置 0 并清空审批人/时间/说明。**审批列表只出 ZYYJ1/ZYYJ2 是 DFHIS-32440 既有设计：住院特殊级（ZYYJ3）走会诊，不进该列表**，融合改造不得破坏。
- **门诊**：`mz_yizhu.yueJiQk` 字面值**大小写不统一**：越级开立限制级 = `mzyj1`（小写）、特殊级 = `MZYJ2`/`MZYJ3`（大写，来源 DFHIS-32308）。过滤/查询/权限映射必须按各自字面值精确匹配，不能统一大小写或只匹配一种写法。
- **审批结果字段**（DFHIS-32547 新增于 mz_yizhu，5 列）：shenpijg（默认 0=未审核）、shenpisj、shenpiysxm、shenpinr、shenpiys。shenpijg 默认 0 意味着**存量越级记录自动纳入未审核拦截**，上线即生效，需在交付评论中向现场说明。
- **审批权限码**（YueJiQkShenPiQxEnum）：ZYYJ1→01010322、ZYYJ2→01010323；门诊特殊级 MZYJ3 沿用限制级权限 01010323（推荐方案，**待产品确认**，见 DFHIS-32547 云效评论）。
- **控制参数**：gy_canshu【门诊医嘱_越级未审核控制模式】yingyongid='00'，0=不控制（默认，全链路行为与现状一致）、1=控制未审核不能收费。新增参数默认 0 是保证存量医院无感上线的标准做法。
- **schema 归属要交叉核对历史工单**：`mz_yizhu`/`rzmz_yizhu` 在 **`df_lc_menzhen`**（DFHIS-32136/32459/32288 与 reopen lesson 一致）；**DFHIS-32547 的 SQL 把 mz_yizhu 写在 df_zhushuju 是错误孤例**，照抄会建错库。参数 gy_canshu 才在 df_zhushuju。同一需求涉及两个库的表必须拆成两个 SQL 文件（拆库规则）。

## 复用过滤模式

- **收费/结算拦截 = 仿皮试模式**（先例 checkYiZhuPs，ShouFeiServiceImpl:2961-3123）：① 含未审核越级医嘱的**整处方剔除**；② `shuJuLy=17/18` 给药方式连带费用行按 `shuJuLyId=主药品yiZhuId` 关联**一并剔除**；③ BFF DTO 加提示字段（仿 piShiTs → yueJiTs），提示文案逐字按需求。医生站诊间结算走同一 BFF 的 ForLinChuang（:728），过滤天然同时生效——加载过滤与结算过滤同口径，不要做两套。
- **提示按医嘱去重**：同一医嘱多行费用（主药+连带行）只提示一次，评审采纳项。
- **药房待发药只读 yf_yizhusqd**（YiZhuSqdServiceImpl.getDaiFaYaoExpression），不引用 mz_yizhu → 需跨表 notExists 排除越级未审核申请单；**该表达式有 V1/V2 两个处方笺版本分支，必须两处都加**——DFHIS-32547 独立评审的实质性阻塞项就是 V2 缺口。给"同一查询有多个版本分支"的方法加过滤时，先数清分支再动笔。
- **审批结果取值域校验**：写入前校验 shenPiJg ∈ 合法值域（评审采纳项）。

## 发布约束

- df-his-api 契约改动**先发布**，再编依赖方（本地验证方法见 his-workflow-harness references/runtime-toolchain.md 的 SNAPSHOT 缓存坑）。
- df-mic-lc-zhuyuan 与 df-bff-lingchuangzy 消费同一 DTO 新字段，**必须同批发布**，否则住院审批查询字段缺失。
- 门诊医嘱 DTO 加字段同时要同步仓内本地 api 副本（DTO_MZ_YiZhu 与 DTO_MZ_YiZhu_Kl 两份），漏一份在编译期才暴露。
- 门诊病历保存走 `df-bff-lingchuangmz`（winbff-linchuangmz）`DTO_BFF_MenZhenJzXx` → `ConverterUtil` 转 `DTO_ZJ_BingRenJzXx`。BFF 即使无源码改动也必须吃新 `mic-lc-menzhenjz-api` jar 再发布，否则新列在 Jackson 反序列化时被丢掉（DFHIS-32566）。
- 把住院 `kangJunYao.vue` 复制到门诊时：`men-zhen-bz=true`，患者头用就诊卡号，不要留住院床位/住院号/入院天数。

## 门诊申请单落主表（DFHIS-32566）

门诊没有 `yz_bingrenyzfjxx` 对等表。申请单 13 列直接加 `mz_yizhu` / `rzmz_yizhu`。新理由列是 `kangJunYyYly`，不要写进旧列 `kangJunYlY`（HR3）。参数【门诊医嘱_启用抗菌药物信息填写】yingyongid=`00` 默认 0。

- **限级解析口径（32555 教训）**：抗菌药限级以**属性接口 `dtoYaoPinSx` 为准，列表值 `KANGJUNYXJ: 0` 视为缺失**。`??` 链会把列表上的 0 当有效值覆盖属性里的真实限级 3，导致该弹的不弹。解析函数必须显式把 0 当 missing 处理。
- **皮试费用医嘱的 copyProperties IGNORE 列表**（PiShiGuanLServiceImpl）：生成皮试关联费用行时按 ignore 列表排除不复制字段，mz_yizhu 新增申请单字段**必须同步加入**，否则字段泄漏进皮试费用行。给主表加字段的连带点不止 DTO/实体/Q 类，还有这类显式字段清单。
- **前端挂载三条路径都要覆盖**：西成药直接选药（cmpXiChengCfNewTemp）、组套/历史套用（generateXiChengCf，宿主 menZhenBl/index.vue）、草药（cmpCaoYaoCf）。弹窗 ref 用 mixin 沿 `$parent` 向上找最近宿主；开立步骤链中申请单步骤插在 StepOfKaiLiQxPd 之后、取消时 reject `{ returnMsg: '清空行' }` 与其他步骤对齐；皮试提示被申请单弹窗处理后要短路（shouldSkipPiShiTiShi）。
- menZhenInit 的 canShuArr 映射里新参数要显式 `defaultValue: '0'`，不依赖后端 fallback。

## 关联技能

- `dfhis-yizhu-kaili`：住院医嘱开立链路（越级标志在开立时写入）。
- `his-workflow-harness`：多仓编译/验证/发布流程与 Gradle 工具链坑。
- `yunxiao-requirement-archiver`：证据归档与交付回写流程。
- `dfhis-reopen-lessons`：跨域交付教训汇总。
