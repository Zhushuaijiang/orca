---
name: dfhis-jianchasqd-print-chain
description: 排查 DFHIS 门诊检查申请单"预览有码、打印丢二维码/条形码"类缺陷时使用。覆盖 shenQingDanScBz 双链路分流（BUI 文书链/锐浪链）、客户端模板Pdf落盘取证二分、printHide 配置根因、df.richedit 本地 Playwright 复现配方。来源 DFHIS-32650（2026-10-05 洛宁，排查交付、单未闭环）。触发词：打印丢二维码、打印缺条形码、预览有打印无、shenQingDanScBz、模板Pdf、printHide、erWeiMa、检查申请单打印。
---

# 检查申请单打印双链路与丢码取证

打印入口 `df-web-menzhenysz/src/components/MenZhen/jianChaSqdTabs.vue`，按 `shenQingDanScBz` 分流——丢码类缺陷第一步先定链路，两链根因完全不同：

- **=1 BUI 文书链**：模板 `jianChaSqdCom`，二维码/条形码在保存时经 setHeaderData→setEwmUrl/setTxmUrl 插入页眉；打印走 getPreviewHtmlAsync 导出 HTML → `$yewugymk.pdfDfPrint` → 客户端 DF.HIS.Launcher WebView2 转 PDF（ShouldPrintBackgrounds=true）。
- **≠1 锐浪链**：`erWeiMa` 字段由模板控件渲染（df-rui-lang-pdf，`$yewugymk.print(data,isPreview)`）；预览=Grid++ 导出 PDF，打印=客户端 Grid++ 直打。

## 取证清单（按序）

1. BUI 链决定性二分：客户端 `%systemdrive%\模板Pdf\{时间戳}.html`（Launcher 落盘、保留当天）里有没有 `<img src="data:image`——**有**→丢码在客户端打印环节；**没有**→前端导出/模板环节。
2. printHide 勾选会把元素整段从打印版式去除（编辑界面仍画码）——典型配置根因；锐浪控件"打印"属性未勾选同理。
3. 本地复现：`web/base/df-web-signature-service/public/emr-editor/df.richedit.min.js` 可用 Playwright 直接驱动（Df.RichEdit.create+createOptions，emr.regCode 可空）。DFHIS-32650 实证 0/300/2000ms 导出均不丢码，可排除前端导出竞态。复现页见归档 DFHIS-32650/evidence/repro/。
4. 锐浪引擎源码不在本地，锐浪链无法本地复现，需现场取证。

## 边界

- 同款打印链也用于处方/病历文书（bingLiPrintPreviewCom、住院 RichEditBase），丢图类问题先走同一取证清单。
- 病历编辑器空白/qiankun speedy 沙箱是另一域：`dfhis-richedit-qiankun-sandbox`。
- 住院医生站（df-web-zhuyuanysz）检查申请单纸张尺寸（A4/A5 打错、未选纸张默认、"按申请单原始大小"）是另一域：`dfhis-jiancha-sqd-paper-size`（旧名 `dfhis-jianchasqd-paper-size` 仅为兼容入口）。
- DFHIS-32650 交付时为排查单（无代码改动），printHide 根因待现场证据确认，状态未闭环——接手先读云效最新评论。
