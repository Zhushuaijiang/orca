import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await mockRuntimeApis(page);
});

test('renders patient runtime list and sends search query', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/df-ygt-biz-zhusuoyin/api/empi/patient-info/list')) {
      requests.push(request.url());
    }
  });

  await page.goto('/empi-runtime/patients');
  // 首个渲染断言放宽到 45s：vite 冷启动转换实测波动 20-26s，默认 8s/放宽 20s 仍偶发超时
  await expect(page.getByTestId('runtime-patients-page')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText('E001')).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /索引号/ })).toBeVisible();
  const firstRowActions = page.locator('.df-layout-action-links').first();
  await expect(firstRowActions.getByRole('button')).toHaveText(['查看', '日志', '360视图', '注销']);
  // 设计反馈：操作列宽度适配四个操作按钮（标准 8px 间距下不溢出）
  await expect(firstRowActions.locator('..')).toHaveCSS('width', '168px');
  const cancelButton = firstRowActions.getByRole('button', { name: '注销' });
  await expect(cancelButton).toHaveClass(/df-layout-action-link--danger/);
  await expect(cancelButton).toHaveCSS('color', 'rgb(255, 77, 79)');

  await page.getByPlaceholder('索引号、姓名、证件号、联系方式').fill('张三');
  await page.getByRole('button', { name: '查询' }).click();

  await expect.poll(() => requests.some((url) => url.includes('xingming=%E5%BC%A0%E4%B8%89'))).toBe(true);
});

test('opens patient360 from patient archive action in popup and loads APIs in order', async ({ page }) => {
  const calls: string[] = [];
  await mockPatient360Apis(page, calls);

  await page.goto('/empi-runtime/patients');
  await expect(page.getByTestId('runtime-patients-page')).toBeVisible({ timeout: 45_000 });
  await page.getByRole('button', { name: '360视图' }).click();

  await expect(page).toHaveURL(/\/empi-runtime\/patients$/);
  await expect(page.getByTestId('patient360-popup-content')).toBeVisible();
  await expect(page.locator('.patient360-page')).toBeVisible();
  await expect.poll(() => calls).toEqual(expect.arrayContaining([
    'identity:p1',
    'snapshot:p1',
    'panel:overview:p1',
  ]));

  expect(calls.indexOf('identity:p1')).toBeLessThan(calls.indexOf('snapshot:p1'));
  expect(calls.indexOf('snapshot:p1')).toBeLessThan(calls.indexOf('panel:overview:p1'));
});

