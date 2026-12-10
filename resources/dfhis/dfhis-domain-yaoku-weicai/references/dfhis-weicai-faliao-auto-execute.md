---
name: dfhis-weicai-faliao-auto-execute
description: 设计、修改或排查 DFHIS 卫材（卫生材料）自动发料/二级库核销联动时使用。覆盖参数【卫材_发料自动执行】两位语义、门诊 RDS_Z13 链路（MzChuFangSupport → LcMenZhenMessagePublisher → MenZhenCaiLiaoHxListener → ejkHeXiaoByMenZhen）、住院 RDS_Z11 定时任务链路（zhuYuanCaiaoJiFeiTask/zhuYuanCaiaoFaTuiLiaoTask → zhuYuanCaiLiaoHeXiaoTcc）、发料幂等由 getListDffWp 的 faYaoBz=未发药 过滤保证、"医技执行时漏发检验检查带出的卫材"根因（yiZhuFl==14 守卫过窄）。来源 DFHIS-25179（2025-12-12 交付，洛宁复测未达预期）、DFHIS-32798（2026-10-19 继续处理）、DFHIS-24612（商丘市立，反方向：发料→自动执行）。触发词：卫材发料、自动发料、卫材核销、二级库核销、ejk_hexiao、卫材_发料自动执行、yiZhuFl 14、RDS_Z13、RDS_Z11、容器费卫材、执行后未自动发料、sendWeiCaiZiDongFlMessage、kuCunGlBz。
---

# DFHIS 卫材自动发料（医技执行 → 二级库核销）链路口径

## 参数口径（唯一权威）

`gy_canshuxx.canshums` 实时注释：`不管库存卫材（1 自行执行 0 不自动执行）|管理库存卫材（1 自行执行 0 不自动执行）`，2026-10-19 实时值 `1|1`。

- 两位用 `|` 分隔，第一位=不管库存卫材，第二位=管理库存卫材。
- **门诊只看第二位**：不管库存的卫材不需要核销（陆继勇 2025-04-11 在 DFHIS-25179 评论确认），参数第一位对门诊无实际效果。
- 读取一律 `ParamQuery.query("00", 参数名, "0|0")`（应用号 00）。
- 消费端还有一道独立闸门：`MzYiZhuDslRepositoryImpl#getListDffWp` 只取 `MZ_YiZhu.faYaoBz=未发药 or null`、`MZ_YiZhuFy.shouFeiXmLxId='4'`（卫材）、`kuCunGlBz=1 or spdBz=1`，并要求 `shouFeiBz=已收费 or weiShouXfBz=1`。**这就是幂等来源：同一动作重复触发不会重复核销。**

## 门诊链路（事件驱动，RDS_Z13）

```
触发点 → MzChuFangSupport#sendWeiCaiZiDongFlMessage(读参数, 按 MZ_YiZhuFy.kuCunGlBz 过滤)
      → LcMenZhenMessagePublisher#sendWeiCaiZdHxMessage(MessageType.RDS_Z13, MenZhenHxMessage.yeWuLx="1")
      → bff-yaokufang MenZhenCaiLiaoHxListener#menZhenCaiLiaoHx
      → MenZhenFtyService#ejkHeXiaoByMenZhen → CaiLiaoEjkApi#ejkHeXiaoByMenZhenV2 → ejk_hexiao
```

已接的触发点（2026-10-19 状态，仓库 `df-mic-lc-menzhen`，`mic-lc-menzhenjz`）：

| 动作 | 落点 | 状态 |
|---|---|---|
| 检验三方打印 | `ChuFangYiZhuServiceImpl#updateYiZhuZt` `CaoZuoZt.FIVE` | DFHIS-25179 已交付 |
| 检验接收 | 同上 `CaoZuoZt.ONE` | DFHIS-32798 补齐 |
| 检验采集 | 同上 `CaoZuoZt.NINE` | DFHIS-32798 补齐 |
| 检验执行 | 同上 `CaoZuoZt.ELEVEN` | DFHIS-32798 补齐 |
| 检验送检 | 同上 `CaoZuoZt.TEN` | **按需求明确不接** |
| 检查登记 | `bingli/service/strategy/jiancha/impl/JianChaYiZhuDengJi#executeOthers` | DFHIS-25179 已交付 |
| 医技划价执行 | `MenZhenYzServiceImpl#yiJiHuaJiaWithTccCommit` | DFHIS-25179 起，DFHIS-32798 放宽分类 |

LIS 侧回调落点是 `agg-jianyan` 的 `JianYanServiceImpl`：`jianYanSqdJieShou` → `CaoZuoZt.ONE`、`jianYanSqdCaiJi` → `NINE`、`jianYanSqdSongJian` → `TEN`、`jianYanSqdZhiXing` → `ELEVEN`、`jianYanSqdDaYin` → `FIVE`，均经 `MenZhenBingLiApi#updateYiZhuZt`。

## 踩坑一：`yiZhuFl == 14` 守卫导致"检验检查带出的卫材"漏发料

DFHIS-25179 原文把卫材分两种：①医嘱分类=14 的卫材医嘱直接对应；②**门诊诊疗/门诊住院检验/门诊住院检查医嘱费用中绑定的卫材费用**（如检验容器费）。第一版只在 `MenZhenYzServiceImpl#yiJiHuaJiaWithTccCommit` 写了 `yiZhuFl == YiZhuFlEnum.EISAI("14")`，而检验/检查医技执行传的是 `"22"/"23"`（检验执行策略 `JianYanMenZhenZhiXingStrategy`、门诊检查执行 `JianChaGlServiceImpl`），诊疗传 `"21"` —— 第二种全部被挡掉。DFHIS-32798 改为白名单 `{14,21,22,23}`，`operationType` 仍必须为 1。

