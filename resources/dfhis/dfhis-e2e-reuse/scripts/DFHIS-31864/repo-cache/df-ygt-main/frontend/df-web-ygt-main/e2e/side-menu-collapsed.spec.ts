import { expect, test, type Page, type Route } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface BackendMenuNode {
  caiDanId: string;
  caiDanLx: number;
  caiDanMc: string;
  shangJiCdId: string | null;
  shunXuHao: number;
  children?: BackendMenuNode[];
  gongNengBm?: string | null;
  ruKouDz?: string | null;
  zuiZhongRuKouDz?: string | null;
  tuPianMc?: string | null;
  zuoFeiBz?: number;
}

const screenshotDir = resolve(process.cwd(), 'test-results/self-check');

const topMenus: Array<[string, string, string]> = [
  ['sys', '系统管理', 'preferences'],
  ['base-data', '基础数据', 'folder'],
  ['master-data', '主数据', 'detailslayout'],
  ['master-index', '主索引', 'find'],
  ['patient-360', '患者360', 'user'],
  ['referral', '双向转诊', 'group'],
  ['open-platform', '开放平台', 'detailslayout'],
  ['om-system', '综管系统', 'folder'],
  ['data-model', '数据模型', 'image'],
  ['data-collect', '数据采集', 'hierarchy'],
];

const menuTree: BackendMenuNode[] = topMenus.map(([id, title, icon], index) => ({
  caiDanId: id,
  caiDanLx: 1,
  caiDanMc: title,
  shangJiCdId: null,
  shunXuHao: index + 1,
  tuPianMc: icon,
  children: [
    {
      caiDanId: `${id}-leaf`,
      caiDanLx: 2,
      caiDanMc: `${title}功能`,
      shangJiCdId: id,
      shunXuHao: 1,
      gongNengBm: `${id.toUpperCase()}_LEAF`,
      ruKouDz: `/biz-base/sys/${id}`,
    },
  ],
}));

test.beforeEach(async ({ page }) => {
  mkdirSync(screenshotDir, { recursive: true });
  await mockBackend(page);
  await installLoggedInSession(page);
});

