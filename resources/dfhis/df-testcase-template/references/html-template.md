# HTML 表格模板(用于云效评论 / 富文本)

## 设计要求

- **# 列**:窄,40px(只放序号,1-3 位数字足够)
- **其他三列**:平分,各 220px
- **总宽**:`700px`(40 + 220×3 = 700)
- **列宽声明**:用 `colgroup` + `col width` 属性(像素),不用 style 也不用百分比

## 完整模板

```html
<table style="width:700px; border-collapse: collapse; table-layout: fixed; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 14px;">
  <colgroup>
    <col width="40">
    <col width="220">
    <col width="220">
    <col width="220">
  </colgroup>
  <thead>
    <tr style="background:#f5f5f5;">
      <th style="border:1px solid #ddd; padding:8px; text-align:left;">#</th>
      <th style="border:1px solid #ddd; padding:8px; text-align:left;">测试步骤</th>
      <th style="border:1px solid #ddd; padding:8px; text-align:left;">预期</th>
      <th style="border:1px solid #ddd; padding:8px; text-align:left;">备注截图</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td style="border:1px solid #ddd; padding:8px;">1</td>
      <td style="border:1px solid #ddd; padding:8px;">切换医院显示版本=8,新建病人切到基础信息页</td>
      <td style="border:1px solid #ddd; padding:8px;">联系人身份证号后出现「监护人身份证号」;输入身份证号保存后 zy_ba_bingrenfjxx.jianhurensfzh 字段写入正确</td>
      <td style="border:1px solid #ddd; padding:8px;"></td>
    </tr>
    <tr>
      <td style="border:1px solid #ddd; padding:8px;">2</td>
      <td style="border:1px solid #ddd; padding:8px;">转入机构选择「其他」</td>
      <td style="border:1px solid #ddd; padding:8px;">仍为手写输入,无下拉弹出</td>
      <td style="border:1px solid #ddd; padding:8px;">已处理:代码已对「其他」分支做手写输入兜底,自测确认下拉不会被触发,无需截图</td>
    </tr>
  </tbody>
</table>
```

## 关键样式说明

| 样式 | 作用 |
|------|------|
| `width:700px` | 表格总宽固定 700px |
| `table-layout: fixed` | 列宽由 colgroup 决定,不被内容撑变形 |
| `<col width="40">` | HTML 属性方式声明列宽(像素),用 colgroup 包起来 |
| `border-collapse: collapse` | 合并边框,显示干净 |
| `border:1px solid #ddd` | 浅灰边框,视觉清晰 |
| `padding:8px` | 单元格内边距,内容不贴边 |
| `background:#f5f5f5`(thead) | 表头浅灰底色,区分数据行 |
| `text-align:left` | 默认左对齐,符合中文阅读习惯 |

## 列宽为什么这样定

- **# 列 40px**:只放序号(1、2、3…),40px 能容纳 3 位数字 + 边距,够用。
- **其他三列各 220px**:40 + 220×3 = 700,完全填满 700,均匀分配。
- **不用百分比**:云效评论渲染时容器宽度不可控,百分比会导致列宽随容器变化。固定像素 700px 在大多数场景下视觉稳定。

## 完整评论模板(需求一句话 + HTML 表格)

上传云效评论时,把下面的字符串作为 `content` 参数:

```html
<p><strong>需求一句话</strong>:病案首页信息系统升级,补全监护人/抢救/中医等字段,接入放化疗记录表并同步下游。</p>
<table style="width:700px; border-collapse: collapse; table-layout: fixed; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 14px;">
  <colgroup>
    <col width="40">
    <col width="220">
    <col width="220">
    <col width="220">
  </colgroup>
  <thead>
    <tr style="background:#f5f5f5;">
      <th style="border:1px solid #ddd; padding:8px; text-align:left;">#</th>
      <th style="border:1px solid #ddd; padding:8px; text-align:left;">测试步骤</th>
      <th style="border:1px solid #ddd; padding:8px; text-align:left;">预期</th>
      <th style="border:1px solid #ddd; padding:8px; text-align:left;">备注截图</th>
    </tr>
  </thead>
  <tbody>
    <!-- 每行用例照上面模板复制,填充 4 个 td -->
  </tbody>
</table>
```
