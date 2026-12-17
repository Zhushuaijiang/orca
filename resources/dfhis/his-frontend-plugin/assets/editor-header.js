//his系统提供给插件的内置方法（生产实证，取自 df_zhushuju.gy_chajian_file 在线插件原文）
//  logInfo          日志：logInfo.info('xx') / logInfo.error('xx', err)，同时落平台执行日志（gy_chajianjl 可查）
//  message          轻提示：message({ message:'文本', type:'success|warning|error|info' })
//  openDialog       弹窗：await openDialog({ title:'提示', innerTEXT:'确认要继续吗？' }) 返回确认结果；
//                   也支持 { url, title, width, height } 内嵌页面弹窗（以现场版本实测为准）
//  dialogResolve /
//  dialogReject     自管弹窗回执：插件自行控制弹窗 Promise 的成功/失败
//  request          同源代理请求：await request({ url:'/xxx/yyy', method:'post', data:{...} })
//                   url 用相对路径走宿主代理（无跨域问题），返回值已是业务数据（生产实证，如 res.bingQUid 直取）
//  pluginUtils      宿主 UI 工具集：pluginUtils.addButton({...}) 等
//  getUserInfo      当前登录职工：getUserInfo() → { yhbh, yxm, ksdm, ksmc, ... }
//  另有 callShellFunction（调客户端 DLL，见「大模型质控」插件）、DfApp.plugin.getZhiGongDa() 按需解构
const { logInfo, message, openDialog, dialogResolve, request, pluginUtils, getUserInfo, dialogReject } = DfApp.plugin
//插件自带配置信息 = 平台左侧「插件配置」格里的 JSON（timeout / interruptType / 业务配置都从这读）
const conFig = DfApp.plugin.pluginConfig || {}

/* ============ 入参归一化（生成器注入，通常无需改动） ============ */
// 把 inputParams.recordSet.* 提升到顶层，兼容两种真实形态：
//   新形态（生产实证）：{ maoDianDm:'2', recordSet:{ bingRenXx:{}, mzChuFangList:[], zhenDuanList:[] } }
//   旧形态（gy_maodian 锚点文档）：{ anchor:'2', menZhenBl:{ bingrenXx:{}, chuFangList:[] } }
function withRecordSet(ctx) {
  const src = ctx || {}
  const rs = (src.recordSet && typeof src.recordSet === 'object') ? src.recordSet : {}
  const out = Object.assign({}, rs, src)
  if (rs.mzChuFangList && !out.chuFangList) out.chuFangList = rs.mzChuFangList
  if (rs.zyChuFangList && !out.chuFangList) out.chuFangList = rs.zyChuFangList
  if (rs.bingRenXx && !out.bingrenXx) out.bingrenXx = rs.bingRenXx
  /* 常用就诊/病人 ID 提升到顶层（真实入参里常在 recordSet.bingRenXx 内层） */
  const brxx = rs.bingRenXx || {}
  if (!out.jiuZhenId && brxx.jiuZhenId) out.jiuZhenId = brxx.jiuZhenId
  if (!out.bingRenId && brxx.bingRenId) out.bingRenId = brxx.bingRenId
  if (!out.bingRenZyId && brxx.bingRenZyId) out.bingRenZyId = brxx.bingRenZyId
  if (!out.jiuZhenId && brxx.jiuZhenid) out.jiuZhenId = brxx.jiuZhenid
  out.recordSet = rs
  return out
}
