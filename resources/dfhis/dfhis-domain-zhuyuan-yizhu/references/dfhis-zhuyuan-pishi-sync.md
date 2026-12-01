---
name: dfhis-zhuyuan-pishi-sync
description: DFHIS 住院病区护士站皮试结果录入、皮试批次号修改与同药品医嘱有效天数同步链路口径。用于皮试结果录入（piShiJgLr）、修改皮试批次号串改/联动其他医嘱、参数「医嘱处理_皮试结果录入同步相同药品有效天数」（piShiYiZhuYxTs）设为 0 仍同步或 1 天内同步近 48 小时超期医嘱、piShiJgTbYzId 同步绑定机制、piShiJieGuo.vue、df-mic-lc-zhuyuan YiZhuZxServiceImpl.piShiJgLr 相关需求或排障。来源 DFHIS-33344（2026-11-27，商南中医院）。
---

# DFHIS 住院皮试结果录入与同药品同步口径

## 完整调用链与参数归属

- **前端入口**：`df-web-zhuyuanhsz/src/pages/yiZhuZhiXing/dialog/piShiJieGuo.vue:609-614` 读取系统参数【`医嘱处理_皮试结果录入同步相同药品有效天数`】（缺省值 `1`），赋值给 `bingRen.piShiYiZhuYxTs` 并连同批次号 `piShiPh` 透传到住院 BFF。
- **移动护理复用入口**：`df-sapi`（`YiDongHlServiceImpl`）同样调用同一 `yiZhuZxApi.piShiJgLr`，改动须在微服务层收口，避免两套入口口径分叉。
- **后端收口**：`df-bff-lingchuangzy`（`YiZhuZxServiceImpl.piShiJgLr` 透传）→ `df-mic-lc-zhuyuan`（`YiZhuZxServiceImpl.piShiJgLr`）→ `BingRenYzDslRepositoryImpl`。

## 双分支数据模型（勿混淆新录入与修改）

`YiZhuZxServiceImpl.piShiJgLr(DO_YZ_BingRenYz bingRenYz)` 始终先通过 `bingRenYzService.getListBingRenPsYzByBrZyId(zhuYuanBrId, yiZhuId, shuJuLyId)` 取出当前医嘱及其直接配对的皮试/原医嘱加入 `brYzList`，再按 `bingRenYz.getPiShiJgTbYzId()` 是否为空走两条完全不同的同步分支：

1. **新录入分支（`piShiJgTbYzId` 为空）**：
   - 仅当 `piShiYiZhuYxTs != null && piShiYiZhuYxTs > 0` 时，按 `brYzList` 的 `jiaGeId` 列表调用 `getListPsBingRenYzByJiaGeId(jiaGeIdList, bingRenZyId)`（查询同住院病人、同 `jiaGeId`、`yiZhuZt NOT IN (0, 5)`、`chuLiYjId` 为空、`piShiBz = 1 OR piShiJgId = '7'` 的未录入皮试医嘱），再按有效天数过滤并去重加入 `brYzList`。
   - 随后 `BingRenYzDslRepositoryImpl.luRuYiZhuPiShiJg(yiZhuIdList, bingRenYz)`（`:3249-3276`）将 `brYzList` 内所有医嘱统一更新皮试结果、处理意见、复核人/时间、`piShiPh`（批次号），并把它们的 **`piShiJgTbYzId` 全部写成当前 `bingRenYz.getYiZhuId()`**。
2. **修改已有结果分支（`piShiJgTbYzId` 非空）**：
   - 不再按 `jiaGeId` 和有效天数查，而是调用 `getListByPiShiJgTbYzId(piShiJgTbYzId, bingRenZyId, excludeIds)` 联动更新先前绑定在同一 `piShiJgTbYzId` 下的医嘱。
   - 因果关系：新录入阶段若把超期医嘱误同步并绑上了同一 `piShiJgTbYzId`，后续修改任一条的皮试批次号就会串改另一条；反之，两条分别独立录入、无共同 `piShiJgTbYzId` 的同药品医嘱修改其中一条时不会互相联动。
