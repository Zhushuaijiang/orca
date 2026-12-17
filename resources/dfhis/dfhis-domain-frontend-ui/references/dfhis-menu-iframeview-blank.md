---
name: dfhis-menu-iframeview-blank
description: DFHIS 菜单挂接打开空白（/main/iframeView）的定界与修复口径。用于"菜单配置了但点开空白/白页"、病人右侧打开正常但菜单打开不行、菜单对接三方接口 URL（LIS/PACS 厂商 web 程序，iframe 调用参数 OutCallType=0 + UrlParamList 占位符 {{职工ID}}/{{职工姓名}}/{{病区ID}}）、OPENSHEET + 内部功能点菜单挂接类需求或排障；覆盖 df-web-main createTabObj iframe 分支、diaoyongcs JSON 格式、gy_caidan 授权链（gy_gongneng/gy_jueseqx/gy_jueseyh）与标准菜单口径对齐修复。来源 DFHIS-32442（2026-09-11 v1 路由错配；2026-09-15 v2 重打开后真实诉求=菜单 iframe 对接杏和 LIS）。另含占位符双实现差异（getQueryMixin vs iframe-item）、内嵌 {{...}} 模板替换（iframeParamTemplate.js）、redirect_uri 嵌患者身份证、gongnengdtk 匹配 shell 应用名（DFHIS-32801）。
---

# DFHIS 菜单挂接空白（/main/iframeView 误配）

## 典型症状

- 页面从病人右侧入口/消息入口打开正常，医院在菜单管理自建菜单挂接后点击**整页空白**。
- 菜单配置特征：功能来源=内部功能点，打开方式=OPENSHEET，入口路由/入口窗口=/main/iframeView。
- **先分两种情形**：
  - A. 调用参数为空且目标是院内子应用页面 → 路由错配（见下"情形 A"）。
  - B. 目标是**对接三方接口 URL**（如 LIS/PACS 厂商 web 程序）→ /main/iframeView 是对的，缺的只是"调用参数"JSON（见下"情形 B"，DFHIS-32442 v2 的真实诉求）。

## 情形 B（优先判断）：菜单 iframe 对接三方接口 URL

菜单 `/main/iframeView` 机制原生支持 iframe 打开任意 URL 并做占位符替换，`gy_caidan.diaoyongcs` 配置 JSON：

```json
{
  "Url": "http://<三方地址>:<port>/?role=M1",
  "DiZhiMc": "",
  "UrlParamList": [
    {"ParamName": "user_id", "ParamValue": "{{职工ID}}"},
    {"ParamName": "user_name", "ParamValue": "{{职工姓名}}"},
    {"ParamName": "ward_id", "ParamValue": "{{病区ID}}"}
  ],
  "OutCallWay": {"OutCallType": 0, "EPName": "chrome"}
}
```

- 链路：menu.js 解析 diaoYongCs（须以 `{` 开头）→ menuClick OutCallType=0 走 addTab → createTabObj iframe 分支（要求 OutCallType===0 且 ruKouDz=/main/iframeView）→ IframeView/iframe-item 渲染 iframe，`getUrl/searchString` 替换占位符（df-web-main `IframeView/iframe-item.vue:120-148,186-208,325-354` 与 `components/base/getQueryMixin.js`）。
- 可用占位符（两份 searchString 实现集合不同，见下小节）：{{职工ID}} {{职工工号}} {{职工姓名}} {{AES职工ID}} {{AES职工工号}} {{病区ID}} {{科室ID}} {{院区ID}} {{机构ID}} {{应用ID}} {{菜单ID}} {{窗口ID}} {{病人ID}} {{病人姓名}} {{病人身份证}} {{患者身份证}} {{住院号}} {{就诊ID}} {{就诊卡号}} {{内部token}}（code 参数）等；空值参数会被过滤。
- 先例（152 库 gy_caidan）：收费日报（帆软 cpt）、医保人员慢特病查询（{{内部token}}+redirect_uri）。
- 修复 SQL 只 UPDATE 菜单行 diaoyongcs（入口路由保持 /main/iframeView），带前后 SELECT 与行数守卫。
- 验证手法：152 库复现菜单，把 Url 指向本机 echo 服务（Docker 内用 host.docker.internal），UI 断言 iframe src 占位符替换结果与 frame 内容渲染。

### 占位符双实现与内嵌模板替换（DFHIS-32801 实证）

