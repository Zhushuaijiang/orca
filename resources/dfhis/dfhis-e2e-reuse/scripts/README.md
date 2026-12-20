# scripts/：随包分发的已验证 E2E 脚本

每个工单号目录收一份**跑通过该需求验证**的首选脚本（含其本地 require 依赖），与 `references/keepers.md` 索引一一对应。来源是各工单的归档工作区，除口令脱敏外与验证版字节一致。

## 用法

1. 在 `references/keepers.md` 按「要做的事/系统」选脚本，复制出包外（或直接改副本），改门户 URL、系统名、科室、断言。
2. 登录函数不想整脚本依赖时，抄 `references/login-recipes.md` 的配方。
3. 需要 `playwright` / `playwright-core` / `pg` 等依赖：脚本没带 node_modules，用你机器上任意 e2e 目录的 `NODE_PATH=<某需求>/e2e/node_modules node xxx.js`，或自行 npm install。

## 口令（一律不入包）

- 登录口令：脚本从同目录 `.cred` / `.credential` 读，或 `process.env.E2E_PASSWORD`。包里没有这些文件，跑前自建，来源走 `dfhis-company-environment`。
- 数据库口令：`DFHIS-31889/e2e/step-full-final.js` 用 `E2E_PG_PASSWORD` 环境变量。
- 账号 `DBA` 是通用测试账号，直接可用。

## 跨平台与跨机器路径约定（`_portable_e2e_env.cjs`）

本目录提供公共辅助模块 `_portable_e2e_env.cjs`，统一解析跨机器/跨操作系统（macOS / Windows / Linux）的路径与依赖，禁止在脚本中写死个人用户目录：

| 环境变量 / 辅助函数 | 默认解析规则 | 用途 |
| --- | --- | --- |
| `YUNXIAO_WORKSPACE` / `resolveYunxiaoPath(...)` | `$YUNXIAO_WORKSPACE` -> `$ARCHIVE_WORKSPACE_PATH` -> `~/workspace/yunxiao` | 截图、证据输出与归档目录 |
| `DFHIS_SKILLS_ROOT` / `resolveSkillPath(...)` | 当前技能根目录（自动相对解析）-> `~/.agents/skills` | 公司环境资料、其他 keeper 脚本 |
| `PLAYWRIGHT_NODE_MODULES` / `NODE_PATH` / `loadPlaywright()` | 标准 `require('playwright-core'\|'playwright')` -> 环境变量路径 -> `~/.dfhis-e2e-env/node_modules` | 跨机加载 Playwright |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` / `findChromiumExecutable()` | 环境变量 -> macOS/Linux/Windows `ms-playwright` 缓存 -> 系统 Chrome/Edge | Chromium 可执行路径 |

注意 `DFHIS-32041/e2e/shoot-yizhukaili.js` 读的是 `DFHIS-32042/e2e/credentials.local.json`（跨工单借用），跑前按需放置本地凭据文件或改读 `E2E_PASSWORD`。

## 收录与更新

新需求测完产出稳定脚本：整目录复制进 `scripts/<工单号>/`（连同本地 require 依赖；`.cred`、node_modules、截图产物不带），`references/keepers.md` 加一行或替换该工单已有行。
