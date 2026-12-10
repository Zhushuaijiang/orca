// 真实 Chrome + 内网 RichEdit 控件 + 开立证明页真实方法体；只用合成文书，不登录、不产生任何网络写入。
// 运行（在需求目录）：
//   NODE_PATH=<含 playwright-core 的 node_modules> node scripts/reopen-browser.cjs
// 可选环境变量 BASELINE_REV=<提交>：用同一条件再跑一遍旧代码，证明本用例能检出重开评论里的缺陷。
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert/strict')
const { execFileSync } = require('child_process')
const { chromium } = require('playwright-core')

const requirement = path.resolve(__dirname, '..')
const fixedRoot = path.join(requirement, 'code/reopen-menzhenysz')
const assets = fs.readFileSync(path.join(requirement, 'e2e/reopen-assets-path'), 'utf8').trim()
const files = { page: 'src/pages/kaiLiZm/index.vue', preview: 'src/pages/kaiLiZm/components/zmsPrintPreview.vue', qx: 'src/pages/kaiLiZm/kaiLiZmQx.js' }
const { extractMethodBody } = require(path.join(fixedRoot, 'tests/support/sourceMethodTestUtil'))
const computedNames = ['pageBusy', 'actionsDisabled', 'isCurrentRowFeiBenRenLocked']

function snapshotOf (rev) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '33201-baseline-'))
  for (const file of Object.values(files)) {
    const target = path.join(dir, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, execFileSync('git', ['-C', fixedRoot, 'show', rev + ':' + file]))
  }
  return dir
}

function readMethods (root) {
  const paths = Object.fromEntries(Object.entries(files).map(([kind, file]) => [kind, path.join(root, file)]))
  const sources = Object.fromEntries(Object.entries(paths).map(([kind, file]) => [kind, fs.readFileSync(file, 'utf8')]))
  const pick = (kind, names) => Object.fromEntries(names.map(name => {
    const m = new RegExp('^\\s*(?:async\\s+)?' + name + '\\s*\\(([^)]*)\\)', 'm').exec(sources[kind])
    return [name, m && {
      params: m[1].split(',').map(p => p.trim().split('=')[0].trim()).filter(Boolean),
      body: extractMethodBody(paths[kind], name).body
    }]
  }))
  return {
    qx: sources.qx.replace(/^export /gm, ''),
    page: pick('page', ['init', 'initFeiBenRenKaiLiQx', 'loadPatient', 'loadDocument', 'handleCurrentChange', 'onEditorReady', 'print', 'activated', 'deactivated', ...computedNames]),
    preview: pick('preview', ['getOpenTemplate', 'print'])
  }
}

