# DFHIS 病区护士站「临时转科」五仓链路与独立评审防坑口径（DFHIS-33554）

来源：`DFHIS-33554`（【广丰区人民医院】临时转科功能，父单 `ORIGIN-11957`），2026-12-12 经 5 轮 Codex 独立评审（R1→R5 `APPROVE`）并推送至 `df-his-api`（`dev` `5ee43c887` + Nexus `com.df.cbhis:mic-jj-zhuyuan-api:3.0.0-SNAPSHOT`）及四仓 `RC_2.16.1_250514`（`df-mic-jj-zhuyuan` `d00645bd3`、`df-agg-chuangweigl` `a549f00a3`、`df-agg-service` `8176202da`、`df-web-zhuyuanhsz` `2426fe46c`），已转「开发测试」并通知钉钉；16.1 环境执行 SQL 后部署联调与广丰 SP20 线移植（如需）待后续安排。

## 一、场景与五仓归属口径

- **业务场景**：原病区患者需临时转至协作病区（如本科室 ICU、中医护理、血透）做短期治疗，原科室护理等级与长期用药不停；目标病区办理「入科」时不得把原科室未停医嘱、医嘱执行单、药房领药申请单的病区改挂到目标病区；常规永久转科仍保持严格校验。
- **五仓真实归属**：
  - 前端：`df-web-zhuyuanhsz`（`ChuangWeiPai` 下 `ZhuanKeDialog.vue` → `DrawerZhuanKe.vue` → `ZhuanKeForm.vue` + `JianCeTable.vue`，待入科/安床入口经 `DrawerBox.vue` 复用 `DrawerZhuanKe`；取消转科在 `ZhuanKeBrTable.vue`）。**排除**：`df-web-pishisy` 同名副本组件属皮试输液，不属病区护士站。
  - 聚合层：`df-agg-chuangweigl`（SP20 现网与 16.1 并存）与 `df-agg-service`（`agg-zhuyuancwgl-service`，16.1 / 15.3 合并聚合服务），两仓须同步保持一致。
  - 住院微服务：`df-mic-jj-zhuyuan`（`BingRenXxController`、`BingRenXxServiceImpl`、`BingRenCzRzServiceImpl`、`ZyChuangWeiBdDslRepositoryImpl`、`ZY_ChuangWeiBd`）。
  - 共享契约：`df-his-api`（`origin/dev`：`mic-jj-zhuyuan-api` 下 `BingRenXxApi.zhuanKeZbq` 重载与 `DTO_ZY_ChuangWeiBd`）。业务仓本地 `mic-jj-zhuyuan-api` 已在 `settings.gradle` 注释废弃，禁止修改；发布 SNAPSHOT 后须删本地 `~/.m2` 临时包再在消费仓 `--refresh-dependencies` 编译并对缓存 JAR 做 `javap` 核验（详见 `dfhis-shared-api-contract`）。

## 二、核心数据与业务口径

1. **跨科与同科跨病区统一支持**：
   - 跨科转科（变动原因 `bianDongYy='4'`、`xiugaixm='转科'`、检测接口 `yeWuLx='3'`）与同科跨病区（如本科室 ICU，`bianDongYy='10'`、`xiugaixm='转病区'`、检测接口 `yeWuLx='6'`）勾选临时转科后**统一生效**：写床位变动表 `zhuankelx=2`、患者表 `yaopinbzybz=2`（含母婴同步）、患者操作日志 `zy_bingrenczrz.xinneirong` 末尾追加 `（临时转科）`。
   - 仅普通转科入口（`formType='0'`，含床位牌「转科」及待入科/安床「转科」）可见并允许临时转科；共用弹窗的「借床」（`formType='1'`）、「借床归还」（`formType='2'`）严禁混入（`ZhuanKeForm.vue` 不消费 `renderExtrList`，须在 `fuJiaFormList` 的 `showable` 中显式限制 `formType === '0'` 且有权限）。
