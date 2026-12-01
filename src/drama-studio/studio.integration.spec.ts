import { MongoMemoryServer } from 'mongodb-memory-server';
import { Connection, createConnection, Model } from 'mongoose';
import { Test } from '@nestjs/testing';
import { BadRequestException, INestApplication, UnauthorizedException } from '@nestjs/common';
import { StudioController } from './studio.controller';
import { StudioProjectRecord, StudioProjectSchema, StudioRecord, StudioRecordSchema } from './studio.schema';
import { ModelConfig, ModelConfigSchema } from '../database/schemas/model-config.schema';
import { frameFingerprint } from './studio-quality';
import { StudioService } from './studio.service';
import { StudioGateway } from './studio.gateway';
import { StudioRenderService } from './studio.render';
import { PortalJwtGuard } from '../portal-auth/guards/portal-jwt.guard';
import { nodeOf, semanticFingerprint } from './studio.domain';

describe('New studio HTTP and durable execution (isolated MongoDB; no paid providers)', () => {
  let mongo: MongoMemoryServer, db: Connection, app: INestApplication, base: string;
  let projects: Model<StudioProjectRecord>, records: Model<StudioRecord>, configs: Model<ModelConfig>, service: StudioService;
  let configId: string;
  const taskStore = new Map<string, { taskId: string; status: string; result?: unknown }>();
  const tasks = { createTask: jest.fn(async (_key, _dto, token, _authorization) => { if (!taskStore.has(token)) taskStore.set(token, { taskId: 'task-' + taskStore.size, status: 'SUBMITTED' }); return { taskId: taskStore.get(token)!.taskId }; }), getTask: jest.fn(async (_key, id) => [...taskStore.values()].find(t => t.taskId === id)), cancelTask: jest.fn() };
  const assets = { upload: jest.fn(async () => ({ id: 'asset', url: 'https://media.example.com/upload.png', text: undefined })) };
  const openapi = { voices: jest.fn(async () => ({ items: [{ id: 'akool-voice:fixture', name: '官方旁白', model: 'Akool Multilingual 3', age: [], style: [], scenario: [] }], hasMore: false })) };
  const auth = { canActivate: (context: any) => { const request = context.switchToHttp().getRequest(); if (!request.headers.authorization) throw new UnauthorizedException(); request.portalUser = { sub: request.headers.authorization.replace(/^Bearer /, '') }; return true; } };
  async function http(path: string, body?: unknown, owner: string | undefined = 'alice') {
    const res = await fetch(base + '/v1/drama-studio' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...(owner ? { Authorization: `Bearer ${owner}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() as any };
  }
  async function populated() {
    const draft = await service.draft('alice', '第1集 来信\n1-1 钟表铺 内 夜\n人物：林晚\n林晚：“你好。”', {});
    return service.createFromDraft('alice', draft.id);
  }
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create(); db = await createConnection(mongo.getUri()).asPromise();
    projects = db.model(StudioProjectRecord.name, StudioProjectSchema); records = db.model(StudioRecord.name, StudioRecordSchema); configs = db.model(ModelConfig.name, ModelConfigSchema);
    await Promise.all([projects.init(), records.init(), configs.init()]);
    const gateway = new StudioGateway(configs, { hasAdapter: () => true } as any, { getResolved: async () => ({ enabled: true }) } as any, { assertNodesAllowed: async () => undefined } as any, { ensureExecutionBillingKey: async () => 'private-wallet-key' } as any, tasks as any, { refreshPool: async () => undefined, getActiveAccounts: () => [{}] } as any, { prepare: async (_owner: string, url: string) => url, prepareAudio: async () => 'https://media.example.com/aligned.wav' } as any, openapi as any);
    service = new StudioService(projects, records, gateway, assets as any, { enqueue: jest.fn(), ensure: async (_owner: string, projectId: string, id: string) => (await records.findOne({ projectId, id }).lean())!.data.url } as any);
    const module = await Test.createTestingModule({ controllers: [StudioController], providers: [{ provide: StudioService, useValue: service }, { provide: StudioGateway, useValue: gateway }, { provide: StudioRenderService, useValue: { capabilities: async () => ({ mp4: false }), list: async () => [] } }] }).overrideGuard(PortalJwtGuard).useValue(auth).compile();
    app = module.createNestApplication(); await app.listen(0, '127.0.0.1'); base = await app.getUrl();
  }, 60000);
  beforeEach(async () => { await Promise.all([projects.deleteMany({}), records.deleteMany({}), configs.deleteMany({})]); taskStore.clear(); jest.clearAllMocks();
    const c = await configs.create({ model_id: 'fixture/image', model_name: 'Fixture Image', model_type: 'textToImage', provider: 'fixture', revision: 1, params: { prompt: { type: 'string', required: true }, aspect_ratio: { type: 'string', enum: ['9:16', '16:9', '1:1'] } }, unit_price_map: { default: { unit_credit: 4 } } }); configId = String(c._id);
  });
  afterAll(async () => { await app?.close(); await db?.close(); await mongo?.stop(); });
  it('serves authenticated official voices only for OpenAPI TTS and validates filters', async () => {
    const c = await configs.create({ model_id: 'fixture/openapi-voice', model_name: 'Official voice', model_type: 'tts', provider: 'akool-openapi', params: {} });
    const endpoint = `/models/${c._id}/voices`;
    expect((await http(endpoint, undefined, '')).status).toBe(401);
    const response = await http(endpoint + '?page=2&gender=Female&age=Young&name=voice');
    expect(response.status).toBe(200); expect(response.body.data.items[0].name).toBe('官方旁白');
    expect(openapi.voices).toHaveBeenCalledWith(2, 20, { gender: 'Female', age: 'Young', name: 'voice' });
    expect((await http(endpoint + '?page=0')).status).toBe(400);
    expect((await http(endpoint + '?gender=invalid')).status).toBe(400);
    expect((await http(endpoint + '?api_key=not-allowed')).status).toBe(400);
    expect((await http(`/models/${configId}/voices`)).status).toBe(400);
    expect(tasks.createTask).not.toHaveBeenCalled();
  });
  it('requires authentication, isolates every owner and rejects malformed command operations', async () => {
    expect((await http('/projects', undefined, '')).status).toBe(401);
    const p = await populated(); expect((await http('/projects/' + p.id, undefined, 'bob')).status).toBe(404);
    const res = await http(`/projects/${p.id}/commands`, { revision: 0, commands: [{ type: 'project.delete' }] }); expect(res.status).toBe(400);
    expect((await service.find('alice', p.id)).revision).toBe(0);
    expect((await http('/projects', { title: 'x', settings: {}, ownerId: 'bob' })).status).toBe(400);
  });
  it('creates the imported engineering exactly once under concurrent confirmations', async () => {
    const draft = await service.draft('alice', '第1集 来信\n人物：林晚\n林晚：你好', {});
    const values = await Promise.all([service.createFromDraft('alice', draft.id), service.createFromDraft('alice', draft.id)]);
    expect(values[0].id).toBe(values[1].id); expect(await projects.countDocuments()).toBe(1);
  });
  it('uses compare-and-swap for concurrent edits instead of overwriting another editor', async () => {
    const p = await populated(); const result = await Promise.allSettled([service.commands('alice', p.id, 0, [{ type: 'project.update', title: 'A' }]), service.commands('alice', p.id, 0, [{ type: 'project.update', title: 'B' }])]);
    expect(result.filter(r => r.status === 'fulfilled')).toHaveLength(1); expect((await service.find('alice', p.id)).revision).toBe(1);
  });
  it('quotes real configured pricing, confirms idempotently, polls results and only adopts explicitly', async () => {
    const p = await populated(), actor = p.nodes.find(n => n.type === 'character')!;
    const quote = await service.quote('alice', p.id, [actor.id], configId, {}); expect(quote.estimatedCost).toBe(4); expect(tasks.createTask).not.toHaveBeenCalled();
    await service.commands('alice', p.id, 0, [{ type: 'canvas.move', positions: { [actor.id]: { x: 300, y: 800 } } }]);
    await service.confirm('alice', quote.id); await service.confirm('alice', quote.id); expect(tasks.createTask).toHaveBeenCalledTimes(1);
    expect(tasks.createTask.mock.calls[0][3]).toEqual({ reserveEstimate: true, maxCharge: 4 });
    const task = [...taskStore.values()][0]; task.status = 'SUCCESS'; task.result = { image: 'https://media.example.com/result.png' };
    const view = await service.get('alice', p.id); expect(nodeOf(view.project, actor.id).selectedCandidateId).toBeUndefined(); expect(view.candidates[0].status).toBe('succeeded');
    expect(JSON.stringify(view)).not.toContain('private-wallet-key');
    const adopted = await service.adopt('alice', p.id, view.project.revision, actor.id, view.candidates[0].id); expect(nodeOf(adopted, actor.id).selectedCandidateId).toBe(view.candidates[0].id);
    expect(adopted.shots[0].needsReview).toBe(true);
    await expect(service.adopt('bob', p.id, adopted.revision, actor.id, view.candidates[0].id)).rejects.toThrow('工程不存在');
  });
  it('rejects stale quote input or a changed price before creating a paid task', async () => {
    const p = await populated(), actor = p.nodes.find(n => n.type === 'character')!;
    const q = await service.quote('alice', p.id, [actor.id], configId, {});
    await service.commands('alice', p.id, 0, [{ type: 'node.update', nodeId: actor.id, description: '红衣' }]);
    await expect(service.confirm('alice', q.id)).rejects.toThrow('目标内容已变化'); expect(tasks.createTask).not.toHaveBeenCalled();
    const q2 = await service.quote('alice', p.id, [actor.id], configId, {}); await configs.updateOne({ _id: configId }, { $set: { unit_price_map: { default: { unit_credit: 5 } } } });
    await expect(service.confirm('alice', q2.id)).rejects.toThrow('价格已改变'); expect(tasks.createTask).not.toHaveBeenCalled();
  });
  it('ends a timed-out candidate instead of showing it as running forever', async () => {
    const p = await populated(), actor = p.nodes.find(n => n.type === 'character')!;
    const quote = await service.quote('alice', p.id, [actor.id], configId, {});
    await service.confirm('alice', quote.id);
    [...taskStore.values()][0].status = 'TIMEOUT';
    const view = await service.get('alice', p.id);
    expect(view.candidates[0].status).toBe('failed');
    expect(view.candidates[0].error).toBe('模型任务已超时，请重试或选择其他模型');
    expect(tasks.createTask).toHaveBeenCalledTimes(1);
  });
  it('archives results without a browser poll and recovers an enqueue interruption', async () => {
    const p = await populated(), actor = p.nodes.find(n => n.type === 'character')!;
    const quote = await service.quote('alice', p.id, [actor.id], configId, {});
    await service.confirm('alice', quote.id);
    [...taskStore.values()][0].status = 'SUCCESS';
    [...taskStore.values()][0].result = { image: 'https://media.example.com/background.png' };
    const enqueue = (service as any).archive.enqueue as jest.Mock;
    enqueue.mockRejectedValueOnce(new Error('queue temporarily unavailable'));
    await service.syncGeneratedMedia();
    const candidate = await records.findOne({ ownerId: 'alice', projectId: p.id, kind: 'candidate' }).lean();
    expect(candidate!.status).toBe('succeeded');
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenLastCalledWith(expect.objectContaining({ ownerId: 'alice', id: candidate!.id, status: 'succeeded' }));
    expect(tasks.createTask).toHaveBeenCalledTimes(1);
    expect(nodeOf(await service.find('alice', p.id), actor.id).selectedCandidateId).toBeUndefined();
  });
  it('recovers a lost submit response with the identical durable task idempotency key', async () => {
    const p = await populated(), actor = p.nodes.find(n => n.type === 'character')!, quote = await service.quote('alice', p.id, [actor.id], configId, {});
    const normal = tasks.createTask.getMockImplementation()!; tasks.createTask.mockImplementationOnce(async (...args) => { await (normal as any)(...args); throw new Error('response lost'); });
    await expect(service.confirm('alice', quote.id)).rejects.toThrow('response lost');
    await service.confirm('alice', quote.id); expect(tasks.createTask).toHaveBeenCalledTimes(2); expect(taskStore.size).toBe(1); expect(tasks.createTask.mock.calls[0][2]).toBe(tasks.createTask.mock.calls[1][2]);
  });
  it('ends a rejected preflight without leaving an unresumable pending candidate', async () => {
    const p = await populated(), actor = p.nodes.find(n => n.type === 'character')!, quote = await service.quote('alice', p.id, [actor.id], configId, {});
    tasks.createTask.mockRejectedValueOnce(new BadRequestException('private validation details'));
    await expect(service.confirm('alice', quote.id)).rejects.toThrow('private validation details');
    const view = await service.get('alice', p.id);
    expect(view.pendingSubmissions).toHaveLength(0); expect(view.candidates[0].status).toBe('failed');
    expect(JSON.stringify(view)).not.toContain('private validation details'); expect(taskStore.size).toBe(0);
  });
  it('freezes Agent plans, ignores canvas moves, applies once and rejects semantic changes', async () => {
    const p = await populated(); const result = await service.agent('alice', p.id, p.episodes[0].id, [], '第1集镜头1台词改为：明天见'); const plan = result.plan!;
    await service.commands('alice', p.id, 0, [{ type: 'canvas.move', positions: { [p.shots[0].imageNodeId]: { x: 900, y: 200 } } }]);
    const a = await service.executeAgent('alice', p.id, plan.id), b = await service.executeAgent('alice', p.id, plan.id); expect(a.project.revision).toBe(b.project.revision); expect(a.project.shots[0].dialogue).toBe('明天见');
    const second = await service.agent('alice', p.id, p.episodes[0].id, [], '第1集镜头1台词改为：再见');
    await service.commands('alice', p.id, b.project.revision, [{ type: 'shot.update', shotId: p.shots[0].id, duration: 8 }]);
    await expect(service.executeAgent('alice', p.id, second.plan!.id)).rejects.toThrow('内容已变化');
    expect(semanticFingerprint(a.project)).not.toBe(semanticFingerprint(await service.find('alice', p.id)));
  });
  it('retains exact model planning context and refuses a readdressed project', async () => {
    const p = await populated(), res = await service.agent('alice', p.id, p.episodes[0].id, [p.nodes[0].id], '把这位角色的外套改成红色'); expect(res.needsModel).toBe(true);
    await service.commands('alice', p.id, p.revision, [{ type: 'node.update', nodeId: p.nodes[0].id, description: '新设定' }]);
    await expect(service.textQuote('alice', configId, 'agent', '把这位角色的外套改成红色', p.settings, p.id, p.episodes[0].id, [p.nodes[0].id], {}, res.planningId)).rejects.toThrow('重新定位');
  });
  it.each(['第1集 测试\n人物：林晚\n林晚：你好', '林晚站在钟表铺里。她转向门口说：“你好。”'])('turns text analysis into production assets while preserving source: %s', async (source) => {
    const model = await configs.create({ model_id: 'fixture/text', model_name: 'Fixture Text', model_type: 'textGenerate', provider: 'fixture', revision: 1, params: { prompt: { type: 'string', required: true } }, unit_price_map: { default: { unit_credit: 2 } } });
    const q = await service.textQuote('alice', String(model._id), 'analysis', source, {}); expect(tasks.createTask).not.toHaveBeenCalled(); await service.confirm('alice', q.id);
    const task = [...taskStore.values()][0]; task.status = 'SUCCESS'; task.result = { text: JSON.stringify({ title: '测试', episodes: [{ characters: [{ name: '林晚', description: '剧本未写明外貌' }], scenes: [{ name: '钟表铺', description: '' }], props: [], shots: [{ title: '问候', description: '林晚说你好', dialogue: '你好', speaker: '林晚', duration: 3, sourceLine: source.includes('\n') ? 3 : 1, characters: ['林晚'], scene: '钟表铺' }] }] }) };
    const result = await service.quoteResult('alice', q.id), again = await service.quoteResult('alice', q.id); expect(result.draft.source).toBe(source); expect(result.draft.id).toBe(again.draft.id);
    const p = await service.createFromDraft('alice', result.draft.id); expect(p.episodes[0].script.text).toBe(source); expect(p.shots[0].dialogue).toBe('你好'); expect(await records.countDocuments({ kind: 'draft' })).toBe(1);
    expect(p.nodes.filter(n => n.type === 'character')).toHaveLength(1); expect(p.nodes.filter(n => n.type === 'scene')).toHaveLength(1);
  });
  it('validates model Agent output, previews it and applies the exact declared operation', async () => {
    const p = await populated(), actor = p.nodes.find(n => n.type === 'character')!, request = '把选中角色的外套改成红色';
    const scope = await service.agent('alice', p.id, p.episodes[0].id, [actor.id], request);
    const model = await configs.create({ model_id: 'fixture/text', model_name: 'Fixture Text', model_type: 'textGenerate', provider: 'fixture', revision: 1, params: { prompt: { type: 'string', required: true } }, unit_price_map: { default: { unit_credit: 2 } } });
    const q = await service.textQuote('alice', String(model._id), 'agent', request, p.settings, p.id, p.episodes[0].id, [actor.id], {}, scope.planningId); await service.confirm('alice', q.id);
    const task = [...taskStore.values()][0]; task.status = 'SUCCESS'; task.result = { text: JSON.stringify({ summary: '林晚改穿红色外套', commands: [{ type: 'node.update', nodeId: actor.id, description: '红色外套' }], generateNodeIds: [] }) };
    const result = await service.quoteResult('alice', q.id); expect(result.plan.targets[0].id).toBe(actor.id); expect(nodeOf(await service.find('alice', p.id), actor.id).description).not.toBe('红色外套');
    const applied = await service.executeAgent('alice', p.id, result.plan.id); expect(nodeOf(applied.project, actor.id).description).toBe('红色外套');
  });
  it('binds the selected owned dubbing to the video candidate and invalidates old quotes after voice edits', async () => {
    const p = await populated(), s = p.shots[0], video = nodeOf(p, s.videoNodeId), voice = nodeOf(p, s.voiceNodeId), image = nodeOf(p, s.imageNodeId);
    s.dialogueTrial=true;
    video.refs = [{ nodeId: image.id, purpose: 'first-frame' }, { nodeId: voice.id, purpose: 'voice' }];
    image.selectedCandidateId = 'selected-image'; voice.selectedCandidateId = 'selected-voice'; s.frameReview = frameFingerprint(p, s);
    const actor = p.nodes.find(n => n.type === 'character')!; actor.voiceProfile = { description: '角色声线', approvedCandidateId: 'audition' };
    await records.create({ id: 'selected-image', ownerId: 'alice', projectId: p.id, kind: 'candidate', status: 'succeeded', data: { nodeId: image.id, media: 'image', url: 'https://media.example.com/frame.jpg' } });
    await records.create({ id: 'selected-voice', ownerId: 'alice', projectId: p.id, kind: 'candidate', status: 'succeeded', data: { nodeId: voice.id, media: 'audio', url: 'https://media.example.com/voice.mp3', voiceBinding: { characterId: actor.id, sampleCandidateId: 'audition' } } });
    await projects.updateOne({ id: p.id }, { $set: { data: p } });
    const model = await configs.create({ model_id: 'fixture/video', tags: ['studio:speech-drive'], model_name: 'Fixture Video', model_type: 'imageToVideo', provider: 'fixture', params: { prompt: { type: 'string', required: true }, image: { type: 'string' }, audio_url: { type: 'string', media: { kind: 'audio' } }, duration: { type: 'number', enum: [5,10] } }, unit_price_map: { default: { unit_credit: 2 } } });
    const q = await service.quote('alice', p.id, [video.id], String(model._id), {}); await service.confirm('alice', q.id);
    const candidates = (await service.get('alice', p.id)).candidates;
    expect(candidates.find(c => c.nodeId === video.id)?.audioBinding).toEqual({ nodeId: voice.id, candidateId: 'selected-voice' });
    expect(tasks.createTask.mock.calls[0][1].input.audio_url).toBe('https://media.example.com/aligned.wav');
    const q2 = await service.quote('alice', p.id, [video.id], String(model._id), {});
    await service.commands('alice', p.id, p.revision, [{ type: 'node.update', nodeId: voice.id, description: '改音色' }]);
    await expect(service.confirm('alice', q2.id)).rejects.toThrow('目标内容已变化');
  });
  it('does not interpret arbitrary text or missing references as an executable generation', async () => {
    const p = await populated(); await expect(service.quote('alice', p.id, [p.shots[0].imageNodeId], configId, {})).rejects.toThrow('先为参考');
    const actor = p.nodes.find(n => n.type === 'character')!;
    await expect(service.quote('alice', p.id, [actor.id], configId, { constructor: 'unsafe' })).rejects.toThrow('不支持的模型参数');
    expect(tasks.createTask).not.toHaveBeenCalled();
  });
  it('auditions before casting, inherits the saved voice, and rejects per-shot overrides', async () => {
    let p = await populated(); const actor = p.nodes.find(n => n.type === 'character')!;
    const tts = await configs.create({ model_id: 'fixture/tts', model_name: 'Voice', provider: 'fixture', model_type: 'tts', params: { text: { type: 'string', required: true }, voice_id: { type: 'string', required: true }, speed: { type: 'number' } }, unit_price_map: { default: { unit_credit: 1 } } });
    p = await service.commands('alice', p.id, p.revision, [{ type: 'character.voice', nodeId: actor.id, description: '普通话成熟声线', configId: String(tts._id), parameters: { voice_id: 'mature', speed: .95 } }]);
    await expect(service.quote('alice', p.id, [p.shots[0].voiceNodeId], String(tts._id), {})).rejects.toThrow('尚未试听确认');
    const sample = nodeOf(p, nodeOf(p, actor.id).voiceProfile!.sampleNodeId!);
    const audition = await service.quote('alice', p.id, [sample.id], String(tts._id), {}); await service.confirm('alice', audition.id);
    [...taskStore.values()][0].status = 'SUCCESS'; [...taskStore.values()][0].result = { audio: 'https://media.example.com/voice.mp3' };
    const candidate = (await service.get('alice', p.id)).candidates.find(c => c.nodeId === sample.id)!;
    p = await service.adopt('alice', p.id, p.revision, sample.id, candidate.id);
    p = await service.commands('alice', p.id, p.revision, [{ type: 'character.voice.approve', nodeId: actor.id }]);
    const quote = await service.quote('alice', p.id, [p.shots[0].voiceNodeId], String(tts._id), {}); await service.confirm('alice', quote.id);
    expect(tasks.createTask.mock.calls[1][1].input).toMatchObject({ voice_id: 'mature', speed: .95, text: '“你好。”' });
    expect((await records.findOne({ kind: 'candidate', 'data.quoteId': quote.id }).lean())?.data.voiceBinding).toEqual({ characterId: actor.id, sampleCandidateId: candidate.id });
    await expect(service.quote('alice', p.id, [p.shots[0].voiceNodeId], String(tts._id), { voice_id: 'other' })).rejects.toThrow('继承角色音色');
  });
});
