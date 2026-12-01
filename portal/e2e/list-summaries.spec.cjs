const { test, expect } = require('@playwright/test');

const workflowId = '507f1f77bcf86cd799439011';
async function fixture(page) {
  const calls = { lists: [], histories: [], dramas: [], details: 0, errors: [] };
  const origin = new URL(test.info().project.use.baseURL).origin;
  await page.addInitScript(() => localStorage.setItem('portal-language', 'zh'));
  await page.context().addCookies([{ name: 'portal_csrf_token', value: 'summary-fixture', url: origin }]);
  page.on('pageerror', error => calls.errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    let data = { items: [], total: 0 };
    if (url.pathname.endsWith('/auth/refresh')) data = { accessToken: 'fixture-token' };
    else if (url.pathname.endsWith('/auth/me')) data = { id: 'owner', username: 'Fixture', role: 'user', status: 'active' };
    else if (url.pathname.endsWith('/unread-count')) data = { count: 0 };
    else if (url.pathname === '/api/v1/drama-studio/projects') {
      calls.dramas.push(Object.fromEntries(url.searchParams));
      data = [{ id: 'drama-card', title: '短剧卡片', episodeCount: 2, shotCount: 12, updatedAt: '2026-11-19T00:00:00Z' }];
    } else if (url.pathname === '/api/v1/workflows') {
      calls.lists.push(Object.fromEntries(url.searchParams));
      data = { items: [{ _id: workflowId, name: '列表工作流', status: 'draft', nodes: [{ id: 'a' }, { id: 'b' }], edges: [{ id: 'edge' }], updatedAt: new Date().toISOString() }], total: 1 };
    } else if (url.pathname === `/api/v1/workflows/${workflowId}`) {
      data = { _id: workflowId, name: '列表工作流', nodes: [{ id: 'a', type: 'input', position: { x: 0, y: 0 }, data: { label: '输入' } }], edges: [] };
    } else if (url.pathname === `/api/v1/workflows/${workflowId}/runs`) {
      calls.histories.push(Object.fromEntries(url.searchParams));
      data = { items: [{ runId: 'saved-run', workflowId, status: 'succeeded', createdAt: '2026-11-19T00:00:00Z' }], total: 1 };
    } else if (url.pathname === '/api/v1/workflows/runs/saved-run') {
      calls.details++;
      data = { runId: 'saved-run', workflowId, status: 'succeeded', nodeStates: [{ nodeId: 'a', status: 'succeeded', output: { text: '按需读取的完整输出' } }] };
    }
    return route.fulfill({ json: { code: 0, data } });
  });
  return calls;
}

test('workflow cards use summaries and debounce without a duplicate initial request', async ({ page }) => {
  const calls = await fixture(page);
  await page.goto('/works?type=workflow');
  await expect(page.getByText('列表工作流', { exact: true })).toBeVisible();
  // Wait beyond the search debounce, which previously issued a second initial load.
  await page.waitForTimeout(650);
  expect(calls.lists).toEqual([{ page: '1', pageSize: '12', view: 'summary' }]);
  await expect(page.getByText(/2\s*个?节点/, { exact: true })).toBeVisible();
  await page.getByPlaceholder('搜索工作流…').fill('工作流');
  await expect.poll(() => calls.lists.length).toBe(2);
  expect(calls.lists[1]).toMatchObject({ page: '1', view: 'summary', keyword: '工作流' });
  expect(calls.errors).toEqual([]);
});

test('run history loads summaries then fetches the selected output on demand', async ({ page }) => {
  const calls = await fixture(page);
  await page.goto(`/workflows/${workflowId}`);
  await page.locator('button').filter({ has: page.locator('.anticon-history') }).click();
  await expect(page.getByText('saved-run', { exact: true })).toBeVisible();
  expect(calls.histories).toEqual([{ page: '1', pageSize: '20', view: 'summary' }]);
  expect(calls.details).toBe(0);
  await page.getByRole('button', { name: '查看输出', exact: true }).click();
  await expect(page.getByText('按需读取的完整输出', { exact: true })).toBeVisible();
  expect(calls.details).toBe(1);
  expect(calls.errors).toEqual([]);
});

test('studio cards load compact summaries and retain continuation links without loading project details', async ({ page }) => {
  const calls = await fixture(page);
  const projectDetails = [];
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/v1/drama-studio/projects/')) projectDetails.push(request.url()); });
  await page.goto('/works?type=short-drama');
  await expect(page.getByText('短剧卡片', { exact: true })).toBeVisible();
  expect(calls.dramas).toEqual([{}]);
  await expect(page.locator('.studio-project-card')).toHaveAttribute('href', '/short-dramas/drama-card');
  await expect(page.locator('.studio-project-card')).toContainText('2 集 · 12 个镜头');
  expect(projectDetails).toEqual([]);
  expect(calls.errors).toEqual([]);
});
