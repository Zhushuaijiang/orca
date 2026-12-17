# DFHIS 平台开发经验

从实际需求中积累的 DFHIS 平台架构知识，供后续需求复用。

## 锚点插件系统

DFHIS 前端通过锚点（maoDian）机制在业务页面注入自定义插件，无需修改核心前端代码。

### 核心概念

- **锚点（maoDian）**：在 `df-web-yewugymk` 的 `maoDianEnum.js` 中注册，每个锚点有数字编码（如 `38` = 健康档案调阅）
- **插件 JS**：在 iframe 沙箱中运行，通过 `DfApp.plugin.*` SDK 与宿主 HIS 交互
- **插件配置（chaJianPz）**：JSON 格式，存储在 `df-web-zhushujugl` 插件管理中，运行时通过 `DfApp.plugin.pluginConfig` 读取。**注意（DFHIS-32927 2026-10-30 运行态实测）**：部署版宿主在门禁锚点链路根本不向插件注入配置（`pluginConfig`/`chaJianPz` 均取不到），插件实际只能读内置默认值；按环境调阈值需宿主先支持注入，插件设计不要依赖宿主传配置
- **触发方式**：右侧菜单按钮、页面按钮等，由插件配置决定

### 插件 SDK（DfApp.plugin）

```javascript
const { logInfo, message, request, pluginUtils, getUserInfo, openNewUrl, getCurrentKeShi } = DfApp.plugin
const config = DfApp.plugin.pluginConfig  // chaJianPz JSON

// 统一入口
async function performAction(inputParams) {
    // inputParams: 患者上下文（ehealth_card_id, id_no, shenFenZheng, jiuZhenLsh, bingRenId...）
    // config: 插件配置（自定义 key）
    // request(): 走 OAPI 网关，自动代理到后端
    // openNewUrl(url): 在新窗口打开
    // message({ message, type }): 弹出提示
}
```

### 插件配置 JSON 示例

```json
{
  "timeout": "30000",
  "interruptType": "0",
  "app_id": "xxx",
  "app_secret": "xxx",
  "api_url": "http://10.x.x.x/httpapi/services.ashx"
}
```

### 插件注册流程（df-web-zhushujugl 管理 UI）

1. `http://192.168.1.151:8015/apps/19/waiBuZiDianGl/chaJianGl`
2. 新建插件 → 上传 JS 文件 → 配置 chaJianPz JSON
3. 绑定锚点（maoDianDm）→ 配置适用范围（院区）→ 绑定菜单按钮

> **管理页更新插件的陷阱（DFHIS-32927 实测 2026-10-30）**：配置 textarea 编辑会持久化，但**代码编辑器里改 JS 不会生效**（保存成功是假象）——代码必须以插件包 zip（含 `config.json` + `fileValue.js`）经上传通道整体替换；上传不覆盖原记录，而是生成一条**同名「停用」新插件**，需把新记录修正为正式配置并启用、停用旧记录（残留同名卡片待 DBA 清理）。判定代码是否真的被替换：用「导出插件」取回线上包**逐字节比对**；读编辑器 DOM 判定无效（编辑器只渲染可视行）。多张同名卡片时逐张导出比对识别启用对象。

### 常用锚点

| 编码 | 含义 | 来源 |
|------|------|------|
| 38 | 健康档案调阅 | maoDianEnum.js:81 |
| 2 | 门诊保存/完成接诊前（可阻断门禁） | `StepOfValidateMzBl` 调用链内 |
| 17 | 住院医嘱保存前（可阻断门禁） | df-web-zhuyuanysz `bingRenTabs/yiZhuKaiLi/index.vue`（RC_2.16.1_250514 基线约 :5699） |
| 109 | 住院医嘱处理保存前（可阻断门禁） | maoDianEnum |
| 222 | 住院草药开立确认前（可阻断门禁，2026-10 DFHIS-32927 新增） | maoDianEnum |

> 新增锚点需改 `df-web-yewugymk`，复用已有锚点则不需要改前端代码。基线 RC_2.16.1_250514 截至 2026-10 枚举最大 221（222 为本地新增待合入）。

### 门禁型（可阻断保存）锚点

除右侧菜单/页面按钮触发外，还有一类**门禁锚点**：业务代码在保存链路里调 `$yewugymk.executeAnchorPluginAction({maoDianDm, xiTongId, recordSet…})`，返回 `!res.isSuccess` 时中断保存（reject/return），`returnMsg` 走 toast；锚点 2 还支持写回处方数据。埋点位置见上表；锚点 2 的 payload 已含完整处方（含草药）、诊断列表、病人信息，门诊保存与完成接诊两条路都会走。来源 DFHIS-32927。

