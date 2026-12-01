# 住院医嘱费用 qiangZhiBz 显示语义（DFHIS-32629）

## 口径（单一事实）

`yz_bingrenyzfy.QIANGZHIBZ`（费用级，非医嘱级）字典口径：**1/'1'/2/'2'=强制自费，0=否，空/null=普通（继续走医保判断链）**。

- 显示判断必须写白名单 `[1,'1',2,'2'].includes(qiangZhiBz)`；禁止黑名单式 `![0,'0'].includes(qiangZhiBz)`——后者把 null/undefined/未知值全部误判为"强制自费"。
- **与门诊口径同名不同域，勿混用**：`menzhen-yizhu-feiyong-yibao-consistency.md`（DFHIS-32021）里的 `qiangZhiBz` 是门诊医保保内外标志（2/4=保内、3/5=保外、0/1/null 不参与冲突判断）；本文是住院费用强制自费标志。

## 来源事故

DFHIS-32629（2026-09-29，昌吉州第二人民医院，飞检发现）：病区医生站 LIS 回传医嘱的收费项目显示"强制自费"，后台实际医保结算。

双点根因（均代码证实）：
1. 显示层：`df-web-zhuyuanysz` `yiZhuFyListExpand.vue`（约 :204）黑名单判断把 null 误显为强制自费。
2. 数据层：`df-sapi` `ZhuYuanYzServiceImpl` 外部回写费用生成点显式 `setQiangZhiBz(null)`——医嘱级 `yz_bingrenyz` 已默认 0，但费用级生成点没有。

**Why**：外部回传（LIS/sapi）生成的费用常不带该标志落 null，黑名单式判断必然误显；字典自费值只有 1/2。

## 修复模式（2026-09-29 已交付，分支 feature-DFHIS-32629）

- 显示层收敛白名单：`df-web-zhuyuanysz` 新增 `src/assets/utils/qiangZhiBzDisplay.mjs` 纯函数 `isQiangZiFeiBz`，空值/0 落入医保判断链；配 node --test 用例覆盖空、0、1/2 的数字与字符串双形态。
- 回写端默认 0：`df-sapi` 公共填充点 `setYiZhuFyDefaultValue`（LIS 检验/给药方式附加费）与 UDI 卫材 `newUdiWeiCaiFy` 显式默认 0。**医嘱级有默认 ≠ 费用级有——每个费用生成点逐一核对。**
- 存量 null 不订正：白名单兜底后空值语义即正确，无需数据变更 SQL。

## 排障路径（同型工单直接套）

"费用显示强制自费但实际医保结算"类工单：
1. 先查数据：目标费用行 `qiangZhiBz` 是否为空。
2. 查显示端：grep `qiangZhiBz`，判断是黑名单还是白名单写法。
3. 查回写端：`df-sapi` grep `setQiangZhiBz`，核对各费用生成点默认值。

## 未修复同型隐患

`df-web-cdr/src/views/home/CaseRecord.vue:389` `getIsXianZhiSyZiFeiSm` 同黑名单写法，但它是门诊链路（winbff-linchuangmz 就诊数据），DFHIS-32629 未覆盖。后续收到 CDR 病历夹"强制自费"误显工单时，直接套同一白名单修复。
