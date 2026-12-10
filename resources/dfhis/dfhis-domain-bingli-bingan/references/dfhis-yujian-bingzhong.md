---
name: dfhis-yujian-bingzhong
description: 诊断或修改 DFHIS 急诊预检分诊（df-web-pishisy /apps/27）在预检报告、门诊病人列表、门诊病历上的展示与页面可用性。覆盖病种标签、预检等级文案、组织属性第 31 位急诊分诊科室、作废标记和颜色、无权限提示后整页锁死/遮罩范围与职工等级校验口径、读卡切换病人后体征/主诉被上一位病人顶替、新旧版预检报告（yuJianBaoGao / yuJianBaoGaoNew）识别。触发词：预检病种、胸痛标签、预检自费标识、特殊标识、医嘱自费状态锁定、急诊分诊科室、预检等级、分诊科室院区、分诊去向、无权限无法修改、整页无法点击、cannotEdit、职工等级、预检分诊体征默认显示、读卡后体征有值、体征带出上一位病人、门诊体征同步、DFHIS-32600、DFHIS-32677、DFHIS-32793、DFHIS-32796、DFHIS-32861。
---

# 急诊预检病种展示

来源：DFHIS-32600（2026-09-23）。验收以云效「修改要求」三条为准，不把父项里的系统参数和医生待诊快捷筛选扩进来。

## 展示口径

- 病种只取特殊标记 `biaoJiFl = 1` 且未作废的记录。多个都显示。颜色优先字典 `xianShiYs`，没有配置时才用预检清单里的兜底色，并只在兜底时把高危新生儿、高危孕产妇收成高新、高孕。
- 预检报告左侧等级列会把字典名称去掉最后一个「级」字，因为格子只有约 25px。病人列表和门诊病历要显示完整等级：I级、II级、III级、IVa级、IVb级。不要把报告短名抄到病人列表。
- 病人列表只在当前登录科室组织属性第 31 位（下标 30）为 1 时显示预检等级和病种。默认可见，沿用表格列设置隐藏。非急诊科室不发额外查询。
- 组织属性是异步读取的。科室切换后，只采纳仍对应当前科室的响应，丢弃过期结果。
- 门诊病历预检信息条沿用已有 `getListYuJianFz`，该接口会带回 `dtoMzYuJianFzTeShuBjBr`。预检报告左侧分页 `getPageYuJianFzAndWeiFzJzxx` 原先不挂标记，要按本页预检记录补未作废标记。
- 预检报告「分诊科室/分诊去向」候选必须再按当前应用院区过滤。字典「基础公用_科室」`fuWuTjMc=所有` 是全院区数据；只滤 `XINGZHISX` 急诊分诊科室位会混入外院区科室（DFHIS-32677）。过滤函数 `filterJiZhenFzKsList`：`XINGZHISX[jiZhenFzKsIndex]==='1'` 且 `String(YUANQUID)===当前 appInfo.yuanQuId`，院区缺失返回空列表。字段是动态查询大写别名，对应 `gy_keshi.yuanquid` / `xingzhisx`。不要改共享 `ziDian.keShi` 取数。新旧 `yuJianBaoGao*.vue` 必须共用该函数。申请留观/抢救弹窗走 `getAllByZuZhiSxIndex([30])`，是另一条数据源。

## 无权限遮罩与职工等级口径（DFHIS-32796，2026-10-19）

预检报告页 `cannotEdit` 的语义是「不能修改他人已录入的这条预检记录」，不是整页禁用：

- 触发点：`rowClick` 用「预检人 `yuJianRen` 的 `zhiGongDj` vs 当前登录人 `zhiGongDj`」判定；高于则锁，同级由参数【预检分诊_职工等级相同是否能够修改】或本人记录决定。判定抽在 `utils/yuJianQuanXianKz.js`（`isYuJianFzEditLocked` / `resolveBuQuanXianMask`），新旧 `yuJianBaoGao*.vue` 共用。
- 后端同源口径：`df-mic-lc-menzhen` 的 `YuJianFenZServiceImpl.checkBussinessBeforeSave` 等级校验只在 `yuJianJlId` 非空（修改）时执行，空 `yuJianJlId` 走 `handle_Mz_YuJianFz` 新增。即「新增不受等级限制、修改受限」。
- 所以遮罩只能挂表单容器 `.zuoYouBuJu`：`main_content`（含读卡控件、快速建档、患者信息）与 `footer-btns`（含清除、打印、操作日志）一旦挂 `.mask{pointer-events:none}` 就会整页点不动——这正是 DFHIS-32796 的现场问题。保存类动作改为显式 `:disabled="buQuanXianMask.disableSave"`（暂存、保存(S)、转归区）。
- `clearYuJianXx`（清除按钮、读卡 `handleChange`、快速建档都会走）把 `editData` 重置为 `dtoState=New, yuJianJlId=''` 时，必须同时复位 `cannotEdit=false`，否则清除后仍无法录入新病人。

