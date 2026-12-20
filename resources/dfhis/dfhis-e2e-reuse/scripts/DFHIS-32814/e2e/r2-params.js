// DFHIS-32814 R2 参数种子/清理（152 测试库，可逆）
// 用法: node r2-params.js set <开单人值> <开单科室值> | node r2-params.js clear | node r2-params.js status
const { Client } = require(require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32769/e2e/node_modules/pg'))
const { createClient } = require(require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32814/e2e/node_modules/redis'))

const YINGYONGID = '370101'
const PARAMS = ['医技划价_补录费用默认开单人', '医技划价_补录费用默认开单科室']
const REDIS_KEYS = PARAMS.map(p => `GONGYONG:CANSHUXX:${p}`)

async function clearRedis () {
  const r = createClient({ socket: { host: '192.168.1.154', port: 6379, connectTimeout: 8000 }, password: process.env.HIS_REDIS_PASSWORD || '' })
  await r.connect()
  for (const k of REDIS_KEYS) {
    const n = await r.del(k)
    console.log('redis del', k, '->', n)
  }
  await r.quit()
}

;(async () => {
  const [action, vRen, vKs] = process.argv.slice(2)
  const c = new Client({ host: '192.168.1.154', port: 5432, database: 'df_his', user: 'df_zhushuju', password: process.env.HIS_PG_PASSWORD || '', connectionTimeoutMillis: 20000 })
  await c.connect()
  if (action === 'set') {
    const values = { [PARAMS[0]]: vRen, [PARAMS[1]]: vKs }
    for (const id of PARAMS) {
      const exist = await c.query('select zhujianid from df_zhushuju.gy_canshu where yingyongid=$1 and canshuid=$2', [YINGYONGID, id])
      if (exist.rows.length) {
        await c.query('update df_zhushuju.gy_canshu set canshuzhi=$3, xiugaisj=now() where yingyongid=$1 and canshuid=$2', [YINGYONGID, id, values[id]])
        console.log('updated', id, '=', values[id])
      } else {
        const zid = String(Date.now()).slice(0, 15) + String(Math.floor(Math.random() * 900) + 100)
        await c.query(
          `insert into df_zhushuju.gy_canshu (yingyongid, canshuid, canshums, canshuzhi, queshengzhi, xitongbz, xiugairen, xiugaisj, chuangjianren, chuangjiansj, tenantid, zhujianid)
           values ($1,$2,$3,$4,'',0,'DBA',now(),'DBA',now(),'0',$5)`,
          [YINGYONGID, id, '【E2E临时种子,验完删除】1默认医嘱开单身份并跟上一条;2默认当前登录人/主管科室,不跟上一条', values[id], zid])
        console.log('inserted', id, '=', values[id], 'zhujianid', zid)
      }
    }
    await clearRedis()
  } else if (action === 'clear') {
    const r = await c.query('delete from df_zhushuju.gy_canshu where yingyongid=$1 and canshuid = any($2) returning canshuid', [YINGYONGID, PARAMS])
    console.log('deleted rows:', JSON.stringify(r.rows))
    await clearRedis()
  } else if (action === 'status') {
    const r = await c.query('select yingyongid, canshuid, canshuzhi from df_zhushuju.gy_canshu where canshuid = any($1) order by 1,2', [PARAMS])
    console.log('db rows:', JSON.stringify(r.rows))
    const rd = createClient({ socket: { host: '192.168.1.154', port: 6379, connectTimeout: 8000 }, password: process.env.HIS_REDIS_PASSWORD || '' })
    await rd.connect()
    for (const k of REDIS_KEYS) {
      const t = await rd.type(k)
      console.log('redis', k, 'type=', t, t === 'hash' ? JSON.stringify(await rd.hGetAll(k)) : '')
    }
    await rd.quit()
  } else {
    console.error('usage: set <ren> <ks> | clear | status')
    process.exit(1)
  }
  await c.end()
})().catch(e => { console.error('ERR', e.message); process.exit(1) })
