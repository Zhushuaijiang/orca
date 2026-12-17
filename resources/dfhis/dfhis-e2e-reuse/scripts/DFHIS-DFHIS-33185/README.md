# DFHIS-DFHIS-33185 挂号收费-档案管理查重列表 E2E

来源：2026-11-16，152 环境真实门户壳登录 + `page.route` 把 `/apps/23/**` 换成本地 dist，验证旧版档案管理查重列表的账户余额与最近就诊日期。

## 脚本

- `lib152.js`：152 门户登录（工号 -> Tab -> 密码 -> 选择系统「挂号收费」）、`pushState('/apps/23/档案管理路由')` 进入旧版档案管理、按姓名查重、读查重表格。
- `verify-fixed.js`：把 `/apps/23`、`/apps/23/`、`/apps/23/**` 用本地 dist 提供（SPA 兜底 index.html），日志打印实际请求到的查重接口与 `returnData`。

## 运行

```bash
export PATIENT_NAME_B64=$(printf '%s' '某患者姓名' | base64)   # 必须与主索引查重规则精确匹配
export DANGAN_DIST=/path/to/df-web-guahaosf/dist             # 修复分支 yarn build 产物
node verify-fixed.js
```

依赖：`playwright-core`（任一已验证包内的 `e2e/node_modules`）与本机 Chrome；口令从 `~/.dfhis-e2e-env` 的 `DFHIS_USERNAME`/`DFHIS_PASSWORD` 读取，不入包。

## 已验证事实（2026-11-16）

- 基线部署包：查重请求打到 mic 原始接口，行显示余额 0.00、最近就诊日期空。
- 修复版 dist：查重请求打到 `winbff-linchuanggy/basic/...`，同行显示余额 8888.00、最近就诊日期 2024-05-16 19:50:29。
- 无资金账户患者：命中 3 行均为 0.00，最近就诊日期有值。

## 注意

- 本目录副本相对已验证原脚本做了脱敏参数化：移除机器路径与内置患者姓名，改由 `DANGAN_DIST`、`PATIENT_NAME_B64` 传入，**未重新执行**，仅 `node --check` 通过；引用时按「已参数化未重跑」对待。
- 查重是主索引规则的**精确匹配**，输入部分姓名返回空数组是预期行为，需先从库中取真实姓名。
- 修复方向口径：旧版页面必须从 `@/apis/winbff-linchuanggy/basic` 引入 `getListBingRenXsd`，mic 导入组不得再包含同名方法；回归测试 `tests/unit/<档案管理路由>/duplicateListUsesBffAssembly.test.mjs`。
