---
name: dfhis-menzhen-jiuzhen-zifei-switch
description: DFHIS 门诊就诊级自费切换链路口径（zj_jiuzhenxx.zifeibz）。用于门诊接诊自费切换、病人列表自费标识列、患者头部自费标志入口、权限点【门诊就诊_选择患者自费结算】、就诊级 ziFeiBz/zifeibz 下发与写入、mz_yizhu/mz_yizhufy qiangzhibz/zifeibz 写入点、检验检查申请单保存后能否改、收费按费用行分账与自费转医保、10367 医保自费状态字典与后端 QiangZhiBzEnum 不一致、批量自费与就诊级切换关系、切换接口形态/存量同步/收费并发/取消恢复/权限落点拍板等需求或排障。触发词：自费切换、自费标志、zifeibz、ziFeiBz、选择患者自费结算、保外自费、收费并发、就诊级自费。来源 DFHIS-33002/DFHIS-33002（2026-11-03 开发侧链路核实，纯只读；需求待需求方裁定，未进编码）。
---

# 门诊就诊级自费切换链路口径（DFHIS-33002/DFHIS-33002，2026-11-03 核实）

需求现状：needs_clarification。5 个拍板问题待需求方裁定——Q1 范围与术语、Q2 切换接口形态与权限校验落点、Q3 存量已保存未收费记录同步资格与收费并发、Q4 取消切换恢复规则与原值留痕、Q5 权限三层各自控制点（头部展示/操作入口/服务端写入）。裁定并重跑需求讨论至 ready_to_build 前不得编码、不得流转状态。完整证据（13 条代码可证事实，带文件行号）在 `/Users/jianzhu/workspace/yunxiao/DFHIS-33002/dev_chain_verification.md`；云效进展评论 id 24030253（明确注明未裁定）。

## 基线

- df-web-menzhenysz 最新基线 = `origin/RC_2.16.1_250514`；该仓 master 与 2022 年 worktree HEAD 同源陈旧，核实现状勿按 master/本地 HEAD（同 dfhis-menzhenysz-frontend-map 的迭代基线分支陷阱）。后端 df-mic-lc-menzhen / df-bff-lingchuangmz / df-bff-guahaosf / df-mic-shengqingdan 同 RC 线，df-his-api @ dev。

## 代码可证口径（错误做法 → 正确做法）