2. **三表数据变更与先 SQL 后发版顺序**：
   - `df_jj_zhuyuan.zy_chuangweibd` 新增 `zhuankelx smallint DEFAULT 1`（`1`=普通转科、`2`=临时转科）。原实体 `ZY_ChuangWeiBd` 末行存在 0 调用的历史僵尸 `@Transient String` 同名字段，改为持久化 `Integer` 时须与 `DTO_ZY_BingRenXx` 中表示转入/转出方向（`1`/`2`）的同名字段清晰隔离。**发布铁律：必须先执行 DDL 再部署新版 `df-mic-jj-zhuyuan`**，避免实体全字段查询报缺列。
   - `df_jj_zhuyuan.zy_bingrenxx.yaopinbzybz` 语义扩展三态：`0`/空=转科后科室、`1`=转科前科室、`2`=不处理（临时转科）。
   - `df_zhushuju.gy_quanxian` 幂等插入三级权限 `转科_开启临时转科权限`（`quanxianjb=3`、`qiyongbz=1` 默认启用，`WHERE NOT EXISTS` 保留医院已有开关配置）。
3. **入科异步医嘱/药品病区保护（精准跳过，不误伤前置钩子）**：
   - 聚合层 `ZhuYuanChuWeiSupport.updateYiZhuBingQu` 前半段含「日间手术预入院导入（参数 `预约住院_日间手术是否启用`）」与「预约病人首次入科更新预约医嘱时间（`bingRenYzApi.updateYzByRuke`）」两个前置钩子。
   - **错误做法**：在调用方跳过整个 `updateYiZhuBingQu` 方法或在方法首行早退，误伤日间手术与预约医嘱。
   - **正确做法**：在 `updateYiZhuBingQu` 完成两处前置钩子之后，判断 `Objects.equals(bingRenXx.getYaoPinBzYbZ(), 2)` 时直接 `return`，仅精准跳过 `yz_bingrenyz`（`bingRenRk`）、`yz_yizhuzx`、`yf_yizhusqd` 三表病区更新；普通再转科仍按新选未发药品流向覆盖为 `0`/`1`。
4. **转科检测问题放行白名单**：
   - `JianCeTable` 调 `/winbff-zhuyuansf/bingRenGl/zhuYuanJc` 返回检测项列表。勾选临时转科时隐藏「未发药品流向」，并**仅豁免**原科室在用医嘱/药品类强拦截项（`jiaoYanXmId` 为 `'2'` 未停止医嘱、`'3'` 未发/退药品、`'5'` 未请领药品）；**必须保留** `'1'` 未复核医嘱、`'4'` 未转移费用、`'6'` 临床路径、`'7'` 执行科室未计费、CDSS 科室规则与住院转科前计费锚点 `110`。
   - 仅临时转科允许省略未发药品流向入参，**普通转科仍须强制校验未发药品流向非空**（不得因新增可选模式把普通转科入参约束全局放宽）。

## 三、5 轮独立评审拦下的 7 类高复用防坑清单

1. **权限只做前端隐藏、服务端零鉴权（R1 B1）＋重查权限期间沿用旧授权（R1/R2 m1）**
   - **错误做法**：前端隐藏复选框即认为权限已控，聚合层与住院微服务直接透传 `zhuankelx=2`；前端只在 `created` 查一次权限，或切账号/切入口重查期间保留旧授权。
   - **正确做法**：两个聚合服务（`df-agg-chuangweigl`、`df-agg-service`）及 `df-mic-jj-zhuyuan` Controller 入口在床位变更之前，均按当前请求头用户调三级权限接口校验 `转科_开启临时转科权限`——空用户、接口异常、非 `'1'` 一律 fail-closed 抛 `BusinessException` 拒绝；双聚合仓 `RootContext.unbind()` 后的 Seata XID 恢复 `RootContext.bind(xid)` 必须放入 `finally`，防止新增二次鉴权异常导致 XID 泄漏。前端重查权限前立即撤销旧授权、清空勾选并通知父组件，配合请求序号阻断旧响应回写。
