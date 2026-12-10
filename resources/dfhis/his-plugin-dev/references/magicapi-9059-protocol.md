# 9059 MagicAPI（`jd-api` / `df-oapi`）实证协议与防坑手册

## 一、管理端核心接口

管理根路径一般为 `http://<host>:9059/magic/web`（不包含 `index.html`），运行态路径一般为 `http://<host>:9059`（或经网关 `/api/df-oapi`）。

| 操作 | 方法与路径 | 请求格式 | 说明 |
|---|---|---|---|
| 登录 | `POST /login` | `application/x-www-form-urlencoded` (`username`, `password`) | 响应体 `code === 1`；令牌在响应头 **`Magic-Token`**，不在 JSON 正文。 |
| 资源树 | `POST /resource` | 带 `Magic-Token` 请求头 | 返回 `data.api` / `data.function` / `data.datasource` 树结构 `{ node, children }`。 |
| 创建目录 | `POST /resource/folder/save` | `application/json;charset=UTF-8` | 返回 ID 可能为空，保存后必须重新调 `POST /resource` 读树定位真实目录 ID。 |
| 读取资源 | `GET /resource/file/{id}` | 带 `Magic-Token` 请求头 | 返回完整接口配置对象（含 `script`、`parameters`、`options` 等）。 |
| 保存接口 | `POST /resource/file/api/save?auto=0` | `text/plain;charset=UTF-8` | 请求体必须为 **`JSON.stringify(resource)` → UTF-8 → Base64 → ROT13**。 |
| 导出 ZIP | `POST /download` | `application/json` | 原生导出接口（若版本支持，返回 ZIP 二进制：`api/<group>/group.json` + `.ms`）。 |
| 删除资源 | `POST /resource/delete` | `application/x-www-form-urlencoded` (`id`) | 仅用于清理 `/_mcp_selftest/*` 等自测残留。 |

## 二、三大高频生产坑与 MCP 强制防线

1. **无 `Magic-Token` 假成功陷阱（旧版 `jd-api v2.1.1` 实证）**：
   - 登录返回 HTTP 200 & `code === 1`，但响应头无 `Magic-Token`。此时读树/读接口均正常，连 `/resource/file/api/save?auto=0` 也可能返回 `code === 1`，但数据库完全未更新！
   - **防线**：`his_magic_inspect_env` 显式上报 `hasMagicToken`；`his_magic_deploy_incremental` 写前记录完整资源基线 SHA-256，写后强制整资源与规范化换行回读比对，若仍等于旧基线立即硬判 `MAGIC_SAVE_NO_EFFECT_FAKE_SUCCESS` 失败，绝不假绿。
2. **`parameters` 缺失导致运行期参数全 `undefined`**：
   - 仅贴脚本不声明 `parameters`，MagicAPI 不会注入命名参数。
   - **防线**：保存前强校验 `parameters` 非空数组且与脚本引用的形参一致；禁止写 `request.body`（DF 定制版直接把参数注入为顶层变量）。
3. **写库与业务副作用红线**：
   - `his_magic_smoke_test` 与 `his_plugin_simulate(mode='live_magic_readonly')` 同时校验路径黑名单（收费/计费/结算/发药/退药/退费/挂号/预交金）及 MagicScript 源码写库语句（`db.insert`/`db.update`/`db.delete`/`INSERT INTO`/`UPDATE ... SET`/`DELETE FROM`/`TRUNCATE`/`DROP`/`ALTER`），任一命中即硬拦截。

## 三、离线增量 ZIP 诚实边界

- 仅当目标环境/版本的原生导出 ZIP 结构（`api/<group>/group.json` + `api/<group>/<name>.ms`）经实证核对并完成往返解压校验时，才标注为「原生可导入增量 ZIP」。
- 未经实证或版本不明时，诚实标注为「源码备份包（不可直接原生导入）」，提醒实施人员在管理端手工增量合并，严禁把普通 JSON 压缩包冒充原生导入包。
