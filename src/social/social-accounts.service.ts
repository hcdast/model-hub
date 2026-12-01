import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import Redis from 'ioredis';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { APP_CONFIG } from '../config/config.module';
import { AppConfig } from '../config/interfaces/config.interface';
import { REDIS_CLIENT } from '../redis/redis.constants';
import { SocialAccount, SocialCredential, SocialControl, SocialPublishTarget } from '../database/schemas/social.schema';
import { PortalUser } from '../database/schemas/portal-user.schema';
import { AuditLog } from '../database/schemas/audit-log.schema';
import { SocialAdapterService } from './social-adapter.service';
import { SocialCryptoService } from './social-crypto.service';
import { safeSocialError, SOCIAL_PLATFORMS, SocialError, SocialPlatform, SOCIAL_DURABLE_WRITE } from './social.types';

export const socialHash = (value: string) => createHash('sha256').update(value).digest('hex');
interface SavedGrant {
  accessToken: string; refreshToken?: string;
  business?: { token: string; refreshToken?: string; expiresAt: number; refreshExpiresAt?: number };
}
@Injectable()
export class SocialAccountsService {
  constructor(@Inject(APP_CONFIG) readonly config: AppConfig, @Inject(REDIS_CLIENT) readonly redis: Redis,
    @InjectModel(SocialAccount.name) readonly accounts: Model<SocialAccount>,
    @InjectModel(SocialCredential.name) private readonly credentials: Model<SocialCredential>,
    @InjectModel(SocialControl.name) private readonly controls: Model<SocialControl>,
    @InjectModel(SocialPublishTarget.name) private readonly targets: Model<SocialPublishTarget>,
    @InjectModel(PortalUser.name) private readonly users: Model<PortalUser>,
    @InjectModel(AuditLog.name) private readonly audits: Model<AuditLog>,
    readonly adapter: SocialAdapterService, private readonly crypto: SocialCryptoService) {}