test('shows only detail address and code/name cross-index columns in patient detail popup', async ({ page }) => {
  await page.route('**/df-ygt-biz-base/api/org/jigou/list**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: [{ jiGouId: 'o1', jiGouMc: '巩留县人民医院', jiGouBzDm: 'JG001', zuoFeiBz: 0 }] }),
    });
  });

  await page.goto('/empi-runtime/patients');
  // 首个渲染断言放宽到 20s，规避 vite 冷启动转换慢导致的抖动
  await expect(page.getByTestId('runtime-patients-page')).toBeVisible({ timeout: 45_000 });
  await page.getByRole('button', { name: '查看' }).click();

  const popup = page.locator('.runtime-detail-popup--patient');
  await expect(popup).toBeVisible();
  await expect(page.getByText('患者主索引信息')).toBeVisible();

  // 设计反馈：患者信息 / 交叉索引 两个页签（日志页签已移除）
  const detailTabs = popup.locator('.runtime-detail-tabs button');
  await expect(detailTabs).toHaveText(['患者信息', '交叉索引']);

  // DFHIS-31866：地址只显示详细地址，不拼接省/市/区路径
  await expect(popup).toContainText('文一西路****1号');
  await expect(popup).not.toContainText('浙江省');
  await expect(popup).not.toContainText('杭州市');

  // 2026-08-31 设计反馈：交叉索引新增 主索引号/源系统/病人ID，医疗机构名称改名为 机构 并按"代码/名称"展示
  await detailTabs.filter({ hasText: '交叉索引' }).click();
  const crossIndex = popup.locator('.runtime-profile-cross-index');
  await expect(crossIndex.getByRole('columnheader', { name: '主索引号' })).toBeVisible();
  await expect(crossIndex.getByRole('columnheader', { name: '机构' })).toBeVisible();
  await expect(crossIndex.getByRole('columnheader', { name: '源系统' })).toBeVisible();
  await expect(crossIndex.getByRole('columnheader', { name: '数据集' })).toBeVisible();
  await expect(crossIndex.getByRole('columnheader', { name: '病人ID' })).toBeVisible();
  await expect(crossIndex.getByRole('columnheader', { name: '修改时间' })).toBeVisible();
  await expect(crossIndex.getByRole('columnheader', { name: '合并类型' })).toBeVisible();
  await expect(crossIndex).not.toContainText('交叉索引ID');
  await expect(crossIndex).not.toContainText('业务域');
  await expect(crossIndex).not.toContainText('院区ID');
  await expect(crossIndex).not.toContainText('同步批次');
  await expect(crossIndex).not.toContainText('医疗机构名称');
  await expect(crossIndex).toContainText('JG001/巩留县人民医院');
  await expect(crossIndex).toContainText('HIS/HIS系统');
  await expect(crossIndex).toContainText('JKDA/居民健康档案');
  await expect(crossIndex).toContainText('2026-07-10');

  // 操作列固定在右侧：横向滚到最右后 操作 表头仍停留在容器可视范围内
  await crossIndex.locator('.dx-datagrid-rowsview .dx-scrollable-container').evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  await expect.poll(async () => crossIndex.evaluate((root) => {
    const containerRect = root.getBoundingClientRect();
    return Array.from(root.querySelectorAll('td')).some((td) => {
      if (td.textContent?.trim() !== '操作') return false;
      const rect = td.getBoundingClientRect();
      return rect.width > 0 && rect.left >= containerRect.left - 1 && rect.right <= containerRect.right + 1;
    });
  })).toBe(true);

  // 交叉索引表不分页，不渲染分页栏
  await expect(crossIndex.locator('.dx-pager')).toHaveCount(0);

  // 回到患者信息页签再断言 label 规范与截图
  await detailTabs.filter({ hasText: '患者信息' }).click();

  // 设计反馈：查看态 footer 提供「编辑」+「关闭」
  const footer = popup.locator('.runtime-detail-popup__footer');
  await expect(footer.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
  const closeButton = footer.getByRole('button', { name: '关闭', exact: true });
  await expect(closeButton).toBeVisible();

  // 设计反馈：label 遵循表单字段规范（无背景色、600 字重、应用字体栈）
  const label = popup.locator('.runtime-profile-form__label').first();
  await expect(label).toHaveCSS('font-weight', '600');
  await expect(label).not.toHaveCSS('background-color', 'rgb(238, 243, 248)');

  // 设计反馈：分组标题同样不使用 hover 底色，仅加粗 + 下边框分隔
  const groupLabel = popup.locator('.runtime-profile-group__label').first();
  await expect(groupLabel).toHaveCSS('font-weight', '600');
  await expect(groupLabel).not.toHaveCSS('background-color', 'rgb(238, 243, 248)');

  // 设计反馈：信息区块改为分组卡片 + 无边框描述列表（单元格不再带网格线）
  await expect(label).toHaveCSS('border-bottom-style', 'none');
  await expect(label).toHaveCSS('border-right-style', 'none');
  const group = popup.locator('.runtime-profile-group').first();
  await expect(group).toHaveCSS('border-radius', '6px');

  await popup.screenshot({ path: 'test-results/dfhis-31866-patient-detail-popup.png' });

  // 「关闭」关闭弹窗
  await closeButton.click();
  await expect(popup).toBeHidden();
});

test('cross-index tab fills popup pane and keeps compact header', async ({ page }) => {
  await page.route('**/df-ygt-biz-base/api/org/jigou/list**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: [{ jiGouId: 'o1', jiGouMc: '巩留县人民医院', jiGouBzDm: 'JG001', zuoFeiBz: 0 }] }),
    });
  });
  // 后注册的路由优先生效：覆盖 beforeEach 里的交叉索引 mock，返回 5 行验证滚动
  await page.route('**/patient-cross-index/list**', async (route) => {
    const rows = Array.from({ length: 5 }, (_, index) => ({
      huanzhejcsyid: `c${index}`,
      huanzhexxid: 'p1',
      yewuyumc: '医疗卫生',
      shujujimc: '居民健康档案',
      yewubrid: `BR00${index}`,
      yiliaojgdm: 'JG001',
      yuanquid: 'YQ01',
      xiugaisj: '2026-07-10 12:30:00',
    }));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: pageResult(rows, 5) }),
    });
  });

  await page.goto('/empi-runtime/patients');
  await expect(page.getByTestId('runtime-patients-page')).toBeVisible({ timeout: 45_000 });
  await page.getByRole('button', { name: '查看' }).click();
  const popup = page.locator('.runtime-detail-popup--patient');
  await expect(popup).toBeVisible();
  await popup.locator('.runtime-detail-tabs button').filter({ hasText: '交叉索引' }).click();
  const crossIndex = popup.locator('.runtime-profile-cross-index');

  // 5 行数据全部渲染；页签形态下表格占满弹窗内容区，不再固定三行高度
  await expect(crossIndex.locator('.dx-data-row')).toHaveCount(5);
  const paneHeight = await crossIndex.evaluate((el) => el.getBoundingClientRect().height);
  expect(paneHeight).toBeGreaterThan(300);
  // 表头对齐页面级表格规范：紧凑行高（padding 4px 8px，实测 26.5~27px）+ muted 背景（#EEF3F8），与主列表一致
  const headerRow = crossIndex.locator('.dx-datagrid-headers .dx-header-row').first();
  const headerMetrics = await headerRow.evaluate((row) => {
    const td = row.querySelector('td');
    const cs = td ? getComputedStyle(td) : null;
    return { height: row.getBoundingClientRect().height, padding: cs?.padding, bg: cs?.backgroundColor };
  });
  expect(headerMetrics.height).toBeGreaterThanOrEqual(26);
  expect(headerMetrics.height).toBeLessThanOrEqual(27);
  expect(headerMetrics.padding).toBe('4px 8px');
  expect(headerMetrics.bg).toBe('rgb(238, 243, 248)');
  await crossIndex.screenshot({ path: 'test-results/cross-index-tab-pane.png' });
});

