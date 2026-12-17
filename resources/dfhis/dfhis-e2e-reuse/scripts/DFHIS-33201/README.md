# DFHIS-33201 开立证明只读 / 权限竞态

- `e2e-33201.js`：首轮脚本（2026-11-17，151 壳 + devDebug 8020）。**注入了三级权限接口返回值**，只能验证「权限已就绪」时的只读矩阵；该轮 7/7 全绿后需求被测试重开，不能作为权限门禁的验收依据。
- `e2e-reopen-shell.js`：重开修复后的新旧包对照（2026-11-24，原样执行过的脚本）。真实登录、真实患者、真实权限接口返回（只扣住约 14 秒再原样放行），旧包 8021 / 修复包 8020 跑同一流程。旧包 `EXPECT=defect` 9 项缺陷断言全部复现，修复包 `EXPECT=fixed` 15 项全过。
  - 运行：`NODE_PATH=<playwright-core 所在 node_modules> PORT=8020 LABEL=fix EXPECT=fixed node e2e-reopen-shell.js`；旧包把 `PORT=8021 LABEL=base EXPECT=defect`。
  - 依赖：DFHIS-32077 keeper（`~/.claude/skills/dfhis-e2e-reuse/scripts/DFHIS-32077/e2e/e2e-v2.js`，运行时正则提取账号、患者、接口路由）、`~/.dfhis-e2e-env` 的 `DFHIS_PASSWORD`、两个本地 dev server（`NODE_OPTIONS=--openssl-legacy-provider node_modules/.bin/vue-cli-service serve --port <端口>`）。
  - 阳性对照：`PORT=8020 LABEL=fix-allowed EXPECT=allowed-control` 把权限接口改写为有权限（仅此模式），断言同一份他人证明可编辑、键盘输入进入正文、完成/打印可用（2026-11-24 pass=6 fail=0）。
  - 改写披露：列表接口返回的开单医生统一视为「其他人」（`NO_REWRITE=1` 可关闭；库里其他医生开立的证明是 2024 年就诊，登录账号病人列表查不到）。环境变量 `PATIENT` 可换患者。
- `e2e/reopen-browser.cjs`：真实 Chrome + 内网 RichEdit 的脱敏对照（合成 RTF，不登录）。`BASELINE_REV=8b568381e` 跑基线复现，缺省跑修复包 6 场景。控件资产目录写在需求目录 `e2e/reopen-assets-path`（`~/.cache/dfhis-richedit-33201`）。
- `tools/mask-evidence.py`：把截图裁剪并遮罩患者信息后拼成证据图（≤ 64KB），坐标按 1680x980 视口的截图标注，换分辨率需重标。

取证纪律见 memory `richedit-readonly-e2e-verify`、`permission-gate-e2e-real-response-ab`。
