---
name: dfhis-herbal-prescription-dose-consistency
description: 诊断、修改或评审 DFHIS 门诊草药处方贴数在费用主记录、费用明细、诊间结算、退费展示、退费/退药量纲和药房退药之间不一致时使用；覆盖 MZ_FEIYONG1/MZ_FEIYONG2.CHUFANGTS、先 1 贴后改 7 贴、申请退费显示旧贴数、药房“当前申请数量大于原发药记录出库数量”、按贴退费 q×N、menZhenTuiYao 入口换算边界、退药后可退数量校验、小数贴取整方向（toFixed 向上舍入导致多退）、收费可退量 QueryDSL 写法与旧 Hibernate 拒绝 CASE THEN 内乘法的运行时缺陷；也覆盖旧版 menZhenTf 真实入口、分次负行按原正行每帖量反解 -1/-6、menZhenTfYjs 预结算与 thirdPay 阻断时的交接边界，以及医生站多次退费后历史缺行、首次退费消失和 getKeTuiFeiJlV2 的收费与退费取数口径；也覆盖草药全退后退费记录贴数显示 -0、挂号收费门诊退费贴数列恒为 1；也覆盖草药分次全退（先退 1 贴再退剩余贴数）末次少退 0.01、报「结算1费用合计不等于费用2明细合计」时 chongZhiTuiFeiJe 的末次全退平账口径。
---

# DFHIS 门诊草药处方贴数一致性

来源：DFHIS-32406（2026-09-11）。现场 `MZ_FEIYONG1.CHUFANGTS=1`、`MZ_FEIYONG2.CHUFANGTS=7`：结算金额按 7 贴正确，退费/退药按旧主记录 1 贴失败。

## 已验证口径

- 费用类型 `feiYongLx=3` 为草药。金额、发药实物数量都以费用明细贴数 `MZ_FEIYONG2.CHUFANGTS` 为准。
- `MZ_FEIYONG1` 与 `MZ_FEIYONG2` 原先可独立落库。处方改贴数后，明细可能已是新贴数，主记录仍保留旧值。
- 最终结算入口 `df-mic-jj-menzhen` / `MenZhenSfJsApplicationServiceImp.menZhenSfJs` 必须在保存前按 `FEIYONGID` 统一草药主明细贴数：明细贴数唯一则回写主记录；同一费用出现多个非空贴数则阻止结算并提示刷新。
- 不要放宽药房“申请实际数量不得大于原出库数量”的库存校验。
- 不要把退费展示改成无条件读 `MZ_FEIYONG1`；该表正是错误来源。
- 历史脏数据发布代码不会自动修复。必须有唯一 `FEIYONGID`，且满足“草药、主记录旧贴数、全部明细新贴数”后再人工核验 `ROWCOUNT=1` 并 `COMMIT`。

## 按贴退费/退药量纲（DFHIS-32406 第二段，2026-10-21）

### 单位模型

- 草药 `MZ_FEIYONG2.SHU_LIANG`、`MZ_YIZHUFY.SHU_LIANG` 是**每帖数量 q**，不是总量；`CHU_FANG_TS` 是贴数 T；`JIE_SUAN_JE` 是每帖金额。
- 前端退费界面提交的是**整数贴数 N**；实际退药/退费数量 = q×N。

### 入口边界（本次最大返工点）

- 真实 UI 入口是 BFF `MenZhenBIngLiServiceImpl.menZhenTuiYao`（`df-web-menzhenysz` 的 `cmpTuiFeiSq.vue` 调 `/winbff-linchuangmz/menZhenBingLi/menZhenTuiYao`）。**N→q×N 只在这个入口做一次。**
- 错误做法：把换算放进 `menZhenTuiFei` / `menZhenTuiFeiList`。它们是旧 public raw 契约，还被 `df-web-yijigl`（医技）、`df-web-shoumagl`（手麻）调用；对已按实际量传的调用方会二次换算。
- 正确做法：先搜前端调用确定真实入口再动代码；入口换算后向下游一律传实际量，内部方法和旧 public 方法保持原合同、不再换算。
- 判断草药要用分支实际读取的字段：医嘱看 `yaoPinLx=="3"`；费用明细同时看 `xiangMuLx=="3"` 和 `feiYongLx==3`，只判断一个会漏。

