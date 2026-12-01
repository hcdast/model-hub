const { test, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const assetId = '11111111-1111-4111-8111-111111111111';
const accountId = '22222222-2222-4222-8222-222222222222';
const targetId = '33333333-3333-4333-8333-333333333333';

async function fixture(page, { unknown = false, configured = true, business = false } = {}) {
  const origin = new URL(test.info().project.use.baseURL).origin;
  const capability = { platform: 'douyin', configured, active: configured, directVideo: false, platformConfirm: configured, query: true, aiDirect: false, reason: configured ? '能力以授权为准' : '应用尚未配置' };
  if (business) Object.assign(capability, { queryMode: 'business', businessConnect: true, query: false });
  const account = { id: accountId, platform: 'douyin', nickname: '创作号', remark: '', scopes: ['user_info'], status: 'active', paused: false, capabilities: capability };
  const state = { posts: [], checks: [], confirmations: [], resolutions: [], retries: 0, resyncs: 0, businessConnections: 0, errors: [], unexpected: [] };
  if (unknown) state.posts.push({ id: randomUUID(), status: 'confirmed', revision: 1, createdAt: new Date().toISOString(), media: [], content: { title: '结果待核实的作品', aiGenerated: true }, targets: [{ id: targetId, postId: '', accountId, platform: 'douyin', mode: 'direct', title: '已提交标题', timezone: 'Asia/Shanghai', status: 'unknown', scheduledAt: new Date().toISOString(), errorMessage: '提交结果未知，请核实平台作品' }] });
  await page.addInitScript(() => localStorage.setItem('portal-language', 'zh'));
  await page.context().addCookies([{ name: 'portal_csrf_token', value: 'social-fixture', url: origin }]);
  page.on('pageerror', error => state.errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace('/api/v1', ''), method = request.method();
    let data;
    if (path === '/auth/refresh') data = { accessToken: 'social-test-token' };
    else if (path === '/auth/me') data = { id: 'owner', username: '测试用户', role: 'user', status: 'active' };
    else if (path === '/notifications/unread-count') data = { count: 0 };
    else if (path === '/social/platforms') data = [capability, { ...capability, platform: 'kuaishou', configured: false, active: false, platformConfirm: false }];
    else if (path === '/social/accounts') data = configured ? [account] : [];
    else if (path.endsWith('/business-connection')) { state.businessConnections++; Object.assign(account, { businessStatus: 'active', businessScopes: ['video.data.bind'], businessExpiresAt: new Date(Date.now() + 86400000).toISOString() }); capability.query = true; data = account; }
    else if (path === '/workflow-assets') data = { items: [{ id: assetId, name: '待发布图片', kind: 'image', url: '/drama/cafe.jpg', mimeType: 'image/jpeg', source: 'drama-archive' }], total: 1, page: 1, pageSize: 50 };
    else if (path === '/social/analytics') data = { items: [], total: 0, page: 1, pageSize: 20 };
    else if (path === '/social/posts' && method === 'GET') data = { items: state.posts, total: state.posts.length, page: 1, pageSize: 20 };
    else if (path === '/social/posts' && method === 'POST') {
      const body = request.postDataJSON(); data = { id: randomUUID(), revision: 0, status: 'draft', content: body.content, draftTargets: body.targets, targets: [], media: [], createdAt: new Date().toISOString() }; state.posts.push(data);
    } else if (/\/posts\/[^/]+\/preflight$/.test(path)) {
      const body = request.postDataJSON(); state.checks.push(body); data = { revision: body.revision, ok: true, targets: body.targets.map(t => ({ ...t, ok: true, error: '' })), media: [{ name: '待发布图片', kind: 'image', width: 720, height: 1280, url: '/drama/cafe.jpg' }] };
    } else if (/\/posts\/[^/]+\/confirm$/.test(path)) {
      const body = request.postDataJSON(); state.confirmations.push({ body, key: request.headers()['idempotency-key'] });
      const post = state.posts.find(p => path.includes(p.id)); Object.assign(post, { status: 'confirmed', revision: 1, targets: body.targets.map(t => ({ ...t, id: targetId, platform: 'douyin', scheduledAt: new Date().toISOString(), status: 'awaiting_confirmation' })) }); data = post;
    } else if (path.endsWith('/platform-link')) data = { url: 'snssdk1128://openplatform/share?state=fixture-share-id', expiresAt: new Date(Date.now() + 300000).toISOString() };
    else if (path.endsWith('/resolve')) {
      state.resolutions.push(request.postDataJSON()); state.posts[0].targets[0].status = 'published'; data = { id: targetId };
    } else if (path.endsWith('/retry')) { state.retries++; data = {}; }
    else if (path.endsWith('/resync')) { state.resyncs++; data = {}; }
    else if (path.endsWith('/details')) data = { attempts: [{ stage: 'submit', result: 'failure', code: 'RESULT_UNKNOWN', createdAt: new Date().toISOString() }], metrics: [] };
    else if (/\/posts\/[^/]+$/.test(path) && method === 'PATCH') {
      const body = request.postDataJSON(); const post = state.posts.find(p => path.endsWith(p.id)); Object.assign(post, { content: body.content, draftTargets: body.targets, revision: post.revision + 1 }); data = post;
    } else { state.unexpected.push(`${method} ${path}`); data = {}; }
    return route.fulfill({ json: { code: 0, message: 'Success', data } });
  });
  return state;
}

