# 门诊患者病历书写权限控制四仓口径（门诊_启用患者病历书写权限控制=0/1/2）

> 来源 `DFHIS-33555`（2026-12-12，河南息县人民医院，门急诊医生站；**已交付四仓 feature 分支并合入 `RC_2.16.1_250514`，SP20/15.3 合线与共享测试环境真实门户联调待推进**），前置关联 `DFHIS-31790`、`DFHIS-33077`。
> 证据等级：技能评审直读四仓工位源码与 reflog、`delivery-comment.md`、`CONTINUITY.md`、`PRD_AND_CODE_ANALYSIS.md` 及 `release16/evidence/` 全套日志（`remote-heads.txt`、`bff.log`、`mic.log`、`mzweb.log`、`zyweb.log`、`mz-adjacent.log`、`sql.log`、`lint-base.log`、`lint-retry.log`、`lint-delta.log`）。未复跑单测与构建；共享测试环境真实门户联调与息县人民医院所在 SP20 线合线尚未执行（见 §4 证据边界）。

## 1. 业务场景与参数三档口径

- **典型医院配置**：医院设「门诊病历_接诊有效期限」为 `3|天`、「门诊归档_自动归档期限」为 `7` 天。第 4 天患者已超接诊期但未归档时，医生不能再点击「接诊」下达新治疗/药品医嘱（底部「接诊」按钮须直接置灰），但仍须允许补充修改门诊病历、门诊首页、病历文书；满 7 天归档后全部锁定。
- **参数位置**：`df_zhushuju.gy_canshu`，`yingyongid='00'`、`tenantid='0'`、`canshuid='门诊_启用患者病历书写权限控制'`，默认/缺省值 `'0'`；前后端读参数统一先 `trim`，未知值回退不控制：
  - `'0'`：不控制（保留原有接诊有效性、业务锁及 16.1/15.3 既有未接诊预览保护）。
  - `'1'`：严格全控——已归档（`guidangbz >= 10`）、超 `门诊病历_接诊有效期限`（留观在观 `liuGuanZt=1` 豁免；留观出观 `liuGuanZt=2` 在 `df-bff-lingchuangmz` 与两前端仓按 **`chuGuanSj` → `liuGuanJsSj` → `shouZhenSj`** 优先回退，`df-mic-lc-menzhen` 实体无 `chuGuanSj` 字段按 `liuGuanJsSj` → `shouZhenSj`；普通按首诊时间 `shouZhenSj` 起算；单位统一兼容 `天`/`day`〔自然日差 `>= limit`〕与 `小时`/`hour`〔分钟差 `> limit * 60`〕）、超 `门诊病历_病历书写有效期`（默认 `24|小时`，日单位比较 `> limit`）三者命中其一即拦截编辑、新增、删除、签名。
  - `'2'`（DFHIS-33555 新增）：**仅控制已归档（`guidangbz >= 10`）**，不控制接诊有效期限与病历书写有效期。
- **归档阈值口径坑**：
  - **错误做法**：沿用原实现 `guiDangBz == 10`（会漏控 `20` 病案已归档状态）。
  - **正确做法**：四仓与 `mixins/menZhenInit.js#isGuiDangBz` 统一按「非空（排除 `null`/`undefined`/`''`）且 `>= 10`」判定已归档，覆盖 `10`（已提交归档）与 `20`（病案已归档）。
- **留观出观时间与小时单位口径坑（对抗复审 P1 修复）**：
  - **错误做法**：留观出观只读 `liuGuanJsSj` 忽略 `chuGuanSj`，或把超接诊有效期提示写死成「有效天数」（当参数配成 `N|小时` 时文案失真）。
  - **正确做法**：`df-bff-lingchuangmz`、`df-web-menzhenysz`、`df-web-zhuyuanysz` 统一按 `chuGuanSj || liuGuanJsSj || shouZhenSj` 取起算时间；`df-web-menzhenysz` 以单一真源 `getMzJieZhenExpireStatus(visit, canShuList)` 同时支持 `天`/`day` 与 `小时`/`hour`，并按单位输出「有效小时数 / 有效天数」对应警告。
