import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createConnection, Connection, Model } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import Redis from 'ioredis-mock';
import { createHash, randomUUID } from 'crypto';
import * as schema from '../database/schemas/social.schema';
import { PortalUser, PortalUserSchema } from '../database/schemas/portal-user.schema';
import { AuditLog, AuditLogSchema } from '../database/schemas/audit-log.schema';
import { PortalJwtGuard } from '../portal-auth/guards/portal-jwt.guard';
import { PortalAuthService } from '../portal-auth/portal-auth.service';
import { SocialAccountsService } from './social-accounts.service';
import { SocialPublishingService } from './social-publishing.service';
import { SocialCryptoService } from './social-crypto.service';
import { SocialController, SocialCallbackController } from './social.controller';
import { SocialAuthGuard } from './social-auth.guard';
import { AdminSocialController } from '../admin/admin-social.controller';
import { AdminJwtGuard } from '../admin/guards/admin-jwt.guard';
import { PermissionGuard } from '../admin/guards/permission.guard';
import { PermissionCheckService } from '../admin/permission-check.service';
import { AdminAuthService } from '../admin/admin-auth.service';
import { AppConfig } from '../config/interfaces/config.interface';
import { MediaSnapshot, PostContent, SocialError, TargetInput } from './social.types';
import { SocialOperationsService } from './social-operations.service';
import { MetricsService } from '../observability/metrics.service';
import { SystemEventType } from '../notification/events/system-event.types';