test('从素材进入、按账号预览确认，并明确提示平台手动投稿', async ({ page }) => {
  const state = await fixture(page);
  await page.goto(`/social?assetId=${assetId}`);
  const editor = page.getByRole('dialog', { name: '编辑发布内容' });
  await expect(editor.locator('.ant-select-selection-item').filter({ hasText: '待发布图片' })).toBeVisible();
  await editor.locator('textarea').first().fill('我的创作 #自然推广');
  await editor.getByRole('checkbox', { name: '抖音 · 创作号' }).check();
  await editor.getByLabel('创作号 标题').fill('抖音账号专属标题');
  await editor.getByRole('checkbox', { name: '我拥有素材、音乐和肖像等必要使用权' }).check();
  await editor.getByRole('checkbox', { name: '我会按平台要求声明 AI 内容，并保留必要标识' }).check();
  await page.screenshot({ path: 'output/social-publishing-editor.png', fullPage: true });
  await editor.getByRole('button', { name: '检查并预览' }).click();
  const preview = page.getByRole('dialog', { name: '确认发布内容' });
  await expect(preview).toContainText('抖音账号专属标题');
  await preview.getByRole('button', { name: '确认这些内容和账号' }).click();
  await expect(editor).not.toBeVisible();
  expect(state.confirmations).toHaveLength(1);
  expect(state.confirmations[0]).toMatchObject({ body: { accepted: true, targets: [{ accountId, mode: 'platform_confirm', title: '抖音账号专属标题' }] } });
  expect(state.confirmations[0].key).toMatch(/^[a-f0-9-]{36}$/);
  await page.getByRole('button', { name: '前往平台确认', exact: true }).click();
  const platform = page.getByRole('dialog', { name: '使用抖音扫码并确认发布' });
  await expect(platform).toContainText('打开二维码不会标记为已发布');
  await expect(platform.getByRole('link', { name: '在手机上打开抖音' })).toHaveAttribute('href', /snssdk1128:\/\//);
  await platform.getByRole('button', { name: /完\s*成/ }).click();
  await expect(page.getByText('待前往平台确认', { exact: true })).toBeVisible();
  expect(state.errors).toEqual([]); expect(state.unexpected).toEqual([]);
});

test('unknown 不开放重发，核实作品后更新单个目标', async ({ page }) => {
  const state = await fixture(page, { unknown: true });
  await page.goto('/social');
  await expect(page.getByText('结果待核实', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '重新确认并重试' })).toHaveCount(0);
  await page.getByRole('button', { name: '核实作品' }).click();
  const modal = page.getByRole('dialog', { name: '核实平台作品' });
  await modal.getByPlaceholder('平台作品 ID').fill('verified-work');
  await modal.getByRole('button', { name: /确.*定/ }).click();
  await expect(page.getByText('已发布', { exact: true })).toBeVisible();
  expect(state.resolutions).toEqual([{ remoteId: 'verified-work' }]); expect(state.retries).toBe(0);
  expect(state.errors).toEqual([]); expect(state.unexpected).toEqual([]);
});

test('未配置平台禁用绑定，手机页面保持可操作', async ({ page }) => {
  const state = await fixture(page, { configured: false });
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto('/social?tab=accounts');
  const bind = page.getByRole('button', { name: '绑定账号', exact: true });
  await expect(bind).toHaveCount(2); await expect(bind.nth(0)).toBeDisabled(); await expect(bind.nth(1)).toBeDisabled();
  await expect(page.getByText('尚未绑定账号', { exact: true })).toBeVisible();
  const width = await page.evaluate(() => ({ body: document.documentElement.scrollWidth, viewport: innerWidth }));
  expect(width.body).toBeLessThanOrEqual(width.viewport + 1);
  await page.screenshot({ path: 'output/social-publishing-mobile.png', fullPage: true });
  expect(state.errors).toEqual([]);
});

test('草稿重新打开保留目标账号、标题与素材', async ({ page }) => {
  const state = await fixture(page);
  state.posts.push({ id: randomUUID(), revision: 3, status: 'draft', content: { title: '保存的草稿', assetIds: [assetId], aiGenerated: true, rightsConfirmed: true, aiLabelConfirmed: true }, draftTargets: [{ accountId, mode: 'platform_confirm', title: '保留的账号标题', timezone: 'Asia/Shanghai' }], targets: [], media: [], createdAt: new Date().toISOString() });
  await page.goto('/social'); await page.getByRole('button', { name: '继续编辑' }).click();
  const editor = page.getByRole('dialog', { name: '编辑发布内容' });
  await expect(editor.getByLabel('创作号 标题')).toHaveValue('保留的账号标题');
  await expect(editor.getByRole('checkbox', { name: '抖音 · 创作号' })).toBeChecked();
  expect(state.errors).toEqual([]);
});

