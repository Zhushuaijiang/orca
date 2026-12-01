---
name: dfhis-guahao-scheduling
description: >-
  DFHIS 门诊挂号排班与候诊号源口径。用于挂号时间设置、候诊时间（快速/分区）、今日排班生成号源、
  候诊从 0 点累计、开诊取错、mz_guahaopb/mz_guahaosj/mz_houzhensjsz、DFHIS-32208/31808、
  SP18 与 SP19 对照、急诊预检分诊自动加号、挂号处理页停诊标识。触发词：预检分诊加号、daiJiaHao、biaoZhiWei4、急诊分区 10057、加号单、待收费挂号、
  停诊标识、停诊不能挂号、已停诊、shangWuTzBz、xiaWuTzBz、getPaiBanListByJiaGeTxV2、GuaHaoPbStopPolicy、挂号预结算校验失败、无号(停诊)。
---

# DFHIS 门诊挂号排班候诊

权威口径以本文件为准。排班号源从 0 点累计、开诊取错、分区串星期时先读本技能，再对代码。

## 业务链路（先配三样，再生成当天号）

1. **挂号时间设置**（`mz_guahaosj`，业务常口误成 `mz_guahaosjsz`，库中无此表）  
   各号别上午/下午/晚上几点开诊、几点停诊。这是门诊真正的开门、关门时间。
2. **候诊时间设置**（`mz_houzhensjsz`）  
   - **快速**：只配间隔分钟和每格号数。号源从**开门时间**往后累加。  
   - **分区**：直接划时段和号数（如 08:10-09:00）。按**星期**生效，星期三不能套到星期四。  
   参数「挂号/预约_上下午晚上区分时间」把一天切成上午/下午/晚上。  
   **0 点可以是挂号时间设置里的真实开诊**（急诊或普通门诊），不能一律当脏数据丢掉。错误是用错了来源：用候诊/班次切分去改开门，而不是用 `mz_guahaosj`。
3. **周排班 / 特殊排班**  
   哪位医生、哪个科室、哪天限几个号。生成今日排班时，把挂号时间的开闭诊抄到当天排班（`mz_guahaopb`）。
4. **生成今日排班号源**（`mz_guahaopbhzsj`）  
   保存或自动生成今日排班时：写出当天排班 → 按科室/医生/星期取候诊 → 给每个号写就诊时段。窗口挂号、预约、叫号都读这份号。

## 号源怎么切（SP19 当前：`release_2.15.3_SP19_tag_260830` `f0d5618ae`）

- 开诊配置只有两层：有 `mz_guahaosj` 用它（含 00:00）；没有才用时令。`JinRiPbServiceImpl` 把开闭诊抄进 `mz_guahaopb`。排班是业务数据，不是配置。  
- **快速**：`getHouZhenSjPeiZhi` 返回当前星期；`adjustBySettings` 先滤 `peiZhiMs==1`，快速不改开门。`setHouzhensjsz` 把排班开闭诊写到**副本**；`HouZhenHaoYuanGenerator` 从排班开诊按间隔累加。  
- **分区**：只取当前星期；分段用自身起止再裁到开闭诊窗口；分段开始更早时 `adjustBySettings` 可拉早排班开诊。  
- 生成前 `copyHouZhenSjSz`，禁止把副本上的开闭诊脏写回 `mz_houzhensjsz`。

## 表

| 表 | 业务含义 | 不要当成 |
|---|---|---|
| `mz_guahaosj` | 开闭诊配置 | 班次切分参数 |
| `mz_guahaopb` | 当天排班业务数据；开诊从挂号时间或时令抄入 | 不是开诊配置；不要用候诊/班次切分覆盖 |
| `mz_houzhensjsz` | 快速间隔或分区时段 | 快速 `kaiShiSj` 不能代替挂号时间开诊 |
| `mz_guahaopbhzsj` | 每个号的就诊时段 | — |

## 生成代码落点

`FuZhenYuYueServiceImpl.insertGuaHaoPbHzSjByPb`（SP19）

