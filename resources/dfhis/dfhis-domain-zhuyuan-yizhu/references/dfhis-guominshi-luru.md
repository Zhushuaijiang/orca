---
name: dfhis-guominshi-luru
description: 处理 DFHIS 过敏史录入与下游校验时使用。覆盖 df-web-main 的 guoMinS 弹窗、按过敏源或药品目录录入、首条记录录不上、jiLuLy/jiluly 来源和 yaopinid 含义、门诊和住院药物过敏提示与禁开、过敏史药品目录数据集，以及病案首页 v_basy_bingrengms 导入和同步患者过敏史。触发词包括过敏源、过敏原、药物过敏、editGms、getListBaSyDrGms、来源 4、过敏拦截漏判、严禁优先。
---

# 过敏史录入、医嘱校验与病案同步

来源 DFHIS-33285（2026-11-20 至 21，过敏史按药品目录录入），涵盖医嘱拦截和病案同步的多轮修复。验证范围见第 8 节。

## 1. 组件归属：唯一活体在 df-web-main 壳

- 弹窗真身 = **df-web-main 壳** `src/components/base/guoMinS/index.vue` + `mixins/init.js`；由患者横幅 `patient-info.vue` 触发 `loadDialog('guo-min-shi')`（点击处理器方法名 `editGms`）。
- `df-web-zhuyuanysz`、`df-web-zhuyuanhsz` 各有一份同名 `guoMinS` 副本，均为**死代码**：hsz 的 App.vue 引用已注释，ysz 仓内 0 引用。改过敏史弹窗不要改这两个仓。
- 归属判定法：先 grep 谁 `loadDialog` / import 了 `guoMinS`，再看该引用是否被路由或事件真正触达；"同名文件在业务仓"不等于业务仓所有。

## 2. 记录来源和药品标识

| `jiLuLy`（数据库 `jiluly`） | 含义 |
| --- | --- |
| 1 | 皮试输液 |
| 2 | 病区护士站 |
| 3 | 手工过敏源（原「手工」） |
| 4 | 手工录入药品目录 |

- `jiLuLydict` 是 `init.js` 的前端字典。新增来源时同时更新 `gy_bingrengms.jiluly` 列注释。`canEdit` 将来源 3、4 纳入手工记录，并校验创建人为当前用户。
- 药物过敏记录中，来源 3 的 `yaoPinId` 存过敏分类码，来源 4 的 `yaoPinId` 存 `gy_yaopinmc.yaopinid`。来源 4 按药品名称维度录入，无价格 ID 或规格 ID 依赖。新增来源时，按来源逐一核对读写、病案导入与同步、医嘱过敏校验对同一字段的解释。
- `POST /gy-bingrenzsy/bingRenGms/saveList` 由壳内 `@/apis/bingRen` 调用。已审版本的 `BingRenGmsServiceImpl.saveList` 无来源白名单，按 `dtoState` 设置审计字段后 `saveAll`，可接收来源 4。修改前在目标分支复核。

## 3. 病案首页导入

- `bingAnShouYeNew` 中，导入参数 `1` 自动导入，`2` 提供手动导入入口。两者经 `getGuoMinListByBingRenIds` → `/gy-bingrenzsy/bingRenXx/getListBaSyDrGms` → `v_basy_bingrengms` / `v_basy_bingrengms_sg`。
- 两视图第一支用 `jiluly IN ('3','4')`，保留 `zuofeibz=0`、`yaopinid AS guominywfldm` 和 `yaopinmc AS guominywflmc`，透传原 `jiluly`。第二支沿用各自取数条件，普通视图按规格取分类码，`_sg` 仍对来源 1、2 输出 `-9999`。两个派生分支统一投影 `'3'`，使原先等价的行仍可被 `DISTINCT` 合并。新增 `jiluly` 放在两视图末列。视图属主为 `df_bingrenzsy`。[数据变更 SQL](../dfhis-data-change-sql/SKILL.md)
- `df-mic-bingrenzsy` 的 `SELECT *` 和 `BeanPropertyRowMapper` 将 `jiluly` 映射到共享 `DTO_V_Basy_BingRenGms.jiLuLy`。`df-web-zhuyuanysz` 的病案首页在空列表初始化和已有列表追加两处分支均携带来源。验收读取实际药品 ID、名称和来源。