test('折叠态侧边菜单为图标在上、名称在下两行布局', async ({ page }) => {
  // 冷启动时 vite 首次转换 DevExtreme 模块图较慢，放宽首屏断言与用例超时
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1262, height: 888 });
  await page.goto('/');
  await expect(page.getByText('区域医共体数据治理平台')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('button', { name: '数据采集' })).toBeVisible();

  const sidebar = page.locator('.side-menu');
  await expect(sidebar).toHaveClass(/side-menu--collapsed/);

  const navBox = await page.locator('.side-menu__nav').boundingBox();
  expect(navBox).not.toBeNull();

  // 优化后规格：栏宽 63px、图标 20px、文字 12px/行高 18px、图标与文字垂直间距 3px、水平居中、项间距 8px
  expect(navBox!.width).toBeGreaterThanOrEqual(62);
  expect(navBox!.width).toBeLessThanOrEqual(64);

  const items = page.locator('.side-menu__item');
  const itemCount = await items.count();
  expect(itemCount).toBeGreaterThanOrEqual(12);

  let prevItemBottom: number | null = null;
  for (let i = 0; i < itemCount; i += 1) {
    const item = items.nth(i);
    const itemBox = await item.boundingBox();
    const iconBox = await item.locator('.side-menu__item-icon').boundingBox();
    const label = item.locator('.side-menu__item-label');
    const labelBox = await label.boundingBox();
    expect(iconBox, `item ${i} icon visible`).not.toBeNull();
    expect(labelBox, `item ${i} label visible`).not.toBeNull();
    if (!iconBox || !labelBox || !itemBox || !navBox) continue;

    // 图标在上、名称在下，垂直间距 3px
    expect(labelBox.y).toBeGreaterThan(iconBox.y);
    expect(Math.abs(labelBox.y - (iconBox.y + iconBox.height) - 3)).toBeLessThanOrEqual(1);

    // 图标大小 20x20，文字大小 12px / 行高 18px
    expect(Math.abs(iconBox.width - 20)).toBeLessThanOrEqual(1);
    expect(Math.abs(iconBox.height - 20)).toBeLessThanOrEqual(1);
    await expect(label).toHaveCSS('font-size', '12px');
    await expect(label).toHaveCSS('line-height', '18px');

    // 图标渲染为内联 Remix SVG（fill 跟随 currentColor）
    const iconTag = await item.locator('.side-menu__item-icon').evaluate((el) => el.tagName.toLowerCase());
    expect(iconTag, `item ${i} icon is inline svg`).toBe('svg');

    // 图标在栏内水平居中（距左缘约 (63-20)/2 = 21.5px）
    expect(Math.abs(iconBox.x - navBox.x - 21.5)).toBeLessThanOrEqual(1.5);

    // 名称完整落在导航宽度内，不被横向裁切
    expect(labelBox.x).toBeGreaterThanOrEqual(navBox.x - 0.5);
    expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(navBox.x + navBox.width + 0.5);

    // 项间距 8px（比云效 16px 紧凑，保证一屏放全）；跨分组时中间多一条分隔线（无上下 margin，仅线宽 1px）
    if (prevItemBottom !== null) {
      const hasDividerBefore = await item.evaluate(
        (el) => el.previousElementSibling?.classList.contains('side-menu__section') ?? false,
      );
      const expectedGap = hasDividerBefore ? 9 : 8;
      expect(Math.abs(itemBox.y - prevItemBottom - expectedGap)).toBeLessThanOrEqual(1);
    }
    prevItemBottom = itemBox.y + itemBox.height;
  }

  // 首项内容顶部间距 ≈ 20px（nav 12px + margin 4px + 项上内边距 4px），与项间内容间距（6px 下 + 8px margin + 4px 上 ≈ 18px）视觉一致
  const firstIconBox = await items.first().locator('.side-menu__item-icon').boundingBox();
  expect(firstIconBox).not.toBeNull();
  if (firstIconBox) {
    expect(Math.abs(firstIconBox.y - navBox!.y - 20)).toBeLessThanOrEqual(2);
  }

  // 折叠态分组小节不显示文字，渲染为细分隔线
  const section = page.locator('.side-menu__section').first();
  await expect(section).toHaveCSS('font-size', '0px');
  await expect(section).toHaveCSS('border-top-style', 'solid');

  // 常态：图标 Arco 冷灰 #4e5969，文字浅一档 #86909c（图标为视觉主体、文字次级）
  const normalItem = page.getByRole('button', { name: '系统管理' });
  await expect(normalItem).toHaveCSS('color', 'rgb(78, 89, 105)');
  await expect(normalItem.locator('.side-menu__item-label')).toHaveCSS('color', 'rgb(134, 144, 156)');

  // hover（非激活项）：无底衬，图标变主色蓝 #1677ff、文字加深为冷调近黑 #1d2129
  await normalItem.hover();
  await expect(normalItem).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(normalItem.locator('.side-menu__item-icon')).toHaveCSS('color', 'rgb(22, 119, 255)');
  await expect(normalItem.locator('.side-menu__item-label')).toHaveCSS('color', 'rgb(29, 33, 41)');
  await page.mouse.move(0, 0);

  await sidebar.screenshot({
    path: join(screenshotDir, 'side-menu-collapsed.png'),
  });
  await page.screenshot({
    path: join(screenshotDir, 'side-menu-collapsed-full.png'),
    fullPage: true,
  });

  // 激活/展开态：浅蓝圆角药丸底衬 + 蓝色图标，文字保持深灰近黑 #1d2129，无左侧竖条，字重 400
  await page.getByRole('button', { name: '系统管理' }).click();
  await expect(page.locator('.side-menu__flyout')).toBeVisible();
  const openItem = page.locator('.side-menu__item--open');
  await expect(openItem).toHaveCSS('background-color', 'rgb(230, 244, 255)');
  await expect(openItem).toHaveCSS('color', 'rgb(22, 119, 255)');
  await expect(openItem).toHaveCSS('font-weight', '400');
  await expect(openItem.locator('.side-menu__item-label')).toHaveCSS('color', 'rgb(29, 33, 41)');
  await sidebar.screenshot({
    path: join(screenshotDir, 'side-menu-collapsed-active.png'),
  });
});