2. **异步检测表强校验绕过与规则慢响应致 loading 卡死（R1 B2 → R2 N1/N2 → R3/R4 N2）**
   - **错误做法**：① 检测项初始为空数组被判“允许保存”；② 依赖 `showJianCeTable` 充当业务放行条件，修改科室后 `zhuanChuKsChange` 等慢响应的 `guiZeJyCommon` 返回才通知父组件，等待窗口内点保存可跳过全部保留强校验；③ 检测先完成 `success`、慢规则后返回，父组件在 `keShiBqChange` 中又把状态重置成 `loading` 导致保存按钮永久锁死；④ 用 `Array.isArray(orgData) ? orgData : []` 把 `null`/`undefined`/`{}` 吞成空数组误判通过，或静默过滤 `[null]`/`[{}]`/缺 `tiShiLx` 项；⑤ 用原生 `Number(tiShiLx)` 转换，**JavaScript 中 `Number("   ") === 0`**，纯空白字符串被当成非阻断级别 `0` 放行！
   - **正确做法**（见 `temporaryTransfer.js`）：① 实时计算 `requiresTransferCheck(data)` 与 `buildTransferTargetKey(data)`，规则校验中（`ruleChecking`）一律禁提交；② 统一由检测组件管理请求序号与 `idle/loading/success/error` 状态，迟到规则响应不得覆盖已完成检测；③ 仅当 `jianCeStatus === 'success'` 且 `checkedTargetKey === currentTargetKey` 方允许提交；④ 对响应做**元素级契约校验**（`isValidCheckResponse` + `parseTiShiLx`）：非数组、非普通对象元素、缺失非空 `jiaoYanXmId`、带 `jianCheJg` 但 `tiShiLx` 为空白字符串/布尔/对象/数组/`NaN`/`Infinity`/小数一律进 `error` 阻断提交。
3. **异步计费锚点期间双击重复提交（R2 N3）**
   - **错误做法**：在 `await executeAnchorPluginAction(...)` 之后才置 `saveLoading = true`，入口无重入保护，且锚点返回后不再复验当前目标检测态。
   - **正确做法**：进入 `handleSave` 立即检查并置 `saveLoading = true`，整段包 `try/finally` 释放；锚点执行完成后再次调用 `canSubmitTransfer(...)` 复验最新目标与检测结果后再发转科请求。
4. **取消转科误命中/误作废历史记录与抹零 `yaopinbzybz=2`（R1→R2→R3 M1）**
   - **错误做法**：① `ZyChuangWeiBdDslRepositoryImpl#getZuiJinZkJlByBingRenZyId` 原写死 `bianDongYy = '4'`，同科临时转病区（`'10'`）无法取消或误命中更早跨科记录；② 先按请求传入原病区 `bingQuId1` 过滤再 `limit 1`，多次转科（A→B 入科、B→C 入科、C→B 待入科）时旧页面可误命中第一条 A→B；③ 只查有效 `'4'/'10'` 忽略最新取消/入科事件，取消 B→C 后患者恢复 `ruKeBz=0`，旧页面再点取消会回溯作废历史 A→B；④ 取消回写按 `Objects.equals(1, yaoPinBzYbZ) ? "1" : "0"` 把临时转科的 `yaopinbzybz=2` 抹成 `0`；⑤ 直接按主键作废不校验原有效状态。
   - **正确做法**：① 按患者查询全生命周期最新有效记录 `bianDongYy IN ('4', '9', '10', '17')`（`orderBy` 变动时间倒序 + `chuangWeiBdId` 倒序），若最新事件为入科 `'9'` 或取消转科 `'17'` 直接返回 `null` 拒绝；② 核对最新记录为 `'4'/'10'` 且 `bingQuId1` 与请求原病区、`bingQuId2`/`keShiId2` 与患者当前目标病区/科室全部一致；③ 用条件原子更新 `zuoFeiActiveChuangWeiBd`（`WHERE chuangWeiBdId = ? AND zuoFeiBz = 0`）并校验更新行数 `> 0` 防并发重复取消/并发入科；④ 取消临时转科时保留 `yaopinbzybz=2` 与原变动原因对应的交易类型（`10` 或 `4`）。
