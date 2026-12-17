---
name: dfhis-magic-report-embed-sign
description: 诊断、修改或评审 DFHIS MagicReport 嵌入预览签名、embed.html _s、/api/embed/auth 返回“签名已过期”、报表服务器时钟偏差、expireAt 用 Date.now 签发时使用。
---

# DFHIS MagicReport 嵌入签名时钟

`/api/embed/auth` 用**报表服务器本机时钟**校验 `_s` 里的 `expireAt`。默认有效期只有 10 分钟。浏览器 `Date.now()` 或未同步的 PC 时钟只要慢约 10 分钟，刚签发的签名到达报表节点就会过期。

## 已验证契约

- 签名内容：`appId|account|userName|reportId|expireAt`，HMAC-SHA256 后 Base64URL 放到 `_s`。
- 预览入口在浏览器签发，不是报表服务器签发。打印/导出走 BFF 时已经用 `Instant.now()`。
- 必须用 HIS `/gy-jichufw/system/getDate` 的服务器时间计算 `expireAt`，禁止 `Date.now()`。
- HIS 与报表节点仍可能偏差约 10 分钟（HAR 实测约 611 秒）。签发时叠加 15 分钟漂移：`expireAt = serverNow + expireMinutes*60 + 900`。
- 只改 `df-web-report` 不够。HIS 菜单 iframe 走 `df-web-main` 的 `getMagicReportEmbedUrl`，业务模块走 `df-web-yewugymk` 的 `report-sdk`。

## 签发入口

| 入口 | 文件 |
|---|---|
| 报表中心预览 | `df-web-report/src/utils/magicReport.js` |
| HIS 菜单 iframe | `df-web-main/src/utils/helper/magic-report/embedUrl.js` |
| 业务 SDK 预览/导出 | `df-web-yewugymk/src/plugins/report-sdk.js` |
| BFF 打印导出 | `df-bff--jichufw` `MagicReportService` |

时钟计算抽在同目录 `*SignTime.mjs` / `signTime.mjs`，不要在三个仓各写一套 `Date.now() + 600`。

## 排障顺序

1. 解 `_s`：看 `expireAt` 与浏览器时间、报表响应 `Date` 头的差值。
2. 差约 10 分钟且一打开就 400「签名已过期」→ 签发用了客户端时钟，或报表节点快于签发方。
3. 代码修复后仍时好时坏 → 9091 多节点未统一校时，需要 NTP。软件侧 15 分钟漂移只能覆盖约 10 分钟级偏差。

## 回归

- HAR 数字：客户端 `1788488412`，签名 `expireAt=1788489012`，报表 `Date=1788489023`。用浏览器时间无漂移会过期；用 HIS 时间或 15 分钟漂移后必须仍有效。
- HIS `getDate` 失败时退回 `DFhelper.getTime()`，不能直接抛掉预览。

## 事故来源

- 报表中心打开 `embed.html?_s=...` 后 `POST /api/embed/auth` 返回 `{"code":400,"message":"签名已过期"}`。HAR 中浏览器 02:20:12、报表服务器 Date 02:30:23，41 个请求均约 611 秒偏差。根因是前端签发使用 `Date.now()`。

## 关联技能

- 内网环境与联调：`dfhis-company-environment`
- 前端单测：`dfhis-frontend-unit-test-guide`
