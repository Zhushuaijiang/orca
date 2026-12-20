---
name: gitlab-network-delivery
description: 通用 GitLab 网络、认证、clone/fetch/push 恢复与安全交付。遇到 gitlab.df-mic.com 解析为 198.18.x.x、SSH Connection closed、HTTPS TLS/SSL unexpected EOF、Privoxy/代理失败、GitLab 无法访问或推送失败时使用；在本机已授权情况下切换 http://192.168.1.206/，复用 DFHIS Setup 凭据但禁止令牌进入 remote/argv/日志，执行显式 refspec、upstream 与远端 SHA 回读。适用于任意 GitLab 项目，不局限于某个 DFHIS 需求。
---

# GitLab 网络与安全交付恢复

把网络、认证和 Git 历史分开判断。网络失败不是权限失败，401/403 也不能靠反复 push 解决。本技能只处理 GitLab 访问和安全交付，不决定需求分支、发布线或合并策略。通用凭据披露边界由 `agent-credential-safety` 维护，本文件只保留 GitLab 具体实现。

## 适用边界

- 本机已由用户明确授权：同类 GitLab 网络问题可使用 `http://192.168.1.206/` 作为 `gitlab.df-mic.com` 的替代入口。
- 该 HTTP 例外仅限这个内网 IP。不得推广到未授权 IP、公网 HTTP、其他主机或无关凭据。
- 保留原仓库的 namespace/project path，不猜短名映射。例如 `df-his-backend/lc/df-mic-cdr` 只替换入口主机，路径不变。
- 只清空当前 Git 子进程的代理变量，不修改系统代理、全局 Git 配置或网络安全工具。
- 目标分支已存在时先 fetch/ls-remote 检查分叉，禁止 force-push。远端 RC 前进不是自动 rebase 的理由。

## 1. 分类故障

常见网络签名：

```text
gitlab.df-mic.com -> 198.18.0.33
Connection closed by 198.18.0.33 port 22
TLS connect error: unexpected eof while reading
Privoxy 500 / SSL EOF
```

先记录一次原始失败和 DNS 结果。SSH、SSH 直连和 HTTPS 都失败后，不要继续循环同一 push。若是仓库不存在、认证 401、权限 403 或 non-fast-forward，分别按路径、凭据和 Git 历史处理，不套用网络结论。

## 2. 只读验证授权入口

```bash
curl --max-time 20 -I http://192.168.1.206/
```

预期看到 GitLab 响应和登录跳转，例如 `Location: http://192.168.1.206/users/sign_in`。连接失败就停止该路径，不要关闭安全控制。

从 DFHIS Setup 或已批准环境读取现有令牌，在内存中调用 `/api/v4/user`：

```python
import json
import sys
import urllib.request

from pathlib import Path

for _cand in [
    Path.cwd() / ".agents/skills/yunxiao-requirement-archiver/scripts",
    Path.home() / ".agents/skills/yunxiao-requirement-archiver/scripts",
]:
    if _cand.is_dir():
        sys.path.insert(0, str(_cand))
        break
from run_direct_archive import load_dfhis_config

config = load_dfhis_config()
request = urllib.request.Request(
    "http://192.168.1.206/api/v4/user",
    headers={"PRIVATE-TOKEN": config["gitlabAccessToken"]},
)
with urllib.request.urlopen(request, timeout=30) as response:
    user = json.loads(response.read().decode("utf-8"))
print(json.dumps({
    "username": user.get("username"),
    "id": user.get("id"),
    "state": user.get("state"),
}, ensure_ascii=False))
```

只有 `state=active` 才继续。不得打印令牌、完整配置或认证头。

## 3. 建立仅当前进程可见的 Git 认证

Basic 用户名取 `/api/v4/user` 的 `username`，密码取现有令牌。通过 `GIT_CONFIG_*` 环境注入 `http.extraHeader`，不要使用 `git -c http.extraHeader=...`，因为那会进入进程参数和日志。

```python
import base64
import os

basic = base64.b64encode(
    f"{username}:{config['gitlabAccessToken']}".encode()
).decode()
env = os.environ.copy()
for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
    env.pop(key, None)
env.update({
    "GIT_TERMINAL_PROMPT": "0",
    "GIT_CONFIG_COUNT": "2",
    "GIT_CONFIG_KEY_0": "http.proxy",
    "GIT_CONFIG_VALUE_0": "",
    "GIT_CONFIG_KEY_1": "http.extraHeader",
    "GIT_CONFIG_VALUE_1": "Authorization: Basic " + basic,
})
```