### 下游口径

| 环节 | 口径 |
| --- | --- |
| 收费可退量 | `Σ(CASE WHEN feiYongLx=3 THEN shuLiang*COALESCE(chuFangTs,1) ELSE shuLiang END)`，保留原负交易/全退排除条件；QueryDSL 实现形态见下节 |
| 负数退费记录 | 存实际量 q×N，`chuFangTs=1`；金额按每帖金额×N，逐笔 `ROUND_HALF_UP(2)` 后再汇总 |
| 剩余正记录 | `shuLiang=q`、`chuFangTs=T-N`、保留每帖金额；q 无效或 N 不整除时失败关闭 |
| 药房领药出库 | `jiZhangLingYaoCkd` 用 `shenQingSl×chuFangTs` 算出库量；传实际量时必须 `chuFangTs=1`，且链路不得再乘 T |
| 前端 | 草药退费精度 0 位（整数贴）；批量 `daiTuiSl` 草药原样传；不得用单帖金额覆盖 BFF 返回的 `jieSuanJe/zongJe` |

### 收费可退量的 QueryDSL 写法（DFHIS-32406，2026-10-22 运行时缺陷）

- 场景：BFF `/api/winbff-linchuangmz/menZhenBingLi/getKeTuiFeiJlV2?jiuZhenId=...` 在 152 部署后返回 Hibernate `QuerySyntaxException: unexpected token: *`。
- 错误做法：用 `Expressions.numberTemplate(BigDecimal.class, "CASE WHEN {0} = 3 THEN {1} * COALESCE({2}, 1) ELSE {1} END", ...)` 直接拼乘法。该 JPQL 在 CASE THEN 内出现 `*`，本仓 Hibernate 5.4.12 HQL 解析器不认；Java 编译和纯字符串断言都能通过，只有真实解析/执行时才炸。若测试走 SQLQueryFactory/H2 原生 SQL，不经过 HQL 解析器，不能用来证明 JPA 路径可执行。
- 正确做法：因子只返回贴数，乘法放 CASE 外，再交给 `sum()`：

  ```java
  SimpleExpression<Integer> chuFangTieShu = new CaseBuilder()
          .when(fy2.feiYongLx.eq(3))
          .then(fy2.chuFangTs.coalesce(1))
          .otherwise(1);
  NumberExpression<BigDecimal> keTuiShuLiang = fy2.shuLiang.multiply(chuFangTieShu);
  ```

  生成 JPQL：`sum(mz_feiyong2.shuliang * (case when (mz_feiyong2.feiyonglx = ?1) then coalesce(mz_feiyong2.chufangts, ?2) else ?2 end))`。正负交易与全冲排除的 where 条件保持不变。
- 类型坑：`CaseBuilder.when(...).then(...).otherwise(1)` 返回 `SimpleExpression<Integer>`，不能声明成 `NumberExpression<Integer>`（编译报“不兼容的类型”）；声明 `SimpleExpression<Integer>` 即可传给 `shuLiang.multiply(...)`。
- 测试写法：断言 `sum(mz_feiyong2.shuliang * (case when` 与 `) then coalesce(mz_feiyong2.chufangts` 同时存在，并反向断言 `then *`、`* coalesce(` 不出现。注意 QueryDSL 会把 3/1 生成为 `?1/?2` 绑定参数，字符串断言不要写死字面量 `= 3` 或 `, 1)`。
- 验证边界：序列化断言只能证明形态，不能证明可执行。条件允许时用同版本 Hibernate（5.4.12）HQL 解析器跑一遍新旧形态，或部署后在真实入口复测；仅 4/4 单测绿不足以关闭此类缺陷。

### 小数贴的取整方向（2026-10-21 测试暴露）

