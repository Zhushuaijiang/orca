import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { redactSecrets } from './env_config.mjs';

const require = createRequire(import.meta.url);

/**
 * Dynamically detect host Playwright without bundling any browser binary inside the skill package.
 */
export function detectPlaywrightPath(env = process.env) {
  const candidates = [];
  if (env.HIS_PLUGIN_DEV_PLAYWRIGHT_PATH) {
    candidates.push(env.HIS_PLUGIN_DEV_PLAYWRIGHT_PATH);
  }
  if (env.PLAYWRIGHT_MODULE_PATH) {
    candidates.push(env.PLAYWRIGHT_MODULE_PATH);
  }

  // Try standard Node module resolution first
  for (const pkg of ['playwright', 'playwright-core']) {
    try {
      const resolved = require.resolve(pkg);
      if (resolved) return { available: true, modulePath: resolved, packageName: pkg };
    } catch {
      // continue
    }
  }

  for (const cand of candidates) {
    const abs = path.resolve(cand);
    if (fs.existsSync(abs)) {
      return { available: true, modulePath: abs, packageName: path.basename(abs) };
    }
  }

  return {
    available: false,
    modulePath: null,
    packageName: null,
    hint: '宿主未检测到 playwright 模块；如需运行 L4 真浏览器验收，请设置环境变量 HIS_PLUGIN_DEV_PLAYWRIGHT_PATH 指向本机已安装的 playwright 目录。',
  };
}

export async function loadPlaywright(env = process.env) {
  const info = detectPlaywrightPath(env);
  if (!info.available || !info.modulePath) {
    throw Object.assign(new Error(info.hint), { code: 'PLAYWRIGHT_NOT_FOUND' });
  }
  const mod = require(info.modulePath);
  return { playwright: mod, info };
}

/**
 * Enforce Gate 1 Constraint 5:
 * NEVER allow DBA account (or empty yongHuId) to claim `verifyNoLeakForNormalUser` passed,
 * because `df-web-yewugymk/src/store/modules/config.js:215,229` treats `userInfo.yongHuId === 'DBA'`
 * as `isDevbug = true` (seeing qiYongBz=2 plugins even without devDebug='test').
 */
export function assertNonDbaUserForNoLeakCheck(userInfo) {
  const yongHuId = String(userInfo?.yongHuId || userInfo?.userId || userInfo?.userName || '').trim();
  if (!yongHuId) {
    throw Object.assign(
      new Error('普通用户零泄漏验收失败：浏览器 sessionStorage.userInfo 缺少 yongHuId，无法核实当前登录身份。'),
      { code: 'NO_LEAK_USER_IDENTITY_MISSING' }
    );
  }
  if (yongHuId.toUpperCase() === 'DBA') {
    throw Object.assign(
      new Error(
        '安全拦截（关一约束 5）：检测到当前账号 yongHuId="DBA"，HIS 运行时（config.js:215）对 DBA 默认放行测试态（qiYongBz=2）插件！拒绝宣称普通用户零可见通过，请使用非 DBA 普通业务账号并在全新隔离 BrowserContext 中验证。'
      ),
      { code: 'DBA_ACCOUNT_FORBIDDEN_FOR_NO_LEAK_CHECK' }
    );
  }
  return { verifiedNonDba: true, yongHuId };
}