`env` 只传给目标 `git` 子进程。不得写入 `.env`、shell 配置、Git remote、评论或证据文件。

## 4. 先读后写

将 `<namespace>/<project>` 替换为原 remote 中的完整路径：

```python
import subprocess

remote = "http://192.168.1.206/<namespace>/<project>.git"
subprocess.run([
    "git", "ls-remote", remote,
    "refs/heads/<release-branch>",
    "refs/heads/<requirement-branch>",
], env=env, check=True)
```

判读：

- 没有目标 feature ref，且本地提交已验证，可以创建远端需求分支。
- 目标 ref 已存在，先 fetch 并比较祖先关系；non-fast-forward 时停止，不覆盖他人提交。
- 基线 ref 已移动只说明远端前进，不自动使本地提交失效；是否需要 rebase/merge 由任务和代码差异决定。
- 匿名访问要求认证不代表 token 无效；必须使用上述认证后判断。

## 5. 设置无凭据 remote 并显式推送

```bash
git remote set-url origin http://192.168.1.206/<namespace>/<project>.git
```

复用同一 `env`：

```python
subprocess.run([
    "git", "push", "-u", "origin",
    "<local-branch>:<remote-branch>",
], env=env, check=True)
```

需求开发推送通常使用 `feature-DFHIS-xxxxx:feature-DFHIS-xxxxx`，但分支名由所属工作流决定。开发阶段严禁把 `feature-*` 需求分支误推到共享 RC；若已按 `yunxiao-requirement-archiver/references/delivery-workflow.md` 完成四步收尾闭环并获授权执行 16.1 隔离合线，须在隔离 worktree 基于最新 `origin/RC_2.16.1_250514` cherry-pick 后使用显式 refspec `${SHA}:refs/heads/RC_2.16.1_250514` 推送，严禁 `--force` 或为了“推送成功”改写共享历史。

## 6. 独立回读验收

```python
local_head = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
remote_line = subprocess.check_output([
    "git", "ls-remote", "origin", "refs/heads/<requirement-branch>",
], env=env, text=True)
remote_head = remote_line.split()[0]
assert remote_head == local_head
subprocess.run(["git", "status", "--short", "--branch"], check=True)
```

完成标准：

1. 远端 SHA 与本地 HEAD 完全一致。
2. 需求开发分支的 upstream 是 `origin/<requirement-branch>`，不是 RC；若执行经授权的隔离 16.1 合并推送，则直接以 `git ls-remote` 回读 `refs/heads/RC_2.16.1_250514` 的远端 SHA 与本地隔离提交一致。
3. remote URL 不含用户名、密码或 token。
4. 云效服务端变更和补充评论反映最新推送状态，旧“未推送”说明由新评论纠正，不重复发送相同评论。

## 其他 GitLab 操作的复用

- clone/fetch 同样复用该认证环境，但仍需保留完整项目路径和只读边界。
- 只读盘点不需要 push 权限，不得为盘点擅自写分支。
- release merge 的分支选择、cherry-pick 和钉钉通知仍归 `his-release-merge`，本技能只解决 GitLab 网络与传输。
- 云效 worktree、提交信息、字段回写归 `yunxiao-requirement-archiver`，本技能只作为网络恢复入口。

## 实证

来源 DFHIS-33290，2026-11-23。原域名多条网络路径失败后，经授权 IP 和 DFHIS Setup 现有凭据完成认证、显式推送与回读。`feature-DFHIS-33290` 远端和本地均为 `2f943b4ebfd74f537f144574a672fe7350859614`；云效补充评论 `24469427`、服务端变更字段和开发测试归属均回读通过。证据位于该需求归档的 `evidence/push-result.txt`、`push-readback.txt`、`final-delivery-readback.json`。

## 关联技能

- `agent-credential-safety`
- `yunxiao-requirement-archiver`
- `his-release-merge`
- `his-repo-change-inventory`
- `dfhis-defect-triage-daily`
- `his-workflow-harness`