- **参数 SQL 升级铁律**：
  - 新库 `INSERT ... SELECT ... WHERE NOT EXISTS` 初始化 `canshuzhi='0'`；
  - 存量库 `UPDATE` **只更新** `canshums`、`canshuzhipz`（`VALUELIST` 补档位 `2`）、`queshengzhi`、`xitongbz` 及修改审计列，**严禁覆写医院现网已配置的 `canshuzhi`**；
  - 变更后按需清理 Redis 缓存键：`DEL GONGYONG:CANSHUXX:门诊_启用患者病历书写权限控制`（前端本地缓存 `tb_canshu` 需重新登录刷新）。

## 2. 四仓消费拓扑（改动必须四仓对齐）

| 仓库 | 关键文件 | 覆盖入口与口径要点 |
| --- | --- | --- |
| `df-bff-lingchuangmz` | `MenZhenPatientRecordWritePermissionRule.java`、`MenZhenPatientRecordWritePermissionSupport.java`、`sql/DFHIS-33555.sql` | 守卫 `MenZhenBingLiWenShuController` 病历文书保存/编辑/删除/签名/批量签名/恢复（10 个接口）；档位 `2` 时跳过两项时限参数查询，但仍必须校验文书就诊归属与就诊存在 |
| `df-mic-lc-menzhen` | `mic-lc-menzhenjz/.../support/MenZhenPatientRecordWritePermissionSupport.java` | 守卫 5 处下游：`ApplicationServiceImpl`、`JiuZhenBingLiServiceImpl`、`MenZhenXinXiYeServiceImpl`、`CaServiceImpl`、`GongXiangYfCfJsService` |
| `df-web-menzhenysz` | `src/utils/menZhenPatientRecordWritePermission.js`、门诊病历主页面 `index.vue`、`mixins/menZhenInit.js`、`mixins/menZhenjiuZhenHelper.js`、`src/assets/mixins/mengZhenCommonHelper.js`、`src/pages/menZhenShouYe/index.vue` | 门诊病历主页面与门诊首页共用；门诊病历另须处理 `StepOfBingLiSxx`、未接诊守卫协同、「接诊」按钮置灰、超期预览文案宽度以及保存成功/失败状态回写（见 §3） |
| `df-web-zhuyuanysz` | `src/utils/menZhenPatientRecordWritePermission.js`、`src/pages/bingRenTabs/bingLiWenShu/index.vue` | **高频漏改陷阱**：门诊医生站「病历文书」页签跨应用加载住院医生站仓的 `bingLiWenShu` 模块（住院患者分支豁免，门诊/急诊患者走本工具）；改门诊权限参数漏此仓会导致病历文书前端与后端 BFF 口径分裂 |

- **已排除的非消费仓**（工单核对结论，无需同步改）：`df-web-yewugymk`（仅批量签名代理路由）、`df-mic-bingliku`（已移除门诊权限守卫）、`df-his-api`（无共享契约变更）。

## 3. 门诊病历主页面五处易踩协同点

1. **隐藏的旧书写有效期校验 `StepOfBingLiSxx`**
   - **错误做法**：只改 `menZhenPatientRecordWritePermission.js` 放行档位 `2`，不改保存流水线。`src/assets/mixins/mengZhenCommonHelper.js#StepOfBingLiSxx` 在调用 `warnIfMzPatientRecordWriteDisabled` 之后仍保留独立旧校验（读 `门诊病历_病历书写有效期`，默认 24 小时），超 3 天未归档患者点「完成/检查中/保留中」保存照样被拦。
   - **正确做法**：抽同源纯函数 `shouldSkipLegacyBingLiWriteLimitCheck(canShuList)`（档位为 `'2'` 返回 `true`），在 `StepOfBingLiSxx` 通过统一写权限检查后直接 resolve 跳过旧时限段；`StepOfCaQianMing` 不得误用该豁免。

