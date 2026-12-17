# HIS 锚点插件平台契约（通用版，实测核实）

> 证据：HIS 知识卡 INP-204/205 + `df_zhushuju.gy_maodian` 实查 144 锚点 + 插件管理页（`http://<HIS_WEB_HOST>:8015/apps/19/waiBuZiDianGj/chaoJianGj`）截图逐字核对。生成任何插件前后都用本契约校验。

## 1. 页面与表单（新增插件）

左侧菜单：插件管理 / 锚点管理 / 插件开发 / 帮助文档。页面按钮：**导出插件 / 导入插件 / 保存**。

| 表单字段 | 规则（提示原文归纳） |
|---|---|
| *插件名称 | 显示名称，不可重复 |
| *插件版本 | **不可编辑，从插件包中导入** |
| *插件类型 | 前端插件=JS 开发的文件；后端插件=oapi 地址 |
| 内置标志 | 公司本地开发的前端插件 |
| 插件配置 | 必填 JSON：`{"timeout":"20000","interruptType":"0"}`；timeout=调用插件超时（毫秒）；interruptType：0=中断不可继续，1=中断可继续调用 |
| 插件说明 | 功能描述 |
| *插件状态 | 启用 / 停用 / 调试中；调试中=正在调试；停用=业务中不能被使用 |
| 适用锚点选择 | 插件可在多个锚点上适用；每行有 启用 勾选 / ＋ / 调试 按钮 |
| 点击上传 | **只能上传 JS 文件，不超过 10 个** |

右侧编辑区提示：「可以在以下编辑区域内编辑前端插件逻辑代码」→ 插件逻辑以编辑区代码为准，上传的 JS 会进入编辑区维护。

## 2. 代码契约

平台默认模板（第 1-26 行，逐字）：

```js
//#his系统提供给插件的内置方法
const { logInfo, message, openDialog, dialogResolve, request, pluginUtils, getUserInfo, ... } = ...
//#插件自定义配置
const conFig = DfApp.plugin.pluginConfig
//#系统入口函数
async function performAction(inputParams) {
    //#统一入参进行逻辑处理并返回
    //  todo 拿到入参，调用接口+整合数据
    try {
        return {
            result: {},      //返回数据或传递给下一个调用的插件的数据
            errorMsg: '',
            status: 'success'
        }
    } catch (error) {
        logInfo.error('error', error)
        return { result: null, errorMsg: error, status: 'error' }
    }
}
```

要点：
- 入口必须 `async function performAction(inputParams)`，必须返回 `{ result, errorMsg, status }`
- `status:'error'` + 插件配置 `interruptType:"0"` → 平台**真正中断**业务；`"1"` → 只提示不阻断
- 内置方法由运行时注入：`logInfo / message / openDialog / dialogResolve / request / pluginUtils / getUserInfo`（列表在模板中被截断，可能还有更多，联调时 `console.log(Object.keys)` 确认）
- `request` 走宿主代理，**无跨域问题**；`openDialog` 开弹窗；`logInfo` 入审计链路
- 插件代码必须对内置方法做 `typeof` 探测 + 降级（缺了不崩）

## 3. 数据表（后端链路）

`gy_chajian`(注册/激活 isactivate) · `gy_chajian_file`(文件) · `gy_maodian`(锚点主数据 qiyongbz) · `gy_maodiancjdz`(绑定 shifouAz) · `gy_chajiansyfw`(科室范围) · `gy_chajianjl`(执行审计) · `gy_chajian_backup`(备份)

链路：ThirdPartyAnchor/index.vue → `df-web-yewugymk/performAction()` → `SanFangCjServiceImpl.executeAnchorPluginAction()`。

## 4. 锚点入参通用结构（gy_maodian.maodianms 原文归纳）

```jsonc
// 门诊类（完成就诊前/发药前/预结算前…）
{ "anchor":"锚点ID", "xiTongId":"10", "bingRenId":"病人ID", "jiuZhenId":"就诊ID",
  "menZhenBl": { "bingrenXx":{}, "bingRenGms":[], "zhenDuanList":[], "tiZhenXx":{},
                 "chuFangList":[{"yiZhu":[]}], "jianChaSqdList":[], "jianYanSqdList":[], "shouShuXXList":[] } }
// 住院类（医嘱/诊断/病案首页…）
{ "anchor":"...", "xiTongId":"10", "bingRenId":"...", "bingRenZyId":"住院ID", "zhenDuanId":"", "jiBingId":"", "icdBm":"", "bingAnSyInfo":{} }
// 链接类（检查/检验报告链接打开）  { "anchor":"", "xiTongId":"", "url":"当前链接地址" }
// 登录类（用户登录时）            { "anchor":"65", "xiTongId":"", user档案 }
```

平台约定出参：`{ result:{}, returnMsg:'', status:'success'|'error' }`。

⚠️ 任何插件的取值路径都要先用锚点行「调试」按钮打印真实 inputParams 核对后再定稿。

## 5. 状态机与回滚

测试中（调试）→ 启用 →（出问题）停用。**回滚 = 状态改停用**，业务立即恢复原状，无需回滚代码。执行记录查 `gy_chajianjl`。

---

## 修订（2026-10-30，生产实证，覆盖前文相关旧结论）

以下结论取自 `df_zhushuju.gy_chajian_file.chajiannr` 中 4 个真实在线插件原文，**优先级高于本文件前文的旧描述**：

1. **入参真实结构**：`{ maoDianDm: '<锚点代码>', recordSet: { bingRenXx:{}, mzChuFangList:[{chuFangId, dtoMzYiZhuKlList:[]}], zhenDuanList:[], ... , 锚点特有字段 } }`。
   旧文档形态 `menZhenBl:{...}` 仅见于 gy_maodian.maodianms 说明文字，生产插件未使用；`anchor` 字段在生产中叫 **`maoDianDm`**。
2. **内置方法来自 `DfApp.plugin`**：logInfo / message / openDialog / dialogResolve / dialogReject / request / pluginUtils / getUserInfo；按需另有 `callShellFunction`（调客户端 DLL）与 `DfApp.plugin.getZhiGongDa()`。
3. **平台自动调用顶层 `performAction(inputParams)`**，inputParams 为已解析对象；无需（也不应再写）末尾 IIFE 胶水，两套并用会双跑。
4. **`request` 用相对路径走宿主代理**（`/chajian/zyPatientInit`、`/maShangFx/uploadretail` 实证），无跨域问题，返回值已是业务数据。
5. **`result.writeBackXxx` 回写宿主**（`writeBackShouQuZhenLiaoFei`、`writeBackDtoMzXiChengCf` 实证）。
6. **`openDialog({title, innerTEXT})`** 返回确认结果（`innerTEXT` 大写 TEXT）。
7. 插件配置实证值：`{"timeout":"20000","interruptType":"0"}`（3 个生产插件一致）；业务配置也可放同一 JSON，经 `conFig = DfApp.plugin.pluginConfig` 读入。