1. `getEffectiveHouZhenSettings`：医生+科室+星期，逐级降到科室+全部星期。  
2. `getHouZhenSjPeiZhi`：分区 = 当前星期且同修改时间；快速 = `return selectedWeek`。  
3. `copyHouZhenSjSz`：后面只改副本。  
4. `adjustBySettings`：先 `filter peiZhiMs==1`，只有分区可拉早排班开诊。  
5. `setHouzhensjsz`：快速写排班开闭诊到副本；分区保留自身时段。  
6. `determineStartTime`：排班开诊非空就用（含 00:00），否则时令。  
7. `HouZhenHaoYuanGenerator.generate` → `mz_guahaopbhzsj`。

## 排障（合入后号源异常）

当前生成路径以 SP19 `f0d5618ae` 为准，不要按已过时的 hotfix（`applyGuaHaoSjOpening` / 快速 allWeeks）去改。

**关键方法论：合入后出问题，先对最后一个好的 SP 和出问题的 SP 做主路径 diff，不要只看需求号那一次提交。** 本次 32208 自己只修分区串星期，0 点累计是同包 31808 `adjustBySettings` 改错层造成的。

1. 先对 **当前 SP19** 读 `insertGuaHaoPbHzSjByPb`：有没有 `copyHouZhenSjSz`，`adjustBySettings` 是否先滤 `peiZhiMs==1`。  
2. **31808** 曾对所有模式 `adjustBySettings`，快速候诊 `kaiShiSj`（常为班次切分 00:00）会拉开诊。`f0d5618ae` 改为只处理分区，并 copy 防脏。  
3. **32208** 只保证分区取当前星期。  
4. `mz_guahaopb` 不是开诊配置；开诊来自 `mz_guahaosj`，没有才用时令。  
5. **改错层不等于修好**：只改「取哪套候诊配置」、不改累计起点，现场还是从 0 点排。必须确认累计起点来自哪张表。

## 交付前自查

- [ ] 挂号时间 08:00 时快速首号不是 `00:00-00:20`；挂号时间就是 00:00（急诊或普通门诊真实配置）时允许从 0 点排  
- [ ] 区分「挂号时间 00:00」（合法开诊）与「班次切分 00:00」（班次分界，不是开诊）——两者值相同，意义完全不同，不能互换来源  
- [ ] 分区：08:10-09:00 / 09:00-10:00 切开，不串星期  
- [ ] 快速不把候诊/班次切分 00:00 写进排班开诊；分区才允许拉早  
- [ ] 生成号源后 `mz_houzhensjsz` 上的用户配置时间没有被排班开闭诊冲掉  

## 经验教训（来自 DFHIS-32208）

1. **合入后出问题，先 diff 好/坏 SP 主路径**：不要只看需求号那一次提交。本次 32208 只修分区串星期，真正把开诊拉成 0 点的是同包 31808 `adjustBySettings` 改错层。  
2. **两个 00:00 要区分**：  
   - 挂号时间 `mz_guahaosj` 的 00:00 = 急诊/普通门诊的真实开诊，合法，号源从 0 点排。  
   - 班次切分参数的 00:00 = 上下午分界，只表示「0 点起算上午」，不是医生开诊，不能用来改开门。  
3. **改错层不等于修好**：只改「取哪套候诊配置」而不改累计起点，现场依然从 0 点排；必须追溯到累计起点来自哪张表。  
4. **无 `mz_guahaosjsz` 这张表**：业务常口误，库中只有 `mz_guahaosj`。  

## 急诊预检分诊自动加号（DFHIS-32508）

预检分诊识别到需加号患者时自动挂号，复用 32494 已交付的加号端点 `POST /winbff-guahaosf/GuaHao/daiJiaHao`：

- 分区字典 DAIMALB=10057（急诊分区）；**BIAOZHIWEI4=2 走加号不结算**（=1/空走原 biaoZhiWei2 模式）；默认排班取分区 BIAOZHIWEI3。
- 落库：mz_guahao 写 `jiahaobz=1`、`daiguahaobz=1`，mz_feiyong 待收费（收费方式 24），**不占公共排班号源**。
- 加号单单据对象名取参数【挂号_加号单单据对象名称】（空则不打印不阻断）；`shangXiaWWsBz` 按参数【挂号_上下午晚上区分时间】计算。
- 前端 df-web-pishisy `src/pages/yuJianFenZhen/utils/jiaHaoHelper.js`（isJiaHaoMode/buildDaiJiaHaoCanShu/buildJiaHaoDanData）；**新旧两版页面 yuJianBaoGaoNew.vue / yuJianBaoGao.vue 必须同步接入**（双入口漏改是本域常见返工形态）。

