---
name: dfhis-menzhenysz-frontend-map
description: DFHIS 门诊医生站前端仓（df-web-menzhenysz）代码地图与陷阱。用于门诊医生站需求/卡顿/性能/加载慢、模板数据绑定 getShuJuBdSjs 缺键 eq(null) 报错/诊间挂号跳接诊、诊间挂号弹窗 E2E 自动化障碍、门诊手术申请 OperationApply/shouShuGl/手术级别 SHOUSHUJBID 字典同步、门诊日志 menZhenRz/按回车查询/df-search-bar 回车不触发、门诊首页 menZhenShouYe/jiBenXxForm 现住址必填误报、mzBingRenLb 病人列表、menZhenBl 门诊病历、病历查询页 bingLiChaXun 未选病人自动请求/bingRenId 不可为空、病历右键菜单显示不全/浮层遮挡/滚动、未接诊病历仍可编辑/病历预览模式写权限/menZhenPatientRecordWritePermission/切病人后守卫失效/接诊标记残留/守卫切换复现、留观科室与入留观时不同/就诊科室被登录科室覆盖/liuguanzt 留观状态/lg_liuguansqd 入观科室/开单科室选择弹窗/门诊病历_首次接诊是否同步就诊科室、历史病历就诊记录排序、历史病历套用药房允许清单/执行科室名称回退/来源科室快照/入口参数门、历史病历套用中药/草药处方重复/删后重套/库存分配/库存回填顺序/组套整方拒绝/删方 tableData 残留、生命体征行/呼吸不显示/保存报请填写生命体征信息/tiZhen/cmpTiZhen、打印病历或二次完成后 0 值体征整项丢失/getTiGeJcData truthy 过滤吞 0、接诊/二次接诊、开立药品、周期频次发药数量/QOD 隔日执行频次数量计算不对/执行日期位图按实际执行天数累计/位图字段大小写读错静默走兜底、医嘱数量与收费数量不一致/daYinJl 打印剂量兜底成 1（收费初始化四入口）、退费申请/退费申请单打印/cmpTuiFeiSq、已收费草药处方新增删除仍可点/cmpCaoYaoCf 左右表 disabledButtons 行号、医嘱打印弹窗新增单据页签（皮试单 cmpDyPsd/输液单 cmpDySyd 克隆模板/geiYaoFsLx 15 皮试口径、换模板后打印验收、报表 SDK 与锐浪 PRT）、门诊处方打印慢/重复打印/loadingPirnt 单飞/joinQueue 加入打印队列、中医诊断、证候、治法、diagnosis.import、导入病历/导入历史医嘱 daoRuYiZhuDialog/daoRuYzLiShiPanel 与内存快照取数、组套检查治疗备注/yiShengZt、推荐组套定位、orderset.open、我的组套科室下拉/挂号与临床属性/xingZhiSx、cmpJianChaCz/cmpXiChengCfNew 同名副本、西成药处方回车失焦/editCell 焦点链、病人信息加载中遮罩、门户预加载/apps/10 资源风暴、壳启动白屏/切系统白屏/loadWebBui/web-bui 阻塞/child-view entry 时间戳绕缓存、病历与诊断/处方表格整页同时空（jieZhenPath 先重置后请求、内层 catch 吞错、xiTongSj 空指针不阻断父级 Promise.all；点「接诊」即整页恢复=进入时就诊 DTO 未就绪）、页归属冻结键 patientPageOwnership/请求代际 _recordLoadRequest/切页签重载覆盖未保存内容/病历返回数据不完整或与当前就诊不一致、重开同患者手动关闭报 Cannot read properties of undefined (reading 'on')/clean.mixin 延迟清理误删 Vue 2.7 _scope/$alert 构造失败等场景；改 menzhenysz 或 df-web-main 病人页签/门户预加载/壳启动与切系统链路前先读本地图，避免改到废弃副本或重复做已落地的优化；诊断录入后页面自动跳回病历区/光标被拉走/校验问题面板聚焦类问题按「诊断录入后页面跳回病历/光标被拉走」节查诊断变更链的隐式编辑器读取与修复口径；开立证明 kaiLiZm/诊断证明书模板只读/他人开立三级权限/未保存内容被打印按「开立证明 kaiLiZm 只读矩阵与打印口径」节查只读唯一落点与按行传值口径；历史病历套用诊断报「诊断套用超时未完成，请稍后重试」/规则引擎 guiZeYq.open 永久 pending/锚点 4 插件超时 60s 拖垮 30s 步骤超时/cmpZhenDuanNew 双副本同步按「历史病历诊断套用超时、规则引擎与锚点 4 降级口径」节查时限预算与降级规范；门诊/病区医生站病人列表点击姓名列头按 Unicode 乱序而非拼音码排序/shuRuMa1/df-dx-table 原生排序覆盖 handleCellClick 手工重排/calculateSortValue 与 sortingMethod 组合打包/ZaiYuanBrTable 主子表列排序与遗留 pingYingPaiXu 陷阱按「门诊/病区医生站病人列表姓名拼音码排序与 df-dx-table 列排序口径」节查双仓修复口径；历史病历切换就诊后套用串套未选中的检查检验/西成药项目、子组件勾选态残留、getSelectedList 忽略入参、表格未就绪先写 selectedRowKeys 触发 @selection-changed 自取消、loading 期间误点套用，按「套用历史病历串套：切换历史就诊未清子组件选中态」专题查四道防线。
---

# df-web-menzhenysz 门诊医生站代码地图

历史病历切换就诊后「套用」串套未选中的检查检验/西成药项目（DFHIS-33584，已合 16.1 与 15.3），先读 [套用历史病历串套](references/history-visit-apply-stale-selection.md)。

主壳加载其它业务子应用、VTE 页面硬编码或 qiankun 弹窗更新/关闭改造，先读 [标准微应用接入](references/standard-micro-app-integration.md)。

来源：DFHIS-32282（岳西中医院门诊医生站卡顿，2026-09-03）交付过程核实。

## 周期频次（zhouQi>1）发药数量与执行日期位图（2026-11-16，SP20 线 cdb1115 已交付）

场景：息县人民医院「隔日执行频次数量计算不对」。门诊医生站西成药处方选 QOD/三日一次/每周二三次等周期频次时，数量随天数跳变（QOD 1 天算 2 支、2 天只 1 支）。凡「用药天数与数量对不上/周期频次数量不对」类需求先按本节定位。

- **唯一计算入口**：`src/assets/mixins/mengZhenCommonHelper.js` 的 `getYaoPinCount(curPinCi, curMenzhenYz)`（SP20 基线约 9650 行，行号随发版线漂移，按函数名定位）。调用方是西成药真身 `cmpXiChengCfNewTemp.vue` 的 `handleJlChange` / `handleYongYaoTsChange` / `handleShuLiangChange`。后端门诊 BFF 不重算处方数量（只有输液 `ShuYeGuanLServiceImpl` 用周期字段），改口径只改这一处前端。
- **旧算法（缺陷本体）**：`zhouQi > 1` 分支在用药天数 ≥ 周期时按「满周期数 × 每周期次数」，否则按 `天数 / 周期 + 1`。QOD 天数 1 得 1.5 个执行日，向上取整成 2 支——执行日不是整数、也没有业务含义。别把它当取整问题，根子在计数因子。
- **正确口径**：`df_zhushuju.gy_pinci.zhixingrq`（库列名）是执行日期位图，长度 = `zhouqi`，第 N 位 `'1'` = 从开立当天起第 N 天执行，现存周期频次首位全为 1（开立当天执行）。执行次数 = 在用药窗口 `[0, 天数)` 内累加 `mask[i % zhouQi] === '1'` 的天数。现网形状：Q48H/QOD `'10'`、Q3D `'100'`、QW `'1000000'`、W2D `'1001000'`、W3D `'1010100'`、W4D `'1111000'`、W5D `'1111100'`；Q72H 位图是空串，需兜底「每周期前 `zhouQinCs` 天」。数量 = 最小单位剂量 × `yiRiCs` × 执行次数 ÷ 包装量，`menZhenQzFs` 三种取整（0/1/2）语义不变。
- **接口字段名陷阱（本次返工点）**：`getListMenZhenSy` 返回的频次行里，位图键是 9 字符驼峰（GY_PinCi 列 ZHIXINGRQ 的标准驼峰大小写，可核字节 122,104,105,88,105,110,103,82,113；用 node 在真实响应里打键名即可复算），**不是** DTO 注释所写列名的全小写 `zhixingrq`。首版工具读 `pinCi.zhixingrq`，取不到就静默走 `zhouQinCs` 兜底：页面照常出数、无任何报错，只有拿字典位图逐项比对（W3D 1 天得 3 而非 1）才发现。改频次/数量前必须用 node 读真实响应或源码字节核对键名（渲染层占位/正则猜名不算证据），并在回归里加「源码含驼峰键、不含 `pinCi.zhixingrq`」的漂移断言。
- **落地结构（可照抄）**：`src/assets/utils/` 下新增纯函数 `getPinCiZhiXingCs(pinCi, 用药天数)`——`zhouQi <= 1` 返回 `null` 让调用方走原逻辑；天数非正返回 `NaN`（保留原「天数未填不静默给默认量」）；位图缺失/长度不符/全 0 走 `countByZhouQinCs` 兜底（满周期 × min(zhouQinCs,zhouQi) + min(余数,…)）；小数天数按 `Math.ceil` 计。`getYaoPinCount` 的 `zhouQi > 1` 分支只把计数因子换成 `zhiXingCs`，`zhouQi <= 1`、取整、单位换算、返回结构一律不动。回归 `tests/menZhenBl/` 下纯 node 套件 15 例：QOD 1..5 → 1/1/2/2/3、W3D 14 → 6、W2D、Q3D、QW、Q72H 空位图兜底、`zhouQi<=1` 不动、天数 0 → NaN、三种取整、字段名漂移。
- **未覆盖/回迁**：`calcYongYaoTsByYaoPinShuLiang`（数量反算天数）仍是简单除法，受参数【医嘱_用药天数是否根据发药数量计算】控制（152 默认关），未同口径改；`xingqibz=1` 星期锚定频次现库不存在，未覆盖。同一段逻辑在 SP18/SP19/SP20/RC 四线一致（仅行号不同），修一条线要按发版线回迁。
- **151 运行态取证配方**：`sessionStorage.devDebug='test'` + `sessionStorage['df-web-menzhenysz']='//localhost:8024'` 挂本地包 → 登录 151 门户 → 选【040101】门诊医生站 → 选科室（皮肤科门诊）→ `globalEvent.emit('openPatientTab', row)` 开病人 → 找同时有 `handlePinCiChange` 与 `tableData` 的西成药 vm（按 `$options.name` 排除 `cmpJianChaCz`）→ 先 `setChengZu()` 成功 → 目标行写 `row.pinCiValue = {pinCiId, pinCiMc, pinCiLx}`（小写键）和用药天数字段 → `await vm.handlePinCiChange(row, 'pinCi', index)` → 读行数量与网格单元格。**不要 stub `onUpdate`**：stub 后表格不更新，会误判「处理器算对但界面没变」；要放行让它真实回写。整轮只改内存态，验完回查 `df_lc_menzhen.mz_yizhu` 原行（频次/数量/`xiugaisj`）确认未落库。频次列表接口实为 `winbff-linchuangmz/menZhenBingLi/getListMenZhenSy`，重放旧参数常匹配不上，改为在 response 监听里直接取 `returnData.list`。
- **Vue 实例取方法源码**：`vm.someMethod.toString()` 在 Vue 2 只得到 `function () { [native code] }`（methods 被 bind 到实例），真实源码要读 `vm.$options.methods.someMethod.toString()`；生产/压缩包还会被 webpack 重写为 `Object(_assets_utils_x__WEBPACK_IMPORTED_MODULE_39__["getPinCiZhiXingCs"])(...)`，用源码反查字段名/分支时正则要留 `\s*` 与 `[^(]*\(` 余量。
- **基线既有失败**：menZhenBl 纯 node 套件本线 20/21，唯一失败 `editorLoaderGuard.test.js` 的原因是缺兄弟仓 `df-web-main/src/utils/nativeEditorAsset.mjs`（单独检出 menzhenysz 时必失败），不是本次回归，别去修它。

## 历史病历套用药房清单与名称回退（DFHIS-33149，2026-11-12）

- **证据等级**：152 门户 devDebug 实跑「病历页历史病历抽屉 -> 仅勾处方 -> 套用」，修复前后均为 2 个处方头/2 条医嘱，清单外药房、科室 ID、名称由存在变为全部回退当前默认。来源科室为后端原始返回，未回补；病人上下文接口故障曾用行数据垫片。验证止于未保存状态，无客户现场收费发药与落库验收。
- **入口参数门必须在实际实例核对**：`importBingLiCx -> taoYongPath -> taoYongpPathOfChuFang -> generateXiChengCf` 在本次 `MenZhenBl` 实例中 `zhiXingKsCanShuMzBrXcy='1'`。`cmpChuFangNew.importLiShiCf` 虽共用生成器，实际未取得同一参数，修复前后相同。只凭共享函数推断「两个入口都能复现」是错误做法；复验记录调用实例、参数值、来源字段和分支命中。
- **当前应用准入**：全院 `allYaoFangLists` 能反解药房不等于当前应用可开立。按 `dangQianYyDyYf` 对应西药/成药/草药/颗粒剂允许清单判定，清单外回落既有默认；空清单兼容原行为。库存试算共用解析方法仅证明选择口径共用，不代替真实库存和发药测试。
- **回退顺序陷阱**：先改科室 ID，再拿改过的 ID 决定名称是否保留，会留下来源名称。`generateXiChengCf` 与 `setDefaultKuFangYyAndKs` 都必须先取 `copiedSourceZxKs`，药房、科室 ID、名称从同一来源快照决定。验收同时断言三项和清单内反例，不能只看 ID。
- **复用操作与脚本边界**：见 `dfhis-e2e-reuse/scripts/DFHIS-33149/e2e/README.md`；保留原需求运行证据，脱敏参数化副本只做语法校验，复用后须重新执行，不继承旧对象、默认科室或已验证标签。

## 草药 dtoState 与超量弹窗（DFHIS-32353）

`cmpChufang.vue` 对删除态同时写 `dtoStateEnum.Delete`（数字 2）和 `'Delete'`。草药保存拦截必须覆盖 `[2, '2', 'Delete']`，不能只 `includes(2)`。超量弹窗 `yaoPinChaoLiangDialog` 用 `v-show` 保活，串行二次打开必须在 `value=true` 时清空 `chaoLiangSm`，否则会把上一轮理由带进下一轮。详见 `dfhis-reopen-lessons` 第 30 条。

## 历史草药处方套用重复与删后重套（2026-11-03，合成行为+真实页面主路径已验证）

- **场景与证据**：门诊医生站套用多张历史草药处方，库存模式 1 遇缺货时，旧版 `processKuCunPd` 把跨方 `totalYzList` 塞进首张处方，后续又逐张生成。用真实库存方法和选择弹窗、合成两方各一味同名缺货药及一味有货药复现：只保留第二方缺货药后，首张输出 `[B缺货,A有货,B有货]`，第二张输出 `[B缺货,B有货]`；弹窗两行分别携带 `PROBE-OLD-A` / `PROBE-OLD-B` 试算处方 ID。早期试算生成处方用 stub；独立测试又执行了真实 `generateXiChengCf`、`generateChuFang`、`generateYiZhu`：新处方头使用新序列号，医嘱和费用均引用这个新 `chuFangId`，`zuTaoCfId` 保留。外部接口和无关临床校验仍为替身，不能据此宣称医院现场根因已证实。
- **错误做法**：把截图或“无库存”猜测当现场根因、把所有确认药品回填首张、按药名全局去重，或未保存处方删除时用 `chuFangId === targetName` 过滤 `originalCfData`，误删其他方、留下目标方。跨方同名药可以各有一行。
- **正确做法**：草药历史来源按 `prepareChuFangList[index].chuFangId` 与试算医嘱的**新** `chuFangId` 对应，逐方回填后再生成；不要用历史处方旧 ID 或药名匹配新试算医嘱，也不要改西成药合并首张的路径。`cmpChufang.vue`（模式 1）与 `cmpChuFangNew.vue`（模式 2）删除未保存方时保留 `chuFangId !== targetName`，已保存方继续留 Delete 墓碑及医嘱、费用删除态。
- **独立反例与返修规则（2026-11-03 最终独立复验）**：①同一来源先有货后缺货时，直接用 `kuCunConfirm.concat(kuCunCzList)` 回填，或组套先按 `zuTaoCfId` 分组后整组赋值，都会把缺货药排到有货药前；历史和组套都应沿 `prepareChuFangList[index].dtoMzYiZhuKlList` 的原顺序，以新处方 ID + 医嘱 ID 逐条找弹窗选中的行，组套先按 `zuTaoCfId` 限定所属方，不按全局药名去重。②组套 A 全缺货且全部拒绝、B 选择替换时，只遍历有选择结果的分组会让 A 的原缺货药残留；须逐张覆盖来源方，零选中的方也应清空明细。③删未保存方不能只检查页签、`originalCfData` 和重套后的 DTO，删除完成当下还须检查两种开立模式的 `tableData` 已去掉该方，同时确认已保存方保留 Delete 墓碑。首轮独立测试 2/6 通过；第一次返修后追加组套方内顺序反例仅 6/7，虽然该反例在 RC 基线也失败，但属于本次验收范围，不应按“存量”排除；第二次返修后独立测试最终 **7/7**，历史重套 **15/15**，真实生成器 **1/1**，RC 组套 **13/13**，合并 **3/3**。用例见 `tests/menZhenBl/caoYaoInventoryIndependent.test.js`；来源：隔离测试报告 `evidence/testing/REVIEW.md`（基线 `1da879f4a`）。接手仍应对当前源码重新运行用例，勿把先前失败数字或实现者自测当作现行结论。
- **验证边界**：上述行为来自生产方法加外部接口替身的合成数据；真实 `generateXiChengCf`、`generateChuFang`、`generateYiZhu` 的处方头、医嘱与费用 ID 契约已单独执行，保存前 DTO 只验证到组装片段。Node 18 生产构建成功；最终版与干净 HEAD 的四个定向 Jest 失败套件同为 63 项失败，定向 lint 的 2 个 error 及 UI 扫描的 3 项样式违规也在 HEAD，门禁仍未全过；此前全量 Jest 77/81 是上一版结果，不能代替最终版全量结果。浏览器边界为上一版状态（仅到病人列表挂载）；同日真实页面主路径已补验（见下条），但库存不足选择弹窗分支、多张草药来源处方、真实保存/收费链路仍未在真实页面覆盖，医院现场因果仍须核实际版本、库存模式及脱敏操作/保存报文。
- **真实页面主路径验收（2026-11-03，DFHIS-33022 当日流转开发测试）**：151 门户（DBA）+ devDebug 挂本地 `feature-DFHIS-33022` @2f3a0ecd，真实测试就诊（jiuzhenid 159461）走「接诊→历史病历抽屉→选 2026-01-15 就诊→套用→删除→再套用」，断言 `noDuplication=true`（首套/重套均 `草药处方一(2)`、共2种药、行内容逐字一致），证据在需求归档 `evidence/ui/`，脚本收进 `dfhis-e2e-reuse` scripts/DFHIS-33022/。页面口径陷阱：①历史病历抽屉既往就诊行显示**挂号科室**（该就诊 神经内科门诊）而非处方开单科室（mz_chufang 开单科室 肾病科门诊），选行按挂号科室+日期定位；②就诊停留「保留中」再打开是**病历预览模式**，工具条「历史病历」/套用被禁用，须点绿色「接诊」进编辑模式；③草药处方网格 df-table 固定列左右双面板渲染，DOM 直数行数翻倍，真实条数看页签 `(2)` 与表头「共X克，共X种药」；④再套用防重弹窗「重复诊疗项目…是否继续添加」真实用户口径点**取消**（点确定会把重复项真加进去）；⑤套用弹窗链=病历覆盖提示→确定 → 项目适用范围→自费使用。

## 已收费草药处方左右表按钮行号（DFHIS-32968，2026-11-03）

- 场景：`menZhenBl → cmpChuFangNew → cmpCaoYaoCf.vue` 将 `tableData` 的偶数总行放左表、奇数总行放右表；`df-table` 的 `disabledButtons` 使用**各表局部行号**。总行 0/2 是左表局部 0/1，总行 1/3 是右表局部 0/1。客户截图可见已收费草药明细仍有可点的新增、删除。
- 错误做法：两表共用一份 `disabledButtons`，按 `tableData` 总行号生成 `{buttonIndex,rowIndex}`；右侧已收费行漏禁，也可能误禁另一表同号行。旧 `caoYaoBinding.spec.js` 曾把第二条总行的禁用 `rowIndex` 断言为 1，测试本身固化了错误映射。只在保存时拒绝不能消除界面误导。
- 正确做法：左右表分别生成禁用列表，局部 `rowIndex=Math.floor(总行号/2)`；处方头已收费禁两表全部行，否则按已收费明细行禁新增/删除/上移/下移（buttonIndex 0～3），相邻未收费行还须禁会交换该收费行的对应方向按钮。保留查看、规定病种、协定处方的原有禁用规则及药品说明/用药记录的只读入口；按钮点击时按局部行号映回当前总行并核对 `yiZhuId` 与最新收费状态，防状态变化后旧事件仍编辑。验证至少覆盖左右各两行、仅一侧收费、处方头收费但行未标、收费状态变化和点击后的状态变化；测试锚点 `tests/unit/menZhenBl/caoYaoBinding.spec.js`。
- 相邻交换边界（DFHIS-32968 复现并修复）：上移/下移会对**发起行和相邻目标行**都调用 `changeRowDtoState` 并重排顺序号。只在按钮入口检查发起行会让未收费行把相邻已收费行改成 Update 并移动；只加方法守卫又会留下可点击但无反应的方向按钮。先按每个总行的禁改状态禁发起行全部编辑按钮及相邻未收费行的受限移动方向，再在 `handelMoveUpRow` / `handelMoveDownRow` 修改数组前同时核对两行当前状态；左右两侧、上移/下移、收费变化后恢复和两行均未收费可交换均须测真实方法。
- 证据边界：需求分支提交 `fff803067` 已推送；Node 18 定向 Jest 45/45 通过、构建成功，全量 Jest 的 63 项失败与干净 HEAD 的四套件/63 项相同。151 门诊壳灰度挂载已验证，但安全只读病历入口和收费草药样本缺失，最终补丁未取得草药操作列截图，医院页面/保存端主路径仍未验收；UI 规范扫描两处 HEAD 既有样式违规仍 fail。勿把已推送代码写成医院端验收通过或已可交接开发测试。

## 同名废弃副本陷阱（改前必查）

`src/pages/menZhenBl/components/` 下存在**外层废弃副本 vs 子目录真身**两组：

| 废弃副本（勿改） | 真实文件（按 import 证据） |
|---|---|
| `components/cmpJianChaCz.vue` | `components/cmpJianChaCz/cmpJianChaCz.vue`（menZhenBl/index.vue:962 引用） |
| `components/cmpXiChengCfNew.vue` | `components/cmpXiChengCfNewTemp/cmpXiChengCfNewTemp.vue`（cmpChuFangNew.vue:200 以名 cmpXiChengCfNew 引用） |

**规则**：按文件名 grep/交给子代理探索会命中废弃副本，得出"deep watch 未防抖、created 串行"等**过时结论**（真身早已优化）。动手前必须看 `menZhenBl/index.vue` 的 import/组件注册确认真实文件。

## 门诊医生站西成药处方回车焦点链（DFHIS-33053，2026-11-05 代码实证）

宁远县人民医院皮肤科：西成药开药或改剂量后按 Enter 偶发不聚焦，键盘无法继续输入，需鼠标重选；无现场日志/稳定复现。真身是 `menZhenBl/components/cmpXiChengCfNewTemp/`（`cmpXiChengCfNewTemp.vue` + `editCell.vue` + 父层 `cmpXiChengCfNewDxTableMixins.js`），不是外层废弃的 `cmpXiChengCfNew.vue`。