test('renders merge worklist and operation overview pages', async ({ page }) => {
  await page.goto('/empi-runtime/merge');
  await expect(page.getByTestId('runtime-merge-page')).toBeVisible({ timeout: 45_000 });
  await expect(page.locator('.runtime-search-bar__field--status').first().locator('input.dx-texteditor-input')).toHaveValue('未处理');
  await expect(page.getByText('E001')).toBeVisible();
  await expect(page.getByRole('button', { name: '比对' })).toBeVisible();
  await expect(page.getByRole('button', { name: '360视图' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /主索引/ })).toBeVisible();

  await page.goto('/empi-runtime/operations');
  await expect(page.getByTestId('runtime-operations-page')).toBeVisible();
  await expect(page.getByText('手动合并')).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /操作类型/ })).toBeVisible();

  await page.goto('/empi-runtime/overview');
  await expect(page.getByTestId('runtime-overview-page')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText('居民主索引总数(个)')).toBeVisible();
  await expect(page.getByText('1,818')).toBeVisible();
});

// 序号列口径回归：仅同组第一行（主行）显示组序号，候选行留空；
// DataGrid 单元格 overflow:hidden，禁止再用 translateY 位移做跨行合并视觉（会被裁剪）
test('merge group seq number renders only on the first row of the group', async ({ page }) => {
  // 后注册的路由优先生效：覆盖 beforeEach 里的 merge-page mock，返回 1 主 + 2 候选的 3 行组
  await page.route('**/match/merge-page**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 200,
        data: pageResult([{
          pipeiid: 'match-1',
          empino: 'E001',
          xiangsidu: 92,
          hebinggzid: 'RULE_ID_CARD',
          chulibz: 0,
          details: [
            { pipeimxid: 'md1', pipeiid: 'match-1', pipeiempino: 'E002', xiangsidu: 90, hebinggzid: 'GZ001', defenmx: '{"xingming":40,"shoujihm":30}' },
            { pipeimxid: 'md2', pipeiid: 'match-1', pipeiempino: 'E003', xiangsidu: 85, hebinggzid: 'GZ001', defenmx: '{"zhengjianhm":50}' },
          ],
          patients: {
            E001: { empino: 'E001', xingming: '主记录' },
            E002: { empino: 'E002', xingming: '候选二' },
            E003: { empino: 'E003', xingming: '候选三' },
          },
        }], 20),
      }),
    });
  });

  await page.goto('/empi-runtime/merge');
  await expect(page.getByTestId('runtime-merge-page')).toBeVisible({ timeout: 45_000 });
  const rows = page.locator('.runtime-table--merge .dx-datagrid-rowsview .dx-data-row');
  await expect(rows).toHaveCount(3);

  // 仅第一行显示序号，且无任何位移样式
  await expect(rows.nth(0).locator('td').first()).toHaveText('1');
  await expect(rows.nth(1).locator('td').first()).toHaveText('');
  await expect(rows.nth(2).locator('td').first()).toHaveText('');
  await expect(page.locator('.runtime-merge-seqno')).toHaveCount(0);

  // 按匹配规则标识（列序：序号/主索引/姓名/性别/出生日期/身份证号/联系电话）：
  // 候选 E002 命中 姓名+电话，E003 命中 身份证号，主行不标；标记只在文本上，不再加整格 class。
  await expect(rows.nth(1).locator('td').nth(2).locator('.runtime-merge-rule-mark')).toHaveText('候选二');
  await expect(rows.nth(1).locator('td').nth(6).locator('.runtime-merge-rule-mark')).toHaveText('-');
  await expect(rows.nth(1).locator('td').nth(4).locator('.runtime-merge-rule-mark')).toHaveCount(0);
  await expect(rows.nth(2).locator('td').nth(5).locator('.runtime-merge-rule-mark')).toHaveText('-');
  await expect(rows.nth(2).locator('td').nth(2).locator('.runtime-merge-rule-mark')).toHaveCount(0);
  await expect(page.locator('.runtime-merge-cell--rule')).toHaveCount(0);

  // 行样式回归系统默认：无左侧竖条、不加粗、主行底色不再覆盖（既非浅蓝也非绿色定制）
  const primaryFirstCell = rows.nth(0).locator('td').first();
  const primaryStyle = await primaryFirstCell.evaluate((el) => {
    const style = getComputedStyle(el);
    return { background: style.backgroundColor, boxShadow: style.boxShadow, fontWeight: style.fontWeight };
  });
  expect(primaryStyle.boxShadow).toBe('none');
  expect(primaryStyle.fontWeight).toBe('400');
  expect(primaryStyle.background).not.toBe('rgb(230, 244, 255)');
  // 规则命中字段只在文本上显示标记，避免整格背景和选中态混淆
  const ruleCell = rows.nth(1).locator('td').nth(2);
  await expect(ruleCell.locator('.runtime-merge-rule-mark')).toHaveText('候选二');
  const ruleCellBg = await ruleCell.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(ruleCellBg).not.toBe('rgb(230, 244, 255)');
  expect(ruleCellBg).not.toBe('rgb(246, 217, 162)');
  const ruleMarkStyle = await ruleCell.locator('.runtime-merge-rule-mark').evaluate((el) => {
    const style = getComputedStyle(el);
    return { background: style.backgroundColor, borderColor: style.borderTopColor, borderRadius: style.borderTopLeftRadius };
  });
  expect(ruleMarkStyle).toEqual({ background: 'rgb(255, 245, 221)', borderColor: 'rgb(217, 164, 65)', borderRadius: '4px' });
  // 行悬停时命中文本标记保持稳定，不回退为整格染色
  await rows.nth(1).hover();
  const ruleMarkStyleOnHover = await ruleCell.locator('.runtime-merge-rule-mark').evaluate((el) => {
    const style = getComputedStyle(el);
    return { background: style.backgroundColor, borderColor: style.borderTopColor };
  });
  expect(ruleMarkStyleOnHover).toEqual({ background: 'rgb(255, 245, 221)', borderColor: 'rgb(217, 164, 65)' });
});

