# 预入院转门诊结算的门诊病历复制（DFHIS-33553）

## 场景

入院准备中心预入院患者转门诊结算后，新生成的门诊就诊记录病历是空白的。入口：`df-bff-zhuyuansf` `RuYuanZbServiceImpl.bingRenZhuanMz`（`/bingRenZhuanMz`）。

## 根因（已证）

- `bingRenZhuanMz` 只复制就诊信息、医嘱与申请单，从未查询/赋值 `bingRenJzXx.setDtoZjJiuZhenBlExList`，新就诊没有病历行。
- 下游 `df-mic-lc-menzhen` `JiuZhenBingLiServiceImpl.getListJiuZhenBlByJiuZhenId`（约 L191）误调 `getWenJianNr_XML()`，导致 `wenJianId_XML` 对应的 XML 文书不从 OSS 下载；异常分支把 `wenJianNr` 置成占位文案「文件下载失败!」。

## 错误做法

- 改下游 `getListJiuZhenBlByJiuZhenId`：高频公共读链，会冲击 `maySonMixin.js` 与病历质控。
- 改前端 `df-web-menzhenysz`：前端直接渲染 `MZBL.wenJianNr`，不是前端问题。
- 先写新就诊再补病历：OSS 下载失败时已产生远程写操作，留下半成品。
- 复制时保留原 `wenJianId*`：新旧就诊共用同一 OSS 文件，改一份影响另一份。
- 只校验 OSS 返回非空字节：全空白正文仍会把空病历当成复制成功。
- 新就诊只清归档锁：继承留观、作废或旧审计状态后，可能被门诊病历写权限守卫拦住。
- 直接搬入院诊断的主键、父诊断指针与顺序号，或把多条入院主诊断全部保留：会产生跨就诊悬空引用、多个主诊断及乱序。
- 病历随 `saveMenZhenBl` 保存，诊断却另调 `saveMenZhenZhenDuan`：本链路会引入额外远程写入及 TCC 空回滚分裂；诊断应随主聚合同事务落库。

## 正确做法（已交付实现）

- 在 `df-bff-zhuyuansf` 单仓补读：`buildTransferredJiuZhenBlList(原 jiuZhenId, 新 jiuZhenId, 患者 ID)` 在任何远程写操作之前完整准备原门诊病历（`zj_jiuzhenbl` 的 `MZBL` + 结构化分项）与全部独立 OSS 文书（`wenJianId`／`wenJianId_HtMl`／`wenJianId_XML`／`wenJianNr_HtMl` 及可选 `wenJianId_HtMlYl`），再 `setDtoZjJiuZhenBlExList`。
- `MZBL` 行按文件 ID 逐个从 OSS 下载正文；下游返回「文件下载失败!」占位文案时重新下载；下载失败、空字节或 UTF-8 解码后全空白都在任何写操作前 fail-closed 抛错。
- 复制行重置：`jiuZhenBlId` 与四个 `wenJianId*` 置空（交门诊保存链生成独立新文件），`zuoFeiBz`／`daYinBz` 归零，作废、打印、审计人时间字段清空；源行 `zuoFeiBz=1` 跳过。
- 新就诊除重置 `guiDangBz=0`／`guiDangSj=null`／`bingLiDyBz=0` 外，还要重置 `liuGuanZt=0`、留观科室与起止时间、`zuoFeiBz=0`，并刷新结诊及修改人时间，避免继承旧锁态。
- 诊断通过 `bingRenJzXx.setDtoZjZhenDuans` 随 `saveMenZhenBl` 同事务原子落库，不单独调用 `saveMenZhenZhenDuan`。
- `buildTransferredZhenDuanList` 入院主诊断优先，补全原门诊非重复的次要/中医诊断；入院诊断为空时回退原门诊诊断。清空 `zhenDuanJlId`／`fuZhenDuanJlId`／`yuanZhenDuanJlId`，西医与中医各只保留首条主诊断、其余降为对应次诊断，并按组将 `shunXuHao` 从 1 连续重排；院区按新就诊、上下文依次兜底。
- 原门诊无病历 → 正常放行；源记录无 XML 文件 ID → 保留库内 HTML、不调 OSS。

## 验证与交付

- 首版 `RuYuanZbServiceImplZhuanMzTest` 8 例中修复前 7 例失败；独立评审又检出诊断原子落库/顺序与悬空指针、留观及作废状态、全空白 OSS 正文等缺口。终版定向测试 14/14、全模块 37/37 通过，`bootJar` 成功。Gradle 6.8.3 + Zulu JDK 1.8.0_504。
- 提交 `bc60e7c9`（`feature-DFHIS-33553`，基线 `RC_2.16.1_250514`），远端回读一致；交付评论 `25001437`；云效已转开发测试（服务端变更 `df-bff-zhuyuansf：feature-DFHIS-33553`、是否AI修改 是）。
- 已排除：住院收费处 `jieSuanFs=8`（出院结算路径，与预入院转门诊无关）。
- 后续独立评审修复提交 `bcecc00e` 已推送；首版与修复两笔已 cherry-pick 到 16.1，目标线 tip `5b234595` 已推送并远端回读，钉钉通知成功。评审与验证评论 `25001647`；运行态仍待目标线部署后复验。

来源：DFHIS-33553（黄岩三院，2026-12-13 交付）。关联：`dfhis-domain-menzhen`。