- **Enter 链路**：剂量 `DxTextBox` 的 `handleTextBoxEnter` 先 `preventDefault`/`stopPropagation`，再对输入实例 `blur()`，最后 emit `enter-key`；`emitEnterKey` 按 `rowIndex-dataField` 做 120ms 去重。父层 `onVirtualCellEnterKey → enterKeyDown` 先 `await validateCell`（失败提示并回到当前字段），通过后 `getNextEditableCellDataField` 计算下一格（一次剂量单位 `yiCiJlDw` 跳过，必要时 `handelAddRow` 加行），再 `switchToEditingSlot`。虚拟编辑列走 `focusVirtualCell`，原生列走 DevExtreme `editCell` + 等一帧后查 `input, textarea, .dx-texteditor-input` 并 focus。
- **修复前陷阱（候选根因，未现场证实）**：`editCell.vue` 的 `init/updatePosition` 只在 `activeCellKey` 变化时补焦；Enter 路径先 blur，随后父层异步校验、Vue/DevExtreme 重绘和虚拟编辑器定位才发生。若目标落在同一 cell key（同格重聚焦）或真实 input 迟挂载，key 未变就不会补焦；`document focusin` 目标不在编辑器/网格时还会 `blurVirtualCell` 清掉虚拟编辑器。
- **修复方向（已落地 `feature-DFHIS-33053`，2026-11-05，未提交/未推送）**：`editCell.vue` 新增请求代次 `focusRequestSeq` 与 `cancelPendingFocus`（清 `_focusRetryTimers`）：同一 `activeCellKey` 也幂等补焦；目标 input 已聚焦时不重复 focus/select；有界重试 80/200/420ms，仅当焦点确实丢在 `body/documentElement` 时补，新请求/关闭/`beforeDestroy` 立即取消。父层 `cmpXiChengCfNewDxTableMixins.js`：`switchToEditingSlot` 打请求序号，旧 `times` 定时器、帧等待、`saveEditData` 续段不得抢焦回旧目标；原生列 `editCell` 后对有界查询到的 input 补焦；`focusVirtualCell` 先启动有界 follow-loop 再查 cell（刷新晚到可恢复）；`enterKeyDown` 只对过期意图跳过焦点切换，保留校验提示、120ms 去重和加行。手写嵌套 `ensureFocus` 定时器会每轮再派生两次重试，必须汇入同一 timer 清单并在新请求时取消。
- **回归锚点**：`tests/unit/menZhenBl/xcyEnterFocusOrchestration.spec.js`（15 例行为测试，复用 `tests/support/sourceMethodTestUtil.js` 从真实源码抽方法；抽取工具边界与“旧代码失败”证法见 `dfhis-frontend-unit-test-guide`）；修复后 15/15 通过，修复前 13/15 失败；修复后全量 `npx jest tests/unit` 为 4 套件/63 例失败（与修复前基线相同）、899 通过（884 + 新增 15），无新增失败。需求 worktree 无 node_modules 时软链同仓其他 worktree 的 node_modules 跑测试，验证后删除软链。
- **运行态验证与边界（2026-11-05 testing worker 补验，151 壳 + 本地灰度包）**：`devDebug='test'` + `df-web-menzhenysz=//localhost:8022` 挂本地包；门诊医生站 → 皮肤科门诊 → 选「测试入院准/保留中」患者（首次打开若是病历预览态，先点「接诊」进编辑态）→ 西成药页签。现有行已收费（`shouFeiBz=1`、`dtoState=3`）时点「新增」建空行；点剂量格打开 `.virtual-cell` 浮层，真实输入 `2` 后按 Enter。断言：`virtualCellConfig.column` 从 `daYinJl` 切到 `geiYaoFsMc(给药方式)`、`editingCellKey` 同步更新、`document.activeElement` 为 `.virtual-cell` 内真实 `INPUT`（placeholder「请选择」）。**基线包单轮同流程也通过，未复现「偶发失焦」**：单轮运行态只能证明修复版行为正确，不能证明现网根因；报告须明确写「未复现」，根因覆盖以单测反向验证为准（通用判据见 `dfhis-e2e-reuse` 的「判 PASS 前先排除假阳性」）。脚本 `dfhis-e2e-reuse/scripts/DFHIS-33053/e2e/xcy-e2e4.js`（Playwright 需 Node ≥20，本机用 v22；jest/构建仍用 Node 18.20.8）。
- **工具链既有崩溃**：西成药 grid 源码定向 `vue-cli-service lint` 会在 `` this.$refs[`${columnProp}-${rowIndex}`] `` 的 `template-curly-spacing` 内部崩溃（基线 HEAD 同一表达式、报错行 2121），非本次改动引入；`editCell.vue` 与新增 spec 定向 lint 均 0 error，全量/grid 崩溃按基线单列。

## 药品属性 List API：形参有 jiaGeId，POST 不下发（DFHIS-32339）

`src/apis/winbff-yaokufang/index.js` 的 `getYaoPinSxXxbyJiaGeIdListV2` 形参含 `jiaGeId`，但只用于 `normalizeJiaGeIdList`；`request.data` 只发 `jiaGeIdList`，**没有** `jiaGeId`。卫材预取、检查治疗导入、同 tick 批量队列同样只传 list。

BFF `DTO_YaoPinSxXx_In.jiaGeId` 在门诊 List 主路径上通常为 null。对照查询收窄或校验过滤必须用 `jiaGeIdList` / 药品行 `jiaGeId`，不能只读函数签名或 `getJiaGeId()`。HAR 单 ID 场景取 list 唯一元素。单条入口 `getYaoPinSxXxbyJiaGeId` 才会在 BFF 内保留 `jiaGeId`。

## 既有性能优化状态（勿重复做）

- `cmpXiChengCfNewTemp`（西成药处方，cmpChuFangNew → 本体）：`setDisabletButtons` 已 `debounce`，`tableData` deep watch 已移除（改手动触发，见其 watch 注释"性能优化"）。
- `cmpJianChaCz/cmpJianChaCz.vue`（检查治疗）：created 的 `$nextTick` 内已 `Promise.all` 并行（含 refillSequenceCache 等 8 项）。
- 字典 store（`store/modules/ziDian.js`）：按分类缓存 + 同参并发请求去重（canShuRequestPromiseMap）。
- 病历模板/参数/药房均有 store 或 `bingLiComCache` 缓存；`jieZhenPath` 核心区与表格区绑定已并行。

## 选药链路串行结构与 DFHIS-32388 已落地优化（勿重复做）

来源：DFHIS-32388（合肥安建诊间开药选药后生成医嘱卡顿，2026-09-08）。

- 选药确认走 `cmpXiChengCfNewTemp.vue` `handleYpMcChange` → 尾部 `handleGeiYaoFsMcChange`：每次选药原本串行 5–6 个 HTTP（药品属性、开立权限 getYaoPingKlQx、收费项目价格 getShouFeiXmJgKs、复合库存批次 getFuHeYfKunCun2ByJiaGeId、给药科室 getGeiYaoKsByConditions、末尾同药房重复的药品属性）。该结构在 2.15.3 各 SP 与 2.16.1 完全一致 → "升级后变慢"类问题按"串行结构×单接口延迟放大"分析，勿再报"新步骤引入"。
- DFHIS-32388 已落地（feature-DFHIS-32388 / RC `f14951cd`，2026-09-08 审核补丁）：①开立权限与药品属性并行（`pickCachedKaiLiQx`：价格 ID 漂移或预取失败回退 StepOfKaiLiQxPd）；②批次库存在药品属性就绪后 `prefetchFuHeYfKuCun2` 并行预取、第11步消费；③末尾重复药品属性按"药房一致性"复用（`src/assets/utils/yaoPinSxCache.js` mark/getReusable，StepOf 真实请求后打非枚举标记）。**预取消费禁止 `(await prefetch) || liveRequest`**：`[]` 是合法空批次，必须 `shouldFallbackKuCunPrefetch`（仅 null/undefined 回退）。回归测试 `tests/menZhenBl/yaoPinSelectionPerf.test.js`（纯 node）。
- 参数坑：`门诊发药_临床开立项目选择模式`=2 时每次选药都多一次批次库存查询（152 即 =2）；医院反馈选药慢时先核对该参数与现场各接口延迟（152 实测单接口 60–140ms、串行合计约 509ms，见需求归档 evidence/）。
- `getMzTaoYongRequestContext` 只在组套套用流程挂 `__taoYongRequestContext`，普通选药路径恒为 null → 套用缓存上下文对选药路径无缓存作用，别误判"已有缓存"。

## 选药失败必须回滚原行，不能删行+补空行（DFHIS-32784，2026-11-17 跨线修复中暴露的 16.1 存量缺陷）

- 场景：`cmpXiChengCfNewTemp.vue` 的 `handleYpMcChange` 在选药后的后续步骤（药品属性/价格/库存等）抛错时，用户已经填好的那一行被**删除并补一行空白**，本行录入内容（剂量、单位、给药途径）直接丢失。
- 判据：方法里已声明 `originalSnapshot = cloneDeep(originalRow)`（注释即写明 DFHIS-32784「恢复本行快照」的意图），但 catch 分支从未使用它——**声明了快照却不用 = 恢复逻辑漏实现的确定性证据**，可作为真生产缺陷判据（区别于"测试红了就改生产"）。
- 正确做法：catch 里用 `this.$set(this.tableData, rowIndex, cloneDeep(originalSnapshot))` 恢复原行、打 `[DFHIS-32784 选药失败]` 日志、提示「药品录入失败，已保留原行，请重新选择药品；如仍失败请联系管理员查看错误日志」，并 `resolve(false)` 把失败交回调用方（调用方契约不变）。
- 错误做法：删行补空行（丢用户输入）、或把异常抛到 catch 之外让整页中断。

## 选药下拉药房过滤参数由 watch 驱动（DFHIS-32647，2026-09-29）

- `src/components/base/ypSelect.vue` 的检索参数（`parameter`，含 xi/cheng/cao 药房应用ID）只在 `created()` 和 watch（daGuiGBz/duLiFl/selectYaoFangYyId/currentYaoFang）时经 `updateParams→getParmater` 重建；`resolveYaoPinSelectPharmacyIds`（`menZhenBl/utils/caoYaoKuFangYyId.js`）消费 `currentYaoFang.yaoFangYyId` 覆盖 xi/cheng。**32647 前 watch 缺 currentYaoFang**：处方行内切药房（`#kuFangYyIdEdit` df-select 对象替换 → `currentYaoFangChange`）后选药下拉仍按旧药房检索，仅新药房有库存的药品"无数据"，删行重建实例才恢复——凡"切药房后搜不到药/搜的还是旧药房"先查此 watch。
- 32647 修复：watch 增加 `currentYaoFang (val, oldVal)` 且按 `yaoFangYyId` 判等防渲染期新引用（组套 `zuTaoDataYaoPinXcyEditCell` 传 `zhiXingKsObj || {}`，每次渲染新 `{}`，裸引用 watch 会请求风暴）。回归锚点 `tests/menZhenBl/ypSelectPharmacyChange.test.js`。
- 兄弟链路口径：草药处方（cmpCaoYaoCf）与成药组套（zuTaoDataYaoPinCy）走 `select-yao-fang-yy-id`（DFHIS-32306 已有 watcher）；df-web-cunyigzz 村医站是同源旧版副本、触发链路完整，同款修复已同步（其 tests 在 `tests/zhiLiaoKa/`，无 caoYaoKuFangYyId.js 工具，锚点写法适配）。

## activePatient 全局竞态与快照口径（DFHIS-32627，2026-09-28）

`activePatient` 是全局 Vuex（`store/modules/config.js`，`main.js` 切病人时 `config/SET_PATIENT` 整体替换），所有 keep-alive 病人页实例共享；路由 `:key="$route.fullPath"`（`components/base/bingRen.vue`）只隔离组件实例，**不隔离 activePatient**。任何长异步链（几十个 await）中途读 `this.activePatient` 都可能拿到切换后的新病人。

- 已知埋点与修复：DFHIS-30986 修了 `StepOfAddTableDataRow`；DFHIS-32627 修了处方/医嘱/费用生成主链——`captureMzPatientIdentity()` 入口快照，`generateXiChengCf` 首个 await 前拍快照并透传 `generateChuFang`/`generateYiZhu`（尾参缺省自快照），费用控制 `StepYzKlOfFeiYongKz`/`StepOfFeiYongKzBatch` 优先取医嘱自身身份字段。回归锚点 `tests/menZhenBl/mzPatientIdentitySnapshot.test.js`。
- 后端兜底：`df-bff-lingchuangmz MenZhenBIngLiServiceImpl.checkBeforSaveMenZhenBl` 校验处方头↔医嘱↔就诊三者 jiuZhenId 一致（"就诊ID不一致，不能保存，请刷新病人重试!"），看到该报错即走本口径排查前端竞态。
- 改门诊任何"await 之后读 activePatient 身份字段"的代码前先想切病人；新增长异步链必须入口快照。
- 实证补例（DFHIS-DFHIS-33084，2026-11-06，宁远人医）：①病历调阅 `openBingLiViewEvent` 旧版在 await 取住院号/aesEncode 后拼 iframe 参数，偶发串另一患者；②初始化窗口 `hasActiveBingRenId` 只判有无 ID、不判是否当前路由就诊，路由先到时用上一患者快照初始化病历页。两处修复（路由就诊 ID 身份工具 patientPageOwnership.js + 镜像对号等待 + 调阅快照边界校验，`feature-DFHIS-33084` commit 330a5b585）的完整口径见 `dfhis-cross-app-patient-context` DFHIS-DFHIS-33084 节，勿在此重复维护。
- 构建注意：本仓用 `yarn install --frozen-lockfile`（npm 会因 df-web-biaodanbjq 的 peer `@df_scope/df-bui@1.2.1062` 已从私有 registry 下架而 ETARGET）；**别把这条当死局——根 `package.json` 显式补私服最新版 df-bui 即可解锁（yarn 1 只告警），见下节「私服依赖断供解锁与收费数量修复残留」**；Node 22 下 ESLint 对 mengZhenCommonHelper.js 等巨型文件内部崩溃（template-curly-spacing），属基线环境问题，勿误判为改动引入。
- 构建副作用：`yarn build` 会改写 `public/config.json` 的 `date/branch/commit` 构建戳，构建后出现 `M public/config.json` 属预期，交付提交前须 `git checkout -- public/config.json` 还原（否则踩"不得为需求修改构建文件"红线）。同族副作用：corepack 会给 package.json 追加 `packageManager` 字段（DFHIS-32821 实证），同样要还原。
- RC 顶端锁文件死链（DFHIS-32862，2026-10-22 实证）：`origin/RC_2.16.1_250514` 顶端 678cab3a4 是 Revert DFHIS-32683，把 yarn.lock 还原回 `@df_scope/df-utils@0.8.47`，该 tarball 已从私服下架（Bearer 探测 404，现存最早 0.8.51）——任何人在该基线 `yarn install --frozen-lockfile` 必失败，非个人环境问题。可行的构建验证：复用 DFHIS-32821 worktree 的 node_modules（df-utils 0.8.56，私服现存）直接 `yarn build`（Node 18.20.8），不改锁文件并在交付中注明依赖替换口径；Node 22 直构同样可行（DFHIS-32980，2026-11-01 实证：df-utils 0.8.56-perf.8 的既有 node_modules，Node v22.23.3 `yarn build` 25.7s 成功，无需 legacy-provider）。
- jest 基线既有失败：RC_2.16.1_250514 上全量 jest 恒为 414/415，失败套件 `tests/unit/menZhenBl/initialRecordLoad.spec.js:110`（`expect(load).not.toHaveBeenCalled()`，缺 ref 分支），与业务改动无关；判定归属用 `git stash -u → 复跑该套件 → git stash pop` 基线对照，勿浪费时间修它（DFHIS-32664，2026-09-30 证实）。另有 `tests/menZhenBl/menZhenBlPermitButton.test.js` 在该基线 exit 1（"检查中"按钮 disabled 锚点漂移，2026-10-22 stash 对照证实既有）。纯 node 基线失败完整名单共 4 个：`editorLoaderGuard`、`menZhenBlPermitButton`、`stepOfKaiLiQxPd`、`yaoPinSelectionPerf`——在 pristine `313a0ccf1` 独立 worktree 同样失败（DFHIS-32880，2026-10-27 对照确认）；跑全量纯 node 时按此名单跳过，勿逐个当本次回归排查。**jest 失败名单随基线漂移（DFHIS-32902，2026-10-30 基线 63c7fb34b 实测）**：menZhenBl 目录全量 jest 已是 4 套件 63 例存量失败（`stepOfKaiLiQxPd`、`bingLiComReadiness`、`menZhenPinCi`、`initialRecordLoad`），不再是单一套件；判定法=在基线 commit 的 detached 临时 worktree 复跑全量，diff 失败集合逐行一致才算存量（worktree 复跑比 stash 更适合多文件改动场景）。名单以当次基线对照为准，勿沿用历史名单下结论。基线 worktree 无法重装依赖（锁文件死链，见上条），复跑须 `ln -sn "$PWD/node_modules" <worktree>/node_modules` 复用主仓 node_modules，再按失败套件名正则定向复跑（DFHIS-32980，2026-11-01 实证：基线 63c7fb34b 同样 4 套件 63 例，与 32902 结论一致）。

## 私服依赖断供解锁与收费数量修复残留（DFHIS-33059 评审，2026-11-12）

**一、df-bui 断供不是死局（用户纠正口径：「发现 bui 包拉取失败，使用最新的 bui 包即可」）**

- 场景：交付评论把 `yarn install` 失败写成「依赖解析阻断/未验证」并据此停工；实际是私服缺 `@df_scope/df-bui@1.2.1062`（`df-web-biaodanbjq@0.2.29` 的 exact peer），而私服仍有更新版本（当时 1.2.1068）。
- 错误做法：照抄「构建被依赖阻断」的结论停工、跳过单测与构建就宣称「已交付待验证」，或反复试装那个已下架的精确版本。
- 正确做法：先 `npm view @df_scope/df-bui versions` 查私服可用版本 → 根 `package.json` 显式加 `"@df_scope/df-bui": "<私服最新版>"` → `yarn install` 通过（yarn 1 对 peer 不匹配只告警不阻断，npm 才 ETARGET fail）；锁文件 +772 行是 df-bui 传递依赖合并去重，属预期；Node 22 直构通过，无需 openssl-legacy-provider。依赖升级与业务修复分两次提交更清楚（本次依赖升级 `592b39045`、业务修复 `b0744ca4c`）。完整配方见记忆 `dfweb-menzhenysz-dfbui-unblock-and-baseline-jest`。
- 基线 jest 归属对照的省事做法（依赖已就绪的主仓 worktree 内做，无需软链 node_modules）：`git stash push -u package.json yarn.lock -m 唯一tag` → detach 基线提交 → `npx jest <失败套件>` → 回分支 → `stash apply <sha>`（按 tag 找回被 drop 的 stash）。基线名单仍以当次对照为准（feature 分支基线 60cef36df 亦为 4 套件 63 例）。

**二、`resolveYiZhuQuantity` 修复后的残留覆盖路径（静态审计推断，未现场验证；四入口修法见后文 DFHIS-33076 节）**

- 组套套用（`menZhenjiuZhenHelper.js` 两处 switch）与历史导入（`cmpJianChaCz/cmpJianChaCz.vue` 的 `importLiShiCz`）在费用初始化前仍执行 `currentContext.<业务数量> = (currentContext.daYinJl)?.toDecimalScalePlaces(1,3)`——**用 daYinJl 覆盖写回业务数量**，打印剂量为空或 0 时会把四入口修复抵消回 1；常用医嘱导入 `buildMenZhenYiZhuGenerateReq` 仍用 `Number(item.daYinJl || 1)`。行号随线漂移，按函数名定位。
- 费用行兜底残留：`StepOfSetShouFeiXm`、`StepYzKlOfFeiYongKz`、`stepOfSetTaoCanXm4ZhenLiao`、`StepOfSetTaoCanXm`、`BllistDrawerMixins/model.js`、病人列表页 `mixins/model.js`、`cmpJianChaCz/mixinsEditTable.js` 的费用行数量仍有 `|| 1` 与「零值兜底成 1」。`yiZhuQuantity.spec.js` 只覆盖纯函数——「业务数量为 0 不回退为 1」这条用例**不代表费用行的 0 不会被兜底成 1**。
- 未解矛盾（须现场报文取证）：`StepOfGenerateShouFei` 对 `dtoYiZhu.daYinJl <= 0` 直接 `continue` 跳过收费，保存校验也要求 daYinJl > 0 且与 regYaoPinSl 一致——与「打印剂量为空导致数量被兜底成 1」的根因说法冲突，须判清现场 daYinJl 是真为空还是 0。

**三、评审「改到点了」的读法（工具单测通过 ≠ 闭环）**

- 必须串读四段：医嘱行数量 → 费用行数量（`StepOfSetShouFeiXm` 等初始化）→ 收费报文（`StepOfGenerateShouFei` 取费用行数量）→ 界面 tooltip / 收费业务查询显示的数量。任一段断开就写「主链路改到点、未闭环」，并把组套套用 / 历史导入 / 常用医嘱导入（打印剂量为空或 0）、数量 0 与负数退费列入测试侧清单。
- 证据分级：静态审计=推断/未验证；纯函数单测只证明工具本身；真实收费与收费查询回读=已证实。
- 组件库升级（df-bui 1.2.1062 → 1.2.1068）属基线变更，检查治疗与表单设计器基础交互须一并回归，并写入交接评论。

## DFHIS-32282 已修复的串行链（勿再报同一问题）

- `mzBingRenLb/index.vue` getBingLiMb：中/西医模板正文已 Promise.all 并行。
- `mzBingRenLb/mixins/model.js` setZhenJianBool：角色用户查询已 Promise.all（原 N+1 串行）。
- `menZhenBl/mixins/menZhenInit.js` initDict：已 `[canShuInit→getInitData] ∥ ziDianInit ∥ initZhiGongQx ∥ getDaiMaLbList`；**getInitData 依赖 canShuInit 写入的 shouFeiXmIdList 计算属性（费用类别参数），不可全并行**。
- `menZhenBl/index.vue` created：参数/字典/归档状态已 Promise.all；getPeiZhiData 提前。
- `df-web-main/src/apis/bingRen.js` getBasicsBingRenXx：主接口返回后慢特病/身份/担保三段已 Promise.all（各自 try/catch、写不同字段）。

## 归档遮罩会拦住病历右键（DFHIS-32408）

`menZhenBl/index.vue` 在 `curGuiDangBz === 10 || 20` 时渲染 `.men-zhen-bl-model`（`position:absolute; z-index:999`）盖住整页。只改 `bingLiCom.setRightMenuDisable` 让「查看痕迹」不 disabled 不够：右键打在遮罩上，编辑器 `contextMenuShowing` 收不到。正确做法：遮罩左键继续拦截（防归档后改诊断/处方），右键 mousedown 临时 `pointer-events:none` 把真实 contextmenu 交给编辑器。工具函数 `src/pages/menZhenBl/utils/archiveOverlayContextMenu.js`。

## 双击已就诊病人病历空白，要点接诊才出内容

症状：病人列表双击打开后顶部是「病历预览模式，请点击接诊按钮进行编辑！」，正文、病历模板（无数据）、合计金额都是空的；点底部「接诊」后才出现。截图环境 `release_2.15.3_250515`。

已就诊（`jiuZhenZt` 不是未看诊）双击只 `openPatientTab`，病历页 `SetJieZhenData` → `btnJieZhen()`（不传 true）走预览分支。两条坑：

- 预览分支必须 `await this.refreshNow()`，不能 `await this.refresh()`。`refresh` 是 lodash debounce，包装器立刻返回，本次就诊数据还没绑上。过期、无接诊权限的提前返回同样要等 `refreshNow`。归档且参数【门诊病历_归档提交后是否限制操作】=1 时，数据落地后 `btnData.jiezhen` 置 true（藏接诊按钮），否则保持 false（继续预览）。
- `bingLiCom.getTemplateData` 在编辑器未创建时不能直接 return。要记下 `_pendingTemplateBinding`，`initEditor` 创建/复用成功后 `flushPendingTemplateBinding`。否则预览绑定先到、控件后到，正文被丢掉，只有之后再点接诊才会重绑。
- 模板列表依赖参数【门诊病历_病历模版选择功能】。`bindBingLiDataSource` 若早于 `cmpBingLi.getCanShu`，会把列表写成空；参数返回后若已有 `dtoJiuZhenXx.jiuZhenId` 且列表仍空，要再拉一次。

回归：`tests/unit/menZhenBl/receptionPreviewReady.spec.js`、`tests/unit/menZhenBl/bingLiComReadiness.spec.js`。

SP20 上还有第四个原因：进入时就诊 DTO 未就绪（只等到 `bingRenId`）＋初始化链先重置后静默，表现为「整页空（含诊断/处方表格）、点接诊立刻恢复」，见下节「点『接诊』立刻恢复」。别把本节三条当穷尽。

## 整页空白：病历 + 诊断 + 处方表格同时空（2026-11-17 SP20 现场只读排查）

症状：病人列表和外层壳正常，病历正文空白、诊断网格「无数据」、处方/检查治疗表格也不出；控制台同时有 `Cannot read properties of null (reading 'xiTongSj')` 和 `df.richedit.min.js` 链上的 `MutationObserver.observe` 非 Node 报错。

**归因顺序（错误做法：只盯编辑器，或只盯某一个异常）**

1. **先查共享初始化链，不要先盯编辑器。** 病历、诊断、处方都来自同一个共享病历对象：`menZhenjiuZhenHelper.js` 的 `jieZhenPath` 在请求前（SP20 约 1132 行）先把共享对象重置成「就诊 null + 各数组空」，约 1220 行才把响应整体写回，1239 行才并行绑病历/体征/诊断，1252 行 `triggerLazyLoad` 才挂表格。写回前中断、或 1239 任一绑定失败，都会停在「外壳在、整页空」。内层 `catch`（约 1294）只 `resLoading?.close()`，不记录也不抛出 → 界面表现为「已加载完但全空」。行号随分支漂移，复用前按机制对当前 HEAD 核实。
2. **`xiTongSj` 是体征绑定空指针，不等于根因。** `cmpTiZhen.vue` 的 `bindTiZhenDataSource` 把 async 回调塞进 `$nextTick` 且**不 return**，异常只以 unhandled rejection 出现，父级 `Promise.all` 照常 resolve → 它不能解释同批诊断/处方网格为空，也不能当「阻断其它绑定」的证据。`mergeTiZhenWithPingGu` 把 `null` 归一成 `{}`（truthy），使空值保护失效；真正炸点是内层就诊为 `null` 时的 `xiTongSj`（若外层对象本身为 null，报错属性会是内层键名，可据此分流）。
3. **诊断网格另有「先清后建」路径**：`cmpZhenDuanNew.vue` 的 `bindZdDataSource` 空数据分支先 `splice` 清空 `tableData` 再 `addTableDataRow()`；后者在 `activePatient` 内层就诊快照缺失时读 `bingRenId` 抛错 → 旧行已清、新行没建成。报错属性是 `bingRenId`，与 `xiTongSj` 是不同空对象，不能混为一谈。
4. **`MutationObserver` 不在本仓源码里**（`git grep` 无字面量），来自宿主注入（桌面客户端/扩展）。编辑器在 observe 报错后仍打印 `initEditor`/`created.ready`，说明创建没被它中断。不要为此改 `df.richedit.min.js` 全局吞异常，先在现场抓 observe 实参与完整栈。

**证据边界**：截图只能证「视图空」，不能证「患者数据丢失」；两个异常不能因为同时出现就合并成单一根因。现场客户端壳日志怎么读（目录、GB18030、先还原时间线）见 `dfhis-company-environment`「现场客户端壳日志取证」。

### 点「接诊」立刻恢复：进入时就诊 DTO 未就绪（2026-11-17 SP20 现场补充）

**判据**：整页空（病历正文 + 诊断两表「无数据」+ 处方/检查治疗不展开），底部「接诊」一点就全部出现 → 自动打开链在患者就诊上下文未就绪时启动，失败被静默吞掉且不自愈。不是编辑器问题，也不一定是接口故障；只有编辑器区空、诊断/处方正常才转 `dfhis-richedit-qiankun-sandbox`。

