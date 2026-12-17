# 病历/病程与诊断绑定：版本链换号与绑定类型占用

> 状态：已合 16.1 并推送、共享契约快照已发布、152 测试库 DDL 已执行、四服务已部署并过真机 8 条实测（合同 `real_env_verified_and_merged_to_16_1`，2026-12-15 12:10），仅剩云效转「开发测试」未做（DFHIS-33550，归档 2026-12-14，【巩留医共体】病历/病程——允许与诊断绑定）。合同由 `needs_clarification` 转 `code_pushed_pending_release_validation`（PRD §1.2 D-01~D-06，2026-12-15 用户指示「按照第一性原理推进」后自行拍板），同日 11:25 转 `merged_to_16_1_and_pushed_pending_env_ddl_ui_test`；云效仍「待开发」，交付评论 `25053896`、大白话评论 `25047409`、用例验证评论 `25058376`、真机实测评论 `25058651`（RICHTEXT 四列表内嵌 9 张 152 脱敏截图）。`df-his-api` 已合 `dev` 并发布 `3.0.0-SNAPSHOT`；DDL、部署与真机实测见「152 运行态验收」节，未覆盖项与转测待办见「证据边界」。证据：`<yunxiao-workspace>/DFHIS-33550/CONTINUITY.md`、`PRD_AND_CODE_ANALYSIS.md` §1.2／§8、`delivery-comment.md`、`sql/`。客户名带「医共体」但 `Project=云HIS项目`、系统=病区医生站，走经典 HIS 流程，不改 `df-ygt-*`。

## 场景

住院病区医生站写病历/病程时把诊断元素挂到模板数据绑定上：`zhenDuanBjMs = '2'` 模式下诊断元素禁止手改、按模板绑定自动初始化默认诊断与诊断类型下拉、弹窗点「导入」只暂存回填、点「保存病历」才同步落 `df_jj_zhuyuan.zy_zhenduanzl`。凡是要「把模板数据绑定挂到某一份病历上并落库」的需求都先看下面几条。

## 已证口径与出处

1. **病历版本链每次保存都换号**：`df-mic-bingliku` `BingLiJlServiceImpl.java:589-632` 每次修改保存都作废 `yuanBingLiJlId` 并插入新的 `bingLiJlId`；`saveBingLiSjtq` 以 `xinZengShiBlJlId` 作为覆盖键。活库 `df_bingli.ws_binglijl` 16,147 条有效记录里 14,043 条（87%）`binglijlid <> xinzengshibljlid`，`xinzengshibljlid` 空值 0 条。
   - 错误做法：拿 `bingLiJlId` 当病历关联键落库——病历每保存一次，旧绑定就失联一条，还会重复落库。
   - 正确做法：关联键用稳定的 `xinZengShiBlJlId`，并写清作废/重开等全生命周期联动。
2. **数据绑定类型枚举已被占用**：`df-web-mobanbjq` `src/pages/jiChuWh/shuJuBd/mixins/table.js:114-118` 与 `df-bff-lingchuanggy` `MoBanGlServiceImpl.java:88-95` 证实 `mb_shujubd.shujulx` 已占 `1/2/3`。新增「诊断绑定」要前后端同步扩类型值并同步元素扩展属性，只改一端会出现保存成功但绑定不生效。
3. **现状入口**（`df-web-zhuyuanysz` `origin/RC_2.16.1_250514`）：
   - `wenShuMain/index.vue:826-845` 已有 `(zhenDuanBjMs === '1' || zhenDuanBjMs === '2') && this.bingLiBjQx.bianJiQx` 分支；
   - `emrEditor.vue:209-212` 只绑定 `emrFieldDbClick`，没有单击事件（触发手势是待拍板项）；
   - `dialog/daoRuZhenDuan.vue:505-515` 点「导入」立即调 `saveZhenDuanZl` 落库——要改成「导入只暂存、保存病历才落库」必须动这一处。