- 场景：退费弹窗 `cmpTuiFeiSq` 的 `normalizeTuiFeiQuantity(row, value)`（约 597 行）对草药走 `formatQuantityByPrecision(num, 0)`，后者实现是 `Number(num.toFixed(precision))`（约 592-595 行）。
- 错误做法：直接接受 `toFixed(0)` 的结果。JS `toFixed` 按「远离零」舍入，2.7 得 `"3"`，即把「2.7 贴」变成「退 3 贴」，偏多退方向，属于资金安全缺陷。**注意 `formatQuantityByPrecision(num, 0)` 只是「保留 0 位小数」，不是截断**，复用它做整数贴必然多退。
- 正确做法（2026-10-22 已定案并落地）：草药分支显式 `Math.floor(num)`，非整数向下取整；非草药仍走 `formatQuantityByPrecision(num, 2)`。不要把「拒绝非整数」和「向下取整」混用或再改回四舍五入。前端精度 0 只约束输入框，BFF 入参、批量接口、历史数据仍可能带小数贴。
- 落地形态（`df-web-menzhenysz/src/pages/menZhenBl/components/cmpTuiFeiSq.vue`，`normalizeTuiFeiQuantity`）：`if (row?.feiYongLx === 3) return Math.floor(num)`；`num <= 0` 与 `keTuiShuLiang` 上限仍在前置分支处理，检验检查禁用逻辑不动。
- 验收：`Node 18 + yarn test:unit --runInBand tests/unit/menZhenBl/tuiFeiSqHerbal.spec.js`，8/8 通过；断言 2.7→2、7→7、0→0、负数→0、非草药 2.345→2.35。生产修复交实现方；测试方不得删用例或下调断言来变绿。

### 全退再收与内部可退上限（DFHIS-32406，2026-10-22 落地）

- `MenZhenSfJsApplicationServiceImp.menZhenQtFyCl` 草药负记录的贴数 T 取自**正费用记录**（正记录数量恒为每帖 q），金额按每帖口径 × T 后取反，数量保存为实际总量 q×T，`chuFangTs=1`。不要用 `chuFangTs>1` 反推来源：新口径下退费负记录贴数固定为 1，数量已是实际总量。
- 剩余正记录：`tuiTieShu = 本次实际数量 / q`，非整数失败关闭；`剩余贴数 = T - tuiTieShu`，≤0 不再生成；剩余记录保留 `shuLiang=q`、`chuFangTs=剩余贴数`，`feiYong1.chuFangTs` 同步。
- **易漏点**：`resolveCurrentRefundQuantity` 的本次退费上限若仍用 q，q×N 会被截断成 q，剩余贴数恒为 T-1（每退一次只减一贴）。上限必须改为 q×贴数。单测要覆盖"退 2 贴后剩余 T-2"。
- 第三方入口 `menZhenTfSqForThird` 传整单贴数 T（不是 q），由 `menZhenTuiYao` 入口换成 q×T；把 q 当贴数会得到 q×q 放大。

### 禁止做法

- **不要靠 `chuFangTs>1` 推断原值是每帖 q 再乘 T**（`menZhenQt` 曾这样做）。输入可能已经是 q×N，会二次放大；必须按来源证明字段语义。
- q 为 null/0 时不要默认成 1，必须失败关闭并提示“无法确定每帖数量”。
- 重复部分退费：`chongZhiTuiFeiJe` 的 `newFeiYong2List` 会含正记录，不能直接把数量相加判断“全退”，否则第二次退费金额会算成 0。草药必须按实际量（数量×贴数）校验、按“每帖金额×本次贴数”计价。

### 临床 TCC 可退校验（已修复，2026-10-22）

`df-mic-lc-menzhen` 的 `FaTuiYaoAppServiceImpl.menZhenTuiYaoTry`（约 216-223）原先用 `MzYiZhuFYDslRepositoryImpl.sumShuLiangByFyBhList`（约 283-301）的原始 `SUM(SHU_LIANG)`（每帖 q）与药房请求的实际量 q×N 比较，第二次退 1 贴或一次退 N>1 贴都会报「当前可退数量不足」。

