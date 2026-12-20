# DFHIS-33087 主流程验收复跑说明

## 目的

在共享测试环境用真实后端和真实病人数据验证待复核列表与药品请领查询主流程，覆盖同条件并发合并和失败后重试，不写业务数据。

## 环境与版本

- 门户：`http://192.168.1.152:8015`（152 共享环境）
- 灰度挂载：浏览器 sessionStorage `devDebug=test`、`df-web-zhuyuanhsz=//localhost:8045`
- 本地包：`code/df-web-zhuyuanhsz` worktree，分支 `feature-DFHIS-33087`，提交 `e2413a76a12abc9338a9da2aeab71643291238c7`
- 后端：152 真实后端
- 病区：`呼吸与危重症医学科一病区`（bingQuId 6637）

## 启动本地包

```sh
cd code/df-web-zhuyuanhsz
PATH="${NODE18_BIN:-$HOME/.nvm/versions/node/$(ls -1 $HOME/.nvm/versions/node 2>/dev/null | grep ^v18 | tail -1)/bin}:$PATH" npx vue-cli-service serve --port 8045
```

确认启动日志出现 `App running at` 且进程 cwd 是本需求 worktree。8016 被占时不要杀其它需求进程，按实际端口调整脚本 `E2E_GRAY_PORT`。

## 复跑

```sh
cd e2e
E2E_WARD='呼吸与危重症医学科一病区' node verify-main-flow-152.cjs
```

口令优先读 `E2E_PASSWORD` / `DFHIS_PASSWORD`，否则读 `~/.dfhis-e2e-env` 的 `DFHIS_PASSWORD`。结果写入 `e2e/main-flow-evidence/result.json`，同时生成各场景截图。

## 场景与预期

| 场景 | 前置 | 操作 | 预期 |
| --- | --- | --- | --- |
| daiFuHe-real-data | 进入待复核，默认全选病人 | 等待自动查询 | 1 次 getListByBingQuId，HTTP 200，列表出现真实医嘱行，loading 结束，无超时提示 |
| daiFuHe-same-key-coalesce | 同上 | 条件构造：接口延迟 6 秒，连续两次 search()（等价 created 与 watcher 并发） | 只发 1 次同条件请求，列表保持正确行数 |
| daiFuHe-failure-recovery | 同上 | 条件构造：中断一次请求后再次 search() | 第二次请求 HTTP 200，列表恢复，loading 结束 |
| yaoPinQingLing-from-review | 待复核选中 1 名病人 | 点击请领 | 1 次 getListDaiQingLingYiZhuZx，HTTP 200，弹窗展示明细，无超时提示 |
| yaoPinQingLing-direct-menu | 直接打开 /apps/12/yaoPinQingLing | 选病人并等待查询 | 1 次查询，HTTP 200，展示明细，无超时提示 |

## 最终实测（2026-11-08）

- 待复核：30 名病人，1 次请求（15ms），34 行。
- 同条件合并：延迟 6 秒，两次 search() 仅 1 次请求（6248ms），34 行。
- 失败恢复：中断后重试 1 次 200（144ms），34 行。
- 待复核打开请领：1 次请求（19944ms），12535 行。
- 直接药品菜单：1 次请求（21894ms），12535 行。
- 全部场景无超时提示，`result.json` 的 `ok` 为 `true`。

## 证据与边界

- 证据：`e2e/main-flow-evidence/result.json`、`daiFuHe-mounted.png`、`daiFuHe-settled.png`、`daiFuHe-coalesce.png`、`daiFuHe-failure-recovery.png`、`yaoPinQingLing-from-review-settled.png`、`yaoPinQingLing-direct-settled.png`
- 152 的手术室病区无在院病人（首次运行日志 `main-flow-run.log`），手术室真实数据入口需在 QA 或现场环境复验；功能路径已在同租户真实数据病区执行。
- 152 单次药品请领查询约 20 秒，前端已消除同条件重复放大，但单请求后端耗时仍高；若现场仍超过 30 秒，按 SQL 和执行计划进入后端专项。
- 并发与失败场景是条件构造证据，已在 `result.json` 的 `constructedCondition` 标注，不声称现场时序必然一致。