## 特殊标识联动医嘱自费状态（DFHIS-32861，2026-10-22）

需求：预检分诊给病人勾“自费”特殊标识后，接诊界面可见该标识，该病人新开医嘱自费状态默认取标识配置值且不可改。

- 数据：`mz_yujianfz_teshubjzd`(字典) 与 `mz_yujianfz_teshubjbr`(病人标记) 都加 `zifeizt`（10367 医保自费状态代码）。两表都加是快照口径，仿 `danbaolx`：预检保存用 `{...item}` 展开字典行，字典加字段即自动带入记录，医生站直读记录不改历史。
- 预检前端零改动：特殊标识区完全由 `getListYuJianFzTeShuBjZdByConditions` 驱动（`biaoJiFl=2`），“自费”字典行靠数据变更 SQL 下发（前端仓无字典维护界面，`saveYuJianFzTeShuBjZd` 无调用方），识别库无 10367“自费”项时先补字典。
- 医生站落点（df-web-menzhenysz）：`menZhenBl/index.vue` 监听 `curJiuZhenBl` -> `getListYuJianFz` -> `pickLatestYuJian` 取最近一次预检的 `dtoMzYuJianFzTeShuBjBr`，`ziFeiZtFromMarks` 派生 `yuJianZiFeiZt` 下发；病历头 `cmpBingLi` 用 `teShuBiaoShiText` 在病种标签后逗号显示。
- 医嘱默认值主收敛点：`assets/mixins/mengZhenCommonHelper.js` 的 `generateXiChengCf` 末尾（组套/历史复制/库存探测等生成路径都经此，不覆盖已存处方），调用 `applyZiFeiZtToRows` 同步写医嘱行与费用行 `qiangZhiBz/ziFeiBz`。但它不是唯一入口：处方表格内「新增行」是直接 push/splice 行对象，必须另在 `cmpXiChengCfNewTemp/cmpXiChengCfNewTemp.vue`（两处新增行）、`cmpXiChengCf.vue`、`cmpCaoYaoCf.vue` 造行处各注入一次；检查治疗完全不经过该函数，需在 `cmpJianChaCz.vue` 的 8 个入表点单独注入（历史、组套、手工两处、分类导入、病历夹合并、SPD扫码、检索开单）。
- 自费码口径：`applyZiFeiZtToRows` 把 10367 代码写进 `qiangZhiBz`，仅当代码为 2/3（自费、保内自费）时 `ziFeiBz=1`，其他代码 `ziFeiBz=0`；病人标记未维护自费状态（空/null）时完全不覆盖原有默认值。
- 锁定：自费状态编辑器 `:disabled` 加 `!!yuJianZiFeiZt`（旧版西成药 `cmpXiChengCf.vue`、新版 `cmpXiChengCfNewTemp/cmpXiChengCfNewTemp.vue`、草药 `cmpCaoYaoCf.vue`、检查治疗 `cmpJianChaCz.vue`），处方级“自费”下拉同样锁。
- 基线：df-web-menzhenysz 的 DFHIS-32600 病种/特殊标识展示只在 `origin/feature-DFHIS-32600`，未合入 `RC_2.16.1_250514`；本次三仓均基于 feature-DFHIS-32600 叠加，动预检与接诊联动前先确认分支，否则显示位不存在。
- 契约：`mic-lc-menzhenjz-api` 被注释出 settings.gradle、服务模块用已发布的 3.0.0-SNAPSHOT jar，改 DTO 后必须先发布 api 模块才能编译；且该 api 源码本就缺 `MzTuiYaoJlCxReq`（任何分支都没有），整仓构建不可用，验证走定向 javac + JUnit。