- 根因：`dbYiZhuList` 按请求 `yuanYiZhuId`（正记录医嘱 ID）查询，正负退药记录同 `yiZhuFyBh`，`SUM` 得到 `q - qΣN`；真实可退是 `q×T - qΣN`。
- 修复形态：仅 `YaoPinLxEnum.CAOYAO` 分支把校验值改为 `keTuiSl = rawSum + q×(T-1)`；`T=1` 补 0，非草药完全不变；q 或 T 为空/≤0 抛 `BusinessException` 失败关闭。不要改 `sumShuLiangByFyBhList` 全局口径，也不要改 `newYiZhuFeiYong` 保存的实际数量。
- 贴数来源：`MZ_YiZhuFy` 没有 `CHUFANGTS` 字段，取 `MZ_ChuFang.chuFangTs`（`req.getDtoMzChufang()`）。只能在该仓修，BFF/药房改不动这个校验。

2026-10-21 测试时另见：`df-mic-yaokufang` 的 hotfix worktree 主干已引用 `DTO_TuiYaoDtfFyGx`（`TuiYaoDtfService#bindRefundFees`、`KuCunBkyController#bangDingTuiYaoDtfFy`、`TuiYaoDtfServiceImpl`），但该 DTO 未随分支落地，`mic-ykf-jichuyw` 直接编译失败。这是跨仓契约未同步，不是死代码，别在测试侧删引用或跳过模块；先跑 `git log -- <DTO 路径>` 确认是否有未合并的契约提交。验证本单目标代码时，可在仓外建最小 shim（只补被引用的 DTO 签名）加入 classpath 编译，shim 不写入仓库，交付说明注明；禁止删引用、跳过模块或改构建文件。

### 药房退药页查询量纲（DFHIS-32406 第三次重打开，2026-10-26）

- 测试实图：7 贴申请退 3 贴，医生站明细已为 q×N=`30/9/6`，药房却显示可退/退药 `10/3/2`。根因是 `ChuFangYiZhuServiceImpl#getChuFangMxXxByConditions` 仍把费用代数和 `q-q×R` 当实际可退量；待确认申请汇总 `tuiYaoSl` 虽已是 q×N，药房前端又用错误的 `keTuiSl` 覆盖。
- 查询与临床 TCC 使用同一公式：无申请直接退时 `remaining=rawSum+q×(T-1)`；有待确认申请时本次 `keTuiSl/tuiYaoSl=Σ申请实际量`。不要只修 `tuiYaoSl`，否则无申请直接全退仍只有 q；也不要再到药房 BFF/TCC 增加或删除乘法。
- 通用处方明细查询兼容：异常 q/T、历史超额申请不得抛异常阻断发药/预览整页；保留明细并记录医嘱费用编号，`keTuiSl/tuiYaoSl` 失败关闭为 0。写操作仍由临床 TCC 和库存校验拦截。
- 回归至少覆盖：不同 q 的 q×N、多申请合计、直接全退、已部分退后再次申请、T=1、非草药、非法 q/T、申请超量。历史待确认申请若可能仍是旧 N 口径，须人工取消重建或受保护修数，不能统一再乘 q。
- 运行证据（2026-11-03 已闭环）：152 两条真实 3 贴处方分别完成“医生站申请 + 药房确认”和“无申请直接退药”。前者负医嘱/出库为 `6/12`，后者为 `30/9/30/30`；`YF_MINGXIZHANG`、`YF_KUCUN1`、`YF_KUCUN2` 均按同量回冲，25 项守恒检查通过。医生站页面均显示 `-3` 贴，BFF 主行为 3 贴且明细保留实际量。最终收费结算与 TCC 失败恢复仍属后续回归，不能由该退药证据代替。
- 验证脚本断言必须区分正负医嘱：退药后的 `getChuFangMxXxByChuFangId` 会同时返回原正记录和新增负记录。原记录可退量断言先过滤 `shuLiang>0`，负记录另按 `yiZhuFyBh` 核对 `-q×N`；若把负记录也放进“每帖 q 必须大于 0”的前置校验，会在退药已成功后被脚本误判为 `unsafe or unexpected herbal sample`。此时先查落库并从未执行场景续跑，禁止重复提交申请。

