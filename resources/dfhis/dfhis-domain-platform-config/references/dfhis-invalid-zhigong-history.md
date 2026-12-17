---
name: dfhis-invalid-zhigong-history
description: 诊断 DFHIS 停用/离职职工历史业务数据回显报错（护理记录单打开报服务端错误、历史单据签名人查不到）时使用。覆盖 getByIdList 有效状态过滤陷阱、getListById 历史回显口径、新增入口仍过滤有效的边界。来源 DFHIS-32593（2026-09-25 周口永兴）。触发词：停用职工、离职职工、护理记录单报错、getProcessedHuLiJlNew、历史记录职工信息、职工无效状态。
---

# 停用职工历史数据回显

## 根因（DFHIS-32593）

工号停用 → 职工无效状态 → 病区护士站打开护理记录单 `lc-bingliku/huLi/getProcessedHuLiJlNew` NPE「服务端错误」：原实现按签名人 id 调 `getByIdList`，该查询**额外要求当前状态有效**，签名人全停用时返回空集合，病历库对空结果直接取流空指针。记录人姓名本身存在护理记录行上（所以不是"姓名丢了"，是查询挂了）。

## 修复口径

- **历史回显只按 `zhigongid` 调 `getListById`**（不带有效状态条件），停用职工也能取回岗级和 CA 文件。
- 职工数据为空时仍返回记录行+姓名，不 NPE。
- **不放宽全局 getByIdList**（其他业务仍只查有效）；旧接口 `getProcessedHuLiJl` 同样处理。
- 边界：新增/修改记录人下拉**仍过滤有效**（护士类别+未作废+有效状态），前端无需改。

实锚：df-mic-bingliku hotfix-DFHIS-32593 f2adf875，HuLiJlServiceImplTest 4 例（停用签名人/职工空/无签名人/旧接口）。

## 通用化

"停用/离职职工的历史单据回显"是一族问题：任何按 id 反查职工信息的**历史展示**链路都应走不带有效状态的查询，**新建/选择**链路才过滤有效。注意归档正文可能含现场凭据，引用须脱敏。

## 关联技能

- 护理记录单相关：`dfhis-luoning-morning-peak-patrol`（护理域性能）。
- 护理记录单前端编辑保存/显示链路（editInfo 残留旧值、下拉保存还原、value/label 显示）：`dfhis-huli-jilu-edit-save-chain`。