- df-web-main 有**两份 searchString**：`components/base/getQueryMixin.js`（右键菜单 EVENT / OutCallType=1 / 锚点路径）与 `IframeView/iframe-item.vue` 私有副本（**drawer 与 /main/iframeView 页签的实际执行者**）。占位符集合不同：{{病人姓名}}/{{病人身份证}} 只在 mixin，{{AES职工ID}}/{{AES职工工号}} 只在 iframe-item，**{{患者身份证}} 两边都有**——菜单 diaoyongcs 要带患者身份证一律用 {{患者身份证}}；按单份实现的清单写配置会出现"某些打开路径替换不生效"。
- 2026-10（DFHIS-32801）起两处共用纯函数 `src/utils/iframeParamTemplate.js`：整值占位符精确命中优先（保持历史行为），未命中的字符串再做**内嵌 {{...}} 模板替换**，最后兼容整串 {{...}} 去包裹。旧实现"整串 {{...}} 取第一个内层文本"的 quirk 被逐字节保留（现网 230101 redirect_uri 配置依赖）；再动替换逻辑必须先做 152 库全菜单新旧重放对比（基准：100 菜单/316 参数 0 差异）。
- ParamValue 为 URL 编码串时占位符可嵌在编码内部（如 `...%3FshowHeader%3D0%26shenFenZh%3D{{患者身份证}}`）；优先嵌身份证（数字+X，URL 安全），中文姓名经 iframe/SSO 链路未验证不要嵌。子应用 SSO 跳转后以 `$route.query` 收到参数（yibaogl `app-view.vue` 的 showHeader=0 先例）。
- 内部方式（gongnengly=1）的 `gongnengdtk` 必须等于 df-web-main `src/config/apps/*` 里的应用 name（如 `df-web-yibaogl`），配错（如 `df-web-yibao`）解析不到应用；医共体分院（yingyongid 231101）慢病备案/用药记录两菜单即由此先例收敛为与标准 HIS（230101）一致的外部 iframe 形态（gongnengly=2、gongnengdtk=''、rukoudz=/main/iframeView + diaoyongcs）。

## 情形 A：路由错配（目标是院内子应用页面）

### 根因链路（df-web-main）

1. `store/modules/menu.js`：仅当 diaoYongCs 以 `{` 开头才解析出 iframeCs；为空则没有 iframeCs。
2. `portal/header/menu/menu-item.vue` `menuClick`：`JSON.parse('')` 抛错 → catch 走 `globalEvent.emit('addTab')`。
3. `src/utils/index.js` `createTabObj`：iframe 分支要求 `iframeCs && OutCallType===0 && ruKouDz==='/main/iframeView'`；不满足则 else 分支 fullPath=`/apps/{xiTongId}{ruKouDz}` = `/apps/{xiTongId}/main/iframeView`。
4. `portal/view/index.vue`：path 含 `iframeView` → showIframe=true，渲染 IframeView 并隐藏 qiankun 容器；但 `iframeList` getter（tab.js）要求有效 iframeCs → 列表为空 → **白页**。即使落到子应用，`/main/iframeView` 也不在子应用路由表 → 404。
5. 次要分支：若 diaoYongCs 配了 `OutCallWay.OutCallType=2`（锚点插件），锚点下无插件时静默结束，同样空白。菜单"锚点代码"字段前端零映射，仅字典(daiMaLb=99999)+锚点插件表使用，与菜单解析无关。

### 修复口径（情形 A）

- 病区级/页面级菜单直挂：**入口路由改为子应用真实路由 path**（如 `/tiaoMaDaYin`），**入口窗口改为组件名**（如 `TiaoMaDaYin`，对应 keepAlive name），打开方式 OPENSHEET 不变。
- 标准口径从标准库同款菜单抄：先查 `df_zhushuju.gy_caidan`（如 152 库 `caidanid=152532759782662232 条码打印`：rukoudz=/tiaoMaDaYin, rukouck=TiaoMaDaYin, OPENSHEET, gongnengly=1）。
- 交付 SQL 只 UPDATE 目标菜单行的 rukoudz/rukouck，其余字段（上级菜单、顺序号、锚点代码、调用参数、权限）不动；医院若自建过同 gongnengid 的 gy_gongneng 行可同步修正；带执行前后 SELECT 与行数守卫。
- 生效：菜单管理"刷新"或重新登录；菜单按用户权限过滤，复现时需补齐授权链。

## 复现/验证要点（152 环境）

- 菜单可见性授权链：`gy_caidan.gongnengid → gy_gongneng.gongnengid → gy_jueseqx.quanxianid → gy_jueseyh.jueseid → gy_zhigongda.zhigongid`，且 `daKaiFs in (OPENSHEET,OPEN,EVENT)`、各表 zuofeibz=0（GongNengQxServiceImpl/GyGongNengQxDslRepositoryImpl）。自建菜单只插 gy_caidan 不插 gy_gongneng+gy_jueseqx 时菜单不显示。
- 页面是否"病区级可菜单直挂"的判据：不 inject activePatient、病人来源 prop/sessionStorage/左侧病区病人列表容错、病区取 vuex `config.currentKeShiBingQu`；先例 病区日志 `/bingQuRiZhi`、床位管理 `/ChuangWeiGl`。
- 登录后若遇"负载均衡没有可供客户端使用的服务"提示弹窗，脚本需先关闭弹窗再操作菜单。
- 云效附件上传单个文件约 >100KB 会 `Payload Too Large`，截图先 sips 压到 ~65KB 再传。