const permissionBody = extractMethodBody(path.join(fixedRoot, files.page), 'initFeiBenRenKaiLiQx').body
const names = {
  api: permissionBody.match(/await (\w+)\(/)[1],
  key: permissionBody.match(/quanXianId: (\w+)/)[1],
  mode: extractMethodBody(path.join(fixedRoot, files.page), 'init').body.match(/this\.(\w+) = parseInt/)[1],
  user: fs.readFileSync(path.join(fixedRoot, files.qx), 'utf8').match(/userInfo\?\.(\w+)/)[1]
}

async function drive (browser, build, methods, scenario) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  try {
    await page.route('**/*', r => r.request().url() === 'http://fixture.test/'
      ? r.fulfill({ contentType: 'text/html', body: '<div id="editor" style="width:760px;height:680px"></div>' })
      : r.abort())
    await page.goto('http://fixture.test/')
    for (const name of ['fabric.min.js', 'df.richedit.min.js']) {
      await page.route('**/' + name, r => r.fulfill({ path: path.join(assets, name), contentType: 'application/javascript' }))
      await page.addScriptTag({ url: 'http://fixture.test/' + name })
    }
    await page.addStyleTag({ path: path.join(assets, 'df.richedit.css') })
    await page.evaluate(() => { window.chrome = window.chrome || {}; window.chrome.isDfHisLauncherStart = true })

    await page.evaluate(async ({ methods, names, scenario }) => {
      const asyncFn = Object.getPrototypeOf(async function () {}).constructor
      const compile = body => (/\bawait\b/.test(body) ? new asyncFn('with(this){' + body + '}') : new Function('with(this){' + body + '}'))
      const attach = (ctx, defs) => Object.entries(defs).forEach(([name, def]) => {
        if (!def) return
        const fn = compile(def.body)
        ctx[name] = (...args) => { def.params.forEach((p, i) => { ctx[p] = args[i] }); return fn.call(ctx) }
      })
      const log = window.log = { permissionCalls: 0, patientLoads: 0, listLoads: 0, printed: [], messages: [] }
      const opts = Df.RichEdit.createOptions()
      opts.emr = { editorMode: 'design' }; opts.ribbon.visible = false; opts.confirmOnLosingChanges.enabled = false
      const editor = window.editor = Df.RichEdit.create(document.querySelector('#editor'), opts)
      const helpers = {}
      new Function(methods.qx + ';this.isFeiBenRenKaiLiLocked = isFeiBenRenKaiLiLocked;this.strict = isFeiBenRenKaiLiStrictQx;this.key = ' + names.key).call(helpers)
      window.strict = helpers.strict
      window.reply = scenario.reply
      const preview = {
        editor, moBanList: [], moBanXx: { moBanMc: '诊断证明' }, [names.mode]: 1, appInfo: {}, $emit () {},
        getById: async () => ({ shenHeBz: 0, shenQianRen: scenario.signed ? 'signer' : '', zhenDuanNr: '{\\rtf1\\ansi SAVED-CERTIFICATE' + (scenario.signed ? ' SIGNED' : '') + '}' }),
        getCodeMap () {}, validateRequiredFields: () => true,
        getPreviewHtmlAsync: editor => new Promise((resolve, reject) => editor.getPreviewHtmlAsync(html => html ? resolve(html) : reject(new Error('获取版式 html 文件失败')))),
        getObjectKey: () => 'A4', PaperSize: {}, getDanJuDxByDanJuDxMcWebV2: async () => ({}),
        $yewugymk: { pdfDfPrint: data => log.printed.push(data.htmlContent) }
      }
      attach(preview, methods.preview)
      const ctx = window.ctx = {
        [names.mode]: 1, [names.key]: helpers.key, userInfo: { [names.user]: 'reader' }, curYongHuId: 'reader', appInfo: {}, currentRow: {},
        // 上一轮实现读取的共享权限缓存：null 表示其中没有这项权限
        sanJiQxListStore: scenario.cached === null ? [] : [{ key: helpers.key, value: scenario.cached }],
        sessionStorage: { getItem: name => JSON.stringify(name === 'userInfo' ? { [names.user]: 'reader' } : {}) }, $route: { query: { [names.mode]: '1' } },
        getAllFenLeiXx: async () => {}, getCanShuXx: async () => {},
        $store: { commit: (mutation, list) => { if (/SAN_JI_QUAN_XIAN_LIST$/.test(mutation)) ctx.sanJiQxListStore = list } },
        isFeiBenRenKaiLiLocked: helpers.isFeiBenRenKaiLiLocked,
        // 权限接口的真实返回被扣住不放，模拟慢响应；返回值不做任何改写
        [names.api]: async () => { log.permissionCalls++; await new Promise(resolve => { window.releasePermission = resolve }); if (scenario.fails) throw new Error('permission unavailable'); return window.reply },
        $refs: { zmsPrintPreview: preview, zmsTable: { loading: false, getYiLiaoZms () { log.listLoads++ } } },
        $message: { error: m => log.messages.push(m), warning: m => log.messages.push(m) },
        getTableData () { log.listLoads++ },
        async jieZhenPath () { log.patientLoads++ }
      }
      attach(ctx, methods.page)
      for (const name of ['pageBusy', 'actionsDisabled', 'isCurrentRowFeiBenRenLocked']) {
        if (methods.page[name]) Object.defineProperty(ctx, name, { get () { return compile(methods.page[name].body).call(ctx) } })
      }
      window.editorReady = () => (ctx.onEditorReady ? ctx.onEditorReady() : ctx.getTableData())
      window.opening = ctx.init()
    }, { methods, names, scenario })

    await page.waitForFunction(() => window.log.permissionCalls === 1)
    // 权限响应未到时，证明列表能否出现并可被打开
    let listBeforePermission = true
    try {
      await page.waitForFunction(() => window.log.patientLoads > 0, null, { timeout: 1500 })
    } catch (e) { listBeforePermission = false }
    const state = () => page.evaluate(() => ({
      readOnly: window.editor.readOnly, permissionValue: window.ctx.permissionValue,
      locked: window.ctx.isCurrentRowFeiBenRenLocked, pageBusy: window.ctx.pageBusy, listLoads: window.log.listLoads,
      cache: window.ctx.sanJiQxListStore, strict: window.strict(window.ctx), user: window.ctx.userInfo
    }))
    const result = { build, case: scenario.name, listBeforePermission }
    if (listBeforePermission) {
      await page.evaluate(() => window.editorReady())
      await page.waitForFunction(() => window.log.listLoads > 0)
    }
    const select = async () => {
      await page.evaluate(() => { window.selection = Promise.resolve(window.ctx.handleCurrentChange({ zhengMingShuBh: 'certificate-1', kaiDanYs: 'author' })) })
      await page.waitForFunction(() => window.editor.document.getText().includes('SAVED-CERTIFICATE'), null, { timeout: 15000 })
      await page.evaluate(() => window.selection)
      result.readOnlyOnOpen = (await state()).readOnly
    }
    if (listBeforePermission) await select()
    await page.evaluate(() => window.releasePermission())
    await page.evaluate(() => window.opening)
    if (!listBeforePermission) {
      await page.waitForFunction(() => window.log.patientLoads > 0)
      await page.evaluate(() => window.editorReady())
      await page.waitForFunction(() => window.log.listLoads > 0)
      await select()
    }
    Object.assign(result, await state(), { permissionValue: undefined })
    const type = async () => {
      const before = await page.evaluate(() => window.editor.document.getText())
      await page.locator('.dxrePageArea').first().click({ position: { x: 150, y: 90 } })
      await page.evaluate(() => { editor.focus(); editor.selection.setSelection(0) })
      await page.waitForTimeout(500)
      await page.keyboard.type('PROBE', { delay: 120 })
      await page.waitForTimeout(350)
      const after = await page.evaluate(() => window.editor.document.getText())
      return { before, after, changed: before !== after }
    }
    Object.assign(result, await type())
    const text = () => page.evaluate(() => window.editor.document.getText())
    const printLauncher = async () => {
      await page.evaluate(() => { window.log.printed.length = 0; window.ctx.print() })
      await page.waitForFunction(() => window.log.printed.length > 0, null, { timeout: 15000 })
      return page.evaluate(() => new DOMParser().parseFromString(window.log.printed[0], 'text/html').body.textContent)
    }
    const printed = await printLauncher()
    const norm = s => s.replace(/\s+/g, ' ').trim()
    assert(norm(printed).includes(norm(await text())), build + ': 打印预览应与编辑器当前内容一致')
    result.printedProbe = printed.includes('PROBE')
    await page.evaluate(() => { window.chrome.isDfHisLauncherStart = false; editor.printDocument = () => window.log.printed.push(editor.document.getText()) })
    const browserPrinted = await printLauncher()
    result.browserPrintedProbe = browserPrinted.includes('PROBE')

    if (scenario.revoke) {
      // 离开页面期间权限被收回：回来后按最新权限重新装载已保存正文
      await page.evaluate(() => window.ctx.deactivated())
      await page.evaluate(() => { window.reply = '0'; window.again = window.ctx.activated() })
      await page.waitForFunction(() => window.log.permissionCalls === 2)
      await page.evaluate(() => window.releasePermission())
      await page.evaluate(() => window.again)
      result.afterRevocation = { readOnly: await page.evaluate(() => window.editor.readOnly), savedOnly: (await text()).includes('PROBE') === false }
      result.printedAfterRevocation = (await printLauncher()).includes('PROBE')
    }
    assert.deepEqual(errors, [], build + ': 页面脚本不应抛出异常')
    console.log(JSON.stringify(result))
    return result
  } finally { await page.close() }
}

