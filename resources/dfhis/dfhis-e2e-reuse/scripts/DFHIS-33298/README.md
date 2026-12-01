# DFHIS-33298 传染病报告卡表单页面验证

验证状态：原已验证脚本。2026-11-24 在 152 门户（`http://192.168.1.151:8015`）实跑通过——修复后构建包 22 项检查全过，基线构建包 15 项全部复现原问题。未做脱敏改写，脚本内不含口令。

## 做什么

登录 151 门户，选系统「传染病报卡」，进入「菜单 - 报卡管理 - 院内迟报的报告卡」，点「新增」打开全屏弹窗，逐项检查：

- 报告科室下拉的动态查询请求条件、院区参数与返回科室所属院区；
- 诊断时间日期面板的禁用日期、时刻超限纠正、手工输入；
- 点「确定」后的提示与是否发出保存/锚点请求（必填项为空，不会真的保存）；
- 菜单「疾病上报」独立表单页的同样三项。

## 怎么跑

依赖：Node 18+、本目录同级安装 `playwright-core`（只装在需求目录或脚本目录，不装进产品仓）、本机 Google Chrome。

```bash
mkdir -p <需求目录>/e2e && cd <需求目录>/e2e && npm init -y >/dev/null && npm install playwright-core
cp <本目录>/verify-chuanranbingbk.js verify.js
set -a; . ~/.dfhis-e2e-env; set +a   # 提供 DFHIS_USERNAME / DFHIS_PASSWORD，不要写进命令行或日志
E2E_USERNAME="$DFHIS_USERNAME" E2E_PASSWORD="$DFHIS_PASSWORD" \
  DIST_DIR=<本地构建包目录> RUN=final EXPECT=fixed node verify.js
# 修复前对照：DIST_DIR 指向基线构建包，RUN=base EXPECT=base
```

结果在 `out/<RUN>/result.json`，截图在同目录。脚本从门户同源前缀 `/__dfhis33298_bundle/` 用 `DIST_DIR` 的文件应答，未命中的资源返回 404。

## 适配时注意

- 构建包用 `vue-cli-service build` 的默认产物（入口 `index.html`、`config.json` 在根目录）。
- 换需求时改脚本顶部门户地址、应用名、菜单名与检查项；日期、科室断言依赖测试库数据（152 有两个院区）。
- 弹窗内收起弹层点弹窗标题，不要按 Escape。