- **实例位置**：`$yewugymk` 是 df-web-main 挂在 `window.top` 的 `#yewugymk-app` 元素 Vue 实例，子应用从 `window.top` 取。E2E/独立起服验证时可从 `window.top` 替换其 `executeAnchorPluginAction` 注入可控桩（完整配方见 dfhis-e2e-reuse `scripts/DFHIS-32927/e2e/ui-verify-32927.cjs`）。
- **医保身份口径**：锚点入参的 `youHuiLb*`（优惠类别）字段在 `StepOfExecuteAnchorPluginAction` 的入参解构中被剔除，插件取医保身份应用 `feiYongXzId`（门诊=recordSet.bingRenXx.feiYongXzId，住院=recordSet.zyBingRenXx.feiYongXzId）。权威库字段 `zj_jiuzhenxx.feiyongxzid`（挂号时定）；费用性质字典自费=01/02（feiyonglb=01），医保=职工/居民等。
- **疾病扩展属性**：`gy_jibing.jibingkzsx` 对应字典 DAIMALB=10211「疾病扩展属性」，按位取义，第 7 位=恶性肿瘤（判定病种走诊断列表的 jibingkzsx 拼接）。
- **草药处方统计字段**（插件/测试按字段算限额）：门诊 `cmpCaoYaoCf.vue` 与住院草药弹窗统计行通用 `chuFangTs`=贴数、`numYaoPin`=味数、`oneJinE`=单帖金额（=sumJinE/chuFangTs 四舍五入）、`totalLineData.sumJinE`=合计金额、`ziFeiBz`=自费标志。
- **重开教训（指针）**：门禁插件的**提示责任划分**（宿主失败默认弹技术提示，`showError:0` 抑制；埋点不自弹，插件唯一提示，防双提示）与**锚点17 整方校验口径**（`save()` 只提交 `this.changes` 变更行，payload 另带 `totalYiZhuList` 全量清单，整方计数须合并并剔除已删/停止/撤销、味数只计明细行）详见 `dfhis-reopen-lessons` `docs/business-lessons.md`（DFHIS-32927 重开）。

> **分工边界（2026-11-01 技能库整理）**：本节聚焦**插件侧**——DfApp.plugin SDK、插件配置、插件包上传/同名停用替换陷阱与门禁锚点 payload 口径。**宿主侧机制**（新增锚点三件套登记、executeAnchorPluginAction 超时兜底、多院区使用范围判定、先查重再登记、各仓 maoDianLxEnum 取码差异）以 `dfhis-maodian-anchor-plugin` 技能为权威正本；两处重叠的机制描述以该技能为准。

## OAPI MagicAPI 动态脚本

详见 `references/company-environment/本地152开发环境.md` 中的 OAPI 章节。

### 适用场景

- 需要新增 HTTP API 端点但不想改 Java 后端
- 外部接口对接（加解密、签名、HTTP 转发）
- 前端插件通过 `request()` 调用 OAPI 端点

### 前端 → OAPI → 外部接口 链路

```
HIS 前端插件 (iframe 沙箱)
  ↓ DfApp.plugin.request()  form-encoded
OAPI 网关 /api/df-oapi/{groupPath}/{scriptPath}
  ↓ MagicScript 执行
df.post() → 外部接口
  ↓ 返回结果
前端插件处理响应
```

## qiankun 微前端架构

DFHIS 前端采用 qiankun 微前端：

- **主门户**：`df-web-main`（端口 9000），负责子应用加载和公共布局
- **业务子应用**：`df-web-zhushujugl`（8033）、`df-web-yewugymk`、`df-web-bingangl` 等
- **通用模块**：`df-web-bui`（8034），主门户 bootstrap 依赖
- **开发模式**：`src/config/apps/apps.dev.js` 从 localhost 加载子应用
- **三个 dev server 缺一不可**：主门户 + 目标子应用 + df-web-bui

### UI 页面归属确认

DFHIS 前端经常在多个工作站/模块间复用页面。确认页面归属的步骤：

1. 检查路由 → 菜单配置 → iframe/micro-frontend 注册
2. 检查 remote component imports
3. 检查 shared package aliases
4. 截图验证页面实际名称

**不要假设任务页仓库就是页面所有者**。

新前端子应用框架选型（Vue2 vs Vue3）与 df-ui/df-bui 的 Vue 2 API 深度绑定证据、宿主耦合约定（共享 window.Vue、全局 BUI、`__vue__.$router.onReady()` 就绪判断）见 `dfhis-vte-system` 技能——"qiankun 共存可行" ≠ "组件库可复用"。

## 国密算法对接经验

### SM4 加密

- DF 工具类：`SM4Util.encryptEcb(plaintext, key)`
- 密钥处理：key 取 UTF-8 字节（`key.getBytes(StandardCharsets.UTF_8)`），**不做 hex 解码**
- 外部文档常说"app_secret 转 hex 取前 32 字符"作为 key 字符串——这与 SM4Util 行为一致
- 填充：SM4/ECB/PKCS5Padding（BouncyCastle 中 PKCS5 和 PKCS7 等价）

### SM3 签名

- DF 工具类：`SM3Util.hash(bytes)` 返回 `byte[]`，需自行 `Hex.toHexString().toUpperCase()`
- **SM3SignUtil.sign() 不可用于外部标准对接**：
  - 无 `&` 分隔符（直接拼接 `key=valuekey=value`）
  - 使用 `&sign_key=` 后缀（外部标准通常用 `&app_secret=`）
  - 返回小写 hex（外部标准通常要求大写）
- 正确做法：在 MagicScript 中手动实现签名逻辑

### 外部接口签名通用模板

```
1. 参数按 key ASCII 升序排列（TreeMap）
2. 拼接 key=value，用 & 分隔
3. 末尾追加 &app_secret=密钥
4. SM3 哈希 → 转大写十六进制
```

## 云效工作项 ID 体系

云效 API 中存在两套 ID，不可混用：

| ID 类型 | 用途 | 获取方式 | 示例 |
|---------|------|---------|------|
| memberId | 组织成员管理 | `search_organization_members` | `64d328d9...` |
| userId | 工作项指派 | 工作项详情的 `assignedTo` 字段 | `5fbb502f...` |

**工作项负责人流转用 userId，不是 memberId**。

常用联系人 userId 见 `yunxiao-requirement-archiver/contacts.md`。
