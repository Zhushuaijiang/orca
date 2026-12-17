/* DFHIS-33363 152 运行期取证：已发药执行记录 -> 申请退药 -> 删除退药单（并发/顺序）
 * 只调用真实网关入口，不改共享参数；状态由只读 SQL 另查。
 * 用法: node flow-152.cjs probe|return|cancel|state ...
 */
const fs = require('fs')
const path = require('path')

const BASE = (process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015') + '/api'
const sess = JSON.parse(fs.readFileSync(path.join(__dirname, 'token.json'), 'utf8'))
const YINGYONG_ID = process.env.DFHIS_YINGYONG_ID || '100101'
const YINGYONG_MC = process.env.DFHIS_YINGYONG_MC || '病区医生站'

function headers () {
  return {
    Authorization: sess.token,
    YuanQuId: '1',
    YingYongId: YINGYONG_ID,
    YingYongMc: encodeURIComponent(YINGYONG_MC),
    'Content-Type': 'application/json'
  }
}

async function call (url, body, label) {
  const started = Date.now()
  const res = await fetch(BASE + url, { method: 'POST', headers: headers(), body: JSON.stringify(body === undefined ? null : body) })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch (e) { /* keep raw */ }
  const elapsed = Date.now() - started
  return { label, status: res.status, elapsedMs: elapsed, body: json === null ? text.slice(0, 400) : json }
}

function compact (zx) {
  if (!zx) return null
  return {
    yizhuzxid: zx.yiZhuZxId, yizhuid: zx.yiZhuId, bingrenzyid: zx.bingRenZyId,
    yiciyl: zx.yiCiYl, ketuisl: zx.keTuiSl, dangQianZt: zx.dangQianZt, zhixingbz: zx.zhiXingBz,
    lingyaodh: zx.lingYaoDh, yuanlingydh: zx.yuanLingYdH, yuanYiZzXiD: zx.yuanYiZzXiD,
    zhixingfl: zx.zhiXingFl, lingyaofsid: zx.lingYaoFsId, quzhengfs: zx.quZhengFs, quzhenglx: zx.quZhengLx,
    yaofangyyid: zx.yaoFangYyId, yuanyaofy: zx.yuanYaoFyYId, yizhufl: zx.yiZhuFl, zuhao: zx.zuHao,
    jifeifs: zx.jiFeiFs, baozhuangliang: zx.baoZhuangLiang, zuixiaodwyl: zx.zuiXiaoDwYl,
    zuixiaodwktsl: zx.zuiXiaoDwKtSl, yuzhixingsj: zx.yuZhiXingSj, jingmaipzbz: zx.jingMaiPzBz,
    shenqingdmxid: zx.shenQingDMxId, shenqingdanid: zx.shenQingDanId, chuangjiansj: zx.chuangJianSj
  }
}

async function main () {
  const cmd = process.argv[2]
  if (cmd === 'probe') {
    const r = await call('/lc-zhuyuan/yiZhuZx/getListByIdList', [process.argv[3]], 'probe')
    console.log(JSON.stringify({ status: r.status, elapsedMs: r.elapsedMs, rows: (r.body.returnData || []).map(compact) }, null, 1))
    return
  }
  if (cmd === 'return') {
    const zxId = process.argv[3]
    const qty = process.argv[4]
    const probe = await call('/lc-zhuyuan/yiZhuZx/getListByIdList', [zxId], 'probe')
    const zx = (probe.body.returnData || [])[0]
    if (!zx) throw new Error('执行记录不存在: ' + zxId)
    console.log('before:', JSON.stringify(compact(zx)))
    const row = { ...zx }
    row.yiCiYl = -Math.abs(Number(qty))
    row.yuanYiZzXiD = row.yiZhuZxId
    row.keTuiSl = 0
    row.zuiXiaoDwKtSl = 0
    if (String(row.zhiXingFl || '').substring(3, 4) === '1') row.yuanYaoFyYId = row.yaoFangYyId
    row.yuanLingYdH = row.lingYaoDh
    const r = await call('/winbff-linchuangzy/yiZhuZx/saveYaoPinTy', [row], 'saveYaoPinTy')
    console.log('save:', JSON.stringify({ status: r.status, elapsedMs: r.elapsedMs, returnCode: r.body.returnCode, returnMessage: r.body.returnMessage, exception: r.body.exceptionPosition || r.body.exceptionMessage || null }))
    const after = await call('/lc-zhuyuan/yiZhuZx/getListByIdList', [zxId], 'after')
    console.log('after:', JSON.stringify({ status: after.status, rows: (after.body.returnData || []).map(compact) }, null, 1))
    return
  }
  if (cmd === 'cancel') {
    const mxid = process.argv[3]
    const parallel = Number(process.argv[4] || 1)
    const staggerMs = Number(process.argv[5] || 0)
    const jobs = []
    for (let i = 0; i < parallel; i += 1) {
      if (i > 0 && staggerMs > 0) await new Promise(r => setTimeout(r, staggerMs))
      jobs.push(call('/winbff-linchuangzy/yiZhuZx/deleteTuiYaoDan', [mxid], 'delete-' + i))
    }
    const rs = await Promise.all(jobs)
    rs.forEach(r => console.log(JSON.stringify({ label: r.label, status: r.status, elapsedMs: r.elapsedMs, returnCode: r.body.returnCode, returnMessage: r.body.returnMessage, exception: r.body.exceptionPosition || r.body.exceptionMessage || null })))
    return
  }
  if (cmd === 'restore-direct') {
    // 直接调 lc-zhuyuan 的取消退药入口（after-fix 本地服务亦用同一入口）
    const zxId = process.argv[3]
    const parallel = Number(process.argv[4] || 1)
    const staggerMs = Number(process.argv[5] || 0)
    const base = (process.env.DFHIS_LC_BASE || BASE).replace(/\/$/, '')
    const jobs = []
    for (let i = 0; i < parallel; i += 1) {
      if (i > 0 && staggerMs > 0) await new Promise(r => setTimeout(r, staggerMs))
      const started = Date.now()
      jobs.push((async () => {
        const url = base + '/lc-zhuyuan/yiZhuZx/huanYuanYuanYiZhuZxJlByYiZhuZxId?yiZhuZxId=' + zxId
        const res = await fetch(url, { method: 'POST', headers: headers() })
        const text = await res.text()
        let body = null
        try { body = JSON.parse(text) } catch (e) { /* raw */ }
        return { label: 'direct-' + i, status: res.status, elapsedMs: Date.now() - started, body: body === null ? text.slice(0, 300) : { returnCode: body.returnCode, returnMessage: body.returnMessage, exception: body.exceptionPosition || body.exceptionMessage || null } }
      })())
    }
    const rs = await Promise.all(jobs)
    rs.forEach(r => console.log(JSON.stringify(r)))
    return
  }
  if (cmd === 'state') {
    const r = await call('/lc-zhuyuan/yiZhuZx/getListByIdList', [process.argv[3]], 'state')
    console.log(JSON.stringify({ status: r.status, rows: (r.body.returnData || []).map(compact) }, null, 1))
    return
  }
  if (cmd === 'tyjl') {
    const req = { bingRenZyId: process.argv[3], bingQuId: '', kaiShiSj: '2026-01-01 00:00:00', jieShuSj: '2026-12-31 23:59:59', chaXunLx: 1 }
    const r = await call('/winbff-linchuangzy/yiZhuZx/getListTySqdZxJlByConditions', req, 'tyjl')
    console.log(JSON.stringify({ status: r.status, rows: (r.body.returnData || []).map(compact) }, null, 1))
    return
  }
  throw new Error('未知命令: ' + cmd)
}

main().then(() => process.exit(0)).catch(e => { console.error('[fatal]', e.message); process.exit(1) })
