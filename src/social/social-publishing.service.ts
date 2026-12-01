import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { InjectQueue } from '@nestjs/bull';
import { Model } from 'mongoose';
import { Queue } from 'bull';
import { randomUUID } from 'crypto';
import { APP_CONFIG } from '../config/config.module';
import { AppConfig } from '../config/interfaces/config.interface';
import { SocialAccount, SocialPost, SocialPublishTarget, SocialPublishAttempt, SocialMetricSnapshot, SocialControl } from '../database/schemas/social.schema';
import { SocialAccountsService } from './social-accounts.service';
import { SocialMediaService } from './social-media.service';
import { MediaSnapshot, PostContent, safeSocialError, SocialError, TargetInput, SOCIAL_DURABLE_WRITE } from './social.types';

@Injectable()
export class SocialPublishingService {
  private readonly logger = new Logger(SocialPublishingService.name);
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig, readonly accounts: SocialAccountsService,
    private readonly media: SocialMediaService,
    @InjectModel(SocialPost.name) readonly posts: Model<SocialPost>,
    @InjectModel(SocialPublishTarget.name) readonly targets: Model<SocialPublishTarget>,
    @InjectModel(SocialPublishAttempt.name) private readonly attempts: Model<SocialPublishAttempt>,
    @InjectModel(SocialMetricSnapshot.name) private readonly metrics: Model<SocialMetricSnapshot>,
    @InjectModel(SocialControl.name) private readonly controls: Model<SocialControl>,
    @InjectQueue('social-publish') private readonly queue: Queue) {}

  async draft(ownerId: string, content: PostContent, draftTargets: TargetInput[] = []) {
    if (!this.config.social?.enabled) throw new BadRequestException('发布中心尚未启用');
    const post = await this.posts.create({ id: randomUUID(), ownerId, content, draftTargets });
    return this.get(ownerId, post.id);
  }
  async get(ownerId: string, id: string) {
    const post = await this.posts.findOne({ id, ownerId }).select('-confirmationKey').lean();
    if (!post) throw new NotFoundException('发布草稿不存在');
    const targets = await this.targets.find({ postId: id, ownerId }).select('-leaseId -leaseUntil -shareId -shareExpiresAt').lean();
    return { ...post, targets };
  }
  async update(ownerId: string, id: string, revision: number, content: PostContent, draftTargets: TargetInput[] = []) {
    const changed = await this.posts.updateOne({ id, ownerId, revision, status: 'draft' }, { $set: { content, draftTargets }, $inc: { revision: 1 } });
    if (!changed.modifiedCount) throw new ConflictException('草稿已提交或已被修改，请刷新');
    return this.get(ownerId, id);
  }
  async list(ownerId: string, page: number, pageSize: number) {
    const [posts, total] = await Promise.all([this.posts.find({ ownerId }).select('-confirmationKey').sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).lean(), this.posts.countDocuments({ ownerId })]);
    const targets = await this.targets.find({ ownerId, postId: { $in: posts.map(p => p.id) } }).select('-leaseId -leaseUntil -shareId -shareExpiresAt').lean();
    return { items: posts.map(p => ({ ...p, targets: targets.filter(t => t.postId === p.id) })), total, page, pageSize };
  }
  private async draftAt(ownerId: string, id: string, revision: number) {
    const post = await this.posts.findOne({ id, ownerId, revision, status: 'draft' }).lean();
    if (!post) throw new ConflictException('草稿已修改或已提交，请刷新');
    return post;
  }
  validateTarget(account: SocialAccount, input: TargetInput, media: MediaSnapshot[], cover: MediaSnapshot | undefined, content: PostContent) {
    const capabilities = this.accounts.capabilities(account.platform, account);
    if (!content.aiGenerated && [...media, ...(cover ? [cover] : [])].some(m => m.aiGenerated)) throw new BadRequestException('所选素材包含系统生成内容，请保留 AI 内容声明');
    if (input.mode === 'direct' && !capabilities.directVideo || input.mode === 'platform_confirm' && !capabilities.platformConfirm) throw new BadRequestException('该账号尚未开通所选发布能力');
    if (input.mode === 'direct' && (media.length !== 1 || media[0].kind !== 'video')) throw new BadRequestException('该平台直接发布目前仅支持单视频，图片请选择抖音平台确认发布');
    if (media.some(m => m.kind === 'video') && media.length !== 1) throw new BadRequestException('视频不能与其他素材混合发布');
    if (media.some(m => m.kind === 'image' && m.size > 20 * 1024 * 1024)) throw new BadRequestException('每张图片不能超过 20 MiB');
    if (content.aiGenerated && input.mode === 'direct' && !capabilities.aiDirect) throw new BadRequestException('该应用尚未确认 AI 内容直接投稿声明能力，请前往平台确认发布');
    if (!content.rightsConfirmed || content.aiGenerated && !content.aiLabelConfirmed) throw new BadRequestException('请确认内容权利及 AI 标识义务');
    if (input.mode === 'direct' && account.platform === 'kuaishou' && (!cover || cover.mimeType !== 'image/jpeg' || cover.size >= 10 * 1024 * 1024)) throw new BadRequestException('快手发布需要小于 10 MiB 的 JPEG 封面');
    if (input.mode === 'direct' && account.platform === 'douyin' && cover) throw new BadRequestException('抖音直接投稿暂使用平台默认封面；如需自定义封面，请使用平台确认发布');
    if (!input.title.trim() || input.title.length > (account.platform === 'kuaishou' ? 500 : 1000)) throw new BadRequestException('标题为空或超过平台长度限制');
    try { new Intl.DateTimeFormat('en', { timeZone: input.timezone }).format(); } catch { throw new BadRequestException('请选择有效时区'); }
    if (input.scheduledAt && (!/(Z|[+-]\d\d:\d\d)$/.test(input.scheduledAt) || !Number.isFinite(Date.parse(input.scheduledAt)) || Date.parse(input.scheduledAt) < Date.now() - 30000 || Date.parse(input.scheduledAt) > Date.now() + 30 * 86400000)) throw new BadRequestException('发布时间须携带时区且在未来 30 天内');
    if (input.mode === 'platform_confirm' && input.scheduledAt) throw new BadRequestException('前往平台确认发布需要当时手动操作，不支持定时自动投稿');
  }
  async preflight(ownerId: string, id: string, revision: number, inputs: TargetInput[]) {
    const post = await this.draftAt(ownerId, id, revision);
    if (new Set(inputs.map(t => t.accountId)).size !== inputs.length) throw new BadRequestException('目标账号不能重复');
    const media: MediaSnapshot[] = [];
    for (const assetId of post.content.assetIds) media.push(await this.media.inspect(ownerId, assetId));
    const cover = post.content.coverAssetId ? await this.media.inspect(ownerId, post.content.coverAssetId) : undefined;
    if (cover && cover.kind !== 'image') throw new BadRequestException('封面必须是图片');
    const targets = [];
    for (const input of inputs) {
      try {
        const account = await this.accounts.available(ownerId, input.accountId);
        this.validateTarget(account, input, media, cover, post.content);
        targets.push({ ...input, ok: true, platform: account.platform, authVersion: account.authVersion, error: '' });
      } catch (error) { targets.push({ ...input, ok: false, error: error instanceof BadRequestException ? error.message : safeSocialError(error).message }); }
    }
    return { revision, ok: targets.every(t => t.ok), media, cover, targets };
  }
  async confirm(ownerId: string, id: string, revision: number, inputs: TargetInput[], key: string) {
    if (!/^[\w-]{8,128}$/.test(key)) throw new BadRequestException('请提供有效的 Idempotency-Key');
    return this.accounts.lock(`confirm:${id}`, async () => {
      const existing = await this.posts.findOne({ ownerId, confirmationKey: key }).lean();
      if (existing) {
        if (existing.id !== id) throw new ConflictException('幂等键已用于另一个发布单');
        await this.project(existing); return this.get(ownerId, id);
      }
      const post = await this.draftAt(ownerId, id, revision);
      const check = await this.preflight(ownerId, id, revision, inputs);
      if (!check.ok) throw new BadRequestException(check.targets.filter(t => !t.ok).map(t => t.error).join('；'));
      const frozen: MediaSnapshot[] = [];
      for (const item of check.media) frozen.push(await this.media.freeze(ownerId, item, post.content.aiGenerated));
      const cover = check.cover ? await this.media.freeze(ownerId, check.cover, post.content.aiGenerated) : undefined;
      const targetSnapshots = [];
      for (const input of inputs) {
        const account = await this.accounts.available(ownerId, input.accountId);
        this.validateTarget(account, input, frozen, cover, post.content);
        targetSnapshots.push({ ...input, id: randomUUID(), platform: account.platform, authVersion: account.authVersion, scheduledAt: new Date(input.scheduledAt || Date.now()) });
      }
      const saved = await this.posts.findOneAndUpdate({ id, ownerId, revision, status: 'draft' }, { $set: { status: 'confirmed', confirmationKey: key,
        confirmedAt: new Date(), media: frozen, cover, targets: targetSnapshots }, $inc: { revision: 1 } }, { new: true, ...SOCIAL_DURABLE_WRITE }).lean();
      if (!saved) throw new ConflictException('草稿在准备素材期间发生变化，请重新确认');
      // 已确认文档内的目标快照同时作为持久化 outbox，避免 Mongo/Redis 双写丢单。
      await this.accounts.audit(ownerId, 'post.confirmed', id, { revision, accounts: inputs.map(t => t.accountId) });
      await this.project(saved);
      return this.get(ownerId, id);
    }, 10 * 60000);
  }
  async project(post: SocialPost) {
    for (const snapshot of post.targets) {
      await this.targets.updateOne({ postId: post.id, accountId: snapshot.accountId }, { $setOnInsert: { ...snapshot, postId: post.id, ownerId: post.ownerId, status: 'scheduled', nextRunAt: snapshot.scheduledAt } }, { upsert: true });
    }
  }
  async dispatch() {
    // 小批扫描所有未投影文档由 Mongo 查询完成；不依赖 Redis 中的唯一任务记录。
    const posts = await this.posts.find({ status: 'confirmed', projected: { $ne: true } }).limit(30).lean();
    for (const post of posts) { await this.project(post); await this.posts.updateOne({ id: post.id }, { $set: { projected: true } }); }
    const now = new Date();
    await this.targets.updateMany({ status: 'submitting', leaseUntil: { $lte: now } }, { $set: { status: 'unknown', notificationRead: false, notificationAt: now, errorCode: 'WORKER_LOST', errorMessage: '提交期间执行进程中断，请核实平台作品' }, $unset: { leaseId: 1, leaseUntil: 1 } });
    await this.targets.updateMany({ status: { $in: ['preparing', 'uploading'] }, leaseUntil: { $lte: now } }, { $set: { status: 'retryable', nextRunAt: now }, $unset: { leaseId: 1, leaseUntil: 1 } });
    const targets = await this.targets.find({ status: { $in: ['scheduled', 'retryable', 'processing', 'published'] }, nextRunAt: { $lte: now }, cancelled: false,
      $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] }).sort({ nextRunAt: 1 }).limit(50).lean();
    for (const target of targets) await this.queue.add('execute', { id: target.id }, { jobId: target.id, attempts: 1, removeOnComplete: true, removeOnFail: true });
  }
  async execute(id: string) {
    const leaseId = randomUUID(), now = new Date();
    const target = await this.targets.findOneAndUpdate({ id, status: { $in: ['scheduled', 'retryable', 'processing', 'published'] }, cancelled: false, nextRunAt: { $lte: now },
      $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }] }, { $set: { leaseId, leaseUntil: new Date(Date.now() + 10 * 60000) } }, { new: true }).lean();
    if (!target) return;
    const startedAt = Date.now(); let stage = ['processing', 'published'].includes(target.status) ? 'query' : 'prepare';
    const set = async (changes: Record<string, unknown>) => {
      if (changes.status) Object.assign(changes, { notificationRead: false, notificationAt: new Date() });
      const result = await this.targets.updateOne({ id, leaseId, cancelled: false }, { $set: changes }, SOCIAL_DURABLE_WRITE);
      if (!result.matchedCount) throw new SocialError('invalid', 'LEASE_LOST', '任务已取消或已由其他进程接管');
    };
    try {
      const account = await this.accounts.available(target.ownerId, target.accountId, stage === 'query' ? undefined : target.authVersion, stage !== 'query');
      const token = stage === 'query' ? await this.accounts.queryToken(account) : await this.accounts.accessToken(account);
      if (['processing', 'published'].includes(target.status)) {
        stage = 'query'; await this.observe(target, await this.accounts.owned(target.ownerId, target.accountId), token); return;
      }
      if (Date.now() - target.scheduledAt.getTime() > (this.config.social?.lateWindowMinutes || 30) * 60000) {
        await set({ status: 'missed', errorMessage: '已错过计划发布时间，请检查后重新安排', nextRunAt: null }); return;
      }
      const post = await this.posts.findOne({ id: target.postId, ownerId: target.ownerId, status: 'confirmed' }).lean();
      if (!post) throw new SocialError('invalid', 'POST_MISSING', '发布内容不存在');
      this.validateTarget(account, { ...target, scheduledAt: undefined }, post.media, post.cover, post.content);
      if (target.mode === 'platform_confirm') { await set({ status: 'awaiting_confirmation', nextRunAt: null }); return; }
      await set({ status: 'preparing', attempt: target.attempt + 1 });
      const buffer = await this.media.verified(post.media[0]);
      const cover = post.cover ? await this.media.verified(post.cover) : undefined;
      stage = 'upload'; await set({ status: 'uploading' });
      const uploadId = await this.accounts.adapter.upload(account, token, post.media[0], buffer);
      // 与解绑使用同一账号锁，并在不可逆的创建前重新检查授权与取消状态。
      await this.accounts.lock(`account:${account.id}`, async () => {
        const current = await this.accounts.available(target.ownerId, account.id, target.authVersion);
        this.validateTarget(current, { ...target, scheduledAt: undefined }, post.media, post.cover, post.content);
        const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
        const quotaKey = `social:quota:${account.id}:${day}`;
        const used = await this.accounts.redis.incr(quotaKey); if (used === 1) await this.accounts.redis.expire(quotaKey, 172800);
        if (used > (this.config.social?.maxDailyPosts || 20)) throw new SocialError('retryable', 'DAILY_LIMIT', '已达到本系统该账号今日发布上限');
        stage = 'submit'; await set({ status: 'submitting' });
        const result = await this.accounts.adapter.publish(account, token, uploadId, target.title, cover);
        // 平台结果必须先落库；若写入结果丢失，调度器会将 submitting 转为 unknown。
        await set({ status: 'processing', remoteId: result.remoteId, nextRunAt: new Date(Date.now() + 60000), errorCode: '', errorMessage: '' });
        stage = 'accepted';
      });
      await this.recordAttempt({ targetId: id, ownerId: target.ownerId, stage, result: 'accepted', durationMs: Date.now() - startedAt });
    } catch (e) {
      if (stage === 'accepted') { this.logger.warn('平台结果已保存，后续操作失败，保留已受理状态'); return; }
      const error = stage === 'submit' && !(e instanceof SocialError) ? new SocialError('unknown', 'RESULT_PERSISTENCE', '提交后未能保存结果，请核实平台作品') : safeSocialError(e);
      const querying = stage === 'query';
      const status = querying ? target.status : error.kind === 'unknown' ? 'unknown' : error.kind === 'auth' ? 'needs_auth' : error.kind === 'retryable' && target.attempt + 1 < 5 ? 'retryable' : 'failed';
      await this.targets.updateOne({ id, leaseId, cancelled: false }, { $set: { status, ...(!querying ? { notificationRead: false, notificationAt: new Date() } : {}), errorCode: error.code, errorMessage: error.message,
        nextRunAt: querying ? new Date(Date.now() + 3600000) : status === 'retryable' ? new Date(Date.now() + Math.min(3600000, 60000 * 2 ** target.attempt)) : null } });
      await this.recordAttempt({ targetId: id, ownerId: target.ownerId, stage, result: 'failure', code: error.code, durationMs: Date.now() - startedAt });
    } finally { await this.targets.updateOne({ id, leaseId }, { $unset: { leaseId: 1, leaseUntil: 1 } }); }
  }
  private async recordAttempt(value: Record<string, unknown>) {
    try { await this.attempts.create(value); } catch { this.logger.warn('发布执行日志暂未保存，任务状态不回退'); }
  }
  private async observe(target: SocialPublishTarget, account: SocialAccount, token: string) {
    if (!target.remoteId || !this.accounts.capabilities(account.platform, account).query) {
      await this.targets.updateOne({ id: target.id, leaseId: target.leaseId }, { $set: { nextRunAt: null, errorMessage: '平台已受理；缺少查询权限，公开状态和数据尚未核实' } }); return;
    }
    const observation = await this.accounts.queryPost(account, token, target.remoteId);
    const sampledAt = new Date();
    await this.metrics.create({ targetId: target.id, ownerId: target.ownerId, platform: target.platform, sampledAt, metrics: observation.metrics });
    await this.targets.updateOne({ id: target.id, leaseId: target.leaseId }, { $set: { checkedAt: sampledAt, status: observation.published ? 'published' : target.status,
      remoteUrl: observation.remoteUrl, ...(observation.published && !target.publishedAt ? { publishedAt: sampledAt, notificationRead: false, notificationAt: sampledAt } : {}),
      nextRunAt: target.pollCount >= 168 ? null : new Date(Date.now() + (target.status === 'published' ? 3600000 : 300000)),
      errorCode: '', errorMessage: observation.published ? '' : observation.message || '平台暂未返回可公开确认的作品' }, $inc: { pollCount: 1 } });
  }
  async cancel(ownerId: string, id: string) {
    const target = await this.targets.findOneAndUpdate({ id, ownerId, status: { $in: ['scheduled', 'retryable', 'needs_auth', 'preparing', 'uploading', 'awaiting_confirmation', 'missed', 'failed'] } }, { $set: { cancelled: true, status: 'cancelled', nextRunAt: null } }, { new: true, ...SOCIAL_DURABLE_WRITE }).lean();
    if (!target) throw new ConflictException('该任务已提交到平台或不存在，不能撤回');
    await this.accounts.audit(ownerId, 'target.cancelled', id); return { id };
  }
  async retry(ownerId: string, id: string) {
    const idle = { $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: new Date() } }] };
    const target = await this.targets.findOne({ id, ownerId, status: { $in: ['retryable', 'needs_auth', 'failed', 'missed'] }, remoteId: { $exists: false }, ...idle }).lean();
    if (!target) throw new ConflictException('只能重试明确失败、未创建平台作品的任务');
    const account = await this.accounts.available(ownerId, target.accountId);
    const changed = await this.targets.updateOne({ id, ownerId, status: target.status, remoteId: { $exists: false }, ...idle }, { $set: { status: 'scheduled', authVersion: account.authVersion, attempt: 0, cancelled: false,
      scheduledAt: new Date(), nextRunAt: new Date(), errorCode: '', errorMessage: '' } });
    if (!changed.modifiedCount) throw new ConflictException('任务状态已变化，请刷新');
    await this.accounts.audit(ownerId, 'target.reconfirmed', id);
    return { id };
  }
  async link(ownerId: string, id: string) {
    return this.accounts.lock(`h5:${id}`, async () => {
      const target = await this.targets.findOne({ id, ownerId, status: 'awaiting_confirmation', cancelled: false }).lean();
      if (!target) throw new BadRequestException('该任务当前不允许前往平台确认');
      const account = await this.accounts.available(ownerId, target.accountId, target.authVersion);
      const post = await this.posts.findOne({ id: target.postId, ownerId }).lean();
      if (!post || !this.accounts.capabilities(account.platform, account).platformConfirm) throw new BadRequestException('平台确认投稿未开通');
      for (const media of post.media) await this.media.verified(media);
      const reusable = target.shareId && target.shareExpiresAt && target.shareExpiresAt.getTime() > Date.now() + 300000;
      const result = await this.accounts.adapter.h5Link(post.media, target.title, reusable ? target.shareId : undefined);
      const shareExpiresAt = reusable ? target.shareExpiresAt! : new Date(Date.now() + 55 * 60000);
      result.expiresAt = new Date(Math.min(result.expiresAt.getTime(), shareExpiresAt.getTime() - 60000));
      // 先写追踪 ID，再将签名链接交给浏览器。链接过期后可重新生成。
      const updated = await this.targets.updateOne({ id, status: 'awaiting_confirmation', cancelled: false }, { $set: { shareId: result.shareId, shareExpiresAt } });
      if (!updated.matchedCount) throw new ConflictException('发布计划已变化');
      return result;
    });
  }
  async resolve(ownerId: string, id: string, remoteId: string) {
    const target = await this.targets.findOne({ id, ownerId, status: { $in: ['unknown', 'awaiting_confirmation', 'processing'] } }).lean();
    if (!target) throw new BadRequestException('该记录不需要核实');
    const account = await this.accounts.available(ownerId, target.accountId, undefined, false);
    if (!this.accounts.capabilities(account.platform, account).query) throw new BadRequestException('需要作品查询权限才能核实归属');
    const result = await this.accounts.queryPost(account, await this.accounts.queryToken(account), remoteId);
    const ownershipOnly = this.accounts.capabilities(account.platform, account).queryMode === 'business' && result.owned === true;
    if (!result.published && !ownershipOnly) throw new BadRequestException('平台未确认该账号下的作品归属');
    if (await this.targets.exists({ accountId: account.id, remoteId, id: { $ne: id } })) throw new ConflictException('该平台作品已关联另一条发布记录');
    const status = result.published ? 'published' : 'processing';
    const changed = await this.targets.updateOne({ id, ownerId, status: target.status }, { $set: { remoteId, status, ...(result.published ? { publishedAt: new Date() } : {}), nextRunAt: new Date(), authVersion: account.authVersion, notificationRead: false, notificationAt: new Date(), errorMessage: result.published ? '' : result.message || '已核实作品归属，公开状态尚未确认', errorCode: '' } });
    if (!changed.modifiedCount) throw new ConflictException('发布记录状态已变化，请刷新');
    await this.accounts.audit(ownerId, 'target.resolved', id); return { id };
  }
  async resync(ownerId: string, id: string) {
    return this.accounts.lock(`resync:${id}`, async () => {
      const filter = { id, ownerId, status: { $in: ['processing', 'published'] }, remoteId: { $type: 'string' }, cancelled: false,
        $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: new Date() } }] };
      const target = await this.targets.findOne(filter).lean();
      if (!target?.remoteId) throw new ConflictException('作品尚未取得平台 ID 或正在同步，请稍后重试');
      const account = await this.accounts.available(ownerId, target.accountId, undefined, false);
      if (!this.accounts.capabilities(account.platform, account).query) throw new BadRequestException('需要开通并重新授权作品查询权限');
      const cooldown = `social:resync:${id}`;
      if (!await this.accounts.redis.set(cooldown, '1', 'EX', 60, 'NX')) throw new ConflictException('已安排同步，请一分钟后再试');
      const changed = await this.targets.updateOne(filter, { $set: { nextRunAt: new Date(), pollCount: 0, errorCode: '', errorMessage: '已安排重新同步平台状态与数据' } }, SOCIAL_DURABLE_WRITE);
      if (!changed.matchedCount) throw new ConflictException('发布记录状态已变化，请刷新');
      await this.accounts.audit(ownerId, 'target.resync', id);
      return { id };
    });
  }
  async analytics(ownerId: string, page: number, pageSize: number) {
    const rows = await this.targets.find({ ownerId, remoteId: { $exists: true } }).sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).lean();
    const snapshots = await this.metrics.aggregate([{ $match: { ownerId, targetId: { $in: rows.map(r => r.id) } } }, { $sort: { sampledAt: -1 } }, { $group: { _id: '$targetId', latest: { $first: '$$ROOT' } } }]);
    return { items: rows.map(r => ({ id: r.id, platform: r.platform, accountId: r.accountId, title: r.title, remoteUrl: r.remoteUrl, status: r.status,
      snapshot: snapshots.find(s => s._id === r.id)?.latest || null })), total: await this.targets.countDocuments({ ownerId, remoteId: { $exists: true } }), page, pageSize };
  }
  async details(ownerId: string, id: string) {
    if (!await this.targets.exists({ id, ownerId })) throw new NotFoundException('发布记录不存在');
    return { attempts: await this.attempts.find({ ownerId, targetId: id }).sort({ createdAt: -1 }).limit(100).lean(),
      metrics: await this.metrics.find({ ownerId, targetId: id }).sort({ sampledAt: -1 }).limit(168).lean() };
  }
  async operations(page: number, pageSize: number) {
    const [items, total, states, controls, queue] = await Promise.all([
      this.targets.find({}).select('-leaseId -leaseUntil -shareId').sort({ createdAt: -1 }).skip((page - 1) * pageSize).limit(pageSize).lean(), this.targets.countDocuments({}),
      this.targets.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]), this.controls.find({}).lean(), this.queue.getJobCounts()]);
    return { items, total, page, pageSize, states, controls, queue, platforms: this.accounts.platforms() };
  }
}
