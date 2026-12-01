import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Gauge } from 'prom-client';
import { randomUUID } from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { SocialAccountsService } from './social-accounts.service';
import { SocialPublishingService } from './social-publishing.service';
import { SocialCryptoService } from './social-crypto.service';
import { socialMediaTools } from './social-media.service';
import { MetricsService } from '../observability/metrics.service';
import { resolveProcessType } from '../common/process-type.util';
import { EventSeverity, SystemEventType } from '../notification/events/system-event.types';
import { SOCIAL_PLATFORMS, TARGET_STATES } from './social.types';

const execute = promisify(execFile);
const bounded = (value: number | undefined, fallback: number, min: number, max: number) => Number.isFinite(value) ? Math.max(min, Math.min(max, value!)) : fallback;
interface Issue { key: string; platform: string; message: string; count: number; critical?: boolean }
export interface Snapshot {
  sampledAt: string;
  states: Array<{ platform: string; status: string; count: number }>;
  issues: Issue[];
  schedulerAt: number;
  workerAt: number;
  workers: number;
  workerToolsReady: boolean;
}
export interface ReadinessCheck { key: string; status: 'pass' | 'blocked' | 'pending'; message: string }

@Injectable()
export class SocialOperationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SocialOperationsService.name);
  private readonly instanceId = randomUUID();
  private readonly role = resolveProcessType(process.env.PROCESS_TYPE);
  private readonly startedAt = Date.now();
  private timer?: NodeJS.Timeout;
  private running = false;
  private tools?: { sampledAt: number; ready: boolean };
  private readonly stateMetric: Gauge;
  private readonly issueMetric: Gauge;
  private readonly heartbeatMetric: Gauge;
  private readonly snapshotMetric: Gauge;
  private readonly enabledMetric: Gauge;

  constructor(private readonly accounts: SocialAccountsService, private readonly publishing: SocialPublishingService,
    private readonly crypto: SocialCryptoService, metrics: MetricsService, private readonly events: EventEmitter2) {
    this.stateMetric = new Gauge({ name: 'modelhub_social_targets', help: '按平台和状态统计的发布目标数', labelNames: ['platform', 'status'], registers: [metrics.registry] });
    this.issueMetric = new Gauge({ name: 'modelhub_social_issue_count', help: '发布中心异常计数', labelNames: ['platform', 'check'], registers: [metrics.registry] });
    this.heartbeatMetric = new Gauge({ name: 'modelhub_social_heartbeat_timestamp_seconds', help: '发布调度成功或消费者存活的最近时间', labelNames: ['role'], registers: [metrics.registry] });
    this.snapshotMetric = new Gauge({ name: 'modelhub_social_snapshot_timestamp_seconds', help: '发布监控最近成功采集时间', registers: [metrics.registry] });
    this.enabledMetric = new Gauge({ name: 'modelhub_social_enabled', help: '发布中心是否启用', registers: [metrics.registry] });
    this.enabledMetric.set(this.accounts.config.social?.enabled ? 1 : 0);
  }
  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), 30000); this.timer.unref(); void this.tick();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async schedulerSucceeded() {
    await this.accounts.redis.set('social:runtime:scheduler', String(Date.now()), 'EX', 86400);
  }
  private async workerHeartbeat() {
    if (!['worker', 'monolith'].includes(this.role)) return;
    if (!this.tools || Date.now() - this.tools.sampledAt > 300000) {
      const probes = await Promise.allSettled(Object.values(socialMediaTools()).map(path => execute(path, ['-version'], { timeout: 5000, maxBuffer: 65536, windowsHide: true })));
      this.tools = { sampledAt: Date.now(), ready: probes.every(p => p.status === 'fulfilled') };
    }
    await this.accounts.redis.set(`social:runtime:tools:${this.instanceId}`, this.tools.ready ? '1' : '0', 'EX', 120);
    await this.accounts.redis.zadd('social:runtime:workers', Date.now(), this.instanceId);
    await this.accounts.redis.zremrangebyscore('social:runtime:workers', '-inf', Date.now() - 86400000);
  }
  async tick() {
    this.enabledMetric.set(this.accounts.config.social?.enabled ? 1 : 0);
    if (this.running || !this.accounts.config.social?.enabled) return;
    this.running = true;
    try {
      await this.workerHeartbeat();
      // 各进程均可采集，以便 Scheduler 停止时仍能由 API/后台发现故障。
      await this.accounts.lock('monitor', async () => {
        const snapshot = await this.collect();
        await this.accounts.redis.set('social:runtime:snapshot', JSON.stringify(snapshot), 'EX', 86400);
        await this.notify(snapshot);
      });
      const snapshot = await this.snapshot();
      if (snapshot) this.updateMetrics(snapshot);
    } catch { this.logger.warn('发布监控采集暂未完成，请结合监控快照时间检查数据库与 Redis'); }
    finally { this.running = false; }
  }
  async snapshot(): Promise<Snapshot | null> {
    const raw = await this.accounts.redis.get('social:runtime:snapshot');
    try { return raw ? JSON.parse(raw) : null; } catch { return null; }
  }
  private async collect(): Promise<Snapshot> {
    const now = Date.now(), monitoring = this.accounts.config.social?.monitoring;
    const backlog = bounded(monitoring?.backlogMinutes, 10, 1, 1440) * 60000;
    const expiry = bounded(monitoring?.authExpiryHours, 24, 1, 720) * 3600000;
    const [groups, overdue, authorizations, businessAuth, scheduler, workerScores, workerIds] = await Promise.all([
      this.publishing.targets.aggregate([{ $group: { _id: { platform: '$platform', status: '$status' }, count: { $sum: 1 } } }]),
      this.publishing.targets.aggregate([{ $match: { cancelled: false, status: { $in: ['scheduled', 'retryable', 'preparing', 'uploading', 'submitting', 'processing', 'published'] }, nextRunAt: { $lte: new Date(now - backlog) } } }, { $group: { _id: '$platform', count: { $sum: 1 } } }]),
      this.accounts.accounts.aggregate([{ $match: { status: { $ne: 'revoked' } } }, { $group: { _id: '$platform', needsAuth: { $sum: { $cond: [{ $eq: ['$status', 'needs_auth'] }, 1, 0] } }, expiring: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'active'] }, { $gt: ['$refreshExpiresAt', new Date(0)] }, { $lte: ['$refreshExpiresAt', new Date(now + expiry)] }] }, 1, 0] } } } }]),
      this.accounts.accounts.countDocuments({ platform: 'douyin', status: 'active', businessStatus: 'needs_auth' }),
      this.accounts.redis.get('social:runtime:scheduler'),
      this.accounts.redis.zrevrange('social:runtime:workers', 0, 0, 'WITHSCORES'),
      this.accounts.redis.zrangebyscore('social:runtime:workers', now - 90000, '+inf'),
    ]);
    const tools = workerIds.length ? await this.accounts.redis.mget(workerIds.map(id => `social:runtime:tools:${id}`)) : [];
    const states = groups.map(g => ({ ...g._id, count: g.count }));
    const schedulerAt = Number(scheduler || 0), workerAt = Number(workerScores[1] || 0), issues: Issue[] = [];
    for (const platform of SOCIAL_PLATFORMS) {
      const unknown = states.find(s => s.platform === platform && s.status === 'unknown')?.count || 0;
      const delayed = overdue.find(s => s._id === platform)?.count || 0, auth = authorizations.find(s => s._id === platform);
      if (unknown) issues.push({ key: 'unknown', platform, count: unknown, critical: true, message: '存在提交结果不明的作品，请人工核实，禁止自动重发' });
      if (delayed) issues.push({ key: 'backlog', platform, count: delayed, message: '存在超过调度阈值仍未执行的发布或同步任务，请检查暂停范围和队列' });
      const needsAuth = (auth?.needsAuth || 0) + (platform === 'douyin' && this.accounts.config.social?.platforms?.douyin?.queryMode === 'business' ? businessAuth : 0);
      if (needsAuth) issues.push({ key: 'needs_auth', platform, count: needsAuth, message: '平台账号或经营数据权限需要重新授权' });
      if (auth?.expiring) issues.push({ key: 'auth_expiry', platform, count: auth.expiring, message: '平台长期授权即将到期，请提前重新授权' });
    }
    if (now - schedulerAt > 90000) issues.push({ key: 'scheduler', platform: 'all', count: 1, critical: true, message: '发布调度成功心跳已超过 90 秒' });
    if (!workerIds.length) issues.push({ key: 'worker', platform: 'all', count: 1, critical: true, message: '最近 90 秒没有发布消费者心跳' });
    if (workerIds.length && tools.some(t => t !== '1')) issues.push({ key: 'media_tools', platform: 'all', count: tools.filter(t => t !== '1').length, critical: true, message: '发布消费者缺少可执行的 FFmpeg 或 FFprobe' });
    return { sampledAt: new Date(now).toISOString(), states, issues, schedulerAt, workerAt, workers: workerIds.length, workerToolsReady: !!workerIds.length && tools.every(t => t === '1') };
  }
  private updateMetrics(snapshot: Snapshot) {
    this.stateMetric.reset(); this.issueMetric.reset();
    for (const platform of SOCIAL_PLATFORMS) for (const status of TARGET_STATES) this.stateMetric.set({ platform, status }, snapshot.states.find(s => s.platform === platform && s.status === status)?.count || 0);
    for (const platform of [...SOCIAL_PLATFORMS, 'all']) for (const check of ['unknown', 'backlog', 'needs_auth', 'auth_expiry', 'scheduler', 'worker', 'media_tools']) this.issueMetric.set({ platform, check }, 0);
    for (const issue of snapshot.issues) this.issueMetric.set({ platform: issue.platform, check: issue.key }, issue.count);
    this.heartbeatMetric.set({ role: 'worker' }, snapshot.workerAt / 1000);
    this.heartbeatMetric.set({ role: 'scheduler' }, snapshot.schedulerAt / 1000);
    this.snapshotMetric.set(Date.parse(snapshot.sampledAt) / 1000);
  }
  private async notify(snapshot: Snapshot) {
    const cooldown = bounded(this.accounts.config.social?.monitoring?.cooldownMinutes, 15, 1, 1440) * 60000;
    for (const platform of [...SOCIAL_PLATFORMS, 'all']) for (const check of ['unknown', 'backlog', 'needs_auth', 'auth_expiry', 'scheduler', 'worker', 'media_tools']) {
      const key = `social:alert:${platform}:${check}`, raw = await this.accounts.redis.get(key);
      const previous = raw ? JSON.parse(raw) as { active: boolean; notifiedAt: number } : undefined;
      const issue = snapshot.issues.find(i => i.platform === platform && i.key === check), active = !!issue;
      if (!active && !previous?.active || active && previous?.active && Date.now() - previous.notifiedAt < cooldown) continue;
      // 启动期间先展示就绪状态，为 Worker 和 Scheduler 留出两分钟启动窗口。
      if (active && ['worker', 'scheduler', 'media_tools'].includes(check) && Date.now() - this.startedAt < 120000) continue;
      const type = active ? SystemEventType.SOCIAL_PUBLISH_ALERT : SystemEventType.SOCIAL_PUBLISH_RECOVERED;
      await this.events.emitAsync(`system.${type}`, { type, severity: active ? issue.critical ? EventSeverity.CRITICAL : EventSeverity.WARNING : EventSeverity.INFO,
        timestamp: new Date(), source: 'SocialOperationsService', payload: { platform, check, count: issue?.count || 0, message: issue?.message || '发布中心异常已恢复' } });
      await this.accounts.redis.set(key, JSON.stringify({ active, notifiedAt: Date.now() }));
    }
  }
  async readiness() {
    const checks: ReadinessCheck[] = [], cfg = this.accounts.config.social;
    const add = (key: string, passed: boolean, message: string) => checks.push({ key, status: passed ? 'pass' : 'blocked', message });
    add('enabled', cfg?.enabled === true, '发布中心开关');
    add('crypto', this.crypto.ready, '平台凭证加密密钥');
    try { this.accounts.publicUrl(); add('public_url', true, '门户 HTTPS 地址'); } catch { add('public_url', false, '需要门户 HTTPS 根地址'); }
    add('media_hosts', !!cfg?.mediaHosts?.length && cfg.mediaHosts.every(host => /^[a-z0-9.-]+$/i.test(host) && !host.includes('..')), '素材 HTTPS 域名白名单');
    const rollout = cfg?.rollout;
    const validIds = (ids?: string[]) => ids === undefined || Array.isArray(ids) && ids.every(id => typeof id === 'string' && !!id.trim());
    add('rollout', !rollout || rollout.mode === 'all' || rollout.mode === 'allowlist' && validIds(rollout.ownerIds) && validIds(rollout.accountIds) && !!(rollout.ownerIds?.length || rollout.accountIds?.length), '灰度模式和开放范围');
    try {
      const models = Object.values(this.publishing.posts.db.models).filter(m => m.collection.collectionName.startsWith('social_'));
      const indexes = await Promise.all(models.map(async m => {
        const actual = await m.listIndexes();
        return m.schema.indexes().filter(([, options]) => options.unique).every(([key, options]) => actual.some(i => i.unique && !i.sparse && JSON.stringify(i.key) === JSON.stringify(key) && JSON.stringify(i.partialFilterExpression || {}) === JSON.stringify(options.partialFilterExpression || {})));
      }));
      add('indexes', models.length >= 7 && indexes.every(Boolean), '数据库发布幂等与账号归属唯一索引（只读检查，不自动建索引）');
    } catch { add('indexes', false, '无法确认数据库发布唯一索引'); }
    let snapshot: Snapshot | null = null;
    try { await this.accounts.redis.ping(); add('redis', true, 'Redis 连接'); snapshot = await this.snapshot(); } catch { add('redis', false, 'Redis 连接不可用'); }
    const fresh = !!snapshot && Date.now() - Date.parse(snapshot.sampledAt) < 90000;
    add('monitor', fresh, '监控快照在 90 秒内更新');
    add('worker', fresh && !!snapshot?.workers, '发布消费者存活');
    add('scheduler', fresh && !!snapshot && Date.now() - snapshot.schedulerAt < 90000, '发布调度成功心跳');
    add('media_tools', fresh && snapshot?.workerToolsReady === true, '所有在线发布消费者的 FFmpeg / FFprobe 可执行');
    try {
      const rules = await this.publishing.posts.db.collection('notification_rules').countDocuments({ enabled: true, $and: [
        { $or: [{ eventTypes: SystemEventType.SOCIAL_PUBLISH_ALERT }, { eventTypes: { $size: 0 } }] },
        { $or: [{ severities: { $in: [EventSeverity.WARNING, EventSeverity.CRITICAL] } }, { severities: { $size: 0 } }] },
      ] });
      add('notification_rules', rules > 0, '存在匹配发布异常的启用通知规则；渠道送达需单独验收');
    } catch { add('notification_rules', false, '无法确认发布异常通知规则'); }
    const platforms = [];
    for (const platform of SOCIAL_PLATFORMS) {
      const capability = this.accounts.capabilities(platform), platformConfig = cfg?.platforms?.[platform];
      let callback = false;
      try { const url = new URL(platformConfig?.redirectUri || ''); callback = url.origin === this.accounts.publicUrl() && url.pathname === `/api/v1/social/oauth/${platform}/callback` && !url.search && !url.hash && !url.username && !url.password; } catch { /* 仅报告缺失，不返回配置内容。 */ }
      if (platformConfig?.enabled) {
        const name = platform === 'douyin' ? '抖音' : '快手';
        add(`${platform}_application`, capability.configured && callback && !!platformConfig.scopes?.includes('user_info'), `${name}应用、用户资料权限和精确回调地址`);
        if (platformConfig.directPublish) add(`${platform}_direct`, capability.directVideo, `${name}直接视频投稿配置与权限`);
        if (platformConfig.h5Publish) add(`${platform}_h5`, capability.platformConfirm, `${name}平台确认发布配置与权限`);
        if (platformConfig.queryEnabled) add(`${platform}_query`, capability.query, `${name}当前数据适配合同的配置与权限`);
        if (platformConfig.queryMode) add(`${platform}_query_mode`, ['oauth', 'business'].includes(platformConfig.queryMode) && (platform === 'douyin' || platformConfig.queryMode === 'oauth'), `${name}数据查询合同类型`);
      }
      const evidence = await Promise.allSettled([
        this.accounts.accounts.countDocuments({ platform, status: 'active', appId: platformConfig?.clientId || '' }),
        this.publishing.targets.countDocuments({ platform, status: 'published', checkedAt: { $exists: true }, remoteId: { $type: 'string' } }),
      ]);
      platforms.push({ platform, enabled: platformConfig?.enabled === true, configured: capability.configured && callback,
        usable: capability.configured && callback && (capability.directVideo || capability.platformConfirm),
        boundAccounts: evidence[0].status === 'fulfilled' ? evidence[0].value : null,
        verifiedPosts: evidence[1].status === 'fulfilled' ? evidence[1].value : null,
        approval: 'pending', message: '当前库记录仅作联调线索；应用资质、真实授权、投稿及渠道送达仍需核对平台证据' });
    }
    add('platform_selection', platforms.some(p => p.enabled && p.usable), '至少一个平台已配置可用发布路径');
    checks.push({ key: 'platform_acceptance', status: 'pending', message: '真实平台审批、授权、发布、数据权限及告警送达需要人工验收' });
    return { sampledAt: new Date().toISOString(), configurationReady: checks.filter(c => c.status !== 'pending').every(c => c.status === 'pass') && platforms.some(p => p.enabled && p.usable),
      acceptanceComplete: false, checks, platforms, runtime: snapshot,
      rollout: { mode: rollout?.mode || 'all', owners: rollout?.ownerIds?.length || 0, accounts: rollout?.accountIds?.length || 0 } };
  }
}