// 比对弹窗底部按钮规范回归：必须使用 @df/ui DfButton（渲染为 .dx-button），不允许原生 button 自定义样式
test('merge compare popup footer actions use standard DfButton', async ({ page }) => {
  await page.setViewportSize({ width: 1063, height: 813 });

  await page.route('**/match/merge-page**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 200,
        data: pageResult([{
          pipeiid: 'match-1',
          empino: 'E001',
          xiangsidu: 92,
          hebinggzid: 'RULE_ID_CARD',
          chulibz: 0,
          details: [
            { pipeimxid: 'md1', pipeiid: 'match-1', pipeiempino: 'E002', xiangsidu: 90, hebinggzid: 'GZ001' },
          ],
          patients: {
            E001: { empino: 'E001', xingming: '主记录', chushengrq: '1985-01-01' },
            E002: { empino: 'E002', xingming: '候选记录', chushengrq: '1995-07-07' },
          },
        }], 1),
      }),
    });
  });

  await page.goto('/empi-runtime/merge');
  await expect(page.getByTestId('runtime-merge-page')).toBeVisible({ timeout: 45_000 });
  await page.getByLabel('选择候选 E002').check();
  await page.getByRole('button', { name: '比对' }).first().click();

  const rowActions = page.locator('.runtime-merge-compare__actions').first();
  await expect(rowActions).toBeVisible();
  await expect(rowActions.getByRole('button')).toHaveText(['主数据', '忽略', '暂不合并']);
  await expect(rowActions.getByRole('button', { name: '设为主数据', exact: false })).toHaveCSS('height', '24px');
  await expect(rowActions.getByRole('button', { name: '设为主数据', exact: false })).toHaveCSS('background-color', 'rgb(22, 119, 255)');
  await expect(rowActions.getByRole('button', { name: '设为主数据', exact: false })).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(rowActions.getByRole('button', { name: '忽略', exact: false })).toHaveCSS('background-color', 'rgb(255, 251, 230)');
  await expect(rowActions.getByRole('button', { name: '暂不合并', exact: false })).toHaveCSS('min-width', '44px');
  await expect(page.locator('.runtime-merge-compare__diff-badge')).toHaveCount(0);
  await expect(page.locator('td.runtime-merge-compare__diff').first()).toHaveCSS('color', 'rgb(255, 77, 79)');

  const footer = page.locator('.runtime-merge-compare-page__footer');
  await expect(footer).toBeVisible();
  // 上一个/下一个/取消/合并 全部是 DevExtreme 按钮（不合并已下线，由明细级"忽略"取代）
  await expect(footer.locator('.dx-button')).toHaveCount(4);
  await expect(footer.getByRole('button', { name: '合并', exact: true })).toHaveClass(/dx-button-default/);
  await expect(footer.getByRole('button', { name: '取消', exact: true })).toHaveClass(/dx-button-mode-outlined/);
  await expect(footer.getByRole('button', { name: '不合并', exact: true })).toHaveCount(0);
  // 原生自定义按钮类已移除
  await expect(page.locator('.runtime-merge-compare-page__button')).toHaveCount(0);
  await expect(page.locator('.runtime-merge-compare-page__back')).toHaveCount(0);
});

