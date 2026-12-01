const { test, expect } = require('@playwright/test');
require('ts-node').register({ transpileOnly: true, compilerOptions: { declaration: false } });
const { newProject, projectFromParse, applyCommands, semanticFingerprint } = require('../../src/drama-studio/studio.domain');
const { parseScript, parseModelAnalysis } = require('../../src/drama-studio/studio.parser');
const { quickAgentPlan } = require('../../src/drama-studio/studio.agent');
const {frameFingerprint}=require('../../src/drama-studio/studio-quality');
const { randomUUID } = require('node:crypto');
const sample = '第1集 午夜来信\n1-1 钟表铺 内 夜\n人物：林晚、陌生人\n林晚：“你终于来了。”\n陌生人：“时间不多了。”';
async function fixture(page, empty = false) {
  let project = empty ? newProject('空白工程') : projectFromParse(parseScript(sample), {}), draft, plan;
  const commands = [], paid = [], errors = [], candidates = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => localStorage.setItem('portal-language', 'zh'));
  await page.context().addCookies([{ name: 'portal_csrf_token', value: 'studio-isolated-test', url: 'http://127.0.0.1:7333' }]);
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname, body = request.postData() && request.headers()['content-type']?.includes('json') ? request.postDataJSON() : undefined;
    let data = {};
    if (path.endsWith('/auth/refresh')) data = { accessToken: 'studio-fixture' };
    else if (path.endsWith('/auth/me')) data = { id: 'studio-user', username: 'Studio', role: 'user', status: 'active' };
    else if (path === '/api/v1/drama-studio/projects' && request.method() === 'GET') data = [];
    else if (path === '/api/v1/drama-studio/projects' && body) { project = newProject(body.title, body.settings); data = project; }
    else if (path === '/api/v1/drama-studio/drafts') { draft = { id: randomUUID(), source: body.source, settings: body.settings, parsed: parseScript(body.source) }; data = draft; }
    else if (/\/drafts\/.+\/project$/.test(path)) { project = projectFromParse(draft.parsed, draft.settings); data = project; }
    else if (path.endsWith('/drama-studio/capabilities')) data = { mp4: false, reason: '测试环境未启用合成' };
    else if (path.endsWith('/drama-studio/models')) data = [{ configId: '012345678901234567890123', name: 'Fixture Image', type: 'textToImage', params: [] }, { configId: '012345678901234567890124', modelId:'minimax/speech-test', name:'Fixture Voice', type:'tts', available:true, params:[{name:'text',type:'string'}, {name:'voice_id',type:'string',default:'English_expressive_narrator'}, {name:'speed',type:'number',default:1}] }];
    else if (path.endsWith('/commands')) { commands.push(body); const next = applyCommands(project, body.commands); next.revision++; project = next; data = project; }
    else if (path.endsWith('/agent/apply')) { expect(semanticFingerprint(project)).toBe(plan.fingerprint); project = applyCommands(project, plan.commands); project.revision++; data = { project, generateNodeIds: [] }; }
    else if (path.endsWith('/agent')) { plan = quickAgentPlan(project, body.episodeId, body.selected, body.request); data = { plan }; }
    else if (path.endsWith('/quotes')) { paid.push('quote'); data = { id: randomUUID(), estimatedCost: 4, modelName: 'Fixture Image', expiresAt: new Date(Date.now() + 300000).toISOString(), items: body.nodeIds.map(nodeId => ({ nodeId, title: '角色候选', references: [] })), warnings: ['确认后才提交付费模型任务'] }; }
    else if (/\/quotes\/.+\/confirm$/.test(path)) { paid.push('confirm'); data = { candidateIds: [] }; }
    else if (/\/projects\/.+\/exports$/.test(path)) data = [];
    else if (/\/drama-studio\/projects\/.+$/.test(path)) data = { project, candidates };
    else if (path.endsWith('/notifications/unread-count')) data = { count: 0 };
    else data = { items: [], total: 0 };
    await route.fulfill({ json: { code: 0, message: 'Success', data } });
  });
  return { project: () => project, commands, paid, errors, candidates };
}

