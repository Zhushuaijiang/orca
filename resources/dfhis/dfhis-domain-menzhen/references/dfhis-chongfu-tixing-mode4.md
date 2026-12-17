---
name: dfhis-chongfu-tixing-mode4
description: DFHIS 门诊/住院检验检查开立「医嘱重复提醒模式」参数链路与 =4 弹窗提醒（只提醒不拦截）口径。用于门诊医生站检查分类弹窗/组套套用出现重复检验检查提醒、gy_canshu「医嘱重复提醒模式」翻参、winbff-linchuanggy 查重接口（chongFuKL 系）改动或排障、DFHIS-33031 复测回归与发布验证。触发词：医嘱重复提醒模式、重复提醒、重复开立、chongFuTiXing、chongFuKL、handleChongFuXm、全部跳过、勾选继续开立、DFHIS-33031。
---

# 医嘱重复提醒模式 与门诊 =4 弹窗提醒（DFHIS-33031 方案C）

来源：DFHIS-33031（2026-11-04 实施并本地验证：后端 gradle test 7/7、前端 jest 16/16、yarn build 通过）。

## 参数口径（gy_canshu）

- 参数名 `医嘱重复提醒模式`，应用 `04`（门诊）等按应用位配置；7 位字符，**第 3 位=检验、第 4 位=检查**。
- 取值：`0`=不提醒；`1`=`$confirm` 拦截式确认；`4`=住院同款业务模块弹窗（全部跳过 / 勾选继续开立），**只提醒不拦截**。
- **=4 独立生效**：不得嵌套在「检查开单_是否同时能开立重复项目」=1 的 gate 内；位 0/1/2/3 原有分支零改动。
- 翻参 SQL 口径（仅附件交付、先发代码后翻参，禁重跑 e2e/setCanshu152.cjs）：
  `UPDATE df_zhushuju.gy_canshu SET canshuzhi='2144111' WHERE canshuid='医嘱重复提醒模式' AND yingyongid='04';`（应用04 现值 `2111111`，第4位 1→4 开通门诊检查 =4）。写法遵循 dfhis-data-change-sql（无 do $$、无 begin/commit）。

## 门诊入口范围

- 仅两入口：检查分类弹窗 `df-web-menzhenysz/src/components/jianChaJianYanYz.vue` 的 `handleChongFuXm`，与组套套用 `src/pages/jianYanJianCha_zutao/index.vue`；**不覆盖**检查治疗表格行内输入。
- 组套入口批量收集命中项后**一次弹窗**，禁止逐项弹；无病人上下文路径显式守卫跳过（fail-open）。
- 防双击/防重与 DFHIS-31699 同根因，入口按既有口径处理。

## 链路（方案C：改住院 BFF 支持门诊 bingRenId）

1. 前端 API `src/apis/winbff-linchuanggy/index.js` 新增查重方法（占位 `getyiZhuCfTx`）：`POST winbff-linchuanggy/yiZhu/yiZhuCfTx`，data 为数组，元素含 `bingRenId, xiangMuId, yiZhuFl, yiZhuMc, taoCanBz`。门诊前端此前无此方法；住院参照 `df-web-zhuyuanysz` 同款 API 定义（`apis/winbff-linchuanggy/index.js`）。
2. 前端弹窗：复用 `$yewugymk.chongFuTx(chongFuList)`（df-web-yewugymk 业务弹窗组件，消费 `kaiDanRq/kaiDanKsMc` 等明细），取号沿用 `getXuLieHao('cftx_chongFuXlh')`；**确认返回非空才生成医嘱**（占位 `shengChengYz`），取消=「取消开立」；接口/插件异常 fail-open 继续开立 + `console.error`，不自造 `$confirm`。
3. 界面未保存项合并口径：沿用现有 `yiZhuDqZt=2`、`shouFeiBz1!==1` 排除规则，与后端当天申请单结果合并后弹窗。
4. 后端 `df-bff-lingchuanggy`：
   - `TongYongYzKlXxReq`（BFF 本地 DTO，非 *-api 契约，不触发 df-his-api 发布）增 `bingRenId`；`bingRenZyId` 的 `@NotBlank` 需放宽，否则门诊请求 400。
   - `YiZhuServiceImpl.yiZhuCfTx`：`bingRenZyId` 非空=住院路径（**代码零改动**）；为空=门诊路径，跳过 `bingRenXxApi.getBingRenZyXxByZyId`（否则必抛「病人信息不存在」），用请求 `bingRenId` 构造最小 `DTO_ZY_BingRenXx`（仅 bingRenId），两 ID 全空抛业务异常。
   - `=4` 分支**早已存在且按 bingRenId 跨门诊/住院查当天申请单**：检验分支用 `ParamQuery(PARAM_JY_CFKDPDQX,"1|天")` 取当天起止 → `getListJianYanSqdByConditions`；检查分支 `bingRenIdList` 同构。申请单状态 `getJianYanSqdZt` 110/101/102/130/190 均作为重复返回。
   - NPE 守卫：只在 `handleXiChengYp`/`handleZhenLiaoYz` 等使用 `bingRenZyId` 且门诊不可达的分支加空值守卫 early-return；**不可**在 `handleJianYanYz`/`handleJianChaYz` 加守卫（=4 分支正在其中，加了门诊 =4 永不触发）。

## 验证与排障要点

- 后端：`gradle compileJava/compileTestJava` + 定向 JUnit（门诊仅传 bingRenId =4 返回重复清单、住院传 bingRenZyId 回归）；单测 `YiZhuServiceChongFuKlTest` 参照仓内既有 JUnit4+Mockito 手工实例化风格。
- 前端：判定/请求装配/暂存行合并/弹窗结果处理抽**纯函数 util** `src/pages/jianYanJianCha/utils/chongFuTiXingMode4.js`（组件只做薄调用），`tests/jianYanJianCha/` 直接 import 跑 jest——不要用 `new Function` 从 .vue 抽方法体（await/this/模板连环坑，详见 dfhis-frontend-unit-test-guide）。
- 全量 jest 存量失败（本仓基线 4 个失败套件）须以干净 HEAD 复现归因，不算回归。
- 网关试调：winbff-lingchuanggy 对门诊可达性探测见 dfhis-company-environment「网关 401 先鉴权后路由」——无 token 探针（含已知存在的对照端点）全部 401，无法区分路由存在与否；回退信号=该网关门诊已有 `updateZhiXingRen` 生产先例且代码路径与住院完全一致，带 token 端到端留给复测。
- 发布顺序：先发代码后翻参数；翻参 SQL 仅附件不执行。
