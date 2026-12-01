---
name: dfhis-ruyuanzb-zhuanyuan-feiyongrq
description: 开发或排障 DFHIS 预入院（入院准备中心）费用转入院后发生日期/计费日期不同步时使用。覆盖预入院计费时序、bingRenZhuanRy 唯一落库路径、参数【入院准备中心_转入院是否同步费用日期】、母婴费用行关联口径、fashengrq/jifeirq 双列同步。来源 DFHIS-32512（2026-09-19 黄岩三院，四轮重开）。触发词：预入院费用、转入院、费用日期同步、转医保提示费用时间在入院之前、muQinZyId、zy_feiyong1 fashengrq jifeirq。
---

# 预入院费用转入院日期同步

## 业务时序（DFHIS-32512）

预入院登记只生成 `zy_jifeidan`；但检验执行/报告审核、检查登记**实时计费**（yiJiJiFei→bingRenJf→feiYongZy）不区分预入院（zaiyuanzt=-1），当天即写 `zy_feiyong1`。转入院后费用日期早于入院日期 → 医保上传报错。

## 修复口径

- 转入院唯一落库路径 `YuYueBrServiceImpl.bingRenZhuanRy`（住院收费入院登记检测预入院也改调此接口，bingrenzyid 不变）。
- 参数【入院准备中心_转入院是否同步费用日期】（默认 0 不启用）。
- `FeiYong1DslRepositoryImpl.zhuanRuYuanTongBuFeiYongRq`：限定 `jiesuanxh=0` 且 fashengrq 早于新入院日期；**faShengRq 与 jiFeiRq 两列同时**更新为新入院日期（测试口径以最新评论为准，见下）。
- **母婴口径**：婴儿费用行挂婴儿自己住院 ID、经 `muQinZyId`=母亲住院 ID 关联，同步范围必须 `bingrenzyid=转入院ID OR muQinZyId=转入院ID`（与 feiYongJs/quXiaoJs 母婴同查口径一致）。
- 同步异常 try/catch 只记日志**不阻断转入院**。

## 重开教训（四轮，入 dfhis-reopen-lessons 同源）

- 测试口径反复（"只调发生日期"→"两列都调"）：**口径以最新评论为准，交付评论显式声明"以本条最新评论口径为准"**。
- 云效附件不可删除：作废版与新版并存时，评论里逐字节声明用哪版。
- 四轮改动 squash 为单 commit（90da11776）。

## 关联技能

- 入院准备医嘱打印标志与护士签名：`dfhis-ruyuan-zb-dayinbz`；补充检查导入：`dfhis-ruyuanzb-buchong-import`。
- 出院后三方报告回传 40001 与出院计费拦截（yiJiJiFei 的 zaiYuanZt==2 分支）：`dfhis-jianyan-jiancha-chuyuan-jifei`。
- 重打开通用自查：`dfhis-reopen-lessons`。