5. **临时转科与「转科矫正」未互斥（R1 M2）**
   - **错误做法**：允许同时勾选临时转科与转科矫正；执行时 `clearCwBdByBingRenZyId` 按住院 ID 作废全部床位变动记录（含刚插入的临时转科记录），留下 `yaopinbzybz=2` 却无有效临时转科台账的脏数据。
   - **正确做法**：前端双向互斥联动，服务端在业务变更前显式拒绝同时传入临时转科与转科矫正。
6. **借床/借床归还与空目标/同目标的服务端校验盲区（R1/R2 M3）**
   - **错误做法**：仅凭交易类型 `4`/`10` 判断是否允许临时转科——原逻辑只在原科室=目标科室时读借床标志，跨科借床请求会被算成 `4` 绕过；且目标科室/病区为空或与当前完全一致时仍可能改写待入科与药品标志。
   - **正确做法**：双聚合服务与住院微服务在自动计费结束和床位变更之前，统一强制校验：借床标志必须为非借床（`0`）、目标科室与目标病区均非空、且目标科室或目标病区至少有一项与当前值不同。
7. **Vue 2 + `vxe-table` 真实刷新验证（R1–R3 m3）**
   - **错误做法**：只做纯函数断言、正则匹配源码或 `vxe-grid` stub 替身，未证明真实网格 `updateData()` 与 `$forceUpdate()` 能同步刷新图标、当前选中行与右侧详情。
   - **正确做法**：在单元测试中直接挂载真实 Vue 2 SFC 与真实 `vxe-table`（如 `temporaryTransferVue.test.cjs` 挂载 `vxe-table v3.8.24`），覆盖慢规则竞态、异常数组/空白 `tiShiLx`、锚点并发双击、权限切换撤销及真实表格图标与当前行保持。

## 四、证据等级与验证边界

- **已直接核实（源码与评审记录）**：`DFHIS-33554` 五仓独立克隆 reflog（`5ee43c887`/`d00645bd3`/`a549f00a3`/`8176202da`/`2426fe46c`）、`sql/DFHIS-33554.sql`、R1–R5 独立评审报告（`codex-review*.md`）及核心落地源码（`temporaryTransfer.js`、`ZhuYuanChuWeiSupport.java`、`ZyChuangWeiBdDslRepositoryImpl.java`、`BingRenXxServiceImpl.java`、`ZhuYuanCwGlServiceImpl.java`）。
- **引自交付台账（未在本评审重跑）**：后端 JDK 8 + Gradle 6.8.3 直连 Nexus 66/66 JUnit 通过（`df-mic-jj-zhuyuan` 排除存量 JDK 10+ 坏测试 `FeiYongControllerHzByConditionsSupplementTest.java`）、前端 Node 18 真实 Vue 2 + `vxe-table` 单测/ESLint/生产构建通过、`check_data_change.py` PASS、`javap` 验证 Nexus 快照 JAR。
- **未验证边界**：16.1 环境执行 `sql/DFHIS-33554.sql` 并部署重启服务后的真实门户联调与并发数据库实测尚待测试环境验收；广丰 SP20 线移植按需后续执行。

## 五、关联技能

- 共享契约 `df-his-api` 发布与消费验证：`dfhis-shared-api-contract`
- 数据变更 SQL 拦截规范与门禁：`dfhis-data-change-sql`
- 前端异步 loading 与竞态通用定式：`dfhis-domain-frontend-ui/references/dfhis-frontend-async-loading/SKILL.md`
- 聚合服务双仓（`df-agg-chuangweigl` / `df-agg-service`）15.3 稀疏移植：`dfhis-agg-requirement-merge`
- `df-mic-jj-zhuyuan` 存量坏测试排除：`dfhis-java-unit-test-guide`