### 旧版真实入口与分次负行展示（2026-11-18 重开补修）

- 测试截图中的「结算详情」不能用来区分旧版/V2。必须回读当前路由和组件：本单实际入口是 `menZhenTf` 的旧版 `components/costTable.vue` 与 `index.vue`，最终接口是 `menZhenTfYjs` / `menZhenTf`。只改 `menZhenTfV2`、`menZhenTfNew` 不会覆盖该入口。15.3 没有 `menZhenTfNew` 页面时， cherry-pick 只保留旧版、V2 与共享量纲工具，不强带新版页面或其测试。
- 新口径负数退费记录 `chuFangTs=1`，但 `shuLiang=q×N`。因此负行展示不能只取 `-chuFangTs`，否则第二轮退 6 贴仍显示 -1。应在同一源费用账本中按 `tuiFeiYongMxId` 找到正行每帖量 q，负行显示为 `-abs(shuLiang)/q`；旧版、V2、New 的扁平化/restore 都要传入完整账本。正行仍显示 `chuFangTs`，无有效关联 q 时保留原回退并失败关闭写操作。
- 实际运行已验证：退 1 后再直退 6，收费页 18 条正记录可退均为 0，36 条负记录分别显示 -1/-6；预结算请求每组均为 q×1 和 q×6，无二次乘贴。该证据只覆盖展示与预结算，不能代替正式结算。
- 沙箱浏览器若报「加载 thirdPay 模块失败」，预结算成功也不等于正式 `menZhenTf` 已发出。先抓请求确认正式接口是否调用；未调用时不得写“主流程通过”或流转开发测试，需在具备客户端支付能力的环境补正式结算与费用主从落库核对。不要把支付签到 mock 成成功冒充真实验收。

### 保存基线与正式结算（2026-11-18 最终闭环）

- 医生站 `bindYpCyDataSource` 里 `originalCyData` 必须与当前处方表格同口径过滤 `数量>0`：负退药行若留在保存基线，会被当成“已删除”写回处方，并让单帖金额按负数量重复累加。只改表格绑定、不改保存基线，是“医生站看起来正常、保存后又变形”的常见漏改。
- `toActualRefundQuantity` 对负行必须直接返回：负行的 `数量` 已是实际药量（q×N），再乘贴数会二次放大；正行的 `退费数量` 才是贴数。每帖量 `q<=0` 且存在退费数量时必须抛错失败关闭，不能默认成 1 或静默跳过。
- 正式结算成功后的账本形态：一笔负数结算（原单冲销，如 -340.70）+ 一笔 0 元结算（退费再收对冲，明细为 +7 贴与 -7 贴）；费用主表新增 `-q、chufangts=7` 的冲销行，原待退负行转为已收费并挂到 0 元结算；`MZ_YIZHUFU` 的 36 条负记录合计 `-3164g`（7 贴）、`tuifeibz=1`。只对预结算/请求断言不足以证明落库，必须回读这两笔结算与负费用行。
- 沙箱「加载 thirdPay 模块失败」的实证根因可以是 `window.chrome` 缺失：gymk 的 thirdPay 组件在模块求值阶段直接读 `window.chrome.isDfHisLauncherStart`，抛 `TypeError` 后异步组件永远不 resolve，4.2s 超时只报“模块加载失败”。补齐浏览器标准 `window.chrome={}` 并预热 `getLoadState('thirdPay')` 即可；这不是伪造支付结果。签到 `tuiFeiQd` 只对 `ZIFU6='2'`（本地化）走聚合支付，院内账户/现金 `ZIFU6` 为空会直接返回成功，之后走 HIS 内部退费。
- 最终请求断言不要用“明细标识与医嘱费用编号混合键”配对；请求行用费用明细 ID，`CmpCaoYaoCf` 行用另一字段，键对不上会在一笔已成功的结算后误报“不是 q 与 6q”。改为按 `绝对值(数量)` 的多重集校验（每味 q 与 6q），并断言 `退费数量 === abs(数量)`。

