const { test, expect } = require('@playwright/test');

async function fixture(page, { legacyServer = false, cost = 2, kind = 'script', models, preferredConfigId, preferredParameters, quoteHandler, generateHandler, getHandler, shots, exportReady = false, exportHandler, budget = { used: 0, reserved: 0 } } = {}) {
  const state = { quotes: 0, submissions: 0, keyCalls: 0, errors: [], inputs: [], submittedIds: [], saves: 0, reads: 0, exports: [] };
  let project = { id: 'billing-fixture', revision: 1, candidates: [], pendingRequests: [], history: [], budget,
    plan: { title: '未命名短剧', story: '西游记', inputMode: 'idea', style: '绘本漫剧', duration: 60, step: 0,
      characters: [], scenes: [], shots: [], production: { provider: 'akool-maas', models: {} },
      settings: { subtitles: true, subtitleStyle: 'white', musicVolume: 18, resolution: '720p' }, frame: { ratio: '9:16', fit: 'contain', voiceVolume: 100 } } };
  if (kind !== 'script') Object.assign(project.plan, { step: kind === 'voice' ? 4 : 2, storyConfirmed: true, castConfirmed: true, shots: [{ id: 'opening', title: '海天与礁石', description: '海面与礁石', narration: '这片海', duration: 10, characterIds: [] }] });
  project.plan.production.models = preferredConfigId ? { [kind]: preferredConfigId } : {};
  project.plan.production.voiceParameters = preferredParameters;
  if (shots) project.plan.shots = shots.map(s => ({ description: '', ...s }));
  if (exportReady) {
    Object.assign(project.plan, { step: 4, storyConfirmed: true, castConfirmed: true, storyboardConfirmed: true,
      characters: [{ id: 'monkey', name: '石猴', description: '石猴' }],
      shots: [{ id: 'opening', title: '海天与礁石', description: '海边', narration: '', duration: 10, characterIds: ['monkey'], image: 'image-ready', video: 'video-ready' }],
    });
    project.plan.settings.subtitles = false;
    project.candidates = ['image', 'video'].map(kind => ({ id: kind + '-ready', projectId: project.id, kind, targetId: 'opening', source: 'upload', status: 'succeeded', url: 'https://media.example/ready.' + (kind === 'image' ? 'png' : 'mp4') }));
  }
  const quote = { id: 'quote-fixture', kind, count: 1, estimatedCost: cost, currency: 'credit', expiresAt: new Date(Date.now() + 300000).toISOString(), modelName: '测试制作模型', provider: 'akool-maas', items: [], warnings: [] };
  const baseURL = test.info().project.use.baseURL;
  page.on('pageerror', error => state.errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('portal-language', 'zh'));
  await page.context().addCookies([{ name: 'portal_csrf_token', value: 'isolated-billing-test', url: baseURL }]);
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== new URL(baseURL).origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    let data = {};
    if (url.pathname.includes('/api-keys')) { state.keyCalls++; data = []; }
    else if (url.pathname === '/api/v1/auth/refresh') data = { accessToken: 'fixture-token' };
    else if (url.pathname === '/api/v1/auth/me') data = { id: 'fixture-user', username: 'Fixture', role: 'user', status: 'active' };
    else if (url.pathname === '/api/v1/short-dramas/models') data = models || [{ configId: 'test-model', modelId: 'test-model', name: '测试制作模型', type: kind === 'script' ? 'textGenerate' : 'textToImage', provider: 'akool-maas', kinds: [kind], params: [] }];
    else if (url.pathname === '/api/v1/short-dramas/voices') data = { items: [{ id: 'voice-zh', name: '中文旁白', language: 'zh', model: 'tts' }], page: 1, hasMore: false };
    else if (url.pathname === '/api/v1/short-dramas/capabilities') data = { generationEnabled: true, createEnabled: true, exportEnabled: true, mp4: true, subtitles: true };
    else if (url.pathname === '/api/v1/short-dramas/billing-fixture/voice-timing') data = { projectId: project.id, revision: project.revision, voices: [] };
    else if (url.pathname === '/api/v1/short-dramas/billing-fixture/media-check') data = { projectId: project.id, revision: project.revision, entries: [] };
    else if (url.pathname === '/api/v1/short-dramas/billing-fixture/exports') {
      state.exports.push(request.postDataJSON());
      if (exportHandler) return exportHandler(route, state, project);
      data = { id: request.postDataJSON().requestId };
    }
    else if (url.pathname === '/api/v1/short-dramas/billing-fixture/quotes') {
      state.quotes++;
      state.inputs.push(request.postDataJSON());
      if (quoteHandler) return quoteHandler(route, state, quote);
      if (legacyServer) return route.fulfill({ status: 400, json: { code: 1009, message: '请先启用一个 API Key 作为生成凭证。' } });
      data = quote;
    } else if (url.pathname === '/api/v1/short-dramas/billing-fixture/generate') {
      state.submissions++;
      state.submittedIds.push(request.postDataJSON().quoteId);
      if (generateHandler) return generateHandler(route, state, project);
      project = { ...project, candidates: [{ id: 'unfunded-candidate', projectId: project.id, kind: 'script', targetId: 'project', source: 'model', status: 'failed', createdAt: new Date().toISOString(), error: '账号可用余额不足，此项需要 2 积分。请联系管理员补足账号余额后重试。' }] };
      data = project;
    } else if (url.pathname === '/api/v1/short-dramas/billing-fixture') {
      if (request.method() === 'PUT') { state.saves++; project = { ...project, plan: request.postDataJSON().plan, revision: project.revision + 1 }; }
      else { state.reads++; if (getHandler) return getHandler(route, state, project); }
      data = project;
    } else if (url.pathname === '/api/v1/notifications/unread-count') data = { count: 0 };
    else data = { items: [], total: 0 };
    return route.fulfill({ json: { code: 0, data } });
  });
  await page.goto('/short-dramas/billing-fixture');
  await expect(page.getByRole('button', { name: `任务 0 · 累计消费 ${budget.used} 积分`, exact: true })).toBeVisible();
  if (exportReady) return state;
  if (kind === 'voice') {
    await page.getByRole('tab', { name: '旁白配音', exact: true }).click();
  } else await page.getByRole('button', { name: kind === 'script' ? '帮我完善故事' : '制作一张画面', exact: true }).click();
  return state;
}