- **易错定位**：`luRuYiZhuPiShiJg` 已批量更新 `piShiPh`，其后的 `updatePiShiPh(bingRenYz)`（`:3294-3300`）仅按当前单个 `yiZhuId` 再写一次。排查"改批次号联动了其他医嘱"看的是 `brYzList` 与 `piShiJgTbYzId` 绑定，不要只盯 `updatePiShiPh`。

## 三处历史坑与正确做法（`DFHIS-33344` 实证）

- **场景 1：按有效天数判定同药品医嘱是否同步，或医院把有效天数设为 `0` 想彻底关闭同药品同步**
  - **错误做法**（现网旧实现 `YiZhuZxServiceImpl.java:3011`）：`Math.abs(base.getTime() - target.getTime()) / (24 * 60 * 60 * 1000) <= piShiYiZhuYxTs`。整数除法截断导致配置 `1` 天时 `47h59m59s` 的商仍是 `1`（商南示例间隔 45 小时的两医嘱被误同步）；配置 `0` 天时 `23h59m59s` 的商为 `0`（仍会同步 24 小时内医嘱）；参数为 `null` 时还存在 NPE 风险。
  - **正确做法**：先拦截 `piShiYiZhuYxTs != null && piShiYiZhuYxTs > 0`（`null`/`0`/负数直接跳过 `getListPsBingRenYzByJiaGeId`，完全不查不同步）；有效天数 `> 0` 时用毫秒精确比较 `Math.abs(baseTime.getTime() - targetTime.getTime()) <= TimeUnit.DAYS.toMillis(piShiYiZhuYxTs)`（支持双向时间差，见 `isWithinPiShiSyncValidDays`）。

- **场景 2：确定比较哪两个医嘱时间字段**
  - **错误做法**：拿当前请求医嘱的 `getKaiShiSj()` 去减目标医嘱的 `getKaiZhuSj()`，当医嘱开嘱时间与实际开始时间跨天不一致时判定失真。
  - **正确做法**：当前医嘱与目标医嘱统一优先取 `getKaiShiSj()`，仅当为空时才回落 `getKaiZhuSj()`；任一方两个时间均为空则返回 `false` 不同步。

- **场景 3：合并同药品查询结果到 `brYzList`**
  - **错误做法**：`getListPsBingRenYzByJiaGeId` 返回结果可能再次包含已在 `brYzList` 里的当前医嘱，直接 `brYzList.addAll(yzListByJiaGeId)`。尽管后续 `luRuYiZhuPiShiJg` 对 `yiZhuIdList` 转了 `Set`，但下游 `yiZhuMessagePublisher.sendPiShiMessage(bingRenYz, brYzList)` 消费的是 `List<YZ_BingRenYz>`，会造成重复消息（`f5a3c45c` Review 加固实证）。
  - **正确做法**：构造 `Set<String> existingYiZhuIds` 过滤掉 `!existingYiZhuIds.contains(o.getYiZhuId())` 后再 `addAll`。

## 单测与交付核对要点

- **中文复核人断言**：`YiZhuZxServiceImpl.piShiJgLr:3046-3047` 校验 `StringUtil.isBlankOrContainsChinese(piShiFhrXm1/2)`，单测构造请求必须使用空串或含中文姓名（如 `"测试护士"`），不可用纯英文。
- **必覆盖边界矩阵**（参考 `YiZhuZxServiceImplPiShiSyncTest`，10 例）：超 1 天（如 45h，参数 `1`）不同步、恰好 24h 同步、24h+1s 不同步、多天（45h 参数 `2`）同步且发布消息列表无重复、目标医嘱开嘱时间在 1 天内但开始时间超 1 天不同步、双向未来时间 24h 内同步、参数 `0`/`null`/负数不查不同步、`getKaiShiSj()` 为空回落 `getKaiZhuSj()`、以及 `piShiJgTbYzId` 非空修改分支即使参数为 `0` 仍保持联动。
- **验证命令**（JDK 8 + Gradle 6.8.3）：`gradle :mic-lc-zhuyuan:compileJava :mic-lc-zhuyuan:compileTestJava :mic-lc-zhuyuan:test --tests "...YiZhuZxServiceImplPiShiSyncTest" -x generateGitProperties --rerun-tasks --console=plain`。