**两条链的差别（SP20 @ 9a732e96a，行号随发版线漂移，按机制核实）**：

- 自动链：`initializeRecordView`（`menZhenInit.js` 约 157）只等 `_initializationReadyPromise` + 首屏 ref；`initDictWhenPatientReady`（约 185-223）只等 `bingRenXx.bingRenId`——基本信息到、`dtoJiuZhenXx` 未到也放行，且不重新快照；`initJiuZhenBl`（约 412）普通分支直接取**全局** `activePatientData.dtoJiuZhenXx.jiuZhenId`（无判空、无路由归属校验）；`SetJieZhenData`（约 509）丢掉入参、实际调无参 `btnJieZhen()`。
- 手动接诊：`index.vue` 约 337 按钮 → `btnJieZhen(true)`，先 `getJiuZhenXxByJiuZhenId(...)` 重取就诊 DTO、合并写回本页快照并 `emit('updatePatientInfo')`（约 2343-2350），之后才走解锁/加锁与 `jieZhenPath`（约 2472/2559）。上下文一定完整，所以一次就好——这是「接诊能修好」的机制，不要当巧合。

**为什么整页空且不自愈**：`jieZhenPath` 入口先把共享对象换成空壳（就诊 null、各数组 []，约 1132-1173），取数成功才整体写回（约 1220），再并行 4 项 `bind*DataSource`（约 1239-1244）并 `triggerLazyLoad()`（约 1252）。写回前失败 → 停在空壳；任一绑定失败 → 表格不挂载。`refreshNow`（`menZhenInit.js` 约 377-383）与内层 catch（约 1294）都只 `close()` 遮罩，不记日志、不重抛、不重试；`activated()`（`index.vue` 约 929）不重跑初始化，watch 只回填快照不触发重载 → 只有人工点接诊能再进一次。

**现场佐证**：「病历预览模式」横幅条件是 `!btnData.jiezhen`（`index.vue` 约 41），横幅还在=接诊流程没走完，不是数据状态；诊断两表「无数据」+ 处方/检查治疗不展开 = `triggerLazyLoad()` 未执行，不是各表格各自加载失败。

**分流补充**：真正销毁时 `index.vue` 约 996 把整个共享对象置 null；运行中 reset 只让就诊字段为 null、对象本身还在——用这一点区分「死实例」与「初始化中断」。

**壳侧触发链（df-web-main SP20，2026-11-17 只读核实，可达性≠本次根因）**：关闭**非当前**患者页签时，壳会先把当前患者导航到首页、再 `nextTick` 跳回原路径（`portal/header/tabs/index.vue` 约 202），而患者头由 `activeTab.tabType` 决定、不会消失（`portal/view/index.vue` 约 43）——**「患者头还在」不能排除病历页刚经历切出/重新激活**，关闭别的患者页签后整页空优先对照这条重入链。另两条同族异步索引缺陷：`tab.js` `switchPatientTab` 在 `await createBingRenStore` 前捕获 `activeTabIndex`，await 后仍按旧索引取 `activeTab` 并 `REPLACE_TAB`（约 563/618/664/687；`settled` 只防同一操作重复结算，不防不同操作互相覆盖）；手动关闭 `next` 闭包沿用关闭时的 `index/active` 快照（`tabs/index.vue` 约 97），异步确认期间列表变化会删错页签，`onDelTab` 查不到时 `splice(-1,1)` 会删最后一个（`tab.js` 约 254，未证实现场触发）。

**错误做法**：把「整页空」当编辑器问题；把「患者头还在 / 组件实例还在」当就诊上下文完整；把控制台里同时出现的某个异常直接当根因（见上节四条分流）。

**修复状态（2026-11-17 分支 `fix/sp20-record-context-ready`，提交 `160b456b2`；用户要求并入 15.3 / 16.1 / SP20 三线，未现场验收）**：原四条方向已实现为「页归属冻结键 + 请求代际 + 先取数后替换」，机制、残余风险与回归锚点见下节「修复落地」。DFHIS-33084 的 `hasActiveBingRenId` 与本条的就诊 DTO 就绪门已合并进同一函数：既判「镜像对不对号」，也判「就诊 DTO 是否到位」。

**探针保真**：用真实方法 + 替身注入失败时，先读真实被调方的错误语义——`getYiShengZhenChaFei` 等真实方法内部 `catch(e){ resolve([]) }`，向它注入 rejection 不代表真实失败路径；本轮首版探针因此高估了「诊查费失败」可达性，改为就诊接口失败、驱动真实 `refreshNow` 后才成立。合成替身结果不得写成现场根因。

### 修复落地：页归属冻结键 + 请求代际 + 先取数后替换（2026-11-17，分支 fix/sp20-record-context-ready）

**状态**：已在 SP20 @ 9a732e96a 基线上改完并补单测；独立审查确认 3 条残余缺陷后进入第二轮，已提交 `160b456b2`；用户随后要求并入 15.3 / 16.1 / SP20 三线，**未现场验收**。残余清单仍按待办处理，别当穷尽。

**核心不变量**：keep-alive 缓存的患者页只认「自己容器键」对应的那次就诊，不认全局路由和全局镜像的当前值。落地件：

- 新增 `src/utils/patientPageOwnership.js`：`getPatientPageVisitId(vm)` 沿 `$parent` 找 `BingRen` 组件的 `currentBingRenKey`（`mz_<visitId>`）——**不是** `vm.$route.params.bingRenKey`（缓存页的 route 可能已指向别的患者）；`ownsPatientVisit(patient, visitId)` 同时校验 `bingRenXx.bingRenId`、`dtoZjJiuZhenXx` 与 `visit.bingRenId` 一致性，缺一即 false。
- `menZhenPatientInit.js`：`created` 冻结 `_patientPageVisitId`；`activePatientData` watcher 只接受本页就诊的镜像，首次就绪整份快照，已建快照只回填缺失的 `dtoZjJiuZhenXx`（保留本地编辑）；镜像属于别的页签时 created 先给 `{bingRenXx:{}}` 壳，等本页镜像到达再补。
- `menZhenInit.js`：`hasActiveBingRenId` 在 DFHIS-33084 判据上并入路由对号（`bingRenKey === 'mz_' + _patientPageVisitId`）与 `ownsPatientVisit`；`waitForActiveBingRenId(timeoutMs)` 用 watch + 定时 + destroy 三路收敛（传 `null`=一直等但销毁即退出）；`ensureRecordInitialization`/`loadInitialRecordView` 收敛为单入口；`activated` 仅在 `_recordLoadCompleteVisitId` 与当前就诊不一致时重跑。`index.vue` created 用 `while (!hasActiveBingRenId())` + `waitForActiveBingRenId(null)` 做进入就绪门（约 867）。
- `menZhenjiuZhenHelper.js` 的 `jieZhenPath` 反转成**先取数、校验、再替换**：请求代际 `_recordLoadRequest` + `isCurrent()`（销毁/失活/代际不符即 false）+ `assertCurrent()`；响应内就诊为 null 或与当前就诊不符 → 抛「病历返回数据不完整或与当前就诊不一致，请重试」，不再整体写回空壳（约 1143-1159）。`_recordLoadCompleteVisitId` 只在 4 个 bind 全部成功后写入（约 1304），失败路径清空（约 1200）。
- `cmpTiZhen.vue` 的 `bindTiZhenDataSource(jiuZhenTzXx, isFromMaoDian, record = this.curJiuZhenBl)`：显式接收本次病历对象（不再让回调读可能已被换掉的组件状态），回调保持 async 并由父级 await，上下文失效返回 `false` 哨兵；调用方 `res[1] === false` 抛「体征绑定上下文已失效，请重试」——空指针不再只以 unhandled rejection 出现。
- `index.vue` 自动预览与手动接诊共用一个在途入口 `_jieZhenPending`（约 2304）：同类型重复点击复用任务；手动接诊排在在途预览之后而不是被吞；预览失败后的只读回退也算在途任务。

**三线合并（15.3 / 16.1 / SP20，2026-11-17）**：16.1 线已有同职责工具 `src/pages/menZhenBl/utils/patientPageOwnership.js`（DFHIS-33084，导出 `getPatientPageVisitId` / `isCurrentPatientPage`），本修复新增的是 `src/utils/patientPageOwnership.js`（导出 `getPatientPageVisitId` / `ownsPatientVisit`）。合并前先比对目标线现有实现，导入用别名，不要整份覆盖或再添一份同名工具；回归断言写成 `get(?:Patient|Record)?PageVisitId` 兼容两条命名。跨线比对与合并用独立工作区（`~/orca/workspaces/his-release-merge/sp20-record-context-20261117`：baseline-15.3 / baseline-16.1 / baseline-SP20 + 合并副本），不在原仓直接切分支。

**独立审查已确认的残余（第二轮目标，别当已修）**：①套用历史病历（taoYong）路径不写 `_recordLoadCompleteVisitId` → 切页签回来会重载并覆盖未保存的套用内容；②记录已被替换后某个 bind 失败 → 新旧混合态，`activated` 守卫只比完成标记，不会恢复；③`{bingRenXx:{}}` 壳不会重跑 `cmpTiZhen` 的 created/mounted 一次性初始化——年龄初始化拿不到数据，`$bus.$on('bindTiZhenDataSource' + this.activePatient.dtoZjJiuZhenXx?.jiuZhenId, ...)`（约 497）会用 `undefined` 拼 key 订阅；④子组件内模板/编辑器的异步写入仍无代际守卫（存量竞态，本次未引入也未修）。

**回归锚点**：`tests/unit/menZhenBl/patientPageOwnership.spec.js`、`recordLoadSafety.spec.js`（代际竞态/空响应拒绝/bind false 哨兵，用 `tests/support/sourceMethodTestUtil.js` 抽真实方法体）、`recordTemplatePromise.spec.js`、`refreshOwnership.spec.js`、`menZhenBlInitPatientGuard.spec.js`、`initialRecordLoad.spec.js`、`receptionLoadRejection.spec.js`、`receptionPreviewReady.spec.js`。SP20 干净基线自带 3 个失败：`bingLiComReadiness.spec.js` 报 `mountMenZhenBingLiToolbar is not a function`——归因前先用 `git archive HEAD` 建基线跑同一 spec；`mengZhenCommonHelper.js` 在 Node 22 下 ESLint 内部崩溃同样是存量。

**错误做法**：把「单测全绿 + 自审 diff」当「不要遗漏」的证明——首版修复报告后独立审查仍确认 3 条残余。涉及共享初始化链的修复，审查要按三类反例逐条打：哪条路径不写完成标记、哪个 bind 失败后状态不可恢复、哪个一次性初始化不会重跑。

### 三线首屏绑定契约差异与跨线落点（15.3 / 16.1 / SP20，2026-11-17 跨线合并实证）

三条发版线**同名方法语义不同**，把 SP20 的实现整段搬到 16.1 / 15.3 会改坏目标线；冲突解法必须按目标线真实契约重写，不能「取 ours」了事。

- **目标线与基线**：15.3 = `release_2.15.3_250515`（@4653364bd）、16.1 = `RC_2.16.1_250514`（@cf7a02827）、SP20 = `release_2.15.3_SP20_261013`（@b74a9610b）。跨线比对与合并在独立工作区做（`~/orca/workspaces/his-release-merge/sp20-record-context-20261117`：baseline-15.3 / baseline-16.1 / baseline-SP20 + 合并副本），不在原仓切分支。
- **首屏绑定结构（`jieZhenPath`）**：
  - SP20 / 15.3 走**懒绑**：`pendingChuFangBind` / `pendingJianChaCzBind` 记待绑任务，`triggerLazyLoad()` 才挂表格；`taoYongPath` 前要 `await this.ensureSectionReady('jianChaCz')` / `await this.ensureSectionReady('chuFang')` 等延迟挂载区域真的挂上再绑，否则 `bindJianChaCzDataSource` 拿到 undefined。
  - 16.1 走**并行两段**：`coreBindPromise = Promise.all([bindBingLiDataSource, bindTiZhenDataSource, bindZdDataSource(西医), bindZdDataSource(中医)])`、`tableBindPromise = Promise.all([bindChuFangDataSource, bindJianChaCzDataSource])`；`await coreBindPromise` 后即关全屏遮罩，表格区各用局部 loading。把 16.1 的并行绑搬进 SP20 会绕过 `triggerLazyLoad()`，处方/检查治疗不再挂载；把 SP20 的懒绑搬进 16.1 同理失效。
  - 16.1 **并行两段的未观察拒绝**（2026-11-17 合并实证）：`tableBindPromise` 可能在 `await coreBindPromise` 之前就 reject；若一直等到核心成功后才 `await`，这段拒绝在此期间处于「未观察」状态，Node 22 会把 unhandled rejection 升级为进程级崩溃（jest 直接无 JSON 输出、整套用例无声失败）。修法：并行处立即 `tableBindPromise.catch(() => {})` 标记为已观察，**同时保留原 Promise** 供后续 `await` 继续把原错误传播给调用方；回归用独立子进程监听 `unhandledRejection` 断言为空，不能只在同一个 jest 进程里断言。
  - 16.1 首屏 ref 门：`curJianChaCzRef`（检查治疗）**无条件**必需，`curChuangRef`（成药/草药处方组件）只在 `chuFangKlMs` 为 1/2 时存在（`cmpChufang` / `cmpChuFangNew` 二选一）；跨线写首屏绑定单测时按此口径注入 refs，缺 ref 会同步抛错，同样会被 Node 22 升级成打断 worker 的 unhandled rejection。
  - 16.1 独有标志：`cmpBingLi.vue` 的 `updateMoBan` 用 `this.pendingMoBanChangeSync = true` + `$nextTick` 内 `this.$refs.bingLiCom.bindBingLiData(...)` 表示模板变更在途（SP20 无此标志）。冲突解法要保留目标线语义，否则破坏 16.1 的模板变更同步。
- **体征模板取数路径（同名方法、不同实现）**：15.3（DFHIS-32905）的 `cmpTiZhen.setBingLiMbDataSource` 用 `resolveTiZhenTemplateParams({就诊, currentKeShi})` + `bingLiComCache.getBingLiMb`，params 为空则 warn「就诊数据未就绪，跳过体征模板解析」并 return，try/catch 吞错；SP20 仍是 mixin `this.getBingLiMb()` 并把错误向上抛。**冲突取目标线较新的实现**（15.3/16.1 保 DFHIS-32905 版），不要用源线旧实现覆盖。
- **Promise 反模式**：`new Promise(async executor => { … })` 会把 executor 内的 rejection 吞成**永久 pending**（`mengZhenCommonHelper.js` 的 `getBingLiMb` 曾如此，取模板永不 settle，上层 await 死等）。改成直接 async 函数、失败 reject。
- **错误做法**：把源线 `jieZhenPath` / `setBingLiMbDataSource` 整段贴进目标线，冲突块一律按 ours 取。**正确做法**：冲突处先 `git show origin/<目标线>:<文件>` 读目标线当前实现，逐块按目标线契约重写，再按 `his-release-merge` §5.7 做新增行命中核对、§5.10 做「目标线基线 vs 合并分支」逐用例 diff。

## 关键链路锚点

- "病人信息加载中，请稍后..."全局遮罩：`df-web-main/src/store/modules/tab.js:311`（openPatientTab→addPatientTab），时长由 `getBasicsBingRenXx` 补数据链决定；内存缓存 2 分钟、最多 5 个病人。
- 病人列表轮询：`mzBingRenLb` created（openTime==='1' 时 setInterval，set 前有 clear）+ `mixins/dxTableMethods.js` activated/deactivated（keep-alive 切走会停表）；主接口 `winbff-linchuangmz/menZhenBingLi/getJiuZhenHzWeb`；本人/科室模式一次性返回当天全状态（含已完成），勾选过滤纯前端。
- 门诊病人列表锚点 76/78 与登录锚点 65 走 gymk `executeAnchorPluginAction` 预查；列表未就绪时空结果会被当成无插件。口径见 `dfhis-company-environment` 平台开发资料。
- 病历页固定延时（残留，改动需产品确认）：mounted 后固定 200ms 才 initJiuZhenBl（menZhenInit.js）；编辑器 loadSuccess 后固定 2000ms 才显示病历区/算金额（menZhenjiuZhenHelper.js）。
- 病历区空白（编辑器不创建、`window.Df` undefined、控制台 localization TypeError）：qiankun speedy 沙箱困住 df.richedit.min.js 顶层 `var Df` + bingLiComCache 缓存 rejected initPromise；CDN 换包即可触发。完整口径与修复见 `dfhis-richedit-qiankun-sandbox`（152 实证，2026-09-26）。
- 病历导出/组装铁律（DFHIS-33283，2026-11-20，hotfix 线 `359c7bcc9`+`3289f8971`）：读病历内核 `exportToBase64` 一律走 `src/utils/richEditExport.js`（缺编辑器即 reject、15s 限时、settled 只结算一次），不要再手写 Promise 包裹；保存链组装共享病历实体用 `assembleBlSnapshot` 深拷贝快照+成功后 `Object.assign` 一次性回写（防超时后迟到回调污染）。完整定式与「读不出≠空正文」口径见 `dfhis-frontend-async-loading` 33283 条目。
- 冷态 ~29.5s 的剩余大头（门户资源风暴 ERR_INSUFFICIENT_RESOURCES、微应用包体加载解析）由 performance-scan 专项归因，不是页面代码问题。

## 门户预加载链路口径（DFHIS-32338，2026-09-05 已落地）

- 住院医生站（app10，iframe 承载，不走 qiankun 注册）预加载双门：`preloadUtils.shouldPreload`（allowlist 门，管空闲/常驻自动预加载，默认 `preloadApps: []`）与 `preloadUtils.canPreload`（意图门，管悬停/即将进入）。恢复某医院空闲预加载只需把应用ID加回 `preloadApps`。
- **意图悬停不能复用 `triggerKeywords`**：该列表含门诊也会出现的「病历夹/病历文书/医生工作站」。allowlist 清空后若 hover 改走 `canPreload`，门诊悬停病历夹会把 247 chunk 风暴从空闲挪到悬停。住院 iframe 只认 `hisIframeIntentKeywords`（住院医生站/病区医生站）和 `data-xiTongId=10`（`preloadUtils.isHisIframeIntentTarget`）。
- 意图入口 `smartPreloadHisIframe` 还有 `showHisIframe` 前置守卫：常驻（`公用_住院医生站常驻=1`）或已打开时页面内已有实例，不再重复预加载。152 环境该参数实测为 '1'。
- 旧 `criticalResources`（/static/js/app.js 等）已清空：现网产物为 content-hash 文件名，静态配置必 404；`preloadResources` 用 `joinResourceUrl` 去重首尾斜杠（修复 `/apps/10//static/*` 双斜杠 404）。
- "病区医生站"用户界面在本版本经菜单配置跳转 app12 `bingRenLieBiao?configForm=ysz`（医生站模式，qiankun）；该页宿主仓是 **df-web-zhuyuanhsz**（护士站/医生站共用页，`configForm` 只是模式参数），改病人列表别在本仓找。app10 iframe 只是常驻/预加载容器。门户入口取证时不要把 app10 iframe 可见性当作用户界面判据。
- 回归测试锚点：`df-web-main/tests/preloadConfig.test.cjs`（纯 node vm，断言门控/拼接/child-view 接线 marker）。

## 壳启动白屏与切系统白屏机制（DFHIS-32937，2026-10-29 代码实证）

来源：塔城人民医院（兆芯 KX-U6780A 4核 2.7GHz 弱机）录屏：双击壳快捷方式白屏约 4-5s 才出登录页；登录后切另一系统同样白屏很久。基线 `RC_2.16.1_250514`（9277c0a3）；DFHIS-32937 修复落地后行号可能漂移，复用前按机制对当前 HEAD 核实。

- **启动链串行阻塞（"启动慢"先查这里，不要先怀疑子应用）**：`public/index.html` 无任何骨架占位且同步加载 `report-sdk/sight-report-embed.js`；`src/main.js:49` 首屏 `render()` 被 `Promise.all([loadWebBui(), new IndexedDb(logModelsConfig)])` 阻塞——登录页出现前要先完整下载+mount web-bui（业务公用 gymk 微应用，另一个完整前端；`src/plugins/df-bui.js:56-93` onMount 才 resolve）+ IndexedDB 初始化。
- **永久白屏缺陷**：`df-bui.js:86-91` web-bui 加载失败仅弹提示、Promise 永久 pending（不 resolve 不 reject）→ 页面永久白屏。改启动时序必须同时补失败路径（reject 或降级 resolve + 可见提示），别只优化正常路径。
- **render 可提前**：`window.DFBuiUtils` 在 src 内无消费方（登录页/壳渲染不依赖 web-bui，仅 `web-gymk-bui-view.vue` 另一处写入），render 提前风险低；但提前后要审计 `window.db`/`logCreate` 消费点（IndexedDB 失败需 catch 降级/缓冲，web-bui 改后台并行）。
- **切系统白屏三因叠加**：①`child-view.vue:163` 子应用 entry 每次拼 `?v=${new Date().getTime()}` 绕过 HTTP 缓存，每次切系统都冷拉 entry HTML 并重解析依赖图；②目标系统不在 qiankun prefetch 热点名单（`child-view.vue:206-213`，`['04','12','05','11','23']`）时包体冷加载；③兆芯 CPU JS 解析慢。修法方向是版本联动的 entry 缓存键替换时间戳（发布新版本必须自动失效，防旧版本残留），不是简单去掉缓存破坏。
- **勿回退的既有保护**：MRU `maxMounted=3`（`preloadConfig.js`，DFHIS-32624 弱机内存保护：切出 MRU 窗口的系统 unmount、切回冷启动）；`beforeLoad` 对非 55/03/07 应用已有"应用加载中..."遮罩。评估切系统卡顿先算目标系统在不在 MRU 窗口/热点名单，别急着调大 maxMounted（弱机内存红线）；web-bui 仍必须加载且常驻（业务公用模块依赖），只可调它与首屏渲染的时序关系。


医保后跨表故障及前轮排查纠正统一见 [dfhis-devextreme-render-callback-safety](../dfhis-devextreme-render-callback-safety/SKILL.md)。

## 治疗确认操作列按钮不可见（df-dx-table fixed:right + 晚到数据，2026-09-12 实证）

症状：治疗卡-治疗确认弹窗（`zhiLiaoKaQrDialog`→`components/zhiLiaoQrCz.vue`）操作列空白，未治疗行没有"执行"按钮，连带治疗医师/时间/说明无法录入（那三列本来就是纯展示列，录入走"执行"按钮打开的 `dialog/zhiXingXinXiXz.vue`，无任何权限控制）。

根因（预发环境 Playwright 实证，非权限、非数据、非 showable）：df-dx-table 标准 `operation-buttons` 由库 `finialColumns` 强制追加 `fixed:right + renderAsync:true` 的操作列；弹窗内网格先空渲染、tableData 经 `getJiuZhenXxByJiuZhenId→getJiuZhenXx→getListZhiLiaoKaJLByZhiLiaoKaId` 串行接口晚到时，固定列内容表不为晚到行渲染单元格模板——按钮真实渲染在 DOM 里但在主表隐藏占位格（`dx-hidden-cell`, `visibility:hidden`），可见侧永远空白。实测 `refresh()`/repaint/`renderAsync=false`/改 `keyExpr` 全无效，**只有操作列去掉 fixed 才恢复**；非固定列 + cellTemplate 插槽渲染正常。

修复（页面级，已落地验证）：`zhiLiaoQrCz.vue` 不用 `:operation-buttons`，`mixins/zhiLiaoKaTableColumns.js` 的 `zhiLiaoQrCzColumns` 末尾显式声明 `dataField:'action', cellTemplate:'actionSlot'` 操作列且**禁止 fixed**，模板内 `#actionSlot` 插槽配 `utils/zhiLiaoKaQrActions.js` 纯函数渲染按钮。key-expr 保留 `zhiLiaoKaZxJlId`（多记录时 zhiLiaoKaId 重复，本身也应改）。回归锚点 `tests/zhiLiaoKa/zhiLiaoKaQrActions.test.js`（断言"不得 operation-buttons、必须 actionSlot、操作列禁止 fixed"）。

教训：①hotfix 分支 `hotfix-zhiliaoka-qr-execute-SP18`（30faf65ba，只改 key-expr）诊断不准，单独交付无效；②同类"弹窗/异步晚到数据 + dx-table 操作列按钮不见"问题先怀疑 fixed:right，别再按权限/参数排查；③HEAD 的 actionSlot 旧方案当年也带 fixed:true，同样会中招——历史修复记录要看列定义细节。

## 迭代基线分支陷阱（DFHIS-32458，2026-09-14 实证）

`origin/develop` 上部分组件是**旧版**（如 jieSuanDialog 仅 1044 行、5 个打印勾选项），与现网截图（8 项）不符；324xx 迭代提交均落在 `origin/RC_2.16.1_250514`（2054 行版）。**worktree 基线必须按近期同迭代提交所在分支核实**（`git branch -r --contains <近期DFHIS提交>`），勿默认 develop。

## 组套检查治疗备注（yiShengZt，DFHIS-32556）

门诊病历检查治疗「备注」列 `dataField` 是 `yiShengZt`，不是 `beiZhu`。保存组套时已写入 `lcgy_menzhenzt_yizhu.yishengzt`。西成药组套列早已有「嘱托」且套用会赋值；检查治疗列原先没有备注，套用处置骨架 `StepOfAddTableDataRow`/`WithSeq` 曾把 `yiShengZt` 写死为空。改组套备注时：列在 `zuTaoJianChaCzColumns`（操作列前），套用只在源备注非空时写入；空备注不得覆盖病历已有行。组套内编辑 DxTextBox 必须吃 `value-changed` 的 `event.value` 并用 `$set` 写回，与西成药嘱托 `onVirtualYiShengZtChange` 一致。工具函数 `src/pages/menZhenZuTaoGl/utils/zuTaoJianChaCzYiShengZt.js`。

## 我的组套科室下拉：挂号属性与临床属性不能混用（DFHIS-32821）

