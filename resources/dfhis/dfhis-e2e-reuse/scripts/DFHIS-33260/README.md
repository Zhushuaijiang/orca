# DFHIS-33260 MDT 已接受按钮互斥只读验收

## 已验证场景

2026-11-24 在 151 真实门户和远程 Docker Chromium 通过：

- 病区医生站进入会诊查询，使用组件 `radio='1'`、`radioFq='0'` 和真实 `querySearch()` 选择“已会诊+接收”。
- `/apps/00/**` 回源到最终 `df-web-bui/dist`，证明运行的是被测构建。
- 参数接口在弹窗打开后才返回目标值；浏览器侧构造【会诊_多学科会诊模式】=`2|1`、【会诊管理_MDT会诊会诊意见填写模式】=`2`，不改数据库或服务端配置。
- 列表原始状态可能以 `false/true` 返回，布尔候选只用于定位；最终必须以申请单组件的 `shenQingDanZt` 为准。
- 最终表单为 MDT、`shenQingDanZt`、书写模式 1、MDT 意见模式 2。操作区无“接受/接受并完成”，保留“完成/暂存/取消接受”。
- 全程只读，未点击接受、完成、暂存、取消接受或其他业务写按钮。

## 运行前提

- 使用仓库 Node 18 + Yarn 构建最终 `df-web-bui/dist`。
- 将最终 dist 放到 `<artifact-root>/DFHIS-33260/dist`。
- 脚本为 `<artifact-root>/DFHIS-33260/verify-huizhen-accept-buttons.cjs`。
- 通过 `his-workflow.mjs ui-e2e-sandbox` 运行，base URL 为 `http://192.168.1.151:8015/`。
- 凭据仅由批准的进程环境注入 `{{SECRET_1vyq8qsi}}`，不写入脚本、报告或截图。

## 证据

脚本输出 `evidence/accepted-mdt-runtime.json`、脱敏操作区截图、`outcomes.json` 和 `reports/results.xml`。截图只包含按钮，不包含患者信息。早期登录或筛选脚本失败不是产品缺陷，最终通过结果以该脚本和 sandbox manifest 为准。
