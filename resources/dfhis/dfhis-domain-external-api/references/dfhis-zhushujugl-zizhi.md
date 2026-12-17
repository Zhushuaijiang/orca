---
name: dfhis-zhushujugl-zizhi
description: 开发或验证 DFHIS 主数据管理（df-web-zhushujugl）资质域（资质维护/资质发放/资质组）功能时使用，含本地 UI 验证配方与 mic-gy-jichufw 后端验证坑。覆盖 ziZhiZd/ziZhiFf/ziZhiPlFf 组件族、df-split-pane、手术级别过滤数据源判定、faFangZiZhiByQuery 批量发放、152 登录与 devDebug 子应用覆盖、总线喂菜单、坏测试排除。来源 DFHIS-32669/32670（2026-09-30 巩留医共体）。触发词：资质维护、资质发放、全部发放、ziZhiFf、手术准入 过滤、teShuSsBz、faFangZiZhiByQuery、主数据 本地UI验证、zhushujugl。
---

# 主数据-资质域与本地 UI 验证配方

## 业务口径（DFHIS-32669/32670 实证）

- 组件族（df-web-zhushujugl）：`ziZhiZd.vue`（资质维护，独立页/路由 /jiChuShuJu/ziZhiZd）、`ziZhiFf.vue`（单人发放）、`ziZhiPlFf.vue`（批量发放）、`qualificationTeam.vue`/`ziZhiZuWh.vue`（资质组 /jiChuShuJu/ziZhiZu）。左右分栏用自研 `df-split-pane.vue`（拖拽区间 25%~70%，会话内记忆宽度，不引第三方、不动锁文件）。
- 手术级别/类型联动筛选显示判定 = 分类 `fenLeiSjy` 指向 `/shouShuGl/pageList` 或 `fenLeiId==='4'`（**数据源判定**，兼容麻醉准入，勿硬编码分类 ID）。后端 df-mic-jichufw `shouShuGl/pageList` 可选 `shouShuJbId`/`teShuSsBz`（sm_shoushumc.teshussbz 1手术/2介入/3诊断/4治疗，手术级别字典 daiMaLb=10075），不传完全向后兼容。
- 批量发放新增 `faFangZiZhiByQuery`（默认列值：登记/发放日期当天、登记人当前登录人、有效日期+10年、有效标志1、已发放跳过，返回命中/发放/跳过计数）与 `getListZiZhiByQuery`；响应 DTO 放服务自身 `jichusj.dto` 包 = mic-gy-jichufw-api **零改动免发布**（改 api 模块会踩 changing jar 覆盖回滚坑）。
- 上万条手术的"全部发放/全部加入" = 服务端按查询批量 + 前端大清单渲染上限 + 全量保存。边界：gy_zizhizd 无特征字段，药物类特征筛选需先扩表。
- 职工管理"资质权限"标签页按 `getDangQianZhiGonggnk(gongNengId)` 按菜单功能点配置——152 未配置该标签页，单人发放弹窗 UI 打不开（与批量发放同套代码，验收走批量弹窗）。

## 本地 UI 验证配方（同构 df-web-* Vue2+qiankun 子应用通用）

1. 子应用被 shell 注入 `window.DfUi`/`window.DFBuiUtils`——**独立打开 /apps/19/ 白屏**，必须经主应用 152 环境（`http://192.168.1.151:8015`）进入。登录：工号 DBA + 万能密码（gy_canshu 查 `公用_万能密码`）；"选择系统"必须点开选 `【190101】基础配置管理系统`。
2. devDebug 覆盖：`sessionStorage.setItem('devDebug','test')` + `'df-web-zhushujugl'` 与 `'web-zhushujugl'` 两键都设 `//localhost:<port>`；须用 `page.addInitScript` 在页面脚本前写入（sessionStorage 不跨上下文，全流程单脚本单会话）。本地 dev server 8033 常被占自动跳 8035，以日志实际端口为准；`/api/**` 用 Playwright route 转发网关 `192.168.1.151:9000` 绕 CORS。
3. 直连 URL 缺菜单上下文 → `base.dangQianCaiDan` null → computed 抛错、表格永不渲染。解法：`document.querySelector('#micro-app').__vue__` 取根实例 → `root.$busMain.$emit('changeActiveCaiDan',{caiDanId:'E2E-XXX',...})` → **再直调** `comp.zhiGongColLoad()`（watcher 不可靠）。
4. df-utils-message 弹层族压制：应用会移除外来 `<style>` 节点 → 点击前 `querySelectorAll('.df-utils-message*').forEach(el=>el.remove())` + click 重试；或组件句柄直调方法。
5. 登录框有默认值须三击全选后 keyboard.type（fill 会被覆盖）。云效附件截图压到 ~50-60KB JPEG（1080px/质量60，附件 MCP 限 64KB）。
6. 登录页操作顺序（DFHIS-32678 实证 2026-10-08）：**必须先点「选择系统」下拉→键入"基础配置"→JS 直点过滤 li（li.app-item 相互遮挡拦截 Playwright click），再三击全选工号/密码 keyboard.type**——选系统动作会把工号/密码重置回默认值（先填凭据后选系统=白填，登录按钮点了没反应）。
7. Playwright `route.fulfill({response, body})` 同传时自定义 body 会被原始响应覆盖（DFHIS-32678 注入不生效根因）；要改响应必须 `fulfill({status: resp.status(), contentType, body})` 且**不要透传原 headers**（content-length/encoding 不匹配会损坏响应）；门户代理响应包裹结构是 `{returnCode, returnData:{list}}` 而非 `{data:{list}}`；sessionStorage token 跨进程必丢——登录+业务断言必须单脚本单会话完成。

## mic-gy-jichufw 后端验证坑

- 基线坏测试（DFHIS-32457 遗留 `ZiDongKsPzServiceImplTest` 引用不存在的 setKaiDanSm）阻断 compileTestJava，`--tests` 救不了 → 被测逻辑抽 package-private 静态方法，仓外 init 脚本导出 classpath 后 javac/java 直跑，或 init 脚本 exclude 坏测试只跑目标类；`ShouShuZrKzTest.mode2_type34` 断言失败属 RC 预存。
- gradle 须 `-x generateGitProperties`（worktree 场景 JGit 异常）；JDK 用 openjdk@11（Gradle 6.9.4 不支持 JDK17+）。
- 菜单 SQL 幂等并在 152 库事务内验证（UPDATE/INSERT 后回滚无残留）。

## 关联技能

- 入科默认医疗组（同仓 `df-web-zhushujugl` 职工资料-医疗组维护 + `mic-gy-jichufw` 组织/医疗组数据模型）：`dfhis-ruke-yiliaozu-moren`
- 共享契约发布口径：`dfhis-shared-api-contract`；job 分支固定编译约束：`dfhis-jenkins-branch-constraint`；环境资料：`dfhis-company-environment`。
