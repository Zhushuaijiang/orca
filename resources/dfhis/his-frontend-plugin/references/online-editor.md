# HIS 在线插件编辑器使用指南（生产实证版）

> 证据来源：`df_zhushuju.gy_chajian_file.chajiannr` 中 4 个真实在线插件原文（住院转科前 / 合理用药测试 /
> 大模型质控 / 码上放心 / 某医院首次接诊收费插件），以及 .152:8015 插件管理页截图逐字核实。
> 结论先行：**编辑区里的代码就是插件的全部本体，保存后经 `gy_chajian_file.chajiannr` 落库，运行时由平台自动执行其中的 `performAction`。**

---

## 一、编辑器在整条链路里的位置

```
插件开发 → 新增插件
  ├─ 左侧表单：名称/类型/配置/状态/适用锚点  → gy_chajian / gy_chajiansyfw
  ├─ 「点击上传」：上传 JS 文件（只能上传JS文件，不超过10个）→ gy_chajian_file
  └─ 右侧编辑区（本指南主角）：在线编写插件代码 → gy_chajian_file.chajiannr (text)
                                        ↓ 锚点触发
       ThirdPartyAnchor/index.vue → df-web-yewugymk/performAction()
       → SanFangCjServiceImpl.executeAnchorPluginAction() → 执行编辑区代码 → gy_chajianjl 审计
```

两种交付方式二选一（内容一致）：
- **方式 A（推荐）**：本地写好 → 全选复制 → 粘贴进编辑区替换默认模板 → 保存；
- **方式 B**：把 .js 文件走「点击上传」。上传后**右侧编辑区仍是权威版本**，要改代码就在编辑区改。

## 二、默认模板逐行解读（平台给的就是骨架，别另起炉灶）

```js
//his系统提供给插件的内置方法
const { logInfo, message, openDialog, dialogResolve, request, pluginUtils, getUserInfo, dialogReject } = DfApp.plugin
//插件自生配置信息
const conFig = DfApp.plugin.pluginConfig
//统一入口方法
async function performAction(inputParams) {
  try {
    return { result: {...}, errorMsg: '', status: 'success' }
  } catch (error) {
    logInfo.error('error', error)
    return { result: null, errorMsg: error, status: 'error' }
  }
}
```

| 行 | 作用 | 能不能改 |
|---|---|---|
| `const { ... } = DfApp.plugin` | 从宿主解构内置方法，**必须在文件顶层第一段** | 可按需删减成员（该插件只解构了 5 个），不可不写 |
| `const conFig = DfApp.plugin.pluginConfig` | 读左侧「插件配置」格里的 JSON（已解析对象） | 建议加 `\|\| {}` 防空 |
| `async function performAction(inputParams)` | 唯一入口，**函数声明写在顶层** | 函数名/签名/async 都不能改 |
| `return { result, errorMsg, status }` | 平台契约返回体 | status 只有 `'success'`/`'error'` 两个值 |

## 三、内置方法清单（生产实证）

| 方法 | 签名/用法 | 实证出处 |
|---|---|---|
| `logInfo` | `logInfo.info('标签', obj)` / `logInfo.error('error', error)`；同时落平台执行日志（gy_chajianjl 可查） | 全部插件 catch 分支 |
| `request` | `await request({ url:'/xxx/yyy', method:'post', data:{...} })`；**url 用相对路径走宿主代理，无跨域**；返回值已是业务数据（`res.bingQUid` 直接取，无需再 `.data` 剥壳） | 大模型质控 `/chajian/zyPatientInit`、码上放心 `/maShangFx/uploadretail` |
| `openDialog` | `await openDialog({ title:'提示', innerTEXT:'确认要继续吗？' })` 返回确认结果（该插件实测）；也支持 `{url,title,width,height}` 页面弹窗（以现场版本实测为准） | 某医院首次接诊收费插件 |
| `message` | `message({ message:'文本', type:'success|warning|error|info' })` 轻提示 | 各插件 |
| `dialogResolve` / `dialogReject` | 自管弹窗的 Promise 回执 | 默认模板解构成员 |
| `getUserInfo` | `getUserInfo()` → `{ yhbh, yxm, ksdm, ksmc, ... }` 当前登录职工 | 该插件 |
| `pluginUtils` | 宿主 UI 工具集，如 `pluginUtils.addButton({...})` 注入按钮 | 默认模板解构成员 |
| `callShellFunction` | `await callShellFunction({ msgDllName, msgDllClassName, msgFunctionName, msgParams })` 调客户端 C# DLL | 大模型质控（按需解构，默认模板没有） |
| `DfApp.plugin.getZhiGongDa()` | 当前职工档案（zhiGongGh / zhiGongId） | 大模型质控 |
| `DfApp.plugin.inputParams` | 锚点上下文的 **JSON 字符串**（仅自调胶水模式才需要解析） | 住院转科前 |

