---
name: dfhis-admission-dept-consistency
description: 诊断、修改或评审 DFHIS 入院登记/入科后患者科室与入院登记科室不一致（科室被"重置"为住院证科室）类问题时使用。覆盖入科/分配床位/修改入院时间不写科室的后端口径、入院登记保存时科室下拉对象与 ruYuanKsId 标量同步缺失、显示与入库不一致的定界方法、病区日志（zy_bingrenczrz）时间线取证。来源 DFHIS-32515（2026-09-17，康乐县人民医院）。
---

# DFHIS 入院登记/入科科室一致性排查口径

## 适用症状

- 入院登记时把入院科室从住院证科室改为别的科室，入科后患者科室显示为住院证科室。
- 界面显示科室与 zy_bingrenxx.ruyuanksid 入库值不一致。

## 后端定界（已验证，勿重复排查）

入科链路**不写**入院科室/当前科室，先排除：

- 入科/分配床位：`df-agg-chuangweigl` ZhuYuanCwGlServiceImpl.ruKe（约 L547）→ `df-mic-jj-zhuyuan` BingRenXxServiceImpl.updateBingRenXxByRkCwFp（约 L2365）/ updateBingRenXxByCwFp（约 L2479）。两端都是先实时查库再选择性 set（床位/医生/入科标志/入院时间），不含科室。
- 入科抽屉的"修改入院时间"是同一次 ruKe 调用顺带（ruYuanRqXiuGaiBz），只改 RUYUANRQ/SHOUCIRKRQ/ZY_JIESUAN.KAISHISJ，病区日志会同时产生"修改入院时间"+"分配床位"两条。
- 换床/转床/包床/取消入科均不写科室。

会写 zy_bingrexxx 入院科室的路径：入院登记保存（取前端表单值）、修改患者入院信息（床位牌右键，取弹窗快照）、修改首页、转科/取消转科、病案首页保存（ba 快照回写）、自助机/df-sapi 登记（取 zy_yuyuebr 预约单=住院证科室）。

## 取证方法

病区护士站 病人综合查询→病人操作日志（zy_bingrenczrz）：找"修改患者入院信息"记录的**原内容**——它是从库里实时读的，能锁定库中科室在什么时间点是什么值，据此判断"科室被重置"还是"登记时就没存进去"。

## 前端根因与修复口径（df-web-zhuyuansf 入院登记）

- 入院登记提交的是保存瞬间表单深拷贝里的 ruYuanKsId 标量（ruYuanDjSave.js handleFormSave，contentInfo 深拷贝约 L598）。
- 科室下拉对象（ruYuanKs）→ 标量只靠 changeRyKs（check.js 约 L983）和 watcher（check.js 约 L314）同步；调入病人后的异步回填（duKa.js 分批 patch、锚点插件 mergeData）可只写标量不动对象 → 界面显示 A、提交入库 B。
- 修复：handleFormSave 保存时以对象为准回写标量（与 ruYuanBq 在 L363-364 的既有写法对齐，带 `|| 原标量` 兜底），保证所见即所交。参考 hotfix-DFHIS-32515（3f7c424a）。
- 婴儿转入院（operation.js 约 L352）对象与标量同步构建，回写为无操作；修改首页科室禁用（ruYuanKsDis）时对象由库值构建，回写也是无操作。
- 护士站模式（shiFouHsZ=修改首页 且非收费系统）下入院科室禁用不可改，科室差异无 shiFouHsZ 分支。

## 表/字段

- ZY_BINGRENXX：RUYUANKSID/MC（入院科室）、DANGQIANKSID/MC、GUANLIKSID、RUYUANBQID、SHOUCIRKRQ（界面"入院时间"）、YUYUEID。
- ZY_YUYUEBR：住院证预约单（科室=门诊开证科室）；门诊住院证实际存在 ZJ_MENZHENBRXX.RUYUANKSID，无独立 mz_zhuyuanzheng 表。
- ZY_BINGRENCZRZ：病人操作日志（原内容/新内容取证）。

## 遗留手段

若修复后现场仍复现，抓 `/winbff-zhuyuansf/bingRenGl/ruYuanDj` 请求体 dtoZyBingRenXx.ruYuanKsId 实值，即可定案是哪个环节写入。

## 关联

- 入科时"默认医疗组"选错（虽同属入科抽屉，但链路独立）见 `dfhis-ruke-yiliaozu-moren`。