2. **与 `DFHIS-33077` 未接诊写权限守卫的交互**
   - **场景**：16.1/15.3 线已合入 `DFHIS-33077`（`btnData.jiezhen !== true` 即强制只读预览）。患者超接诊有效期后「接诊」按钮置灰，医生无法点接诊，`btnData.jiezhen` 恒为 `false`。
   - **错误做法**：为让超期患者能改病历而撤掉未接诊守卫，或放宽整页接诊态（会导致超期患者又能下医嘱或诊间支付）。
   - **正确做法**：在 `getMzPatientRecordWritePermissionForPage(visit, canShuList, pageJieZhen)` 中仅对「`mode === '2'` 且 `isMzPatientVisitReceived(visit)` 且 `isMzPatientJieZhenExpired(visit, canShuList)`」放行病历正文与保存（归档后仍返回 `archived` 锁定）；未接诊新患者与未超期预览患者维持 `notReceived` 只读。诊断/检查治疗/处方（`:is-cha-kan="!isMzPatientRecordReceived"`）、套用（`:is-tao-yong="!isMzPatientRecordReceived"`）与「诊间支付」（`:disabled="btnData.jieSuan || !isMzPatientRecordReceived || isMzPatientRecordWriteDisabled"`）继续受真实接诊态约束。

3. **超接诊有效期「接诊」按钮置灰与保存前后三处状态回写漏洞（含对抗复审 P1 修复）**
   - 底部「接诊」按钮绑定 `:disabled="isMzPatientRecordReceived || isCurrentVisitJieZhenExpired"`，复用同源 `isMzPatientJieZhenExpired`（留观在观 `liuGuanZt === 1` 不置灰）；`performJieZhen` 发现过期时先 `btnUseEnable(true)` 锁定医嘱/诊间支付/转入院。
   - **漏洞 ① `btnSave` 异常回写解锁**：`btnSave` 的 `catch` 块原有 `this.btnUseEnable(false)`，会把 `btnData.jiezhen` 置为 `true`；在档位 `2` 超期免接诊保存失败时，会误解锁医嘱与诊间支付。须在保存前捕获 `wasJieZhenBeforeSave = this.btnData.jiezhen === true`，异常时若 `!wasJieZhenBeforeSave`，恢复 `btnData.jiezhen = false`、`btnData.jieSuan = true`、`btnData.zhuanruyuan = true`。
   - **漏洞 ② 保存成功解锁「诊间支付/转入院」（`mixins/menZhenjiuZhenHelper.js`）**：保存成功后原代码会执行 `this.btnUseEnable(false)` 与 `this.btnData.jiezhen = false`，顺手将 `btnData.jieSuan` 与 `btnData.zhuanruyuan` 置为可点。须紧跟 `if (this.isCurrentVisitJieZhenExpired)` 强制重锁 `this.btnData.jieSuan = true`、`this.btnData.zhuanruyuan = true`。
   - **漏洞 ③ 保存后自动重接诊误报提示（`mixins/menZhenjiuZhenHelper.js` 与主页面 `index.vue`）**：检查中/保留中保存完成后，若命中参数【门诊病历_保留中和检查中是否继续接诊】=`1` 或默认分支，原代码会继续调用 `btnJieZhen(...)`；超期患者保存完立刻触发「有效天数已过期，不能被接诊」误报弹窗。须在调用前判断 `this.isCurrentVisitJieZhenExpired`，超期时只走 `refreshNow()` / `refresh()`，不再调 `btnJieZhen`。

4. **超期预览提示条文案与容器宽度（对抗复审 P1 修复）**
   - **错误做法**：顶部蓝条继续显示固定的「病历预览模式，请点击接诊按钮进行编辑！」——超期时「接诊」按钮已置灰，提示与交互矛盾；改长文案后未调整 `df-tag` 宽度会被 `overflow: hidden; white-space: nowrap` 截断。
   - **正确做法**：抽纯函数 `getMzPreviewModeBannerText(visit, canShuList, permission)` 按场景分态输出（超期且可编辑提示「已超过接诊有效期限，不可继续接诊开立医嘱，未归档病历可直接编辑保存！」；已归档提示归档锁定；其余超期提示不可接诊；未超期保留原预览文案），并将提示 `df-tag` 样式改为 `min-width: 480px; max-width: 680px; width: auto; padding: 0 12px`。

5. **跨发布线（SP20 vs 16.1）移植注意**
   - 河南息县人民医院运行于 `release_2.15.3_SP20_261013` 线，该线尚未合入 `DFHIS-33077` 未接诊写权限守卫；移植到 SP20 时须对照 `df-web-menzhenysz` 的 `menZhenPatientRecordWritePermission.js` 与主页面是否存在 `getMzPatientRecordWritePermissionForPage`、`isMzPatientRecordReceived`，避免硬搬引入无关行为变化。