test('role casting loads official voices, previews samples, filters and saves a reusable audition', async ({ page }) => {
  const f=await fixture(page), requests=[]; let voiceUnavailable=true;
  await page.route('**/api/v1/drama-studio/models**', async route => {
    const url = new URL(route.request().url()); let data;
    if (url.pathname.endsWith('/voices')) { requests.push(url); if(voiceUnavailable) return route.fulfill({status:503,json:{code:503,message:'音色列表暂时不可用'}}); data={items:[{id:'akool-voice:fixture',name:'官方长者',model:'Akool Multilingual 3',language:'Chinese',gender:'Male',age:['Elderly'],style:['Calm'],scenario:['Drama'],preview:'https://media.example/sample.mp3'}],hasMore:url.searchParams.get('page')!=='2'}; }
    else data=[{configId:'012345678901234567890124',name:'Fixture Voice',type:'tts',provider:'akool-openapi',available:true,params:[{name:'text',type:'string'},{name:'voice_id',type:'string'},{name:'voice_model_name',type:'string',default:'Akool Multilingual 3'}]}];
    await route.fulfill({json:{code:0,data}});
  });
  await page.route('https://media.example/**', route=>route.fulfill({status:200,contentType:'audio/mpeg',body:''}));
  await page.goto(`/short-dramas/${f.project().id}?stage=assets&view=list`);
  await page.getByRole('button',{name:'编辑与候选',exact:true}).first().click();
  await page.getByRole('tab',{name:'声音选角',exact:true}).click();
  await page.getByRole('combobox',{name:'角色配音模型'}).click(); await page.getByText('Fixture Voice',{exact:true}).click();
  await expect(page.getByRole('button',{name:'保存声音选角',exact:true})).toBeDisabled();
  await expect(page.getByText('音色列表暂时不可用',{exact:true})).toBeVisible();
  await expect(page.getByText('当前页没有兼容音色，可调整筛选或继续翻页',{exact:true})).toHaveCount(0);
  voiceUnavailable=false; await page.getByRole('button',{name:'重试',exact:true}).click();
  await page.getByRole('textbox',{name:'搜索官方音色'}).fill('长者');
  await page.getByRole('button',{name:'筛选音色',exact:true}).click();
  await expect.poll(()=>requests.at(-1)?.searchParams.get('name')).toBe('长者');
  await page.getByRole('button',{name:'下一页',exact:true}).click();
  await expect.poll(()=>requests.at(-1)?.searchParams.get('page')).toBe('2');
  await expect(page.getByRole('button',{name:'下一页',exact:true})).toBeDisabled();
  await page.getByRole('combobox',{name:'官方角色音色',exact:true}).click(); await page.getByText('官方长者 · Chinese',{exact:true}).click();
  await expect(page.getByLabel('官方音色样音')).toHaveAttribute('src','https://media.example/sample.mp3');
  await page.getByRole('button',{name:'保存声音选角',exact:true}).click();
  await expect(page.getByRole('button',{name:'生成角色试音',exact:true})).toBeVisible();
  expect(f.commands[0].commands[0]).toMatchObject({type:'character.voice',parameters:{voice_id:'akool-voice:fixture',voice_model_name:'Akool Multilingual 3'}}); expect(f.paid).toEqual([]);
});

test('model comparison distinguishes live channel constraints from the MaaS document snapshot', async ({ page }) => {
  const f = await fixture(page);
  await page.route('**/api/v1/drama-studio/models*', route => route.fulfill({json:{code:0,data:[{configId:'012345678901234567890123',name:'Documented Model',provider:'akool-maas',type:'textToImage',available:true,params:[{name:'resolution',type:'string',enum:['720p']}],capability:{modelId:'fixture/model',name:'Model',description:'官方文档能力说明',taskType:'image',tags:[],syncedAt:'2026-11-27T12:00:00Z',sourceUrl:'https://maas-fat.akool.io/api/v1/models/detail?model_id=fixture%2Fmodel',parameters:[{key:'resolution',label:'文档分辨率',type:'select',required:false,options:['720p','1080p']}]}}]}}));
  await page.goto(`/short-dramas/${f.project().id}?stage=assets&view=list`);
  await page.getByRole('button', {name:'生成',exact:true}).first().click();
  const dialog=page.getByRole('dialog'); await expect(dialog).toContainText('分辨率：720p');
  await expect(dialog.getByRole('link',{name:'MaaS 官方模型文档'})).toHaveAttribute('href',/maas-fat.akool.io/);
  await dialog.getByText('比较模型能力与文档',{exact:true}).click();
  await expect(dialog).toContainText('文档说明不代表实测排名');
  await dialog.getByText('文档参数范围（与当前通道配置可能不同）',{exact:true}).click();
  await expect(dialog).toContainText('720p / 1080p'); expect(f.paid).toEqual([]);
});