### 后端退费金额一致性校验（199 单贴退费失败根因）

- 报错“本次退费：结算1费用合计不等于费用2明细合计”的入口是 `df-mic-jj-menzhen` `ShouFeiServiceImpl#menZhenTf` → `FeiYongServiceImpl#menZhenTf` 末尾的 `Σ(明细.jiesuanje×贴数) != 新结算1.feiYongHj`。
- 新结算合计来自 `ShouFeiServiceImpl` 按 `tuiFeiYongMxId` 分组汇总“剩余数量”：**旧代码只把原始 `shuliang` 相加，且只在 >0 时计入**。草药正行是每帖 q，负行是实际量 q×N，退 1 贴时 q−q=0，整组被排除，合计变成 0，而明细合计仍是剩余金额，于是报错。
- 修法：`sumRefundGroupQuantity` 对草药按 `shuliang×chufangts` 汇总实际数量，非草药仍乘 1。退 1 贴时剩余 6q>0，合计=原金额−退费金额，与明细一致；全退时剩余 0，仍被排除。不要改校验阈值或放开金额一致性检查。
- 该缺陷只在“部分退费且存在待退负行”时触发；全退时正负相抵，恰好掩盖问题。151 的“1+6 全退”通过不能证明单贴部分退费可用。

### 分次全退的末次要按剩余实际金额平账（DFHIS-32406 重开，2026-11-25）

- **现象**：7 贴草药先退 1 贴、再退剩余 6 贴，第二次退费报「本次退费：结算1费用合计不等于费用2明细合计，请联系管理员处理！」。原收草药 29.91，退 1 贴 -4.27，末次却生成 -12.48/-1.46/-2.99/-8.70=-25.63，比草药余额 25.64 少 0.01：收费页新结算1 的草药组剩余量为 0 不计入（46.00），`FeiYongServiceImpl#menZhenTf` 末尾按全部费用2明细求和得 46.01。
- **根因**：`df-mic-jj-menzhen` `FeiYongServiceImpl#chongZhiTuiFeiJe` 草药分支（`feiYongLx == 3`）只有「每帖金额 × 本次贴数」逐味四舍五入；非草药分支已有的「退完剩余全部（`shuLiang + keTuiShiJiSl == 0`）按剩余实际金额求和取反平账」漏在草药分支。上一节「全退时正负相抵」只对一次全退成立，分次全退会留 ±0.01 尾差。
- **正确做法**：尾差归末次。末次全退改为新增 `sumActualHerbAmount` 逐行 `round(val × chuFangTs, 2)` 求和后取反，八个金额维度（`jieSuanJe/ziLiJe/ziFeiJe/yiBaoQYhJe/youHuiJe/biaoZhunJe/piFaJe/jinJiaJe`）同口径；部分退仍按贴数计算、不平账（守护用例 `herbPartialRefund_keepsProRataAmount` 修复前后都应通过）。不要放宽金额一致性校验或阈值。
- **口径别改错**：医生站单帖 4.27×7=29.89 ≠ 合计 29.91 是子分位舍入差异；合计仍按 `dfhis-outpatient-amount-consistency` 的逐味 `round(单价×每帖量×贴数, 2)` 汇总，不要改成单帖×贴数。
- **评审意见先用探针复核**：对编译后的生产类做反射探针后再采信。本单评审的「冲销行 `chuFangTs` 取反后仍少 0.01」不成立（真实冲销行只取反数量与金额，不取反 `chuFangTs`）；成立的两条（预填 -1.46 会被覆盖为 -1.47、负数量存量行抛 `可退数量设置错误` 属既有行为）补成回归用例。
- **验收与遗留**：红绿证据用 JUnit XML 实数；只回退修复、保留新测试时必须有失败用例。修复已发布 199 的 15.3 线，但未做业务级退费回归。旧代码已生成的待退负行（已存 -1.46）不会自愈，须撤销重申或新开处方复测。
- **构建环境**：本机只装 JDK 21 时 `/usr/libexec/java_home -v 11` 不报错、stdout 仍是 21 的路径，会静默回落；记录或复现构建环境以 `java -version` 实测为准（本单实际是 JDK 21 编译、target 1.8）。