test('lays out tag config form fields with label left of control', async ({ page }, testInfo) => {
  await page.goto('/empi-runtime/tags');
  await page.getByRole('button', { name: '新增', exact: true }).click();
  const form = page.locator('form.patient-tag-page__rule-form');
  await expect(form).toBeVisible();
  await expect(page.locator('.patient-tag-page__rule-body > .patient-tag-page__editor-actions')).toBeVisible();

  const fields = form.locator('.patient-tag-page__editor-field');
  const fieldCount = await fields.count();
  expect(fieldCount).toBeGreaterThan(0);

  for (let index = 0; index < fieldCount; index += 1) {
    const field = fields.nth(index);
    const labelBox = await field.locator(':scope > span:first-child').boundingBox();
    const controlBox = await field
      .locator('input:visible, select, textarea, .patient-tag-page__icon-upload')
      .first()
      .boundingBox();
    if (!labelBox || !controlBox) {
      throw new Error(`field ${index} is missing label or control bounding box`);
    }
    expect(
      labelBox.x + labelBox.width,
      `field ${index} label should sit left of its control (label-right=${labelBox.x + labelBox.width}, control-left=${controlBox.x})`,
    ).toBeLessThanOrEqual(controlBox.x + 1);
  }

  await page.screenshot({ path: testInfo.outputPath('patient-tag-form-layout.png'), fullPage: true });
});

test('tag rule options drop SQL, offer 诊断, and footer actions align left', async ({ page }) => {
  await page.goto('/empi-runtime/tags');
  await page.getByRole('button', { name: '新增', exact: true }).click();
  const form = page.locator('form.patient-tag-page__rule-form');
  await expect(form).toBeVisible();

  const ruleField = form.locator('.patient-tag-page__editor-field', { hasText: '生成规则' });
  const ruleSelect = ruleField.locator('select');
  await expect(ruleSelect.locator('option')).toHaveText([
    '不自动生成',
    '年龄区间（实时计算）',
    '性别（实时计算）',
    '诊断',
  ]);

  // 切到年龄区间：出现年龄上下限字段
  await ruleSelect.selectOption('2');
  await expect(form.locator('.patient-tag-page__editor-field', { hasText: '年龄下限' })).toBeVisible();
  await expect(form.locator('.patient-tag-page__editor-field', { hasText: '年龄上限' })).toBeVisible();

  // 切到诊断：新增态不显示诊断映射区（先保存标签再配映射）
  await ruleSelect.selectOption('4');
  await expect(page.locator('.patient-tag-page__rule-section--mapping')).toHaveCount(0);

  // 底部按钮：新增态只有 新增/重置，靠左排列
  const actions = page.locator('.patient-tag-page__rule-body > .patient-tag-page__editor-actions');
  await expect(actions.getByRole('button')).toHaveText(['新增', '重置']);
  await expect(actions).toHaveCSS('justify-content', 'flex-start');
});

test('tag panel toolbar: voided toggle, icon refresh, single-row cards', async ({ page }, testInfo) => {
  await page.goto('/empi-runtime/tags');
  const panel = page.locator('.patient-tag-page__tag-panel');

  // 默认隐藏作废标签（首断言放宽超时，规避并行冷启动抖动）
  await expect(panel.locator('.patient-tag-page__tag-card')).toHaveCount(2, { timeout: 15_000 });
  await expect(panel.getByText('废弃标签')).toHaveCount(0);

  // 卡片两行结构：首行名称加粗；图片图标渲染 img 徽章，文字徽章按配置色打底
  const card = panel.locator('.patient-tag-page__tag-card').first();
  const badge = card.locator('.patient-tag-page__tag-card-icon');
  await expect(badge.locator('img.patient-tag-page__tag-card-icon-image')).toBeVisible();
  const textBadge = panel.locator('.patient-tag-page__tag-card').nth(1).locator('.patient-tag-page__tag-card-icon');
  await expect(textBadge).toHaveText('慢');
  await expect(textBadge).toHaveCSS('background-color', 'rgb(22, 119, 255)');
  await expect(card.locator('strong')).toHaveText('高血压患者');
  const cardBox = await card.boundingBox();
  expect(cardBox?.height).toBeLessThan(64);
  await expect(card.locator('strong')).toHaveCSS('font-weight', '600');

  // 刷新为图标按钮（只有图标、无文字），新增为文字按钮
  const toolbar = panel.locator('.patient-tag-page__tag-panel-toolbar');
  const refreshButton = toolbar.locator('.dx-button:has(.dx-icon-refresh)');
  await expect(refreshButton).toBeVisible();
  await expect(refreshButton.locator('.dx-button-text')).toHaveCount(0);
  await expect(toolbar.getByRole('button', { name: '新增', exact: true })).toBeVisible();

  // 勾选显示作废 → 列表出现作废标签并带“已作废”标记
  await panel.getByLabel('显示作废').check();
  await expect(panel.locator('.patient-tag-page__tag-card')).toHaveCount(3);
  await expect(panel.locator('.patient-tag-page__tag-card-status')).toHaveText('已作废');

  await page.screenshot({ path: testInfo.outputPath('patient-tag-panel.png'), fullPage: true });
});

