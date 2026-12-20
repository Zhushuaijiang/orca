---
name: dingtalk-group-notify
description: 向钉钉群发送通知消息（自定义机器人 webhook）。用于各类正式发布/上线完成后强制自动发送群通知（HIS 发版合并推送、Orca 桌面端发布、HIS AI 小助手/质控桌面客户端与服务端线上发布、HIS 正式环境发布部署），无需等待用户提醒；也用于用户要求“发消息通知到群里”“合并完发钉钉”“推送后通知群”“发个群消息”“群里说一声”“at 某人/杜萍”等。含默认 webhook（东昉HIS智能体技术问答-代码提交助手）、发版合并与产品发布通知内容规范、发送校验、@ 人限制（云效 userId 不能用于钉钉@）和失败处理。
---

# 钉钉群通知（自定义机器人 Webhook）

## 何时发送

- **`his-release-merge` 流程强制**：代码真实推送成功后，必须立即发送合并完成通知；推送未成功不得发送，也不要把通知当成推送前的预告。"真实推送成功" = **清单指定的目标发布线已在远端更新并回读**（`ls-remote` tip 前进），不是只把 `merge/*` 集成分支推上去——2026-11-19 SP20 批次只推集成分支就发"合并完成（已推送）"，用户在 GitLab 目标分支一条提交都看不到（详见 `his-release-merge` §6.2 落地口径）。
- **产品 / 客户端 / 服务端正式发布完成后强制自动发送（2026-12-01 用户明确规则，无需等用户提醒）**：凡执行远端/线上真实发布并通过线上回读验收的节点，必须立即自动向钉钉群发送版本更新通知（把**最新版本号、核心更新内容摘要、升级/下载入口或已生效环境**发上去）：
  - **Orca 桌面端发布**（`orca-macos-release`）：`192.168.1.10:18800/static/downloads/orca/latest.json` 与双端下载链接验收通过后立即发送；仅做本机开发调试打包不发。
  - **AI 小助手 / 质控桌面客户端发布**（`qc-ai-client-universal-release`、`his-ai-release`）：线上平台或下载中心清单与安装包字节数/哈希回读通过后立即发送；`--dry-run` 或仅本地构建不发。
  - **质控后端 / 前端与预生产镜像上线**（`qc-deploy`、`qc-ai-199-preprod`）：目标站点容器切换及 `/health`、`/ready`、业务冒烟验收通过后立即发送；仅做预检或离线导出镜像包未上线时不发。
  - **HIS 正式发布/部署节点**（`his-workflow-harness`）：面向测试/预发/发布线的正式部署且线上 smoke 验收通过后及时发送；单需求本地联调自测不发。
- 用户显式要求“发消息通知到群里 / 通知群 / 发钉钉 / @ 某人”时。

## 默认目标（HIS 团队）

- 群：**东昉HIS智能体技术问答**（机器人：代码提交助手，由帅江添加）
- Webhook：
  `https://oapi.dingtalk.com/robot/send?access_token=bfcd806b42bbb18279f17b9245b3f7060de0b9b514115256a588648b10c1b67b`
  （2026-09-16 用户提供并实测可用）
- 用户在任务里给了其他 webhook → 以任务里给的为准。

## 发送方式（实测可用）

```python
import json, urllib.request

url = "<webhook>"
payload = {
    "msgtype": "markdown",
    "markdown": {"title": "<标题>", "text": "<正文，支持 markdown>"},
    "at": {"isAtAll": False},          # 需要 @ 人时按下方规则补充
}
req = urllib.request.Request(
    url, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
    headers={"Content-Type": "application/json"}, method="POST")
print(urllib.request.urlopen(req, timeout=30).read().decode("utf-8"))
```

- 成功判据：响应 JSON `errcode == 0`（`errmsg: ok`）。
- 非 0：按 `errmsg` 处理（token 失效 / 被限流 / 内容被安全拦截等），可重试一次并如实向用户报告结果。

## 合并通知内容规范（his-release-merge 强制）

标题：`<目标分支> 发版合并完成（已推送）`；正文顶部固定一行代码修改者与修改时间，再逐条列出：

- 仓库/服务：需求号（一句话简述）+ 提交 sha 区间（`旧..新`）
- 需求/缺陷：将 `DFHIS-<ID>` 转为云效链接；需求展示为 `[DFHIS-<ID>](https://devops.aliyun.com/projex/req/DFHIS-<ID>)`；缺陷展示为 `[DFHIS-<ID>](https://devops.aliyun.com/projex/bug/DFHIS-<ID>)`
- 验证结论一行（编译 / 单测结果）
- 冲突处理一行（有冲突写清楚按什么原则解决了什么；无冲突可省略）