1. **zifeibz 是休眠字段，别当现成链路**：`zj_jiuzhenxx.zifeibz` 列（活库 smallint）、实体 `ZJ_JiuZhenXx.java:428-430`、共享契约 `DTO_ZJ_JiuZhenXx.java:412` 都在，但全后端无任何写入点。df_lc_menzhen 无非医保原因列，"原因管理"需 DDL。
2. **列表下发无需 df-his-api 契约变更**：`getJiuZhenHzWeb` → BFF 本地 `DTO_ZJ_JiuZhenHzxx` extends 共享 `DTO_ZJ_JiuZhenXx`；mic `getMenZhenJzXxByConditionsV2` selectFrom 完整实体（ZjJiuZhenXxDslRepositoryImpl:1334-1349）。传播路径已在，当前值全 null。病人列表现无就诊级自费列（columnConfig.js 只有"自费金额 ziFeiZje"），列机制支持默认隐藏+医院自行开启。
3. **权限点不存在，挂载机制成熟**：【门诊就诊_选择患者自费结算】gy_caidan 活库查无、前端 RC 无引用。可挂 `activeCaiDan.anNiuList`（菜单 zuJianList 过滤 `quanXianKj==='按钮'`，yunXuSy=quanXianBz!==0），cmpJianChaCz 批量自费（quanXianKjKey='批量自费'）即先例。患者头部 RC 无自费条目；头部动态配置+双击弹窗模式参照担保（df-web-main patient-info.vue 双击 keyMap {'标签','担保'} → danBaoListDialog）。
4. **updateJiuZhenXx 不可复用为切换接口**（BingRenXxController:78 → ServiceImpl:242-263，repo:192-224）：覆盖约 24 字段＋写看诊信息/看诊日志＋锁医嘱（updateYiZhuXiuGaiBz），且不含 ziFeiBz。generic `/updateJiuZhenXxById` 是全 bean update，语义取决于 BaseRepository（已发布 jar 无本地源码，空值语义未知，勿盲用）。正确模式：定向更新先例 `updateYiBaoJsYlLbByJiuZhenId`（JiuZhenController:227 → repo:1903，只更 2 字段）、`updateJieZhenSjByJiuZhenId`/`quXiaoJieZhenByJiuZhenId`（带状态谓词）；入参复用 DTO_ZJ_JiuZhenXx，无需 df-his-api 新契约。
5. **就诊级标志对现有写入链零作用**：后端保存医嘱/费用默认 `setZiFeiBz(0)`/`setQiangZhiBz(0)`（ApplicationServiceImpl:472,1634 等）；qiangZhiBz∈[2,3]→派生 ziFeiBz=1=1 与 医嘱→费用→申请单（sqd.ziFeiBz=findYiZhu.ziFeiBz，cmpJianChaCz:4316/4350/4654）的传递都发生在**前端保存报文构建**。服务端没有"按就诊级标志统一赋值"的强制点——切换方案要落到服务端才有强制力。
6. **"申请单保存后不可改"是前端约束，不是服务端状态机**：df-mic-shengqingdan `saveJianYanSqd` 修改分支(:239-245)只补修改人/时间后整单 saveAll，无已收费/已执行拦截、无字段白名单、无并发收费重检（拦截只在删除分支：zhiXingBz==1 已执行拒、jiFeiBz 已收费拒；检查 `saveJianChaSqd` 的删除校验还被注释）。切换自费要联动存量申请单时，服务端须自行加收费/执行重检，勿信"保存后不许改"。
7. **收费按费用行 ziFeiBz=1 分账，完全不读 zj_jiuzhenxx.zifeibz**（df-bff-guahaosf FeiYong2entity.chongSuanFeiYong2：ziFeiBz=1→自理 0/自费金额=结算金额）；自费转医保（zhuanYiBaoJsBz=1）整单重置 ziFeiBz=1/qiangZhiBz=0 并按医保限定支付重算（MenZhenSfServiceImpl:277-293）。就诊级切换不会自动改变已生成费用行归属——存量费用行同步口径必须拍板（Q3 收费并发同源）。
8. **费用行定向更新先例有坑**：`tiaoZhengFeiYongLx`（MzYiZhuFYDslRepositoryImpl:1905-1911）按费用 ID 更 ziFeiBz=1+feiYongKz，**无收费状态谓词**——复用必须自行加 shouFeiBz/jieSuanId 重检，防已收费行被改。
9. **字典宽于枚举**：10367 活库 = 0 普通/1 强制公费/2 保内自费/3 保外自费/4 医保内保孕自费/5 医保外保孕自费；后端 `EnumUtil.QiangZhiBzEnum` 仅 0/1/2（无 3）。前端把 2/3 都视为自费。别拿字典值直接喂后端枚举。
10. **DFHIS-32862 批量自费已存在**（行级，已交付 RC，见 dfhis-menzhenysz-frontend-map 批量自费节）：检查治疗/西成药工具栏批量自费只改未保存表格行、保存时持久化。就诊级切换与其是两层，关系属 Q1 范围问题。"自助机/掌上医院禁止医保结算"当前无实现（df-bff-guahaosf/df-bff-zizhuji 均未引用）。

## 拍板前不要做

- 不要把 5 个拍板问题当已裁定；不要在裁定前编码、改业务代码或流转工作项状态（DFHIS-33002 保持"待开发"）。
- 复核现状时先按本节基线切 RC 分支只读核实，勿沿用更早时点的行号/结论；实现时以 `dev_chain_verification.md` 归档为起点，重新 diff 当前 HEAD。

## 关联技能

- `dfhis-menzhenysz-frontend-map`：批量自费按钮与 df-popover 权限晚到陷阱（DFHIS-32862）、迭代基线分支陷阱、anNiuList/quanXianKjKey 按钮权限机制、参数/字典前端链路。
- `dfhis-yizhu-kaili`：医嘱开立与费用 dtoState 状态机、重复计费防护铁律（费用行写入防护同源）。
