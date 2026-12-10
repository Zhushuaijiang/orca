# DFHIS-33172 门诊西成药 Enter 滚动与焦点验证

源脚本于 2026-11-15 在 151 的 SP20/修复前灰度包以及 199 当前 `/apps/04` 发布包实际执行。最终 199 场景通过：选中“银杏叶滴丸”，Enter 后进入剂量输入框，主容器滚动差分 0，无显式定位或 `scrollIntoView` 调用。未点击保存或完成。

本目录是移除本机绝对路径和默认凭据文件后的参数化副本，仅做语法校验，未重新执行浏览器流程；原运行报告和截图留在需求归档的 `e2e/` 下。`prepare-test-visit.js` 停在收费弹窗，未作为 keeper 收录。

## 依赖与凭据

- Node.js 与 `playwright-core`；使用本机 Chrome（`channel: 'chrome'`）。
- 口令优先读 `DFHIS_PASSWORD`。151 可用 `DFHIS_CREDENTIAL_FILE` 指向纯口令文件；199 可用 `DFHIS_PORTAL_CREDENTIAL_FILE` 指向含 `DFHIS_PASSWORD=...` 的本地未纳管文件。
- 不含口令、token、`.cred`、node_modules、报告或截图。

## 运行

已部署 199 包：

```sh
DFHIS_PASSWORD='由安全凭据源注入' \
BASE_URL='http://192.168.199.101:8015' \
DEPARTMENT_NAME='测试门诊科室' \
TEST_CARD_NO='运行时指定录像中的既有测试患者' \
DRUG_KEYWORD='银杏' \
MODE='199-deployed-final' \
node e2e/drug-enter-scroll.js
```

151 灰度本地门诊子应用：

```sh
DFHIS_PASSWORD='由安全凭据源注入' \
BASE_URL='http://192.168.1.151:8015' \
APP_PORT='8022' \
DEPARTMENT_NAME='皮肤科门诊' \
TEST_CARD_NO='运行时指定既有测试患者' \
DRUG_KEYWORD='银杏叶提取物片' \
MODE='sp20' \
node e2e/drug-enter-scroll.js
```

可选环境变量：`DFHIS_USERNAME`、`E2E_OUTPUT_DIR`、`VIEWPORT_WIDTH`、`VIEWPORT_HEIGHT`、`ENTER_TIMING=selected|loading`。默认视口为 1280x686。药品若默认库存筛选无结果，脚本会点“包含无库存”并恢复输入焦点。

## 判据与边界

只以 JSON `verdict` 判断：成功选药、`scrollDelta=0`、仍在处方区域、焦点进入下一输入列，并检查 Enter 差分窗口内的定位/滚动调用和失败请求。脚本主动定位产生的早期 `scrollIntoView` 事件不属于 Enter 结果。

`ENTER_TIMING=loading` 只是尽量靠近下拉查询窗口；若网络在下拉挂载前已返回，不得声称精确复现慢速 loading。151 修复前 baseline 也曾通过，不能据此构造修复前后因果结论。新增空行只在页面内存中操作，不保存业务数据。