## 4. 同步患者过敏史

- **仅放宽视图筛选会漏掉回写语义。** 旧版导入 DTO 丢了来源，【病案首页_过敏史同步患者过敏史】为 `1` 时 `BingAnSyController` 将新增记录统一组装为来源 3。`BingRenXxServiceImpl` 先查视图，按患者、ID、名称消重，原目录记录仍有效时会掩盖这条缺口。导入后原记录作废或换药，旧键消失，进入新增分支就会把具体药品 ID 当分类码写回。
- **来源随病案行保存。** 从视图、共享导入 DTO、前端病案行传到共享 `DTO_ZY_BA_GuoMinShi.jiLuLy`，并映射到可空的 `zy_ba_guominshi.jiluly`，覆盖保存后重开的场景。`df-mic-jj-zhuyuan` 的 `BingAnSyController.buildGmsFromBaGms` 对来源 `'4'` 保留来源和药品 ID，其余来源及旧数据缺值按 `'3'` 处理。编码为 `-9999` 的手输项仍在调用处跳过。
- 现场回归同时覆盖原目录记录仍有效时的消重、病案导入后原记录作废或换药时新增行的来源，以及旧记录缺来源时的回退。发布先应用视图和表结构变更，再发布共享 `mic-gy-bingrenzsy-api`、`mic-jj-zhuyuan-api`，重建并部署 `df-mic-bingrenzsy`、`df-mic-jj-zhuyuan`，最后发布病案首页子应用。在消费方实际解析的制品中核验 `getJiLuLy`，旧快照会静默丢字段。[共享 API 契约](../dfhis-shared-api-contract/SKILL.md)

## 5. 药品目录数据源

- 查 `df_yaokufang.gy_yaopinmc` 的 `yaopinid`、`yaopinmc`、`shuruma1/2`，条件为 `zuofeibz=0 AND yaopinlx IN ('1','2','3')`。目录按药品名称和输入码筛选。「药库房字典_药品名称产地」是含卫材的规格维度数据集，直接复用会混入卫材或把规格 ID 当作药品 ID。
- 种子配置复用「基础公用_过敏史」的形状。`df_zhushuju.gy_dongtaifwpz` 配置数据集名、`fuwumc='ykf-jichuyw'`、`fuwudz='/DongTaiCx/getList'` 及 SQL 的 `[WHERE]` 占位。`df_zhushuju.gy_dongtaitjpz` 配置 `fuwutjmc='所有'` 和显示列。以 `INSERT ... SELECT ... WHERE NOT EXISTS` 幂等写入。
- 目录通过独立的 `getShuJuList` 调用加载。下拉列表接入、失败响应、`search_path` 与缓存口径见 [动态查询下拉](../dfhis-dongtaicx-dropdown/SKILL.md)。

## 6. 录入方式与行状态

- 弹窗单选 `luRuLx` 默认「按过敏源」。新行按当前方式初始化。目录行使用 `jiLuLy='4'` 和 `guoMinLx='1'`，据此渲染目录下拉。切换方式时保留已录行，直接切换。
- **首条目录录入**。无历史记录时 `init.js` 会先建来源 3 的空白行，`addRow` 又先 `validateAll()`。仅在 `addRow` 中按 `luRuLx` 设来源会让用户卡在默认必填行。切到目录时可将未填写、未保存的占位行初始化为目录行。回归从空列表切换后直接选第一条药品。
- **目录行改过敏类型**。只切换编辑器会让非药物行带上旧 `yaoPinId`、目录选中对象和来源 4。类型切离药物过敏时清除目录关联，归到手工来源 3，并检查保存报文、重开回显和病案导入的数据。
- **切换方式只还原本次转换且仍空白的行。** `muLuRowConverted` 每次重建表时复位。切回来源方式前检查该标记、名称和药品 ID 仍为空、类型仍是自动设定的药物过敏，再恢复默认 `jiLuLy='3'` 和空类型。用户手动改过类型也保留。`formatSaveData` 只归一来源 4 的非药物过敏，生成新对象，保留原表状态。结构回归以弹窗初始化后的 `tableData` 为对照。无历史记录时，`preTableDataStr` 在生成占位行前取值 `[]`，验证保存和关闭提示需走实际按钮与校验逻辑。
- 脚本或组件需写入过敏源列时，用 `columns.find(c => c.label === '过敏源').prop` 取得实际字段名。