  async lock<T>(key: string, fn: () => Promise<T>, ttl = 120000): Promise<T> {
    const id = randomUUID(), redisKey = `social:lock:${key}`;
    if (!await this.redis.set(redisKey, id, 'PX', ttl, 'NX')) throw new ConflictException('相关操作正在进行，请稍后再试');
    try { return await fn(); }
    finally { await this.redis.eval("if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0", 1, redisKey, id); }
  }
  publicUrl() {
    const value = this.config.social?.publicUrl || this.config.portalAuth?.publicUrl;
    const url = new URL(value || 'invalid:');
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new BadRequestException('发布中心 publicUrl 必须配置为 HTTPS 站点根地址');
    return url.origin;
  }
  async user(ownerId: string) {
    const user = await this.users.findOne({ _id: ownerId, status: 'active', deletedAt: { $exists: false } }).lean();
    if (!user) throw new UnauthorizedException('用户状态已失效');
    return user;
  }
  async audit(ownerId: string, action: string, resourceId: string, detail?: Record<string, unknown>) {
    await this.audits.create({ operator: ownerId, action: `social.${action}`, resource: 'social', resourceId, result: 'success', detail });
  }
  async paused(ownerId: string, platform: SocialPlatform, accountId?: string): Promise<boolean> {
    if (!this.config.social?.enabled || this.config.social.platforms?.[platform]?.paused) return true;
    return !!await this.controls.exists({ key: { $in: ['global', `platform:${platform}`, `user:${ownerId}`, ...(accountId ? [`account:${accountId}`] : [])] }, paused: true });
  }
  assertRollout(ownerId: string, accountId?: string) {
    const rollout = this.config.social?.rollout;
    if (!rollout || rollout.mode === 'all') return;
    if (rollout.mode === 'allowlist' && (Array.isArray(rollout.ownerIds) && rollout.ownerIds.includes(ownerId) || accountId && Array.isArray(rollout.accountIds) && rollout.accountIds.includes(accountId))) return;
    throw new SocialError('invalid', 'ROLLOUT_RESTRICTED', '发布中心正在灰度开放，该用户或账号尚未加入开放范围');
  }
  capabilities(platform: SocialPlatform, account?: SocialAccount) {
    let configured = false;
    try { this.adapter.settings(platform); this.publicUrl(); configured = true; } catch { /* 配置未就绪时仅返回状态。 */ }
    const cfg = this.config.social?.platforms?.[platform];
    const has = (scope: string) => !!cfg?.scopes?.includes(scope) && (!account || account.scopes.includes(scope));
    const active = configured && (!account || account.status === 'active' && !account.paused && account.appId === cfg?.clientId);
    const business = platform === 'douyin' && cfg?.queryMode === 'business';
    const queryScope = business ? !!cfg.businessTokenSecret && !!cfg.scopes?.includes('video.data.bind') && (!account || account.businessStatus === 'active' && account.businessScopes?.includes('video.data.bind'))
      : has(platform === 'douyin' ? 'video.data' : 'user_video_info');
    return { platform, configured, active, directVideo: active && cfg?.directPublish === true && has(platform === 'douyin' ? 'video.create.bind' : 'user_video_publish'),
      platformConfirm: active && platform === 'douyin' && cfg?.h5Publish === true && ['aweme.share', 'h5.share', 'open.get.ticket'].every(scope => cfg.scopes?.includes(scope)),
      query: active && cfg?.queryEnabled === true && queryScope,
      queryMode: business ? 'business' : 'oauth', businessConnect: active && business && !!cfg?.businessTokenSecret && !!cfg.scopes?.includes('video.data.bind'),
      aiDirect: cfg?.aiDirectPublishApproved === true, directImage: false,
      reason: configured ? '能力以平台审批、账号授权和素材检查结果为准' : '平台应用、回调地址或凭证加密尚未配置', maxMediaBytes: 128 * 1024 * 1024 };
  }
  platforms() { return SOCIAL_PLATFORMS.map(p => this.capabilities(p)); }
  view(account: SocialAccount) {
    const { id, platform, nickname, avatar, remark, scopes, status, paused, expiresAt, refreshExpiresAt, checkedAt, businessStatus, businessScopes, businessExpiresAt, businessCheckedAt } = account;
    return { id, platform, nickname, avatar, remark, scopes, status, paused, expiresAt, refreshExpiresAt, checkedAt, businessStatus, businessScopes, businessExpiresAt, businessCheckedAt, capabilities: this.capabilities(platform, account) };
  }
  async list(ownerId: string) { return (await this.accounts.find({ ownerId, status: { $ne: 'revoked' } }).sort({ createdAt: -1 }).lean()).map(a => this.view(a)); }
  async owned(ownerId: string, id: string) {
    const account = await this.accounts.findOne({ ownerId, id }).lean();
    if (!account) throw new NotFoundException('平台账号不存在');
    return account;
  }
  async begin(ownerId: string, platform: SocialPlatform, accountId?: string) {
    const user = await this.user(ownerId); this.publicUrl();
    const redirect = new URL(this.adapter.settings(platform).redirectUri);
    if (redirect.origin !== this.publicUrl() || redirect.protocol !== 'https:' || redirect.username || redirect.password || redirect.hash) throw new BadRequestException('平台回调必须使用门户同源 HTTPS 地址');
    if (accountId && (await this.owned(ownerId, accountId)).platform !== platform) throw new BadRequestException('重新授权的平台不匹配');
    this.assertRollout(ownerId, accountId);
    const state = randomBytes(32).toString('base64url'), binding = randomBytes(32).toString('base64url');
    const url = this.adapter.authorizationUrl(platform, state);
    await this.redis.set(`social:oauth:${state}`, JSON.stringify({ ownerId, platform, accountId, authVersion: user.authVersion ?? 0, bindingHash: socialHash(binding) }), 'EX', 600);
    await this.audit(ownerId, 'authorization.start', accountId || platform);
    return { url, state, binding };
  }
  async callback(platform: SocialPlatform, state: string, binding: string | undefined, code: string, error?: string) {
    if (!/^[\w-]{43}$/.test(state) || !binding) throw new UnauthorizedException('授权会话无效或已过期');
    const pending = await this.redis.get(`social:oauth:${state}`);
    if (!pending) throw new UnauthorizedException('授权会话无效或已使用');
    const session = JSON.parse(pending);
    if (session.bindingHash !== socialHash(binding) || session.platform !== platform) throw new UnauthorizedException('授权会话无效');
    // 先核对浏览器，再以整条记录比较并原子消费，两个并发回调仅一个能交换授权码。
    const raw = await this.redis.eval("local v=redis.call('GET',KEYS[1]); if v~=ARGV[1] then return nil end; redis.call('DEL',KEYS[1]); return v", 1, `social:oauth:${state}`, pending);
    if (typeof raw !== 'string') throw new UnauthorizedException('授权会话无效或已使用');
    const saved = JSON.parse(raw) as { ownerId: string; accountId?: string; authVersion: number };
    this.assertRollout(saved.ownerId, saved.accountId);
    const user = await this.user(saved.ownerId);
    if ((user.authVersion ?? 0) !== saved.authVersion) throw new UnauthorizedException('登录状态已变化，请重新绑定');
    if (error || !code || code.length > 4096) throw new BadRequestException('平台授权已取消或授权码无效');
    const grant = await this.adapter.token(platform, code), profile = await this.adapter.profile(platform, grant);
    if (!grant.scopes?.includes('user_info') || !grant.openId) throw new BadRequestException('平台未授予用户资料权限');
    const cfg = this.adapter.settings(platform);
    return this.lock(`owner:${saved.ownerId}`, () => this.lock(`identity:${socialHash(`${platform}:${cfg.clientId}:${grant.openId}`)}`, async () => {
      const existing = await this.accounts.findOne({ platform, appId: cfg.clientId, openId: grant.openId }).lean();
      if (existing && existing.ownerId !== saved.ownerId) throw new ConflictException('该平台账号已有归属，请联系管理员处理归属转移');
      if (saved.accountId && existing?.id !== saved.accountId) throw new ConflictException('重新授权的账号与原账号不一致');
      if ((!existing || existing.status === 'revoked') && await this.accounts.countDocuments({ ownerId: saved.ownerId, status: { $ne: 'revoked' } }) >= (this.config.social?.maxAccounts || 20)) throw new BadRequestException('已达到平台账号绑定数量上限');
      const id = existing?.id || randomUUID();
      return this.lock(`account:${id}`, () => this.lock(`credential:${id}`, async () => {
        const current = await this.accounts.findOne({ id }).lean();
        const version = (current?.authVersion || 0) + 1;
        const accountData = { ownerId: saved.ownerId, platform, appId: cfg.clientId, openId: grant.openId, ...profile, scopes: grant.scopes,
          status: 'active', businessStatus: 'not_connected', businessScopes: [], authVersion: version, expiresAt: new Date(Date.now() + grant.expiresIn * 1000),
          refreshExpiresAt: grant.refreshExpiresIn ? new Date(Date.now() + grant.refreshExpiresIn * 1000) : undefined, checkedAt: new Date() };
        await this.credentials.updateOne({ accountId: id }, { $set: { encrypted: this.crypto.seal({ accessToken: grant.accessToken, refreshToken: grant.refreshToken }, id), version } }, { upsert: true });
        const account = await this.accounts.findOneAndUpdate({ id }, { $set: accountData, $setOnInsert: { id }, $unset: { businessExpiresAt: 1, businessCheckedAt: 1 } }, { upsert: true, new: true, ...SOCIAL_DURABLE_WRITE }).lean();
        await this.audit(saved.ownerId, 'account.bound', id, { platform });
        return this.view(account!);
      }));
    }));
  }
  async update(ownerId: string, id: string, remark: string) {
    await this.owned(ownerId, id);
    await this.accounts.updateOne({ id, ownerId }, { $set: { remark } });
    return this.view(await this.owned(ownerId, id));
  }
  async unbind(ownerId: string, id: string) {
    return this.lock(`account:${id}`, () => this.lock(`credential:${id}`, async () => {
      await this.owned(ownerId, id);
      await this.accounts.updateOne({ id, ownerId }, { $set: { status: 'revoked' }, $inc: { authVersion: 1 } }, SOCIAL_DURABLE_WRITE);
      await this.credentials.deleteOne({ accountId: id });
      await this.targets.updateMany({ accountId: id, ownerId, status: { $in: ['scheduled', 'retryable', 'needs_auth', 'preparing', 'uploading', 'awaiting_confirmation'] } }, { $set: { cancelled: true, status: 'cancelled', errorMessage: '账号已解绑' } });
      await this.audit(ownerId, 'account.unbound', id);
      return { id };
    }));
  }
  async available(ownerId: string, id: string, version?: number, forPublication = true) {
    await this.user(ownerId);
    const account = await this.owned(ownerId, id);
    if (forPublication) this.assertRollout(ownerId, id);
    if (account.status !== 'active' || version !== undefined && version !== account.authVersion) throw new SocialError('auth', 'AUTH_CHANGED', '账号授权已变化，请重新确认此发布计划');
    if (account.paused || await this.paused(ownerId, account.platform, id)) throw new SocialError('retryable', 'PAUSED', '该账号或平台已暂停发布');
    if (this.adapter.settings(account.platform).clientId !== account.appId) throw new SocialError('auth', 'APP_CHANGED', '应用配置已变化，请重新绑定');
    return account;
  }
  async accessToken(account: SocialAccount): Promise<string> {
    return this.lock(`credential:${account.id}`, async () => {
      const current = await this.owned(account.ownerId, account.id);
      const row = await this.credentials.findOne({ accountId: account.id }).select('+encrypted').lean();
      if (current.status !== 'active' || current.authVersion !== account.authVersion || !row || row.version !== current.authVersion) throw new SocialError('auth', 'CREDENTIAL_INVALID', '凭证已失效，请重新授权');
      const saved = this.crypto.open<SavedGrant>(row.encrypted, account.id);
      if (current.expiresAt && current.expiresAt.getTime() > Date.now() + 300000) return saved.accessToken;
      if (!saved.refreshToken || !current.refreshExpiresAt || current.refreshExpiresAt.getTime() <= Date.now()) {
        await this.accounts.updateOne({ id: account.id, authVersion: current.authVersion }, { $set: { status: 'needs_auth' } });
        throw new SocialError('auth', 'AUTH_EXPIRED', '平台授权已过期，请重新授权');
      }
      try {
        const grant = await this.adapter.token(account.platform, saved.refreshToken, true);
        if (grant.openId && grant.openId !== current.openId) throw new SocialError('auth', 'IDENTITY_CHANGED', '刷新后的账号身份不一致');
        const scopes = grant.scopes ?? current.scopes;
        const refreshed = await this.credentials.updateOne({ accountId: account.id, version: row.version, encrypted: row.encrypted }, { $set: { encrypted: this.crypto.seal({ ...saved, accessToken: grant.accessToken, refreshToken: grant.refreshToken || saved.refreshToken }, account.id) } });
        if (!refreshed.modifiedCount) throw new SocialError('auth', 'AUTH_CHANGED', '授权已变化');
        await this.accounts.updateOne({ id: account.id, status: 'active', authVersion: current.authVersion }, { $set: { scopes, expiresAt: new Date(Date.now() + grant.expiresIn * 1000),
          refreshExpiresAt: new Date(Math.min(current.refreshExpiresAt.getTime(), grant.refreshExpiresIn ? Date.now() + grant.refreshExpiresIn * 1000 : current.refreshExpiresAt.getTime())), checkedAt: new Date() } });
        return grant.accessToken;
      } catch (e) {
        const error = safeSocialError(e);
        if (error.kind === 'auth') await this.accounts.updateOne({ id: account.id, authVersion: current.authVersion }, { $set: { status: 'needs_auth' } });
        throw error;
      }
    });
  }
  async connectBusiness(ownerId: string, id: string) {
    const account = await this.available(ownerId, id);
    if (!this.capabilities(account.platform, account).businessConnect) throw new BadRequestException('该账号尚未配置抖音经营数据接入');
    await this.businessAccessToken(account, true);
    await this.audit(ownerId, 'account.business.connected', id);
    return this.view(await this.owned(ownerId, id));
  }
  async queryToken(account: SocialAccount) {
    return account.platform === 'douyin' && this.config.social?.platforms?.douyin?.queryMode === 'business'
      ? this.businessAccessToken(account) : this.accessToken(account);
  }
  async queryPost(account: SocialAccount, token: string, remoteId: string) {
    try { return await this.adapter.query(account, token, remoteId); }
    catch (error) {
      if (account.platform === 'douyin' && this.config.social?.platforms?.douyin?.queryMode === 'business' && safeSocialError(error).kind === 'auth') {
        await this.accounts.updateOne({ id: account.id, authVersion: account.authVersion }, { $set: { businessStatus: 'needs_auth' } });
      }
      throw error;
    }
  }
  private async businessAccessToken(account: SocialAccount, connect = false): Promise<string> {
    return this.lock(`credential:${account.id}`, async () => {
      const current = await this.owned(account.ownerId, account.id);
      const row = await this.credentials.findOne({ accountId: account.id }).select('+encrypted').lean();
      if (current.status !== 'active' || current.authVersion !== account.authVersion || !row || row.version !== current.authVersion) throw new SocialError('auth', 'AUTH_CHANGED', '账号已解绑或重新授权');
      if (current.platform !== 'douyin' || this.adapter.settings('douyin').clientId !== current.appId) throw new SocialError('auth', 'APP_CHANGED', '应用配置已变化，请重新绑定');
      const saved = this.crypto.open<SavedGrant>(row.encrypted, account.id);
      try {
        if (!connect && current.businessStatus === 'needs_auth') throw new SocialError('auth', 'BUSINESS_NEEDS_AUTH', '请在账号中心重新连接抖音经营数据权限');
        let business = saved.business;
        if (connect && current.businessStatus === 'needs_auth') business = undefined;
        // 接入由用户主动触发；已有凭证可复用，避免并发签发相互覆盖。
        if (!business && !connect) throw new SocialError('auth', 'BUSINESS_NOT_CONNECTED', '请在账号中心连接抖音经营数据权限');
        if (!business || business.expiresAt <= Date.now() + 300000) {
          if (connect && !await this.redis.set(`social:business:connect:${account.id}`, '1', 'EX', 60, 'NX')) throw new ConflictException('经营权限连接正在冷却，请一分钟后重试');
          if (business && !connect && (!business.refreshToken || !business.refreshExpiresAt || business.refreshExpiresAt <= Date.now())) throw new SocialError('auth', 'BUSINESS_EXPIRED', '经营授权需要重新确认，请连接经营数据权限');
          const canRefresh = business?.refreshToken && business.refreshExpiresAt && business.refreshExpiresAt > Date.now();
          const grant = await this.adapter.businessToken(current, canRefresh ? business!.refreshToken : undefined);
          const refreshExpiresAt = grant.refreshExpiresIn ? Date.now() + grant.refreshExpiresIn * 1000 : business?.refreshExpiresAt;
          business = { token: grant.token, refreshToken: grant.refreshToken || (canRefresh ? business?.refreshToken : undefined), expiresAt: Date.now() + grant.expiresIn * 1000,
            refreshExpiresAt: canRefresh && business?.refreshExpiresAt && refreshExpiresAt ? Math.min(business.refreshExpiresAt, refreshExpiresAt) : refreshExpiresAt };
          // 刷新凭证可能轮换，先持久化再查询授权范围，网络错误不会丢失轮换结果。
          const changed = await this.credentials.updateOne({ accountId: account.id, version: row.version, encrypted: row.encrypted },
            { $set: { encrypted: this.crypto.seal({ ...saved, business }, account.id) } }, SOCIAL_DURABLE_WRITE);
          if (!changed.modifiedCount) throw new SocialError('auth', 'AUTH_CHANGED', '授权已变化，请重新连接');
        }
        const scopes = await this.adapter.businessScopes(business.token);
        const allowed = scopes.includes('video.data.bind');
        await this.accounts.updateOne({ id: account.id, status: 'active', authVersion: current.authVersion }, { $set: {
          businessStatus: allowed ? 'active' : 'needs_auth', businessScopes: scopes, businessExpiresAt: new Date(business.expiresAt), businessCheckedAt: new Date(),
        } }, SOCIAL_DURABLE_WRITE);
        if (!allowed) throw new SocialError('auth', 'BUSINESS_SCOPE_MISSING', '平台未授予视频经营数据权限，请先完成 PC 扫码经营授权');
        return business.token;
      } catch (error) {
        if (safeSocialError(error).kind === 'auth') await this.accounts.updateOne({ id: account.id, authVersion: current.authVersion }, { $set: { businessStatus: 'needs_auth' } });
        throw error;
      }
    });
  }
  async control(key: string, paused: boolean) {
    if (!/^(global|platform:(douyin|kuaishou)|user:[a-f\d]{24}|account:[a-f\d-]{36})$/.test(key)) throw new BadRequestException('暂停范围无效');
    await this.controls.updateOne({ key }, { $set: { paused } }, { upsert: true, ...SOCIAL_DURABLE_WRITE });
    return { key, paused };
  }
}
