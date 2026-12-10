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

## 机器特定路径（跑到哪改到哪）

脚本里可能残留两类别人的绝对路径，语义是「输出目录 / 依赖位置 / 口令文件」，替换成你机器的对应位置即可：

| 残留样式 | 含义 | 替换成 |
| --- | --- | --- |
| `/Users/jijiguowangdemac/workspace/yunxiao/...`、`D:/MacRestore/workspace/yunxiao/...` | 截图/证据输出目录、`NODE_PATH` 借用的 node_modules、`.cred` 位置 | 你的云效归档工作区同结构路径（取 dfhis-environment.json 的 `archiveWorkspacePath`） |
| `C:/Users/.../ms-playwright/chromium-.../chrome` | chromium executablePath | 删掉该参数用默认，或 `channel: 'chrome'` |
| `~/.agents/skills/dfhis-company-environment/...`、`~/.codex/skills/...` | 公司环境资料（口令来源） | 你机器上的技能安装目录 |

注意 `DFHIS-32041/e2e/shoot-yizhukaili.js` 读的是 `DFHIS-32042/e2e/credentials.json`（跨工单借用）、`DFHIS-32366` 借 `DFHIS-32338` 的 node_modules——这类跨目录引用按同结构在你机器上摆好即可。

## 收录与更新

新需求测完产出稳定脚本：整目录复制进 `scripts/<工单号>/`（连同本地 require 依赖；`.cred`、node_modules、截图产物不带），`references/keepers.md` 加一行或替换该工单已有行。