来源：2026-10-21 DFHIS-32821 implementation 及独立审核会话 `73cb3898-0290-4f7b-b3f4-068889d1a019`。审核用活库字典确认挂号/临床位语义，运行两仓过滤测试，并以真实组件方法复现下述刷新及异步状态问题。审核共识已落到代码：门诊 `354bc2da6`（过滤口径）+ `4662141ab`（整体替换/失效回退/迟到响应加固），村医同源副本 `1556a7d09` + `3bb0a61a4`；两仓纯 node 回归 13/13。浏览器主路径仍未验收（151 环境阻断，见下条），不要据此判定功能已在线可用。

- **场景与错误做法**：「我的组套」科室 tab 下拉原按 `xingZhiSx.substring(1, 2) === '1'`（临床）筛选，导致仅勾挂号的科室不显示；沿用“按照 winform 逻辑”的旧注释、改成“挂号或临床”并集，均不符合该入口口径。原过滤也未排除停用科室，属性为 null 会抛错。
- **正确口径**：本入口只准入挂号属性（第 1 位/index 0 为 `'1'`）且 `zuoFeiBz !== 1` 的科室，先守卫 `xingZhiSx` 字符串类型；null、缺失、空串不入选。第 2 位/index 1 才是临床。brief 的核对锚点是组织管理 `zuZhiGl/keShi.vue` 字典 10028 → `zuZhiSxArr[daiMaId - 1]`、后端 `KeShiPropertyRule.java`、门诊登录 `SelectKeshi.vue`；后续修改先重核这些定义，不把本入口规则批量套到病历查询、门诊日志。
- **改动边界**：门诊 `df-web-menzhenysz` 与村医 `df-web-cunyigzz` 均有 `src/pages/menZhenZuTaoGl/compoments/zuTaoDataLieBiao.vue` 的 `setKeShiSelectData`；两仓同步核查。过滤可抽到同目录层级 `utils/keShiZuTaoKeShiFilter.js`；按 `keShiId` 严格判等去重，单次响应中取第一条合格记录名称。需追实际调用链：本次门诊父组件 `zuTaoGl.vue` 保留已访问页签并再次调用初始化；村医当时未找到调用点，同源方法通过测试不等于真实入口验收。
- **刷新陷阱与正确做法**：旧技能要求保留“已有选项追加”有误。首次加载启用科室 A 后，后续停用、取消挂号属性、失去权限或响应变为 `[]`，纯过滤函数虽正确，组件仅追加仍留下 A，名称变化也不更新。成功响应是当前完整选项快照，应整体替换并同步校验选值；失效选值按明确规则清空或回退，同时更新/清空对应组套列表，不能只改下拉。连续刷新问题在基线与审核提交均可复现，不称为新引入回归，但会使本需求停用过滤不完整。
- **异步选择陷阱与正确做法**：旧技能要求保留“响应后赋登录科室”也有误。请求开始捕获 A，等待期间用户选 B 并加载 B 的组套，迟到响应无条件写回 A，造成选值 A/列表 B。初始化默认值不得覆盖后续用户交互；可请求期间禁止切换，或用请求/交互版本控制拒绝过期写回，并保证选值、查询参数和列表一致。此项已复现为既有风险，审核时与本次新增缺陷分开说明，未处理则登记遗留。
- **复验要点**：基础过滤覆盖仅挂号、挂号兼临床、仅临床、停用、空属性与重复 ID；再用同一组件实例连续处理启用→停用、属性取消、权限移除、空响应和改名，断言最终选项、选值与列表。延迟权限响应后手动切科室，并反序完成多次请求，断言迟到响应不覆盖新选择。纯函数测试及“组件调用了工具函数”的源码匹配均不能证明这些状态行为；方法级测试也不能替代真实页面验收。
- **UI 主路径被环境阻断时先做基线对照**（2026-10-21 实证）：151（`192.168.1.151:8015`）用 DBA 账号进「医生组套维护」后正文不渲染，但登录、子应用挂载与病人列表正常。判别方法=同一环境、同一账号、同一路由注入**未改动的现网包**复跑同一路径；基线同样不渲染才可判为环境/账号数据问题（本次附件图2），基线正常则按本次改动回归排查。判为环境阻断后可带边界说明转测试，但必须写清不可验收的具体现象、基线对照结论和可用环境的复验要点，不能写成“UI 已验证”。村医仓构建若因私服缺 `@df_scope/df-ui@1.7.597` 失败，先 `git stash` 基线对照确认既有问题，再注明待私服恢复重跑。

## 医嘱确认打印勾选（jieSuanDialog）链路口径（DFHIS-32458 已落地）

- 组件：`src/components/MenZhen/jieSuanDialog/index.vue`，`type==='yiZhu'` 时标题"医嘱确认"；底部打印勾选 8 项（病历/检验单/检查单/西成处方/草药处方/导诊单/导引单/收费单）。
- 显隐与默认：参数【诊间_病历自动打印】JSON，DAYINLX 存在性控显隐、ZIDONGDAYIN==='1' 控默认（getZiDongPrint，created→canShuInit 调用）。
- 按医生记忆（DFHIS-32458）：localStorage `yiZhuQrPrintSelection:<yongHuId>` 存 8 项布尔快照；打开时可见项按记忆覆盖参数默认（全部不勾也是合法记忆）；仅 `type==='yiZhu'` 的确认消费（setZiDongDyParams：handleConfirm/handleSaved/自费批量/单笔/医保结算共 5 个调用点）写记忆，取消与诊间支付不写。纯函数 `utils/yiZhuPrintSelectionMemory.js`，测试 `tests/unit/yiZhuPrintSelectionMemory.spec.js`。
- 医生身份：`JSON.parse(sessionStorage.getItem('userInfo')).yongHuId`（SelectKeshi.vue:227 同款）。

## 检查治疗按钮排版（DFHIS-32493）

客户名含医共体、截图仍是门诊医生站蓝条时，页面在 `df-web-menzhenysz` 的 `/:bingRenKey/menZhenBl`，村医是 `df-web-cunyigzz` 同名副本。YGT harness 命中 `main` 不能当页面归属。

- 真身仍是 `cmpJianChaCz/cmpJianChaCz.vue`。显示文案可以改成「检验检查」，`permit-key` 保持「检查分类」。
- 参数【门诊病历_操作按钮排版模式】：1 或缺省是按钮在分类右上、总价在表底；只有明确为 2 才把按钮放到左下并加「新增」、总价放到右上。正文若与取值定义冲突，以取值定义和「默认不改变其他医院」为准。
- 底部新增复用检查治疗 `handelAddRow` 和当前处方页签的新增行。门诊医生站草药用 `getCaoYaoCfInstanceAsync`。村医草药组件没有 `item` 入参，`v-show` 下多个实例都在 `$refs` 里，必须按 `curCfId` 匹配当前处方，不能退回 `list[0]`。
- 病历工具栏只在门诊病历页打开。`bingLiCom` 同时被组套维护和病历查询使用，原先 `ribbon.visible = false`。用 `showRecordSideShortcuts` 整段门控；只藏组套、病历两个按钮会让组套模板也出现检验、检查、医嘱。
- 参数 2 的总价只搬检查治疗和西成药原来的表底汇总。草药表单已有「合计」（`chuFangModel.setCaoYaoCfJinE`：结算价 × 数量 × 贴数）。不要再按行 `jieSuanJe` 加一条总价。
- 口径函数 `src/pages/menZhenBl/utils/caoZuoAnNiuPaiBan.js`，测试 `tests/menZhenBl/caoZuoAnNiuPaiBan.test.js`。村医工作站是同名副本，要一起改。

## 批量自费按钮与 df-popover 权限晚到陷阱（DFHIS-32862，2026-10-22）

检查治疗（cmpJianChaCz）与处方（cmpChuFangNew）工具栏各有"批量自费"下拉（df-popover+popover-list，同"草药处方"范式），permit-key="批量自费"、:default-permit="false" 默认不显示；下拉项=qiangZhiBzList（10367 医保自费状态，后端 getByDaiMaLbs 只返回未作废项）。批量逻辑：`utils/piLiangZiFei.js` 纯函数过滤（行级可改口径与各自单行编辑禁用一致：检查治疗 setQiangZhiBzEnable/shouFeiBz1；西成药 shouFeiBz===1||isChaKan||isNoSameGuiDingBz||chengZuBz∈[2,3]||非本人）+ 复用单行 qiangZhiBzChange / handleZiFeiBzChange。锚点 `tests/menZhenBl/piLiangZiFei.test.js`。

- **df-popover + 条件渲染 reference 的绑定陷阱**：df-permit-button 内部 v-if（无权限时不渲染）作 reference 时，若权限数据在 df-popover 挂载后才到（reference 挂载时是注释占位节点），df-popover 的 hover 事件绑定失效，下拉永远打不开——同页面常显的"草药处方"下拉正常可作对照。修法：df-popover 自己加 `v-if="showXxx"`（与 DfPermitButton.anNiuList 同源同口径的 computed），权限翻转时整个 popover 重挂载。新做"权限门控的下拉按钮"必须带此加固。
- 处方工具栏委托目标解析"当前激活西成药页签 ref（按 item.name===editableTabsValue 匹配），回退 xcyComRef[0]"，比既有 batchDelete 恒取 [0] 更准（多处方页签场景）。
- 村医站同源副本未同步（按钮默认不显示零影响）；草药处方自费是每味药行粒度且受参数【门诊病历_草药明细允许保内自费选择】门控，与医嘱粒度批量自费无关。
- **权限注册不能随上述 v-if 一起卸载（2026-11-04 重打开修复）**：df-permit-button 的 created 通过 `globalEvent.emit('register-button')` 注册；只给 popover 加权限 v-if 会导致未授权时永远不注册，权限配置无法分配。两处各保留独立 `v-show=false` 注册组件，同时保留 popover 权限翻转重挂载。验收须监听真实 register-button 事件并分别断言未授权可见按钮 0、授权后两处可见，不能只验证授权后的下拉。回归锚点仍为 `tests/menZhenBl/piLiangZiFei.test.js`，修复提交 `9f7a7b958`。
- **收费后旧选中快照绕过禁改（2026-11-04 再次打开，评论 24036853）**：`multipleSelection` 可能保留收费前行对象；直接用旧快照判断 `shouFeiBz1/shouFeiBz`，会出现已收费仍能批量改界面值、保存却无效。两侧数据重绑先 `clearSelection()`，批量执行再按 `yiZhuId` 从当前 `tableData` 回取行并复核最新收费状态；西成药清表格选择必须用真实 `$refs.dxTableRef`，不是 `$refs.dxTable`。禁改提示明确引导取消已收费行勾选。两处按钮补 `df-ml8`。提交 `63d022f0c`；回归须直接执行真实 `batchZiFei` 并断言旧快照/当前行均不改、单行联动零调用，不能只测过滤纯函数或源码锚点。151 历史凭据失效使页面主路径与 8px 几何证据仍缺（复验须补）。**2026-11-09 用户明确指示以当前代码状态流转开发测试**（负责人/唯一参与人移交黄磊），页面验收项（已收费禁改/提示、按钮 8px 几何截图）已在交接评论逐条列为测试侧执行项——沉淀口径：环境性凭据失效 + 用户显式授权可交接；方法级真实反例回归 + 生产构建是开发侧最低证据；交接评论必须逐条列明测试侧待办，不得静默转测。此为例外授权，不推翻「未做运行时验证不得宣称改好/转测」的一般门禁（见 memory 2026-11-05 条）。

## 助手定位推荐组套（2026-09-29）

点击智能体「诊断匹配」里的组套，要打开「我的组套」并选中**该组套**。抽屉是 `v-if="drawerZuTao"`，内容晚于一次 `$nextTick` 才挂上。`orderset.open` 若这时拿不到 `zuTaoGlRef.openZuTaoById`，会提示「当前 HIS 页面正在加载组套，请稍后重试」；组件自己的 `getZuTaoData(true)` 随后把个人列表第一条写成选中。蓝条绑的是 `selectedRowKeys`，只改 `focusedRowKey` 蓝条仍停在第一条。分组列是 `beiZhu`，且 `auto-expand-all` 为 false。

打开前先 `setPendingZuTaoLocate(ordersetId)`，等面板就绪再 `openZuTaoById`。列表返回时若有定位 id，用 `revealZuTaoInList` / `focusZuTaoById` 切到对应 tab（5 个人、3 科室、其余全院），展开分组并写入 `selectedRowKeys`。找不到该 id 时不要改选第一条。初始化那次 `getZuTaoData(isInit, locateId)` 要把 id 抄进参数，避免标记被清掉后又选中第一条。医生之后手工点其他组套或切 tab，不再沿用这次定位。

回归：`node tests/menZhenZuTaoGl/zuTaoLocate.test.js`。

## 中医诊断导入（门诊 diagnosis.import，2026-09-29）

门诊中医一行是病名加证候，治法可选，不是三条诊断。目录与诊断输入法相同：`基础公用_诊断` / `按输入码及门诊住院使用区分中西医`。`ZHENDUANLX` 0 西医、1 中医；`ZHONGYIZDFL` 0 西医、1 主病、2 证候、3 治法。`MENZHENSY=1`，`ZHUYUANSY=0`。

- 页面工具在 `menZhenBl/services/dfaiElectronAgentTools.js`。病名查分类 1，证候查 2 写入 `zhongYiZhIdC` / `zhongYiZhMcC` / `zhongYiZhiCdBm`（取 ICD10），治法查 3 写入 `zhongYiZfId` / `zhongYiZfMc`。`importBingLiTaoYong` 已按 `zhongYiBz===1` 分到 `curZyZhenDuanRef` 并拷贝这些字段。
- 病名未命中则整条不导入。证候或治法未命中仍导入病名，并写入 `not_imported`。诊断区已有同一病名 ICD 时不改原行去补证候。证候编码不参与病名 `icdBm` 去重。
- `catalog.match` 的诊断类目保持西医：`buildDiagnosisCatalogRequest(keyword, false, ctx)`。组件对照是 `cmpZhenDuanNew/cmpZhenDuanNew.vue` 的 `handleZhongYiZhMcChange`。不要改 qc-ai 里的 DFHIS-31942 快照副本。
- 回归：`node tests/menZhenBl/dfaiElectronAgentTools.tcmDiagnosis.test.js`。
- 推荐诊断卡要同时带西医和中医病证，口径在 `qc-ai-desktop-client`「推荐诊断必须同时带中医病证」。本段只约定导入时一行病名加证候。

## 开立区改次量 order.adjust 写不到可见行（2026-09-29）

症状：助手说已把西成药次量改为「4粒」、HIS 实时接口成功，开立区剂量仍是 4、单位仍是 g。页面两次 ACK 都是 `已调整「…」开立区草稿（dose）`。

根因有两层，都在 `menZhenBl/services/dfaiElectronAgentTools.js` 的 `order.adjust`：

- 可见表格不是它写的那份数据。`cmpXiChengCfNewTemp.bindYpXcyDataSource` 用 `{...item}` 把 `dtoMzYiZhuKlList` 浅拷成 `tableData` 再交给 `df-dx-table`。工具走 `curChuangRef.dtoMzChuFangList` 改原行的 `daYinJl`。屏幕上的行是另一份对象，所以成功回执时格子不变。保存时 `getDataSource()` 又用表格这份覆盖回去，草稿改动也不会进保存。
- 工具没有剂量单位。列是分开的：剂量 `daYinJl`、单位 `yiCiJlDw`。`updates` 只有 `dose` / `quantity` / `days`，`dose` 整串写入 `daYinJl`，不拆「4粒」，不写 `yiCiJlDw`，也不走 `handleJlChange` / `handleJiLiangDwChange`（这两处才重算数量、最小单位剂量和金额）。规格 `0.35g*24粒` 时，把 4g 改成 4粒 是改单位，不是把数字 4 再写一遍。

助手正文里的「HIS 实时接口返回成功」来自页面给所有工具 ACK 统一盖的 `source: 'HIS 实时接口'`，加上模型把医生要的「4粒」说成了已落到格子上。工具原文只说草稿字段 `dose`，并要求医生核对后再保存。

写西成药必须改当前页签 `cmpXiChengCfNewTemp.tableData` 里的那一行（真身是 Temp，组件名 `CmpXiChengCfNew`，不是外层废弃的 `cmpXiChengCfNew.vue`）。单位变更走 `handleJiLiangDwChange`，纯数字次量走 `handleJlChange`。改完读回表格上的 `daYinJl` 和 `yiCiJlDw` 放进回执的 `display.dose` / `display.dose_unit`。回执不得把未改的单位说成已改。

16.1 检出已按此改（2026-09-29，未提交）：`src/pages/menZhenBl/utils/orderAdjustDose.js` 解析「4粒」；`order.adjust` 只改已打开页签里的那一行。不在打开的表格中就报错，不回写 DTO 冒充成功。草药次量带单位直接拒绝。回归 `node tests/menZhenBl/dfaiElectronAgentTools.orderAdjust.test.js`。这是门诊页面逻辑，本地 8022 热更新即可，不在 HIS智能体助手安装包里。

## 门诊病历打印弹窗链路与参数子集覆盖（DFHIS-32664，2026-09-30）

改"门诊医生站打印病历"类需求前先按此链路找全入口，不要只改第一个命中按钮。

- 入口链：病历工具栏打印按钮（`menZhenBl/index.vue:515`）→ `openYiZhuDysDialog`(3466，重拉 `getBingRenXxJzXx` 取最新数据) → `cmpYiZhuDyDilog` 打印弹窗（收 `curJiuZhenBlForPrint` prop，保留 `dtoZjJiuZhenXx`）→ 统一打印按钮(258) → `daYinShuJu`(709) 按 `focusData.value` 分发：`'病'`=病历打印（cmpDyBingLiDy，`$refs.dongTaiZj.printData`）、`'文'`=文书打印（cmpDyBingLiWsDy，`.print`）、`'西'/导/收/消/查/住/引/诊/输/血'`=其他单据。cmpDyBingLiWsDy 内另有"报告打印"=检验检查报告，不在病历拦截面。
- 兄弟入口：`printMzBl`（`mengZhenCommonHelper.js`，保存/结算后按参数【诊间_病历自动打印】自动打印，`DAYINLX==='门诊病历'` 分支）；调用点 index.vue 完成接诊/保存流程与 jieSuanDialog:739。
- **参数子集覆盖坑（DFHIS-32045 同款）**：弹窗本地 data `canShuList`（420行）由 `getQuanXianCs()` 按应用拉参数子集，覆盖 mixin computed；新参数必须**同时**登记 `menZhenInit.canShuArr`（mixin/printMzBl 路径）与弹窗 `getQuanXianCs` 列表（弹窗路径），漏一处该路径读参数恒 undefined。
- 归档标志：`zj_jiuzhenxx.guidangbz` 已随 `dtoZjJiuZhenXx.guiDangBz`（Integer）下发，后端归档写 10；既有消费：打印后自动归档(1451)、归档提交后限制操作(2835)、取消归档按钮(598，===10)、DFHIS-32408 归档遮罩（10/20）。空值按 0 未归档处理。
- 门控纯函数模式：`src/pages/menZhenBl/utils/guiDangDayinKz.js`（参数【病历_控制不能打印的归档状态】，默认空=不控制，`|` 分隔精确匹配）+ `tests/menZhenBl/guiDangDayinKz.test.js`（plain node，含组件/mixin 接线断言防重构移除）。参数 SQL 交付格式参照 gy_canshu INSERT+NOT EXISTS+UPDATE 幂等三段式。

## 医嘱打印弹窗新增单据页签模板与皮试单口径（DFHIS-32980，2026-11-01 验证）

「门诊医生站新增 XX 单打印」类需求（先例：皮试单 `cmpDyPsd.vue`，克隆自输液单 `cmpDySyd.vue`，交付 `feature-DFHIS-32980` 基线 63c7fb34b）按此模板找全接线点，漏一处就是页签不显示/打印无反应/筛选失效。

- **cmpYiZhuDyDilog.vue 五处接线 + 两个等价**：①`daYinYuanSu` 新项（label、value 用单字、tab=组件注册名、daYinLx=打印类型号，皮试单=`{label:'皮试单', value:'皮', tab:'cmpDyPsd', daYinLx:14}`）；②import + components 注册（动态挂载 `:is="currentTabComponent"` 按注册名解析）；③未打印/已打印筛选组数组加 tab 名（`['cmpDySyd','cmpDyZlxqd','cmpDyPsd'].includes(currentTab)`）；④`liClick` 的 checkShow=false 隐藏全选列表加 tab 名；⑤参数 fallback 列表追加 `{XIANGMUID:14, XIANGMUMC:'皮试单', XIANSHIBZ:'1'}`；⑥`daYinShuJu` 的 `switch(focusData.value)` 新 case 必须与母本 case（如 `case '输'`）逐行等价：`await this.$refs.dongTaiZj.exposePrintData()` + try/catch/finally 三处 loading 复位；⑦`src/assets/utils/bingLiDaYinLxEnum.js` 加枚举项（皮试单:14）。新组件克隆 cmpDySyd 后，核对过滤条件、moKuai、danJuDxMc、name，并用 diff（`diff cmpDySyd.vue cmpDyPsd.vue`）验收无意外漂移；克隆修正母本笔误（cmpDySyd 的 name 是从 cmpDyZyz 复制来的错名）属良性漂移。
- **皮试单过滤口径（勿沿用输液单 zhixingbz）**：字典 `df_zhushuju.gy_geiyaofslx` 实查 `15=皮试 且 zhixingbz=NULL`；输液单过滤是 `zhiXingBz===1`（该口径覆盖 2=输液/8=注射/11=雾化/13=静注/14=肌注/17=微泵）。皮试必须 `String(geiYaoFs.geiYaoFsLx)==='15'`（String 兜底字典数字/字符串混型），按 zhixingbz 判会把皮试全部漏掉；两口径天然双向互斥（皮试 zhixingbz NULL 不进输液单，其余类型 geiYaoFsLx≠15 不进皮试单）。**撞码陷阱**：给药方式 geiyaofslx 14=肌注，病历打印类型 daYinLx 14=皮试单——两套字典同码不同义，别拿 14 互推。
- **页签显隐参数**：参数【门诊病历_打印控制】JSON 项按 `daYinLx === parseInt(XIANGMUID)` 匹配覆盖 XIANSHIBZ，`'0'` 隐藏、缺省兜底 '1' 显示。存量缺陷（未修）：参数键整体缺失时 `JSON.parse(undefined)` 抛 TypeError，代码里的 fallback 列表实际不可达（仅参数值为 JSON null 时可达）——排查显隐问题先分清「参数项配 0」与「参数键缺失」两种输入。
- **组药继承边界。** `String(geiYaoFsId) === '8'` 的组药优先用 `chengZuYzId` 找主药，按主药的 geiYaoFsLx 判定。缺主药时按当行类型查字典，医嘱和字典两侧的类型编码均转为字符串比较。未匹配到皮试类型的行单独跳过，字典晚到时补查。验证混型编码、缺主药与正常皮试行同批的结果。

- **锐浪 PRT 支持接线（跨仓 df-web-yewugymk）**：测试打回「未支持锐浪打印」= 新单据缺 PRT handler。`src/components/print/index.vue` 用 `danJuDxLm = danJuXx.danJuDxLm_web || danJuXx.danJuDxLm` 去 `PRT/functionList.js` 注册表查处理器，缺注册直接报「未找到PRT方法」。补法两处：`PRT/linChuang/<域>/PRT_xxx.js` 新建 handler（克隆最近同构母本）+ `functionList.js` 加一行注册；handler 契约 `async (value, {defaultDanJuId, danJuXx}) => {Master, Detail}`，**Master 必须是 Grid++ 记录集数组**（组件下发的是裸对象时在 handler 内 `Array.isArray` 归一化，重打读 Master[0]）；`prtPrintService(prtName, data)` 走简搭 `/jd-api/print/prtPrint_*`，catch 返原 data 兜底。现场还要在 `gy_danjudxxx` 配 `danjudxlm_web=PRT_xxx` 与 `chulifs=1`（1=前端PRT/2=简搭/3=OAPI）。
  - 公共仓的 PRT 回归见 `tests/print/pishiPrint.test.js`，覆盖注册、Master 裸对象与记录集、服务拒绝兜底和空数据。测试本机「不打印」设置时，公用 `App.vue` 的夹具应绑定真实 `ensurePrintComponentLoaded` 并传 `printEngine: 'legacy'` 进入传统分支。旧 `noPrintPrompt.test.js` 缺加载方法，直接跑默认入口无法验证这项设置。
- **打印重试与筛选勾选。** `setTableData` 重载时，`selection-changed` 可能没有回填 `multipleSelection`，导致重打提示「没有需要打印的信息」。用 `selectionReady` 区分首次默认全选与已有选择。重载或切换筛选时，按医嘱 ID 恢复旧键与可见行的交集，同步 `selectedRowKeys` 和 `multipleSelection`。「只勾 B → 筛选仅见 A → 切回全部」应保持空选，把空交集当作首次加载会扩大下次打印范围。
  - 从实际打印按钮验证，因为 `cmpYiZhuDyDilog` 在 `exposePrintData()` 前先检查 `multipleSelection`。覆盖重打、主动清空、无结果和成组取消，核对界面勾选、打印 `Detail` 与记次使用的医嘱 ID。现有恢复用例使用表格桩，仍需在目标版本 `df-dx-table` 核对实际选择 API 和事件。
