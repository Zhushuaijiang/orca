---
name: dfhis-maternal-infant-bed-markers
description: 处理 DFHIS/HIS 住院床位可视化看板、病区护士站床位牌或在院病人列表的产妇/新生儿标识、母婴关系、多胎性别图标、标识配置位置及底部筛选人数时使用。覆盖 gy_chuangweipaibs 配置与 BiaoShiLxEnum 枚举缺口、zy_yingerxx 批量查询与取消住院数据边界、独立婴儿床卡识别、逐婴性别的 DTO/契约归属（agg 本地扩字段免改 df-his-api）与 jiSuanFs 底部统计口径；来源 2026-11-02 静态取证 + 2026-11-03 DFHIS-33001 口径核实（代码+152 只读库）。
---

# 住院床位牌的母婴标识与筛选口径

**证据等级**：2026-11-02 需求归档截图与代码静态核对；2026-11-03 完成 DFHIS-33001 口径核实（df-web-zhuyuanhsz/ysz 两前端 + df-agg-chuangweigl/df-his-api 代码 + 152 只读库字典与样本），5 个拍板问题已发云效进展评论 id=24032306。仍 blocked：无业务裁决、未编码、未运行验收，类型 14 未上线。以下「现状」可作排查入口，不能当作业务规则已定。

## 页面和配置

- **场景**：客户名/工作流写“医共体”，需求却指向医院端病区护士站床位牌。**错误做法**：据客户名改 `df-ygt-main`。**正确做法**：核路由 `/bingRenLieBiao` → `df-web-zhuyuanhsz/src/pages/bing-ren-lie-biao/index.vue` → `src/components/ChuangWeiPai/`；服务端查 `df-agg-chuangweigl` 的 `ZhuYuanChuWeiSupport`。HIS/YGT 分类的通用规则见 `ygt` 技能《Project Routing Gate》。
- **场景**：新标识同时要进床位卡、在院病人列表、底部筛选。**错误做法**：只用“显示位置 2”就预期底部筛选出现。**正确做法**：先核 `ChuangWeiPai/utils/funcs.js` 的 `groupChuangWeiPaiBs`：位置 1 → `showInCard` + `filter`，位置 2 → 仅 `showInCard`，位置 3 → 仅 `filter`；床卡和列表都取 `showInCard`（`children/Main.vue`），底部筛选取 `filter`。本次需求示例 SQL 的位置 2 只能覆盖卡/列表，筛选还需要位置 1 或 3 的配置/方案裁决。
- **场景**：产妇多胎逐婴展示，同时筛选区显示人数。**错误做法**：把婴儿图标个数累加成人数或直接沿用按条计数，或在写"一个产妇算1"时另做前端去重。**正确做法**：区分"展示几个婴儿"和"匹配几名产妇"；现有 `children/Main.vue` 的 `bsNumbers` 对计算方式 `jiSuanFs='1'` 按匹配病人行累加 1，`'2'` 按该行 `shuLiang` 累加；床位行 SQL 本身按病人一行（婴儿不单独产生床位行），所以 `jiSuanFs='1'` 下"一个产妇算1"由数据模型天然满足，无需额外去重。验收双胎一名产妇时须分别核逐婴图标和按产妇计 1 的筛选口径。独立婴儿床卡的自身标识与产妇床卡的逐婴标识是两个展示对象，先对照父子需求分别验收。
- **场景**：以为把类型 14 种子 SQL 插进 gy_chuangweipaibs 就能亮标。**错误做法**：只发种子行就等效果、或预设枚举有 else 兜底。**正确做法**：前端 `BiaoShiLxEnum` 现只有 1/2/3/4/5/9/10/11/13，**无 14 分支也无 else 兜底**——只插种子行不显示也不报错；上线必须前端枚举/渲染加 14 + 种子行配套（种子行截至 2026-11-03 未插入已核环境）。配置表在 152 只读通道位于 `df_zhushuju` schema（`df_jichusj` 无此表）。

## 契约与 DTO 归属

- **场景**：床位牌要逐婴显示性别（男蓝女粉），担心必须改共享契约 df-his-api。**错误做法**：直接动 df-his-api 或假设所有床卡字段都来自 mic 契约 DTO。**正确做法**：床卡行 DTO（`DTO_ZY_ChuangWeiPai`，含 yingErSl/biaoShiXxList）与标识 DTO 都是 df-agg-chuangweigl `agg-zhuyuancwgl-service` 的本地 model，逐婴性别字段在 agg 本地扩即可，不需要改 df-his-api；婴儿数据取契约现成批量接口 `getListYingErXxByMuQinIdList`（mic-jj-zhuyuan），调用方 df-bff-lingchuangzy/bingan/binglizk 在签名不变时不受实现改动影响。

## 婴儿记录的数据边界

- **场景**：按母亲住院 ID 批量取婴儿，用来决定床卡标识。**错误做法**：把查询结果直接当“已出生且有效的婴儿”，或把婴儿独立入院关联非空当出生的必要条件。**正确做法**：核 `df-mic-jj-zhuyuan` 的 `YingErXxServiceImpl.getListYingErXxByMuQinIdList`（当前只调用 `findAllByMuQinZyIdIn`，没有出生/有效状态谓词）；同仓 `ZyYingErXxDslRepositoryImpl.quXiaoZy` 会按母亲住院 ID 清空独立入院关联、建档日期与建档人，记录仍可在上述批量查询中返回。制定有效性过滤前，结合现有业务写入链与只读样本核对取消住院、未建档、缺出生日期、重复记录及未知性别；不能凭这两个方法推定产品口径。
- **场景**：写"已出生且有效"过滤或按性别渲染图标。**错误做法**：在 zy_yingerxx 找作废标志列，或把 xingbie 当必填、把查询结果直接当"已出生且有效的婴儿"。**正确做法**：zy_yingerxx PK=bingrenzyid，xingbie **可空**（1男/2女，未知性别是真实数据态），**无作废列**——作废语义即上条 `quXiaoZy` 清字段，行仍可被批量查询返回；有效性过滤候选字段：`yingerbrlbxsbz`（列表显示标志）或"母亲仍在院"，去重按 bingrenzyid。
- **场景**：区分独立婴儿床卡（婴儿自己住院）与产妇床卡。**错误做法**：另找婴儿床位表或新表达。**正确做法**：独立婴儿 = zy_bingrenxx.yingerbz=1 中 `muqinzyid` 非空的在院病人行——建档转病人时把母亲住院 ID 写入婴儿住院行；产妇床卡的逐婴标识靠同一 muqinzyid 关联 zy_yingerxx，两类卡共用一个关联键、展示上是两个对象。
- **待裁决（非现行规则）**：独立婴儿卡右上角标识是否受拟新增类型 14 的同一配置控制；哪些婴儿算已出生且有效，未知性别如何展示。2026-11-03 已把 5 个拍板问题（控制范围/有效判定/未知性别/统计对象/婴儿卡自身标识，各附代码现状与两案改动量级）发至云效 DFHIS-33001 进展评论 id=24032306；实现前先取该评论的拍板结论并更新需求合同。

关联：同一住院病人列表的 VTE 列/床位牌展示入口见 `dfhis-bingrenlb-vte-display`；跨服务新接口的共享契约归属见 `dfhis-shared-api-contract`。