test('暗色主题下折叠态侧边菜单图标文字可见', async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    window.localStorage.setItem('df-theme-mode', 'dark');
  });
  await page.setViewportSize({ width: 1262, height: 888 });
  await page.goto('/');
  await expect(page.getByText('区域医共体数据治理平台')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('button', { name: '数据采集' })).toBeVisible();

  const sidebar = page.locator('.side-menu');
  await expect(sidebar).toHaveClass(/side-menu--collapsed/);
  // 暗色侧栏底 #111827
  await expect(sidebar).toHaveCSS('background-color', 'rgb(17, 24, 39)');

  // 常态：图标 #aeb6c4、文字 #8a94a6，在暗底上清晰可辨
  const normalItem = page.getByRole('button', { name: '系统管理' });
  await expect(normalItem).toHaveCSS('color', 'rgb(174, 182, 196)');
  await expect(normalItem.locator('.side-menu__item-label')).toHaveCSS('color', 'rgb(138, 148, 166)');

  // hover（非激活项）：无底衬，图标变主色蓝 #1677ff（--df-primary 暗色不覆盖）、文字 rgba(255,255,255,0.85)
  await normalItem.hover();
  await expect(normalItem).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(normalItem.locator('.side-menu__item-icon')).toHaveCSS('color', 'rgb(22, 119, 255)');
  await expect(normalItem.locator('.side-menu__item-label')).toHaveCSS('color', 'rgba(255, 255, 255, 0.85)');
  await page.mouse.move(0, 0);

  await sidebar.screenshot({
    path: join(screenshotDir, 'side-menu-collapsed-dark.png'),
  });

  // 激活/展开态：半透明蓝药丸 + 亮蓝图标，文字 rgba(255,255,255,0.85)
  await page.getByRole('button', { name: '系统管理' }).click();
  await expect(page.locator('.side-menu__flyout')).toBeVisible();
  const openItem = page.locator('.side-menu__item--open');
  await expect(openItem).toHaveCSS('background-color', 'rgba(22, 119, 255, 0.2)');
  await expect(openItem).toHaveCSS('color', 'rgb(105, 180, 255)');
  await expect(openItem.locator('.side-menu__item-label')).toHaveCSS('color', 'rgba(255, 255, 255, 0.85)');
  await sidebar.screenshot({
    path: join(screenshotDir, 'side-menu-collapsed-dark-active.png'),
  });
});