test('diagnosis rule keeps footer pinned and aligns mapping section with form', async ({ page }, testInfo) => {
  await page.goto('/empi-runtime/tags');
  await page.locator('.patient-tag-page__tag-card', { hasText: '慢病标签' }).click();

  const form = page.locator('form.patient-tag-page__rule-form');
  const actions = page.locator('.patient-tag-page__rule-body > .patient-tag-page__editor-actions');
  const mapping = page.locator('.patient-tag-page__rule-section--mapping');
  await expect(mapping).toBeVisible();

  // 按钮栏钉在整个工作区底部（在诊断映射列表之下，底部间距不超过 12px）
  const bodyBox = await page.locator('.patient-tag-page__rule-body').boundingBox();
  const actionsBox = await actions.boundingBox();
  const mappingBox = await mapping.boundingBox();
  if (!bodyBox || !actionsBox || !mappingBox) throw new Error('bounding box missing');
  expect(bodyBox.y + bodyBox.height - (actionsBox.y + actionsBox.height)).toBeLessThanOrEqual(12);
  expect(actionsBox.y).toBeGreaterThanOrEqual(mappingBox.y + mappingBox.height - 1);

  // 诊断映射区与上方表单内容左边距一致
  const headBox = await mapping.locator('.patient-tag-page__rule-section-head').boundingBox();
  const fieldBox = await form.locator('.patient-tag-page__editor-field').first().boundingBox();
  if (!headBox || !fieldBox) throw new Error('mapping head or field bounding box missing');
  expect(Math.abs(headBox.x - fieldBox.x)).toBeLessThanOrEqual(1);

  await page.screenshot({ path: testInfo.outputPath('patient-tag-diagnosis-layout.png'), fullPage: true });
});

test('disabling a tag requires confirmation (cancel aborts, accept calls remove api)', async ({ page }) => {
  const removeCalls: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/patient-tag-config\/[^/]+\/remove/.test(request.url())) {
      removeCalls.push(request.url());
    }
  });

  await page.goto('/empi-runtime/tags');
  await page.locator('.patient-tag-page__tag-card', { hasText: '高血压患者' }).click();
  const disableButton = page.getByRole('button', { name: '停用', exact: true });
  await expect(disableButton).toBeVisible();
  // 危险操作按钮使用 danger 红色样式
  await expect(disableButton).toHaveClass(/dx-button-danger/);

  // 独立模式 showConfirm 回退到浏览器 confirm；Playwright 默认自动 dismiss → 取消路径
  await disableButton.click();
  await page.waitForTimeout(400);
  expect(removeCalls).toHaveLength(0);

  // 监听并接受确认框 → 调停用接口
  page.on('dialog', (dialog) => {
    void dialog.accept();
  });
  await disableButton.click();
  await expect.poll(() => removeCalls.length).toBe(1);
  expect(removeCalls[0]).toContain('/patient-tag-config/tag-1/remove');
});

async function mockRuntimeApis(page: Page): Promise<void> {
  // 独立运行时子应用会跨域加载 common-biz provider（localhost:8102）；
  // 本地未起 8102 dev server 时连接被拒绝会拖慢首屏挂载，按 patient360-lab-alert 口径 mock 掉
  await page.route('http://localhost:8102/src/provider/index.ts**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      headers: { 'access-control-allow-origin': '*' },
      body: [
        'const components = {};',
        "export const commonBizProvider = { name: 'empi-runtime-e2e', version: '1.0.0', components };",
        'export const registerCommonBizProvider = () => ({ components });',
      ].join('\n'),
    });
  });
  await page.route('**/df-ygt-biz-zhusuoyin/api/empi/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const body = responseByPath(path, url.searchParams);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: body }),
    });
  });
}

