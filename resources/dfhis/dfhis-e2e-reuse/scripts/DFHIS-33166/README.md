# DFHIS-33166 门诊医生站 医保信息弹窗 关联诊断下拉遮挡"确定"按钮

**验证等级**：原始脚本，2026-11-13 在 152 环境实跑通过（缺陷态复现 + 修复态通过），未做脱敏改写，
本副本仅原样收录（依赖解析说明见下）。

## 场景

- 门户：`http://192.168.1.152:8015` 真实门户，登录后选【门诊医生站】→ 选科室【皮肤科门诊】。
- 页面：门诊病历 → 病人列表首行 DevExtreme 双击进病人 → 点"医保信息"图标 → 医保信息弹窗 → 展开【关联诊断】行。
- 断言目标：`df-page-select` 下拉面板是否仍挂在 `document.body`（`panelAttachedToBody`）、
  是否越出弹窗边界（`panelInsideDialog`）、弹窗底边与面板底边 y 坐标差、
  "确定"按钮中心点 `document.elementFromPoint` 命中的是按钮本身还是下拉面板（`isConfirmButton` / `insideDropdown`）。

## 关键配方

- 152 上参数【门诊病历_启用医嘱与诊断绑定模式】= 0，关联诊断行默认不渲染。
  脚本用 `context.route('**/api/gy-jichufw/canShuXxWh/getList*')` 在**浏览器侧**把该参数置 1，
  按真实代码路径渲染关联诊断，**不改数据库、不改服务端**（属条件构造证据，交付需标注）。
- 提示框（如"SQL执行异常"）是 `position:fixed`，`offsetParent === null`，
  关闭时要改用 `getBoundingClientRect` 判可见，否则会把"确定"按钮的命中点测量带偏。
- 部署版与本地修复版差分：`USE_LOCAL_BUI=1` 时用 `context.route('**/apps/00/**')` 把 BUI 请求回源本地
  `dist`（部署文件名带 hash，脚本会把 `js/app.<hash>.js` / `css/app.<hash>.css` 退化映射到本地同名主文件）。
- DevExtreme 病人行需要双击（先 `dispatchEvent(dblclick)` 再 `locator.dblclick` 兜底）。

## 运行

```bash
node yibao-zhen-duan-dropdown.js                     # 缺陷态（152 已部署 BUI）
USE_LOCAL_BUI=1 node yibao-zhen-duan-dropdown.js     # 修复态（本地 BUI 构建灰度替换 /apps/00/**）
```

- `playwright-core` 需自行安装或把 `node_modules` 软链到本目录；
  2026-11-13 实跑用的是 `DFHIS-33151/e2e/node_modules`（`chromium.launch({channel:'chrome'})`）。
- 口令读 `~/.dfhis-e2e-env` 的 `DFHIS_USERNAME` / `DFHIS_PASSWORD`，脚本内不含明文口令。
- 输出：同目录 `shots/<mode>/*.png` 与 `yibao-dropdown-result-<mode>.json`（含完整几何测量结果）。

## 关联交付

- 业务仓：`df-web-bui`（共享业务组件仓，应用号 00，部署路径 `/apps/00`），
  修复提交 `d0a0d0e`，分支 `hotfix-DFHIS-33166`；修复点为 `df-page-select` 加 `:popper-append-to-body="false"`
  + `select-wrap-class` 限高 + 弹窗体预留展开空间。
- 交付目录：`${YUNXIAO_WORKSPACE:-$HOME/workspace/yunxiao}/DFHIS-33166`（含 evidence、评论与云效回写日志）。