- **首个可见页签。** `DaYinCsGgMc` 解析参数后走同一个 `liClick` 入口初始化首个可见页签。直接赋值 `currentTab` 会绕过 `checkShow` 等更新，皮试作为首页签时会误显示「全选」，点击后调用子组件没有的 `tongYiGouXuangSj`。回归覆盖皮试单直接作为首个可见页签的情况。
- **字典绑定与打印状态。** 皮试组件直接使用 `mengZhenCommonHelper` 的 `geiYaoFsLxListStore`、`appInfo`。克隆时重复映射为 Vuex action 会触发 [Vue 2.7 同名绑定问题](../dfhis-frontend-unit-test-guide/SKILL.md#vue-27-的-methods-与-mixin-computed-同名)。首次取打印记录失败时按未打印显示，列表照常出数。父弹窗在 `setDaYinJl` 返回后调用子组件提供的 `refreshPrintStatus` 重新应用筛选，重查失败保留当前状态。验证新记次的行会退出「未打印」列表。

以上更新依据 DFHIS-32980 的 `CONTINUITY.md`「最终评审与修复」和 SP20 提交 `5698b169b`、`f683daee`。皮试 spec 24/24、公共仓 `tests/print` 11/11 文件通过。真实表格交互与出纸按下述验收口径复测。

### 换模板后的打印验收

场景为替换单据模板后，从门诊病历的医嘱打印弹窗勾选样例复测。模板回读、页签可见和「已打印 N 次」分别反映模板保存、页面渲染和业务计数。用实际分发的模板、数据和渲染结果判断打印是否通过。

- `cmpDyPsd.exposePrintData()` 调用 `$yewugymk.print()` 后未返回它的 Promise。父弹窗 `await exposePrintData()` 后在 `$nextTick` 调用 `setDaYinJl`，原生分发前就可能显示「已打印 N 次」。用合成医嘱复测时，可在测试页替换 `setDaYinJl` 隔离计数写入，保留实际打印链路。
- 先看正常点击走到哪个引擎。`df-web-yewugymk/src/App.vue` 优先按传入的 `reportId`/`fileId` 或 `danJuDxMc` 映射尝试报表 SDK，核对实际 `reportId`、参数和预览或 PDF。`chulifs=1` 与 `danjudxlm_web` 是传统组件进入后使用的 PRT 配置。定位锐浪时，在测试浏览器用同一输入附加 `printEngine: 'legacy'` 作对照，依次核对单据路由、PRT handler、`prtPrintService` 请求是否发出和是否结束、模板读取与原生分发。handler 中的 `catch` 兜底要等服务调用拒绝才会执行。
- 按实际环境、院区和 `danJuId` 回读模板，核对标题、明细字段和主表参数，识别同名单据下的占位样式。锐浪分支在 `ReportPrintAndPreview` 报文中对照 `msgParams.danJuNr` 与预期模板，并解析 `msgParams.dataSourceJson` 核对 `Master`、`Detail`。需要验收版式时，继续检查实际预览或出纸。

证据为 DFHIS-32980 的 `CONTINUITY.md`（2026-11-19）及两仓组件源码。正常入口进入报表 SDK，测试页指定锐浪后进入 PRT handler，两条路径均未取得新模板的原生报文或预览。锐浪路径追踪到等待 `prtPrintService`，是否已发出请求及停滞原因待验证。

## 门诊病历 0 值体征打印/二次完成丢失：getTiGeJcData truthy 过滤吞 0（DFHIS-33082，2026-11-09）

场景：宜阳人民「门诊病历生命体征为 0 时，打印病历或再次点完成后需显示为 0 的体征项目」。医嘱确认弹窗（jieSuanDialog「门诊病历」步骤）与打印病历预览**共用** `src/components/MenZhen/bingLiPrintPreviewCom.vue`，其 `getTiGeJcData` 组「体格检查」文本时对体征逐项做 truthy 判断。

- **诊断签名（别当新缺陷从头查）**：首次录入/首次预览显示正常、二次点完成或打印时 0 值体征**整项消失**——首录态是字符串 `'0'`（truthy），保存后服务端 BigDecimal 字段回传 number `0`（falsy），truthy 过滤把它当未录入。「truthy/`||` 兜底吞合法 0」在本仓是复发缺陷家族：daYinJl `|| 1` 把收费数量兜底成 1（见 DFHIS-33076 节，数量回填统一走 `utils/yiZhuQuantity.js`），再遇「某值为 0 的项目不显示/数量变 1」先全局搜 truthy 判断与 `||` 兜底。
- **错误做法**：`if (x.tiWen)` 类 truthy 判断；发现 0 丢失后只在打印分支补特判、不动共用函数（另一入口二次完成照旧丢）。
- **正确做法（已交付 hotfix-DFHIS-33082，commit 542ecad9b）**：显式判 `value !== null && value !== undefined && value !== ''`（组件内 `isTiZhengEntered`）——只有这三个算未录入，数字 0 与字符串 `'0'` 都输出；BMI 保留 `shenGao > 0` 业务条件（0 身高算 BMI 无意义），单侧血压未录入则整项血压不输出。
- **回归锚点**：`tests/printPreview/tiZhengZeroDisplay.test.js`（纯 node，经 `tests/support/sourceMethodTestUtil.js` 从组件真实源码抽 `getTiGeJcData` 执行，8 例：全 0 数值域、`'0'` 与 `0` 输出一致、null/undefined/'' 仍不输出、非 0 输出逐字不变、体重 0 参与 BMI 等；改回 truthy 即失败）。
- **该组件 E2E 访问约束**：预览态（未接诊）点打印按钮 `openYiZhuDyDilog` 会在 `curJiuZhenBl.jiuZhenZt` 上抛 null；进医嘱确认/病历打印预览必须先接诊（会写共享开发病人数据）。headless 需 stub `window.chrome.isDfHisLauncherStart=false` 并自动 accept 原生 alert「请用专用浏览器打开」。运行态主路径受限时以源码级回归+组件级证据交付并写明边界，详见记忆 `dfhis-menzhenysz-local-verify-stack`（DFHIS-33082 补充）。

## 草药处方页签退费状态与 getDataSource 副作用（DFHIS-32406，2026-11-19）

场景：草药处方页签退费标签（待退费/部分退费/已退费）显示错误，结算完成后仍显示「已发药」。`cmpChuFangNew.vue` `calcChuFangMc` 调用**保存路径**的 `getDataSource()`，该方法把处方医嘱列表**就地改写为正行**（供保存报文用）——同一对象被页签判定函数二次读取时负行已丢失，回落显示「已发药」。

- **错误做法**：页签判定函数复用 `getDataSource()` 的输出，或先调 save-path 再读同一对象做展示判定。`getDataSource` 不只写 dtoState（见 daoRuYz 节），还会**结构化改写**列表（过滤负行/重组 DTO）。
- **正确做法**：页签读**绑定快照**（`cfData` 绑定时的完整 DTO），保存导出走独立副本。`prescriptionDataBinding.js` 的 `herbalSaveDto(source, copies=WeakMap)` 过滤草药保存 DTO 及其 `originalValues` 快照里的负行；`mengZhenCommonHelper.js` StepOfZuZhuangBl 里 `chuFangLx===3`（草药）时 `orgCf = herbalSaveDto(original)`，防止最终报文重组时把负行又写回 `originalData`。
- **退费语义（勿混）**：负行（`shuLiang<0`）=本次实际退药量；正行=每帖量×正行贴数。可退量=正行每帖量×正行贴数−已退实际量，**不能正负直接相加**。`shouFeiZt='2'`（string）=待药房退药（显示「待退费」）；退费已完成明细结算后显示「已退费」；部分退显示「部分退费」。fixture 必须同时带 `shouFeiZt:'2'`（**string**）与 `shouFeiZtMc:'待药房退药'`，写 number 2 或只写 Mc 都会失真。
- **数据来源**：`pageChuFangByConditions`/`getBingRenCaoYaoCfByJiuZhenId` 返回 `dtoMzYiZhuKlList`（含正负费用）——当前就诊响应已含全量，页签判定不新增请求。
- **回归锚点**：`tests/menZhenBl/cfTuiFeiLabel.test.js`（`--bench`：1k 医嘱/3k 费用页签首算 ~15ms，连续改价不重复聚合费用）；断言覆盖「StepOfZuZhuangBl 最终报文递归无负行」与「originalData 也不含负行」。
- **副本同步**：`web-mz-rc`、`web-mz-153` 是同文件多副本，改动需按当前发版线核对。

## 退费申请单打印链路（DFHIS-32902，2026-10-30 已落地）

来源：新疆巩留医共体县人民医院「退费申请后添加退费申请单」。交付 `feature-DFHIS-32902`（基线 origin/RC_2.16.1_250514 @ 63c7fb34b，提交 eb7dd1d86）；YGT harness 命中≠页面归属，真身在 HIS 门诊医生站仓。改退费/打印类功能前按此节找口径。

- **真身与副本**：`menZhenBl/components/cmpTuiFeiSq.vue`；村医站 `df-web-cunyigzz` 同名副本漂移 451 行未同步（非本需求范围，改打印类功能先核两仓是否要同步）。弹窗消费 `canShuList` prop（父组件传入），参数子集覆盖坑（见 DFHIS-32664 节）同样适用。
- **参数**【门诊申请退费_提示打印退费申请单模式】（`menZhenInit.js` canShuArr 登记，默认 '0'）：'1'=退费成功后静默直打；'2'=$confirm 询问后预览打印；'0'/未配置=功能关闭且隐藏手动按钮。手动【打印退费申请单】按钮=参数≠0 且持三级权限【门诊病历_允许打印退费申请单】（panDuanSanJiQx，组件内 allowPrintTfSq 默认 false），位于「退费记录」（取消退费）tab，打印勾选的已申请退费明细（2026-11-20 测试定版，归属反转过程见下方二次交付节）。
- **平台单据打印机制**（跨需求可复用）：`$yewugymk.print({danJuDxMc, type})`，type 支持 `print`/`preview`，由业务 gymk（yewugymk）插件按单据对象名驱动，模板不是前端硬编码。danJuDxMc='门诊退费申请单'（先例 '门诊导诊单'）。前端 `getByDanJuId(danJuDxMc)`（gy-jichufw 单据信息服务）探测模板，未配置→提示跳过不报错；打印 try-catch，异常不阻断退费成功提示。
- **实施数据三段种子 SQL**（幂等，PostgreSQL 两遍执行验证）：参数（gy_canshu）、三级权限（`df_zhushuju.gy_quanxian`，quanxianjb=3/gongnongid='*'）、单据注册（`df_zhushuju.gy_danjuxx`，danjumc 匹配 + danjunr 打印模板明文 JSON，参照线上门诊导诊单 Grid 形态）。只读库查这些字典表默认 schema 不含，须按 `information_schema.tables` 查 table_schema 加前缀。
- 打印明细=**提交前快照**（外配失败处方在提交前已被过滤，打印=实际提交的退费明细）。纯函数 `menZhenBl/utils/tuiFeiSqPrintMode.js` + jest `tests/unit/menZhenBl/tuiFeiSqPrint.spec.js`（21 用例：草药 tuiFeiSqHerbal 13 例回归 + 模式/权限/手动打印 + `buildTuiFeiJlPrintMx` 归一 4 例）。
- **退费记录行打印归一 `buildTuiFeiJlPrintMx(rows)`（2026-11-20 终版新增，同文件纯函数）**：退费记录（取消退费 tab）行与收费记录行字段口径不同——名称列 `xiangMuMc`、退费数量=**负数字符串** `tuiFeiDeLs`、金额 `jieSuanJe` 可空（表格 formatter 按 `zongJe` 兜底显示）。原始行直传 PRT 会踩 `PRT_MZ_TuiFeiSq.js` 的 `Math.abs(item.tuiFeiDeLs)` 映射，把退费数量错打成金额。归一规则：数量=`Math.abs(Number(tuiFeiDeLs))`（空/非有限数兜底 `daiTuiSl ?? shuLiang`）、金额=`jieSuanJe ?? zongJe`、名称=`xiangMuMc || yiZhuMc`、`danJia` 有值才带；输出**刻意只带 PRT 取数键**（yiZhuMc/shuLiang/danJia/jieSuanJe），不带 tuiFeiDeLs/daiTuiSl 原键，防 PRT 侧再映射。退费原因弹窗必填（`cmpTuiFeiSq.vue` `if (!this.tuiYaoYy)` 校验），提交时自动打印必带原因；历史重打取弹窗当前值可能为空——门诊退费记录接口 `getKeTuiFeiJl` 返回行无退费原因列（后端缺口），已在云效注明边界而非造数据。

**二次交付打回两缺陷（2026-11-19，测试打回口径）**：

- **锐浪 PRT 通道注册缺口**：现场可改单据 `danjudxlm_web`+`chulifs=1` 走锐浪 PRT 通道（gy_danjudxxx 配置表），但前端 `df-web-yewugymk` 的 `prtFunctionList`（`src/components/print/PRT/functionList.js`）若没注册对应 `PRT_xxx` handler，打印组件 `index.vue:599-602` 抛「未找到PRT方法：{x}方法」。新增单据 PRT 支持=新建 `src/components/print/PRT/linChuang/<域>/PRT_<DanJuMc>.js`（克隆最近同构母本，如 PRT_MZ_DaoZhenDan/PRT_pishi）+ `functionList.js` 注册一行；本单补交付 `df-web-yewugymk/feature-DFHIS-32902` 提交 `3d37d5bb`（PRT_MZ_TuiFeiSq.js，47 行），Detail=退费明细四字段（yiZhuMc/shuLiang/danJia/jieSuanJe），Master=[{...dtoZjJiuZhenXx, Memo_* 按 Parameter 声明}]，`prtPrintService('PRT_MZ_TuiFeiSq',data)` catch 兜底返 data。配置表 `danjudxlm_web`/`chulifs` 由现场单据管理写入，交付时 gy_danjuxx 只种模板不种路由字段。
- **多 tab 弹窗 footer 按钮勾选集错位（归属裁决反转过一次，2026-11-20 测试定版）**：`cmpTuiFeiSq` footer 的【打印退费申请单】按钮曾在「收费记录」（`activeName==='退费'`，勾选集 `multipleSelection`）与「退费记录」（`activeName==='取消退费'`，勾选集 `multipleSelectionTuiFei`）两个 tab 都渲染，但 handler 只读一个勾选集——读错集就「按钮可点却恒报请先勾选」。第一轮修法（提交 `060cc4611`，2026-11-19，按「退费记录勾选语义=取消退费」推理）：按钮 `v-if` 加 `activeName === '退费'`、handler 非收费 tab 直接返回。**2026-11-20 测试红字打回「应该打印放到已申请退费的退费记录去打印/现在弄反了」**，产品定版=申请单手动打印归属「已申请退费」的退费记录 tab；收费记录 tab 提交成功时已按参数自动打印（1/2 档），不再放手动按钮。终版修法（提交 `23031208b`，RC `c963ce17`）：按钮 `v-if` 改 `activeName === '取消退费' && tuiFeiPrintMode !== '0' && allowPrintTfSq`；`handleManualPrintTf` 只处理退费记录 tab、读 `multipleSelectionTuiFei`、空选提示「请先勾选退费记录明细」、走 `printTuiFeiSq('preview', buildTuiFeiJlPrintMx(...))`（见上一条归一）。测试 21 例（按钮 v-if 断言随终版改写）。**教训：tab 按钮归属由产品/测试定版，不由「勾选语义像什么」的代码推理定**；多 tab 共享 footer 按钮+各 tab 独立 multipleSelectionXxx 时，按钮归属 tab 与读取的勾选集先向测试确认再落版，且**凡此类弹窗先核按钮读取的是哪个勾选集**，别把「按钮可见」当「按钮可用」。

## 门诊首页现住址必填误报（DFHIS-32846，2026-10-22 审核）

镇平人民：门诊首页填了现住址，右侧校验仍提示“请填写现住址”。页面在 `src/pages/menZhenShouYe`（路由 `menZhenShouYe`，标题“门诊首页”，`src/router/module/bingRenRoute.js:33`），目录拼写是 `compontent/`。

- **根因**：`jiBenXxForm.vue:227` 的 `<df-form-item prop="jiaTingZhuZhi">` 按**表单 model**取值校验，但省市区级联 `df-city-area-select` 绑的是组件 data 的 `jiaTingZhuZhi`（:232 控件、:535 声明）。created 组装 `formData`（:661）不含该键，:692 只写 `this.jiaTingZhuZhi`；df-ui `form/src/form-item.vue` 的 `getRules` 经 `prop` 读到 `undefined`，必填规则恒报“请填写现住址”。必填由 DB 表单配置按 prop 名匹配，镇平把省市区与详址拆成两个必填项、提示各自独立。
- **正确修法（已交付实现）**：只加**一个** `watch`——`jiaTingZhuZhi: { immediate: true, handler(val) { this.$set(this.formData, 'jiaTingZhuZhi', Array.isArray(val) && val.length ? val.join('/') : '') } }`，让控件值与校验 model 同源。`immediate` 覆盖 created 回填与切病人重建，handler 覆盖选择/清空，不必再在 created、`@change` 分散写；**不 deep**（面板逐级变化无新信息）。写入用 `join('/')` 字符串而非原数组，是为绕开 async-validator 对数组 required 的 type/trigger 歧义：非空串必过、空串仍拦，语义确定。不要关必填、不要过滤错误文案。`formData` 只服务 UI+校验，保存 DTO 仍走 `dtoZjMenZhenBrXx` 的 `xianZhuZhiDm_Sheng/Shi/Xian`、`xianZhuZhi`、`xianZhuZhiXxDz`，别把 formData 专有字段塞进 DTO。
- **DB 配置快照不是阻塞**：现场拿不到 `通用表单配置` 的必填 prop 快照时，不要以此停在 needs_clarification。本修法让 prop 与 model 同源，对任一必填配置都成立；验收只需两向——已填（含仅选到省）能过、清空仍提示，不猜配置值、不猜 `type`。
- **回归与交付边界**：纯 node 回归 `tests/menZhenShouYe/jiaTingZhuZhiSync.test.js`（9 场景：已填/仅省/清空/undefined/null/非数组/字符串语义双向/immediate/非deep），交付 `feature-DFHIS-32846`（基线 `RC_2.16.1_250514`）。本机无依赖、私服受限，未做浏览器 UI 主路径与构建；村医副本未同批改，测试环境需复验。
- **同源副本**：村医 `df-web-cunyigzz` 结构相同、prop 名同样模板写死，修复需同步另提。
- **邻接存量缺陷**：`townStreetChange`（:737-748）直接 `this.townStreetList.find(...).daiMaMc`；`df-select` 可清空，清空会传 `''`（df-ui `select/src/select.vue` 清空实现发空串），`find` 返回 undefined → TypeError；且拼完整地址时用旧 `pathText`。改该字段要处理无匹配，并同步清 `xianZhuZhiMc_Jd`/`xianZhuZhiDm_Jd` 与地址串。
- **校验探针的坑**：用 node 复现 df-ui 必填规则时不能拿字符串当配置键。`form-item.vue` 的配置在 `data()` 里是 `Symbol('configItemKey')`；用字符串键会被 `Object.keys` 过滤掉规则，得出“必填不生效”的假结论（本轮先错后纠正）。可行做法：正则抽出 `form-item.vue` 的 `getRules()` 源码 + `getPropByPath`，以 `Symbol('configItemKey')` 构造 ctx 交给 `async-validator`。探针只证明机制（`undefined`/`[]` 报错、非空数组通过），不等于现场 DB 配置，也不能替代页面验收。

## 门诊日志回车查询与 df-search-bar Enter 链路（DFHIS-32970，2026-11-01 已落地）

新疆佳音医院「门诊日志查询界面可以直接按回车查询」。真身 `src/pages/menZhenRz/menZhenRz.vue`（路由 `/menZhenRz`，菜单「门诊日志(全院)」）。交付 `hotfix-DFHIS-32970`（基线 origin/RC_2.16.1_250514 @ 63c7fb34b，提交 5de80e974，已交接）。

- **根因（df-bui 共享组件机制，各工作站查询页通用）**：`df-search-bar` 不是原生 `<form>`，只是 div 布局 + `submitForm()` 方法（内部校验后 `$emit('submit')`）。页面 `:show-submit-button="false"` 时唯一提交入口是页面自己「查询」df-button 的 click，**整条链路没有任何 Enter 绑定**——输入框回车既无 native form submit（没有 form 元素）也无 keyup 监听。别去查后端或权限，先确认这一层。
- **正确做法（仓内标准模式）**：在目标 df-input 上加 `@keyup.enter.native="$refs.searchbar.submitForm()"`，与查询按钮走同一入口（含校验/守卫），行为一致性最好；df-input 是 Element UI input 的拷贝，根元素 div.el-input，`.native` 修饰符收冒泡 keyup 有效。仓内先例 `bingRenCx/index.vue:8`（直接 `@keyup.enter.native="handleSearch"`，绕过 searchbar 校验）。本次绑定三个文本框：门诊卡号/病人姓名/身份证号。
- **边界口径**：只绑需求点名的文本框；联系电话、日期控件不绑（「回车不误触发」本身是验收项；联系电话是否纳入由提出人确认，同构补一行即可）。查询守卫（如未选科室弹提示）与按钮同链路，回车同样受限，不是缺陷。
- **回归锚点**：`tests/DFHIS-32970/menZhenRzEnterQuery.test.js`（7 用例，纯 node）。E2E 断言用 `winbff-linchuangmz/bingRenXinXi/getMenZhenRz` 请求计数而非 UI 文案；键盘/焦点 harness 坑（初始标签页不收 CDP 键盘须 newPage、壳吃 click 焦点、菜单按钮非叶子节点）见 `dfhis-e2e-reuse` `scripts/DFHIS-32970/e2e-verify.cjs` 与记忆 `yunxiao-e2e-151-shell-keyboard-traps`。
- 其他工作站同款「按回车查询」需求照此模式：先 grep 本仓 `keyup.enter` 找先例保持风格，再核对目标页 searchbar ref 名。

## 留观科室与就诊科室覆盖链路（DFHIS-31504；留观申请单口径，2026-11-12 穿透）

改「留观科室与入留观时不同/就诊科室被改写」类需求先按此链路定位，别全仓重新穿透：

- **就诊科室（jiuzhenks/jiuzhenksmc）唯一覆盖点在前端**：`src/assets/mixins/mengZhenCommonHelper.js` StepOfZuZhuangBl 的 `jiuZhenZt==='0'` 分支（DFHIS-31504 注释锚点；RC_2.16.1 线约 4007-4013，SP19 线 3677-3683，行号随线漂移，按注释定位），把 `dtoZjJiuZhenXx.jiuZhenKsId/jiuZhenKsMc` 覆盖为当前登录科室 `currentKeShi`。完成接诊/保留中/检查中/诊间支付等保存流程全部经此块（menZhenjiuZhenHelper.js、menZhenInit.js、menZhenBl/index.vue 各入口），仅此一处生效。
- **后端无第二覆盖点**：`df-mic-lc-menzhen`（mic-lc-menzhenjz）`ZjJiuZhenXxDslRepositoryImpl.updateJiuZhenXx` 忠实落库前端传值；第三方完成接诊 `ApplicationServiceImpl.wanChengJz` 不改科室。排查「科室被改」先看前端组装，别先怀疑后端 SQL。后端仓 grep 注意 `jiuzhenksmc` 大小写并用 `-i`。
- **入观科室写入路径（护士侧，现状已满足「自动挂号写入入观科室」）**：`df-web-pishisy` 留观/预住院 `ChuangWeiPai/dialog/guaHaoCl.vue` 无就诊信息时挂号科室默认=入观科室（ruYuanKsId，即 `lg_liuguansqd.ruyuanksid`），经门诊医生站 /YuJianFzJs 挂号处理；`JiuZhenXxListener` 把挂号科室写进就诊科室。随后医生跨科首次接诊被 31504 覆盖——这就是「留观科室与入留观时不同」的根因，根因修在覆盖点不在挂号链。
- **表与参数口径**：留观状态 `zj_jiuzhenxx.liuguanzt`（0 未留观/1 在观/2 出观，枚举 LiuGuanZtEnum）；留观申请单 `lg_liuguansqd.ruyuanksid/ruyuanksmc/jiuzhenid/shenqingzt`。开单科室弹窗由参数【门诊病历_开启开单科室选择功能】控制（'1'=仅留观 LIUGUANZT∈[0,1,2] 且科室不同才弹，'2'=全部），`checkKaiDanKeShi`/`handleKaiDanKeShiSubmit` 所选 `currentKaiDanKeShi` 原本只影响医嘱 kaiDanKsId、**不影响就诊科室**。gy_canshu 种子：uk=yingyongid+canshuid+tenantid（门诊医生站 yingyongid='00'，zhujianid 主键 varchar）；前端 `canShuList['参数名']` 未发布/未获取到=undefined，参数默认语义必须按 undefined 落到现状分支设计（如 `=== '0'` 判断使未发布=旧行为）。
- **跨 mixin 状态传递**：menZhenBl/index.vue 同一实例挂 menZhenInit + mengZhenCommonHelper，实例字段（如显式选择标记）经 this 共享；单独消费 mengZhenCommonHelper 的页面没有 menZhenInit 的 data 字段时取 undefined——新分支要按 undefined 安全（不触发变更）设计。
- **接手边界（2026-11-12）**：参数【门诊病历_首次接诊是否同步就诊科室】的 worktree 改动（menZhenInit.js 重置/上下文/提交标记三处 + mengZhenCommonHelper.js 覆盖块参数化，分支 feature-DFHIS-33153，基线 RC_2.16.1_250514）已落盘但会话止于 compact——单测、gy_canshu 种子 SQL、commit/push、云效回写均未见记录，接手先核 worktree git 状态与云效在途状态；完整方案与验收矩阵见该需求归档 PRD_AND_CODE_ANALYSIS.md，勿把本节链路事实当成「已交付」。



入口：病历区「导入」→ `menZhenBl/components/daoRuYiZhuDialog.vue`（薄壳）→ `daoRuYzLiShiPanel.vue`（主面板，34K）。左侧就诊记录：后端 `getBingRenJyJlByBingRenId` 硬编码 `jiuZhenZt=[1,2,3]`，0 态（未看诊）不会返回；前端按当前就诊合成「本次就诊」行插入首位，按 `jiuZhenId` String 判等去重，使 0/1/2 都可点选。不改共享 BFF。

- **未保存医嘱取数=组件内存快照**，三个入口覆盖保存 DTO 的四组字段：西成药+草药走 `curChuangRef.getDataSource()`（cmpChufang / cmpChuFangNew 按 `chuFangKlMs=1/2` 二选一；`dtoMzXiChengCf`=chuFangList 过滤 `chuFangLx!==3`，`dtoMzCaoYaoCf`=过滤 `===3`）；检查治疗走 `curJianChaCzRef.getDataSource()`（async，await）；院外处方走 `getYuanWaiCfDataSource`（仅 cmpChuFangNew，param=2）。
- **getDataSource 有保存副作用**（写 `dtoState`/`xiuGaiRen`/`xiuGaiSj` 到页面 tableData），只读取数必须**先 cloneDeep 再映射**，不得拿返回值直接改。`dtoStateEnum`：New=0、Delete=2——过滤已删行判 `Delete=2`，勿误伤新增行。
- **降级口径可自行推证，不必请示产品**：快照不可用（组件未挂载）时不可能存在未保存行（未保存行只存在于已挂载组件内），"降级丢未保存行"是伪矛盾；纯技术缺口用代码推证闭合后重跑讨论即可。
- **右侧按组选源，不做整弹窗回退**：本次就诊的检查治疗/西成药/草药取界面数据源（含未保存行）；院外只在内存有行时采用，空列表必须置 `null` 回退查库（页签未挂载与确实为空无法区分，按权威空值会隐藏已保存院外处方）；组件缺失该组同样回退查库。快照读取异常→中止导入并提示，不部分导入。该条由测试复核发现后修正（DFHIS-32880，2026-10-27）。
- 纯函数 `menZhenBl/utils/daoRuYzData.js`（`isDeletedRow`、`mergeCurrentJiuZhenRow` String 判等去重、按组 `??` 选源），回归 `tests/menZhenBl/daoRuYzData.test.js`（纯 node）；`tests/menZhenBl/yuanWaiCf.test.js` 锚点断言院外行 `yuanWaiBz: 1`。
- **运行态入口门禁（2026-10-30 实证）**：病历区右键菜单是 `.re-ctx-menu.visible`，菜单项 `.re-ctx-item` 带 `disabled` 时【导入医嘱/导入检验/导入检查】全部点不开。置灰根因是 `cmpBingLi.vue` 的 `bingLiLock`（约 350-380 行）：`isReadOnly = jiuZhenXx.jiuZhenZt !== 0`，仅当 `getListByYeWuId` 返回的业务锁首条 `caoZuoRen === JSON.parse(sessionStorage.userInfo).yongHuId` 才解除；`curGuiDangBz=10/20` 的归档遮罩（见 DFHIS-32408 节）还会单独拦截右键。`jiuZhenZt` 口径 `0未看诊/1保留中/2检查中/3完成/-1退诊`（`src/assets/utils/jiuZhenZtEnum.js`）。业务锁加锁/解锁与残留锁清理口径见 `dfhis-yewusuo-cleanup`。
- **E2E 可控病人选择**：验导入医嘱弹窗优先用 **0 态（未就诊）** 病人，双击打开时按代码 `bingLiLock` 会置 `isReadOnly=false`（仍可能受 `writePermissionDisabled` 等其他门控），先别点接诊；已接诊病人只有在业务锁属于当前登录账号时才可编辑。151 实测可用测试病人常已接诊/归档，换科室、刷新列表、换病人都可能找不到可控 0 态病人，只能记录运行态未验证并转测（云效写明边界），不要只凭“右键菜单能弹出”判定通过。

## 医保事前分析手术医师代码/姓名映射（2026-11-04）

- 症状：术前分析报文 `shuZheYsDm` 出现医生姓名、`shuZheYsXm` 反而带 ID，医保端按姓名查医师代码失败。链路为 `mengZhenCommonHelper.js` 的 `StepOfYiBaoMingXiShFx` → `getListByJiuZhenId` → `shouShuCzXxList`。
- 正确映射：源记录 `shouSHuYsId`（注意 H 大写）→ `shuZheYsDm`，`shouShuYsXm` → `shuZheYsXm`；`maZuiYsId` → `maZuiYsDm`，`maZuiYsXm` → `maZuiYsXm`。源 VO `VO_SM_ShouShuXx` 可核对 `shouSHuYsId` 字段，不能只按变量拼写猜测。
- SP19、SP20、15.3、16.1 曾共用同一反转代码；本次四线已同步修正并推送：SP19 `9979fd71f`、SP20 `5d7ac2c86`、15.3 `91846c004`、16.1 `852497a10`。回归锚点 `tests/unit/menZhenBl/yiBaoShouShuDoctorMapping.spec.js`，覆盖术者、麻醉医师和空值不交叉补值。四线定向用例与生产构建已通过；SP20/15.3/16.1 按各自锁文件安装验证，SP19 因 `df-utils@0.8.47` 私服 404 使用兼容依赖构建，需待包恢复后按锁文件复验。医院真实医保接口未验证。
- 排查同类问题时同时核对麻醉医师两字段，避免只修截图中的术者字段而留下同块反转。

## 门诊病历未接诊写权限链（DFHIS-33077，2026-11-06 已交付）

新疆佳音「不接诊也能删改病历内容」。门诊病历统一写权限链：`src/utils/menZhenPatientRecordWritePermission.js` → `menZhenBl/index.vue` computed `mzPatientRecordWritePermission`（:1412，把 `btnData.jiezhen` 作第三参传入）→ `cmpBingLi.vue` prop `writePermissionDisabled`（:170）拼进 `:is-read-only="isReadOnly || writePermissionDisabled"`（:107）喂给 bingLiCom，底部完成/检查中/保留中/诊间支付按钮（:464/:476/:485）和 `btnSave` 保存前拦截（:3189 warning 后 return）共用同一结果。

- **缺陷模式**：写权限函数原本只有归档/接诊有效期/病历书写有效期三档，没有「未接诊」分支；`cmpBingLi.vue:363` 的兜底 `isReadOnly = 业务锁.jiuZhenZt !== 0` 把 0（未看诊）当可写，于是预览横幅虽写「病历预览模式，请点击接诊按钮进行编辑！」，编辑器与保存入口却全开。同类「未接诊/预览态仍可改 X」先查统一写权限结果有没有吃接诊状态，别只给编辑器加只读或只禁某个按钮。
- **修法（勿回退）**：`getMzPatientRecordWritePermission(…, canShuList, isJieZhen = true)` 增加 `isJieZhen !== true → {disabled:true, reason:'notReceived', message:'病历预览模式，请点击接诊按钮进行编辑！'}` 前置分支；默认 true 保住旧调用方（门诊首页等）兼容——改这条函数签名后必须回查全部调用点是否补传。
- **后端兜底已存在**：`df-mic-lc-menzhen` 的 `JiuZhenBingLiServiceImpl.saveJiuZhenBl` 写前调 `MenZhenPatientRecordWritePermissionSupport.checkByJiuZhenId`；本需求未新增后端契约/参数/数据库。
- **回归锚点**：`tests/unit/menZhenBl/menZhenPatientRecordWritePermission.spec.js` 3 例（未接诊只读不受书写权限参数影响 / 接诊后参数关=0 可写 / 接诊后病历书写有效期仍拦）。交付 `feature-DFHIS-33077`（基线 RC_2.16.1_250514，commit b0580714）。runtime_ui 已验证（2026-11-09，152 真实页面 + 本地固定壳，见下）。
- **切换残留缺陷（2026-11-09 受控复现 3/3，二次修复 commit 6214df9eb 已推送）**：keep-alive 页签「先开已接诊患者再切未接诊患者」时，页面级接诊标记 `btnData.jiezhen` 残留上一患者的 true——新页签实例初始化存在竞态，读到的还是全局 store 上一患者的就诊状态，走接诊分支 `btnUseEnable(false)` 置 true 后不再重算，第三参 isJieZhen 失真 → 未接诊患者守卫全开、编辑器可写（间歇性、时序相关）。修法：computed 以**当前就诊记录**收敛有效接诊态——就诊状态 `jiuZhenZt` ≠0 或接诊时间 `jieZhenSj` 非空才算已接诊（就诊状态=0+有接诊时间=虚拟状态4「已接诊未完成」仍算已接诊），守卫、预览横幅、接诊按钮、`:is-cha-kan` 查看模式统一改用该收敛值；只 gate 守卫不动 UI 会变成「按钮全禁但无横幅、接诊按钮消失」的医生卡死态，必须同源收敛。
- **自洽单测假通过教训（本次返工根因）**：第一版修复在 util 里写 `visit.zt`，但 visit 对象的真实字段是 `jiuZhenZt`（就诊状态），`Number(undefined)=NaN` 使守卫函数走 fallback 返回 true、修复完全无效；而单测用例同样构造 `{zt:0}`——util 与测试共享同一错误字段名会双向自洽、全绿假通过。字段级修复必须先从真实页面/接口报文确认字段名再写 util 与测试，且必须真实页面复验，Jest 全绿≠修复生效。脱敏环境看不到真实标识符时，用 Node 读磁盘上自己的探针脚本（内含真实名）打印 char codes 解码。
- **守卫切换复现配方（写权限守卫类验收必做）**：单患者静态验证通过≠守卫修复完成。同会话先开已接诊患者再切未接诊患者（顶部页签卡纯切换，不写任何接诊数据），重复 3 次，每次断言：激活实例 `editor.readOnly`、route 拦截计数下程序化点 `btnSave` 后保存接口调用数（应 0）、guardDisabled 与 reason。切换后回归 spec 扩至 7/7。

## 门诊处方打印慢与重复打印：入口单飞 + joinQueue 队列参数（DFHIS-33088，2026-11-07 代码交付）

宁远人医反馈「门诊打印半天没反应，等一下再点又打两份」。打印弹窗 `cmpYiZhuDyDilog.vue`（入口链见 DFHIS-32664 节）排查口径：

- **双根因**：①统一打印入口 `daYinShuJu` 无单飞守卫，且「西」分支只用 `setTimeout(500)` 复位 `loadingPirnt`——处方打印客户端耗时常超 500ms，按钮复位后即可再点，第二遍整单重打（重复打印）；②西成药 `printXiChengCf`、草药 `printCaoYaoCf` 调共享打印桥时未传 `joinQueue`，走同步直打路径逐张阻塞等回执，是"打印慢"主观感受的来源。别先怀疑后端或现场打印机。
- **正确做法（勿回退）**：入口在 `loadingPirnt` 已开启时直接 `return`（single-flight，防并发二次提交）；两条处方打印调用透传现有 `joinQueue: '加入打印队列'` 入队。共享桥 `df-web-yewugymk` 的 `webView.js` `getChormeFuncParams` 本就支持 `joinQueue`（默认 `''` 不入队），同仓兄弟批量打印入口已有同值用法——前端只透传，不改共享仓/后端/打印模板。
- **验证与边界**：新增 single-flight 用例 4/4，既有门诊打印/处方用例与草药打印预览用例全过，Jest 29/29，Node 18 构建通过；需求隔离 worktree 用 symlink 复用主仓依赖跑定向回归，不装依赖、不改 package/锁文件。`feature-DFHIS-33088` commit `91e119b738212cc2796890d8174fcfa40897c9a3`。真实打印机、壳回执与现场耗时未验证，云效按「代码交付待开发测试」口径回写、状态保持待开发——同类打印链路交付不得写成现场已验收。

## 收费医嘱数量被打印剂量兜底成 1：daYinJl `|| 1` 四入口与发布线核查（DFHIS-33076，2026-11-06）

场景：宁远人医「门诊医生站医嘱中的数量与实际的收费数量不一致」（医嘱数量 15、展开后费用明细数量 1，救护车转运费里程类项目）。真实根因与 DFHIS-33059（0.5 变 1）是同一缺陷模式，不是口径问题。

- **缺陷模式（勿再新增同写法）**：4 个收费费用行初始化入口用 `(dtoYiZhu.daYinJl)?.toDecimalScalePlaces(...) || 1` 回填数量与可退数量——打印剂量 daYinJl 为空（如按里程计费项目）时 `||` 兜底成 1 覆盖业务数量，合法 0 同样被吞。四入口：`src/assets/mixins/mengZhenCommonHelper.js`（约 5741 行，scale(2,4)）、`menZhenBl/components/BLListDrawer/BllistDrawerMixins/model.js`（约 1653 行）、`menZhenBl/mixins/menZhenjiuZhenHelper.js`（约 3501 行）、`mzBingRenLb/mixins/model.js`（约 1580 行）。后端 df-mic-lc-menzhen `processYiZhuFyNew` 仅透传保存，不改数量。
- **正确做法**：数量回填统一走 `menZhenBl/utils/yiZhuQuantity.js` 的 `resolveYiZhuQuantity(yiZhu, fallback=1)`（业务数量字段 → daYinJl → fallback 1；只有 null/undefined/'' 算缺失），回填表达式用 `??` 不用 `||`。修复先例 DFHIS-33059 commit `b0744ca4c`（含 `tests/unit/menZhenBl/yiZhuQuantity.spec.js`）；本次 `feature-DFHIS-33076` commit `49cd5479` 复用同四入口修复并补 15/空打印剂量回归（定向 Jest 6/6）。
- **首轮误判教训（用户打回）**：初判「需求口径不清 needs_clarification」被用户打回（「连续提了好几个问题了」并贴同模式 bug 链接）。遇到「医嘱数量与收费数量不一致」类需求，先全局搜 `daYinJl` + `|| 1` 写法、查同类历史缺陷及其修复提交，再决定是否停在口径澄清。
- **发布线覆盖核查**：`b0744ca4c` 只在 `feature-DFHIS-33059`，`git merge-base --is-ancestor b0744ca4c RC_2.16.1_250514` 不成立——修复没进发布线，同类问题换家医院继续提单。再遇「已修过的 bug 又来一单」，先 `git branch -a --contains <修复提交>` / `merge-base --is-ancestor` 核对修复是否在目标发布线，别当新缺陷从头排查。
- **本地 dev server 灰度挂载入口模式（2026-11-08 补验）**：挂 151 门户灰度时 dev server 要带 `--mode test` 起（`.env.test` 的 `VUE_APP_ISNEW=true` → publicPath `/apps/04/`），qiankun 入口用 `http://localhost:<port>/apps/04/`。裸根 `/` 返回的是未注入脚本的模板 HTML，qiankun 报 `You need to export lifecycle functions in df-web-menzhenysz entry`——该报错是误导：`src/main.js` 的 bootstrap/mount/unmount 一直有导出，问题在 publicPath/入口路径。挂之前先 `curl http://127.0.0.1:<port>/apps/04/` 确认返回含 `/apps/04/js/app.*.js` 的编译 HTML。vue.config.js 默认端口 8022 被其他需求占用时顺延（本次 8023），不杀他人进程。本次运行态验证到「真实页面挂载 + 科室/患者列表」边界：151 无「测试门诊科室」，皮肤科/康复科门诊也无名称含「测试」的患者，真实收费与收费查询回读仍未验证，状态保持待开发、阻塞（命名测试患者/数量 15 或 0.5 且打印剂量为空的医嘱/退费清理方案）已写入云效评论 24130775。

## 关联技能

- `dfhis-external-prescription-pagination`：传统/电子外配处方分页、读卡/自动查询明细、流转与 PDF 预览边界（DFHIS-32375）。
- `dfhis-frontend-unit-test-guide`：本仓双测试约定（jest spec + 纯 node babel/vm test）。
- `dfhis-frontend-async-loading`：全屏 loading/异步弹窗互相覆盖类问题。
- `yunxiao-requirement-archiver`：UI 真实归属需 import/挂载证据的通用规则。
- `dfhis-outpatient-tuizhen`：退诊接口、收费拦截、数据来源 24 和未收费医嘱参数门禁。
- `dfhis-chengzu-yizhu-shoufei-zt`：检查治疗成组（合并申请单）退费后 `shouFeiBz1` 显示已收/已退口径，含 cmpJianChaCz 成组回填死代码陷阱。
- `dfhis-yizhu-kaili`：卫材/药品开立单价与物品核销一致（动态方案 `DANJIA` 库存价覆盖属性接口字典价，门诊 `lingShouJia` 通道，DFHIS-32856）。
- `dfhis-zhenjian-payment-shake`：诊间支付弹窗晃动。费用明细百分比高度和血压红字是两处，只发门诊医生站停不住明细表。
- `dfhis-menzhen-jiuzhen-zifei-switch`：就诊级自费切换（DFHIS-33002/DFHIS-33002）链路口径与拍板问题——zifeibz 休眠字段、updateJiuZhenXx 不可复用、收费只读费用行标志、10367 字典宽于 QiangZhiBzEnum。
- `dfhis-dumajing-tongyishu`：门诊毒麻精外带知情同意书自动弹出链路（DFHIS-33043），含参数格式、duLiFl 命中、autoOpenMoBanDm 复用、关闭协调器 blocker 释放和普通保存不触发的范围坑。


## 兆芯弱 CPU：缓存生命周期与 DTO 快照膨胀（2026-09-26 实证）

来源：DFHIS-32624 既有优化后真机排障；用户授权后已将精确提交正常推送并部署152；最终RC main `69a459f1`、menzhen `2c2d32f6`（含后续分块与编辑器加载器）。Jenkins门户#663、门诊#1229及Kubernetes就绪副本/真实脚本均核对。 完整取证与验收边界见 `<local-workspace>/his-architecture-perf-20260926/REPORT.md`。

- 嵌套 keep-alive 的缓存身份必须同时区分患者和页面。`bingRen.vue` 内层 `router-view :key="currentBingRenKey"` 会让同患者的病历/报告复用错误实例，出现实例仍工作但根 DOM 已脱离文档；恢复页面 fullPath 后，跨页与跨患者缓存回归通过。不得只检查 Vue 实例存在或加载遮罩消失。
- Vue keep-alive 已把非激活页 DOM 从文档移走，再于 `deactivated` 设置内部 `gridsMounted=false` 会销毁编辑器、下次全部重新创建并绑定 DTO；其性能和未保存编辑状态成本不能用 DOM 数下降掩盖。保留缓存实例，真实关闭交给正常销毁；已有弹窗主动拆过网格的情况仍走完整重绑兜底。停止外部 bridge/异步上下文的原生命周期清理必须保留。
- 子组件 activated 早于父组件 activated 回调；父组件自己维护的 `activated` 布尔值可能仍是 false。父级是否缓存失活应使用 Vue 的 `_inactive` 生命周期事实；跨患者切换必须回归，不能只测同一患者页签。
- `entity.originalValues={...entity}` 会把上一代 originalValues 再复制进去；处方→医嘱→处方展示引用可将其放大为巨型对象图。建立独立快照边界，递归排除 **快照内部的 originalValues 元数据**，保留所有业务值、数组顺序、日期以及编辑前基线；不得直接清空实体 originalValues 或删业务行。只读/编辑 DTO 与变更追踪快照不能混为同一对象。
- DevExtreme Vue 22.2.3 的配置子组件 mounted/beforeDestroy 会逐列加入相同集合路径，`$_applyConfigurationChanges` 再逐条全量 option。实机40列表变化曾产生38次 columns 提交、约534ms。共享适配层只合并连续同路径集合通知，保留非集合 reset、不同路径顺序及失败重试语义；不修改全局原型或不分版本盲补丁。
- 验收必须同时记录数据指纹/行数、真实 DOM 可见连接状态、相同操作轮次与点击到数据可见耗时。2026-09-26 修复在兆芯上同患者五次病历/报告切换中位约4.38s→0.34s，初始为源码等价脚本覆盖试验；同日正式部署后已复测指定路径。真实鼠标点击约0.36秒且长任务可达约300ms，不能把程序触发的≤60ms长任务结论套到真实操作；全站冷启动2倍仍未达标。错误缓存键导致的空白快速返回一律算失败；先把对照双方修到正确页面再比较性能。

- 公共资源加载器须区分“已加载”和“正在加载”：并发消费者在全局符号尚不存在时会重复下载/执行大型编辑器。按完整版本URL+资源类型合并**当前微应用实例内的在途Promise**；失败、超时、卸载释放记录以允许重试。不跨qiankun沙箱去重，不永久缓存已成功执行而导致下一沙箱缺全局对象。
- webpack不能无阈值按每个npm包拆首屏：152门户原130个构建入口脚本（128依赖+runtime+app），105个依赖请求不足10KB；初始依赖按框架/网格/公司组件/其他分组后为6个入口脚本，异步路由仍保留。请求数下降不等于整页同比提速，须测实际脚本与冷缓存会话恢复。
- Jenkins SUCCESS和deployment镜像已更新不等于请求已命中新版本：滚动更新期旧pod仍可提供旧HTML。验收等待新副本ready、旧副本退出，再核对HTML/Network app哈希；测试文件名不能代替版本证据。

- **同日完整页面验收纠正**：此前0.287～0.36秒样本后来确认编辑器为空白，只能作为表格/页签指标。公共qiankun原生编辑器规则修复（main RC90e44257）后，须同时断言editor实例、正文长度、可见编辑器DOM与处方/处置表格行。新受控试验两组编辑器均正常，仅比较失活销毁网格与正式保留缓存，真实鼠标+250ms就绪轮询五次中位4.414s→0.660s（约6.7倍）；严格冷缓存恢复14.60秒，未达全站启动2倍。详见dfhis-richedit-qiankun-sandbox及本轮architecture报告。

## 反复开/切/关病人整页假死：失活壳幽灵实例（2026-09-28 修复）

症状：打开病人、切换病人、关闭病人、切门诊病人列表，多轮后整个门户假死点不动。根因是 32624 两个提交叠加的回归：`d3a52443a` 把 `bingRen.vue` 内层 `v-if="activated"` 改 `v-show`（保渲染器），`8ba9136d0` 又把 key 从常量 `currentBingRenKey` 恢复为 `$route.fullPath`（修同患者病历/报告串实例）。**v-show + fullPath key 同时具备幽灵挂载条件**：Vue 2 失活组件的 render watcher 不停，失活患者壳仍响应 `$route` 变化重渲染，内层 router-view 按当前路由把**其他病人**的 MenZhenBl（含完整 RichEdit 编辑器、globalEvent/$bus 监听、Electron 上下文广播）挂进本壳 keep-alive 缓存，只有外壳销毁才释放。每开/切一个病人每个存活壳 +1 幽灵，几十轮后单次切换触发几十个僵尸实例重渲染+事件风暴 → 线性变卡直至假死。menZhenBl/index.vue:4484「mounted under inactive BingRen shell, strip Dx immediately」注释就是此前观察到幽灵的痕迹。

修复口径（RC_2.16.1_250514，已落地，勿回退）：

- **路由键冻结**：内层 router-view 绑 `:key="currentPatientRouteKey"`（不再是 `$route.fullPath`，也不再是常量 patientKey——两者分别有幽灵/串实例两种已知故障）。`$route` watcher 只在 `route.params.bingRenKey === this.currentBingRenKey` 时更新 key，离开到列表或其他患者时保留旧 key，失活壳重渲染退化为无操作。注意：该修复 2026-09-28 由两条线独立落地（远端 224e378f4 的 currentPatientRouteKey 方案与本地 innerRouteKey 方案），rebase 时以远端 currentPatientRouteKey 为准，勿再引入第二种实现。缓存 key 匹配用 `src/components/base/bingRenKeepAliveKey.js` 的 keyBelongsToPatient，回归测试 `tests/base/bingRenKeepAliveKey.test.js`（含"禁止回退 :key=$route.fullPath"源码锚点）。
- **App.handleRemoveCache 必须空值守卫**：`keepAliveInstance` 仅 mounted 重试 10×500ms 一次，失败永不重试；无守卫解构会向 $bus 调用方抛 TypeError → bingRen.routeColse 的 callback/next 不执行 → 主应用关闭链卡死 + 整个病人子树永久泄漏。修复后按需重新获取、拿不到静默返回（外壳 $destroy 会级联销毁内层 keep-alive 全部缓存，App 层才是真正的释放点）。
- **bingRen.handleRemoveCache 不得再 `this.keepAliveInstance = null`**（置空后永不重新获取，后续清理全失效）；缓存 key 匹配用 keyBelongsToPatient 路径段精确匹配，禁止 `new RegExp(key)` 子串匹配（mz_123 误匹配 mz_1234，关一个病人误毁另一个的缓存）。
- **df-web-main tab.js switchPatientTab**：Promise.race 的 1 秒超时定时器不会被取消，正常回调后仍用切换前捕获的陈旧 activeTabIndex 再 REPLACE_TAB+router.push 一次（快速连点写脏 tabsList）。成功/超时必须 settled 单次结算守卫。回归锚点 `df-web-main/tests/switchPatientTabSettleGuard.test.cjs`。
- **mzBingRenLb dxTableMethods.activated** setInterval 前必须 clearInterval：created 的异步初始化可能已 set 过，竞态会泄漏一个杀不掉的轮询（后台持续打 getJiuZhenXx 抢占主线程）。
- **关闭路径禁止遗留 debugger**：df-web-main portal/header/tabs/index.vue handleClickClose 的 next 里曾有 `debugger`（2026-04 测试遗留），DevTools 打开时每次关页签断住，表现为"点不动"。
- 排障取证：复现时跑 `window.__DFHIS_KA_PROBE__()` 看各壳内层 keys 数是否随开/切病人单调增长（幽灵特征），`Object.keys(window.globalEvent.funsList)` 看 RouteClose+mz_* 残留计数。

### 第二轮：遮罩泄漏 + 初始化门控悬挂（2026-09-28 下午，e783d5e6e 已推送）

幽灵修复部署后仍假死，形态变为「病人头/子菜单正常、病历区空白、整页点不动」。两条根因都在 32624 同日提交的初始化链路改造里，验收时不能以"页面曾显示过病历"排除——首开成功、重试成功才触发：

- **全屏锁遮罩泄漏（"点不动"的直接原因）**：`loadingFun` 是 `$loading({lock:true})` 服务实例，挂 document.body，组件销毁也不移除。`initJiuZhenBl`（menZhenInit.js）开遮罩 A，finally 里按布尔 `_loadingClosedByJieZhenPath` 决定跳不跳过关闭；catch→`await refreshNow()` 重试路径里 refreshNow 自开遮罩 B，jieZhenPath（menZhenjiuZhenHelper.js）关 B 却把布尔置 true → 遮罩 A 永不关闭。每经历一次「首开失败→重试成功」永久 +1 层全屏锁遮罩，多轮后整页点不动。修复口径：**标志必须记录被关的遮罩实例而非布尔**，各方 finally 用 `closedFlag !== ownLoading` 判断；老代码靠模块级 debounce 返回 undefined 意外规避，改成 await refreshNow 后暴露。取证：假死时 `document.querySelectorAll('.df-loading-mask.myloding').length` >1 即坐实。
- **waitForInitialView 无限等待（病历区空白的直接原因）**：`src/utils/initialViewReady.js` 只等 `hook:mounted/updated/activated` + beforeDestroy，无超时；predicate 无条件要求 6 个 ref，其中 `curChuangRef` 只在 `chuFangKlMs===1/2` 渲染。任一 ref 不出现 → `initJiuZhenBl` 永不执行。当时的修复是加 30 秒超时，并把 `curChuangRef` 按开立模式条件化。这个条件不够：页面 `chuFangKlMs` 默认就是 2，`showChuFang`/`showChuZhi` 初始仍是 false，检查处置 ref 还被无条件要求。双击预览因此进不了 `initJiuZhenBl`，点接诊却直接走 `jieZhenPath`。完整口径见下面第五轮。
- **回归测试**：`tests/menZhenBl/jieZhenLoadingGuard.test.js`（纯 node：waitForInitialView 行为测试 4 项 + 源码锚点 3 项，锚定"标志必须是实例比较""curChuangRef 必须条件化""必须有超时"）。
- **教训**：同一需求多人同日并行改同一文件时，推送前必 `git pull --rebase` 并通读他人新提交与本次修复的相互作用（本例幽灵修复与初始化门控是同天两条线）；「异步初始化门控」类改造必须自带超时+用户可见失败，无限等待在医院弱网/弱机下必然变现为"假死"。

### 第五轮：延迟挂载的检查处置/处方挡住双击预览（2026-09-29）

症状和第一轮一样：双击已就诊病人停在病历预览，正文、模板「无数据」、合计 0.00，点接诊才出现。`64fb4a3f` 上 `refreshNow` 和编辑器延迟绑定都已经在，版本对了也仍然空白。

`initializeRecordView` 用 `waitForInitialView` 等齐 ref 才调用 `initJiuZhenBl`。检查处置、处方的 ref 在 `showChuZhi`/`showChuFang` 变成 true 之后才出现，而这两个标志要等 `initJiuZhenBl → jieZhenPath → triggerLazyLoad`。门控和挂载互相等待。点接诊走 `btnJieZhen(true)`，不经过这道门。

首屏只等病历、体征，以及 `gridsMounted && !deferGridsForChangYong` 时的诊断。检查处置只在 `showChuZhi` 时等，处方只在 `showChuFang && chuFangKlMs` 为 1 或 2 时等。回归 `tests/unit/menZhenBl/initialRecordLoad.spec.js`。

### 第三轮：keep-alive 墓碑（tombstone）复用已销毁实例（2026-09-28 傍晚，97c990586 已推送部署）

用户必现路径：「打开→关闭→回列表」两轮后第三次打开必卡死；另有「来回切病人已填内容丢失」「切回病人整页空白」。CDP 受控实验（/tmp/dfhis-freeze-repro/controlled3.mjs，直接向 keep-alive 实例要 cache/keys 账簿）证实机制：

- **墓碑诞生**：关闭病人时 App.handleRemoveCache「$destroy + delete cache + splice keys」本身正确，但同一 tick 内子应用因 vuex 状态同步（delTab→SET_KEEP_ALIVE_LIST 等）重渲染，keep-alive 在 cache miss 分支把**已销毁的 vnode 重新写回缓存**（Vue 2.6 keep-alive render 的 `cache[key]=vnode` 不检查 `_isDestroyed`）→ cache/keys 里留下 `destroyed:true` 墓碑，外层（BingRen 壳）和内层（MenZhenBl）都会发生。
- **墓碑引爆**：重开同一病人 cache HIT 命中墓碑 → 复用已销毁实例。**DOM 还在所以页面看着正常，但实例已死：所有交互无响应（假死）**；或伴随新建实例后页签/URL 状态错乱（URL 是病人页、页签栏是列表、病人页签消失）。病历内容"丢失"也是同一机制（墓碑复用/重挂载）。
- **修复口径（勿回退）**：`pruneDestroyedCacheEntries(keepAlive)`（`src/components/base/bingRenKeepAliveKey.js`）——清 cache/keys 中 `componentInstance._isDestroyed` 的条目；在**两个入口**调用：① App.vue `$router.beforeEach`（外层，导航前，含 keepAliveInstance 惰性重取，beforeDestroy 摘除守卫）；② bingRen.vue `$route` watcher 回壳分支（内层，更新 currentPatientRouteKey 前）。要点：**修点选在"复用前清理"而非"消灭竞态"**——先销毁后删缓存的窗口无法从业务侧消除，但墓碑只要在渲染前被清掉就无害。
- **实证对照**：修复前 C1 关→墓碑、C2 开→复用死实例、C3 开→URL/页签错乱卡死；修复后同一脚本三轮全干净（每轮关闭后 outerKeys 回到 `[/mzBingRenLb]`，第三轮打开为全新实例），funsN 全程 38↔43 对称。
- **排障利器**：`document.querySelector('#micro-app').__vue__.keepAliveInstance.{keys,cache}` 直接读外层 keep-alive 账簿；BingRen 壳 `inst.keepAliveInstance` 读内层。`__DFHIS_KA_PROBE__` 在 qiankun 沙箱下从顶层 window 拿不到，用 `.__vue__` 链更可靠。
- **关联**：住院医生站（df-web-zhuyuanysz）`tablist/bingRen.vue setTabOpen` 在门诊菜单切换时 index=-1 对 undefined 赋 isOpen（每轮 5 条 uncaught），已加空值守卫（zhuyuanysz 3323d1ca4）。

### 重开同患者后手动关闭抛 `Cannot read properties of undefined (reading 'on')`（2026-11-16，15.3 / SP20 / 16.1 三线同源）

必现：打开患者 → 完成医嘱自动关闭 → 重新打开同一患者 → 手动关闭报 `Uncaught (in promise) TypeError: Cannot read properties of undefined (reading 'on')`。栈为 `chunk-framework` → `_init` → `new a` → 组件 `$alert`，说明崩在**实例构造期**，不是 RouteClose 回调本身。也别先套上文 keep-alive 墓碑/假死链——那个表现为页面假死无响应；本例是构造期 TypeError，本次修复会话已显式排除墓碑为直接原因。

根因：`src/assets/js/clean.mixin.js` 的 `vueInternalProperties` 白名单漏了 Vue 2.7 的 `_scope`。`destroyed` 后 800ms 延迟清理把它删掉；迟到生命周期 `callHook → setCurrentInstance → vm._scope.on()` 抛错，随后新建的弹窗实例同样失败。自动关闭走 `closeMenZhenBlTab` → 门户 `RouteClose<patientKey>` → `bingRen.routeColse`；门户 `onDelTab` 当前是导航离开、不发 RouteClose，App 保留 BingRen 壳（`_inactive=true` 仍存活，同患者 keep-alive 实例被复用），所以"重开后再手动关闭"才暴露。

**发布面（别当成单线问题）**：2026-11-16 逐分支核对，`release_2.15.3_250515`、`release_2.15.3_SP20_261013`、`RC_2.16.1_250514` 三条的 `src/assets/js/clean.mixin.js` 是同一 blob `11a437b7`，均未保护 `_scope`；`main.js` 均全局 `Vue.mixin(cleanMixin)`、`yarn.lock` 均锁 Vue 2.7.16，关闭链 `bingRen.vue`/`App.vue`/`closeTabBlockerCoordinator.js` blob 也相同——三条都受影响，同一提交可干净 cherry-pick。也不是近期引入：`clean.mixin` 自 `c6c801593` 起就删 `_scope`，Vue 2.7.16 自 2024 年锁进 `yarn.lock`；DFHIS-32624 的 `64fb4a3f5` 只补了 `__v_skip`/`_watchers`，别把本次报错算成新回归。

**SP19 不能照抄同一提交**（同日实证）：`release_2.15.3_SP19_tag_260830` 同样受影响，但它的基线**不含** DFHIS-32624 的 `64fb4a3f5`，白名单里 `_scope` 和 `__v_skip` 都缺。pick 同一条修复后 `patientCloseLifecycle.spec.js` 会挂在 `expect(shell.__v_skip).toBe(true)`（spec:202），6 个 `_scope` 用例全过——这是基线缺前置项，不是修复无效。必须把 `_scope` 与 `__v_skip` 一起补进同一个 cherry-pick 提交并 amend，因此 **SP19 的 `clean.mixin.js` 与另外三条不同（多 `__v_skip`）**，别再按"四线 blob 应一致"去校验。归属口径见 `his-release-merge` §4「第三类归属」。

修法：`_scope` 加进白名单（`$destroy` 已 `stop()` scope，延迟清理照常释放业务数据），不要改成取消延迟清理或全局 markRaw。回归 `tests/unit/patientCloseLifecycle.spec.js`：首次关闭 / 自动关闭后同患者重开再关闭 / 取消保留页面与监听 / 其他患者不受影响 / `_scope` 迟到生命周期受控。机制与受控复现配方见 `dfhis-frontend-unit-test-guide`「Vue 2.7 销毁清理」节。

**交付状态（2026-11-16，勿重复合并）**：修复提交 `0cae70c8` 只含 `src/assets/js/clean.mixin.js`（+3 行：两行注释 + `'_scope'`）与 `tests/unit/patientCloseLifecycle.spec.js`，已同一提交 cherry-pick 推送到三条发布线：15.3 `823361308`、SP20 `9a732e96a`、16.1 `d3d7568cb`，各线定向 Jest 7/7、`git ls-remote` 回读与本地一致。再遇同现象先核目标线是否已含 `'_scope'`；`FIX_RESULT.md`/`MERGE_RESULT.md` 与 `.merge-evidence/` 只留在工作区，未提交。

同屏出现的 `ws://127.0.0.1:17790/ws` 连接失败是容器 WebSocket 噪声，与 `reading 'on'` 无因果，不要顺着它排查。

### 西成药两个页签且表格「无数据」（release_2.15.3 对照 RC_2.16.1，2026-09-29）

正常是一个「西成药」页签、表格一行空白（默认药房、总价 0）。`cmpXiChengCfNewTemp.bindYpXcyDataSource` 必须写 `cfData.duLiFl` / `cfData.chuFangId`。发布线若写成未定义的 `curCfData`，绑定在清空表格之后、补空行之前抛 ReferenceError；`cmpChuFangNew.bindChuFangDataSource` 的 catch 再 `addChuFangTab`，于是两个都叫「西成药」的页签，选中页停在 dx-table「无数据」。RC `7429ad9c8` 用的是 `cfData`，没有这个现象。回归锚点在 `tests/menZhenBl/emptyRowDedupe.test.js`。

### 第四轮：空处方打开出现两行空白行（2026-09-28 晚，7429ad9c8 已推送部署）

- 现象：打开空处方病人，西成药表格两行空白行（连续序列号 yiZhuId）。CDP options.methods 打点实证：`editableTabsValue` watcher（cmpChuFangNew.vue:2207，xcy 分支无 in-flight 守卫）与 `bindChuFangDataSource` catch 路径（:1200 的 $nextTick handleTabsClick）**同 tick 各触发一次 handleTabsClick→bindYpXcyDataSource**；空数据分支的 `addTableDataRow` 内部要等序列号接口（异步推 row），两个并发调用各推一行。bind 开头的 `tableData.splice(0)` 防不住——行是在两个 bind 同步阶段之后才推入的。
- 修复口径：空数据分支用 `runOnceInFlight(this, '_addEmptyRowInFlight', () => this.addTableDataRow())`（`src/pages/menZhenBl/utils/emptyRowDedupe.js`，实例级在途 Promise 去重，结算后释放）。测试 `tests/menZhenBl/emptyRowDedupe.test.js`（行为 3 项 + 源码锚点）。
- **调试教训**：Vue 2 组件 methods 在 initMethods 时 **bind 到实例自有属性**，包 `Object.getPrototypeOf(inst)` 拦截不到——CDP 打点必须包 `inst.constructor.options.methods.xxx`。
- 152 验证：修复前 mz_159281 tdLen=2（连续 yzId），修复后 mz_159280 tdLen=1。
- 另注：F5 会话恢复（vuex-persistedstate 还原页签）后若手动改 URL 到列表，会造成 activeCaiDan=病人页签但路由在列表的错位状态，此时双击行打开会报「服务端错误」（业务级，BFF 返回）——属测试环境污染+业务锁残留，非本轮引入，复现前先关干净页签。

## 草药嘱托下拉宽度与已知缺陷（DFHIS-32503）

- cmpCaoYaoCf.vue 草药嘱托下拉：df-autocomplete 弹层宽度被 df-ui 内联固定宽度钉死 → 挂独立 popper-class（cy-zhutuo-suggestion）+ 页面级非 scoped 样式 `width:auto!important;min-width:130px;max-width:560px` 覆盖，不改共享组件；悬浮全文用默认插槽 `:title="item.value"`。
- 存量缺陷（未修，待另提单）：常用语名称为空时 querySearchAsync1 过滤抛 `Cannot read properties of null (reading 'includes')`。

## 生命体征行模板解析同源（DFHIS-32905，2026-10-27）

症状：门诊病历生命体征行只显示内置默认 8 项（体温/血压/血糖/脉搏/血氧/身高/体重/BMI，无呼吸），保存却报「请填写生命体征信息：呼吸」；刷新后呼吸出现。

- 显示项来自 `gy_binglimbmx` 的 `teshubz=2` 明细，`tiZhenModel.js` 的兜底默认列表**不含 huXi**；保存校验 `mengZhenCommonHelper.StepOfTiZhenValidate` 独立按模板 `shiFouBt` 必填。两侧模板来源不一致就会出现「看不见却必填」。
- 正确口径：模板定位键 `(chuZhenBz, jiuZhenKsId, yuanQuId)` 一律取本次就诊 `curJiuZhenBl.dtoZjJiuZhenXx`。仓内参照实现：`bingLiCom.vue:342-361`、`cmpPingGu.vue:2223-2249`、`bingLiChaXun/tiZhengXx.vue:126-147` 都直接 `bingLiComCache.getBingLiMb(...)`。
- 反例（已修）：`cmpTiZhen.vue setBingLiMbDataSource` 曾丢弃入参改调 `this.getBingLiMb()`，而该 mixin 用组件本地 `activePatient` 快照（`menZhenPatientInit` created 时 cloneDeep）取三键，快照早于就诊补全时向后端漏传 chuZhenBz；后端 `BingLiMbDslRepositoryImpl.getBingLiMb` 在 chuZhenBz 为空时**不加条件且 fetchFirst() 无排序**，会命中任意模板。
- 修复模式：纯函数 `utils/tiZhenTemplateParams.js` 解析入参（急诊 mengJiZhuBz='0' 仍固定 2；非急诊缺 chuZhenBz 返回 null）；组件缺参时不发请求保留现列表，异常只记日志不写错模板。回归 `tests/menZhenBl/tiZhenTemplateParams.test.js`（plain node）。
- 注意：`chuZhenBz` 语义是 1 初诊 / 0 复诊 / 2 急诊（`bingLiCom.vue:177`），写用例与注释别写反。
- 急诊口径与保存校验仍非严格同源（校验用就诊原值），属存量；村医 `df-web-cunyigzz` 同构副本未修（另立项）。

## AI 实时处方删除态（2026-10-28，SP20/15.3/16.1）

`dfaiElectronAgentTools.js` 的 `prescription.list` 读取 `curChuangRef.dtoMzChuFangList` 实时开立区内存态，未保存的导入/删除也会反映在这里。`isRemovedRow` 必须同时排除 `2`、`'2'`、`'Delete'` 与 `zuoFeiBz=1`；只判断 `'Delete'` 会把已删除药品继续当作当前处方，导致模型以“不得重复”为由拒绝再次推荐。回归必须直接调用 `extractPrescriptions`，覆盖数字删除态和字符串删除态，不能只测目录匹配。

## 病历模板数据绑定 getShuJuBdSjs 缺键 eq(null) 报错（DFHIS-33029，2026-11-03）

新疆佳音「门诊医生站诊间挂号偶发性报错」。症状：诊间挂号完成后自动跳接诊页，弹「数据库异常（如 eq(null)查询、主键重复定义等）」；部分医生完成接诊后医生站卡死需刷新。

- **异常回执即可定位**：云效错误回执 `java.lang.IllegalArgumentException: eq(null) is not allowed. Use isNull() instead`、`exceptionPosition: /moBanGl/getShuJuBdSjs`，businessStackTraces 逐行指后端类与行号。排障第一步核请求体有无模板键 `moBanDm/moBanLx`，再对行号读源码。
- **根因链（竞态型"偶发"）**：跳挂号后进入接诊页时 `bingLiCom` 在病历模板信息 `moBanXx` 异步未就绪时就发起患者数据绑定（`bingLiCom.vue:1264/1274` 与 `moBan.js` 内绑定入口，共三处调 `getBingRenData`）→ POST `/winbff-linchuanggy/moBanGl/getShuJuBdSjs` 请求体缺模板键（`undefined` 被 JSON 序列化省略）→ BFF `df-bff-lingchuanggy MoBanGlController.getShuJuBdSjs` 透传（入口校验 `checkShuJuBd` 被注释，不起防线）→ df-mic-mobanku `mic-gy-mobanku .../moban/repository/dsl/impl/ShuJuBdDslRepositoryImpl.java:35/42/45` 对 null 执行 QueryDSL `eq()` 抛异常 → 全局拦截器弹"数据库异常"，接诊链路全屏 loading 不收敛（伴随 P2 卡死感）。
- **错误做法**：用 `isNull()` 替 `eq()` 或缺键时**跳过 eq 条件**——跳过即不过滤该列，会命中任意模板的数据，破坏"按指定模板绑定"的查询语义；恢复 BFF 被注释的 `checkShuJuBd` 校验（合法调用方会被误伤）；只改前端时序（无效请求仍在，后端对空入参仍无确定行为）。
- **正确口径（已交付 feature-DFHIS-33029，基线 origin/release_2.15.3_SP20_261013，前端 2bae930ee / 后端 3ed5696）**：双端。后端 `ShuJuBdDslRepositoryImpl` 加 `hasRequiredTemplateKey`——模板键任一缺失直接返回**空列表**（不碰 eq，语义收敛），另补空入参 null 安全；前端抽共享 `src/utils/moBanTemplateKey.js`（`hasMoBanTemplateKey`），`bingLiComCache.js`/`moBan.js` 三个绑定入口缺键**不发请求**、返回 `[]`，从源头消除竞态。P2「完成接诊卡死」不新增修复：SP20 基线已含全屏遮罩实例判等收敛（见上方"第二轮：遮罩泄漏"节）。
- **回归锚点**：后端 `ShuJuBdDslRepositoryImplTest`（JUnit4+Mockito null 矩阵 12 例）；前端 `tests/menZhenBl/moBanTemplateKeyGuard.test.js`（29 断言）。该 SP20 基线前端存量 jest 失败 523/526（唯一套件 `bingLiComReadiness` 3 例，基线既有）。
- **UI 零请求不能判通过（DFHIS-33073，2026-11-05 代码与只读运行实证）**：`bingLiCom.vue bindBingLiData` 只在 `jiuZhenZt===0` 时调用 `getBingRen`；保留中（1）不会触发目标接口。验证本缺陷须选未就诊（0）的可控合成患者，并断言目标请求数大于 0 且模板键齐全；保留中患者零请求或其他科室无数据只能记 blocked，不得写成 UI 主路径已通过。默认“本人”范围无数据时可切“全院”定位合成患者，再从行内就诊科室识别归属并切换当前科室后打开；不要点击跨科室“继续就诊”确认来凑主路径。

## 诊间挂号弹窗 E2E 自动化障碍（2026-11-03，主路径未走通，环境/自动化限制）

151 门户 + 本地 worktree（devDebug 挂载）验证「诊间挂号→接诊病历页→完成接诊」主路径时，testing worker 实验被四点障碍+一处结果挡死，属环境/自动化限制、非产品回归：

1. Playwright trusted click 不触发挂号弹窗内 Vue handler，需 `evaluate` 原生 `click()`；
2. 诊间挂号弹窗**不在 `.df-dialog__wrapper` 内**，按 CSS 容器判别失效，需按几何位置圈容器（从标题元素向上找容器、容器内找输入框）；
3. 弹窗内未选科室时【挂号】按钮 disabled，须先选科室；
4. CDP/Playwright 填就诊卡号后组件 v-model 不保持（值没挂进数据绑定）；
5. 即便提交挂号，其后 120s 未进入病历页。

结论记录为 blocked、不写「UI 已验证」；诊断截图（guahao-stuck 等探针产物）不上传真实工作项。复验要点：无 eq(null) 弹窗、挂号跳转后完成接诊按钮可点、模板绑定正常或安全降级；正向旁证=登录→病人列表→录就诊卡号期间 dbErrorSamples 为空、无缺模板键请求。壳/键盘类通用坑见 `dfhis-e2e-reuse` 与记忆 `yunxiao-e2e-151-shell-keyboard-traps`。

## 病历查询页 bingLiChaXun 连续点击卡死（DFHIS-DFHIS-33048，2026-11-05）

`pages/bingLiChaXun/index.vue` 的行点击 `handleCurrentChange` 与默认行 `handleCurrentChangeMoRen` 共用详情加载链；请求代次、就诊身份令牌、loading 收敛和 `search()` 400ms 默认行定时器竞态的具体修法见 `dfhis-frontend-async-loading`（单一来源）。本页特有的两条约束：`openJiuZhenRecord` 复用默认加载入口，加代次守卫时不能把它拦掉；AI 助手用 `requestedJiuZhenId` 指定就诊时，定时器只允许该行成为当前行，不能回落到第一行。

## 病历查询页未选病人自动请求（DFHIS-33272，2026-11-20）

- **场景与根因**：首次进入或清空病人后，`bingRenIds` 可能是 `null/undefined`，旧 `search()` 只用 `!== ''` 排除空串，表格首屏自动取数仍会执行；JSON 序列化又会丢掉值为 `undefined` 的键。df-bff-lingchuangzy 的就医记录 V2 链继续以空 `bingRenId` 调 df-mic-bingrenzsy 的必填 `@RequestParam`，最终报「请求数据有误: [bingRenId]不可为空」。该红字是下游必填参数异常，不要先归为现场包版本不一致。
- **错误做法**：只守按钮 `search()`，漏掉表格 `fetch-api` 自动入口；空参早退返回 `undefined/null`，让原 `res.list.length` 再抛错；或只改前端，留下直接调 BFF 仍报错的服务端入口。
- **正确做法**：`search()` 改为真值守卫；`getBingRenJyJl` 在无病人时直接返回与表格契约一致的空分页 `{list: [], total: 0}`；df-bff-lingchuangzy V2 service 同样对空 `bingRenId` 返回空分页、不触达下游。非空查询、就诊详情加载和 `requestedJiuZhenId` 默认行逻辑保持不变。
- **回归与实证**：前端 `tests/unit/bingLiChaXunNoPatientGuard.spec.js` 覆盖空串、`null/undefined`、正常 ID 与自动取数；本次修复 4/4，基线 3 例失败，后端定向测试 3/3 且基线失败。151 灰度 A/B 实测：修复包未选病人 0 次 V2 请求且无红字，基线包 1 次无参请求并报错。RC_2.16.1_250514 交付锚点：前端 `53d3c0b91`、BFF `17db82ff`；回迁其他发布线时按当前源码重新核对空分页结构。

## 客户线缺历史修复叠加保活页签广播：第二位患者点「历史病历」报 bingRenId 不可为空（DFHIS-33498，2026-12-09，已三线交付）

- **场景**：巩留县医共体（现场线 `release_2.15.3_SP20_261013`）门诊医生站不关患者 A 页签、打开患者 B 后点右侧「历史病历」，弹「请求数据有误: [bingRenId]不可为空」（`/winbff-linchuangzy/bingRenYz/getPageBingRenJyJlByBingRenIdV2`）。红字与上一节 33272 同字面，根因却是**客户线缺历史修复**：SP20 线同时缺 DFHIS-32947（`openMenuByEvent` 的归属过滤）与 DFHIS-33272（前端空参早退＋BFF 空参空分页），而 15.3／16.1 两线都有（该单 PRD 分析口径）。
- **触发链（首次分歧点定位法）**：门户壳 `right-menu.vue` 广播 `openMenuByEvent` → 所有已挂载的保活 `MenZhenBl` 实例都收到 → 失活的 `MenZhenBl(A)` 无归属守卫，进 `liShiBingLiAndZuTaoEvent` 把 `drawerLiShiBingli=true`，挂出隐藏的 `BingLiChaXun(A)` → `menZhenPatientInit` 的归属隔离（`1ef146c14`，SP20 已有）判 `_patientPageVisitId` 与全局患者不符，给出 `activePatientTemp={bingRenXx:{}}` → `search()` 的 `!== ''` 放行、`getBingRenJyJl` 无早退，发出无 `bingRenId` 的请求 → BFF 无空白校验，把 `null` 透传到 df-mic-bingrenzsy 的必填参数。
- **关键判据**：`menZhenPatientInit` 的归属隔离只保证「不串号显示错病人」，**挡不住隐藏实例被唤醒挂载和发请求**；事件源归属过滤必须由每个保活子页实例自己做（同 32947），两道防线缺一不可。
- **错误做法**：按新缺陷从头分析；只给 `bingLiChaXun` 加空参早退（吞掉红字，但失活页签仍被误唤醒，留下组套／病人信息／锚点插件跨页签串触发）；只改前端不改 BFF（独立病历查询页、直调接口仍报错）；在 16.1／15.3 上复现（那里已修，复现不了）。
- **正确做法（三层，对齐 15.3／16.1）**：① 事件归属拦截——页面级 `utils/patientPageOwnership.js` 的 `isCurrentPatientPage(this)`（组件快照就诊 ID、祖先链无 `_inactive`、全局 `config.activePatient` 三者一致才放行），`openMenuByEvent` 改绑 `handlePatientMenuEvent` 包装，`liShiBingLiAndZuTaoEvent` 入口再守一次，`ctrLiShiBingli` 打开分支拦 `_inactive`；② 前端空参兜底——父页面向嵌入抽屉透传 `patientBingRenId`，`getGuanLianBrXx` 空安全读取，`search()` 真值守卫，`getBingRenJyJl` 无病人返回 `{list: [], total: 0}`；③ BFF `getPageBingRenJyJlByBingRenIdV2` 与 V1 入口对 `req == null || isBlank(bingRenId)` 直接返回空分页（`pageIndex`／`pageSize` 为 null 时兜底 0）。回归用例驱动真实 AST 抽取的方法，复现「开 A → 失活 → 开 B → 广播」。
- **移植坑**：同仓并存两份同名 `patientPageOwnership.js`——根级 `src/utils/`（`1ef146c14`，按 `BingRen` 容器 `currentBingRenKey` 的 `mz_` 前缀取就诊 ID，供 `menZhenPatientInit`／`menZhenInit`）与页面级门诊病历页目录下的 `utils/`（32947 契约，按组件快照 `bingRenKey`／`activePatient`）。两份 `getPatientPageVisitId` 语义不同，import 路径不要混；按「客户线缺哪个历史修复」移植时逐文件核对。
- **排障口径**：客户线出现与已修工单同字面的症状，先查该线是否含原修复（守卫函数名在目标线 grep 零命中即缺修复），再决定「回迁历史修复」还是「新缺陷」；回迁以客户现场线为基线建工单，之后按 `his-release-merge` 补其余发布线。
- **证据边界**：2026-12-09 评审时两仓工位（`feature-DFHIS-33498`，基线 `d20ee938`／`41a7ebbf`）已各落 1 条提交（前端 `fd9da5a6`、BFF `94123b3d`），工单目录已建 16.1／15.3／SP20 六个发布线合并副本；**交付回填（同日 20:26 后）**：独立评审首轮抓到 2 项跨线 P1＋3 项 P2，全部修正后复核 `PASS`（条目明细只见于该单自述，未逐条核）。红测先行——未修复 SP20 基线前端 7/7 失败、BFF 4/6 失败；修复后三线全绿且生产构建通过：前端 SP20 `34/34`、15.3 `25/25`、16.1 `36/36`（各线既有套件不同，15.3／16.1 保留原线防抖与事件接线，属叠加加固），BFF SP20 `27/27`、15.3 `30/30`、16.1 `34/34`（15.3／16.1 原有 `BingRenYzJiuYiJlV2EmptyParamTest` 只守 V2，本次把 V1 入口、`req=null`、分页字段为空的 `Integer` 拆箱一并补齐，统一走 `emptyJiuYiJlPage`）。推送并 `ls-remote` 回读：前端 `feature-DFHIS-33498` `fd9da5a6` → SP20 `da5fc9412`／15.3 `5e5ba25bb`／16.1 `f052bc798`；BFF `94123b3d` → SP20 `b924f02e`／15.3 `133b314a`／16.1 `1e5a20bb`（回读为该单自述，评审只直读了两仓工位 reflog 的提交行）。**A/B 判据坑**：151 联调环境的线上后端已含 33272 防线，SP20 基线包挂到 151 上**不弹红字、只回空分页**——验证客户线这类修复时，判据取「失活患者 A 的 `drawerLiShiBingli` 是否被置真、V2 请求是否缺 `bingRenId`」（基线 2 次请求含 1 次缺参；修复包仅当前患者 B 开抽屉、1 次请求带有效 ID、缺参 0 次），弹窗有无不能当判据，红字只能由后端红绿单测坐实。**仍未闭环**：Jenkins 构建发版与巩留现场节点发版后的真实复验未做（交付评论 `24922592`，已转开发测试）；发版后按「开 A 点历史病历 → 不关页签开 B 点历史病历 → 切回 A 点历史病历」复验零报错。

## 诊断录入后页面跳回病历/光标被拉走：诊断变更链的隐式编辑器读取（DFHIS-33148，2026-11-16）

199 测试反馈「填写西医诊断后页面自动跳回病历内容区，光标被拉到处理意见，无法连续录入诊断」。按 199 部署线 `origin/release_2.15.3_250515`（@00a3e0be0）当前包插桩**不复现**（反馈 11-09，前端包 11-13 08:31、内核 11-13 06:37，旧内核已不提供），一度记 blocked；用户明确否决：「你去复现后修复，找到缺陷根本问题，说明原因。」**「当前构建不可复现」不是终态**：继续沿代码找隐式副作用，根因不在任何滚动/聚焦 API，而在诊断变更链无条件读病历编辑器。

- **根因链（按代码链推断）**：`cmpZhenDuanNew` 的 `tableData` deep watcher → `zhenDuanUpdated` → 无条件 `getShuJuBdArr()`（即使没有待同步申请单）→ `getMenZhenBingLiDataList()` → 编辑器序列化 `getSimpleText/getEditorRtf/getHtml/getXml`。新内核这些调用不动选区，旧内核的异步序列化可能恢复编辑器选区 → 页面滚回病历区、光标落进处理意见。反馈时段的旧内核已不可得，无法逐字 A/B，只能按代码链定根因。
- **修复**：`src/pages/menZhenBl/utils/zhenDuanSync.js` 新增 `getPendingJianChaCzList(tableData, newState)`（兼容 `New` 与 `'New'`）；`zhenDuanUpdated` 只在存在待同步（New）检查/检验申请单时才 `getShuJuBdArr()` 并回填诊断/病情概要，否则完全不碰编辑器。不要把回填逻辑删掉——有 New 申请单时仍需同步。
- **单测**：`tests/unit/menZhenBl/zhenDuanSync.spec.js`（Jest 只发现 `tests/unit/**/*.spec.[jt]s?(x)`；放 `tests/menZhenBl/*.test.js` 会 0 用例）。worktree 缺依赖时把主检出 `node_modules` 软链进来，不改 `package.json`/`yarn.lock`。构建会自动改 `public/config.json`，Node 22 还会重排 `index.vue`（约 318 行格式 diff），提交前必须还原，只留业务修复+测试。
- **本地 199 修复构建验证**：`dist` 用 `python3 -m http.server 8022 --bind 127.0.0.1` 起静态服务，Playwright 在真实 199 门户上 `context.route('http://192.168.199.101:8015/apps/04**')` → `route.fetch({url:'http://127.0.0.1:8022/<path>'})` → `route.fulfill({response})`，登录/接口/CDN 全走 199。场景必须凑齐：先在编辑器真实键入一次打开 firstEdit 校验面板、制造必填「诊疗意见」、再走真实诊断下拉 `@change` 链新增诊断并失焦。判据=容器 `scrollTop` 前后稳定（本次 686）、诊断落 疣/B07.x04、下一空行可继续录、校验面板仍高亮诊疗意见、`focus/selection.setSelection/scrollIntoView` 调用全 0、无保存/完成校验。
- **病历内核口径（199 CDN `df.richedit.min.js?v=1.0.1`，2026-11-13 06:37，内部 3.0.1113）**：唯一自动聚焦入口是 `validateDocument({showPanel, focusFirst})`，只有 `focusFirst && issues.length` 才走 `focusValidationIssue(issues[0])`（内部 `focus()` + `selection.setSelection`）；`validateAllEMRFields()` 只初始化/失效校验态、不聚焦；`_focusInvalidField` 只绑定校验问题面板条目点击；新版内核 `exportToBase64/getHtml/getXml/flushPendingChanges` 不移动选区。**本地仓 `df-web-signature-service/public/emr-editor/df.richedit.min.js` 与线上 CDN 不是同一版本**（线上 6,000,922B、本地约 6.7–7.0MB，API 家族都不同），比对前必须下载线上包按大小/md5 确认。
- **校验面板默认不显示**：`_setupValidationActivation` 初始 `setValidationDisplayEnabled(false)`，默认 `validationActivationMode='firstEdit'`，必须先在编辑器里真实键入一次才 setTimeout(0) 打开（只读态例外）。复现脚本没先键入时 `emptyFields=''`、`invalidFields=[]`、`panelVisible=false`，会误判「不复现」；`_adjustLayout` 只给 pagesContainer/ruler 加 `paddingRight:308px`，不聚焦。
- **应用侧链路**：诊断链本身没有显式滚动/聚焦——`focusRowCell` 只在诊断网格内 `instance.focus(cell)`；能滚到病历的只有 `handlePositionClick('menzhenbl')`（15.3 走 `scrollToModuleWithinContainer`，调用方=保存/完成校验失败 `StepOfBingLiNrValidate` 的 200ms 延时与打开病人初始化）。所以排查要往「读编辑器」这类隐式副作用上找，不能只 grep `scrollIntoView`/`focus`。`git log -S` 全分支对 `validateDocument|focusValidationIssue|focusFirst` 0 命中，部署 `/apps/04` chunk 同样 0 命中。
- **取证配方**：以 `dfhis-e2e-reuse/scripts/DFHIS-33172/e2e/drug-enter-scroll.js` 为骨架（addInitScript 包 `scrollIntoView`、Vue `handlePositionClick`、容器 scroll 采样并记调用栈），再补 `HTMLElement.prototype.focus`、编辑器 `selection.setSelection`、`validateDocument` 包裹，轮询把 `window.Df.RichEdit.create` 实例存 `window.__editor`；Vue 实例按方法存在性挑（`typeof vm.minxZhenDuanMcChange === 'function'`），别按脱敏组件名或 `gridViewName`（`mz-zd-xiyi` 真机取不到）；单元格编辑走 `vm.gridComponent.getCellElement(rowIndex, dataField)`。判据=三类 API 调用全 0 + scrollTop 稳定 + activeElement 仍在诊断输入。
- **证据边界**：交付分支 `hotfix-DFHIS-33148`（`00bb97475bbab7f7bcef0c348df4889f608aa0b1`，基于 `origin/release_2.15.3_250515`），单测 2/2、Node 18.20.8 构建通过、199 本地挂载修复构建回归通过；但旧内核不可得，未做「旧包必现/新包不现」的 A/B 现场证明，正式 199 发布后验收仍归开发测试。反馈会话 2026-11-09 与当前包/内核时间线不同，别把当前不复现当成「缺陷不存在」，也别拿它直接关缺陷。

## 草药处方新增头字段：computed 代理与容器 getDataSource 手工拷贝陷阱（DFHIS-33139，2026-11-16 重开轮）

门诊草药处方头新增字段（如中医脉案/包装量）有两处必踩坑，交付前必须同时修：

1. **不要用 computed 代理 `originalChuFangData` 的新键做 `v-model`**。后端缺省时处方头不带该键，Vue2 computed 访问缺失键不建立依赖，后续 `$set` 补键也不触发回显——表现为组件状态有值、输入框始终为空。改用与 `chuFangTs` 相同的 **data 属性**绑定，并在 `bindYpCyDataSource`、回显赋值、`getDataSource` 三处同步 data 与处方头。
2. **处方容器 `cmpChuFangNew.vue` / `cmpChufang.vue` 的 `getDataSource` 是逐字段手工拷贝处方头**，新增字段必须显式补拷贝；新版容器还把 `dtoState` 同步注释掉了，需按子组件 Update 状态回写。新建处方 `tableData` 未回写处方ID时 `cfData` 匹配不到，整个处方头被跳过——加 `else` 回退取子组件 `getDataSource()`（仅草药且明细非空）。
3. 打印变体赋值语句必须落在 `export default` 函数体内的行循环中；落到函数闭合 `}` 之后会模块级 `ReferenceError`，整张单据打印失败。用 VM 动态执行单测守住。
4. 152 门诊测试包可能被其他需求 feature 分支覆盖（`/apps/04/config.json` 的 branch/commit 先核对）；验证本需求用组合分支或 devDebug，别把「包被覆盖」误判成代码缺陷。

证据与完整台账见 `~/workspace/yunxiao/DFHIS-33139/PRD_AND_CODE_ANALYSIS.md#14` 与 `reopen-evidence.json`。

## 开立证明 kaiLiZm 只读矩阵与打印口径（DFHIS-33201，2026-11-17）

门诊医生站「开立证明」（诊断证明书/诊疗证明）＝`src/pages/kaiLiZm/index.vue` + `components/zmsPrintPreview.vue`（`Df.RichEdit`／DevExpress RichEdit），三级权限判定独立在 `src/pages/kaiLiZm/kaiLiZmQx.js`。凡「证明书能不能改 / 该不该只读 / 打印带出未保存内容」类问题先按本节定位。

- **取数链**：`getListYiLiaoZmsByConditions` 列表 → 选中行 `handleCurrentChange` → `zmsPrintPreview.getOpenTemplate(cur, feiBenRenLocked)` → `getById(zhengMingShuBh)` → `newDocument()` + `openDocument(zhenDuanNr, Rtf)`。打印走 `editor.printDocument()` / `getPreviewHtmlAsync(editor)`，打的是**当前编辑器内容**；每次打开都从 `getById` 重新装载已保存 RTF，现有打印通道也供 Launcher 复用。只读只约束后续输入，撤权或切行时编辑器里仍可能留有草稿或上一份证明。
- **权限刷新与打印时序（DFHIS-33201 重开，2026-11-23）**：预先把权限缓存设成预期值，会漏掉“缓存允许、本次接口拒绝”。首次打开和切回页签都应等待当前权限请求完成，忽略晚到的旧响应。查询失败时锁住他人证明。撤权时重新装载该行已保存的正文；快速从 A 切到 B 时，直到 B 的文档导入完成才允许打印，A 的迟到回调不能解除限制。
- **复验**：用同一份已保存证明制造缓存与响应相反的两个样例，实际键入标记，同时检查编辑器正文和打印预览 HTML。本地 Chrome + RichEdit 实测：缓存允许、本次拒绝时两处均无标记；缓存拒绝、本次允许且未审签时两处均有标记；已审签时仍为只读。原始结果见工单目录 `e2e/reopen-browser-result.txt`。152 环境受限账号未经权限注入的现场复验仍待完成。
- **只读唯一落点**：`getOpenTemplate` 装载回调里的 `isReadOnlyLocked = !menZhenZyBz || shenHeBz ∈ [1,'1'] || Boolean(shenQianRen) || feiBenRenLocked`。`shenHeBz` 字典=0 未审核 / 1 审核通过 / 2 已拒绝（`mixins/zmsModel.js`）；`index.vue` 里 `isCurrentRowShenHePassed`(1) 与 `isCurrentRowShenHeRejected`(2) 是两个 computed，别看错。
- **缺陷模式（DFHIS-32077 → 33201）**：32077 的 `isFeiBenRenKaiLiLocked`（他人开立 + 三级权限【诊断证明_允许修改其他人开立的证明】启用且当前医生无权限；权限停用/有权限=宽松放行）只禁「完成/删除」按钮并在 `saveValid` 拦截，**没同步到编辑器**：按钮灰但模板仍可输入，点打印把未保存补充内容印出去（院方合规风险）。凡新增「按钮禁用」类锁定，必须同时核编辑器可编辑性，两者用同一套判定。
- **按行传值，不要用异步 prop**：`handleCurrentChange` 先 `this.currentRow = {...cur}` 再读 computed `isCurrentRowFeiBenRenLocked` 作为第二参数（顺序不能反）。组件自带 `isReadOnly` prop 但 `index.vue` 从未传，异步 prop 在新增/切行时会滞后，把新证明书误锁成只读。
- **空内容锁定行也要设 readOnly**：原实现只在 `openDocument` 的 import 回调里设置，`list.zhenDuanNr` 为空时整段跳过；修复后 `else` 分支同样落地只读，否则空白模板可继续输入。
- **只读旁路检查**：①右键「导入医嘱/检验/检查/常用语」由 `setRightMenuDisable` 的 `selection.isEditable()` 守卫（`isReadOnly` prop 未接线，别指望它）；②`setMoBanXx` 会把 `editor.readOnly` 重置回 `!menZhenZyBz`，当前靠模板下拉 `:disabled="isEdit"` 挡住，若以后放开切模板/换模板入口，锁定即被绕过。
- **回归锚点**：`tests/DFHIS-33201/kaiLiZmReadOnly.test.js`（源码抽方法体直跑，9 例只读矩阵：无权限/有权限/已审核数字与字符串/已审签/非门诊/锁定空内容/可编辑空内容/切行传参）+ 既有 `tests/kaiLiZmFeiBenRenQx.test.js`。E2E 配方（151 壳 + devDebug 8020、权限接口 route 两阶段、RichEdit 只读判据）见 `dfhis-e2e-reuse` keepers 的 DFHIS-33201 行与记忆 `richedit-readonly-e2e-verify`。
- **发版线**：客户洛宁线为 `release_2.15.3_SP16_261009_hnln`（HEAD 即 32077 提交 f5e8b8898），feature 按惯例从 `RC_2.16.1_250514` 拉，需 cherry-pick 回合客户线，RC 交付≠现场已生效。

## 历史病历诊断套用超时、规则引擎与锚点 4 降级口径（DFHIS-33347，2026-11-27）

**场景**：门诊医生站历史病历抽屉勾选「诊断」套用时，30s 后报错「诊断套用超时未完成，请稍后重试」并中断后续检查治疗与处方套用；取消勾选诊断则正常。外层步骤超时守卫 `withApplyStepTimeout`（`src/pages/menZhenBl/utils/taoYongLoadingGuard.js`，`TAO_YONG_STEP_TIMEOUT_MS = 30000`，DFHIS-33261 引入）把原本隐性挂起显性化。

- **双挂起点与错误做法**：
  1. **规则引擎 `DfGuiZeYq.open` 永久 pending**：`menZhenjiuZhenHelper.js` 的 `taoYongpPathOfZhenDuan` 仅传 `this.patientInfo.jiuZhenXx`（缺回退），而 `df-web-bui` 侧 `gui-ze-yq` 的 `open()` 无 `try/catch`、请求无 `.catch()`（据工单 PRD §1.3），入参缺失或接口异常即永不结算。错误做法：裸 `await this.$refs.guiZeYq?.open(...)`，或在外部仅靠固定 30s 超时兜底（既拖死套用链，又会在规则弹窗正常弹出等待医生确认时误杀）。
  2. **锚点 4 插件超时大于外层步骤超时**：`cmpZhenDuanNew.vue` 调 `this.$yewugymk.executeAnchorPluginAction(params)` 无局部超时与异常兜底，而 `df-web-yewugymk` 默认插件超时为 60s（旧版无超时，据工单 PRD §1.3），大于外层 30s；且第一轮修复直接把调用表达式传给超时包装函数，导致同步抛错在入参求值阶段直接外溢漏捕获。
  3. **同源组件漏同步**：诊断组件存在两个同源副本——`src/pages/menZhenBl/components/cmpZhenDuanNew/cmpZhenDuanNew.vue` 与 `src/pages/menZhenShouYe/cmpZhenDuanNew/cmpZhenDuanNew.vue`；只改 `menZhenBl` 副本会漏掉门诊首页入口。
- **正确做法**：
  1. **串行总时限预算 < 外层步骤超时**：`GUI_ZE_YQ_REQUEST_TIMEOUT_MS = 8000`（`taoYongLoadingGuard.js`）+ 西医锚点 4 `ZHEN_DUAN_ANCHOR_TIMEOUT_MS = 8000`（`zhenDuanAnchorHelper.js`）+ 中医锚点 4 `8000ms` = 最坏 `24000ms < 30000ms`；中西医诊断保持串行绑定，避免并发覆写公共模块锚点单例入参，且仅非空列表触发锚点 4。
  2. **规则校验请求限时与人工弹窗解耦**：入参兜底 `this.patientInfo?.jiuZhenXx || this.activePatient?.dtoZjJiuZhenXx || dtojiuZhenXx`，经 `runGuiZeYqCheckSafely` 执行；仅对未弹出确认框前的请求阶段限 8s 降级返回 `0`。一旦轮询检测到 `guiZeYqRef.dialogTableVisible === true`，立即通过 `onDialogVisible` 关闭外层 `resLoading`（记 `_taoYongApplyLoadingClosed`）防遮罩挡窗，外层 `withApplyStepTimeout` 传 `{ shouldSuspendTimeout: () => Boolean(this.$refs.guiZeYq?.dialogTableVisible) }` 暂停 30s 倒计时，保留正常规则拦截语义（通用模式见 `dfhis-frontend-async-loading`）。
  3. **锚点 4 包装传 thunk 统一兜底**：`executeZhenDuanAnchorWithTimeout(() => this.$yewugymk.executeAnchorPluginAction(params), ...)` 以函数入参捕获同步抛错与异步 reject，超时/异常降级返回 `null` 并清理定时器，正常返回完整透传（保留 `responseEntity.isDelete` 拦截）。
  4. **辅助查询与边界空值防护并双副本同步**：`getByIds` / `getJiBingById` 异常降级不阻断诊断绑定；合并去重过滤空元素、延迟回调判空 `lastRow`，且 `menZhenBl` 与 `menZhenShouYe` 两份 `cmpZhenDuanNew.vue` 同步修改。
- **证据与回归锚点**：分支 `hotfix-DFHIS-33347`（基线 `origin/RC_2.16.1_250514`），首轮 `62dc105c` → Code Review 二次加固 `8588a2fe`；回归 `tests/unit/menZhenBl/zhenDuanAnchorApply.spec.js` 与 `tests/unit/menZhenBl/templateApplyCompletion.spec.js`。已直接核读 `taoYongLoadingGuard.js`、`zhenDuanAnchorHelper.js`、`menZhenjiuZhenHelper.js` HEAD 源码与 reflog；单测 34/34、ESLint、构建及双 `.vue` 副本/跨仓超时基线引自工单 PRD §1.3/8.4/8.5；岳西现场实机 UI 回归待发版验证。

## 门诊/病区医生站病人列表姓名拼音码排序与 df-dx-table 列排序口径（DFHIS-33354，2026-11-27）

**场景**：门诊医生站病人列表（`df-web-menzhenysz` `src/pages/mzBingRenLb/`）与病区医生站/护士站在院病人列表（宿主仍在 `df-web-zhuyuanhsz` `src/components/ChuangWeiPai/children/ZaiYuanBrTable.vue`，路由 `/bingRenLieBiao?configForm=ysz`）点击「姓名」列头后，按汉字 Unicode 码点乱序排列而非按病人姓名拼音码（`shuRuMa1`）升/降序排列。两处均为切换 `df-dx-table` 后的列排序遗留回归（门诊基线 `ec0483f17`、病区基线 `7771b60b7`，据工单 PRD §1.3）。

- **错误做法**：
  1. **门诊侧继续在 `handleCellClick` 手工重排数据源**：旧 `mzBingRenLb/mixins/dxTableMethods.js#handleCellClick` 在 `rowType === 'header'` 时对 `xingMing` 走 `orderBy(this.jiuZhenXxs, ['shuRuMa1'], ...)`；在 `df-dx-table` 下点击表头会触发 DevExtreme 原生列排序（按 `dataField` Unicode 码点），直接覆盖手工重排并产生冲突，且与轮询刷新保序（`captureGridSortState` / `applyGridSortState` 调 `gridComponent.columnOption(key, 'sortOrder', ...)`）脱节。
  2. **只配 `sortingMethod` 不配 `calculateSortValue`**：DevExtreme `sortingMethod(value1, value2)` 只能拿到列值或 `calculateSortValue(rowData)` 的返回值，拿不到整行 `rowData.shuRuMa1`。
  3. **病区侧只改主表或直接挂遗留 `pingYingPaiXu`**：`ZaiYuanBrTable.vue` 同时含主表 `zaiYuanBrCloumnWithSorting` 与展开子表 `zaiYuanBrChildRenColumnWithSorting` 两处列计算属性，切 `df-dx-table` 后仅挂了科室/病区顺序号排序；虽组件内留有 `pingYingPaiXu`（其余页签 `ChuYuanBrTable`/`ShouQuanBrTable`/`ZhuanKeBrTable` 现挂此方法），但其调用的 `src/utils/common.js#compareNames` 已注释 `pinyin` 首字母代码、实际只做 `localeCompare(name2, 'zh')` 且未读取 `shuRuMa1`。另不得破坏住院收费模式（`isZysf`）的 `<DxSorting :mode="isZysf ? 'none' : 'multiple'" />` + `cellClickAndSortConvert` 服务端排序。
- **正确做法**：
  1. **`calculateSortValue` 打包整行排序键 + `sortingMethod` 双层比较**：抽纯函数工具（门诊 `src/pages/mzBingRenLb/utils/bingRenXmSort.js`、病区 `src/components/ChuangWeiPai/utils/bingRenXmSort.js`）导出 `getBingRenXmSortValue(rowData)`（返回 `${normalizePinyinCode(shuRuMa1)}\u0000${normalizeText(xingMing)}`）与 `compareBingRenXmPinyin(value1, value2)`——双方均有 `shuRuMa1`（去前后空格转大写）时先按拼音码字典序比较；同拼音码或任一方缺失 `shuRuMa1` 时回退 `localeCompare(..., 'zh-Hans-CN-u-co-pinyin', { sensitivity: 'base' })` → `'zh-CN'`。
  2. **门诊侧接线并拆冲突分支**：在 `src/pages/mzBingRenLb/mixins/columnConfig.js` 为 `xingMing` 列绑定 `calculateSortValue: getBingRenXmSortValue` 与 `sortingMethod: compareBingRenXmPinyin`（`customizeColumns` 仅覆写宽度/可见性/对齐/allowSorting 等，不覆盖排序函数）；在 `dxTableMethods.js#handleCellClick` 移除 `xingMing` 分支，保留 `jiuZhenRq` 既有未就诊/已就诊分段排序。
  3. **病区侧主/子表同步接线**：在 `ZaiYuanBrTable.vue` 的 `zaiYuanBrCloumnWithSorting` 与 `zaiYuanBrChildRenColumnWithSorting` 两处均为 `item.dataField === 'xingMing'` 绑定 `calculateSortValue` 与 `sortingMethod`，不动 `isZysf` 服务端排序；若后续需求也要求出院/转科/授权页签按 `shuRuMa1` 拼音码排序，需核对对应 DTO 是否含 `shuRuMa1` 并一并替换 `pingYingPaiXu`。
- **证据与回归锚点**：双仓均基于 `origin/RC_2.16.1_250514` 交付 `feature-DFHIS-33354`——`df-web-menzhenysz` 提交 `bb2668f6f`（单测 `tests/unit/mzBingRenXmPinyinSort.spec.js`）、`df-web-zhuyuanhsz` 提交 `527a41ee4`（单测 `tests/unit/zaiYuanBrXmPinyinSort.spec.js`）。已直接核读双仓 worktree reflog、排序工具/列接线/单测及 `dxTableMethods.js`/`ZaiYuanBrTable.vue`/`common.js` 源码；ESLint 0 error、单测 5/5 与 4/4、Node 18 LTS 生产构建通过引自工单交付记录，当前终态 `code_pushed_pending_release_validation`（发版后真实界面点击列头升/降序与自动刷新保序尚待回归确认）。