## 四、inputParams 真实结构（重要修正）

生产插件实证为 **`maoDianDm`（锚点代码）+ `recordSet`（业务数据集合）**，不是早期锚点说明文档写的 `menZhenBl` 嵌套：

```js
// 门诊发药锚点（码上放心插件原文）：
inputParams.maoDianDm                 // '14' / '100' / '104' —— 同一插件可按锚点分流
inputParams.recordSet.mzChuFangList[0].chuFangId
inputParams.faYaoBz                   // '发药' 等锚点特有字段
inputParams.shenQingDId

// 门诊接诊锚点（该插件原文）：
const { maoDianDm, recordSet } = inputParams
recordSet.bingRenXx.jiuZhenZt         // 就诊状态
recordSet.bingRenXx.nianLing          // 年龄

// 门诊处方（合理用药测试插件原文）：
inputParams.recordSet.mzChuFangList   // → 每方 .dtoMzYiZhuKlList[] 医嘱明细（heLiYyJsJb 等字段）
```

**同一插件绑多个锚点时用 `maoDianDm` 分流**；字段名以锚点「调试」按钮干跑打印的真实入参为准。

## 五、返回值与回写

```js
return {
  result: { writeBackShouQuZhenLiaoFei: true, writeBackYouHuiLbDm: '5849' },
  //        ↑ writeBack 前缀字段会回写宿主页面（该插件实证：收费标志、优惠类别）
  errorMsg: '',            // status:'error' 时平台把这段展示给医生
  status: 'success'        // 'error' + 插件配置 interruptType:"0" → 真正中断业务
}
```

- `result` 可为空对象 `{}`；`result.writeBackXxx` 是向宿主回写数据的通道；
- `interruptType`：`0`=中断不可继续（校验/质控类用），`1`=中断可继续（只提示）；
- 生产里也有把 catch 写成 `status:'success'` 实现故障放行的（码上放心），等效于 failOpen，但建议用显式 `failOpen` 配置表达，别吃掉真实错误。

## 六、要不要写「执行胶水」？——不要

默认模板**没有**末尾 IIFE；生产 4 个在用插件 3 个都没有。个别老插件（住院转科前）带了：

```js
(function () {
  const inputParams = JSON.parse(DfApp.plugin.inputParams)
  DfApp.plugin.performAction(performAction(inputParams))
})()
```

两套机制并用会**双跑**（平台自动调一次 + 胶水调一次）。新插件一律不写，只保留顶层 `performAction` 声明。

## 七、调试三板斧

1. **锚点行「调试」按钮**（插件状态=测试中时可用）：不进真实业务单据干跑，代码里已有
   `log('info', '锚点入参', inputParams)` → 打印真实结构，照着修 buildPayload/取值路径；
2. **console**：`console.error/info` 直接进浏览器 F12 控制台（生产插件大量使用）；
3. **执行记录**：`gy_chajianjl` 表/插件管理界面的执行日志，看每次触发的 status/errorMsg/logInfo 输出。

## 八、编辑器高频坑（按翻车概率排序）

| # | 坑 | 后果 | 规避 |
|---|---|---|---|
| 1 | 语法错误（少个括号/逗号） | 整个插件不执行，锚点静默无反应 | 贴入前本地 `node --check xxx.js` |
| 2 | 忘记解构内置方法就使用 `request` | ReferenceError，插件报错 | 保留第一行解构；用前 `typeof` 探测更稳 |
| 3 | 把 `errorMsg` 拼成 `returnMsg` | 平台读不到错误文案 | 用 `errorMsg`（合理用药测试插件是历史反例） |
| 4 | 顶层写 `import`/`export`/ES Module 语法 | 解析失败 | 编辑器只认普通 script，全用 `const/function` |
| 5 | 同步慢代码/死循环 | 卡住业务操作（timeout 配置只管异步） | 一切远程调用 `await request(...)` |
| 6 | 双份胶水 + 自动调用 | 逻辑跑两遍（重复上送/弹两次窗） | 不写胶水 |
| 7 | 在 `performAction` 外做依赖 `inputParams` 的初始化 | 拿不到入参 | 逻辑全部放进 performAction |
| 8 | 中文引号/全角空格从文档复制带入 | 语法错误 | 用编辑器纯文本粘贴 |

## 九、从生成到上线的完整操作序（对照左侧表单）

1. 新增插件 → 名称/类型（前端插件）；
2. 右侧编辑区粘贴 main.js（或点击上传 js 文件）；
3. 插件配置格粘入生成器给的完整 JSON（`timeout`/`interruptType`/业务配置，运行时经 `conFig` 读入）；
4. 适用锚点选择：下拉选锚点 + 勾「启用」，行内「−/+」增删、「⚙调试」干跑；
5. 插件状态：**测试中** → 调试通过 → **启用**；回滚 = 改回**停用**。
