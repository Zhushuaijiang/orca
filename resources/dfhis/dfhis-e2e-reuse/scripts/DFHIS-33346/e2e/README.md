# DFHIS-33346 [199环境问题]护理记录单病情医嘱导入问题 — 199 真实门户复现/验收脚本

页面：病区护士站 -> 患者页签「护理表单」(iframe `/apps/12/zy_<住院次>/hu-li-wen-shu-hui-zong`) -> 左树「护理记录单」->「一般护理记录单」，
渲染组件是 `df-web-zhuyuanhsz` 的旧批量录入页 `src/pages/hui-li-ji-lu-dan-pi-liang/`（工具栏有「回车方式/同步体温单/新增/保存」），不是表格版护理记录单。

## 文件

- `lib33346.cjs`：199 登录（DBA，口令运行时取 `~/.dfhis-e2e-env` 的 `DFHIS_PASSWORD`）、选病区、按文本点击、取 iframe、病情单元格几何测量 `editorInfo()`。
- `repro-199.cjs`：主脚本。`MODE=baseline` 跑已部署包（修复前证据）；`MODE=fixed DIST=<本地 dist>` 只把 `/apps/12/` 的静态资源换成本地构建后跑同一流程。
  `SAVE=1` 才会真实点「保存」（写一条护理记录）；默认不保存，只用与保存成功后相同的本地行处理（`closeEdit()`+`handleSaveData()`）看列显示。
  `EVIDENCE=1` 截图裁剪为内容区（不含患者头部与壳通知）。结果写 `out/<RUN>/result.json`，以 `verdict` 为准。
- `persist-199.cjs`：只读持久化核对，真实工具栏「全部 -> 查询」后定位带 E2E 标记的记录。
- `pg199.py`：199 库只读查询小工具（账号口令运行时从公司环境文档的 postgresql 行解析，不落盘；只允许单条 SELECT）。

## 运行

```bash
cd scripts/DFHIS-33346/e2e
MODE=baseline EVIDENCE=1 node repro-199.cjs                         # 修复前（已部署包），预期 FAIL
MODE=fixed DIST=<df-web-zhuyuanhsz>/dist EVIDENCE=1 node repro-199.cjs   # 修复后，不保存，预期 PASS
MODE=fixed DIST=... SAVE=1 EVIDENCE=1 node repro-199.cjs            # 修复后 + 真实保存一次
node persist-199.cjs && python3 pg199.py "select ..." 10 df_bingli   # 查询 + 库回读
```

依赖：playwright-core 1.51（脚本顶部绝对路径指向本机已有安装，换机需改）、chromium-1161。

## 2026-12-01 实跑结论

- 修复前（`release_2.15.3_250515` @ 758b4efd）FAIL 4/9：空病情格直接导入后文本域仍为空，控制台 `Cannot read properties of undefined (reading 'slice')`（`upData` / `choseSpecialCharacters`）；长内容后编辑单元格被滚动 62px，6 个入口 4 个被挤出可视区；保存后的本地行处理下病情列为空。
- 修复后（`hotfix-DFHIS-33346` 本地构建挂 199）PASS 8/8；真实保存 1 条，`saveHuLiJlNew` 返回成功，列显示 307 字符，重新查询命中同一记录，库 `hl_hulijl.bingqingjlnr` 307 字符。

## 配方要点

- **只替换子应用静态资源**：`context.route` 用函数匹配 `http://192.168.199.101:8015/apps/12/`，无扩展名路径是壳路由页（`/apps/12/bingRenLieBiao`、`/apps/12/home` 等）必须 `route.continue()`；只回源 `/apps/12/`（入口 index.html）、`index.html` 与带扩展名的资源。先把连续斜杠合并（壳会请求 `/apps/12//config.json`）。 glob 形式 `'…/apps/12**'` 在本机 1.51 上没有命中，以「本地静态资源请求数 > 0」为挂载成功判据。
- **护理表单在 iframe 里**：`page.frames()` 取 URL 含 `hu-li-wen-shu-hui-zong` 的 frame；frame 句柄会被重建，每次操作前重新取。点击用 frame 作用域的 locator（自动换算 iframe 坐标）；`frame.frameElement()` 在句柄失效后会报 detached。
- **登录偶发失败**：登录后壳调 `df-yiliaogl/daibansx/daiBanSxCx` 可能返回「使用范围不能为空」弹窗，病人列表为空。属环境偶发，换新 BrowserContext 重登即可（脚本内最多 3 次）。选病区弹窗要轮询等待出现再点确定。
- **导入医嘱真实流程**：病情格点「导入医嘱」-> 弹窗「医嘱数据」-> 勾选 -> 「生成文本」-> 「导入」；不点「生成文本」直接「导入」回填的是空串。弹窗默认只查当天，需要通过组件把日期范围放宽后再点。
- **新增行是最后一行**：病人已有记录时 `新增` 追加在末尾，断言要取最后一行，不要取第一行。
- **文本域内回车会跳格**：造长内容用单行长文本，不要敲回车。
- **特殊字符入口**：点链接后在 `.char-wrapper-pop .char-item` 上做原始坐标点击。
- **成功提示是瞬时的**：判断保存成功以 `saveHuLiJlNew` 的请求/响应为准，提示文案用 MutationObserver 从点击那一刻开始收集。
- 取证截图只截内容区（`clip`），并在登录后注入样式隐藏壳通知；上传前逐张确认没有患者信息。