证据：该工单 `CONTINUITY.md` 2026-11-25 各节及其所列源码行与测试计数；沉淀时未重读源码、未跑测试。

### 展示层不能把负行滤没（2026-11-18 199 反馈）

- 退药/退费负行属于处方的历史记录，**表格必须照常显示**（数量、金额为负），只是不计入原处方的药味数、总克数、合计金额，也不进入保存基线与保存报文。
- 错误做法：在 `bindYpCyDataSource` 里把 `dtoMzYiZhuKlList.filter(数量>0)` 同时用于表格绑定和保存基线，导致页面上只剩正行，被现场投诉“负记录被隐藏”。
- 正确分层：`cyDataList`（表格展示）保留全部行；`originalCyData`（保存基线）与 `getDataSource` 的 `newCyDataList`（保存报文）过滤负行；`chuFangModel#setCaoYaoCfJinE` 与 `calculateTotalWeight` 对负行跳过不计。
- 验收必须真实打开含正负行的处方页，核对 `tableData` 的行数与负行数，不能只看保存基线。

### 多次退费后首次记录缺行（DFHIS-32406，2026-11-19）

- **场景**：草药分次退费采用全额冲销再收。后一次退费会冲销前一次再收结算，前一次的实际退费负明细仍挂在 `chongXiaoBz=1` 的费用主记录下。医生站 `getKeTuiFeiJlV2` 的退费记录应每次退费显示一行。
- **错误做法**：把活跃费用主记录的 `chongXiaoBz=0` 用于全部退费历史会丢早期事件。只放宽 `FeiYong2DslRepositoryImpl#getKeTuiFeiJlByCondition` 会扩大收费行的来源。从 `jiaoYiLx=-1` 的全额冲销交易补行会把原单冲销当成本次实际退费。
- **正确做法**：沿 `getKeTuiFeiJlV2` → `getDaiTuiJl` → jj `FeiYong1DslRepositoryImpl#getMzDaiTuiJl(isWeb=1)` 核对。该分支同时供应待退与已退记录。仅将 Web 宿主条件设为 `f1.chongXiaoBz=0 OR (f1.shouFeiBz=1 AND f2.feiYongLx=3 AND f2.shuLiang<0)`，同一 WHERE 继续要求 `f1.jiaoYiLx.eq(1)`（正交易）、`f2.tuiFeiBz.eq(1)`（退费明细）以及就诊范围和主明细关联条件。BFF 沿用按 `feiYongId` 组装，已收费负明细标为已退费 `tuiFeiZt=3`，草药贴数由实际退量 `abs(shuLiang)` 除以对应每帖量 q。
- **回归**：用 1、2、3 次退费形态断言每次各一行与各自的贴数，另核对待退行只出现一次、全额冲销行排除、非草药收费行与可退量正确。证据为交接只读账本、`FeiYong1RefundHistoryTest` 的 QueryDSL 谓词红转绿及 `MenZhenBIngLiServiceImplHerbalRefundEntryTest` 的 BFF 入口桩测。发布后的真实接口、数据库执行计划和浏览器仍待验证。见工单下 `evidence/refund-history-20261119/REPORT.md`。

### 全退后贴数显示 `-0`、收费退费贴数列恒为 1（DFHIS-32406 续修，2026-11-26）