4. **落库侧强校验**（`df-mic-jj-zhuyuan` `BingAnSyServiceImpl.java`）：`:753` 校验 `zhenDuanId`/`zhenDuanMc` 非空；`:780-803` 校验出院主诊断 `191` 全住院唯一；`:920-939` `zhenDuanZlYc` 按病人＋诊断类别前两位校验顺序号不重复。
5. **存量依赖面**：后端 12 个模块引用 `zy_zhenduanzl`；活库 `df_bingli.mb_shujubd` 有 6 条直查 `zy_zhenduanzl` 的存量绑定 SQL；`df-mic-binglizk` 查视图 `v_zk_zy_zhenduanzl`。往该表写「病历默认诊断」必须带隔离键（方案为既有诊断场景过滤 `binglijlid IS NULL`），否则全院诊断场景被串扰。
6. **门诊本期不做**：`df-web-menzhenysz` 全仓没有 `zhenDuanBjMs`、`zhenDuanSxLx`、`daoRuZhenDuan`，门诊侧没有诊断标记模式可复用。
7. **字典**：活库 `df_zhushuju.gy_daima`（`daimalb='10035'`）77 条有效代码里没有「目前诊断」。

## 拍板结论（2026-12-15，PRD §1.2 D-01~D-06）

- **BQ-1 → D-01**：`mb_shujubd.shujulx` 新增 `4`（结构化诊断绑定），沿用 `sql1` 返回约定字段；`df-bff-lingchuanggy` 封装结构化标识并做大小写／历史别名归一，统一 DFHIS `queZhenBz = 1` 确诊／`2` 疑似；不向 `mb_shujubd` 物理表加业务列（只补列注释）。
- **BQ-2 → D-02／D-03**：`df_jj_zhuyuan.zy_zhenduanzl` 加 `binglijlid varchar(64)`＋普通索引，存全生命周期不变的 `ws_binglijl.xinzengshibljlid`（首次保存未回填时回退本次返回的 `bingLiJlId`）；常规住院诊断该列为 `NULL`。`df-mic-jj-zhuyuan` 全仓 10 处常规诊断入口（JPA、QueryDSL、原生 SQL、病案接收、费用结算、住院病人列表、`RuYuanZdTongBuService` 等）默认追加 `(binglijlid IS NULL OR binglijlid = '')`；只有 `ZhenDuanZlReq.bingLiJlId` 非空才切到按病历查绑定诊断；`saveZhenDuanZl`／`saveZhenDuanZlBaSy`／`creatZhenDuanZl`／`zhenDuanZlYc` 的查重、顺序号、主诊断唯一均按 `bingLiJlId` 作用域隔离，`131->101/141` 自动同步只对常规诊断生效。
  - 错误做法：只在前端几个页面逐个传参过滤——后端 12 个模块与第三方接口必漏，全院诊断被污染；多份病程共用病人级查重会互相误作废、主诊断冲突。
  - 正确做法：过滤放在仓储层兜底，查重类校验带作用域键。
- **BQ-3 → D-04／D-05／D-06**：
  - 落库由前端声明式驱动：`df-web-zhuyuanysz` `RichEditBase` 在病历正式保存成功后调 `saveBingLiZhenDuanZl`（声明式同步，自动软作废改换诊断类型／删除的旧行；失败保留脏标记可重试），删除病历成功后调 `zuoFeiZhenDuanZlByBingLiJlId`；暂存 `zanCunBz = 1` 也同步落库（2026-12-15 独立评审首轮返工后改口，旧写法「暂存不落诊断库」已作废）。零新增微服务依赖：契约只加在 `df-his-api` `mic-jj-zhuyuan-api`（`DTO_ZY_ZhenDuanZl`／`ZhenDuanZlReq` 增 `bingLiJlId`／`bingLiJlIdList`，新增 `BingLiZhenDuanSaveReq` 与 `BingAnSyApi` 两个方法），不改 `df-mic-bingliku` 与 `df-bff--jichufw`——方案阶段的「BFF 编排病历与诊断同步保存」被否，改动收敛到 5 仓。
  - 手势：模式 2 元素加载后 `readonlyState = 1`、`userDeletable = false`；`emrEditor.vue` 接 `Df.RichEdit` 原生 `emrFieldClick` 单击弹出，保留 `emrFieldDbClick` 兼容双击并防重入；元素经 `addProp` 持久化 `zhenDuanLx`（及可选 `zhenDuanLxList`）。模式 1 完全不动。
  - 只读／归档／无权限患者：允许弹窗查看，表单禁用并隐藏「导入」只留「关闭」。
  - 范围：只做住院；开发基线 `RC_2.16.1_250514`（`df-his-api` 为 `dev`）；「第 3 天待查／疑似自动进疑难病例讨论」不在修改要求 1-7 内，不开发；医院个性化 `mb_shujubd` 直查 SQL 清单交实施核查。