;(async () => {
  const builds = { fixed: readMethods(fixedRoot) }
  if (process.env.BASELINE_REV) builds.baseline = readMethods(snapshotOf(process.env.BASELINE_REV))
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    if (builds.baseline) {
      const defect = await drive(browser, 'baseline', builds.baseline, { name: 'cache empty, permission denied late', cached: null, reply: '0' })
      assert.equal(defect.listBeforePermission, true)
      assert.equal(defect.readOnly, false)
      assert.equal(defect.locked, true)
      assert.equal(defect.changed, true)
      assert.equal(defect.printedProbe, true)
      console.log('defect reproduced on baseline: document editable and printable before the permission is known')
    }
    for (const scenario of [
      { name: 'cache allows, permission denied late', cached: true, reply: '0' },
      { name: 'cache empty, permission denied late', cached: null, reply: '0' },
      { name: 'cache denies, permission granted late', cached: false, reply: '1' },
      { name: 'permission granted, certificate signed', cached: null, reply: '1', signed: true },
      { name: 'permission request fails', cached: true, reply: '1', fails: true },
      { name: 'permission revoked while away', cached: null, reply: '1', revoke: true }
    ]) {
      const locked = Boolean(scenario.reply !== '1' || scenario.signed || scenario.fails)
      const result = await drive(browser, 'fixed', builds.fixed, scenario)
      assert.equal(result.listBeforePermission, false)
      assert.equal(result.readOnly, locked)
      assert.equal(result.changed, !locked)
      assert.equal(result.printedProbe, !locked)
      assert.equal(result.browserPrintedProbe, !locked)
      if (scenario.revoke) assert.deepEqual(result.afterRevocation, { readOnly: true, savedOnly: true }) && assert.equal(result.printedAfterRevocation, false)
    }
    console.log('all scenarios passed')
  } finally { await browser.close() }
})().catch(e => { console.error(e); process.exitCode = 1 })
