---
name: dfhis-bingli-dongtai-duoxuan-xml-value
description: DFHIS 住院病历文书动态多选元素（DFHIS-31180 弹窗多选）的两项补齐：动态查询参数带当前院区 YUANQUID；把已选结构化清单写进 getXml 对应 <node> 的 value 属性，随 ws_binglijlnr.wenjiannr 落库，供 SQL（xmltable + jsonb）提取。用于「病历元素选了人/物但结果表只剩一串文字、提取不到工号或标识」「动态多选查出别的院区的人」「要让报表或接口从病历结果表按 SQL 取元素结构化值」，或排查 df.richedit getXml 不输出元素 props。来源 DFHIS-33503（婺源县人民医院，2026-12-09，已推需求分支、未部署、运行态未验）。
---

# 病历文书动态多选元素：结构化值写入 XML `value` 供 SQL 提取

## 场景

婺源县人民医院对接江西省 35 项医疗质量安全核心制度监测指标上报，术前讨论、疑难病例讨论、死亡病例讨论要把参与医生按「工号+姓名」上报。前置 DFHIS-31180 已做动态多选弹窗（双击元素 → 弹窗搜索多选 → 写回元素文本）。上线前卡在两处：选人没带当前院区；保存后结果表里只剩「医生甲，医生乙」一串文字。

## 链路事实

- 入口：`bingLiWenShu/index.vue` 传 `app-info` → `wenShuMain/index.vue` 挂 `<DongTaiDuoXuan>` → 双击带 `peiZhiId` 的输入元素开弹窗 → 确认后 `inputField.setText(text)` 与 `addProp('dongTaiXzItems', JSON.stringify(items))`。此前 `wenShuMain` 没把 `appInfo` 传给弹窗。
- 取数：`dongTaiDuoXuan.vue` 调 `api/winbff-jichufw/DongTaiCx/getShuJuList`，`chaXunCs = { SHURUMLX, SHURUMA, YUANQUID }`。`df-mic-jichufw` 的 `DongTaiCxServiceImpl` 只替换 SQL 里实际出现的 `{KEY}` 占位符，`shiFouFy=1` 不走字典缓存，所以多传一个 `YUANQUID` 对没配院区过滤的查询没有影响。字段名全大写 `YUANQUID`，与 `SHURUMLX`／`SHURUMA` 一致。动态查询链路本身见 `dfhis-domain-platform-config` 的 `dfhis-dongtaicx-dropdown`。
- 落库：前端 `getXml()` 得到的 `wenJianNr_Xml` → `df-mic-bingliku` `BingLiJlServiceImpl.saveBingLiJl` 原样存 OSS → `BingLiWsNrListener.updateCdcBingLiWsNr` 原样写 `ws_binglijlnr.wenjiannr`（`wenJianLx="4"`）。只改前端就能贯通全链路，不需要后端发布。
- 控件行为：`df.richedit` 的 `getXml(interval)` 按 `EMRFieldLeftBracketRun` 顺序输出 `<node name code value checked>文本</node>`，不输出元素 `props`。所以 `dongTaiXzItems` 只活在编辑器内存里，保存后只剩文本。
- 下游取值方式：`df-mic-binglizk` `LinChuangYwDslRepositoryImpl` 用 `xpath('//node[@name="..."]//child::text()', wenjiannr::xml)`；`df-sapi` `YiBaoScServiceImpl` 用 `XmlUtil.getByXPath("//node[@code=\"...\"]", doc, XPathConstants.STRING)`。两者都取文本，在 `<node>` 上加属性不影响。

## 错误做法

- 让提取方去解析展示文本（「医生甲，医生乙」），拿不到工号。
- 以为元素的 `props` 会随保存的 XML 落库。
- 只在一个保存出口补 XML。`getXml` 出口有四类，漏一类就有一部分病历没有 `value`。
- 去改 `df.richedit.min.js`，或让后端加列、加接口。

## 正确做法

- 取数参数补院区：优先 `appInfo` 上的院区 ID，兜底 `$store.state.config.currentYingYongXx`，缺省空串；弹窗组件加 `appInfo` prop，由 `wenShuMain` 传入。
- 在前端 XML 出口统一补属性。纯函数模块 `src/pages/bingRenTabs/bingLiWenShu/js/dongTaiDuoXuanHelper.js` 的 `enrichDongTaiDuoXuanXml(xml, doc, interval)`：
  - 按 `getXml(interval)` 相同的顺序与区间边界收集 EMR 字段：优先 `doc.subDocuments.main.emrFields`，否则合并 `inputFields` 与 `checkBoxFields` 按 `interval.start` 升序；`interval.start` 落在外层字段内部时，起点左扩到最外层字段起点。
  - 顺序匹配每个 `<node …>` 开标签的 `name`／`code`，命中带非空 `dongTaiXzItems` 且尚无 `value=` 的节点就插入 `value="…"`。
  - 任何缺失或异常都原样返回 XML，不阻断病历保存。
- 四类出口都要接：`RichEditBase.getContentWithRetry('getXml', …)`（覆盖文书、病程、连续病历的保存、提交、签名、自动保存）、`RichEditBase.wenShuJy()`、`wenShuTree/mixins/addBingLiJl.js` 的 `getWenJianNr()`（CDR 历史病历导入，全文档与 `findSection.interval` 两处）、`wenShuMain/index.vue` 的 `downloadXml`。
- `value` 的值是规范化后的单层 JSON 数组字符串：剔除 XML 非法控制字符，按 `& < > ' "` 转义；文本节点不变。二次打开不弹窗直接重存时保留已有 `value`，不重复插。
- 提取 SQL（交付给实施或数据提取方）：

```sql
SELECT
  r.binglijlid,
  item->>'ZHIGONGID' AS zhigongid,
  item->>'ZHIGONGXM' AS zhigongxm,
  (item->>'XUHAO')::int AS xuhao
FROM ws_binglijlnr r,
LATERAL xmltable(
  '//node[@code="WBSR" and @value]'
  PASSING r.wenjiannr::xml
  COLUMNS items_json text PATH '@value'
) x,
LATERAL jsonb_array_elements(x.items_json::jsonb) AS item
WHERE r.wenjianlx = '4'
  AND x.items_json IS NOT NULL
  AND x.items_json <> '';
```

  字段名（`ZHIGONGID`／`ZHIGONGXM`／`XUHAO`）和元素码（示例 `WBSR`）来自该院的动态查询配置与模板，换院要替换。

## 边界

- 只对修复后新保存或重新保存的住院病历生效，历史病历不回刷。
- 动态多选弹窗只在住院病历文书落地，门诊病历与模板编辑器没有。

## 验证配方

- 纯函数用真实 `DOMParser` 解析结果 XML 来校验：嵌套 `<node>`、同文档多个同名同码元素、复选框混排、分节导出、XML 特殊字符。
- `vue-cli-service test:unit --runInBand tests/unit/dongTaiDuoXuan.spec.js`，含弹窗 `fetchData` 的参数断言。

## 证据边界

- 评审直读：工位 `dongTaiDuoXuanHelper.js` 前 260 行；PRD、CONTINUITY；工位 reflog 1 条 `commit:`（`df-web-zhuyuanysz17` `5293c996`，本地 23:35）。
- 该单读码自述、评审未核：`df.richedit.min.js` 的 `getXml` 行为、后端类与行号、下游 XPath 用法。
- `runtime_ui: not_verified`：院区过滤与 `ws_binglijlnr` 落库提取要等测试环境部署后复验。未合发布线。
- `update_yunxiao_completion_fields.py` 对未触碰的空字段报 exit 1 属已知校验误报，以独立只读回读为准。
