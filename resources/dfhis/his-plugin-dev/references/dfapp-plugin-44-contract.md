# `DfApp.plugin` 44 项成员实码契约与降级写法

> **实码基线**：逐项核对 `df-web-yewugymk` `loadScript.vue`（第 73–80、277–319、1130–1132 行）、`ThirdPartyAnchor/index.vue`（第 501、580–585 行）、`thirdPartyService.js`、`pluginTimeout.js` 及 `utils/common.js`。共 **44 个成员**（3 基础 + 1 `pluginConfig` + 40 扩展）。

## 一、核心运行陷阱（必读）

1. **`pluginConfig` 不是解析后的自定义 JSON**：
   - 宿主把整条 `DTO_GY_ChaJian` 赋给 `DfApp.plugin.pluginConfig`，用户在简搭页填写的 JSON 位于字符串字段 `DfApp.plugin.pluginConfig.chaJianPz` 中。
   - **错误写法**：`const api = DfApp.plugin.pluginConfig.apiPath`（运行期为 `undefined`）。
   - **正确写法**：
     ```js
     function parseBizConfig(rawConfig) {
       if (!rawConfig || typeof rawConfig !== 'object') return {};
       if (typeof rawConfig.chaJianPz === 'string' && rawConfig.chaJianPz.trim()) {
         try { return JSON.parse(rawConfig.chaJianPz); } catch (e) { return {}; }
       }
       return rawConfig;
     }
     ```
2. **禁止末尾自执行 IIFE**：宿主通过 `conCatjs` 自动在运行稿（`wenJianId2`）末尾追加 `(function () { const inputParams = JSON.parse(DfApp.plugin.inputParams); DfApp.plugin.performAction(performAction(inputParams)); })()`；源码只需定义顶层 `async function performAction(inputParams)`，自带 IIFE 会造成双跑。
3. **返回契约与超时语义**：
   - 返回对象固定 `{ result, errorMsg, status }`（`status` 为 `'success'` 或 `'error'`，严禁把 `errorMsg` 拼错为 `returnMsg`）。
   - 超时默认 `60000ms`（`chaJianPz.timeout` 覆盖），**超时一律不阻断宿主业务**；非超时 `status='error'` 时，`interruptType='0'` 中断业务，`'1'` 仅提示放行。
4. **`fuJiaWj` 附加脚本挂载位置**：附加脚本先加载到主应用窗口，iframe 内的主脚本通过 `parent.<GlobalName>` 访问。
5. **测试态（`qiYongBz=2`）可见范围**：`sessionStorage.devDebug === 'test' || userInfo.yongHuId === 'DBA'` 均可见，普通非 `DBA` 账号不可见。

## 二、44 项成员清单与降级写法

### 1. 基础与配置（4 项）

| # | 成员名 | 类型 / 签名 | 说明与降级建议 |
|---|---|---|---|
| 1 | `inputParams` | `string` (JSON) | 宿主经 `safeStringify` 序列化；入口 `performAction(inputParams)` 已自动解析为对象。 |
| 2 | `performAction` | `(resOrPromise) => void` | 宿主回调桥，仅由 `conCatjs` 尾段调用，源码禁止直接调。 |
| 3 | `destroy` | `() => void` | 宿主内部清理方法，插件无需调用。 |
| 4 | `pluginConfig` | `DTO_GY_ChaJian` | 含 `chaJianPz` JSON 字符串，务必用 `parseBizConfig()` 解析。 |

### 2. 网络与数据接口（7 项）

| # | 成员名 | 签名 | 说明与降级建议 |
|---|---|---|---|
| 5 | `request` | `(config) => Promise<any>` | `baseURL='/api/df-oapi'`，自动注入 `Authorization/YuanQuId/YingYongId/XiTongId/DangQianYhId/DangQianYhMc`，按 `returnCode===1` 解包 `returnData`（传 `noFormat:true` 取原始响应）。调用前 `typeof pluginApi.request === 'function'`。 |
| 6 | `axios` | `(config) => Promise<AxiosResponse>` | 原生 axios，返回 `{ status, data, headers }`，不做 `returnCode` 解包。 |
| 7 | `getCanShuList` | `(canShuIdList: string[]) => Promise<Map>` | 批量读系统参数，返回 `Map<canShuId, canShuZhi>`；`typeof` 探测并 `try/catch` 回落默认值。 |
| 8 | `getDongTaiCxList` | `(list) => Promise<any>` | 调用动态查询服务。 |
| 9 | `getJiChuZdOptions` | `(daiMaLbs: string[]) => Promise<object>` | 批量获取基础字典项。 |
| 10 | `AESCode` | `(data, type='encode'\|'decode', params?) => Promise<any>` | 走 `jd-api` 服务端 AES 加解密；离线或失败时降级用 `CryptoJS.AES`。 |
| 11 | `html2pdfByWjId` | `(wenJianId) => Promise<any>` | 按文件 ID 转 PDF（依赖 `df-office`）。 |