async function mockPatient360Apis(page: Page, calls: string[]): Promise<void> {
  await page.route('**/df-ygt-biz-zhusuoyin/api/patient360/**', async (route) => {
    const url = new URL(route.request().url());
    const body = patient360ResponseByPath(url.pathname, url.searchParams, calls);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 200, data: body }),
    });
  });
}

function patient360ResponseByPath(path: string, searchParams: URLSearchParams, calls: string[]) {
  if (path.endsWith('/config/runtime')) {
    calls.push('config');
    return patient360RuntimeConfig();
  }
  if (path.endsWith('/patient-identity/resolve')) {
    const patientId = searchParams.get('huanzhexxid') || '';
    calls.push(`identity:${patientId}`);
    return {
      patientId,
      huanzhexxid: patientId,
      empino: 'E001',
      matchType: 'patientInfoId',
      profile: { name: '张三', gender: '男' },
    };
  }
  if (path.endsWith('/patients/p1/snapshot')) {
    calls.push('snapshot:p1');
    return patient360Snapshot();
  }
  if (path.endsWith('/patients/p1/encounter-records')) {
    calls.push('encounter:p1');
    return {
      huanzhexxid: 'p1',
      sourceIndexes: [],
      outpatientRecords: [],
      inpatientRecords: [],
      checkupRecords: [],
      allRecords: [],
      counts: {},
    };
  }
  if (path.endsWith('/patients/p1/panels/overview')) {
    calls.push('panel:overview:p1');
    return {
      items: [],
      total: 0,
      pageNumber: 1,
      pageSize: 20,
    };
  }
  return {};
}

