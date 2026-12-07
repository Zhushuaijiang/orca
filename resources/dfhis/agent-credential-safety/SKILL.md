---
name: agent-credential-safety
description: 跨项目凭据、令牌、密码、Authorization/PRIVATE-TOKEN/Basic 认证头的安全使用与排障。涉及 token/secret/凭据不落盘、进程环境注入、避免 argv/remote/日志泄露、认证头脱敏、内网 HTTP 例外、凭据来源优先级、公开仓凭据排查盲区、低版本主机轮换脚本兼容性与伪造无效 Token 负向探针验收时使用；适用于 GitLab、HTTP API、发布脚本和 agent 工具调用，不替代各产品的登录与授权流程。
---

# Agent 凭据安全使用

只处理凭据的生命周期和披露边界，不决定账号权限，也不绕过认证。产品登录、SSO、OAuth 和权限审批仍由所属技能负责。

## 1. 来源顺序

1. 当前任务已注入的环境或 DFHIS Setup/产品配置。
2. 用户或环境所有者批准的 secret store、0600 凭据文件、已认证会话。
3. 管理员提供的只读账号或明确授权的新凭据。

不得为找凭据扫描整盘、读取无关文件、猜密码或复用其他客户的秘密。读取结构化配置时只取目标键，输出仅限用户名、状态、资源 ID 等非敏感字段。

## 2. 禁止披露面

- 不把 secret 放进命令行参数，包括 `git -c ...<token>`、`curl -H ...<token>`、`docker ...<password>`。
- 不写入 Git remote、URL、提交、评论、测试 fixture、报告、截图或普通日志。
- 不打印完整环境、配置对象、认证头、base64 字符串或连接串。
- 不把“base64/加密后的 token”当作可公开内容；它仍是凭据。
- 不在排障时打开 `GIT_CURL_VERBOSE`、请求头 dump 等可能回显认证信息的开关。

## 3. 推荐的进程内传递

HTTP API 用语言库在内存中设置请求头。Git 等子进程使用只传给该子进程的环境；需要 Git 配置时采用 `GIT_CONFIG_KEY_n/GIT_CONFIG_VALUE_n`，不要把 secret 放进 argv。

```python
import os
import subprocess

env = os.environ.copy()
env.update({
    "GIT_CONFIG_COUNT": "1",
    "GIT_CONFIG_KEY_0": "http.extraHeader",
    "GIT_CONFIG_VALUE_0": authorization_header_from_approved_store,
})
subprocess.run(["git", "ls-remote", remote_without_credentials], env=env, check=True)
```

环境同样属于敏感数据：仅传给必要子进程，不打印、不长期保存、不加入报告。任务结束即丢弃变量；临时文件按授权要求删除。

## 4. 传输与存储

- 默认使用 TLS 并验证证书。
- 内网 HTTP 只能用于用户或环境所有者明确授权的具体地址和用途，不能推广为“内网都可以 HTTP”。
- 凭据文件须来自既有批准路径，权限符合产品约定；不要为了排障新建长期凭据副本。
- remote 持久化时只保存无凭据地址，例如 `http://host/group/project.git`。

## 5. 失败与证据

分别记录网络失败、401 未认证、403 无权限、凭据过期和业务拒绝，不把它们混为“认证不行”。失败输出先脱敏再落盘；若工具原始输出可能含认证头，不保存原文，只保留脱敏摘要和安全证据路径。

可验证证据包括：账号 `state/active`、资源 ID、远端 SHA、状态码和脱敏后的操作结果。不得用重新打印凭据来“确认配置正确”。

## 6. 公开仓排查、轮换脚本与负向探针验收（2026-12-07 安全复盘）

1. **公开仓排查范围不得留盲区**：排查或清理公开仓库凭据时，除常规业务代码、环境变量与主配置文件外，必须把以下三类高漏检面一并纳入范围：
   - **工具/客户端源码中的默认上传令牌或兜底密钥常量**（尤其在服务端未显式配置对应环境变量时，硬编码默认值即处于现网生效态）；
   - **技能包 `references/` 下的联调手册、示例脚本与排障文档**（容易残留内网数据库密码或带密命令行片段）；
   - **目标主机服务配置目录下的 `.bak*` 历史备份文件**，以及同一密钥跨多处内网服务复用的传播半径。
2. **低版本远端主机轮换脚本禁用 PEP 604 语法**：面向 Python 3.9 等低版本远端主机执行的轮换 Runbook 脚本，**严禁在函数签名中使用 PEP 604 联合类型注解 `X | Y`**（如 `dict | None`）。该写法在 `compile()` 或高版本本机语法检查时不会报错，但远端 Python 3.9 运行期求值函数注解会直接抛 `TypeError`，导致轮换中途崩溃并跳过后续清理或发布步骤。应改用无注解默认参数、`Optional[...]` 或 `from __future__ import annotations`，并在与目标主机同版本的 Python 环境中完成实测校验。
3. **鉴权轮换验收强制追加「伪造无效 Token 负向探针」**：不得仅以“带新 Token 调通某接口”作为轮换验收通过依据，必须同时执行伪造无效 Token 的负向探针，杜绝三类假绿放行：
   - **匿名健康接口假绿**：类似 `server_status` 等允许未认证访问的健康检查接口，携带无效 Token 仍返回 `200`，无法证明鉴权生效；
   - **错误码/重定向误判假绿**：响应断言仅排除单一认证缺失码却放过权限拒绝、成员停用等错误码，或将鉴权失败触发的 HTTP `302` 重定向至 `/login` 误判为管理接口执行成功；
   - **多来源凭据遮蔽假绿**：请求体同时携带优先级更高的凭证字段，掩盖了 `Authorization: Bearer` 请求头实际未通过校验。
   - **正确验收闭环**：分别用「伪造无效 Token 确认被拒」「轮换前旧 Token 过缓存失效窗口后确认拒接」「新 Token 仅通过目标认证头独立命中受保护接口预期业务分支」三组结果共同闭环。

## 7. 与其他技能分工

- `gitlab-network-delivery`：GitLab 的 Basic 认证实现、网络恢复与推送回读。
- `arkcli-auth` / `arkcli-shared`：方舟认证与 profile 规则。
- `his-workflow-harness`：HIS 构建发布中的凭据和报告门禁。
- `orca-secret-token-filling`：运行时占位符替换机制，不是真实 secret 的存储规范。
- `todesk-remote-terminal`：macOS 经 ToDesk 远控终端向 `Read-Host -AsSecureString` 环境变量掩码输密与远端会话凭据清理。
- 各部署技能：保留自己的账号来源和授权范围，不在正文复制本技能的通用安全段。

来源：2026-11-23 技能库通用化整理（纠正将 token 放入 Git 命令参数的旧建议）；2026-12-07 安全复盘补充公开仓排查盲区、低版本远端主机脚本兼容性与负向探针验收口径。该结论适用于所有项目，不依赖单一工单。