test('全部菜单浮层搜索框图标内置在边框容器内', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1262, height: 888 });
  await page.goto('/');
  await expect(page.getByText('区域医共体数据治理平台')).toBeVisible({ timeout: 45_000 });

  await page.getByRole('button', { name: '全部菜单' }).click();
  const flyout = page.locator('.side-menu__flyout--all');
  await expect(flyout).toBeVisible();

  const searchBox = flyout.locator('.side-menu__all-search');
  const icon = searchBox.locator('.side-menu__search-icon');
  const input = searchBox.locator('.side-menu__search-input');
  await expect(searchBox).toBeVisible();

  // 容器即带边框的搜索框；放大镜图标与输入框都在框内，输入框自身无边框
  await expect(searchBox).toHaveCSS('border-top-style', 'solid');
  await expect(input).toHaveCSS('border-top-style', 'none');

  const boxBounds = await searchBox.boundingBox();
  const iconBounds = await icon.boundingBox();
  const inputBounds = await input.boundingBox();
  expect(boxBounds).not.toBeNull();
  expect(iconBounds).not.toBeNull();
  expect(inputBounds).not.toBeNull();
  if (boxBounds && iconBounds && inputBounds) {
    expect(iconBounds.x).toBeGreaterThanOrEqual(boxBounds.x - 0.5);
    expect(iconBounds.y).toBeGreaterThanOrEqual(boxBounds.y - 0.5);
    expect(iconBounds.x + iconBounds.width).toBeLessThanOrEqual(boxBounds.x + boxBounds.width + 0.5);
    expect(iconBounds.y + iconBounds.height).toBeLessThanOrEqual(boxBounds.y + boxBounds.height + 0.5);
    expect(inputBounds.x).toBeGreaterThanOrEqual(iconBounds.x + iconBounds.width - 0.5);
    expect(inputBounds.x + inputBounds.width).toBeLessThanOrEqual(boxBounds.x + boxBounds.width + 0.5);
  }

  // 聚焦时整体边框变主色（focus-within），而不是只有输入框变色
  await input.click();
  await expect(searchBox).toHaveCSS('border-color', 'rgb(22, 119, 255)');

  // 搜索过滤仍生效
  await input.fill('数据采集');
  await expect(flyout.locator('.side-menu__all-link', { hasText: '数据采集功能' })).toBeVisible();
  await expect(flyout.locator('.side-menu__all-link', { hasText: '系统管理功能' })).toHaveCount(0);

  await flyout.screenshot({
    path: join(screenshotDir, 'side-menu-all-search.png'),
  });
});

async function installLoggedInSession(page: Page) {
  const token = createJwt({
    sub: 'e2e-admin',
    userId: 'e2e-admin',
    userName: 'e2e-admin',
    zhenShiXm: 'E2E管理员',
    tenantId: '0',
    yiLiaoJgDm: 'H001',
    roles: ['admin'],
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  await page.addInitScript(({ accessToken }) => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem('df_sidebar_visible', 'false');
    window.sessionStorage.setItem('df_access_token', accessToken);
    window.sessionStorage.removeItem('devDebug');

    (window as unknown as { WebSocket: unknown }).WebSocket = class MockWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;

      readyState = MockWebSocket.CONNECTING;
      onopen: ((event: Event) => void) | null = null;
      onmessage: ((event: Event) => void) | null = null;
      onclose: ((event: Event) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;

      constructor(readonly url: string) {
        window.setTimeout(() => {
          this.readyState = MockWebSocket.OPEN;
          this.onopen?.(new Event('open'));
        }, 0);
      }

      send() {}

      close() {
        this.readyState = MockWebSocket.CLOSED;
        this.onclose?.(new Event('close'));
      }
    };
  }, { accessToken: token });
}

async function mockBackend(page: Page) {
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());

    if (
      url.pathname === '/df-ygt-biz-base/api/sys/caidan/my-menus'
      || url.pathname === '/df-ygt-biz-base/api/sys/caidan/tree'
    ) {
      await fulfillJson(route, menuTree);
      return;
    }

    if (url.pathname === '/system/dicts/batch') {
      await fulfillJson(route, {});
      return;
    }

    if (url.pathname === '/api/message/list' || url.pathname === '/api/todo/list') {
      await fulfillJson(route, []);
      return;
    }

    await route.continue();
  });
}

async function fulfillJson(route: Route, data: unknown) {
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      code: 200,
      data,
      error: null,
      msg: 'ok',
      requestId: 'e2e-request',
      timestamp: Date.now(),
    }),
  });
}

function createJwt(payload: Record<string, unknown>): string {
  const header = { alg: 'none', typ: 'JWT' };
  return `${base64Url(header)}.${base64Url(payload)}.e2e`;
}

function base64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/u, '');
}