test('shot design exposes separate frame and performance quality checks', async ({page})=>{
  const f=await fixture(page); await page.goto(`/short-dramas/${f.project().id}?stage=storyboard&view=timeline`);
  await page.getByRole('button',{name:'制作视频',exact:true}).first().click(); await page.getByRole('tab',{name:'设计与验收',exact:true}).click();
  await expect(page.getByRole('combobox',{name:'镜头景别'})).toBeVisible(); await expect(page.getByText('生成完成只代表任务成功',{exact:true})).toBeVisible();
  await page.getByText('胸部以上中近景',{exact:true}).click(); await page.getByText('面部近景',{exact:true}).click(); await page.getByRole('button',{name:'保存镜头设计',exact:true}).click();
  expect(f.commands[0].commands[0]).toMatchObject({type:'shot.update',direction:{framing:'close',faceVisible:true}}); expect(f.paid).toEqual([]);
});

test('dialogue trial creates a separate fixed short shot without charging and blocks batch',async({page})=>{
 const f=await fixture(page);await page.goto(`/short-dramas/${f.project().id}?stage=production&view=list`);
 await expect(page.getByText('先完成3–5秒对白试拍，再批量制作',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:/批量制作视频/})).toBeDisabled();
 await page.getByRole('textbox',{name:'试拍台词',exact:true}).fill('请留步，我有一言相赠。');
 await page.getByRole('button',{name:'建立对白试拍（不调用模型）',exact:true}).click();
 await expect(page.getByRole('button',{name:'定位对白试拍与验收'})).toBeVisible();
 await page.getByRole('button',{name:'1 试拍配音',exact:true}).click();
 await expect(page.getByRole('dialog')).toContainText('配音');
 await page.keyboard.press('Escape');
 expect(f.project().shots).toHaveLength(3);expect(f.project().shots[2]).toMatchObject({dialogueTrial:true,duration:4});expect(f.paid).toEqual([]);
 await page.goto(`/short-dramas/${f.project().id}?stage=delivery&view=list`);
 await expect(page.locator('.studio-delivery-checks>div')).toHaveCount(2);
});

test('formal delivery identifies static shots and explicit preview remains available', async ({ page }) => {
  const f = await fixture(page);
  f.project().shots.forEach((s, i) => {
    const n=f.project().nodes.find(n=>n.id===s.imageNodeId); n.selectedCandidateId='frame-'+i;
    f.candidates.push({id:n.selectedCandidateId,nodeId:n.id,status:'succeeded',storageStatus:'ready',url:'data:image/png;base64,iVBORw0KGgo=',createdAt:new Date().toISOString()});
  });
  await page.goto(`/short-dramas/${f.project().id}?stage=delivery`);
  await expect(page.getByText('当前静帧 2/2 镜', {exact:false})).toBeVisible();
  await expect(page.getByText('缺少动态视频', {exact:false})).toBeVisible();
  await expect(page.getByRole('button',{name:'合成正式 MP4'})).toBeDisabled();
  await page.getByText('正式动态成片',{exact:true}).click();
  await page.getByText('分镜预览（允许静帧）',{exact:true}).last().click();
  await expect(page.getByText('分镜预览素材检查通过',{exact:true})).toBeVisible();
});