async function loginHisPortal(page, { portalUrl, username, password, systemName = '' }) {
  await page.goto(`${portalUrl.replace(/\/+$/, '')}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.locator('input').first().waitFor({ timeout: 45000 });
  await page.waitForTimeout(2000);

  const userInput = page.locator('input[placeholder="请输入账户/账号"]').first();
  if (await userInput.count()) {
    await userInput.fill(username);
    await userInput.press('Tab').catch(() => {});
  } else {
    const firstText = page.locator('input[type="text"]').first();
    await firstText.fill(username);
    await firstText.press('Tab').catch(() => {});
  }
  await page.waitForTimeout(2500);

  const pwdInput = page.locator('input[type="password"]').first();
  await pwdInput.click().catch(() => {});
  await page.waitForTimeout(800);

  const sysInput = page.locator('input[placeholder="请选择系统"]').first();
  if (await sysInput.count()) {
    await sysInput.click({ force: true }).catch(() => {});
    const targetSys = systemName || '基础配置';
    let picked = false;
    for (let i = 0; i < 15 && !picked; i++) {
      await page.waitForTimeout(400);
      picked = await page.evaluate(
        ({ prefer, allowFallback }) => {
          const items = [
            ...document.querySelectorAll('.applicationPop ul li.app-item'),
            ...document.querySelectorAll('.applicationPop .app-item'),
            ...document.querySelectorAll('.df-select-dropdown__item'),
            ...document.querySelectorAll('.el-select-dropdown li'),
          ].filter((el) => el.offsetParent !== null);
          if (!items.length) return false;
          const match =
            items.find((el) => (el.innerText || '').includes(prefer)) ||
            (allowFallback ? items[0] : null);
          if (match) {
            match.click();
            return true;
          }
          return false;
        },
        { prefer: targetSys, allowFallback: i >= 4 }
      );
    }
    await page.waitForTimeout(1000);
  }

  await pwdInput.fill(password);
  await page.waitForTimeout(500);

  // Clear transient toast overlays that may block button clicks
  await page
    .evaluate(() => {
      document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach((el) => el.remove());
    })
    .catch(() => {});

  const loginBtn = page.getByRole('button', { name: /登\s*录/ }).first();
  await loginBtn.click({ timeout: 20000 });

  // Wait up to 30s for login completion and optional department selection modal
  let sessionMeta = { hasToken: false, userInfo: {}, url: '' };
  for (let attempt = 0; attempt < 35; attempt++) {
    await page.waitForTimeout(800);
    const deptDialog = page
      .locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible')
      .filter({ hasText: '选择科室' })
      .first();
    if (await deptDialog.isVisible().catch(() => false)) {
      await deptDialog.getByRole('button', { name: /确\s*定/ }).last().click().catch(() => {});
      await page.waitForTimeout(1200);
    }
    sessionMeta = await page.evaluate(() => {
      let userInfo = {};
      try {
        userInfo = JSON.parse(sessionStorage.getItem('userInfo') || '{}');
      } catch {
        userInfo = {};
      }
      if (!userInfo?.yongHuId) {
        try {
          const gv = JSON.parse(sessionStorage.getItem('global_vuex') || '{}');
          if (gv?.userInfo?.yongHuId) userInfo = gv.userInfo;
          else if (gv?.user?.userInfo?.yongHuId) userInfo = gv.user.userInfo;
        } catch {}
      }
      return {
        hasToken: Boolean(sessionStorage.getItem('token')),
        userInfo,
        url: location.href,
      };
    });
    if (sessionMeta.hasToken && (sessionMeta.userInfo?.yongHuId || attempt >= 8)) {
      break;
    }
  }
  if (!sessionMeta.hasToken) {
    throw new Error('HIS 门户登录未获得 sessionStorage.token，请核对测试账号、密码与目标系统。');
  }
  return sessionMeta;
}

/**
 * Real browser verification (`his_plugin_verify_browser`):
 * 1) Context A (devDebug='test'): verifies test plugin (qiYongBz=2) is visible/loaded, executes without console errors,
 *    and optionally verifies calling target `:9059` MagicAPI.
 * 2) Context B (brand-new isolated BrowserContext, non-DBA normal business account, NO devDebug):
 *    strictly refuses DBA accounts (Constraint 5) and proves qiYongBz=2 test plugin has zero visibility/leakage.
 */
function resolveChromeExecutable(playwright, env = process.env) {
  if (env.HIS_PLUGIN_DEV_CHROME_EXECUTABLE && fs.existsSync(env.HIS_PLUGIN_DEV_CHROME_EXECUTABLE)) {
    return env.HIS_PLUGIN_DEV_CHROME_EXECUTABLE;
  }
  try {
    const pwExec = playwright.chromium.executablePath?.();
    if (pwExec && fs.existsSync(pwExec)) return undefined;
  } catch {}

  const systemCandidates =
    process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
          '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        ]
      : process.platform === 'win32'
        ? [
            path.join(env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
            path.join(env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
            path.join(env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
            path.join(env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
          ]
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];

  for (const cand of systemCandidates) {
    if (cand && fs.existsSync(cand)) return cand;
  }

  // Fallback to any cached ms-playwright chromium binary
  const cacheBase =
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
      : process.platform === 'win32'
        ? path.join(env.LOCALAPPDATA || os.homedir(), 'ms-playwright')
        : path.join(os.homedir(), '.cache', 'ms-playwright');
  if (fs.existsSync(cacheBase)) {
    for (const dir of fs.readdirSync(cacheBase).filter((d) => d.startsWith('chromium-')).sort().reverse()) {
      const subCandidates = [
        path.join(cacheBase, dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        path.join(cacheBase, dir, 'chrome-linux', 'chrome'),
        path.join(cacheBase, dir, 'chrome-win', 'chrome.exe'),
      ];
      for (const sc of subCandidates) {
        if (fs.existsSync(sc)) return sc;
      }
    }
  }
  return undefined;
}

export async function runBrowserVerification({
  envCfg,
  chaJianId,
  maoDianDm,
  xiTongId = '',
  testPageRoute = '',
  magicPath = '',
  verifyNoLeakForNormalUser = true,
  evidenceDir = '',
  headless = true,
  systemName = '',
  env = process.env,
}) {
  if (!envCfg?.portalUrl) {
    throw Object.assign(
      new Error(
        `环境 [${envCfg?.alias || 'unknown'}] 缺少 HIS 门户地址（请先通过 his_plugin_load_env_doc 载入含门户地址的《医院环境信息.md》，或配置 HIS_PORTAL_URL），无法执行浏览器验收。`
      ),
      { code: 'PORTAL_URL_MISSING' }
    );
  }
  if (!envCfg.hisAuth?.username || !envCfg.hisAuth?.password) {
    throw Object.assign(
      new Error(
        `环境 [${envCfg.alias}] 缺少 HIS 认证凭据（请先通过 his_plugin_load_env_doc 载入含 HIS 账号密码的《医院环境信息.md》，或在进程环境中提供 HIS_USERNAME/HIS_PASSWORD，零落盘）。`
      ),
      { code: 'HIS_CREDENTIALS_MISSING' }
    );
  }

  const { playwright, info: pwInfo } = await loadPlaywright(env);
  const outDir = evidenceDir ? path.resolve(evidenceDir) : '';
  if (outDir) fs.mkdirSync(outDir, { recursive: true });

  const executablePath = resolveChromeExecutable(playwright, env);
  const launchOpts = { headless };
  if (executablePath) launchOpts.executablePath = executablePath;
  const browser = await playwright.chromium.launch(launchOpts);
  const report = {
    ok: false,
    env: envCfg.alias,
    portalUrl: envCfg.portalUrl,
    playwrightPath: pwInfo.modulePath,
    executionMode: 'portal_origin_iframe_harness',
    executionModeNote: '同源门户 iframe 沙箱执行验证（核实真实登录态/锚点拉取/源码执行与 /api/df-oapi 代理链路，区别于临床业务页原生 thirdPartyAnchor 触发）。',
    chaJianId,
    maoDianDm,
    devDebugPhase: null,
    normalUserNoLeakPhase: null,
    screenshots: [],
  };

  try {
    // ---- Phase 1: Isolated Context A with sessionStorage.devDebug = 'test' ----
    const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctxA.addInitScript(() => {
      try {
        if (!window.chrome) window.chrome = {};
        if (window.chrome.isDfHisLauncherStart === undefined) window.chrome.isDfHisLauncherStart = false;
        if (!window.chrome.webview) window.chrome.webview = { hostObjects: {} };
        window.sessionStorage.setItem('devDebug', 'test');
      } catch {}
    });
    const pageA = await ctxA.newPage();
    const pluginConsoleErrorsA = [];
    const hostPortalConsoleErrorsA = [];
    const networkHitsA = [];
    const isPluginRelatedMsg = (txt) => /performAction|DfApp|sanFangCj|df-oapi|_mcp_selftest|chaJian/i.test(txt);
    pageA.on('console', (msg) => {
      if (msg.type() === 'error') {
        const clean = redactSecrets(msg.text(), envCfg._secrets);
        if (isPluginRelatedMsg(clean)) {
          pluginConsoleErrorsA.push(clean);
        } else {
          hostPortalConsoleErrorsA.push(clean);
        }
      }
    });
    pageA.on('pageerror', (err) => {
      const clean = redactSecrets(err.message, envCfg._secrets);
      if (isPluginRelatedMsg(clean)) {
        pluginConsoleErrorsA.push(clean);
      } else {
        hostPortalConsoleErrorsA.push(clean);
      }
    });
    pageA.on('response', (resp) => {
      const u = resp.url();
      if (/sanFangCj|downloadFileContent|df-oapi|jd-api|_mcp_selftest|9059/i.test(u)) {
        networkHitsA.push({ url: u, status: resp.status(), method: resp.request().method() });
      }
    });

    const loginA = await loginHisPortal(pageA, {
      portalUrl: envCfg.portalUrl,
      username: envCfg.hisAuth.username,
      password: envCfg.hisAuth.password,
      systemName: systemName || envCfg.systemName || '',
    });

    await pageA.evaluate(() => window.sessionStorage.setItem('devDebug', 'test'));
    if (testPageRoute) {
      const targetUrl = testPageRoute.startsWith('http')
        ? testPageRoute
        : `${envCfg.portalUrl.replace(/\/+$/, '')}${testPageRoute.startsWith('/') ? '' : '/'}${testPageRoute}`;
      await pageA.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await pageA.waitForTimeout(3000);
    }

    // Query runtime anchor plugin list directly from browser context using real HIS session headers + devDebug='test'
    const browserCheckA = await pageA.evaluate(
      async ({ targetChaJianId, targetMaoDianDm, targetXiTongId, targetMagicPath }) => {
        const token = sessionStorage.getItem('token') || '';
        const devDebug = sessionStorage.getItem('devDebug');
        const userInfo = JSON.parse(sessionStorage.getItem('userInfo') || '{}');
        const isDevbug = devDebug === 'test' || userInfo.yongHuId === 'DBA';
        const qiYongBzFilter = isDevbug ? ['1', 1, '2', 2] : [1, '1'];

        const hdrs = {
          Authorization: token,
          'Content-Type': 'application/json; charset=utf-8',
        };
        const qs = new URLSearchParams({ maoDianDm: String(targetMaoDianDm) });
        if (targetXiTongId) qs.set('xiTongId', String(targetXiTongId));
        const listResp = await fetch(`/api/gy-jichufw/sanFangCj/getChaJianListByMdDm?${qs.toString()}`, {
          method: 'POST',
          headers: hdrs,
        });
        const listJson = await listResp.json().catch(() => ({}));
        const allPlugins = Array.isArray(listJson?.returnData) ? listJson.returnData : [];
        const visiblePlugins = allPlugins.filter(
          (item) => qiYongBzFilter.includes(item.qiYongBz) && ['1', 1].includes(item.duiZhaoQyBz)
        );
        const targetPlugin = visiblePlugins.find((p) => String(p.chaJianId) === String(targetChaJianId)) || null;

        let loadedSourceLen = 0;
        let executionResult = null;
        let magicResponse = null;
        const iframeErrors = [];

        if (targetPlugin) {
          const fileResp = await fetch(
            `/api/gy-jichufw/sanFangCj/getChaJianFile?chaJianId=${encodeURIComponent(targetChaJianId)}`,
            { method: 'POST', headers: hdrs }
          );
          const fileJson = await fileResp.json().catch(() => ({}));
          const src = fileJson?.returnData?.chaJianNr || '';
          loadedSourceLen = src.length;

          // Execute loaded plugin in isolated same-origin iframe matching loadScript.vue DfApp.plugin contract
          if (src) {
            const iframe = document.createElement('iframe');
            iframe.style.display = 'none';
            document.body.appendChild(iframe);
            try {
              const iw = iframe.contentWindow;
              const origConsoleError = iw.console.error.bind(iw.console);
              iw.console.error = (...args) => {
                iframeErrors.push(args.map((a) => String(a)).join(' '));
                origConsoleError(...args);
              };
              iw.addEventListener('error', (ev) => {
                iframeErrors.push(String(ev?.message || ev?.error || 'iframe error'));
              });
              iw.addEventListener('unhandledrejection', (ev) => {
                iframeErrors.push(String(ev?.reason || 'unhandledrejection'));
              });
              const sampleInput = {
                maoDianDm: String(targetMaoDianDm),
                bingRenId: 'SIM_PAT_L4',
                jiuZhenId: 'SIM_VIS_L4',
                visitId: 'SIM_VIS_L4',
                recordSet: {
                  bingRenXx: {
                    bingRenId: 'SIM_PAT_L4',
                    jiuZhenId: 'SIM_VIS_L4',
                    brxm: '脱敏验证患者',
                    xb: '男',
                    nianLing: '30',
                  },
                },
              };
              iw.DfApp = {
                plugin: {
                  inputParams: JSON.stringify(sampleInput),
                  getUserInfo: () => userInfo,
                  getYingYongInfo: () => ({ yuanQuId: '1', yingYongId: '00', xiTongId: String(targetXiTongId || '04') }),
                  pluginConfig: targetPlugin,
                  request: async (opts = {}) => {
                    const method = String(opts.method || 'POST').toUpperCase();
                    let url = String(opts.url || '');
                    const query = new URLSearchParams();
                    if (opts.params && typeof opts.params === 'object') {
                      for (const [k, v] of Object.entries(opts.params)) {
                        if (v !== undefined && v !== null) query.set(k, String(v));
                      }
                    }
                    if (!url.startsWith('http') && !url.startsWith('/api/')) {
                      url = `/api/df-oapi${url.startsWith('/') ? '' : '/'}${url}`;
                    }
                    const finalUrl = query.toString() ? `${url}${url.includes('?') ? '&' : '?'}${query.toString()}` : url;
                    const resp = await fetch(finalUrl, {
                      method,
                      headers: { ...hdrs, ...(opts.headers || {}) },
                      body: method === 'GET' ? undefined : JSON.stringify(opts.data || {}),
                    });
                    const json = await resp.json().catch(() => ({}));
                    if (opts.noFormat) return json;
                    return json?.returnData !== undefined ? json.returnData : json;
                  },
                  logInfo: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
                  message: () => {},
                  openDialog: async () => ({}),
                  dialogResolve: () => {},
                  dialogReject: () => {},
                  confirmMessage: async () => 'confirm',
                },
              };
              const scriptEl = iw.document.createElement('script');
              scriptEl.textContent = src;
              iw.document.head.appendChild(scriptEl);
              if (typeof iw.performAction === 'function') {
                executionResult = await iw.performAction(sampleInput);
              }
            } finally {
              iframe.remove();
            }
          }
        }

        if (targetMagicPath) {
          const normMagic = targetMagicPath.startsWith('/') ? targetMagicPath : `/${targetMagicPath}`;
          try {
            const mQs = new URLSearchParams({ maoDianDm: String(targetMaoDianDm), visitId: 'SIM_VIS_L4', patientId: 'SIM_PAT_L4' });
            const mResp = await fetch(`/api/df-oapi${normMagic}?${mQs.toString()}`, {
              method: 'POST',
              headers: hdrs,
              body: '{}',
            });
            const mText = await mResp.text();
            magicResponse = { status: mResp.status, preview: mText.slice(0, 300) };
          } catch (e) {
            magicResponse = { error: e.message };
          }
        }

        return {
          devDebug,
          yongHuId: userInfo.yongHuId || '',
          isDevbug,
          totalMatchedAnchorPlugins: allPlugins.length,
          visiblePluginCount: visiblePlugins.length,
          targetVisible: Boolean(targetPlugin),
          targetQiYongBz: targetPlugin?.qiYongBz ?? null,
          loadedSourceLen,
          executionResult,
          magicResponse,
          iframeErrors,
        };
      },
      {
        targetChaJianId: chaJianId,
        targetMaoDianDm: maoDianDm,
        targetXiTongId: xiTongId || envCfg.xiTongId || '',
        targetMagicPath: magicPath,
      }
    );
    for (const ie of browserCheckA.iframeErrors || []) {
      pluginConsoleErrorsA.push(redactSecrets(ie, envCfg._secrets));
    }

    if (outDir) {
      const shotA = path.join(outDir, `l4_${envCfg.alias}_devdebug_test.png`);
      await pageA.screenshot({ path: shotA, fullPage: false });
      report.screenshots.push(shotA);
    }
    await ctxA.close();

    const magicOkA = !magicPath || browserCheckA.magicResponse?.status === 200;
    const execOkA =
      browserCheckA.executionResult &&
      browserCheckA.executionResult.status === 'success' &&
      !browserCheckA.executionResult.result?.skipped;
    report.devDebugPhase = {
      ok: Boolean(
        browserCheckA.targetVisible &&
          browserCheckA.loadedSourceLen > 0 &&
          execOkA &&
          magicOkA &&
          pluginConsoleErrorsA.length === 0
      ),
      executionMode: 'portal_origin_iframe_harness',
      loginUser: loginA.userInfo?.yongHuId || '(unknown)',
      pluginConsoleErrorCount: pluginConsoleErrorsA.length,
      pluginConsoleErrors: pluginConsoleErrorsA,
      hostPortalConsoleErrorCount: hostPortalConsoleErrorsA.length,
      hostPortalConsoleErrors: hostPortalConsoleErrorsA,
      networkHitCount: networkHitsA.length,
      networkHits: networkHitsA.slice(0, 25),
      ...browserCheckA,
    };

    // ---- Phase 2: Brand-new isolated Context B for non-DBA normal user zero-leak verification (Constraint 5) ----
    if (verifyNoLeakForNormalUser) {
      if (!envCfg.hisNormalAuth?.hasCredentials) {
        throw Object.assign(
          new Error(
            `环境 [${envCfg.alias}] 未配置非 DBA 普通业务账号凭据（HIS_NORMAL_USERNAME / HIS_NORMAL_PASSWORD），按关一约束 5 严禁用 DBA 账号替代普通用户验收。`
          ),
          { code: 'NORMAL_USER_CREDENTIALS_MISSING' }
        );
      }

      const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await ctxB.addInitScript(() => {
        try {
          if (!window.chrome) window.chrome = {};
          if (window.chrome.isDfHisLauncherStart === undefined) window.chrome.isDfHisLauncherStart = false;
          if (!window.chrome.webview) window.chrome.webview = { hostObjects: {} };
        } catch {}
      });
      const pageB = await ctxB.newPage();
      const pluginConsoleErrorsB = [];
      const hostPortalConsoleErrorsB = [];
      pageB.on('console', (msg) => {
        if (msg.type() === 'error') {
          const clean = redactSecrets(msg.text(), envCfg._secrets);
          if (isPluginRelatedMsg(clean)) {
            pluginConsoleErrorsB.push(clean);
          } else {
            hostPortalConsoleErrorsB.push(clean);
          }
        }
      });
      pageB.on('pageerror', (err) => {
        const clean = redactSecrets(err.message, envCfg._secrets);
        if (isPluginRelatedMsg(clean)) {
          pluginConsoleErrorsB.push(clean);
        } else {
          hostPortalConsoleErrorsB.push(clean);
        }
      });

      const loginB = await loginHisPortal(pageB, {
        portalUrl: envCfg.portalUrl,
        username: envCfg.hisNormalAuth.username,
        password: envCfg.hisNormalAuth.password,
        systemName: systemName || envCfg.systemName || '',
      });

      // Strict Constraint 5 gate: reject DBA immediately!
      const nonDbaCheck = assertNonDbaUserForNoLeakCheck(loginB.userInfo);

      const browserCheckB = await pageB.evaluate(
        async ({ targetChaJianId, targetMaoDianDm, targetXiTongId }) => {
          const devDebug = sessionStorage.getItem('devDebug');
          const userInfo = JSON.parse(sessionStorage.getItem('userInfo') || '{}');
          const isDevbug = devDebug === 'test' || userInfo.yongHuId === 'DBA';
          const qiYongBzFilter = isDevbug ? ['1', 1, '2', 2] : [1, '1'];
          const token = sessionStorage.getItem('token') || '';
          const qs = new URLSearchParams({ maoDianDm: String(targetMaoDianDm) });
          if (targetXiTongId) qs.set('xiTongId', String(targetXiTongId));
          const listResp = await fetch(`/api/gy-jichufw/sanFangCj/getChaJianListByMdDm?${qs.toString()}`, {
            method: 'POST',
            headers: { Authorization: token, 'Content-Type': 'application/json; charset=utf-8' },
          });
          const listJson = await listResp.json().catch(() => ({}));
          const allPlugins = Array.isArray(listJson?.returnData) ? listJson.returnData : [];
          const visiblePlugins = allPlugins.filter(
            (item) => qiYongBzFilter.includes(item.qiYongBz) && ['1', 1].includes(item.duiZhaoQyBz)
          );
          const leaked = visiblePlugins.some((p) => String(p.chaJianId) === String(targetChaJianId));
          return {
            devDebug,
            yongHuId: userInfo.yongHuId || '',
            isDevbug,
            visiblePluginCount: visiblePlugins.length,
            targetLeakedToNormalUser: leaked,
          };
        },
        {
          targetChaJianId: chaJianId,
          targetMaoDianDm: maoDianDm,
          targetXiTongId: xiTongId || envCfg.xiTongId || '',
        }
      );

      if (outDir) {
        const shotB = path.join(outDir, `l4_${envCfg.alias}_normal_user_noleak.png`);
        await pageB.screenshot({ path: shotB, fullPage: false });
        report.screenshots.push(shotB);
      }
      await ctxB.close();

      report.normalUserNoLeakPhase = {
        ok: Boolean(
          nonDbaCheck.verifiedNonDba &&
            !browserCheckB.isDevbug &&
            !browserCheckB.targetLeakedToNormalUser &&
            pluginConsoleErrorsB.length === 0
        ),
        verifiedNonDba: nonDbaCheck.verifiedNonDba,
        pluginConsoleErrorCount: pluginConsoleErrorsB.length,
        pluginConsoleErrors: pluginConsoleErrorsB,
        hostPortalConsoleErrorCount: hostPortalConsoleErrorsB.length,
        hostPortalConsoleErrors: hostPortalConsoleErrorsB,
        ...browserCheckB,
      };
    }

    report.ok = Boolean(
      report.devDebugPhase?.ok &&
        (!verifyNoLeakForNormalUser || report.normalUserNoLeakPhase?.ok)
    );
    return report;
  } finally {
    await browser.close().catch(() => {});
  }
}
