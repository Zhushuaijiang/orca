---
name: dfhis-yiji-huajia-weicai-shuliang-sanyuan
description: 诊断 DFHIS 医技管理住院划价"医嘱执行数量与收费项目列表卫材数量不一致"类缺陷时使用。覆盖三源数量口径（yiciyl/fy.shuLiang/收费库净额）、saveYiZhuFy 费用行并发守卫、医嘱复核链路绕过 31315 守卫、秒级 xiuGaiSj 比较、站点"缺陷+程序未更新叠加"结论模式。来源 DFHIS-32668（2026-09-30 南阳南石）＋DFHIS-31315（2024 昌吉）。触发词：卫材数量不一致、医嘱执行数量 收费项目列表、yiciyl、yz_bingrenyzfy、费用行并发、医嘱复核 覆盖、已被他人修改。
---

# 医技划价三源数量口径与费用行并发守卫

## 三源对照（同屏三个数量不同源）

| 位置 | 来源 |
|---|---|
| 上方执行医嘱行数量列 | `yz_bingrenyz.yiciyl`（一次用量，df-web-yijigl zyHuaJiaMingXi4ZhiXingXm.vue dataField yiCiYl） |
| 下方「收费项目列表」 | `yz_bingrenyzfy` 中 `yiZhuId+zuFeiBz=0` 行**原样渲染不合并**（findByYiZhuIdAndZuoFeiBz，zhuYuanFeiYongLr.initData 无 merge） |
| 「项目明细」弹窗 | 收费库 `jj-zhuyuan/feiYong getFeiYongListByConditions`（feiYongMx.vue） |

三源数字互相矛盾时**先比收费库净额定真值**（计费侧净额=计费时点快照）。

## 计费/退费公式基准

住院诊疗/卫材计费与退费数量都以 `fy.shuLiang` **当时值**为基准（YiZhuZxServiceImpl zhenLiaoYiZhuJiFei：按次 jk1.shuLiang=fy.shuLiang×当日执行条数；退费=−(fy)−已退量 getSumTuiFeiSl）。fy 行被事后改写即三源漂移。

## 根因与修复

- `saveYiZhuFy` updates 分支原本**整行盲覆盖无并发校验**；「医嘱复核」链路 yiZhuFuHe→saveYiZhuFy **不经** DFHIS-31315 的医嘱行 concurrentUpdate 守卫，陈旧页面复核/保存可把已计费费用行改回旧数量（南石 fy=5/医嘱=3/收费净额=3 即此形态）。
- 修复 = updates 分支前置 `checkYiZhuFyUpdateConcurrency`：优先 `originalValues.xiuGaiSj` 快照（医嘱保存会把行上 xiuGaiSj 刷成当前时间，真快照在 originalValues）；**秒级 truncatedEquals**（毫秒 compareTo 会把秒级 JSON 时间误判冲突）；任一侧空跳过（老前端/历史数据）；不一致抛「医嘱费用[项目名]已被他人修改，请刷新界面后重新操作！」。同时覆盖 saveYiZhuXx 与 yiZhuFuHe 两链路。
- 同症状历史单 DFHIS-31315（昌吉）修复只守了医嘱行，位于 RC_2.16.1(e440eb06) 与 release_2.15.3_SP19_tag_260830——**现场同症状先问版本**（缺陷+程序未更新叠加是站点结论的常见形态）。

## 取证与本地验证

- `DFHIS-32668_verify.sql`（归档根目录）只读查出不一致行及修改人/时间。
- 本地构建：JDK11 + gradle 6.9.4 `--offline`；mic 仓缓存 jar 落后按 dfhis-api-snapshot-local-verify 口径处理后整仓可编；**APT 会顺手重生成本仓他人实体的 Q 类，提交前必须 checkout 还原、只 add 本次文件**。

## 关联技能

- 同模块不同缺陷——患者列表分页/分组键：`dfhis-yiji-patient-group-pagination`；门诊无给药方式费用仅显示行：`dfhis-yiji-jin-xian-xianshi`。
- 卫材零计费口径：`dfhis-weicai-zero-billing`；住院医嘱开立铁律：`dfhis-yizhu-kaili`。
- 卫材自动发料/二级库核销联动口径：`dfhis-weicai-faliao-auto-execute`。