function responseByPath(path: string, searchParams: URLSearchParams) {
  if (path.includes('/patient-tag-diagnosis-mapping/')) {
    return [
      { biaoQianZdYsId: 'm1', biaoQianId: 'tag-3', icd10: 'O09', jibingmc: '妊娠监督', shuRuMa1: 'RSJD' },
      { biaoQianZdYsId: 'm2', biaoQianId: 'tag-3', icd10: 'O80', jibingmc: '分娩', shuRuMa1: 'FM' },
    ];
  }
  if (path.endsWith('/patient-tag-config/list')) {
    const includeVoided = searchParams.get('shiFouXsZf') === '1';
    const rows = [
      { biaoQianId: 'tag-1', biaoQianMc: '高血压患者', biaoQianFl: '慢性病', xianShiNr: '高', yanSe: '#ff4d4f', tuBiao: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', ziDongScGz: '0', diaoYueSpPz: 0, zuoFeiBz: 0, shunXuHao: 1 },
      { biaoQianId: 'tag-3', biaoQianMc: '慢病标签', biaoQianFl: '慢性病', xianShiNr: '慢', yanSe: '#1677ff', ziDongScGz: '4', diaoYueSpPz: 0, zuoFeiBz: 0, shunXuHao: 3 },
      { biaoQianId: 'tag-2', biaoQianMc: '废弃标签', biaoQianFl: '测试', xianShiNr: '废', yanSe: '#8c8c8c', ziDongScGz: '0', diaoYueSpPz: 0, zuoFeiBz: 1, shunXuHao: 2 },
    ];
    const visible = includeVoided ? rows : rows.filter((row) => !row.zuoFeiBz);
    return pageResult(visible, visible.length);
  }
  if (path.endsWith('/patient-info/list')) {
    return pageResult([
      { huanzhexxid: 'p1', empino: 'E001', xingming: searchParams.get('xingming') || '张三', xingbiedm: 1, chushengrq: '19****01', zhengjianlx: '居民身份证', zhengjianhm: '33****18', shoujihm: '15****03', hebingbz: 1, zuofeibz: 0 },
    ], 1818);
  }
  if (path.includes('/patient-info/')) {
    return {
      huanzhexxid: 'p1',
      empino: 'E001',
      xingming: '张三',
      xingbiemc: '男性',
      zhengjianlx: 'IDCARD',
      zhengjianhm: '33****18',
      shoujihm: '15****03',
      minzumc: '汉族',
      xianzhuzsfmc: '浙江省',
      xianzhuzsmc: '杭州市',
      xianzhuzxqmc: '西湖区',
      xianzhuzxxdz: '文一西路****1号',
      xiugaisj: '2026-07-10 12:30:00',
    };
  }
  if (path.endsWith('/patient-cross-index/list')) {
    return pageResult([{ huanzhejcsyid: 'c1', huanzhexxid: 'p1', empino: 'E001', yewuyumc: '医疗卫生', shujuji: 'JKDA', shujujimc: '居民健康档案', yewubrid: 'BR001', yiliaojgdm: 'JG001', source_system_code: 'HIS', source_system_name: 'HIS系统', yuanquid: 'YQ01', xiugaisj: '2026-07-10 12:30:00' }], 1548);
  }
  if (path.endsWith('/match/list')) {
    return pageResult([{ pipeiid: 'match-1', empino: 'E001', xiangsidu: 92, hebinggzid: 'RULE_ID_CARD', chulibz: 0 }], 20);
  }
  if (path.endsWith('/match/merge-page')) {
    return pageResult([{ pipeiid: 'match-1', mergeGroupId: 'match-1', empino: 'E001', xiangsidu: 92, hebinggzid: 'RULE_ID_CARD', chulibz: 0 }], 20);
  }
  if (path.endsWith('/match-detail/list')) {
    return pageResult([{ pipeimxid: 'match-detail-1', pipeiid: 'match-1', pipeiempino: 'E002', hebingbz: 0 }], 1);
  }
  if (path.endsWith('/operation-log/list')) {
    // 按 empino 查询：返回操作事件 + 字段修改事件（caozuolx=9）
    if (searchParams.get('empino')) {
      return pageResult([
        { caozuorzid: 'op-2', caozuolx: 9, empino: 'E001', huanzhexxid: 'p1', caozuonr: '修改 1 个字段：xingming', chuangjianrenxm: '主索引运行', chuangjiansj: '2026-08-28 09:00:00' },
        { caozuorzid: 'op-1', caozuolx: 3, empino: 'E001', huanzhexxid: 'p1', yewubrid: 'BR001', guizeid: 'RULE_ID_CARD', caozuonr: '合并处理', chuangjianrenxm: '管理员', chuangjiansj: '2026-05-02 08:00:00' },
      ], 2);
    }
    const type = Number(searchParams.get('caozuolx') || 3);
    return pageResult([{ caozuorzid: 'op-1', caozuolx: type, empino: 'E001', huanzhexxid: 'p1', yewubrid: 'BR001', guizeid: 'RULE_ID_CARD', caozuonr: '合并处理', chuangjianrenxm: '管理员', chuangjiansj: '2026-05-02 08:00:00' }], type === 2 ? 370 : 37);
  }
  if (path.endsWith('/operation-detail/list')) {
    // 字段修改事件的字段变更明细（duixiangjslx=5）
    if (searchParams.get('caozuorzid') === 'op-2') {
      return pageResult([{ caozuorzmxid: 'op-detail-2', caozuorzid: 'op-2', duixiangjslx: 5, ziduan: 'xingming', yuanzhi: '张三', xianzhi: '张三五' }], 1);
    }
    return pageResult([{ caozuorzmxid: 'op-detail-1', caozuorzid: 'op-1', duixiangjslx: 2, yuanempino: 'E002', mubiaoempino: 'E001' }], 1);
  }
  return pageResult([], 0);
}

function patient360RuntimeConfig() {
  return {
    pageCode: 'patient360',
    pageName: '患者360',
    defaultTab: 'overview',
    profileFields: [
      { key: 'name', label: '姓名', type: 'text', dataPath: 'profile.name', visible: true, orderNo: 10 },
    ],
    tabs: [
      { code: 'overview', label: '总览', componentCode: 'PatientOverviewPanel', visible: true, orderNo: 10 },
    ],
    modules: [
      { code: 'profile-summary', title: '患者综合身份档案', tabCode: 'overview', componentCode: 'ProfileSummaryModule', region: 'main', visible: true, orderNo: 10 },
    ],
    timelineEventTypes: [],
    detailSchemas: {},
  };
}

function patient360Snapshot() {
  return {
    schemaVersion: 'patient360.snapshot.v1',
    snapshotId: 'snapshot-p1',
    generatedAt: '2026-05-17T00:00:00+08:00',
    payloadMode: 'summary',
    patientId: 'p1',
    apiCatalog: {
      snapshot: {
        apiCode: 'snapshot',
        method: 'GET',
        url: '/api/patient360/patients/{patientId}/snapshot',
        loaded: true,
      },
    },
    patientKey: { patientId: 'p1', empiNo: 'E001' },
    profile: { name: '张三', gender: '男' },
    careContext: {},
    privacy: {},
    metrics: [],
    tags: [],
    risks: [],
    timelineEvents: [],
    panels: {
      overview: {},
      panelStates: {
        overview: {
          loaded: false,
          total: 0,
          pageNumber: 1,
          pageSize: 20,
          hasMore: false,
          api: {
            apiCode: 'panelOverview',
            method: 'GET',
            url: '/api/patient360/patients/{patientId}/panels/overview',
            params: { pageNumber: 1, pageSize: 20 },
            loaded: false,
          },
        },
      },
    },
    dataSources: [],
    dataQuality: { warnings: [] },
  };
}

function pageResult(items: Record<string, unknown>[], total: number) {
  return {
    items,
    total,
    pageNumber: 0,
    pageSize: 20,
  };
}
