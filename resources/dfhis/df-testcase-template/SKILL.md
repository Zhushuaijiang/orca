---
name: df-testcase-template
description: 当用户给出一个 DFHIS/病案首页类需求(工单号、需求描述、云效/Jira 链接),要求生成开发自测版测试用例时使用。产出一句话通俗需求概括 + 紧凑测试用例表格(#、测试步骤、预期、备注截图),按需求点/功能点拆分,优先级高的排前面,每行区分预期与实测状态，边界按业务影响排序,其他行的备注截图列空着。即使用户没明确说"生成测试用例",只要提到自测、测试点、测试模板、本地验证清单、DFHIS 用例,也应当使用本 skill。用例表和自测结果表发云效时用本技能的 700px HTML 表格。自测结果评论要带验证截图(评论内嵌图片、截图不显示、见下方图)时用本技能的附件永久地址内嵌法。交付说明和评审不要套这张四列表。
metadata:
  version: "2.0.0"
---

# DF 测试用例模板生成器

## 在需求流程中的位置(必读)

本技能是 **DFHIS/云效需求交付流程的标准环节**,与 `yunxiao-requirement-archiver`、`dfhis-ui-test-delivery` 协同:

1. **开发交付时生成并逐条自测**(`yunxiao-requirement-archiver` 的 delivery-workflow,流转「开发测试」前):按本技能生成开发自测版用例 → 落盘 `{需求目录}/testcases/testcases.md` → **按表格每一行实际执行一次** → 用本技能的 `post_testcases_yunxiao.py` 发布两则云效评论,都渲染成同一套 700px HTML 表格。自测结果评论的步骤和预期与用例表相同,实测写在「备注截图」列(`通过:` / `未通过:`;边界行同样记录 `通过` / `未通过` / `未执行` / `阻塞` 与证据；处理标签仅可附加)。云效评论不支持 Markdown,只支持富文本,所以这两则评论必须发 HTML。来源:DFHIS-32677(2026-10-08)。流程门禁正文在 `yunxiao-requirement-archiver` 的 `references/delivery-workflow.md`,这里不重复。
2. **沙箱测试执行**(`dfhis-ui-test-delivery`):沙箱测试直接消费上面落盘的 `testcases.md`,用 `dfhis-ui-test-delivery/scripts/import_self_testcases.py` 转成沙箱用例(自动标记可自动化/手动),**沙箱步骤与开发自测用例保持一致**,不再从零自造用例。
3. **交付物格式约定**:生成的用例文件必须保存为 `{需求目录}/testcases/testcases.md`(markdown 表格,首行为 `## 需求一句话` 或 `需求一句话: ...` 段落 + 4 列表格),HTML 版可另存 `testcases.html` 供云效评论复用。这样归档目录、云效评论、沙箱测试三处引用同一份用例。

生成用例后先落盘再发布,不要把用例只留在对话里。

本技能的 700px 四列表只用于用例表和自测结果表。云效评论不渲染 Markdown 表格,只支持富文本。评论正文里出现 Markdown 表格时,用 `yunxiao-requirement-archiver` 的 `scripts/markdown_comment_to_html.py` 一键转成 HTML 再发。没有表格的评论保持原文。来源:DFHIS-32677(2026-10-08)。

## 输出结构(只输出这两部分)

1. **需求一句话**: 用通俗语言概括这个需求要做什么,不超过 30 字。
2. **测试用例表格**: 四列(`#` / `测试步骤` / `预期` / `备注截图`)。

不要输出其他段落(优先级说明、类别标注、检查清单等都不出现在交付物里)。

## 拆分粒度

- 一个完整需求,先按**需求点**拆成多个用例;每个用例占表格一行。
- 如果单个需求点本身很复杂(比如"中医类型 → 住院期间字段"),按**功能点**继续拆:显示 / 保存 / 联动 / 子表 / 下游,各一行。
- 不要把多个独立的子功能塞到一行,也不要为同一个子功能写多行重复步骤。

## 优先级排序(行从上到下按这个顺序)

| 级别 | 类型 | 例子 |
|------|------|------|
| P0 | 核心字段显示/必填/数据保存 | 新增字段可见、保存后数据库字段写入正确 |
| P0 | 主数据/字典初始化 | 字典类别、对应代码项已写入 |
| P0 | 下游系统接收/视图 | 病案端视图能查到、DFHIS 字段映射正确 |
| P1 | 条件触发的字段/联动 | 死亡=是 → 出现死亡原因下拉 |
| P1 | 子表 CRUD/历次引用 | 新增/编辑/删除/按历次住院引用 |
| P2 | 布局/UI 细节 | 换行、同行排列、字段位置 |
| 按影响定级 | 边界/兼容性 | 重复计费、库存错误、越权、撤销失败按核心风险列 P0/P1；低影响空值再列 P2/P3 |

同级别内,优先排:显示 → 保存 → 联动 → 子表 → 下游 → 布局。

## 边界问题处理

边界条件也必须有可复现的前置、动作和可观察结果。用例设计阶段备注留空或写待执行条件；实际运行后再写 `通过/未通过/未执行/阻塞 + 观察与证据`。不能在尚未执行时预填“自测确认”。处理标签只能说明实现情况，不能代替执行结果。

```text
| 11 | 前置：转入机构可选“其他”；选择“其他”并输入自定义值 | 保持手写输入，保存后读回一致 | |
| 12 | 清空必填字段后保存 | 提示必填；未产生保存请求/新增记录 | |
```

以上是待执行设计表；执行后在备注写实际状态和证据。

步骤可以简短，但必须让接手者独立复现。

### 设计表与实测表

设计表的备注可留空；结果表的每行都写执行状态。既有“已处理/已注意/已加校验”只表示代码或范围说明，不证明执行。未执行、跳过、阻塞不得计为通过；业务阻断场景同时断言提示及没有发生禁止的下游写入。

复杂需求按 [质量契约](../requirement-delivery-flow/references/quality-contract.md) 保留原始用例 ID，与验收点、测试评论一一关联。不能因四列表格式丢掉前置、实测结果或追踪关系。

## 表格写法

```
| # | 测试步骤 | 预期 | 备注截图 |
|---|---------|------|---------|
| 1 | 切换医院显示版本=8,新建病人切到基础信息页 | 联系人身份证号后出现「监护人身份证号」;输入身份证号保存后 zy_ba_bingrenfjxx.jianhurensfzh 字段写入正确 |  |
| 2 | 转入机构选择「其他」 | 仍为手写输入,无下拉弹出 |  |
```

### 测试步骤列

- 写**操作**,简洁,用半角逗号分多个动作。
- 涉及数据库字段时,在预期列直接写出表名.字段名(比如 `zy_ba_bingrenfjxx.jianhurensfzh`),方便对账。
- 涉及远程接口时,在预期列写路径(比如 `/getGuoMinYaoPinList`),方便定位。

### 预期列

- 写**结果**,链式或并列都行,用半角逗号分隔多个预期。
- 涉及布局/同行排列时,写明"XX 与 YY 同行"。

### 备注截图列

- **实测行（含边界）**: `<状态>: <实际观察>; <证据引用>; <版本/环境>`；设计表不预填通过。
- **待执行设计行**: 备注可留空；实际结果表不能留空或使用填充文字代替执行状态。

### 自测结果评论里内嵌截图(2026-12-09,来源 DFHIS-33479 评论 `24908092`)

- **场景**:「备注截图」列写了证据,但评论里只有文字,测试点开自测结果看不到图。
- **错误做法**:只把截图传到附件栏、评论里写「见附件」;或只在对话里贴图,评论与归档目录里都没有。
- **正确做法**:
  1. 先把**脱敏后**的截图传成工单附件(`yunxiao-requirement-archiver/scripts/upload_yunxiao_attachment.py` 或 `create_workitem_attachment`),记下每张的 `fileId`。
  2. 在 700px 四列表**下方**追加证据图区,每张图一组「图题 + `<img>`」,`src` 用附件永久地址 `https://devops.aliyun.com/projex/api/workitem/file/url?fileIdentifier=<附件fileId>`。
  3. 表格「备注截图」列写 `通过: <实际观察>;见下方图N`,图号与图题对应。
  4. 整条评论用 `formatType: RICHTEXT` 发出(与表格同一条),发后用 `list_work_item_comments` 与 `list_workitem_attachments` 回读评论 ID、fileId 一致,并记入 CONTINUITY 的评论台账。

```html
<h4>实测验证证据附件图片（已同步上传至工单附件栏）</h4>
<p><strong>图 1：<这张图证明了什么></strong></p>
<p><img src="https://devops.aliyun.com/projex/api/workitem/file/url?fileIdentifier=<附件fileId>" alt="verify-01-xxx.png" /></p>
```

- 图片实体在工单附件栏,评论里只是引用,不要事后删附件。
- 页面级用例因未部署或本机没有浏览器而没跑时,该行照实写 `未执行（阻塞）` 并注明待谁复测,不要写成通过。
- 证据边界:写法与 fileId 对账有落盘件为据(该单 `testcases/testcases.html` 与 CONTINUITY「Test Verification Comment」台账);云效页面里的实际渲染效果评审方未独立打开核对。`upload_yunxiao_attachment.py` 返回的是同一地址的 Markdown 形态,发 RICHTEXT 评论时换成上面的 `<img>`。
- 与四步收尾闭环衔接:本节对应 `yunxiao-requirement-archiver/references/delivery-workflow.md` 收尾 Step 3;须确认脱敏截图附件与验证结果评论回读无误后,方可进入 Step 4 隔离合入 16.1(`RC_2.16.1_250514`)提交推送(三省六部前置门禁任务先落盘草稿与脱敏截图送门下省终审放行后再连续执行 Step 3~4)。

## 表格列宽样式(适用于富文本/HTML)

markdown 表格本身不支持列宽,如果需要「序号列窄 + 其他列平分 + 整体固定宽度」的效果(上传云效评论、粘贴到富文本编辑器时常见需求),必须用 **HTML 表格**。

### 列宽推荐(像素,总宽 700)

| 列 | 宽度 | 理由 |
|----|------|------|
| # | 40px | 只放序号,不需要宽 |
| 测试步骤 | 220px | 与其他三列等宽 |
| 预期 | 220px | 与其他三列等宽 |
| 备注截图 | 220px | 与其他三列等宽 |

整体 `width: 700px` + `table-layout: fixed`,保证固定总宽且列宽不被内容撑变形。列宽用 `colgroup` + `col width` 属性声明。

### HTML 表格模板

完整 HTML 模板见 `references/html-template.md`,关键代码片段:

```html
<table style="width:700px; border-collapse: collapse; table-layout: fixed;">
  <colgroup>
    <col width="40">
    <col width="220">
    <col width="220">
    <col width="220">
  </colgroup>
  <thead>
    <tr style="background:#f5f5f5;">
      <th style="border:1px solid #ddd; padding:8px;">#</th>
      <th style="border:1px solid #ddd; padding:8px;">测试步骤</th>
      <th style="border:1px solid #ddd; padding:8px;">预期</th>
      <th style="border:1px solid #ddd; padding:8px;">备注截图</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td style="border:1px solid #ddd; padding:8px;">1</td>
      <td style="border:1px solid #ddd; padding:8px;">切换医院显示版本=8...</td>
      <td style="border:1px solid #ddd; padding:8px;">联系人身份证号后出现「监护人身份证号」...</td>
      <td style="border:1px solid #ddd; padding:8px;"></td>
    </tr>
  </tbody>
</table>
```

## 上传到云效评论(可选)

用例生成并落盘 `testcases.md` 后,推荐用脚本一键发布(自动渲染 700px HTML、自动取组织 ID 与 token):

```bash
python3 scripts/post_testcases_yunxiao.py DFHIS-12345 <需求目录>/testcases/testcases.md \
  --html-out <需求目录>/testcases/testcases.html
# 只预览不发布:
python3 scripts/post_testcases_yunxiao.py DFHIS-12345 testcases.md --preview
```

脚本行为:

1. 解析 `testcases.md` 里的「需求一句话」+ 4 列表格行。
2. 渲染固定 700px HTML 表格(`colgroup` 40/220/220/220),与 `references/html-template.md` 一致。
3. 默认先展示预览(需求一句话 + 行数 + 前 3 行),再调云效 MCP `create_work_item_comment` 发布;`--preview` 只打印 HTML 不发布。
4. 组织 ID 取 `dfhis-environment.json`/环境变量,默认 `64cc7343a0c93ee7446892d5`(DF 组织,勿用其他值)。
5. 发布成功后返回评论 ID 与工单链接。

手工调 MCP 工具(备选,脚本不可用时):

```
mcp__yunxiao__create_work_item_comment(
  organizationId: "64cc7343a0c93ee7446892d5",
  workItemId: "<目标工单 ID,例如 DFHIS-31945>",
  content: "<HTML 字符串,含需求一句话段落 + HTML 表格>"
)
```

确认策略:脚本默认展示预览(非阻塞,可 Ctrl-C 中断);用户说「直接调 / 不用确认 / 直接发」时跳过预览直接发布。评论创建后返回云效评论链接供核对。

## 完整示例参考

参考 `references/example-dfhis-31945.md`,这是 DFHIS-31945 病案首页信息系统升级需求生成的完整示例,含 markdown 表格 + HTML 表格两种版本。
