# DFHIS-33292 会诊科室级医嘱 E2E

验证日期：2026-11-23。结果：远端 Docker Chromium 7/7 通过，未执行提交、接受、保存或收费。

## 场景

- 151 真实门户登录病区医生站，最终 SP20 `df-web-bui` dist 通过 `/apps/00/**` route 覆盖。
- 双击患者卡，处理“选择开单科室”弹窗后点击 F8会诊。
- 邀请科室使用 152 已有配置“疼痛科门诊”(26383)，普通验证 `1017748`，急诊验证 `1017749`。
- 断言真实 API 入参、5 个项目 ID 顺序、默认“院内会诊”和 `departmentConfigured=true` 下的禁用状态。
- 截图隐藏 `.patient-info`，只保留目标弹窗，不上传患者信息。

## 复用要点

- 脚本内的静态服务读取 `<artifact-root>/DFHIS-33292/static-dist`，运行前把最终 `df-web-bui/dist` 复制到该目录，不依赖 Mac 端口，也不需要关闭浏览器安全。
- 通过 `dfhis-ui-test-delivery/scripts/run_container_ui_test.py` 在远端容器执行，凭据只走 `DFHIS_USERNAME` / `DFHIS_PASSWORD`。
- “选择开单科室”要在可见 wrapper 内选择“当前登录科室”或“患者所属科室”，再点确定；不要在全文档找同名隐藏副本。
- 科室输入用真实 `input[placeholder="请选择科室"]`，逐键输入 `TTKMZ`，候选行点击后必须再按 Enter；`fill()` 或不回车只得到高亮，`yaoQingKsId` 仍为空。
- 切换普通/急诊会按既有产品逻辑清空邀请科室，需重新选择，不能把它误判为科室配置失效。

运行入口：`automation/test_dfhis_33292.cjs`（包内同名副本）。输出含 `evidence/network/case-outcomes.json`、`reports/results.xml` 和两张脱敏截图。