### 3. 上下文与导航（9 项）

| # | 成员名 | 签名 | 说明与降级建议 |
|---|---|---|---|
| 12 | `getUserInfo` | `() => object` | 读 `sessionStorage.userInfo`（含 `yongHuId`/`zhiGongXm`）；注意 `try/catch` 兜底 `{}`。 |
| 13 | `getZhiGongDa` | `() => object` | 读 Vuex `zhiGongDA`；缺省回退 `getUserInfo()`。 |
| 14 | `getYingYongInfo` | `() => object` | 读 `currentYingYongXx`（`yuanQuId`/`yingYongId`/`xiTongId`）。 |
| 15 | `getCurrentKeShi` | `() => object` | 读当前科室对象。 |
| 16 | `getActiveCaiDan` | `() => object` | 读当前激活菜单对象。 |
| 17 | `getConfig` | `(key) => any` | 读主应用 Vuex `config[key]`。 |
| 18 | `addTab` | `(route) => void` | 触发 `globalEvent.emit('createTab', route)` 新开页签。 |
| 19 | `openNewUrl` | `(urlString) => void` | 壳内新开客户端进程，浏览器降级 `window.open`。 |
| 20 | `globalEvent` | `(name, config) => void` | 向主应用事件总线发事件。 |

### 4. 宿主 UI、弹窗与打印（11 项）

| # | 成员名 | 签名 | 说明与降级建议 |
|---|---|---|---|
| 21 | `logInfo` | `{ log, info, warn, error, debug, time, timeEnd }` | 壳内走 Launcher 日志，浏览器走 console；降级 `console`。 |
| 22 | `message` | `({ message, type, duration?, showClose? }) => void` | 轻提示；降级 `logInfo.info`。 |
| 23 | `openDialog` | `({ title, innerTEXT, ... }) => Promise<any>` | **正文属性必须是大写 `innerTEXT`**；不可用时降级 `message`。 |
| 24 | `dialogResolve` | `(val) => void` | 关闭弹窗并 resolve。 |
| 25 | `dialogReject` | `(err) => void` | 关闭弹窗并 reject。 |
| 26 | `confirmMessage` | `(message, title?, config?) => Promise<any>` | 确认弹窗，用户点取消会 reject，务必 `try/catch`。 |
| 27 | `openCustomFormDialog` | `(config) => Promise<any>` | 打开自定义表单弹窗。 |
| 28 | `openRecogDialog` | `(config) => Promise<any>` | 打开检验检查互认弹窗。 |
| 29 | `openUniversalLabRecognitionDialog` | `(config) => Promise<any>` | 打开通用检验检查互认弹窗。 |
| 30 | `openAiChatDialog` | `(config) => Promise<void>` | 打开 AI 对话弹窗（需 `dialogBind.showDialog=true`）。 |
| 31 | `executeAiWorkflow` | `(config) => Promise<any>` | 静默执行 AI 工作流（需 `dialogBind.showDialog=true`）。 |

### 5. 打印、壳能力、工具与加解密（13 项）

| # | 成员名 | 签名 | 说明与降级建议 |
|---|---|---|---|
| 32 | `print` | `(data, type='print'\|'daYinDz'\|'PDFBase64') => Promise<any>` | 调用统一打印，其他 `type` 会 reject。 |
| 33 | `callShellFunction` | `({ msgDllName, msgDllClassName, msgFunctionName, msgParams }) => Promise<any>` | 仅专用客户端壳可用，普通浏览器会 reject，必须 `typeof` + `try/catch` 降级。 |
| 34 | `getLocalComputerInfo` | `() => object` | 仅专用壳有值，浏览器返回 `{}`。 |
| 35 | `lodash` | `object` | 常用对象/集合工具函数。 |
| 36 | `pluginUtils` | `{ getUuid(), filterFormatDate(date, format) }` | UUID 与时间格式化。 |
| 37 | `jsonToXml` | `(jsonObj, rootName?) => string` | JSON 转 XML。 |
| 38 | `xmlToJson` | `(xml) => object` | XML 转 JSON。 |
| 39 | `parseXMLExamAndLab` | `(xmlString) => { exammaster, exam_subitem, labmaster, lab_subitem }` | 检验检查标准 XML 解析。 |
| 40 | `md5Encryption` | `(data) => string` | 计算字符串 MD5。 |
| 41 | `TripledesCode` | `(data, key?, iv?, mode?, pad?, format?) => string` | 3DES 加密输出 Base64。 |
| 42 | `CryptoJS` | `object` | `crypto-js` 实例。 |
| 43 | `JSEncrypt` | `class JSEncrypt` | RSA 加解密构造器。 |
| 44 | `computeFileMD5` | `(blob, onProgress?) => Promise<string>` | 流式计算文件 MD5。 |