- **场景**：同一单 2026-11-26 评论反馈两处。①门诊医生站「退费申请 → 退费记录」在草药全退后贴数显示 `-0`；②挂号收费「门诊退费」贴数列退 1 贴和退 6 贴都显示 `1`。
- **`-0` 根因**：`df-bff-lingchuangmz` `MenZhenBIngLiServiceImpl#getKeTuiFeiJlV2` 的每帖量映射（`buildCaoYaoMeiTieShuLiangMap` / `buildCaoYaoMeiTieShuLiangBhMap`）只取 `feiYong2List`（未冲销的正交易费用）且不过滤正数；草药全退后有效结算里不再有正草药行，查不到每帖量 q，`convertShiJiShuLiangToTie` 返回 0，前端 `cmpTuiFeiSq.vue` 拼出 `-0`。
- **`-0` 修法**：两张映射构建加 `shuLiang > 0`；新增 `supplementCaoYaoMeiTieShuLiangFromYiZhu`，从已加载的 `yiZhuLists` 取草药正医嘱费用（`yiZhuLx=13`、`shuLiang > 0`）按 `yiZhuFyId` 补齐 q，不新增跨服务调用。上一节只解决了缺行，没解决全退后正行不在有效结算里导致的 q 缺失——退费历史的每帖量不能只依赖当前有效结算。
- **贴数列根因与修法**：负退费行落库 `chuFangTs` 恒为 1、`shuLiang=-(q×N)`（见「旧版真实入口与分次负行展示」）。挂号收费旧版 `menZhenTf/components/costTable.vue` 与 V2 的 `components/costTable.js` 贴数列此前直接渲染 `row.chuFangTs`；现统一经 `formatDisplayChuFangTs(row)`：草药负行按 `tuiFeiYongMxId` 找同明细正行的 q 反解（显示 1 / 6），不改写 `row.chuFangTs` 原值，正行与非草药不变。
- **规则**：任何展示贴数的列或页面都不得直接读负行的 `chuFangTs`；11-18 的反解只覆盖了数量列，贴数列漏改即本条。启用「草药合并」时 `feiYongMxDialog.vue` 的贴数/数量列是独立评审留下的 MEDIUM 建议，未核。
- **验证**：Zulu JDK 8u504 + Gradle 6.8.3 聚焦单测 43/43（`MenZhenBIngLiServiceImplHerbalRefundEntryTest` 含全退兜底算出 1 贴/6 贴、`MenZhenBIngLiServiceImplHerbalRefundTest`）；`df-web-guahaosf` 的 `keTuiSlCaoyao.test.js` 与 `keTuiSlCaoyaoV2.test.js`（Node 22 跑测试，Node 18 跑 eslint 与 build）。证据为工单 `CONTINUITY.md` 2026-11-26 续修节自述（BFF `98f7e517`、前端 `f7360316`，15.3 与 RC 双线已推，199 版本 `15.3_20261126_16`），沉淀时未读 diff、未跑测试；199 业务复测待回传。

### 验证提示

- 通过 `dfhis-java-unit-test-guide` 定位 Gradle 实际使用的 JDK，本机 `java` 或 `javac` 在 PATH 上是 stub 时也可使用已安装的 Gradle 封装。确实无法编译时，完成 `git diff --check`、全量 `git status` 和签名复核，并说明未编译。
- 模块全量测试有既有失败时，先证明失败文件不在本次 diff 且单独执行同样失败，再在交付说明列出；不要用全量失败冒充本次回归，也不要为变绿去改别人的测试。
- 端到端至少覆盖：退 1 贴、N<T 分次退、N=T 全退、退后再退、退药后重新收费。

## 交付检查

1. 修复贴数落库时核对最终结算事务入口的主明细保存。修复退费历史缺行时沿本技能的退费记录查询链路验证。
2. 单测至少覆盖：`fee1=1 / fee2=7` 保存前主记录变为 7；同一费用明细同时 1 和 7 时拒绝结算。
3. `df-mic-jj-menzhen` 的 Jenkins 任务名是 `jj-guahao-dev`（本地开发，当前固定 `release_2.15.3_250515`）和 `jj-guahao-test`（152，命令里写死分支）。任务无分支参数，发布前必须改 shell 中的分支名，且不要把 RC 热修打到仍跑 2.15.3 的开发环境。

## 关联技能

- 草药多剂金额舍入：`dfhis-outpatient-amount-consistency`
- 退费弹窗回归测试写法（fake timers、lint 证据边界）：`dfhis-frontend-unit-test-guide`
- 后端 QueryDSL/JPQL 测试与旧 Hibernate 解析验证：`dfhis-java-unit-test-guide`
- 费用类生产 bug 先锁定回归提交：`dfhis-reopen-lessons` 第 7 条