## 挂号处理页停诊标识与结算前置拦截（DFHIS-32857，2026-10-22 已交付）

窗口「挂号处理」选含停诊排班的科室点结算，直接弹原始报错「病人id{...},挂号预结算校验失败: 当前排班下午已停诊，不能挂号」（塔城人民医院提出）。链路事实（RC_2.16.1_250514 已验证）：

- 前端仓 `df-web-guahaosf`：排班卡片 `components/paiBanCard.vue`、排班数据构建在挂号处理 index.vue、结算弹窗 `dialog/jieSuan.vue`（checkGuaHao 校验链）——卡片无停诊标识、结算前无停诊前置拦截，是纯前端可修的位置。
- 列表接口 `/jj-guahao/paiBan/getPaiBanListByJiaGeTxV2` **不过滤停诊**（"全部"与"有效排班"均只按号源过滤），且 `DTO_MZ_GuaHaoPb` 已下发 `shangWuTzBz/xiaWuTzBz/wanShangTzBz` 停诊标志——加标识/前置拦截不需要动后端与契约。
- 报错链：mic `GuaHaoPbStopPolicy` 抛「当前排班<时段>已停诊，不能挂号」→ BFF `guaHaoYjs` 包装成 `病人id{...},挂号预结算校验失败: <原文>` 前端直出；排障时认这个前缀即知是后端校验原文透出，不是前端拼接文案。
- UI 口径先例：排班维护页 `jiChuSz/paiBanWh/children/guaHaoPb.vue` 用「无号(停诊)」文案，窗口侧新增标识保持一致。
- 已交付落点（`df-web-guahaosf` 分支 `feature-DFHIS-32857`，提交 `6d7e730`，基于 `origin/RC_2.16.1_250514`）：
  - 新增 `src/pages/yeWuGn/guaHaoSf/js/tingZhen.js`：`isPaiBanTingZhen(paiBan, shangXiaWuWsBz)` 按当前班次取 `shangWuTzBz/xiaWuTzBz/wanShangTzBz`，兼容数字 `1` 与字符串 `'1'`。
  - `paiBanCard.vue`：当前班次停诊时 header 显示红色「停诊」角标（`.header-right-tz`、弱化 class `card-class-tz`），卡片仍可点选，不改变选中/取消行为。
  - `guaHaoSf/index.vue`：排班加载时标记停诊；`checkGuaHao` 在预结算请求前拦截，提示「当前排班<上午/下午/晚上>已停诊，不能挂号」，不再透出 `病人id{...}` 前缀。后端 `GuaHaoPbStopPolicy` 保留为并发/排班过期时的兜底，不删。
- 验证口径：`tests/unit/guaHaoSf` 8 套件 38 用例通过（`DFHIS32857TingZhen.spec.js` 纯函数班次映射/真值兼容，`DFHIS32857PaiBanCardRender.spec.js` 用 @vue/test-utils 真实挂载断言角标与可点选）；lint、`yarn build` 通过；152 壳内灰挂 dist 实测真实停诊排班截图，提示无病人 id 前缀（灰挂方法见 `dfhis-ui-test-delivery` references/ui-execution.md）。
- 提交前还原 `public/config.json`：本仓 `yarn build` 会回写该文件，属于构建副作用，不要带进提交。
- 状态：2026-10-22 已推送并回写云效（开发测试），归档与证据在 `~/workspace/yunxiao/DFHIS-32857/`。

## 关联

- 重打开索引指针：`dfhis-reopen-lessons`  
- 窗口转诊后挂号查询科室显示（`jiLuLy=3` 就诊口径）：`dfhis-guahao-zhuanzhen-list`
- 来源：DFHIS-32208；SP19 当前提交 `f0d5618ae`
