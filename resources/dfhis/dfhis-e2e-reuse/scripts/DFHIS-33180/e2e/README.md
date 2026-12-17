# DFHIS-33180 病案首页签名锚点对照

## 证据状态

- 原始脚本于 2026-11-15 在 151 真门户、同一 RC 基线、同一测试科室与患者下完成 baseline/fixed 两轮页面级验证。
- 基线：真实签名记录接口 HTTP 200、returnCode=1；记录 1 次不含职工信息的锚点 41 通知；签名成功与插件失败提示同时出现。
- 修复：真实签名记录接口 HTTP 200、returnCode=1；锚点 41 调用 0 次；仅出现签名成功提示。
- 本目录副本只做了本机路径、门户地址和凭据输入参数化，并执行 `node --check`；未重新执行浏览器验证，不能沿用原脚本的新一轮通过标签。

## 使用前提

- 仅限明确授权的公司测试环境。脚本会调用真实 `jj-zhuyuan/ca/saveQmJlList`，给当前选中的首个测试患者新增签名记录，不要在医院生产环境运行，也不要盲目反复执行。
- fixed 模式需要先在 8028 启动待验 `df-web-zhuyuanysz`，并让其 `/api` 代理到与 baseline 相同的 151 后端。
- 需要本机 Chrome、Node 22 和 `playwright-core`。可用 `PLAYWRIGHT_MODULE` 指定已有模块的绝对路径，不在技能包携带 node_modules。
- 凭据优先取 `DFHIS_USERNAME` 与 `DFHIS_PASSWORD`/`E2E_PASSWORD`。未提供时，从 `DFHIS_ENV_FILE` 指定的授权环境资料中读取 `web入口地址` 行；默认读取公司环境技能正本。口令不写入脚本、结果或日志。
- 默认门户是 `http://192.168.1.151:8015/`，可用 `DFHIS_PORTAL` 覆盖。

## 运行

在需求归档根目录执行，或用 `DFHIS_REQ_DIR` 指定输出根目录：

```bash
node /path/to/verify-qianming-anchor.cjs baseline
node /path/to/verify-qianming-anchor.cjs fixed
```

结果写入 `<DFHIS_REQ_DIR>/evidence/ui/` 和对应终端输出。`fixed` 通过 `devDebug=test` 与 `df-web-zhuyuanysz=//localhost:8028` 挂载本地包。

## 验证边界与复用要点

- 真实病案首页可能位于多层 qiankun/iframe 内，不能用门户主帧或外层 `patient-iframe` 代替。脚本按可见「病案首页」文本重新定位真实表单帧，再递归寻找可见 Vue 页面实例。
- 锚点通道是记录后透传：保存原始 `executeAnchorPluginAction`，记录 `maoDianDm`、入参键和职工信息存在性后继续调用真实插件，不是完全替换插件。
- 测试患者动态表单未渲染签名按钮插槽，脚本调用真实病案首页 `handleQianMing('zhuYuanYs', ..., false)`，结果明确记录 `componentInvoke=true`，不能描述成按钮点击。
- 为隔离签名后的通知缺陷，浏览器会话内临时启用账户签名，并桩掉首页必填校验、保存前置、账户确认和定位弹窗；真实签名记录接口与插件执行通道未桩，未写环境参数。
- 本用例不验证运城口腔真实 CA 厂商联调，也不覆盖取消签名或 SP16 发布验收。这些仍需由开发测试和现场完成。
- toast 通过 MutationObserver 捕获，避免等待后消失造成假阴性；成功消息可能出现在 top window，而非当前表单帧。