## 读卡跨病人带出体征/主诉（DFHIS-32793，2026-10-19）

现场现象：「读卡以后好些（体征）是默认的」「不是什么时候都能复现」「DBA 账号试不出来、护士账号能试出来」。

- 根因：`handleChange`（读卡回调）先 `clearYuJianXx()`，随后按 `this.currentRow.jiuZhenId` 调 `getTiZhengXxByJiuZhenId`（参数【预检分诊_先就诊再分诊是否从门诊体征同步体征信息】）与 `getListJiuZhenBlByJiuZhenId`（参数【预检分诊_待分诊病人分诊时自动带入患者的主诉】）带出门诊数据。`currentRow` 只在 `rowClick` 里赋值、读卡不更新 → 读下一位病人的卡时它仍停在上一位病人的列表行，上一位病人的门诊体征被写进新病人的 `editData`。读卡结果本身**不带就诊号**（只有 `bingRenId / jiuZhenKh / dto_GY_BingRenXx`），所以就诊号只能来自列表行，必须以「读卡病人 = 选中行病人」为前提。
- 修复范式：判定抽成 `utils/tongBuBingRenXx.js` 的 `canSyncBingRenXxByCurrentRow(currentRow, duKaXx)`（`currentRow` 存在、`currentRow.jiuZhenId` 非空、`duKaXx.caoZuoZt===1`、`String(bingRenId)` 相等），新旧 `yuJianBaoGao*.vue` 共用；与 `handleChange` 内既有的 `editData.jiuZhenId` 赋值口径一致。
- 参数值格式坑：`updateEditData` 用 `csFields.includes(field.toLowerCase())` 比对 `tiWen/maiBo/huXi/shouSuoYa/tiZhong/xueTang/xueYangNd/xinLv`，所以参数值必须是 `|` 分隔的**英文驼峰字段名**（如 `tiWen|maiBo|huXi|shouSuoYa`），写中文名不生效。测试库常无此参数，可用客户端内存置值驱动同一代码路径复现。
- 触发条件（解释「不是每次都复现」）：左侧已选中带就诊号的行 + 该就诊有门诊体征 + 参数已配置；不先点行（`currentRow` 为空/无就诊号）不会走同步分支。
- 复现/验收配方：151 登录「急诊预检分诊」，`vm.queryParams` 放宽日期 → 选中带就诊号的行（如 `bingRenId=1546446/jiuZhenId=158968`）→ 用 `.card-reader` 输入框读另一位病人卡号 → 看是否发出 `getTiZhengXxByJiuZhenId?jiuZhenId=<上一位>`；修复后应为 0 条，而读**同一病人**的卡仍按该行就诊号发起。数据库侧 `df_lc_menzhen.zj_jiuzhentzxx` 是门诊体征（按 `jiuzhenid`），`mz_yujianfz` 是预检记录。

## 新旧版预检报告识别（客户现场可能只开旧版）

- 旧版 `yuJianBaoGao.vue`（路由 `/yuJianFenZhen`）：体征字段**硬编码**，标签固定为 体温/心率/呼吸/血压/体重/**血氧浓度**/血糖/**Pupils**/身高/AVPU/RTS评分/MEWS评分/**疼痛分级**/创伤标志，且**没有「生命体征与评分」标题**；体征输入框直接 `v-model="editData.tiWen"` 等，所以写 `editData` 就会显示。
- 新版 `yuJianBaoGaoNew.vue`（`/yuJianFenZhenNew`）：体征由配置化数据项目 `tiZhengTypes` 渲染（标签随医院配置，例如 血氧饱和度/右瞳光反/左瞳光反），有「生命体征与评分」标题与病人评估表单设置；输入框绑 `shuJuXm.items[0].shuZhi1`，写 `editData` 不一定可见但会参与保存与 MEWS 计算。
- 判断客户跑哪版：比对截图里的体征标签集与是否有「生命体征与评分」；**判定结论要写进 PRD**，同型缺陷按 DFHIS-32677/32793 先例新旧同改。两版共有 `handleChange`、`clearYuJianXx`、`updateEditData` 结构。

## 不要做的事

- 不把病种 join 进病人列表主查询。主查询保持 `getJiuZhenHzWeb`，病种按就诊 ID 分批另取。
- 不新增参数、不改表、不改村医工作站副本、不改医共体主应用。