---
name: dfhis-chuyuan-list-null-settlement
description: 诊断或修改 DFHIS 病区医生站出院病人列表查询报服务端错误、java.lang.NullPointerException。覆盖 getListChuangWeiPaiWeb、getZhuYuanPatientDetails、zy_jiesuan1 空结算序号/交易类型/冲销标志/优惠金额。触发词：出院病人查询报错、住院号查询出院、getListChuangWeiPaiWeb、结算空字段、DFHIS-32584、DFHIS-32433。
---

# 出院病人列表结算空字段

病区医生站出院查询整页报「服务端错误」，且响应体只有 `java.lang.NullPointerException`、`businessStackTraces` 为空时，先核对下面这条链路。无消息的空指针多半是包装类型拆箱，不是业务异常文案。

## 入口

- 页面在 `df-web-zhuyuanhsz` 的 `/bingRenLieBiao`，出院页只调接口。
- 接口：`POST /agg-zhuyuancwgl/ZhuYuanCwGl/getListChuangWeiPaiWeb`。
- 医生站：`xianShiType=2`，出院：`bingRenLx=2`。聚合层会把 `chuangWeiPaiBz` 设为 `1`，再调 `bingRenXxApi.getZhuYuanPatientDetails`。

## 为什么日期窗内也会踩到历史结算

`ZyBingRenXxDslRepositoryImpl.processPatientTypeConditions` 的出院分支，在 `chuangWeiPaiBz=1` 且综合查询非空时，日期窗口内的模糊条件会与精确条件取或：住院号、姓名、病案号精确相等不受出院日期限制。查一个住院号会带出该号的历史住院次，再加载这些住院次的全部 `zy_jiesuan1`。

## 空指针点

都在 `df-mic-jj-zhuyuan`，`populateDetails` 无论 `needJieSuan` 都会加载结算并调用 `jieSuanXxHandler`。

- `BingRenXxServiceImpl` 有效结算：结算序号、交易类型、冲销标志直接拆箱。空值跳过，不记有效结算。序号大于 0、交易类型为 1、冲销标志为 0 仍记有效结算。按当前结算序号回填时，空序号不能 `equals`。
- `JieSuanServiceImpl.resolveKeYongYuE` 计算实付时，优惠金额、婴儿优惠金额为空按 0。`jieSuanJeJs` 已用 `checkJe` 判空，不要在那里再改口径。

同一保护先做在 `hotfix-DFHIS-32433`（新安，按姓名）。`origin/RC_2.16.1_250514` 在 DFHIS-32584 之前没有这段代码。阜南按住院号是同一路径，修在 `hotfix-DFHIS-32584`。

不要在聚合层吞掉空指针。那会让整页列表丢失。不要靠清洗历史结算行来代替判空。

## 验证

OpenJDK 11 与 Gradle 6.9.4。worktree 的 `.git` 文件会使 `generateGitProperties` 失败，编译和测试加上 `-x generateGitProperties`。定向测试：

- `BingRenXxServiceImplNullSettlementFieldTest`
- `JieSuanServiceImplNullSettlementAmountTest`

私服快照解析失败时，先用已有 Gradle 缓存 `--offline` 复跑，并在结论里写明在线解析没有成功。