## 7. 医嘱过敏提示与禁开

- 新增来源或改变 ID 含义时，从住院单开、组套和门诊的实际入口核对校验。旧实现对来源 3 比分类码，其余按规格 ID 匹配，会漏掉只存 `yaoPinId` 的来源 4。核对目标分支或部署产物是否含对应守卫。
- **先判严禁，再询问。** 同药多条来源 4 记录要收集全部命中项，再和原有匹配项一起判定。取首条、循环内先确认后 `break` 或在来源分支提前处理 Promise，都会让后续严禁记录失去优先级。
- **住院单开 `yaoPin.js`。** `muLuHits` 按药品 ID 收集并入规格查询结果，询问前用 `matchedAnyForbidden` 扫描。规格查询返回空时先归一为空对象，保留 `shuJuLy` 16/14 的既有豁免。
- **住院组套 `taoCan_yaoPin.js`。** 用 `gmsMuLuList` 收齐目录命中，和分类命中合并，优先取严禁。规格回查保留在无分类码的原分支。目录或分类已产生同药询问时，合并规格询问，仍保留规格严禁结果。
- **门诊 `mengZhenCommonHelper.js`。** `stepOfGuoMinYaoWu` 汇总规格、来源 4 药品 ID 和来源 3 分类码三类命中。规格比较前检查记录有 `guiGeId`，防止两边均缺规格时误命中。命中严禁先结束 Promise 并拦截，其余组合最多询问一次，确认、取消和无命中都要结束 Promise。
- 回归覆盖同药不同规格、同类另一药、来源 1/2 规格、来源 3 分类、同药两条来源 4 首条可询问而次条严禁、来源 4 可询问与来源 3 严禁并存、规格为空以及组套询问去重。同药严禁时断言该药的询问次数为零。主索引读取按名称去重，另核对同名不同 ID 或来源的记录能否到达校验。

## 8. 验证边界

- 真实目录验收核对有效药品类别、卫材排除及名称或输入码过滤。实际点选后核对保存报文中的来源、药品 ID、名称和重开回显。病案首页导入与同步分别按上文两条链验证。
- 数据集尚未配置时，可按请求体中的数据集名替换单个响应，验证目录数据和组件回填。取证方法见 `dfhis-e2e-reuse` 的「df-x-table 编辑单元格与壳级弹窗触发」。[E2E 复用](../dfhis-e2e-reuse/SKILL.md)
- DFHIS-33285 第五轮证据包括控制器定向 JUnit 12 项、RowMapper 列映射探针、真实源码切片中的病案导入 8 项和医嘱校验 29 项，以及视图查询的只读差分。此前壳 E2E 覆盖模拟接口和组件回填。共享库迁移、真实点选保存、病案导入后同步往返及部署后的子应用需现场验收。证据索引见 `DFHIS-33285/CONTINUITY.md` 第五轮。

## 关联

- `dfhis-dongtaicx-dropdown`：动态查询数据集/显示列/缓存机制。
- `dfhis-data-change-sql`：视图替换、列注释、数据集种子的写法与门禁。
- `dfhis-e2e-reuse`：壳 + 本地 dist 栈、组件事件触发与表格编辑取证。
- `dfhis-patient-header-zy-merge`：患者横幅（患者头）字段与合并口径。