test('video inspector binds final dubbing and selects synchronized original sound', async ({ page }) => {
  const f = await fixture(page), s=f.project().shots[0];
  await page.goto(`/short-dramas/${f.project().id}?stage=storyboard&view=timeline`);
  await page.getByRole('button',{name:'制作视频',exact:true}).first().click();
  await page.getByRole('switch',{name:'使用本镜配音驱动视频'}).click();
  await page.getByRole('button',{name:'保存修改',exact:true}).click();
  await expect.poll(()=>f.commands.length).toBe(1);
  expect(f.commands[0].commands).toEqual(expect.arrayContaining([
    expect.objectContaining({type:'node.references',nodeId:s.videoNodeId,refs:expect.arrayContaining([{nodeId:s.voiceNodeId,purpose:'voice'}])}),
    expect.objectContaining({type:'shot.update',shotId:s.id,audioSource:'video'})
  ]));
});

test('batch video skips submitted and completed work and opens a quote without charging', async ({ page }) => {
  const f = await fixture(page);
  Object.assign(f.project(), applyCommands(f.project(), Array.from({length: 5}, (_, i) => ({type:'shot.add', episodeId:f.project().episodes[0].id, title:`新增 ${i}`}))));
  const shots = f.project().shots;
  shots.slice(3).forEach(s=>{const n=f.project().nodes.find(n=>n.id===s.imageNodeId);n.selectedCandidateId='frame-'+s.id;s.frameReview=frameFingerprint(f.project(),s);});
  f.project().nodes.find(n=>n.id===shots[0].videoNodeId).selectedCandidateId='used';
  f.candidates.push({id:'running',nodeId:shots[1].videoNodeId,status:'running'}, {id:'ready',nodeId:shots[2].videoNodeId,status:'succeeded',url:'https://example.com/video.mp4'});
  let quoted;
  await page.route('**/api/v1/drama-studio/models*', route => route.fulfill({json:{code:0,data:[{configId:'012345678901234567890123',name:'Video Fixture',type:'imageToVideo',available:true,params:[{name:'image',type:'string',required:true}]}]}}));
  await page.route('**/api/v1/drama-studio/projects/*/quotes', route => {quoted=route.request().postDataJSON().nodeIds; return route.fulfill({json:{code:0,data:{id:'batch',estimatedCost:40,modelName:'Video Fixture',expiresAt:new Date(Date.now()+300000).toISOString(),items:[],warnings:[]}}});});
  await page.goto(`/short-dramas/${f.project().id}?stage=storyboard&view=timeline`);
  await page.getByRole('button',{name:'批量制作视频（可制作4镜 / 被前置检查阻止0镜）',exact:true}).click();
  expect(f.paid).toEqual([]);
  await page.getByRole('button',{name:'检查参数并预估消耗',exact:true}).click();
  await expect(page.getByRole('dialog')).toContainText('40.00');
  expect(quoted).toEqual(shots.slice(3).map(s=>s.videoNodeId));
  expect(f.paid).toEqual([]);
});

