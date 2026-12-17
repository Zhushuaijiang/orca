---
name: dfhis-zhiliaodan-danren-print-route
description: DFHIS 治疗单(单人)打印链路在发布线间的分叉：16.1（RC_2.16.1_250514）合入 DFHIS-33179 后默认走 MagicReport 并置空 yiZhuIdList/yiZhuZxIdList，SP20/15.3 仍走传统锐浪。用于治疗单(单人)打印缺数据、改 df-mic-lc-zhuyuan YiZhuZxZhenLiao 或 df-web-zhuyuanhsz 打印映射时的定界；也用于「治疗单接口已返回新医嘱行但打印预览不显示」（MagicReport embed.html 旁路，152 实测坐实）。来源 DFHIS-33481（2026-12-09）。
---

# 治疗单(单人)打印链路：16.1 走 MagicReport，SP20/15.3 走锐浪

## 场景

改动治疗单(单人)的数据来源或打印，例如 DFHIS-33481 在 `df-mic-lc-zhuyuan` 的 `YiZhuZxZhenLiao` 里补文本医嘱显示。同一份后端改动在不同发布线的打印表现不同。

## 错误做法

- 后端 SQL 与单测通过就认为 16.1 的打印会带上新数据。
- 拿 SP20/15.3 的锐浪模板去核对 16.1 的打印结果。
- 预览里没看到新行，回头继续改后端 SQL（接口其实已经返回了）。

## 正确做法

- 先按发布线判打印引擎：`RC_2.16.1_250514` 的 `df-web-zhuyuanhsz` 合入 `DFHIS-33179`（`6a6bec907`）后，`'治疗单(单人)'` 默认走 MagicReport `'6b110967926eb29e2e081c7a'`，并置空 `yiZhuIdList`/`yiZhuZxIdList`；`release_2.15.3_SP20_261013`、`release_2.15.3_250515` 不受影响，仍走传统锐浪。
- 在 16.1 验收治疗单(单人)的新字段：核查该 MagicReport 数据集 SQL 是否取到该字段，或把远端映射设为 `null` 回退传统锐浪后再验。
- **判定是否被旁路**（2026-12-09 152 实测）：看打印预览 iframe 的加载地址是不是 MagicReport 的 `embed.html`（带 `reportId`），再与同一次查询的原生 `getListYiZhuZxCard` 响应比行数。接口多返回了行而预览里没有，就是报表数据集 SQL 没取该字段，不是后端没生效。
- 改报表时 `reportId` 以目标环境预览实际加载的为准：152 线上加载的是 `6b17b3b00b2e5f070f15fabd`，与 `RC_2.16.1_250514` 代码里的映射 `6b110967926eb29e2e081c7a` 不是同一个（原因未核，映射可远端下发），照代码里的 ID 去改可能改错报表。
- 两条线都不是「后端返回即显示」：16.1 要画面可见须同步改 MagicReport 报表数据集 SQL（或映射置 `null` 回退锐浪）；SP20 / 15.3 走锐浪，须由实施在锐浪模板里绑定新字段（33481 为 `yiZhuFl` / `yiZhuFlMc`）。这两条是 33481 会话给出的闭环办法，截至 2026-12-09 均未实施、未验证。
- 差异只在前端打印映射，不要为打印表现改后端（33481 的后端净改动与 SP20/15.3 零 diff）。

## 证据等级

- 来源一：DFHIS-33481 独立 Code Review Round-1 的 P1 提醒（2026-12-09，`CONTINUITY.md`）。
- 来源二：同日 14:24~14:43 的 152 实环境全链路验证，旁路已实测坐实（会话自述并留证据文件；技能评审未复跑、未读报表 SQL）。152 已部署 `lc-zhuyuan-test #700` `8a1a2183`（父提交 `1df619b6`），前端 `df-web-zhuyuanhsz` `03e0b97a5`：病历卡片 `zifu8='1'` 的患者在「治疗单(单人)」点查询，原生 `getListYiZhuZxCard` 返回 `10` 条诊疗 + `1` 条纯文本医嘱（`yiZhuFl="27"`，未带给药方式），右侧预览 iframe 加载的是 `http://192.168.1.54:9093/embed.html`（`reportId=6b17b3b00b2e5f070f15fabd`），只渲染 `13` 条诊疗行，不显示文本医嘱。证据：`evidence/ui-test/DFHIS-33481/evidence/network/matrix_enabled_on.json`、`evidence/screenshots/enabled_on_zhiliaodan.png`。
- 合并状态（2026-12-09 10:22）：33481 两条提交已 cherry-pick 进 `RC_2.16.1_250514`（`1df619b6`），15.3/SP20 未合（客户线为 SP20）。**16.1 已合入不等于修复在 16.1 的打印上生效**（已实测确认不生效），不要因「已合 16.1」就把它当已交付。
