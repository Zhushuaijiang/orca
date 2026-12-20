# DFHIS-32964 E2E 复跑说明（df-web-zhuyuanhsz 方案设置保存修复）

- 被测: `../code/df-web-zhuyuanhsz` 分支 hotfix-DFHIS-32964，HEAD `45b8f023`（advanceConfig.vue handleSaveConfig 两分支 `this.$refs.refTransferGyfsLx?.selectedData || []` 空值防护）。
- 壳: `http://192.168.1.151:8015/`（DBA 登录 → 病区护士站 → 综合外一病区），口令从 `~/.dfhis-e2e-env` 读 `DFHIS_PASSWORD`（勿落盘）。
- 灰度: devServer `yarn serve`（Node22，配置端口 8016 被占顺延 8017），`sessionStorage devDebug='test'` + `df-web-zhuyuanhsz='//localhost:8017'`。登录链复用 dfhis-e2e-reuse DFHIS-32076 probe.js。

## 卡类型字典事实（151，无需拦截模拟）
`winbff-jichufw/DongTaiCx/getShuJuList`（基础公用代码_卡片类型）实测：
- BIAOZHIWEI1=2（给药方式类型/领药方式隐藏，目标卡）: 血糖卡(27)、**治疗卡(7)**、治疗单(单人)(16)
- BIAOZHIWEI1=1（回归卡）: 标签打印(1)、输液记录(28)、出院带药(26)、皮下注射(31)、**注射卡(4)**、医嘱单(15)、口服单(8)
- 医嘱执行单(20)=3；批量打印(32)=null 且 ZIFU5=1（页签内被参数过滤）

## 脚本
1. `probe-cards.js` — 探针：菜单导航卡管理 + 倾倒卡类型字典（产出 evidence/probe-cardlist*.json、probe-0*.png）。
2. `run32964.js --target=治疗卡 --regression=注射卡` — 决定性用例（41 项断言，全程监听 pageerror/console error）：
   - A(治疗卡,BIAOZHIWEI1=2): 弹窗无给药方式类型/领药方式 → A1 新增 `E2E测试32964` 保存成功+列表回显 → A2 行内编辑改 `E2E测试32964改`（断言编辑态回填，走 currentRow 分支）保存成功+旧名行消失 → A3 删除清理。
   - B(注射卡,BIAOZHIWEI1=1 回归): 给药方式类型/领药方式字段在场 → 新增 `E2E回归32964` 保存成功 → 删除清理。
   - 脚本开弹窗后先 `cleanupE2eRows` 清历史 E2E 残留，可安全重复跑。

## 运行
```sh
cd <repo> && yarn serve &           # 等 App running at（8016 被占则 8017）
cd ../e2e
set -a; source ~/.dfhis-e2e-env; set +a
NODE_PATH=${YUNXIAO_WORKSPACE:-$HOME/workspace/yunxiao}/DFHIS-32945/e2e/node_modules \
  node run32964.js --target=治疗卡 --regression=注射卡
```
退出码 0=全部通过；结果落 `../evidence/run32964-result.json`（含 testedHead）。

## 结果（2026-11-01）
41/41 PASS：两分支保存成功、无任何 selectedData pageerror/console error、回归卡字段与行为不变、测试数据已清理。
证据 `../evidence/`：A-target-dialog-filled / A1-save-toast(+A1-save-success-list) / A2-save-toast(+A2-edit-save-success) / A3-deleted / B-regress-dialog-filled / B-save-toast(+B-save-success) / B-deleted / probe-0* / devserver-ready.log / pageerror-console-log.txt。

## 坑（后续复用）
- df-dialog 宿主注册（qiankun 主应用），wrapper `position:fixed` → `offsetParent===null`，可见性须用 `getComputedStyle(w).display!=='none'` 判。
- dx 表固定列（操作列 fixed）复制行：方案名所在行与可见按钮行分属两张表，按 `tr.dx-data-row` 的 `sectionRowIndex` 对齐再取可见按钮（run32964.js rowAction）。
- 卡方案左表按 fenZuId（卡 ZIFU15，空则默认「执行单打印方案」）查询，ZIFU15 为空的卡之间方案列表互通——用例名要用精确 td 文本匹配，防前缀误中。
- 151 门户固有噪声：`请用专用浏览器打开` pageerror、`ws://127.0.0.1:17790` 连接失败、404 资源——记录不阻断。
