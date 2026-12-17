# 门诊医生站套用药品组套报「没有对照疾病[]」（DFHIS-33432）

来源：DFHIS-33432（2026-12-04，广丰区人民医院）。
触发词：没有对照疾病[]、没有对照疾病、组套套用报错、套用组套、药品组套、规定病种、慢病对照、慢病药品对照目录、icd10List、guiDingBzBh、generateXiChengCf、StepOfManTeBingValidate、getYaoPinSxXxbyJiaGeIdList、getListYaoPinSxXxbyJiaGeId、YaoKuFangYwCxImpl、normalizeIcd10List、yaoPinSxKey、winbff-yaokufang。

## 1. 场景与现象

- 门诊医生站套用含药品的组套时，调用 `winbff-yaokufang/yaoKuFangYwCx/getYaoPinSxXxbyJiaGeIdList` 报「没有对照疾病[]」（中括号里是空的），栈顶落在 `YaoKuFangYwCxImpl#getYaoPinSxXxbyJiaGeIdList` 的「医保限制用药目录查询结果为空」分支。
- 三个条件叠加才出现：组套套用路径 + 医保患者（`yiLiaoBxId` 非空）+ 启用参数【公用_是否启用院内门诊慢病药品对照目录】。手动单条开立路径（`mengZhenCommonHelper.js`、`cmpXiChengCfNewTemp.vue`、`cmpCaoYaoCf.vue`）早已过滤空串，所以表现为“单独开药正常、套用组套才报错”。

## 2. 根因（前后端各一半）

- 前端 `df-web-menzhenysz/src/assets/mixins/mengZhenCommonHelper.js`：`generateXiChengCf`（组套套用）对空规定病种编号直接 `(guiDingBzBh || '').split(';')`，得到 `[""]`；`StepOfManTeBingValidate` 同样写法，且原来仅凭字符串非空就触发慢病校验。API 封装 `src/apis/winbff-yaokufang/index.js` 未清洗 `icd10List` 就放进请求体。
- 后端 `df-bff-yaokufang` 的 `YaoKuFangYwCxImpl`：`getYaoPinSxXxbyJiaGeIdList` 与 `getListYaoPinSxXxbyJiaGeId` 只用 `CollectionUtil.isNotEmpty(icd10List)` 判非空，`[""]` 被当成“需要慢病目录对照”，带空病种编码查目录得到空列表后误拦截。
- 同一文案「没有对照疾病[]」覆盖两个分支：目录无结果（本单）与逐药价格 ID 未匹配（DFHIS-32339 已修的旧分支）。排障先看栈顶行号落在哪个分支，不要凭文案直接判成价格 ID 错配。

## 3. 错误做法 / 正确做法

- 错误做法：只在前端某一条开立路径补过滤；或只改后端忽略空串（前端缓存键仍漏维度，会继续拿到串味的缓存）；或按文案去改价格 ID 匹配逻辑。
- 正确做法（已交付形态，前后端同时收口）：
  - 后端新增包级静态方法 `normalizeIcd10List`（过滤 null 与空白串、trim、保序去重），两个入口统一以清洗后的 `effectiveIcd10List` 决定是否查慢病目录、构造 `req.setYiBaoJbDmList`、拼接错误提示里的药名。
  - 前端在 `src/apis/winbff-yaokufang/index.js` 新增并导出同名 `normalizeIcd10List`，在 `getYaoPinSxBatchKey`、`getYaoPinSxXxbyJiaGeIdListV2`、`getYaoPinSxXxbyJiaGeIdV2` 统一清洗，保证请求体绝不发 `[""]`；`generateXiChengCf`、`StepOfManTeBingValidate` 改用它。
  - 组套属性缓存键 `yaoPinSxKey` 补上 `icd10List` 维度，并用 `slice().sort()` 代替原地 `sort()`（原地排序会改掉调入的数组）。

## 4. 证据与边界

- 交付：`df-bff-yaokufang` `1b5fff86d0dab55e3aae6b9bf5dc821f2c82d4cb`、`df-web-menzhenysz` `f54f40a3933c5b4407da2b8e4b5776650350d4a0`（均 `feature-DFHIS-33432`，基于 `RC_2.16.1_250514`）；无数据变更 SQL。
- 验证：后端 `YaoKuFangYwCxImplTest` 17/17（JDK 8 + Gradle 6.8.3 离线，含 bootJar）；前端 `tests/unit/yaoPinSxIcd10List.spec.js` 7/7 + 生产构建通过。
- 边界：未做页面端到端实测（`runtime_ui: not_verified`）。测试环境需按同一就诊条件与组套复验：普通处方（无规定病种）单药/多药套用不再误报；真实慢病处方按有效病种逐药校验，已对照放行、未对照仍拦截。
- 本条依据工单目录 `delivery-comment.txt` 整理，未独立回读远端分支与云效状态；源码行号以 RC 基线为准，后续可能漂移，定位时按方法名找。
