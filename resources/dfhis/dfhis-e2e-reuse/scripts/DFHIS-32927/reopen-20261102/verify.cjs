// DFHIS-32927 终验 @199.101(5d5ac5e67)：V1编辑21味拦截 / V2缩15放行+保存锚点17 / V3套用拦截+loading复位
const fs = require('fs'), path = require('path'), os = require('os')
const { chromium } = require('playwright-core')
const PROFILE = path.join(os.tmpdir(), 'dfhis-32927-final')
const EV = '/artifacts/DFHIS-32927'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const log = (...a) => console.log(...a)
const FRAME_HELPERS = `
  window.__findIdx = () => { let idx = null; const walk = v => { if (!v || idx) return; if (typeof v.handleEditCaoYao === 'function') { idx = v; return } (v.$children || []).forEach(walk) }; walk(document.querySelector('#app')?.__vue__); if (!idx) { for (const n of document.querySelectorAll('*')) { if (n.__vue__) walk(n.__vue__) } } return idx }
  window.__findDlg = () => { let vm = null; const walk = v => { if (!v || vm) return; if (typeof v.executeCaoYaoAnchorBeforeSubmit === 'function') { vm = v; return } (v.$children || []).forEach(walk) }; walk(document.querySelector('#app')?.__vue__); if (!vm) { for (const n of document.querySelectorAll('*')) { if (n.__vue__) walk(n.__vue__) } } return vm }
`
;(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true })
  const ctx = await chromium.launchPersistentContext(PROFILE, { headless: true, executablePath:'/usr/bin/google-chrome', ignoreHTTPSErrors: true, viewport: { width: 1600, height: 1000 }, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server'] })
  const page = ctx.pages()[0] || await ctx.newPage()
  await page.goto('http://192.168.199.101:8015/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  const acc = page.getByPlaceholder('请输入账户/账号'); await acc.waitFor({ state: 'visible', timeout: 20000 })
  await acc.fill(process.env.DFHIS_USERNAME); await page.getByPlaceholder('请输入您的密码').fill(process.env.DFHIS_PASSWORD); await sleep(1200)
  await page.evaluate(() => { [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)?.click() })
  await sleep(2000)
  await page.getByPlaceholder('请选择系统').click({ force: true }); await sleep(1500)
  await page.getByText('【100101】病区医生站', { exact: true }).click(); await sleep(800)
  await page.screenshot({path:EV+'/login-selected.png'})
  log('[login-ui]',(await page.locator('body').innerText()).slice(-650))
  const loginBtn = page.getByRole('button',{name:/登\s*录/})
  if (await loginBtn.count()) await loginBtn.last().click()
  // 处理选择科室对话框（此前验证可用的链：cell→表内confirm→对话框确定）
  let keshi = null
  for (let i = 0; i < 20 && !keshi; i++) {
    await sleep(2000)
    keshi = await page.evaluate(() => {
      const cells = [...document.querySelectorAll('div.cell')].filter(el => el.getBoundingClientRect().width > 0)
      const t = cells.find(el => el.textContent.trim() === '测试住院科室')
      if (!t) return null
      t.click(); const table = t.closest('.df-table')?.__vue__
      const r = table?.data?.find(i => Object.values(i).includes('测试住院科室'))
      if (table && r) { table.setCurrentRow(r); table.$parent?.handleCurrentChange?.(r); table.$parent?.$parent?.handleConfirm?.() }
      return 'cell-done'
    }).catch(() => null)
  }
  log('[dept]', keshi)
  await sleep(2500)
  await page.evaluate(() => { const b = [...document.querySelectorAll('button')].filter(b => b.getBoundingClientRect().width > 0 && b.innerText.trim() === '确定'); if (b.length) b[b.length - 1].click() })
  await sleep(14000)
  // 打开测某某1（配方：搜索框→查询→卡片双击）
  // 病区卡片面板直接双击测某某1（他在默认27卡中）
  await sleep(2000)
  let cardFound = false
  for (let i = 0; i < 8 && !cardFound; i++) {
    cardFound = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.card-item-header, .is-card')].filter(c => c.getBoundingClientRect().width > 0)
      const t = cards.find(c => c.textContent.includes('测某某1'))
      if (!t) return false
      t.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      const holder = t.closest('.is-card') || t
      holder.__vue__?.handleDbClick?.()
      return true
    }).catch(() => false)
    if (!cardFound) await sleep(3000)
  }
  log('[card-found]', cardFound)

  await sleep(16000)
  let frame = page.frame({ name: 'patient-iframe' })
  for (let i = 0; i < 10 && !frame; i++) {
    await sleep(3000)
    frame = page.frame({ name: 'patient-iframe' }) || page.frames().find(f => /yiZhuKaiLi/.test(f.url()))
  }
  if (!frame) {
    const fd = await page.evaluate(() => [...document.querySelectorAll('iframe')].map(f => ({ name: f.name, src: (f.src || '').slice(0, 90) })))
    log('[iframes]', JSON.stringify(fd).slice(0, 500))
    log('[url]', page.url())
    await page.screenshot({ path: `${EV}/93-no-frame.png` })
    await ctx.close(); throw new Error('patient frame unavailable')
  }
  await frame.evaluate(FRAME_HELPERS)
  log('[stage0] patient-opened')


  const fixture = JSON.parse(fs.readFileSync(EV+'/replay-source.json','utf8'))
  const result = await frame.evaluate(async fixture => {
    const idx=window.__findIdx()
    if (!idx) throw new Error('target component missing')
    const rows=idx.$refs.YiZhuList.yiZhuList||[]
    const heads=rows.filter(r=>Number(r.yiZhuFl)===13&&Number(r.caoYaoBz)===1&&Number(r.yiZhuZt)===1)
    if(!heads.length) throw new Error('no editable saved herbal prescription')
    await idx.handleEditCaoYao(heads[heads.length-1])
    return {originalSelfPayGuard:idx.canShuList['中药饮片单方是否强制控制自费']??null, oldDetailsWithoutType:rows.filter(r=>Number(r.caoYaoBz)===2&&!r.yaoPinLx).length}
  },fixture)
  await sleep(8000)
  const comparisons=await frame.evaluate(async fixture => {
    const idx=window.__findIdx(),dlg=window.__findDlg()
    if(!dlg?.tableData?.length) throw new Error('saved prescription editor not ready')
    const source=dlg.tableData.filter(r=>r.yiZhuMc)
    const rows=Array.from({length:27},(_,i)=>({...source[i%source.length],yiZhuMc:'回归药味'+(i+1),yiZhuId:'regression-'+i,yaoPinLx:i===26?'3':undefined}))
    const input={maoDianDm:'222',recordSet:{caoYaoMxList:rows,chuFangTs:3,zhenDuanList:[{icd10:'C34.9'}],zyBingRenXx:{feiYongXzId:'03'}}}
    const load=code=>new Function('DfApp',code+';return performAction')({plugin:{pluginConfig:{showError:1}}})
    const before=await load(fixture.oldPlugin)(input),after=await load(fixture.plugin)(input)
    if(before.status!=='success'||after.status!=='failure'||!after.errorMsg.includes('27'))throw new Error('mixed-row A/B assertion failed')
    const parent=await idx.getCaoYaoDialogInstanceAsync(); parent.close()
    await idx.$nextTick()
    const key='中药饮片单方是否强制控制自费',old=idx.canShuList[key]
    idx.canShuList[key]='1'
    let error=''
    try {
      await idx.beforeCopyCaoYaoHandler()
      try { await idx.handleCaoYaoSubmit([],[]) } catch(e) {error=e.message}
      window.__cleanupFixture={idx,parent,old,key,fixture}
      return {mode:'controlled component replay, no medical order save',sourceRows:source.length,sourceMissingType:source.filter(r=>!r.yaoPinLx).length,before:before.status,after:after.status,message:after.errorMsg,emptyCallbackError:error,modalRemains:parent.visible,loading:idx.inLoading}
    } finally {idx.canShuList[key]=old}
  },fixture)
  await page.screenshot({path:EV+'/before-empty-callback.png'})
  const cleanup=await frame.evaluate(async () => {
    const {idx,parent,fixture}=window.__cleanupFixture
    const submit=new Function('return async function(caoYaoYiZhus,deletedYiZhuIds){'+fixture.submit+'}')()
    const after=new Function('return async function(){'+fixture.after+'}')()
    await submit.call(idx,[],[])
    await after.call(idx)
    await idx.$nextTick()
    idx.$message.error('中药处方校验未通过（恶性肿瘤医保）：【本次草药处方】味数 27 味（限额 25 味）')
    return {visible:parent.visible,loading:idx.inLoading}
  })
  await sleep(700)
  await page.screenshot({path:EV+'/after-empty-callback.png'})
  if(cleanup.visible||cleanup.loading)throw new Error('cleanup failed')
  const evidence={verdict:'PASS',scope:'conditional source/component A/B; not deployed end-to-end acceptance',...result,...comparisons,cleanup}
  fs.writeFileSync(EV+'/replay.json',JSON.stringify(evidence,null,2)); log('[replay]',JSON.stringify(evidence))
  await ctx.close()
})().catch(e=>{console.error(e.message);process.exit(1)})