describe('发布中心的持久化、授权与投稿边界', () => {
  let mongo: MongoMemoryServer, db: Connection, app: INestApplication, base: string;
  let accounts: SocialAccountsService, publishing: SocialPublishingService, crypto: SocialCryptoService;
  let operations: SocialOperationsService, monitoring: MetricsService;
  const events = { emitAsync: jest.fn() };
  let accountRows: Model<schema.SocialAccount>, credentials: Model<schema.SocialCredential>, posts: Model<schema.SocialPost>;
  let targets: Model<schema.SocialPublishTarget>, attempts: Model<schema.SocialPublishAttempt>, metrics: Model<schema.SocialMetricSnapshot>;
  let controls: Model<schema.SocialControl>, users: Model<PortalUser>, audits: Model<AuditLog>, owner: string, other: string;
  const redis = new Redis();
  const adapter = { settings: jest.fn(), authorizationUrl: jest.fn(), token: jest.fn(), profile: jest.fn(), upload: jest.fn(), publish: jest.fn(), query: jest.fn(), h5Link: jest.fn(), businessToken: jest.fn(), businessScopes: jest.fn() };
  const media = { inspect: jest.fn(), freeze: jest.fn(), verified: jest.fn() }, queue = { add: jest.fn(), getJobCounts: jest.fn() };
  const cfg = { social: { enabled: true, publicUrl: 'https://portal.example', activeKeyId: 'v1', encryptionKeys: { v1: Buffer.alloc(32, 9).toString('base64') }, platforms: {
    douyin: { enabled: true, clientId: 'app', clientSecret: 'fixture-secret', redirectUri: 'https://portal.example/api/v1/social/oauth/douyin/callback', directPublish: true, h5Publish: true, queryEnabled: true,
      scopes: ['user_info', 'video.create.bind', 'video.data', 'aweme.share', 'h5.share', 'open.get.ticket'] },
    kuaishou: { enabled: true, clientId: 'kwai', clientSecret: 'fixture-kwai', redirectUri: 'https://portal.example/api/v1/social/oauth/kuaishou/callback', directPublish: true, queryEnabled: true, scopes: ['user_info', 'user_video_publish', 'user_video_info'] },
  } } } as unknown as AppConfig;
  const sample: MediaSnapshot = { id: randomUUID(), name: '素材', kind: 'video', mimeType: 'video/mp4', url: 'https://media.example/file.mp4', sha256: 'hash', size: 1024, width: 720, height: 1280, seconds: 5 };
  const content = (): PostContent => ({ title: '发布标题 #话题', assetIds: [sample.id], aiGenerated: false, rightsConfirmed: true, aiLabelConfirmed: false });
  const input = (id: string, mode: TargetInput['mode'] = 'direct'): TargetInput => ({ accountId: id, mode, title: '账号专属标题', timezone: 'Asia/Shanghai' });
  const grant = () => ({ accessToken: 'fixture-access', refreshToken: 'fixture-refresh', expiresIn: 7200, refreshExpiresIn: 86400, openId: 'platform-owner', scopes: cfg.social!.platforms!.douyin!.scopes });

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create(); db = await createConnection(mongo.getUri()).asPromise();
    accountRows = db.model(schema.SocialAccount.name, schema.SocialAccountSchema); credentials = db.model(schema.SocialCredential.name, schema.SocialCredentialSchema);
    posts = db.model(schema.SocialPost.name, schema.SocialPostSchema); targets = db.model(schema.SocialPublishTarget.name, schema.SocialPublishTargetSchema);
    attempts = db.model(schema.SocialPublishAttempt.name, schema.SocialPublishAttemptSchema); metrics = db.model(schema.SocialMetricSnapshot.name, schema.SocialMetricSnapshotSchema);
    controls = db.model(schema.SocialControl.name, schema.SocialControlSchema); users = db.model(PortalUser.name, PortalUserSchema); audits = db.model(AuditLog.name, AuditLogSchema);
    await Promise.all(Object.values(db.models).map(m => m.init()));
    crypto = new SocialCryptoService(cfg);
    accounts = new SocialAccountsService(cfg, redis as any, accountRows, credentials, controls, targets, users, audits, adapter as any, crypto);
    publishing = new SocialPublishingService(cfg, accounts, media as any, posts, targets, attempts, metrics, controls, queue as any);
    monitoring = new MetricsService(); operations = new SocialOperationsService(accounts, publishing, crypto, monitoring, events as any);
    const module = await Test.createTestingModule({ controllers: [SocialController, SocialCallbackController, AdminSocialController], providers: [SocialAuthGuard, PortalJwtGuard, AdminJwtGuard, PermissionGuard,
      { provide: AdminAuthService, useValue: { verifyToken: (token: string) => ({ sub: token, roles: [] }) } },
      { provide: PermissionCheckService, useValue: { checkAllPermissions: async (id: string, required: string[]) => required.every(p => id === 'editor' || id === 'viewer' && p === 'social:read') } },
      { provide: SocialAccountsService, useValue: accounts }, { provide: SocialPublishingService, useValue: publishing },
      { provide: SocialOperationsService, useValue: { readiness: () => operations.readiness() } },
      { provide: PortalAuthService, useValue: { verifyAccessToken: (token: string) => { if (![owner, other].includes(token)) throw new Error(); return { sub: token }; }, getUserById: async (id: string) => ({ id, status: 'active' }) } },
    ] }).compile();
    app = module.createNestApplication({ rawBody: true });
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
    await app.listen(0, '127.0.0.1'); base = `${await app.getUrl()}/v1/social`;
  }, 60000);
  afterAll(async () => { await app?.close(); await db?.close(); await mongo?.stop(); redis.disconnect(); });
  beforeEach(async () => {
    await Promise.all(Object.values(db.models).map(m => m.deleteMany({}))); await redis.flushall(); jest.resetAllMocks();
    delete cfg.social!.rollout; delete cfg.social!.monitoring;
    delete cfg.social!.platforms!.douyin!.queryMode; delete cfg.social!.platforms!.douyin!.businessTokenSecret;
    cfg.social!.platforms!.douyin!.scopes = cfg.social!.platforms!.douyin!.scopes!.filter(scope => scope !== 'video.data.bind');
    const created = await users.create([{ email: 'a@example.test', username: '甲', authVersion: 0 }, { email: 'b@example.test', username: '乙', authVersion: 0 }]);
    owner = String(created[0]._id); other = String(created[1]._id);
    adapter.settings.mockImplementation((p: 'douyin' | 'kuaishou') => cfg.social!.platforms![p]); adapter.authorizationUrl.mockImplementation((_p, state) => `https://open.douyin.com/?state=${state}`);
    adapter.token.mockImplementation(async () => grant()); adapter.profile.mockResolvedValue({ nickname: '平台账号' });
    adapter.upload.mockResolvedValue('uploaded'); adapter.publish.mockResolvedValue({ remoteId: 'remote-1' });
    adapter.query.mockResolvedValue({ published: true, metrics: { plays: null, likes: 3, comments: null, shares: null } });
    media.inspect.mockImplementation(async (_owner, id) => ({ ...sample, id })); media.freeze.mockImplementation(async (_owner, m) => ({ ...m, id: randomUUID() })); media.verified.mockResolvedValue(Buffer.from('media'));
    queue.add.mockResolvedValue({}); queue.getJobCounts.mockResolvedValue({ waiting: 0 });
    adapter.businessToken.mockResolvedValue({ token: 'bus_act.fixture', refreshToken: 'bus_rft.fixture', expiresIn: 2592000, refreshExpiresIn: 3153600 });
    adapter.businessScopes.mockResolvedValue(['video.data.bind']);
  });
  async function bind(who = owner, identity = 'platform-owner') {
    adapter.token.mockResolvedValueOnce({ ...grant(), openId: identity });
    const start = await accounts.begin(who, 'douyin');
    return accounts.callback('douyin', start.state, start.binding, 'fixture-code');
  }
  async function plan(ids: string[], mode: TargetInput['mode'] = 'direct') {
    const draft = await publishing.draft(owner, content(), ids.map(id => input(id, mode)));
    return publishing.confirm(owner, draft.id, draft.revision, ids.map(id => input(id, mode)), randomUUID());
  }
  const request = (path: string, method = 'GET', body?: unknown, who = owner) => fetch(base + path, { method, headers: { ...(who ? { Authorization: `Bearer ${who}` } : {}), 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  const enableBusiness = () => {
    const config = cfg.social!.platforms!.douyin!; config.queryMode = 'business'; config.businessTokenSecret = 'fixture-business-secret'; config.scopes!.push('video.data.bind');
  };
  it('普通 H5 投稿只检查投稿权限，不强制申请转发到日常权限', async () => {
    const a = await bind();
    expect(accounts.capabilities('douyin', await accounts.owned(owner, a.id)).platformConfirm).toBe(true);
    const config = cfg.social!.platforms!.douyin!, scopes = config.scopes!;
    try {
      config.scopes = scopes.filter(scope => scope !== 'aweme.share');
      expect(accounts.capabilities('douyin', await accounts.owned(owner, a.id)).platformConfirm).toBe(false);
    } finally { config.scopes = scopes; }
  });
  it('经营数据须由本人连接，先校验真实经营权限，并独立加密存储', async () => {
    enableBusiness(); const a = await bind();
    await expect(accounts.connectBusiness(other, a.id)).rejects.toThrow(); expect(adapter.businessToken).not.toHaveBeenCalled();
    expect(accounts.capabilities('douyin', await accounts.owned(owner, a.id)).query).toBe(false);
    const response = await request(`/accounts/${a.id}/business-connection`, 'POST'); expect(response.status).toBe(201);
    const connected = await response.json(); expect(connected).toMatchObject({ businessStatus: 'active', businessScopes: ['video.data.bind'], capabilities: { query: true, queryMode: 'business' } });
    expect(JSON.stringify(connected)).not.toContain('bus_act'); expect(JSON.stringify(connected)).not.toContain('fixture-business-secret');
    const credential = await credentials.findOne({ accountId: a.id }).select('+encrypted').lean();
    expect(credential!.encrypted).not.toContain('bus_act'); expect(crypto.open<any>(credential!.encrypted, a.id)).toMatchObject({ accessToken: 'fixture-access', business: { token: 'bus_act.fixture' } });
    const p = await plan([a.id]); await publishing.execute(p.targets[0].id);
    await publishing.resync(owner, p.targets[0].id); await publishing.execute(p.targets[0].id);
    expect(adapter.query).toHaveBeenLastCalledWith(expect.objectContaining({ id: a.id }), 'bus_act.fixture', 'remote-1');
    expect(adapter.publish).toHaveBeenCalledWith(expect.anything(), 'fixture-access', expect.anything(), expect.anything(), undefined);
  });
  it('普通 OAuth 刷新保留经营凭证，经营刷新轮换且不延长绝对期限', async () => {
    enableBusiness(); const a = await bind(); await accounts.connectBusiness(owner, a.id);
    const first = await credentials.findOne({ accountId: a.id }).select('+encrypted').lean();
    const saved = crypto.open<any>(first!.encrypted, a.id); saved.business.expiresAt = Date.now() - 1;
    const absoluteExpiry = saved.business.refreshExpiresAt;
    await credentials.updateOne({ accountId: a.id }, { $set: { encrypted: crypto.seal(saved, a.id) } });
    await accountRows.updateOne({ id: a.id }, { $set: { expiresAt: new Date(0) } });
    await accounts.accessToken(await accounts.owned(owner, a.id));
    expect(crypto.open<any>((await credentials.findOne({ accountId: a.id }).select('+encrypted').lean())!.encrypted, a.id).business).toEqual(saved.business);
    adapter.businessToken.mockResolvedValueOnce({ token: 'bus_act.rotated', refreshToken: 'bus_rft.rotated', expiresIn: 2592000, refreshExpiresIn: 3153600 });
    expect(await accounts.queryToken(await accounts.owned(owner, a.id))).toBe('bus_act.rotated');
    expect(adapter.businessToken).toHaveBeenLastCalledWith(expect.objectContaining({ id: a.id }), 'bus_rft.fixture');
    const rotated = crypto.open<any>((await credentials.findOne({ accountId: a.id }).select('+encrypted').lean())!.encrypted, a.id).business;
    expect(rotated.refreshToken).toBe('bus_rft.rotated'); expect(rotated.refreshExpiresAt).toBeLessThanOrEqual(absoluteExpiry);
  });
  it('经营关系撤销只关闭数据权限，不能回退为普通 OAuth 查询或重发作品', async () => {
    enableBusiness(); const a = await bind(); await accounts.connectBusiness(owner, a.id); const p = await plan([a.id]), id = p.targets[0].id;
    await publishing.execute(id); adapter.businessScopes.mockResolvedValue([]);
    await targets.updateOne({ id }, { $set: { nextRunAt: new Date(0) } }); await publishing.execute(id);
    const row = await accounts.owned(owner, a.id); expect(row).toMatchObject({ status: 'active', businessStatus: 'needs_auth', businessScopes: [] });
    expect((await targets.findOne({ id }))!.status).toBe('processing'); expect(adapter.query).not.toHaveBeenCalled(); expect(adapter.publish).toHaveBeenCalledTimes(1);
    expect(accounts.capabilities('douyin', row).query).toBe(false); expect(accounts.capabilities('douyin', row).directVideo).toBe(true);
  });
  it('经营刷新返回后查询权限网络失败仍保留已轮换凭证；重新绑定与解绑清除旧经营凭证', async () => {
    enableBusiness(); const a = await bind(); await accounts.connectBusiness(owner, a.id);
    const credential = await credentials.findOne({ accountId: a.id }).select('+encrypted').lean();
    const saved = crypto.open<any>(credential!.encrypted, a.id); saved.business.expiresAt = 0;
    await credentials.updateOne({ accountId: a.id }, { $set: { encrypted: crypto.seal(saved, a.id) } });
    adapter.businessToken.mockResolvedValueOnce({ token: 'bus_act.rotated', refreshToken: 'bus_rft.rotated', expiresIn: 2592000, refreshExpiresIn: 3153600 });
    adapter.businessScopes.mockRejectedValueOnce(new SocialError('retryable', 'NETWORK', '网络暂不可用'));
    await expect(accounts.queryToken(await accounts.owned(owner, a.id))).rejects.toThrow();
    expect(crypto.open<any>((await credentials.findOne({ accountId: a.id }).select('+encrypted').lean())!.encrypted, a.id).business.refreshToken).toBe('bus_rft.rotated');
    await bind(); expect((await accounts.owned(owner, a.id)).businessStatus).toBe('not_connected');
    expect(crypto.open<any>((await credentials.findOne({ accountId: a.id }).select('+encrypted').lean())!.encrypted, a.id).business).toBeUndefined();
    await expect(accounts.queryToken(await accounts.owned(owner, a.id))).rejects.toThrow('连接');
    await accounts.unbind(owner, a.id); expect(await credentials.findOne({ accountId: a.id })).toBeNull();
  });
  it('新版经营数据可核实作品归属并同步指标，不把缺失可见性字段当成公开成功', async () => {
    enableBusiness(); const a = await bind(); await accounts.connectBusiness(owner, a.id); const p = await plan([a.id]), id = p.targets[0].id;
    await targets.updateOne({ id }, { $set: { status: 'unknown' } });
    adapter.query.mockResolvedValue({ published: false, owned: true, message: '已同步经营数据，公开可见性未核实', metrics: { plays: 12, likes: 3, shares: null, comments: null } });
    await publishing.resolve(owner, id, 'verified-owned-work');
    expect((await targets.findOne({ id }))!).toMatchObject({ status: 'processing', remoteId: 'verified-owned-work' });
    await publishing.execute(id); expect(adapter.publish).not.toHaveBeenCalled();
    expect((await metrics.findOne({ targetId: id }))!.metrics.plays).toBe(12);
    expect((await targets.findOne({ id }))!.status).toBe('processing');
    adapter.query.mockRejectedValueOnce(new SocialError('auth', 'PLATFORM_28001028', '经营授权已撤销'));
    await targets.updateOne({ id }, { $set: { nextRunAt: new Date(0) } }); await publishing.execute(id);
    expect((await accounts.owned(owner, a.id)).businessStatus).toBe('needs_auth');
  });

  it('拒绝未认证、缺失内容和越权访问；草稿保留账号及标题配置', async () => {
    expect((await request('/accounts', 'GET', undefined, '')).status).toBe(401);
    expect((await request('/posts', 'POST', {})).status).toBe(400);
    const a = await bind(); const draft = await publishing.draft(owner, content(), [input(a.id)]);
    expect(draft.draftTargets).toEqual([input(a.id)]);
    expect((await request(`/posts/${draft.id}`, 'GET', undefined, other)).status).toBe(404);
    expect((await request('/posts', 'GET', undefined, other)).status).toBe(200);
    await publishing.update(owner, draft.id, 0, { ...content(), title: '新标题' });
    await expect(publishing.update(owner, draft.id, 0, content())).rejects.toThrow('草稿已提交或已被修改');
  });
  it('OAuth state 绑定浏览器并只能消费一次，凭证加密且归属不随解绑转移', async () => {
    const start = await accounts.begin(owner, 'douyin');
    await expect(accounts.callback('douyin', start.state, 'wrong-browser', 'code')).rejects.toThrow();
    const a = await accounts.callback('douyin', start.state, start.binding, 'code');
    await expect(accounts.callback('douyin', start.state, start.binding, 'code')).rejects.toThrow();
    expect(adapter.token).toHaveBeenCalledTimes(1);
    const stored = await credentials.findOne({ accountId: a.id }).select('+encrypted').lean();
    expect(stored!.encrypted).not.toContain('fixture-access'); expect(crypto.open<any>(stored!.encrypted, a.id).accessToken).toBe('fixture-access');
    expect(JSON.stringify(await accounts.list(owner))).not.toMatch(/fixture-access|fixture-refresh|encrypted|openId|clientSecret/);
    await accounts.unbind(owner, a.id); expect(await credentials.countDocuments({})).toBe(0);
    await expect(bind(other)).rejects.toThrow('已有归属');
    expect((await bind()).id).toBe(a.id);
  });
  it('刷新凭证轮换 refresh token 并保持绝对到期日；解绑后无法刷新', async () => {
    const a = await bind(); const expiry = new Date(Date.now() + 3600000);
    await accountRows.updateOne({ id: a.id }, { $set: { expiresAt: new Date(0), refreshExpiresAt: expiry } });
    adapter.token.mockResolvedValueOnce({ ...grant(), accessToken: 'rotated-access', refreshToken: 'rotated-refresh', refreshExpiresIn: 864000 });
    expect(await accounts.accessToken(await accounts.owned(owner, a.id))).toBe('rotated-access');
    expect((await accounts.owned(owner, a.id)).refreshExpiresAt!.getTime()).toBe(expiry.getTime());
    await accounts.unbind(owner, a.id);
    await expect(accounts.accessToken(await accounts.owned(owner, a.id))).rejects.toThrow();
  });
  it('已确认发布不可修改，重复确认只投影一个目标，Redis 投递丢失仍能恢复', async () => {
    const a = await bind(); const draft = await publishing.draft(owner, content()); const key = randomUUID();
    const fail = jest.spyOn(targets, 'updateOne').mockImplementationOnce(() => { throw new Error('模拟目标投影失败'); });
    await expect(publishing.confirm(owner, draft.id, 0, [input(a.id)], key)).rejects.toThrow(); fail.mockRestore();
    expect((await posts.findOne({ id: draft.id }))!.status).toBe('confirmed');
    await publishing.dispatch();
    const repeated = await publishing.confirm(owner, draft.id, 0, [input(a.id)], key);
    expect(repeated.targets).toHaveLength(1); expect(await targets.countDocuments({})).toBe(1); expect(media.freeze).toHaveBeenCalledTimes(1);
    await expect(publishing.update(owner, draft.id, 1, content())).rejects.toThrow();
    expect(queue.add).toHaveBeenCalledWith('execute', { id: repeated.targets[0].id }, expect.objectContaining({ jobId: repeated.targets[0].id, attempts: 1 }));
  });
  it('并发执行只提交一次，平台受理与公开分开，缺失指标保持 null', async () => {
    const a = await bind(); const post = await plan([a.id]); const id = post.targets[0].id;
    await Promise.all([publishing.execute(id), publishing.execute(id)]);
    expect(adapter.publish).toHaveBeenCalledTimes(1); expect((await targets.findOne({ id }))!.status).toBe('processing');
    await targets.updateOne({ id }, { $set: { nextRunAt: new Date(0) } }); await publishing.execute(id);
    expect((await targets.findOne({ id }))!.status).toBe('published');
    expect((await publishing.analytics(owner, 1, 20)).items[0].snapshot.metrics).toEqual({ plays: null, likes: 3, comments: null, shares: null });
    expect((await publishing.analytics(other, 1, 20)).total).toBe(0);
  });
  it('多个账号独立执行，创建超时保持 unknown 且禁止自动及人工重发', async () => {
    const a = await bind(), b = await bind(owner, 'second-owner'); const post = await plan([a.id, b.id]);
    adapter.publish.mockRejectedValueOnce(new SocialError('unknown', 'RESULT_UNKNOWN', '结果未知'));
    await publishing.execute(post.targets[0].id); await publishing.execute(post.targets[1].id);
    expect((await targets.findOne({ id: post.targets[0].id }))!.status).toBe('unknown');
    expect((await targets.findOne({ id: post.targets[1].id }))!.status).toBe('processing');
    await publishing.dispatch(); await publishing.execute(post.targets[0].id);
    await expect(publishing.retry(owner, post.targets[0].id)).rejects.toThrow('只能重试明确失败');
    expect(adapter.publish).toHaveBeenCalledTimes(2);
  });
  it('执行日志写入失败保留已受理结果，不制造重复投稿', async () => {
    const a = await bind(); const p = await plan([a.id]); const spy = jest.spyOn(attempts, 'create').mockRejectedValueOnce(new Error('日志失败') as never);
    try { await publishing.execute(p.targets[0].id); } finally { spy.mockRestore(); }
    expect((await targets.findOne({ id: p.targets[0].id }))!.status).toBe('processing'); expect(adapter.publish).toHaveBeenCalledTimes(1);
  });
  it('平台创建后结果落库失败时进入 unknown，重新授权不回退已有公开作品', async () => {
    const a = await bind(); const p = await plan([a.id]); const update = targets.updateOne.bind(targets);
    const spy = jest.spyOn(targets, 'updateOne').mockImplementation(((filter: any, mutation: any, options: any) => {
      if (mutation?.$set?.status === 'processing') return Promise.reject(new Error('模拟结果写入失败'));
      return update(filter, mutation, options);
    }) as any);
    try { await publishing.execute(p.targets[0].id); } finally { spy.mockRestore(); }
    expect((await targets.findOne({ id: p.targets[0].id }))!.status).toBe('unknown');
    await publishing.resolve(owner, p.targets[0].id, 'verified-remote'); await bind();
    await publishing.execute(p.targets[0].id);
    expect((await targets.findOne({ id: p.targets[0].id }))!.status).toBe('published'); expect(adapter.publish).toHaveBeenCalledTimes(1);
    const another = await plan([a.id], 'platform_confirm'); await publishing.execute(another.targets[0].id);
    await expect(publishing.resolve(owner, another.targets[0].id, 'verified-remote')).rejects.toThrow('已关联另一条发布记录');
  });
  it('上传时取消或重新授权会阻止随后创建平台作品', async () => {
    const a = await bind(); const p = await plan([a.id]);
    adapter.upload.mockImplementationOnce(async () => { await publishing.cancel(owner, p.targets[0].id); return 'upload'; });
    await publishing.execute(p.targets[0].id); expect(adapter.publish).not.toHaveBeenCalled();
    const second = await plan([a.id]); adapter.upload.mockImplementationOnce(async () => { await bind(); return 'upload'; });
    await publishing.execute(second.targets[0].id); expect(adapter.publish).not.toHaveBeenCalled();
    expect((await targets.findOne({ id: second.targets[0].id }))!.status).toBe('needs_auth');
  });
  it('重启时提交中任务转为 unknown，过时任务不补发，活跃租约不可人工重试', async () => {
    const a = await bind(); const p = await plan([a.id]); const id = p.targets[0].id;
    await targets.updateOne({ id }, { $set: { status: 'submitting', leaseUntil: new Date(0), leaseId: 'dead' } });
    await publishing.dispatch(); expect((await targets.findOne({ id }))!.status).toBe('unknown');
    const late = (await plan([a.id])).targets[0].id;
    await targets.updateOne({ id: late }, { $set: { scheduledAt: new Date(Date.now() - 3600000) } });
    await publishing.execute(late); expect((await targets.findOne({ id: late }))!.status).toBe('missed');
    await targets.updateOne({ id: late }, { $set: { status: 'retryable', leaseUntil: new Date(Date.now() + 60000) } });
    await expect(publishing.retry(owner, late)).rejects.toThrow(); expect(adapter.publish).not.toHaveBeenCalled();
  });
  it('AI 来源无法取消声明，平台权限和封面要求在确认前校验', async () => {
    const a = await bind(); media.inspect.mockResolvedValueOnce({ ...sample, aiGenerated: true });
    const d = await publishing.draft(owner, content()); expect((await publishing.preflight(owner, d.id, 0, [input(a.id)])).ok).toBe(false);
    const ai = await publishing.draft(owner, { ...content(), aiGenerated: true, aiLabelConfirmed: true });
    expect((await publishing.preflight(owner, ai.id, 0, [input(a.id)])).ok).toBe(false);
    expect((await publishing.preflight(owner, ai.id, 0, [input(a.id, 'platform_confirm')])).ok).toBe(true);
    expect((await publishing.preflight(owner, ai.id, 0, [{ ...input(a.id, 'platform_confirm'), scheduledAt: new Date(Date.now() + 60000).toISOString() }])).ok).toBe(false);
  });
  it('后台暂停需要写权限，恢复后不会补发已超时计划', async () => {
    const a = await bind(); const p = await plan([a.id]);
    const endpoint = `${await app.getUrl()}/api/v1/admin/social`;
    expect((await fetch(endpoint)).status).toBe(401);
    expect((await fetch(endpoint, { headers: { Authorization: 'Bearer viewer' } })).status).toBe(200);
    const patch = (role: string, key = 'global') => fetch(`${endpoint}/controls`, { method: 'PATCH', headers: { Authorization: `Bearer ${role}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ key, paused: true }) });
    expect((await patch('viewer')).status).toBe(403); expect(await controls.countDocuments({})).toBe(0);
    expect((await patch('editor', 'arbitrary:bad')).status).toBe(400); expect((await patch('editor')).status).toBe(200);
    await publishing.execute(p.targets[0].id); expect(adapter.publish).not.toHaveBeenCalled();
    expect((await targets.findOne({ id: p.targets[0].id }))!.status).toBe('retryable');
    await accounts.control('global', false); await targets.updateOne({ id: p.targets[0].id }, { $set: { nextRunAt: new Date(0), scheduledAt: new Date(Date.now() - 3600000) } });
    await publishing.execute(p.targets[0].id); expect((await targets.findOne({ id: p.targets[0].id }))!.status).toBe('missed'); expect(adapter.publish).not.toHaveBeenCalled();
  });
  it('明确上传失败最多自动准备五次，不能无限重试', async () => {
    const a = await bind(); const p = await plan([a.id]); const id = p.targets[0].id;
    adapter.upload.mockRejectedValue(new SocialError('retryable', 'NETWORK', '上传暂时失败'));
    for (let i = 0; i < 5; i++) { await targets.updateOne({ id }, { $set: { nextRunAt: new Date(0) } }); await publishing.execute(id); }
    expect((await targets.findOne({ id }))!).toMatchObject({ attempt: 5, status: 'failed' });
    await publishing.execute(id); expect(adapter.upload).toHaveBeenCalledTimes(5); expect(adapter.publish).not.toHaveBeenCalled();
  });
  it('灰度白名单限制绑定，回调消费授权码之前再次检查范围', async () => {
    const pending = await accounts.begin(owner, 'douyin');
    cfg.social!.rollout = { mode: 'allowlist', ownerIds: [] };
    await expect(accounts.begin(owner, 'douyin')).rejects.toThrow('灰度');
    await expect(accounts.callback('douyin', pending.state, pending.binding, 'code')).rejects.toThrow('灰度');
    expect(adapter.token).not.toHaveBeenCalled();
    cfg.social!.rollout.ownerIds = owner as any;
    await expect(accounts.begin(owner, 'douyin')).rejects.toThrow('灰度');
    cfg.social!.rollout.ownerIds = [owner]; expect(await bind()).toHaveProperty('id');
  });
  it('上传期间收缩灰度会阻止创建，已有作品查询和重新同步不受灰度收缩影响', async () => {
    const a = await bind(), p = await plan([a.id]), id = p.targets[0].id;
    adapter.upload.mockImplementationOnce(async () => { cfg.social!.rollout = { mode: 'allowlist' }; return 'uploaded'; });
    await publishing.execute(id); expect(adapter.publish).not.toHaveBeenCalled();
    expect((await targets.findOne({ id }))!.errorCode).toBe('ROLLOUT_RESTRICTED');
    cfg.social!.rollout!.accountIds = [a.id];
    await publishing.retry(owner, id); await publishing.execute(id); expect(adapter.publish).toHaveBeenCalledTimes(1);
    cfg.social!.rollout!.accountIds = [];
    await publishing.resync(owner, id); await publishing.execute(id);
    expect((await targets.findOne({ id }))!.status).toBe('published'); expect(adapter.publish).toHaveBeenCalledTimes(1);
  });
  it('同步恢复只准处理自己的已受理作品，并检查租约、权限和冷却', async () => {
    const a = await bind(), p = await plan([a.id]), id = p.targets[0].id;
    await expect(publishing.resync(owner, id)).rejects.toThrow();
    await publishing.execute(id);
    await expect(publishing.resync(other, id)).rejects.toThrow();
    await targets.updateOne({ id }, { $set: { leaseUntil: new Date(Date.now() + 60000) } });
    await expect(publishing.resync(owner, id)).rejects.toThrow();
    await targets.updateOne({ id }, { $unset: { leaseUntil: 1 }, $set: { nextRunAt: null, pollCount: 169 } });
    const endpoint = `${base}/targets/${id}/resync`;
    expect((await fetch(endpoint, { method: 'POST', headers: { Authorization: `Bearer ${owner}` } })).status).toBe(201);
    await expect(publishing.resync(owner, id)).rejects.toThrow('一分钟');
    expect((await targets.findOne({ id }))!.pollCount).toBe(0); expect(adapter.publish).toHaveBeenCalledTimes(1);
    await targets.updateOne({ id }, { $set: { status: 'unknown' } });
    await expect(publishing.resync(owner, id)).rejects.toThrow();
  });
  const healthyRuntime = async () => {
    await accountRows.updateMany({ status: 'active' }, { $set: { refreshExpiresAt: new Date(Date.now() + 7 * 86400000) } });
    await operations.schedulerSucceeded(); await redis.zadd('social:runtime:workers', Date.now(), 'fixture-worker');
    await redis.set('social:runtime:tools:fixture-worker', '1', 'EX', 120);
  };
  it('监控读取真实持久化状态，异常去重并在恢复时发出事件，指标不含账号信息', async () => {
    const a = await bind(), p = await plan([a.id]), id = p.targets[0].id;
    await healthyRuntime(); await targets.updateOne({ id }, { $set: { status: 'unknown' } });
    await operations.tick(); await operations.tick();
    expect(events.emitAsync).toHaveBeenCalledTimes(1);
    expect(events.emitAsync.mock.calls[0]).toMatchObject(['system.social_publish_alert', { type: SystemEventType.SOCIAL_PUBLISH_ALERT, severity: 'critical', payload: { check: 'unknown', platform: 'douyin', count: 1 } }]);
    const metricText = await monitoring.getMetrics(); expect(metricText).toContain('modelhub_social_targets{platform="douyin",status="unknown"} 1');
    expect(metricText).not.toContain(owner); expect(JSON.stringify(events.emitAsync.mock.calls)).not.toContain('fixture-secret');
    await targets.updateOne({ id }, { $set: { status: 'cancelled' } }); await operations.tick();
    expect(events.emitAsync).toHaveBeenCalledTimes(2);
    expect(events.emitAsync.mock.calls[1][1]).toMatchObject({ type: SystemEventType.SOCIAL_PUBLISH_RECOVERED, severity: 'info' });
  });
  it('监控发现任务积压、长期授权到期以及失联的消费者和调度器', async () => {
    const a = await bind(), p = await plan([a.id]);
    await targets.updateOne({ id: p.targets[0].id }, { $set: { nextRunAt: new Date(Date.now() - 11 * 60000) } });
    await accountRows.updateOne({ id: a.id }, { $set: { refreshExpiresAt: new Date(Date.now() + 3600000) } });
    await operations.tick();
    expect((await operations.snapshot())!.issues.map(i => i.key)).toEqual(expect.arrayContaining(['backlog', 'auth_expiry', 'worker', 'scheduler']));
  });
  it('失联持续超过启动窗口会告警，恢复时只发送一次恢复事件', async () => {
    const now = Date.now(), clock = jest.spyOn(Date, 'now').mockReturnValue(now + 180000);
    try {
      await operations.tick(); await operations.tick();
      expect(events.emitAsync.mock.calls.filter(c => c[1].type === SystemEventType.SOCIAL_PUBLISH_ALERT).map(c => c[1].payload.check)).toEqual(['scheduler', 'worker']);
      await healthyRuntime(); await operations.tick(); await operations.tick();
      expect(events.emitAsync.mock.calls.filter(c => c[1].type === SystemEventType.SOCIAL_PUBLISH_RECOVERED)).toHaveLength(2);
    } finally { clock.mockRestore(); }
  });
  it('媒体工具由实际 Worker 检查，工具缺失时消费者存活但环境未就绪', async () => {
    const previous = { role: process.env.PROCESS_TYPE, ffmpeg: process.env.SOCIAL_FFMPEG_PATH, ffprobe: process.env.SOCIAL_FFPROBE_PATH };
    try {
      process.env.PROCESS_TYPE = 'worker'; process.env.SOCIAL_FFMPEG_PATH = '__missing_social_ffmpeg__'; process.env.SOCIAL_FFPROBE_PATH = '__missing_social_ffprobe__';
      const worker = new SocialOperationsService(accounts, publishing, crypto, new MetricsService(), events as any);
      await worker.schedulerSucceeded(); await worker.tick();
      const snapshot = await worker.snapshot();
      expect(snapshot).toMatchObject({ workers: 1, workerToolsReady: false });
      expect(snapshot!.issues).toContainEqual(expect.objectContaining({ key: 'media_tools', critical: true }));
      expect((await worker.readiness()).checks).toContainEqual(expect.objectContaining({ key: 'media_tools', status: 'blocked' }));
    } finally {
      for (const [key, value] of Object.entries({ PROCESS_TYPE: previous.role, SOCIAL_FFMPEG_PATH: previous.ffmpeg, SOCIAL_FFPROBE_PATH: previous.ffprobe })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  });
  it('后台就绪检查需要权限，验证索引与运行环境且不泄露配置，也不伪造平台验收通过', async () => {
    await healthyRuntime(); await operations.tick();
    await db.collection('notification_rules').insertOne({ enabled: true, eventTypes: [SystemEventType.SOCIAL_PUBLISH_ALERT], severities: [] });
    const endpoint = `${await app.getUrl()}/api/v1/admin/social/readiness`;
    expect((await fetch(endpoint)).status).toBe(401);
    const response = await fetch(endpoint, { headers: { Authorization: 'Bearer viewer' } }); expect(response.status).toBe(200);
    const report = await response.json();
    expect(report).toMatchObject({ acceptanceComplete: false, rollout: { mode: 'all' } });
    expect(report.checks).toContainEqual(expect.objectContaining({ key: 'indexes', status: 'pass' }));
    expect(report.checks).toContainEqual(expect.objectContaining({ key: 'platform_acceptance', status: 'pending' }));
    expect(JSON.stringify(report)).not.toContain('fixture-secret'); expect(JSON.stringify(report)).not.toContain('encryptionKeys');
    await targets.collection.dropIndex('accountId_1_remoteId_1');
    try { expect((await operations.readiness()).checks).toContainEqual(expect.objectContaining({ key: 'indexes', status: 'blocked' })); }
    finally { await targets.createIndexes(); }
  });
  it('H5 回调校验原始签名和账号，重复事件不能重复创建或修改作品', async () => {
    const a = await bind(); const post = await plan([a.id], 'platform_confirm'); const id = post.targets[0].id;
    await publishing.execute(id); adapter.h5Link.mockResolvedValue({ shareId: 'tracked', url: 'snssdk1128://test', expiresAt: new Date(Date.now() + 3000000) }); await publishing.link(owner, id);
    await publishing.link(owner, id); expect(adapter.h5Link.mock.calls[1][2]).toBe('tracked');
    const event = { client_key: 'app', event: 'create_video', from_user_id: 'wrong-account', content: { share_id: 'tracked', item_id: 'h5-remote' } };
    const send = async (body: unknown, valid = true) => { const raw = JSON.stringify(body); return fetch(`${base}/webhooks/douyin`, { method: 'POST', body: raw, headers: { 'Content-Type': 'application/json', 'X-Douyin-Signature': createHash('sha1').update((valid ? 'fixture-secret' : 'wrong') + raw).digest('hex') } }); };
    expect((await send(event, false)).status).toBe(401); await send(event);
    expect((await targets.findOne({ id }))!.status).toBe('awaiting_confirmation');
    event.from_user_id = 'platform-owner'; await send(event); event.content.item_id = 'replayed-change'; await send(event);
    expect((await targets.findOne({ id }))!.remoteId).toBe('h5-remote'); expect(adapter.publish).not.toHaveBeenCalled();
  });
});