## 交付状态（2026-12-15；下表是 feature 分支首轮提交，续修 SHA 与合线见本节末）

| 仓库 | 分支 | 提交 |
| --- | --- | --- |
| `df-his-api` | `feature-DFHIS-33550` | `5519e810` |
| `df-mic-jj-zhuyuan` | `feature-DFHIS-33550` | `b565e774` |
| `df-bff-lingchuanggy` | `feature-DFHIS-33550` | `e141a1f5` |
| `df-web-mobanbjq` | `feature-DFHIS-33550` | `882ade04` |
| `df-web-zhuyuanysz` | `feature-DFHIS-33550` | `80142c69` |

复审修复后 `feature-DFHIS-33550` 续推：`df-mic-jj-zhuyuan` `02225aef`、`df-bff-lingchuanggy` `1069935d`、`df-web-zhuyuanysz` `b8b63d79`（另两仓未列续修）。

已合线并推送（2026-12-15，各线隔离副本先复验、Patch-ID 一致后推，`ls-remote` 回读）：`df-his-api` `dev` `2a7d8d8ea..e0527da44`；`df-mic-jj-zhuyuan` 16.1 `d00645bd3..06e680066`；`df-bff-lingchuanggy` 16.1 `0a7285c5f..5b7b07e69`；`df-web-mobanbjq` 16.1 `994ec2710..b35aa9a35`；`df-web-zhuyuanysz` 16.1 `871270cca..d75487b738`。

- **共享契约快照发布与消费方验真**（补 `dfhis-shared-api-contract` 的「快照从未发布」漏步，本单做法）：契约仓合 `dev` 后 `:mic-jj-zhuyuan-api:compileJava :jar :uploadArchives` 发布 `mic-jj-zhuyuan-api-3.0.0-20261215.031604-814.jar`；消费方**去掉本地 JAR 注入**改 `--refresh-dependencies`，确认解析到 Gradle 缓存里的远端真实快照，再 `javap` 核对新增契约签名齐全后跑单测。
  - 错误做法：只凭本地 `install` 的 JAR 编译通过就判「契约可用」——证明不了远端快照已发布、别人拉得到。
  - 正确做法：发布后由消费方走一次真实远端解析＋`javap` 验签。

转测前置三项均已在 152 做完（2026-12-15 12:10，明细见下节）：双 schema DDL、16.1 四服务重建部署、真实页面复测——用例表由 7 条扩为 8 条，全部真机通过。**只剩云效流转未做**，状态仍「待开发」（被审会话注明「未擅自流转」）。旧记的一处不一致（用例表写有 `gy_daima(10413='4')` 的字典 SQL、`sql/` 两份脚本却无字典语句）已随用例表改写消失：现行 8 条用例不含字典语句，真机下拉直接取字典 `10035` 的有效住院大类，工单目录已无 `10413` 字样，本单无需补字典 SQL。

## 152 运行态验收（2026-12-15 12:10，`RC_2.16.1_250514`；来源 `CONTINUITY.md` §3、`testcases/testcases.md`）

- **跨 schema DDL 的执行口径**：按单 schema 拆的两份 SQL 各用该 schema 的属主账号在 152 执行，幂等语句跑 2 遍（证明可重复执行）并回读——`df_jj_zhuyuan.zy_zhenduanzl.binglijlid varchar(64) NULL`＋注释＋`idx_zy_zhenduanzl_binglijlid`；`df_bingli.mb_shujubd.shujulx` 只补列注释。
  - 错误做法：拿一个账号跨 schema 跑完两份脚本，或只跑 1 遍就报「幂等」——加列、建索引、改注释都要求表属主，非属主账号会中途失败，留下半套结构。
  - 正确做法：一个 schema 一份 SQL、一个属主账号；跑 2 遍无报错，再回读列与索引。
