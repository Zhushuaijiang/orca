# DFHIS-31945 测试用例示例

## 需求一句话

病案首页信息系统升级,补全监护人/抢救/中医等字段,接入放化疗记录表并同步下游。

## 测试用例表格

| # | 测试步骤 | 预期 | 备注截图 |
|---|---------|------|---------|
| 1 | 切换医院显示版本=8,新建病人切到基础信息页 | 联系人身份证号后出现「监护人身份证号」;输入身份证号保存后 zy_ba_bingrenfjxx.jianhurensfzh 字段写入正确 |  |
| 2 | 转入机构选择「其他」 | 仍为手写输入,无下拉弹出 | 已处理:代码已对「其他」分支做手写输入兜底,自测确认下拉不会被触发,无需截图 |
| 3 | 死亡=是 | 死亡期间后出现「死亡原因」下拉(字典 10221),与死亡期间、死亡时间、尸检标志同排成一行 |  |
| 4 | 类型=中医 → 住院期间字段 | 危重(复用 shifoucxwzbz)+急症+疑难 三个是/否字段正常显示保存 |  |
| 5 | 类型=中医 → 准确度字段 | 辨证/治法/方药 三组准确度(字典 0–4),6 个 radio 排成两行 |  |
| 6 | 类型=中医 → 抢救方法 | 治疗类别旁出现下拉(1.1/1.2/2/3),保存到 qiangjiuff |  |
| 7 | 药物过敏=是 → 录入方式 | 出现「按过敏原/按药品目录」radio;切到药品目录时弹出确认框,远程调用 /getGuoMinYaoPinList(走 BFF 转发 ykf),搜索「头孢」能匹配到药品 |  |
| 8 | 任意类型 → 实习医师后 | 新增「研究生医师」下拉(数据源与实习医师一致),保存到 yanjiusjxysid/ym;门诊医师自动换行 |  |
| 9 | 类型=中医,临床路径启用 | 临床路径、是否实施临床路径管理、TNM、临床分期 字段全部可见,保存正常 |  |
| 10 | 任意类型 → 感染情况后 | 新增「院内感染」有/无单选;选「有」时院内感染诊断可填,保存到 yuanneigr |  |
| 11 | 配置平台 → 附加页 | 工单列出的 11 项内容在附加页可见 |  |
| 13 | TNM/临床分期联动 | 当肿瘤相关时联动加载 TNM;非肿瘤走附加项 |  |
| 14 | 化疗记录表 | 新增/编辑/删除/按历次住院引用(固化 laiyuanjingrenzyid/laiyuanjlid 引用源) |  |
| 15 | 放疗记录表 | 同 14,验证唯一索引防重(同一引用源不能重复添加) |  |
| 16 | 病案端接收 | 在 ba_jk_brfjxx_31945 视图中能查询到新增字段(监护人身份证、研究生医师、抢救方法、住院期间急症/疑难/准确度/过敏录入方式) |  |
| 17 | DFHIS 接收 | 接收数据能写入到 ba_bingrenfjxx_kz 6 字段;放化疗明细入库 ba_hualiaojl/ba_fangliaojl |  |
| 18 | 主数据初始化 | 字典类别 10437/10439 及对应 7 条代码已写入(1=原发灶、2=区域淋巴结、3=转移灶、1=CR、2=PR、3=NC、4=PD) |  |

## 备注截图列的填写规则

- **边界行** → 写「<短语>: <详细文字>」,例如「已处理:代码已对「其他」分支做手写输入兜底,自测确认下拉不会被触发,无需截图」。
- **其他行** → **留空**,不要写"无截图""无需截图"这种填充文字。

行 2 是边界行的典型写法。其他行都留空。

### 边界行写法公式

```
<短语>: <代码做了什么>, <自测怎么验>, <要不要截图>
```

- **短语**:`已处理` / `已注意` / `已加校验`,三选一,后面跟英文冒号。
- **代码做了什么**:说清用了什么兜底/校验/日志。
- **自测怎么验**:说清自测时做什么动作确认。
- **要不要截图**:大多数情况写「无需截图」;真需要取证才写截哪里。

## 表格写法小结

- **测试步骤**: 写操作,简洁。
- **预期**: 写结果,字段名 `表名.字段名` 直接出现。
- **备注截图**: 边界行用「<短语>: <详细文字>」,其他行留空。
- **链式**: 步骤里用「→」分隔前置条件与操作。

## HTML 表格版本(上传云效评论用)

如果要上传到云效评论,markdown 表格转下面的 HTML 版本(列宽:# 40px、其他各 220px、总宽 700px):

```html
<p><strong>需求一句话</strong>:病案首页信息系统升级,补全监护人/抢救/中医等字段,接入放化疗记录表并同步下游。</p>
<table style="width:700px; border-collapse: collapse; table-layout: fixed; font-size: 14px;">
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
    <tr>
      <td style="border:1px solid #ddd; padding:8px;">3</td>
      <td style="border:1px solid #ddd; padding:8px;">死亡=是</td>
      <td style="border:1px solid #ddd; padding:8px;">死亡期间后出现「死亡原因」下拉(字典 10221),与死亡期间、死亡时间、尸检标志同排成一行</td>
      <td style="border:1px solid #ddd; padding:8px;"></td>
    </tr>
    <tr>
      <td style="border:1px solid #ddd; padding:8px;">18</td>
      <td style="border:1px solid #ddd; padding:8px;">主数据初始化</td>
      <td style="border:1px solid #ddd; padding:8px;">字典类别 10437/10439 及对应 7 条代码已写入(1=原发灶、2=区域淋巴结、3=转移灶、1=CR、2=PR、3=NC、4=PD)</td>
      <td style="border:1px solid #ddd; padding:8px;"></td>
    </tr>
  </tbody>
</table>
```

完整 18 行 HTML 版本由 skill 在生成时自动展开(按 markdown 内容逐行复制 `<tr>...</tr>` 即可)。

## 上传云效评论(可选)

调 `mcp__yunxiao__create_work_item_comment`:

```
organizationId: 64cc7343a0c93ee7446892d5  # DF 组织 ID
workItemId: DFHIS-31945                      # 目标工单
content: <上面那段 HTML 字符串>
```

提交策略:
- 默认:展示预览(行数 + 前几行)再调工具,展示不是阻塞动作。
- 用户说「直接调 / 不用确认」时:跳过预览,直接调工具,返回评论链接后核对。