## 4. 交付状态与证据边界（DFHIS-33555）

- **四仓提交与 16.1 远端回读（均 1 条干净提交，提交说明为工单完整 URL）**：
  - `df-bff-lingchuangmz`：`feature-DFHIS-33555` `04805eea56ed6c3bcc6894b2df69863d715d3a1d` → `RC_2.16.1_250514` `282855e70b7747b84ce0983a20109f5a27295898`
  - `df-mic-lc-menzhen`：`feature-DFHIS-33555` `f9ed87fc98618df101e1eb43da67b378fee339dd` → `RC_2.16.1_250514` `62b780a9c219cb63c4179aa6670291ce349aa6cd`
  - `df-web-menzhenysz`：`feature-DFHIS-33555` `4bf30ef0f42cd5bc6f437e86bbfcb835277da042` → `RC_2.16.1_250514` `851ca8f3b06466d29bf82217ea380522f38efe0d`
  - `df-web-zhuyuanysz`：`feature-DFHIS-33555` `2605e1801e06481cc63ee2209a97b2af5ad5c2ce` → `RC_2.16.1_250514` `43e4beda4cc7baf93deac63d952cffad32eb7e04`
- **已落盘验证证据（含 16.1 合线复验 `release16/evidence/`）**：
  - **独立对抗复审**：发现并修复 1 项 P0（构建改脏文件）、3 项 P1（提示文案与宽度、超期保存后转入院/诊间支付解锁及自动重接诊误报、留观出观时间与小时单位口径）与 2 项 P2（单测补强）。
  - **后端编译与定向单测**（Zulu JDK 8 + Gradle 6.8.3 + 仓外 `-I` init 脚本绕过存量 `MockedStatic` 坏测试）：`df-bff-lingchuangmz` `:compileJava` + 3 套件 27/27 PASS；`df-mic-lc-menzhen` `:mic-lc-menzhenjz:compileJava` + 4 套件 19/19 PASS。
  - **前端单测、Lint 与构建**（Node 18.x）：`df-web-menzhenysz` Jest 2 套件 30/30 PASS + 按钮契约/邻接回归通过 + `vue-cli-service build` 成功（`mengZhenCommonHelper.js` 触发 ESLint 基线崩溃，按双规则关闭做基线/候选逐文件差分 `78 vs 78` 零新增，见 `dfhis-frontend-unit-test-guide`）；`df-web-zhuyuanysz` Jest 3/3 PASS + `menZhenWriteProxyRoutes` 34 断言通过 + `vue-cli-service build --mode test` 成功（使用匹配 `vue@2.6.12` 依赖）。
  - **SQL 门禁与云效回写**：`sql/DFHIS-33555.sql` 过 `check_data_change.py`（PASS，已对照最新在线规范）；云效已落开工评论 `24996121` 与交付评论 `24995924`，流转「开发测试」并交接文书开发测试负责人。
- **尚未完成（验证边界）**：
  - **运行时 UI 验证（`runtime_ui: not_verified_pending_shared_deploy`）**：尚未在共享测试环境部署四仓制品并做真实门户 E2E 联调；
  - **SP20 / 15.3 合线**：息县人民医院所在 `release_2.15.3_SP20_261013`（及 `release_2.15.3_250515`）尚未合线与现场复验。

## 关联技能

- `dfhis-domain-frontend-ui`：[dfhis-menzhenysz-frontend-map](../../dfhis-domain-frontend-ui/references/dfhis-menzhenysz-frontend-map/SKILL.md)（`DFHIS-33077` 门诊病历未接诊写权限链与 keep-alive 切患者残留守卫）
- `dfhis-data-change-sql`：`gy_canshu` 数据变更 SQL 规范与门禁校验
- `dfhis-company-environment`：Redis 参数缓存 `GONGYONG:CANSHUXX` 清理口径
- `dfhis-java-unit-test-guide`：仓外 `-I` init 脚本缩小 `sourceSets.test.java` 范围绕过存量坏测试