修改者取本次源提交/功能分支的主要作者；多作者合并时按主要贡献者顺序列出。修改时间取源提交最后变更时间，用 `Asia/Shanghai` 时区格式化为 `YYYY-MM-DD HH:mm`。

保持简短：群消息只给摘要，不贴长 diff / 验证日志全文。

## 产品/客户端/服务发布通知规范（Orca / AI 小助手 / 质控 / HIS 发布强制）

标题：`<产品或服务名> 已更新（v<版本号>）`；正文须包含以下四项：

- **版本号与标识**：最新版本号（含 `displayVersion`、commit 区间 `旧..新` 或镜像 tag）+ 发布时间（`Asia/Shanghai` 时区，`YYYY-MM-DD HH:mm`）
- **本次更新内容**：2～5 条简明要点（新增能力、关键修复、门禁或兼容性变化），不贴长 diff 或完整构建日志
- **升级 / 下载入口或生效环境**：桌面客户端附下载中心链接（如 `http://192.168.1.10:18800/downloads/...`）及客户端内更新说明；服务端写明已生效环境（如 `8001`、`3199`、`5.178`）与健康验收结果
- **凭据安全**：遵循 `agent-credential-safety`，发送脚本从本文件或环境变量在进程内读取 webhook，禁止将 `access_token` 暴露在命令行 `argv` 或终端回显中；消息正文严禁出现任何密码、Token、私钥或内部数据库连接串

## @ 人规则（重要）

- 自定义机器人只能通过 `atMobiles`（手机号）或 `atUserIds`（钉钉 userId）实现真实 @：
  ```json
  "at": {"atMobiles": ["13800000000"], "isAtAll": false}
  ```
- **云效 userId 不能用于钉钉 @**（2026-09-16 实证：云效通讯录、组织成员接口均不含手机号，取不到她的号码）。
- 没有手机号 / 钉钉 userId 时：直接发群不 @（2026-09-16 用户认可），或先询问用户；`isAtAll: true` 仅在用户明确要求“@所有人”时使用。
- 正文里写“@某某”只是普通文字，不产生提醒效果，不要拿它冒充真实 @。

## 反例与坑

- 推送失败 / 未推送却发“合并完成”通知 → 误导全组，禁止。
- 目标发布线还没落地（只推了 `merge/*` 集成分支）就发“合并完成（已推送）”→ 全组在 GitLab 目标分支核不到任何提交，等同虚报（2026-11-19 SP20 实证，被用户截图质问）。
- 把长 diff、完整日志、大段表格贴进群消息 → 只给摘要。
- 消息里出现密码、token、数据库连接串等敏感信息 → 禁止。

## 关联技能

- `his-release-merge`（发版合并推送成功后强制自动通知）
- `orca-macos-release`（Orca 桌面端发布至 18800 验收通过后强制自动通知）
- `qc-ai-client-universal-release` / `his-ai-release`（AI 小助手/质控桌面客户端线上发布验收通过后强制自动通知）
- `qc-deploy` / `qc-ai-199-preprod`（质控服务端/前端线上或预生产站点发布验收通过后强制自动通知）
- `his-workflow-harness`（HIS 正式发布/部署节点验收通过后及时通知）

## 示例消息（2026-09-16 SP16 合并实测）

```text
**SP16 发版合并完成（已推送）**
代码修改者：张三、李四；修改时间：2026-09-16 15:30
目标分支：release_2.15.3_SP16_tag_260528

- mic-lc-menzhen：[DFHIS-32108](https://devops.aliyun.com/projex/req/DFHIS-32108)（门诊日志支持未看诊患者）+ [DFHIS-32289](https://devops.aliyun.com/projex/req/DFHIS-32289)（全院模式就诊状态透传）→ a494ef5e0..920db33fd
- mic-lc-zhuyuan：[DFHIS-31944](https://devops.aliyun.com/projex/bug/DFHIS-31944)（撤销审核中医嘱过滤）→ ef2f4e20..0151c1ec

验证：两仓库 compileTestJava 均 BUILD SUCCESSFUL；新增单测 10/10 通过；32108 一处冲突已按原始 diff 解决（未带入无关世系改动）。
```