- **重建部署的作业名与生效核验**：`jj-zhuyuan-test` #1011（`06e680066`）、`winbff-linchuanggy-test` #394（`5b7b07e69`）两个后端作业部署后 Nacos `[dev]` 健康；`web-zhuyuanysz-test` #1861（`d75487b738`，`/apps/10/config.json` 线上回读一致）、`web-mobanbjq-test` #47（`b35aa9a35`，`/apps/71/js/chunk-cc9cad96.47cfb80e.js` 含新增字面量 `{label:"结构化诊断绑定",value:4}`）。
  - 错误做法：Jenkins 显示 `SUCCESS` 就开始点页面——152 是共享环境，同名作业会被别人的构建覆盖回旧版。
  - 正确做法：构建日志里的提交号逐个对上合线 SHA；前端再抓线上 `config.json` 或含新增字面量的 chunk 做特征核验。
- **真机链路实测**（病区医生站「测试住院科室」在床患者；8 条全过，图 1~9 内嵌评论 `25058651`）：
  1. 模板编辑器（`/apps/71`）新增数据绑定，数据类型选「结构化诊断绑定(4)」：保存 200，列表回显。
  2. 新建日常病程记录，模式 2 诊断元素加载：`getShuJuBdSjs` 返回 `__structuredDiagnosis=true`、`moRenZdLx=150`（修正诊断）；患者常规诊断 `141 不适` 按目标类型重定基为 `151`（ICD 编码与顺序号不动）；正文回填「修正诊断：1.不适」并锁定，键盘手写被拦截。
  3. 单击弹窗：默认「修正诊断」，下拉按字典 `10035` 配置序展示 5 个有效住院大类（入院／初步／修正／补充／确定诊断）。
  4. 切「确定诊断(300)」维护 `301 肺炎`＋`302 高血压（疑似）`后点「导入」：正文更新为「确定诊断：1.肺炎 2.高血压?」并重锁；保存前 `saveBingLiZhenDuanZl` 调用 0 次。
  5. 点「保存」：`saveBingLiJl`(200) → `saveBingLiZhenDuanZl`(200，落 2 条)；清本地缓存重开弹窗，直查后端 `getZhenDuanZlByConditions(bingLiJlId=…)` 回显 2 条。
  6. 顶部「诊断信息」页签只显示原有常规诊断（`131/141`），绑定诊断零泄漏。
  7. 只读查看态单击：`isEffectiveReadOnly=true`，表单禁用、隐藏「导入」只留「关闭」。
  8. 删除病程记录：`zuoFeiZhenDuanZlByBingLiJlId?bingLiJlId=…` 返回 `200`、`returnData=2`（作废条数）；库回读绑定 2 条 `zuofeibz=1`、常规 2 条仍为 `0`；临时加的 `mb_shujubd` 测试配置已删（剩余 0 条）。
- **同类「保存才落库」功能的取证口径**：
  - 「不提前落库」用接口调用次数＝0 证明，不看页面；
  - 「回显正确」先清前端本地缓存再重开，否则验的是缓存不是后端；
  - 「隔离」到既有常规入口做零泄漏对照，「联动作废」用接口 `returnData`＋库回读双证；
  - 测试中临时加的模板配置用完即删并回读剩余条数，不把测试绑定留在共享环境。
- **真机未覆盖、只有单测证据的项**（转测时请测试重点补，恰是上面的评审 P0 返工点）：暂存 `zanCunBz=1` 同步落库、直接签名保存、同一份病历二次保存（版本链换号后绑定迁移且不重复落库）、连续病历多病程同屏的单击定位与按节只读、保存失败重试不新建病历版本。

## 本地验证配方与评审返工点

- **未发布契约的本地联调**：`df-his-api` 只做本地 `:mic-jj-zhuyuan-api:compileJava :mic-jj-zhuyuan-api:install`（Gradle 6.8.3／Zulu JDK 8，`javap` 核对新增类与方法），`df-mic-jj-zhuyuan` 用**仓外 init script**（`gradle -I <scratch-init>`）把依赖指到本地 API JAR 并排除预存坏测试，不改任何构建或锁文件：`-x generateGitProperties --tests "*BingLiZhenDuanBindingTest" --tests "*BingAnSyServiceHuiXieTest" --tests "*BingAnSyServiceImplTest" --tests "*RuYuanZdTongBu*"`。
  - 该仓预存坏测试 `FeiYongControllerHzByConditionsSupplementTest` 用 JDK 10 语法，JDK 8 下挡 `compileTestJava`，定向跑测试须排除。