test('production exposes failed and unselected results before review, and delivery opens the used media', async ({ page }) => {
  const f = await fixture(page), [first, second] = f.project().shots;
  f.project().nodes.forEach(n => { n.needsReview = true; });
  f.candidates.push(
    { id: 'failed-image', nodeId: first.imageNodeId, status: 'failed', createdAt: new Date().toISOString() },
    { id: 'ready-image', nodeId: second.imageNodeId, status: 'succeeded', url: 'data:image/png;base64,iVBORw0KGgo=', createdAt: new Date().toISOString() },
  );
  await page.goto(`/short-dramas/${f.project().id}?stage=production&view=list`);
  await expect(page.locator('.studio-shot-group').first().locator('article').first()).toContainText('生成失败');
  await expect(page.locator('.studio-shot-group').nth(1).locator('article').first()).toContainText('待选用');
  await expect(page.locator('.studio-shot-group').first().locator('article').nth(1)).toContainText('待制作');
  await page.getByRole('button', { name: '4 成片', exact: true }).click();
  await page.getByRole('button', { name: '查看素材', exact: true }).first().click();
  await expect(page.getByRole('dialog')).toHaveAccessibleName(/^画面/);
});
test('home import confirms a production list and enters assets without a duplicate story step', async ({ page }) => {
  const f = await fixture(page); await page.goto('/create');
  await expect(page.getByRole('heading', { name: '和短剧 Agent 一起开始创作' })).toBeVisible();
  await page.getByRole('textbox', { name: '剧本原文', exact: true }).fill(sample);
  await page.getByRole('button', { name: '解析剧本 →', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('2 个角色');
  expect(f.paid).toEqual([]);
  await page.getByRole('button', { name: '确认清单，进入角色与场景' }).click();
  await expect(page.locator('.studio-stage-nav button')).toHaveCount(4);
  await expect(page.locator('.studio-stage-nav')).not.toContainText('故事');
  await expect(page.getByText('剧本与制作清单已带入', { exact: true })).toBeVisible();
  await expect(page.getByTestId('studio-canvas')).toBeVisible();
  await page.getByRole('button', { name: '查看剧本', exact: true }).click();
  await expect(page.locator('.studio-script-document')).toContainText('你终于来了');
  await expect(page.getByRole('textbox', { name: '编辑剧本原文' })).toHaveCount(0);
  await page.getByRole('button', { name: '继续制作 →' }).click();
  await expect(page.getByTestId('studio-canvas')).toBeVisible(); expect(f.errors).toEqual([]);
});
test('canvas-first can create real nodes and shots before a script exists', async ({ page }) => {
  const f = await fixture(page, true); await page.goto('/create');
  await page.getByRole('button', { name: '直接画布', exact: true }).click();
  await page.getByRole('button', { name: '进入空白画布 →' }).click();
  await expect(page.getByRole('heading', { name: '选择起点，开始短剧创作' })).toBeVisible();
  await page.getByRole('button', { name: '＋ 创建角色', exact: true }).click();
  await expect(page.locator('.studio-canvas-node h3')).toContainText('新建角色');
  await page.getByRole('button', { name: '＋ 新增镜头' }).click();
  await expect.poll(() => f.project().shots.length).toBe(1);
  expect(f.project().episodes[0].script.text).toBe(''); expect(f.paid).toEqual([]); expect(f.errors).toEqual([]);
});
test('Agent addresses a precise shot, previews and applies through the shared domain', async ({ page }) => {
  const f = await fixture(page); await page.goto(`/short-dramas/${f.project().id}?stage=storyboard`);
  await page.getByRole('textbox', { name: 'Agent 调整要求' }).fill('第1集镜头2台词改为：别再等了。');
  await page.getByRole('button', { name: '定位并预览' }).click();
  await expect(page.locator('.studio-agent-plan')).toContainText('别再等了');
  expect(f.project().shots[1].dialogue).toBe('“时间不多了。”');
  await page.getByRole('button', { name: '应用以上修改' }).click();
  await expect.poll(() => f.project().shots[1].dialogue).toBe('别再等了。');
  expect(f.project().shots[0].dialogue).toBe('“你终于来了。”'); expect(f.paid).toEqual([]); expect(f.errors).toEqual([]);
});

test('Agent keeps the before value after applying a duration change', async ({ page }) => {
  const f = await fixture(page); const before = f.project().shots[1].duration;
  await page.goto(`/short-dramas/${f.project().id}?stage=storyboard`);
  await page.getByRole('textbox', { name: 'Agent 调整要求' }).fill('第1集镜头2时长改为7秒');
  await page.getByRole('button', { name: '定位并预览' }).click();
  await expect(page.locator('.studio-agent-plan')).toContainText(`时长 ${before} → 7 秒`);
  await page.getByRole('button', { name: '应用以上修改' }).click();
  await expect(page.locator('.studio-agent-plan')).toContainText('已应用');
  await expect(page.locator('.studio-agent-plan')).toContainText(`时长 ${before} → 7 秒`);
  expect(f.project().shots[1].duration).toBe(7);
});

test('delivery blocks missing visuals before requesting an export', async ({ page }) => {
  const f = await fixture(page);
  await page.route('**/api/v1/drama-studio/capabilities', route => route.fulfill({ json: { code: 0, data: { mp4: true } } }));
  await page.goto(`/short-dramas/${f.project().id}?stage=delivery`);
  await expect(page.locator('.studio-export-readiness')).toContainText('缺画面 2 镜');
  await expect(page.getByRole('button', { name: '合成正式 MP4' })).toBeDisabled();
  await expect(page.locator('.studio-delivery-checks')).not.toContainText('已复核');
  await page.getByRole('button', { name: '定位首个缺画面镜头' }).click();
  await expect(page.locator('.studio-inspector')).toBeVisible();
});

test('mobile Agent starts collapsed and production supports shot grouping and filters', async ({ page }) => {
  const f = await fixture(page); await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/short-dramas/${f.project().id}?stage=production&view=list`);
  await expect(page.locator('.studio-agent')).toHaveClass(/collapsed/);
  await expect(page.locator('.studio-shot-group')).toHaveCount(2);
  await expect(page.locator('.studio-shot-group').first()).toContainText('1-1');
  await page.locator('.studio-list-filters .ant-select').first().click();
  await page.locator('.ant-select-dropdown').getByTitle('配音', { exact: true }).click();
  await expect(page.locator('.studio-list article')).toHaveCount(2);
});
test('script edits retain original versions and require review without deleting shots', async ({ page }) => {
  const f = await fixture(page); await page.goto(`/short-dramas/${f.project().id}?page=script&stage=storyboard`);
  await page.getByRole('button', { name: '编辑剧本', exact: true }).click();
  await page.getByRole('textbox', { name: '编辑剧本原文' }).fill(sample + '\n林晚：再见');
  await page.getByRole('button', { name: '保存新版本' }).click();
  await expect(page.locator('.studio-script-document')).toContainText('再见');
  expect(f.project().shots).toHaveLength(2); expect(f.project().episodes[0].script.versions).toHaveLength(1);
  expect(f.project().shots.every(s => s.needsReview)).toBe(true); expect(f.errors).toEqual([]);
});
test('generation performs a quote and does not submit until explicit confirmation', async ({ page }) => {
  const f = await fixture(page); await page.goto(`/short-dramas/${f.project().id}?view=list`);
  await page.locator('.studio-list article').first().getByRole('button', { name: '生成', exact: true }).click();
  await page.getByRole('button', { name: '检查参数并预估消耗' }).click();
  await expect(page.getByRole('dialog')).toContainText('4.00'); expect(f.paid).toEqual(['quote']);
  await page.getByRole('button', { name: '确认消耗并提交' }).click();
  await expect.poll(() => f.paid).toEqual(['quote', 'confirm']); expect(f.errors).toEqual([]);
});

test('reference-free role generation selects text-to-image and explains incompatible models', async ({ page }) => {
  const f = await fixture(page);
  await page.route('**/api/v1/drama-studio/models*', route => route.fulfill({ json: { code: 0, data: [
    { configId: '012345678901234567890001', name: 'Same Model', type: 'imageToImage', params: [{ name: 'images', type: 'array', required: true }] },
    { configId: '012345678901234567890002', name: 'Same Model', type: 'textToImage', params: [] },
  ] } }));
  await page.route('**/api/v1/drama-studio/projects/*/quotes', route => {
    expect(route.request().postDataJSON().configId).toBe('012345678901234567890002');
    return route.fulfill({ json: { code: 0, data: { id: 'reference-aware-quote', estimatedCost: 4, modelName: 'Same Model', expiresAt: new Date(Date.now() + 300000).toISOString(), items: [], warnings: [] } } });
  });
  await page.goto(`/short-dramas/${f.project().id}?stage=assets&view=list`);
  await page.locator('.studio-list article').first().getByRole('button', { name: '生成', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Same Model · 文生图');
  await dialog.getByText('Same Model · 文生图 · 890002', { exact: true }).click();
  await expect(page.locator('.ant-select-dropdown')).toContainText('需要参考图片，请先选用上游素材');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: '检查参数并预估消耗' }).click();
  await expect(dialog).toContainText('4.00'); expect(f.paid).toEqual([]);
});
test('empty text catalog offers free parsing without submitting a paid task', async ({ page }) => {
  const f = await fixture(page); await page.goto('/create');
  await page.getByRole('textbox', { name: '剧本原文', exact: true }).fill(sample);
  await page.getByRole('switch').click();
  await page.getByRole('button', { name: '解析剧本 →', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('当前账号暂无可用的文本生成模型');
  await expect(dialog.getByRole('combobox')).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '检查参数并预估消耗' })).toBeDisabled();
  await dialog.getByRole('button', { name: '按格式免费解析' }).click();
  await expect(page.getByRole('dialog')).toContainText('2 个角色'); expect(f.paid).toEqual([]);
});
test('unavailable models explain provider configuration and can be reloaded', async ({ page }) => {
  await fixture(page); let available = false;
  await page.route('**/api/v1/drama-studio/models*', route => route.fulfill({ json: { code: 0, data: [{ configId: '012345678901234567890123', name: 'Text Model', type: 'textGenerate', params: [], available, unavailableReason: available ? undefined : '供应商未配置或已停用，请联系管理员' }] } }));
  await page.goto('/create'); await page.getByRole('button', { name: '灵感创作', exact: true }).click();
  await page.getByRole('textbox', { name: '创作想法' }).fill('未来的钟表铺');
  await page.getByRole('button', { name: '创作剧本草稿 →' }).click();
  const dialog = page.getByRole('dialog'); await expect(dialog).toContainText('供应商未配置或已停用');
  await expect(dialog.getByRole('button', { name: '按格式免费解析' })).toHaveCount(0);
  available = true; await dialog.getByRole('button', { name: '重新加载模型' }).click();
  await expect(dialog.getByRole('button', { name: '检查参数并预估消耗' })).toBeEnabled();
  await expect(dialog.getByRole('combobox')).toBeEnabled();
  await expect(dialog).not.toContainText('模型暂不可用');
});
test('model fetch failure stays distinct from an empty catalog and supports retry', async ({ page }) => {
  await fixture(page); let fail = true;
  await page.route('**/api/v1/drama-studio/models*', route => route.fulfill({ status: fail ? 500 : 200, json: fail ? { code: 500, message: '模型目录暂时不可用' } : { code: 0, data: [{ configId: '012345678901234567890123', name: 'Text Model', type: 'textGenerate', params: [] }] } }));
  await page.goto('/create'); await page.getByRole('textbox', { name: '剧本原文', exact: true }).fill(sample);
  await page.getByRole('switch').click(); await page.getByRole('button', { name: '解析剧本 →', exact: true }).click();
  const dialog = page.getByRole('dialog'); await expect(dialog).toContainText('模型目录暂时不可用');
  await expect(dialog).not.toContainText('当前账号暂无');
  fail = false; await dialog.getByRole('button', { name: '重新加载模型' }).click();
  await expect(dialog.getByRole('button', { name: '检查参数并预估消耗' })).toBeEnabled();
});
test('prose automatically selects semantic analysis and previews real production assets after confirmation', async ({ page }) => {
  const f = await fixture(page), source = '林晚在旧钟表铺等待。陌生人推门而入，手里拿着怀表。';
  const parsed = parseModelAnalysis(source, JSON.stringify({ title: '钟表铺来客', episodes: [{ characters: [{ name: '林晚', description: '' }, { name: '陌生人', description: '' }], scenes: [{ name: '旧钟表铺', description: '' }], props: [{ name: '怀表', description: '' }], shots: [{ title: '来客', description: source, dialogue: '', speaker: '', duration: 5, sourceLine: 1, characters: ['林晚', '陌生人'], scene: '旧钟表铺' }] }] }));
  await page.route('**/api/v1/drama-studio/models*', route => route.fulfill({ json: { code: 0, data: [{ configId: '012345678901234567890123', name: 'Text Model', type: 'textGenerate', params: [] }] } }));
  await page.route('**/api/v1/drama-studio/text-quotes', route => {
    expect(route.request().postDataJSON()).toMatchObject({ mode: 'analysis', request: source }); f.paid.push('quote');
    return route.fulfill({ json: { code: 0, data: { id: 'prose-quote', estimatedCost: 2, modelName: 'Text Model', expiresAt: new Date(Date.now() + 300000).toISOString(), items: [], warnings: [] } } });
  });
  await page.route('**/api/v1/drama-studio/quotes/prose-quote', route => route.fulfill({ json: { code: 0, data: { status: 'complete', candidates: [], draft: { id: 'ai-draft', source, settings: {}, parsed } } } }));
  await page.goto('/create'); await page.getByRole('textbox', { name: '剧本原文', exact: true }).fill(source);
  await expect(page.getByRole('switch')).toBeChecked();
  await expect(page.getByText('识别为小说或散文', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: '解析剧本 →', exact: true }).click(); expect(f.paid).toEqual([]);
  await page.getByRole('button', { name: '检查参数并预估消耗' }).click(); expect(f.paid).toEqual(['quote']);
  await page.getByRole('button', { name: '确认消耗并提交' }).click();
  const dialog = page.getByRole('dialog'); await expect(dialog).toContainText('2 个角色 · 1 个场景 · 1 个道具');
  await expect(dialog.getByRole('button', { name: '确认清单，进入角色与场景' })).toBeVisible();
  expect(f.paid).toEqual(['quote', 'confirm']); expect(f.errors).toEqual([]);
});
test('format-only prose displays fragments and missing assets with an AI retry entry', async ({ page }) => {
  const f = await fixture(page); await page.goto('/create');
  await page.getByRole('textbox', { name: '剧本原文', exact: true }).fill('夜深了，旧钟表铺十分安静。窗外忽然传来了脚步声。店门被缓缓推开。');
  await expect(page.getByRole('switch')).toBeChecked(); await page.getByRole('switch').click();
  await page.getByRole('button', { name: '解析剧本 →', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('3 个原文片段');
  await expect(dialog).toContainText('尚未提取到角色、场景');
  await expect(dialog.getByRole('button', { name: '保留草案，手动补充' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '确认清单，进入角色与场景' })).toHaveCount(0);
  await dialog.getByRole('button', { name: '用 AI 重新拆解' }).click();
  await expect(page.getByRole('dialog')).toContainText('AI 精细拆解'); expect(f.paid).toEqual([]);
});
for (const width of [1440, 1024, 768, 390]) test(`layout fits ${width}px and keeps bottom Agent reachable`, async ({ page }) => {
  const f = await fixture(page, true); await page.setViewportSize({ width, height: 950 }); await page.goto('/create');
  await expect(page.getByRole('heading', { name: '和短剧 Agent 一起开始创作' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.goto(`/short-dramas/${f.project().id}`); await expect(page.getByTestId('studio-canvas')).toBeVisible();
  const box = await page.getByRole('region', { name: '项目 Agent' }).boundingBox(); expect(box.y + box.height).toBeLessThanOrEqual(951);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: `output/studio-${width}.png`, fullPage: true }); expect(f.errors).toEqual([]);
});

test('numeric model choices preserve the number required by video validation', async ({ page }) => {
  const f = await fixture(page); const shot = f.project().shots[0];
  f.project().nodes.find(n => n.id === shot.imageNodeId).selectedCandidateId = 'fixture-frame';
  await page.route('**/api/v1/drama-studio/models*', route => route.fulfill({ json: { code: 0, data: [{ configId: '012345678901234567890123', name: 'Video Fixture', type: 'imageToVideo', params: [{ name: 'image', type: 'string', required: true }, { name: 'duration', type: 'number', enum: [5, 10], default: 5 }] }] } }));
  let duration;
  await page.route('**/api/v1/drama-studio/projects/*/quotes', route => {
    duration = route.request().postDataJSON().parameters.duration;
    return route.fulfill({ json: { code: 0, data: { id: 'video-quote', estimatedCost: 10, modelName: 'Video Fixture', expiresAt: new Date(Date.now() + 300000).toISOString(), items: [], warnings: [] } } });
  });
  await page.goto(`/short-dramas/${f.project().id}?stage=production&view=list`);
  await page.locator('.studio-shot-group article').filter({ hasText: '视频' }).first().getByRole('button', { name: '生成', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '模型参数与音色设置', exact: false }).click();
  await dialog.getByText('5', { exact: true }).click();
  await page.locator('.ant-select-item-option-content').filter({ hasText: /^10$/ }).click();
  await dialog.getByRole('button', { name: '检查参数并预估消耗' }).click();
  await expect(dialog).toContainText('10.00'); expect(duration).toBe(10); expect(f.errors).toEqual([]);
});
