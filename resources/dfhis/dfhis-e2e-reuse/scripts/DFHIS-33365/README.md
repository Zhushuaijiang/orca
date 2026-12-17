# DFHIS-33365 规则配置管理-手术类-批量导入-按编码/名称查询

验证状态：原已验证脚本。2026-11-30 在 151 门户实跑：修复包 26/26 PASS（退出码 0），RC 基线重建包与线上部署包均复现原问题（D1-D4 全 FAIL）。脚本不含口令。

## 做什么

登录 151 门户（默认 `http://192.168.1.151:8015`），选系统「规则配置系统」，菜单 -> 规则管理 -> 规则配置管理，左树选分类，新增/编辑 -> 批量导入，检查「导入手术项目」弹窗：

- 按 ICD9 编码查询：请求把关键字放在 `shouShuMc` 入参（该接口不识别 queryString），左表与分页只剩命中行；
- 按名称查询、回车触发、清空恢复全量、关键字下翻页、停在第 2 页再查询回到第 1 页、无结果关键字、勾选保存回填到规则弹窗（不保存规则）、编辑入口；
- 兄弟分类（诊断/检查/检验/诊疗/收费）仍用 queryString 查询；
- 同一接口的只读回放：queryString 与 `shouShuMc` 两种入参的后端行为对照。

EXPECT=base 时 D1-D4 必须全部 FAIL（缺陷复现），EXPECT=fixed 时必须全部 PASS。结果在 `out/<RUN>/result.json`，`summary.status` 与进程退出码一致。

## 怎么跑

依赖：Node 18+、本机 Google Chrome、`playwright-core`（借本机任一 e2e 目录的 node_modules，不装进产品仓）。

```bash
set -a; . ~/.dfhis-e2e-env; set +a   # 提供 DFHIS_USERNAME / DFHIS_PASSWORD
export NODE_PATH=<任一 e2e 目录>/node_modules
E2E_USERNAME="$DFHIS_USERNAME" E2E_PASSWORD="$DFHIS_PASSWORD" RUN=base-deployed EXPECT=base node verify.cjs
E2E_USERNAME="$DFHIS_USERNAME" E2E_PASSWORD="$DFHIS_PASSWORD" DIST_DIR=<本地 dist> RUN=fixed EXPECT=fixed node verify.cjs
```

- `DIST_DIR` 为空时用线上部署包；给出时用门户同源前缀 `/__dfhis33365_bundle/` 应答本地构建包，并注入 `sessionStorage.devDebug=test` 与 `df-web-guizeyq=<前缀>` 让壳加载本地包（相对 publicPath './' 的 `vue-cli-service build` 产物）。
- 弹窗断言读组件实例（`.df-dialog__wrapper.dialog-guize` 的 `__vue__` 向上找 `jiaoYanXmList`），接口断言读真实请求/响应。
- 全程不保存规则、不写业务数据；口令不落盘，日志只记 /api/ 方法+路径（丢查询串中含 password 的登录请求）。

## 结果

- `RUN=fixed EXPECT=fixed`（DIST_DIR=最终构建包，commit 1e28cd7a）：26/26 PASS，E2E_EXIT=0。
- `RUN=base-local EXPECT=base`（DIST_DIR=RC_2.16.1_250514 @7f0bffa7 重建包）：26 项中 12 项失败、D1-D4 全部复现，EXPECT=base 判定 PASS。
- `RUN=base-deployed EXPECT=base`（线上部署包，构建 commit 307a1ce3）：D1-D4 全部复现。
- 证据：云效工作区 `DFHIS-33365/e2e/out/<RUN>/result.json` 与截图；4 张裁剪截图已传工单附件。