取数口径：`MzYiZhuRepository#getJianYanYiZhuByYiZhuBhList` 按医嘱编号取"检验医嘱 + 关联容器费/试剂卫材医嘱"（`shuJuLy=JIANYANXIANGGUANROGNQIFEIYONG` 且 `shuJuLyId in 列表`，排除作废）。检验(22)/检查(23)的入参 `yiZhuIds` 已由 `MenZhenYzController#yiJiHuaJiaWithTcc` 展开为"检验/检查 + 容器费/成组医嘱"，所以放行守卫即可，不需要改取数。

## 踩坑二：住院没有事件驱动发料通道

住院发料只有**定时任务**链路，入参是**请领申请单**而不是医嘱/费用：

```
定时任务 → bff-yaokufang ZhuYuanJfAndHxListener(RDS_Z11)
        → YiZhuFyService#zhuYuanCaiaoJiFeiTask + #zhuYuanCaiaoFaTuiLiaoTask
        → CaiLiaoEjkApi#zhuYuanCaiLiaoHeXiaoTccV2(List<DTO_YF_YiZhuSqd>)
```

待发计费申请单由 `CaiLiaoEjkServiceImpl#getListZhuYuanJiFeiCaiLiaoSqd` 用 SQL 取，受参数【公用_住院耗材发放核销模式】（0 手工 / 1 自动 / 2 申请病区与执行科室对应二级库一致时自动）控制。住院侧的 `YiZhuZxServiceImpl#weiCaiZiDongZx` 虽然读同一个【卫材_发料自动执行】参数，但触发源是药房发药消息 `RDS_O13`、判库存用药品字典 `GY_YaoPinMcCd.kuCunGlBz`、且只做"执行计费"不发任何发料消息——**不能当住院发料通道用**。

住院若要做"执行后自动发料"，动代码前必须先定通道：按 `bingRenZyId` 即时触发既有定时任务（会一并处理该患者所有待发材料）还是新增按医嘱/费用定位的定向核销（跨 `mic-lc-zhuyuan`/`agg-zhuyuanyz`/`mic-yaokufang`/`bff-yaokufang`，需共享 `df-his-api` 契约与发布计划）。这是 DFHIS-32798 留下的未决问题。

## 住院侧的关联字段

- 费用行 `YZ_BingRenYzFy.yiZhuId → YZ_BingRenYz.yiZhuId`；库存标志 `kuCunGlBz`（0 不跟踪 / 1 跟踪，`KuCunGlBzEnum`）；卫材类型 `xiangMuLy="7"`（`XiangMuLyEnum.WEICAI`）。
- 住院请领单已在用费用表口径：`agg-zhuyuanyz YaoPinQlServiceImpl` 生成申请单时 `yiZhuSqd.setKuCunGlBz(yiZhuFy.getKuCunGlBz())`。
- 住院"检查登记后自动执行医嘱"默认关闭：`BingRenYzServiceImpl` 的 `autoExecuteAfterDengJi` 已被注释（DFHIS-30089），依赖它的需求要先确认现场实际开启的执行时机。

## 反方向：发料 → 自动执行（DFHIS-24612）

- 门诊：`jj-menzhen FeiYongServiceImpl#updateCaiLiaoFaYao` 与 `lc-menzhenjz MenZhenYzServiceImpl#updateCaiLiaoYz` 在 RDS_Z13 回来时按同一参数自动执行医嘱/费用；带 `ziDongHxMessageBz=1` 时不再重复执行一遍。
- 住院：`mic-lc-zhuyuan YiZhuZxServiceImpl#weiCaiZiDongZx`（RDS_O13）→ `zhiXingJf(weiCaiZdZxBz=1)`，此时 `isUpdateZxKs=false`（不改执行科室）。

## 改动前的检查项

1. 先查参数实时值（`dfhis_param_value`，参数名 `卫材_发料自动执行`），不要按需求正文猜格式。
2. 确认动作点属于"自动执行医嘱"的哪一次事件；**送检按现行需求不发料**，接收/采集/打印/执行/登记发料。
3. 复用 `MzChuFangSupport#sendWeiCaiZiDongFlMessage`，不要在 `MenZhenYzServiceImpl` 里那份同名私有死代码上改（无调用方，且参数读取不带应用号）。
4. 新触发点不需要自己写去重状态机；依赖 `getListDffWp` 的 `faYaoBz=未发药` 过滤即可，但单测仍要断言"不发重复消息"的边界。
5. 住院改动前先定通道，路径不清就标 `needs_clarification`，不要擅自新增跨服务契约。

## 关联技能

- `dfhis-tuiyao-qingling-chain` — 病区退药单/请领单链路（住院发料的入参来源）
- `dfhis-yiji-huajia-weicai-shuliang-sanyuan` — 医技划价卫材数量口径与费用行并发守卫
- `dfhis-weicai-zero-billing` — 门诊卫材不计费/0 价计费
- `dfhis-special-medication-dispensing` — 药房医嘱发药（药品侧，不是卫材核销）