test('a signed-in creator can quote without API keys; confirmation explains insufficient account balance', async ({ page }) => {
  const state = await fixture(page);
  await expect(page.getByRole('button', { name: '开始制作 · 预计 2 积分', exact: true })).toBeEnabled();
  await expect(page.getByRole('dialog')).not.toContainText('预算');
  await expect(page.getByRole('dialog')).toContainText('最终按实际用量结算，可能高于或低于预估');
  expect(state.quotes).toBe(1); expect(state.submissions).toBe(0); expect(state.keyCalls).toBe(0);
  await page.getByRole('button', { name: /开始制作 · 预计/ }).click();
  await expect(page.locator('.sd-script-results')).toContainText('账号可用余额不足');
  await expect(page.getByRole('link', { name: '去配置生成凭证' })).toHaveCount(0);
  expect(state.submissions).toBe(1); expect(state.keyCalls).toBe(0); expect(state.errors).toEqual([]);
  await page.screenshot({ path: 'output/browser-billing-confirmation.png', fullPage: true });
});

test('a quote above a historical project budget remains available for account-funded generation', async ({ page }) => {
  const state = await fixture(page, { kind: 'image', cost: 58, budget: { limit: 100, used: 97.92, reserved: 0, remaining: 2.08 } });
  await expect(page.getByRole('button', { name: /开始制作 · 预计 58 积分/ })).toBeEnabled();
  await expect(page.getByRole('dialog')).not.toContainText('预算');
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0);
  expect(state.submissions).toBe(0); expect(state.keyCalls).toBe(0); expect(state.errors).toEqual([]);
  await page.screenshot({ path: 'output/account-funded-generation.png', fullPage: true });
  await page.getByRole('dialog').getByRole('button', { name: /开始制作 · 预计/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(state.submissions).toBe(1);
});

test('project controls show accumulated spending and offer no project budget setting', async ({ page }) => {
  const state = await fixture(page, { budget: { used: 12.34, reserved: 4 } });
  await page.getByRole('dialog').getByRole('button', { name: /取\s*消/ }).click();
  await page.getByRole('button', { name: '任务 0 · 累计消费 12.34 积分', exact: true }).click();
  const panel = page.getByRole('region', { name: '制作方案与消费', exact: true });
  await expect(panel).toContainText('累计消费 12.34 积分 · 待结算预估 4 积分');
  await panel.getByRole('button', { name: /制作方案与历史版本/ }).click();
  await expect(panel).not.toContainText('项目预算');
  await expect(panel.getByRole('spinbutton', { name: '项目预算上限' })).toHaveCount(0);
  expect(state.submissions).toBe(0); expect(state.errors).toEqual([]);
});

test('during a rolling update an old missing-key error never sends a creator to developer settings', async ({ page }) => {
  const state = await fixture(page, { legacyServer: true });
  await expect(page.getByRole('alert')).toContainText('生成服务暂时不可用');
  await expect(page.getByRole('dialog')).not.toContainText('API Key');
  await expect(page.getByRole('link', { name: '去配置生成凭证' })).toHaveCount(0);
  expect(state.submissions).toBe(0); expect(state.keyCalls).toBe(0); expect(state.errors).toEqual([]);
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 667 }]) {
  test(`image estimation needs one confirmation and keeps the footer visible at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const state = await fixture(page, { kind: 'image' });
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: /开始制作 · 预计 2 积分/ })).toBeEnabled();
    await expect(dialog.getByText('海天与礁石', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('combobox', { name: '制作配置', exact: true })).not.toBeVisible();
    await expect(dialog.getByText('仅使用文字描述', { exact: false })).not.toBeVisible();
    await expect(dialog).not.toContainText('查看本次消耗');
    const box = await dialog.boundingBox(), startBox = await dialog.getByRole('button', { name: /开始制作 · 预计/ }).boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(startBox.y + startBox.height).toBeLessThanOrEqual(viewport.height);
    await page.screenshot({ path: `output/simple-generation-${viewport.width}.png`, fullPage: true });
    await dialog.getByRole('button', { name: /取\s*消/ }).click();
    await expect(dialog).toHaveCount(0);
    expect(state.quotes).toBe(1); expect(state.submissions).toBe(0); expect(state.errors).toEqual([]);
  });
}

test('changing parameters invalidates pricing immediately and late estimates cannot replace the current price', async ({ page }) => {
  let releaseSlow;
  const slow = new Promise(resolve => { releaseSlow = resolve; });
  const models = [{ configId: 'image-model', modelId: 'image-model', name: '可调画面模型', type: 'textToImage', provider: 'akool-maas', kinds: ['image'], params: [{ name: 'quality', label: '画质', type: 'string', enum: ['标准', '精细', '超清'], default: '标准' }] }];
  const state = await fixture(page, { kind: 'image', models, preferredConfigId: 'image-model', quoteHandler: async (route, state, quote) => {
    const quality = state.inputs.at(-1).parameters.quality;
    if (quality === '精细') await slow;
    return route.fulfill({ json: { code: 0, data: { ...quote, id: quality || 'standard', estimatedCost: quality === '超清' ? 3 : quality === '精细' ? 99 : 2 } } });
  } });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: /开始制作 · 预计 2 积分/ })).toBeEnabled();
  await dialog.getByRole('button', { name: /更多设置/ }).click();
  const quality = dialog.getByRole('combobox', { name: '画质', exact: true });
  await quality.press('ArrowDown'); await page.locator('.ant-select-dropdown:visible').getByText('精细', { exact: true }).click();
  await expect(dialog.getByRole('button', { name: '开始制作', exact: true })).toBeDisabled();
  await expect.poll(() => state.quotes).toBe(2);
  await quality.press('ArrowDown'); await page.locator('.ant-select-dropdown:visible').getByText('超清', { exact: true }).click();
  await expect(dialog.getByRole('button', { name: /开始制作 · 预计 3 积分/ })).toBeEnabled();
  const response = page.waitForResponse(async r => r.url().endsWith('/quotes') && (await r.json()).data?.id === '精细');
  releaseSlow(); await response;
  await expect(dialog.getByRole('button', { name: /开始制作 · 预计 3 积分/ })).toBeEnabled();
  await dialog.getByRole('button', { name: /开始制作 · 预计/ }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.submittedIds).toEqual(['超清']); expect(state.quotes).toBe(3); expect(state.errors).toEqual([]);
});

test('a failed automatic estimate can be retried without creating a task', async ({ page }) => {
  const state = await fixture(page, { quoteHandler: (route, state, quote) => state.quotes === 1
    ? route.fulfill({ status: 503, json: { code: 1, message: '估价暂时不可用' } })
    : route.fulfill({ json: { code: 0, data: quote } }) });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('alert')).toContainText('估价暂时不可用');
  await expect(dialog.getByRole('button', { name: '开始制作', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: '重新估价', exact: true }).click();
  await expect(dialog.getByRole('button', { name: /开始制作 · 预计 2 积分/ })).toBeEnabled();
  expect(state.quotes).toBe(2); expect(state.submissions).toBe(0); expect(state.errors).toEqual([]);
});

test('an unused expired estimate refreshes before a creator can submit', async ({ page }) => {
  const state = await fixture(page, { quoteHandler: (route, state, quote) => route.fulfill({ json: { code: 0, data: { ...quote,
    id: state.quotes === 1 ? 'old-price' : 'fresh-price', estimatedCost: state.quotes === 1 ? 2 : 3,
    expiresAt: new Date(Date.now() + (state.quotes === 1 ? 1500 : 300000)).toISOString() } } }) });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: /开始制作 · 预计 2 积分/ })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: /开始制作 · 预计 3 积分/ })).toBeEnabled();
  expect(state.submissions).toBe(0);
  await dialog.getByRole('button', { name: /开始制作 · 预计/ }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.submittedIds).toEqual(['fresh-price']); expect(state.errors).toEqual([]);
});

test('rapid submit clicks and a network retry reuse the same request', async ({ page }) => {
  let releaseSubmit;
  const pending = new Promise(resolve => { releaseSubmit = resolve; });
  const state = await fixture(page, { generateHandler: async (route, state) => {
    if (state.submissions === 1) await pending;
    return route.fulfill({ status: 503, json: { code: 1, message: '提交结果尚未确认，请重试' } });
  } });
  const dialog = page.getByRole('dialog'), start = dialog.getByRole('button', { name: /开始制作 · 预计/ });
  await expect(start).toBeEnabled();
  await start.evaluate(button => { button.click(); button.click(); });
  await expect.poll(() => state.submissions).toBe(1);
  await expect(dialog.getByRole('button', { name: /取\s*消/ })).toBeDisabled();
  releaseSubmit();
  await expect(dialog.getByRole('alert')).toContainText('提交结果尚未确认');
  await start.click();
  await expect.poll(() => state.submissions).toBe(2);
  expect(state.submittedIds).toEqual(['quote-fixture', 'quote-fixture']); expect(state.quotes).toBe(1); expect(state.errors).toEqual([]);
});

test('required voice selection stays visible and saves once before automatic estimation', async ({ page }) => {
  const state = await fixture(page, { kind: 'voice', preferredConfigId: 'voice-model', models: [{ configId: 'voice-model', modelId: 'tts', name: '旁白模型', type: 'tts', provider: 'akool-openapi', kinds: ['voice'], params: [{ name: 'voice_id', type: 'string', required: true }] }] });
  const dialog = page.getByRole('region', { name: '旁白制作设置', exact: true });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(dialog).toContainText('请先选择旁白音色');
  await expect(dialog.getByRole('button', { name: '制作旁白', exact: true })).toBeDisabled();
  await dialog.getByRole('combobox', { name: '旁白音色', exact: true }).click();
  await page.locator('.ant-select-dropdown:visible').getByText('中文旁白 · zh', { exact: true }).click();
  await expect(dialog.getByRole('button', { name: /制作旁白 · 预计 2 积分/ })).toBeEnabled();
  expect(state.inputs[0].parameters.voice_id).toBe('voice-zh');
  expect(state.saves).toBe(1); expect(state.quotes).toBe(1); expect(state.submissions).toBe(0); expect(state.errors).toEqual([]);
});

test('a removed saved voice model falls back to an available model without reusing its old voice parameters', async ({ page }) => {
  const state = await fixture(page, { kind: 'voice', preferredConfigId: 'removed-cartesia', preferredParameters: { voice_id: 'cartesia-voice', speed: 1.8 }, models: [
    { configId: 'voice-model', modelId: 'tts', name: '可用旁白模型', type: 'tts', provider: 'akool-openapi', kinds: ['voice'], params: [{ name: 'voice_id', type: 'string', required: true }] },
  ] });
  const dialog = page.getByRole('region', { name: '旁白制作设置', exact: true });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(dialog).toContainText('原配音模型已不可用');
  await expect(dialog).toContainText('请先选择旁白音色');
  await expect(dialog.getByRole('button', { name: '制作旁白', exact: true })).toBeDisabled();
  expect(state.quotes).toBe(0);
  await dialog.getByRole('combobox', { name: '旁白音色', exact: true }).click();
  await page.locator('.ant-select-dropdown:visible').getByText('中文旁白 · zh', { exact: true }).click();
  await expect(dialog.getByRole('button', { name: /制作旁白 · 预计 2 积分/ })).toBeEnabled();
  expect(state.inputs).toEqual([{ kind: 'voice', targetIds: ['opening'], configId: 'voice-model', parameters: { voice_id: 'voice-zh' } }]);
  expect(state.submissions).toBe(0); expect(state.errors).toEqual([]);
});

test('a disabled MiniMax voice falls back to MaaS HD with named voices and an advanced custom ID', async ({ page }) => {
  const state = await fixture(page, { kind: 'voice', preferredConfigId: 'disabled-minimax', preferredParameters: { voice_id: 'old-voice', volume: 8 }, models: [
    { configId: 'openapi', modelId: 'tts', name: 'OpenAPI 配音', type: 'tts', provider: 'akool-openapi', kinds: ['voice'], params: [{ name: 'voice_id', type: 'string', required: true }] },
    { configId: 'maas-hd', modelId: 'minimax/speech-2.8-hd/text-to-speech', name: 'MiniMax Speech 2.8 HD · MaaS', type: 'tts', provider: 'akool-maas', kinds: ['voice'], params: [
      { name: 'voice_id', type: 'string', required: true, default: 'English_expressive_narrator', label: '音色 ID', ui_type: 'input' },
      { name: 'speed', type: 'number', default: 1, min: 0.5, max: 2, label: '语速' },
      { name: 'vol', type: 'number', default: 1, min: 0.1, max: 10, label: '生成音量' },
      { name: 'pitch', type: 'integer', default: 0, min: -12, max: 12, label: '音调' },
    ] },
  ] });
  const dialog = page.getByRole('region', { name: '旁白制作设置', exact: true });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(dialog.getByRole('combobox', { name: '旁白音色', exact: true })).toBeVisible();
  await expect(dialog).toContainText('表现力旁白（英语音色）');
  await expect(dialog.getByRole('textbox', { name: '音色 ID', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('link', { name: '前往官方试听' })).toHaveAttribute('href', 'https://www.minimax.io/audio');
  await expect(dialog.getByRole('button', { name: /制作旁白 · 预计 2 积分/ })).toBeEnabled();
  expect(state.inputs[0]).toMatchObject({ configId: 'maas-hd', parameters: {} });
  await dialog.getByRole('button', { name: /更多设置/ }).click();
  await expect(dialog).toContainText('MiniMax Speech 2.8 HD · MaaS');
  await dialog.getByRole('textbox', { name: '音色 ID', exact: true }).fill('fixture-custom-voice');
  await expect.poll(() => state.inputs.at(-1)?.parameters.voice_id).toBe('fixture-custom-voice');
  await expect(dialog.getByRole('spinbutton', { name: '语速', exact: true })).toBeVisible();
  await expect(dialog.getByRole('spinbutton', { name: '生成音量', exact: true })).toBeVisible();
  await expect(dialog.getByRole('spinbutton', { name: '音调', exact: true })).toBeVisible();
  expect(state.submissions).toBe(0); expect(state.errors).toEqual([]);
});

test('omitted references remain prominent even when all details are collapsed', async ({ page }) => {
  const state = await fixture(page, { kind: 'image', quoteHandler: (route, state, quote) => route.fulfill({ json: { code: 0, data: { ...quote, items: [{ targetId: 'opening', title: '海天与礁石', references: [], omittedReferences: [{ name: '石猴' }] }] } } }) });
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('未传入参考图：石猴');
  expect(state.submissions).toBe(0); expect(state.errors).toEqual([]);
});

test('a successful submission updates immediately; failed or slow polling cannot reopen it or overlap requests', async ({ page }) => {
  await page.clock.install();
  let releasePoll;
  const pending = new Promise(resolve => { releasePoll = resolve; });
  const state = await fixture(page, { kind: 'image', generateHandler: (route, state, project) => {
    state.snapshot = { ...project, budget: { used: 2, reserved: 2 }, candidates: [{ id: 'accepted-image', projectId: project.id, kind: 'image', targetId: 'opening', source: 'model', status: 'running', taskId: 'task-accepted', createdAt: new Date().toISOString() }] };
    return route.fulfill({ status: 201, json: { code: 0, data: state.snapshot } });
  }, getHandler: async (route, state, project) => {
    if (state.reads === 1) return route.fulfill({ json: { code: 0, data: project } });
    if (state.reads === 2) return route.abort('connectionreset');
    await pending;
    return route.fulfill({ json: { code: 0, data: { ...state.snapshot, candidates: state.snapshot.candidates.map(c => ({ ...c, status: 'failed', error: '测试终态' })) } } });
  } });
  try {
    await page.clock.runFor(350);
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: /开始制作 · 预计 2 积分/ })).toBeEnabled();
    await dialog.getByRole('button', { name: /开始制作 · 预计/ }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: '任务 1 · 累计消费 2 积分', exact: true })).toBeVisible();
    expect(state.reads).toBe(1); expect(state.submissions).toBe(1);
    await page.clock.runFor(3000);
    await expect(page.getByRole('alert')).toContainText('作品状态暂时无法更新');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.clock.runFor(3000);
    await expect.poll(() => state.reads).toBe(3);
    await page.getByRole('button', { name: '刷新状态', exact: true }).click();
    await page.clock.runFor(12000);
    expect(state.reads).toBe(3); expect(state.submissions).toBe(1);
    releasePoll();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '任务 0 · 累计消费 2 积分', exact: true })).toBeVisible();
    await page.clock.runFor(15000);
    expect(state.reads).toBe(3); expect(state.errors).toEqual([]);
  } finally { releasePoll(); }
});

test('a lost submission response explains uncertainty in Chinese and keeps the same quote for retry', async ({ page }) => {
  const state = await fixture(page, { generateHandler: route => route.abort('connectionreset') });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: /开始制作 · 预计 2 积分/ })).toBeEnabled();
  await dialog.getByRole('button', { name: /开始制作 · 预计/ }).click();
  await expect(dialog.getByRole('alert')).toContainText('提交连接中断，结果尚未确认');
  await expect(dialog.getByRole('alert')).not.toContainText('Unable to reach');
  await dialog.getByRole('button', { name: /开始制作 · 预计/ }).click();
  await expect.poll(() => state.submissions).toBe(2);
  expect(state.submittedIds).toEqual(['quote-fixture', 'quote-fixture']); expect(state.quotes).toBe(1); expect(state.errors).toEqual([]);
});

const inlineVoiceModels = [{ configId: 'maas-hd', modelId: 'minimax/speech-2.8-hd/text-to-speech', name: 'MiniMax Speech 2.8 HD', type: 'tts', provider: 'akool-maas', kinds: ['voice'], params: [
  { name: 'voice_id', type: 'string', required: true, default: 'English_expressive_narrator', label: '音色 ID' },
  { name: 'speed', type: 'number', default: 1, min: 0.5, max: 2, label: '语速' },
] }];

test('single narration quotes inline, invalidates changed text and submits only on a click', async ({ page }) => {
  let releaseQuote;
  const state = await fixture(page, { kind: 'voice', models: inlineVoiceModels, cost: 0.0003,
    quoteHandler: async (route, state, quote) => {
      if (state.quotes === 2) await new Promise(resolve => { releaseQuote = resolve; });
      return route.fulfill({ json: { code: 0, data: { ...quote, id: 'voice-quote-' + state.quotes, estimatedCost: state.quotes === 1 ? 0.0003 : 0.0006 } } });
    },
    generateHandler: (route, state, project) => route.fulfill({ json: { code: 0, data: { ...project, candidates: [{ id: 'voice-working', projectId: project.id, kind: 'voice', targetId: 'opening', source: 'model', status: 'running' }] } } }),
  });
  const panel = page.getByRole('region', { name: '旁白制作设置', exact: true });
  await expect(panel.getByRole('button', { name: '制作旁白 · 预计 0.0003 积分', exact: true })).toBeEnabled();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(state.submissions).toBe(0);
  await page.getByRole('textbox', { name: '旁白文字', exact: true }).fill('海风轻拂着礁石');
  await expect(panel.getByRole('button', { name: /制作旁白 · 预计/ })).toHaveCount(0);
  await expect.poll(() => typeof releaseQuote).toBe('function');
  expect(state.submissions).toBe(0);
  releaseQuote();
  await expect(panel.getByRole('button', { name: '制作旁白 · 预计 0.0006 积分', exact: true })).toBeEnabled();
  await panel.getByRole('button', { name: '制作旁白 · 预计 0.0006 积分', exact: true }).click();
  await expect.poll(() => state.submissions).toBe(1);
  await expect(panel.getByRole('button', { name: '旁白正在制作', exact: true })).toBeDisabled();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(state.submittedIds).toEqual(['voice-quote-2']); expect(state.errors).toEqual([]);
  await page.screenshot({ path: 'output/inline-voice-generation.png', fullPage: true });
});

test('batch narration confirms count, selected voice and total once without another settings form', async ({ page }) => {
  const state = await fixture(page, { kind: 'voice', models: inlineVoiceModels, cost: 0.001, shots: [
    { id: 'opening', title: '海天与礁石', narration: '这片海', duration: 10, characterIds: [] },
    { id: 'crack', title: '石上的裂缝', narration: '石头有了裂缝', duration: 10, characterIds: [] },
  ] });
  const panel = page.getByRole('region', { name: '旁白制作设置', exact: true });
  await expect(panel.getByRole('button', { name: /制作旁白 · 预计/ })).toBeEnabled();
  await panel.getByRole('combobox', { name: '旁白音色', exact: true }).focus();
  await panel.getByRole('combobox', { name: '旁白音色', exact: true }).press('ArrowDown');
  await page.locator('.ant-select-dropdown:visible').getByText('中文抒情旁白', { exact: true }).click();
  await page.getByRole('button', { name: '批量制作缺少的旁白', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('制作 2 条旁白 · 中文抒情旁白');
  await expect(dialog.getByRole('button', { name: '开始制作 · 预计 0.001 积分', exact: true })).toBeEnabled();
  await expect(dialog.getByRole('combobox')).toHaveCount(0);
  await expect(dialog).not.toContainText('参考图');
  expect(state.submissions).toBe(0);
  expect(state.inputs.at(-1)).toMatchObject({ kind: 'voice', targetIds: ['opening', 'crack'], parameters: { voice_id: 'Chinese (Mandarin)_Lyrical_Voice' } });
  await dialog.getByRole('button', { name: /开始制作 · 预计/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(state.submissions).toBe(1); expect(state.errors).toEqual([]);
});

test('ambiguous single voice submission keeps the same quote for a retry and locks duplicate clicks', async ({ page }) => {
  let releaseSubmission;
  const state = await fixture(page, { kind: 'voice', models: inlineVoiceModels,
    generateHandler: async (route, state, project) => {
      if (state.submissions === 1) { await new Promise(resolve => { releaseSubmission = resolve; }); return route.abort('failed'); }
      return route.fulfill({ json: { code: 0, data: { ...project, candidates: [{ id: 'voice-recovered', projectId: project.id, kind: 'voice', targetId: 'opening', source: 'model', status: 'running' }] } } });
    },
  });
  const panel = page.getByRole('region', { name: '旁白制作设置', exact: true });
  const start = panel.getByRole('button', { name: /制作旁白 · 预计 2 积分/ });
  await expect(start).toBeEnabled();
  await start.click();
  await expect.poll(() => typeof releaseSubmission).toBe('function');
  await expect(panel.getByRole('button', { name: /正在提交旁白…/ })).toBeDisabled();
  releaseSubmission();
  await expect(panel.getByRole('alert')).toContainText('结果尚未确认');
  await expect(start).toBeEnabled();
  await page.clock.install();
  await page.getByRole('tab', { name: '字幕', exact: true }).click();
  await page.getByRole('tab', { name: '旁白配音', exact: true }).click();
  await page.clock.fastForward(1000);
  await expect(start).toBeEnabled();
  await start.click();
  await expect(panel.getByRole('button', { name: '旁白正在制作', exact: true })).toBeDisabled();
  expect(state.submittedIds).toEqual(['quote-fixture', 'quote-fixture']);
  expect(state.quotes).toBe(1); expect(state.errors).toEqual([]);
});

test('blank narration never quotes or submits and narrow screens keep the inline controls usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page, { kind: 'voice', models: inlineVoiceModels, shots: [{ id: 'opening', title: '海天与礁石', narration: '', duration: 10, characterIds: [] }] });
  const panel = page.getByRole('region', { name: '旁白制作设置', exact: true });
  await expect(panel).toContainText('空台词保持静音');
  await expect(panel.getByRole('button', { name: '制作旁白', exact: true })).toBeDisabled();
  expect(state.quotes).toBe(0); expect(state.submissions).toBe(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: 'output/inline-voice-mobile.png', fullPage: true });
});

const independentVoiceShots = [
  { id: 'opening', title: '海天与礁石', narration: '这片海', duration: 10, characterIds: [] },
  { id: 'crack', title: '石上的裂缝', narration: '石头有了裂缝', duration: 10, characterIds: [] },
];
async function selectVoiceShot(page, title) {
  const select = page.getByRole('combobox', { name: '配音镜头', exact: true });
  await select.focus(); await select.press('ArrowDown');
  await page.locator('.ant-select-dropdown:visible').getByText(title, { exact: true }).click();
}

test('a slow narration submission stays with its shot while another shot can submit and retain its result', async ({ page }) => {
  let releaseFirst, firstResponse;
  const state = await fixture(page, { kind: 'voice', models: inlineVoiceModels, shots: independentVoiceShots,
    quoteHandler: (route, state, quote) => route.fulfill({ json: { code: 0, data: { ...quote, id: state.inputs.at(-1).targetIds[0] } } }),
    generateHandler: async (route, state, project) => {
      const targetId = route.request().postDataJSON().quoteId;
      const result = { ...project, candidates: [{ id: targetId + '-voice', kind: 'voice', targetId, source: 'model', status: 'running' }] };
      if (targetId === 'opening') { firstResponse = result; await new Promise(resolve => { releaseFirst = resolve; }); }
      return route.fulfill({ json: { code: 0, data: result } });
    },
  });
  const panel = page.getByRole('region', { name: '旁白制作设置', exact: true });
  const start = () => panel.getByRole('button', { name: /制作旁白 · 预计 2 积分/ });
  await expect(start()).toBeEnabled(); await start().click();
  await expect.poll(() => typeof releaseFirst).toBe('function');
  await expect(panel.getByRole('button', { name: /正在提交旁白…/ })).toBeDisabled();
  await selectVoiceShot(page, '2. 石上的裂缝');
  await expect(start()).toBeEnabled();
  // Saving the second shot advances the project revision while the first reply is pending.
  await page.getByRole('textbox', { name: '旁白文字', exact: true }).fill('石头的裂缝越来越长');
  await expect.poll(() => state.quotes).toBe(3);
  await expect(start()).toBeEnabled(); await start().click();
  await expect(panel.getByRole('button', { name: '旁白正在制作', exact: true })).toBeDisabled();
  await selectVoiceShot(page, '1. 海天与礁石');
  await expect(panel.getByRole('button', { name: /正在提交旁白…/ })).toBeDisabled();
  expect(state.quotes).toBe(3); expect(firstResponse.revision).toBeLessThan(state.saves + 1);
  releaseFirst();
  await expect(panel.getByRole('button', { name: '旁白正在制作', exact: true })).toBeDisabled();
  await selectVoiceShot(page, '2. 石上的裂缝');
  await expect(page.getByRole('textbox', { name: '旁白文字', exact: true })).toHaveValue('石头的裂缝越来越长');
  await expect(panel.getByRole('button', { name: '旁白正在制作', exact: true })).toBeDisabled();
  expect(state.submittedIds).toEqual(['opening', 'crack']); expect(state.errors).toEqual([]);
});

test('an uncertain narration can be retried with the original request after switching shots', async ({ page }) => {
  const state = await fixture(page, { kind: 'voice', models: inlineVoiceModels, shots: independentVoiceShots,
    quoteHandler: (route, state, quote) => route.fulfill({ json: { code: 0, data: { ...quote, id: state.inputs.at(-1).targetIds[0] } } }),
    generateHandler: (route, state, project) => state.submissions === 1 ? route.abort('failed') : route.fulfill({ json: { code: 0, data: { ...project, candidates: [{ id: 'voice-retried', kind: 'voice', targetId: 'opening', source: 'model', status: 'running' }] } } }),
  });
  const panel = page.getByRole('region', { name: '旁白制作设置', exact: true });
  const start = panel.getByRole('button', { name: /制作旁白 · 预计 2 积分/ });
  await expect(start).toBeEnabled(); await start.click();
  await expect(panel.getByRole('alert')).toContainText('结果尚未确认');
  await selectVoiceShot(page, '2. 石上的裂缝');
  await expect(start).toBeEnabled(); await expect(panel.getByRole('alert')).toHaveCount(0);
  await page.getByRole('textbox', { name: '旁白文字', exact: true }).fill('另一个镜头的新台词');
  await expect.poll(() => state.quotes).toBe(3); await expect(start).toBeEnabled();
  await panel.getByRole('combobox', { name: '旁白音色', exact: true }).focus();
  await panel.getByRole('combobox', { name: '旁白音色', exact: true }).press('ArrowDown');
  await page.locator('.ant-select-dropdown:visible').getByText('中文抒情旁白', { exact: true }).click();
  await expect.poll(() => state.quotes).toBe(4); await expect(start).toBeEnabled();
  await selectVoiceShot(page, '1. 海天与礁石');
  await expect(panel.getByRole('alert')).toContainText('结果尚未确认');
  await expect(start).toBeEnabled(); await start.click();
  await expect(panel.getByRole('button', { name: '旁白正在制作', exact: true })).toBeDisabled();
  expect(state.submittedIds).toEqual(['opening', 'opening']); expect(state.quotes).toBe(4); expect(state.errors).toEqual([]);
});

test('switching away from a slow estimate cancels it without blocking the next shot or replacing its price', async ({ page }) => {
  let slowRequest;
  const state = await fixture(page, { kind: 'voice', models: inlineVoiceModels, shots: independentVoiceShots,
    quoteHandler: async (route, state, quote) => {
      const targetId = state.inputs.at(-1).targetIds[0];
      if (targetId === 'opening') { slowRequest = route.request(); return; }
      return route.fulfill({ json: { code: 0, data: { ...quote, id: targetId, estimatedCost: 0.0007 } } });
    },
  });
  await expect.poll(() => !!slowRequest).toBe(true);
  const canceled = page.waitForEvent('requestfailed', r => r === slowRequest);
  await selectVoiceShot(page, '2. 石上的裂缝'); await canceled;
  const panel = page.getByRole('region', { name: '旁白制作设置', exact: true });
  await expect(panel.getByRole('button', { name: '制作旁白 · 预计 0.0007 积分', exact: true })).toBeEnabled();
  await expect(panel.getByRole('alert')).toHaveCount(0);
  expect(state.quotes).toBe(2); expect(state.submissions).toBe(0); expect(state.errors).toEqual([]);
});

test('an unchanged narration reuses its price after editing another shot', async ({ page }) => {
  const state = await fixture(page, { kind: 'voice', models: inlineVoiceModels, shots: independentVoiceShots,
    quoteHandler: (route, state, quote) => route.fulfill({ json: { code: 0, data: { ...quote, id: state.inputs.at(-1).targetIds[0], estimatedCost: state.inputs.at(-1).targetIds[0] === 'opening' ? 0.0003 : 0.0007 } } }),
  });
  const panel = page.getByRole('region', { name: '旁白制作设置', exact: true });
  await expect(panel.getByRole('button', { name: '制作旁白 · 预计 0.0003 积分', exact: true })).toBeEnabled();
  await selectVoiceShot(page, '2. 石上的裂缝');
  await expect(panel.getByRole('button', { name: '制作旁白 · 预计 0.0007 积分', exact: true })).toBeEnabled();
  await page.getByRole('textbox', { name: '旁白文字', exact: true }).fill('改写第二镜头的旁白');
  await expect.poll(() => state.quotes).toBe(3);
  await expect(panel.getByRole('button', { name: '制作旁白 · 预计 0.0007 积分', exact: true })).toBeEnabled();
  await selectVoiceShot(page, '1. 海天与礁石');
  await expect(panel.getByRole('button', { name: '制作旁白 · 预计 0.0003 积分', exact: true })).toBeEnabled();
  await page.clock.install(); await page.clock.fastForward(1000);
  expect(state.quotes).toBe(3); expect(state.submissions).toBe(0); expect(state.errors).toEqual([]);
});

test('batch narration skips a shot with an uncertain local submission before polling catches up', async ({ page }) => {
  const state = await fixture(page, { kind: 'voice', models: inlineVoiceModels, shots: independentVoiceShots,
    generateHandler: route => route.abort('failed'),
  });
  const panel = page.getByRole('region', { name: '旁白制作设置', exact: true });
  await expect(panel.getByRole('button', { name: /制作旁白 · 预计/ })).toBeEnabled();
  await panel.getByRole('button', { name: /制作旁白 · 预计/ }).click();
  await expect(panel.getByRole('alert')).toContainText('结果尚未确认');
  await selectVoiceShot(page, '2. 石上的裂缝');
  await expect(panel.getByRole('button', { name: /制作旁白 · 预计/ })).toBeEnabled();
  await page.getByRole('button', { name: '批量制作缺少的旁白', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('制作 1 条旁白');
  await expect(dialog.getByRole('button', { name: /开始制作 · 预计/ })).toBeEnabled();
  expect(state.inputs.at(-1).targetIds).toEqual(['crack']);
  expect(state.submissions).toBe(1); expect(state.errors).toEqual([]);
});

test('an acknowledged export closes its dialog and shows the queued version before a slow project refresh', async ({ page }) => {
  let releaseRefresh, releaseExport;
  const state = await fixture(page, { exportReady: true,
    exportHandler: async route => {
      await new Promise(resolve => { releaseExport = resolve; });
      return route.fulfill({ json: { code: 0, data: { id: route.request().postDataJSON().requestId } } });
    },
    getHandler: async (route, state, project) => {
      if (state.exports.length) await new Promise(resolve => { releaseRefresh = resolve; });
      return route.fulfill({ json: { code: 0, data: project } });
    },
  });
  await page.getByRole('button', { name: '检查并导出新版本', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '准备好交出你的故事了吗？', exact: true });
  const confirm = dialog.getByRole('button', { name: /确认导出 MP4/ });
  await expect(confirm).toBeEnabled(); await confirm.click();
  await expect.poll(() => typeof releaseExport).toBe('function');
  await expect(confirm).toBeDisabled(); expect(state.exports).toHaveLength(1);
  releaseExport();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => typeof releaseRefresh).toBe('function');
  const versions = page.locator('.sd-export-result');
  await expect(versions).toContainText('成片版本 1');
  await expect(versions).toContainText('等待制作');
  expect(state.exports).toHaveLength(1); expect(state.errors).toEqual([]);
  // Even an older refresh without the new candidate cannot remove the acknowledgement.
  releaseRefresh();
  await expect(versions).toContainText('等待制作');
  await page.screenshot({ path: 'output/export-queued-immediate.png', fullPage: true });
});

test('an export connection failure keeps its request ID for retry and never creates a local phantom version', async ({ page }) => {
  const state = await fixture(page, { exportReady: true, exportHandler: (route, state) => state.exports.length === 1
    ? route.abort('failed') : route.fulfill({ json: { code: 0, data: { id: route.request().postDataJSON().requestId } } }),
  });
  await page.getByRole('button', { name: '检查并导出新版本', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '准备好交出你的故事了吗？', exact: true }), confirm = dialog.getByRole('button', { name: /确认导出 MP4/ });
  await expect(confirm).toBeEnabled(); await confirm.click();
  await expect.poll(() => state.exports.length).toBe(1); await expect(confirm).toBeEnabled();
  await expect(page.locator('.sd-export-result')).toHaveCount(0);
  await confirm.click(); await expect(dialog).toHaveCount(0);
  expect(state.exports).toHaveLength(2);
  expect(state.exports[0].requestId).toBe(state.exports[1].requestId);
  await expect(page.locator('.sd-export-result')).toContainText('等待制作');
  expect(state.errors).toEqual([]);
});