test('已受理作品提供同步数据，恢复同步不会调用重新发布', async ({ page }) => {
  const state = await fixture(page, { unknown: true });
  Object.assign(state.posts[0].targets[0], { status: 'processing', remoteId: 'accepted-work', errorMessage: '' });
  await page.goto('/social'); await page.getByRole('button', { name: '同步数据', exact: true }).click();
  await expect(page.getByText('已安排同步平台状态与数据', { exact: true })).toBeVisible();
  expect(state.resyncs).toBe(1); expect(state.retries).toBe(0);
  expect(state.errors).toEqual([]); expect(state.unexpected).toEqual([]);
});

test('经营数据连接须用户确认，完成后显示检查入口', async ({ page }) => {
  const state = await fixture(page, { business: true }); await page.goto('/social?tab=accounts');
  await page.getByRole('button', { name: '连接经营数据', exact: true }).click();
  await expect(page.getByText('首次连接前请先重新授权并确认数据权限。', { exact: true })).toBeVisible();
  expect(state.businessConnections).toBe(0);
  await page.getByRole('button', { name: /确.*定/ }).click();
  await expect(page.getByRole('button', { name: '检查经营权限', exact: true })).toBeVisible();
  expect(state.businessConnections).toBe(1); expect(state.errors).toEqual([]); expect(state.unexpected).toEqual([]);
});

for (const canWrite of [false, true]) test(`后台发布就绪、灰度与告警：${canWrite ? '可控制' : '只读'}`, async ({ page }) => {
  const writes = [], errors = [], unexpected = [];
  await page.addInitScript(canWrite => {
    localStorage.setItem('token', 'social-admin-fixture'); localStorage.setItem('username', '发布运营');
    localStorage.setItem('roles', '[]'); localStorage.setItem('menus', '["*"]');
    localStorage.setItem('permissions', JSON.stringify(canWrite ? ['social:read', 'social:update'] : ['social:read']));
  }, canWrite);
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== 'http://127.0.0.1:7334') return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const path = url.pathname.replace('/api/v1/admin', ''); let data;
    if (path === '/social') data = { items: [], total: 0, states: [], controls: [], platforms: [], queue: { waiting: 0 } };
    else if (path === '/social/readiness') data = {
      sampledAt: new Date().toISOString(), configurationReady: false, acceptanceComplete: false,
      rollout: { mode: 'allowlist', owners: 2, accounts: 1 },
      checks: [{ key: 'indexes', message: '数据库唯一索引', status: 'pass' }, { key: 'platform_acceptance', message: '真实平台发布验收', status: 'pending' }],
      platforms: [{ platform: 'douyin', boundAccounts: 1, verifiedPosts: 0 }],
      runtime: { sampledAt: new Date().toISOString(), workers: 1, issues: [{ key: 'unknown', platform: 'douyin', message: '存在提交结果不明的作品，请人工核实', count: 1, critical: true }] },
    };
    else if (path === '/social/controls') { writes.push(request.postDataJSON()); data = { key: 'global', paused: true }; }
    else if (path === '/menu') data = [];
    else if (path.startsWith('/in-app-notifications')) data = { items: [], total: 0, unreadCount: 0 };
    else { unexpected.push(path); data = {}; }
    await route.fulfill({ json: { code: 0, data } });
  });
  await page.goto('http://127.0.0.1:7334/social');
  await expect(page.getByText('上线就绪与灰度范围', { exact: true })).toBeVisible();
  await expect(page.getByText('白名单灰度', { exact: true })).toBeVisible();
  await expect(page.getByText('待真实验收', { exact: true })).toBeVisible();
  await expect(page.getByText(/存在提交结果不明的作品，请人工核实/)).toBeVisible();
  if (canWrite) {
    await page.getByRole('button', { name: '暂停 / 恢复发布' }).click();
    await page.getByRole('dialog', { name: '发布控制' }).getByRole('button', { name: /确.*定/ }).click();
    await expect(page.getByText('发布控制已更新', { exact: true })).toBeVisible();
    await expect(page.getByRole('dialog', { name: '发布控制' })).toBeHidden();
    expect(writes).toEqual([{ key: 'global', paused: true }]);
    await page.screenshot({ path: 'output/social-operations-readiness.png', fullPage: true });
  } else await expect(page.getByRole('button', { name: '暂停 / 恢复发布' })).toHaveCount(0);
  expect(errors).toEqual([]); expect(unexpected).toEqual([]);
});