- `df-bff-lingchuanggy`：JDK 8 `gradle test --tests "*MoBanGlServiceImplStructuredDiagnosisTest" --tests "*MoBanGlServiceImplScoreExtractTest" -x generateGitProperties`。
- `df-web-zhuyuanysz`：Node 18.x／Vue 2.6.12，`node --test tests/bingLiWenShu/bingLiZhenDuanBind.test.mjs tests/bingLiWenShu/chaFangYs.test.js`（18/18）＋`vue-cli-service build --no-clean`。
- **SQL 门禁**：按单 schema 拆两份——`df_jj_zhuyuan`（`ADD COLUMN IF NOT EXISTS binglijlid varchar(64) NULL`＋`COMMENT ON COLUMN`＋`CREATE INDEX IF NOT EXISTS idx_zy_zhenduanzl_binglijlid`）、`df_bingli`（只补 `mb_shujubd.shujulx` 列注释写上类型 `4`）；`check_data_change.py --dir` 与 `--work-item` 均 exit 0。
- **门下省三轮独立复审的返工点**（2026-12-15 合线前：首轮 10 项＝3 P0＋5 P1＋2 P2，第二轮 4 项＝1 P0＋1 P1＋2 P2，第三轮终审 PASS；同类需求先自查）：
  - 诊断类型写回正文与伴生类型元素锁定；暂存也要同步绑定诊断；直接签名的 `onDocumentSaved`／`DIAGNOSIS_SYNC_FAILED_CODE`／`preSaveDiagKeys`／`updateYuanBingLi` 先后顺序；路由 `readonly=1` 与上级医师可编辑归档文书放行；诊断弹窗初始化竞态与顺序；同页签切文书清脏状态不误清其他未保存病程；`MoBanGlServiceImpl` 数字时间戳与同名跨类型合并拆分；`filterMode2DiagTypeOptions` 对齐活库字典 `10035`；`BingAnSyServiceImpl` NOT NULL 兜底与新建病程键迁移。
  - `normalizeZhenDuanLb` 把 3 位大类父码（`xx0`）展开为子码、跨类拷贝重定基目标大类前缀并补西医／中医分组首行标志；`preserveBlankFieldsFromExisting` 原地换病不串拷旧疾病的医保码与传染病属性；`mode2LoadError` 失败态防空表覆盖已保存诊断；`extractStructuredDiagnosisProps` 混合域保留对齐。
- **合线前交付评审两轮的返工点**（标题级）：
  - P0 保存失败重试版本链防重——病历保存失败后重试不能再建一份新病历版本；
  - P0 多病程跨节单击定位与只读判定——连续病历／多病程同屏时，单击要落到被点的那一节，只读判定按节而不是整份；
  - 另 5 项 P1、4 项 P2 与第 2 轮收口项（SQL 目录去重、`WenShuBase.preBingLiNr` 补锁）已闭环。

## 证据边界

拍板、提交号、命令与返工点由技能评审轮次只读工单目录（CONTINUITY、PRD §1.2／§8、交付评论、两份 SQL）回填，未读 5 仓工位源码、未重跑任何测试；返工点只有标题级描述，明细只存在于被审会话的评审子代理输出，工单目录未留存。2026-12-15 11:25 续：合线 SHA 区间、快照号、门下省三轮评审与 7 条用例表由 `CONTINUITY.md` §2~§5、`testcases/testcases.md` 回填；当时的证据是单测＋构建＋三轮代码复审。2026-12-15 12:10 续：「152 运行态验收」节由 `CONTINUITY.md` §2~§4 与 `testcases/testcases.md` 回填——8 条用例全部标注 152 真机通过，评论 `25058651` 内嵌图 1~9；门下省合线后三轮独立复审（`dc4d979f-2dad-4e6e-9c7f-29fdccc38084`）14 项全部闭环、终审 PASS。**评审轮仍只读工单目录**：Playwright 脚本、Jenkins 构建日志、接口与库回读的原始输出都没留在工单目录（无 `evidence/`、`e2e/`，截图只上了云效附件），结论以会话自述的台账为准、未独立复现；PRD 未同步运行态结果。真机未覆盖项见上节末条；云效仍「待开发」未转测，钉钉群通知已发。
