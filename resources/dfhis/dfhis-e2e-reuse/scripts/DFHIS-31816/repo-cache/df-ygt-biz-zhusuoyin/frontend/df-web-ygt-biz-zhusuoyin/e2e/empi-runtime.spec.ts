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
  await expect(page.getByTestId('runtime-patients-page')).toBeVisible();
  await expect(page.getByText('主索引列表')).toBeVisible();
  await expect(page.getByText('E001')).toBeVisible();

  await page.getByPlaceholder('索引号、姓名、证件号、联系方式').fill('张三');
  await page.getByRole('button', { name: '查询' }).click();

  await expect.poll(() => requests.some((url) => url.includes('xingming=%E5%BC%A0%E4%B8%89'))).toBe(true);
});

test('opens patient360 from patient archive action in popup and loads APIs in order', async ({ page }) => {
  const calls: string[] = [];
  await mockPatient360Apis(page, calls);

  await page.goto('/empi-runtime/patients');
  await expect(page.getByTestId('runtime-patients-page')).toBeVisible();
  await page.getByRole('button', { name: '档案' }).click();

  await expect(page).toHaveURL(/\/empi-runtime\/patients$/);
  const patient360Frame = page.frameLocator('[data-testid="patient360-popup-frame"]');
  await expect(patient360Frame.locator('.patient360-page')).toBeVisible();
  await expect(page.locator('[data-testid="patient360-popup-frame"]')).toHaveAttribute('src', '/patient360?huanzhexxid=p1');
  await expect.poll(() => calls).toEqual(expect.arrayContaining([
    'identity:p1',
    'snapshot:p1',
    'encounter:p1',
    'panel:overview:p1',
  ]));

  expect(calls.indexOf('identity:p1')).toBeLessThan(calls.indexOf('snapshot:p1'));
  expect(calls.indexOf('snapshot:p1')).toBeLessThan(calls.indexOf('encounter:p1'));
  expect(calls.indexOf('encounter:p1')).toBeLessThan(calls.indexOf('panel:overview:p1'));
});

test('renders merge worklist and operation overview pages', async ({ page }) => {
  await page.goto('/empi-runtime/merge');
  await expect(page.getByTestId('runtime-merge-page')).toBeVisible();
  await expect(page.getByText('主索引合并')).toBeVisible();
  await expect(page.getByText('match-1')).toBeVisible();

  await page.goto('/empi-runtime/operations');
  await expect(page.getByTestId('runtime-operations-page')).toBeVisible();
  await expect(page.getByText('主索引操作记录')).toBeVisible();
  await expect(page.getByText('手动合并')).toBeVisible();

  await page.goto('/empi-runtime/overview');
  await expect(page.getByTestId('runtime-overview-page')).toBeVisible();
  await expect(page.getByText('居民主索引总数(个)')).toBeVisible();
  await expect(page.getByText('1,818')).toBeVisible();
});

async function mockRuntimeApis(page: Page): Promise<void> {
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
  if (path.endsWith('/patient-info/list')) {
    return pageResult([
      { huanzhexxid: 'p1', empino: 'E001', xingming: searchParams.get('xingming') || '张三', xingbiedm: 1, chushengrq: '19****01', zhengjianlx: '居民身份证', zhengjianhm: '33****18', shoujihm: '15****03', hebingbz: 1, zuofeibz: 0 },
    ], 1818);
  }
  if (path.endsWith('/patient-cross-index/list')) {
    return pageResult([{ huanzhejcsyid: 'c1', huanzhexxid: 'p1', yewuyumc: '医疗卫生', shujujimc: '居民健康档案', yewubrid: 'BR001', yiliaojgdm: 'JG001', yuanquid: 'YQ01' }], 1548);
  }
  if (path.endsWith('/match/list')) {
    return pageResult([{ pipeiid: 'match-1', empino: 'E001', xiangsidu: 92, hebinggzid: 'RULE_ID_CARD', chulibz: 0 }], 20);
  }
  if (path.endsWith('/match-detail/list')) {
    return pageResult([{ pipeimxid: 'match-detail-1', pipeiid: 'match-1', pipeiempino: 'E002', hebingbz: 0 }], 1);
  }
  if (path.endsWith('/operation-log/list')) {
    const type = Number(searchParams.get('caozuolx') || 3);
    return pageResult([{ caozuorzid: 'op-1', caozuolx: type, empino: 'E001', huanzhexxid: 'p1', yewubrid: 'BR001', guizeid: 'RULE_ID_CARD', caozuonr: '合并处理', chuangjianrenxm: '管理员', chuangjiansj: '2026-05-02 08:00:00' }], type === 2 ? 370 : 37);
  }
  if (path.endsWith('/operation-detail/list')) {
    return pageResult([{ caozuomxid: 'op-detail-1', caozuorzid: 'op-1', duixiangjslx: 2, yuanempino: 'E002', mubiaoempino: 'E001' }], 1);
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
