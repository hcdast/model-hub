import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'crypto';
import { StudioProjectRecord, StudioRecord } from './studio.schema';
import { StudioAgentPlan, StudioCandidate, StudioCommand, StudioProject, StudioSettings } from './studio.types';
import { addNode, applyCommands, ensure, markDependents, newProject, nodeFingerprint, nodeOf, projectFromParse, semanticFingerprint, settings, speechMode } from './studio.domain';
import { analysisPrompt, parseModelAnalysis, parseScript } from './studio.parser';
import { agentPrompt, planFromModel, quickAgentPlan } from './studio.agent';
import { StudioGateway, StudioInput, studioOutput } from './studio.gateway';
import { WorkflowAssetService } from '../workflow/workflow-asset.service';
import { downloadDramaMedia } from '../short-drama/drama-render.service';
import { dramaMediaMime } from '../short-drama/drama-media';
import { studioTaskError } from './studio-task-error';
import { productionPrompt } from './studio-prompts';
import { frameIssue, trialIssue } from './studio-quality';
import { voiceCharacter } from './studio-voice';
import { StudioArchiveService } from './studio-archive.service';
import { DramaMediaHttpError } from '../short-drama/drama-render.service';
import { Interval } from '@nestjs/schedule';

@Injectable()
export class StudioService {
  private syncingMedia = false;
  constructor(@InjectModel(StudioProjectRecord.name) private readonly projects: Model<StudioProjectRecord>, @InjectModel(StudioRecord.name) private readonly records: Model<StudioRecord>, private readonly gateway: StudioGateway, private readonly assets: WorkflowAssetService, private readonly archive: StudioArchiveService) {}
  /** Archive paid results even when the creator closes the browser before generation finishes. */
  @Interval(15000)
  async syncGeneratedMedia() {
    if (this.syncingMedia) return;
    this.syncingMedia = true;
    try {
      const active = await this.records.find({ kind: 'candidate', status: { $in: ['pending', 'running'] }, 'data.taskId': { $exists: true } }).select('+billingKey').sort({ 'data.lastPolledAt': 1, createdAt: 1 }).limit(50).lean();
      for (let i = 0; i < active.length; i += 5) await Promise.allSettled(active.slice(i, i + 5).map(r => this.refreshRecord(r)));
      // Recover a process/queue interruption between committing task success and enqueuing archival.
      const missed = await this.records.find({ kind: 'candidate', status: 'succeeded', 'data.media': { $in: ['image', 'video', 'audio'] }, 'data.url': { $exists: true }, 'data.assetId': { $exists: false }, 'data.archive.status': { $exists: false } }).sort({ updatedAt: 1 }).limit(50).lean();
      await Promise.allSettled(missed.map(r => this.archive.enqueue(r)));
    } finally { this.syncingMedia = false; }
  }
  async find(ownerId: string, id: string): Promise<StudioProject> { const record = await this.projects.findOne({ ownerId, id }).lean(); if (!record) throw new NotFoundException('工程不存在'); return record.data; }
  async list(ownerId: string) { const records = await this.projects.find({ ownerId }).sort({ updatedAt: -1 }).limit(100).lean(); return records.map(({ data: p }) => ({ id: p.id, title: p.title, episodeCount: p.episodes.length, shotCount: p.shots.length, updatedAt: p.updatedAt })); }
  async persist(ownerId: string, before: StudioProject, next: StudioProject, planId?: string) {
    ensure(next.nodes.length <= 1500 && next.shots.length <= 500 && next.episodes.length <= 100 && Buffer.byteLength(JSON.stringify(next)) <= 12 * 1024 * 1024, '工程超过容量限制，请拆分工程后再操作');
    const expectedRevision = before.revision;
    next.revision = expectedRevision + 1; next.updatedAt = new Date().toISOString();
    const saved = await this.projects.findOneAndUpdate({ ownerId, id: before.id, revision: expectedRevision }, { $set: { data: next, revision: next.revision }, ...(planId ? { $addToSet: { appliedPlans: planId } } : {}) }, { new: true }).lean();
    if (!saved) throw new ConflictException('工程已在其他位置更新，请刷新后重新操作'); return saved.data;
  }
  async create(ownerId: string, title: string, config: Partial<StudioSettings>) { const p = newProject(title, config); await this.projects.create({ id: p.id, ownerId, revision: 0, data: p }); return p; }
  async commands(ownerId: string, id: string, revision: number, commands: StudioCommand[]) {
    const p = await this.find(ownerId, id); if (p.revision !== revision) throw new ConflictException('工程已变化，请刷新后重试');
    for (const command of commands) if (command.type === 'character.voice.approve') {
      const role = nodeOf(p, command.nodeId), sample = role.voiceProfile?.sampleNodeId && nodeOf(p, role.voiceProfile.sampleNodeId);
      ensure(sample && sample.selectedCandidateId, '请先选用角色试音'); const candidate = await this.record(ownerId, sample.selectedCandidateId, 'candidate', id);
      ensure(candidate.data.nodeId === sample.id && candidate.status === 'succeeded' && candidate.data.media === 'audio' && candidate.data.inputFingerprint === nodeFingerprint(p, sample.id), '试音不是当前选角参数的结果，请重新生成并试听');
    }
    for(const command of commands) if(command.type==='shot.performance.accept' && command.checks?.lipSync){const s=p.shots.find(s=>s.id===command.shotId);if(s && speechMode(s)==='dialogue'){const v=nodeOf(p,s.videoNodeId);ensure(v.selectedCandidateId,'请先选用视频');const c=await this.record(ownerId,v.selectedCandidateId,'candidate',id);ensure(c.data.audioBinding?.nodeId===s.voiceNodeId && c.data.audioBinding?.candidateId===nodeOf(p,s.voiceNodeId).selectedCandidateId,'视频未绑定当前配音，不能确认口型通过，请重新制作');}}
    return this.persist(ownerId, p, applyCommands(p, commands));
  }
  async draft(ownerId: string, source: string, config: Partial<StudioSettings>, title?: string) {
    const parsed = parseScript(source); if (title?.trim()) parsed.title = title.trim().slice(0, 120);
    const id = randomUUID(), projectId = randomUUID(); const data = { source, parsed, settings: settings(config), projectId };
    await this.records.create({ id, ownerId, kind: 'draft', status: 'preview', data }); return { id, ...data };
  }
  async createFromDraft(ownerId: string, draftId: string) {
    const r = await this.record(ownerId, draftId, 'draft');
    const existing = await this.projects.findOne({ ownerId, id: r.data.projectId }).lean(); if (existing) return existing.data;
    const p = projectFromParse(r.data.parsed, r.data.settings, r.data.projectId);
    ensure(Buffer.byteLength(JSON.stringify(p)) <= 12 * 1024 * 1024, '工程内容过大，请拆分剧本');
    try { await this.projects.create({ id: p.id, ownerId, revision: p.revision, data: p }); }
    catch (e) { if ((e as any).code !== 11000) throw e; return this.find(ownerId, p.id); }
    await this.records.updateOne({ ownerId, id: draftId }, { $set: { status: 'applied' } }); return p;
  }
  async parseEpisode(ownerId: string, id: string, episodeId: string) {
    const p = await this.find(ownerId, id), e = p.episodes.find(e => e.id === episodeId); ensure(e, '剧集不存在');
    return this.draft(ownerId, e.script.text, p.settings, p.title);
  }
  async applyEpisodeDraft(ownerId: string, id: string, episodeId: string, revision: number, draftId: string) {
    const p = await this.find(ownerId, id); ensure(p.revision === revision, '工程已更新，请重新解析');
    const e = p.episodes.find(e => e.id === episodeId); ensure(e, '剧集不存在'); const draft = await this.record(ownerId, draftId, 'draft');
    ensure(draft.data.source === e.script.text, '剧本已修改，请重新解析');
    ensure(!p.shots.some(s => s.episodeId === episodeId), '本集已有镜头，请通过 Agent 预览修改，避免覆盖已制作内容');
    const imported = projectFromParse(draft.data.parsed, p.settings); ensure(imported.episodes.length === 1, '请为当前剧集提供单集剧本');
    const map = new Map<string, string>();
    for (const n of imported.nodes.filter(n => !n.episodeId)) { const match = p.nodes.find(a => a.type === n.type && a.name === n.name); if (match) map.set(n.id, match.id); else { const added = addNode(p, n.type, n.name, n.description); map.set(n.id, added.id); } }
    for (const n of imported.nodes.filter(n => n.episodeId)) { n.episodeId = episodeId; n.refs.forEach(r => r.nodeId = map.get(r.nodeId) || r.nodeId); p.nodes.push(n); p.layout[n.id] = imported.layout[n.id]; }
    imported.shots.forEach(s => { s.episodeId = episodeId; s.scriptRevision = e.script.revision; p.shots.push(s); }); e.script.parsedRevision = e.script.revision;
    return this.persist(ownerId, p, p);
  }
  async record(ownerId: string, id: string, kind: StudioRecord['kind'], projectId?: string) { const r = await this.records.findOne({ ownerId, id, kind, ...(projectId ? { projectId } : {}) }).lean(); if (!r) throw new NotFoundException('记录不存在'); return r; }
  async get(ownerId: string, id: string) {
    const project = await this.find(ownerId, id); const active = await this.records.find({ ownerId, projectId: id, kind: 'candidate', status: { $in: ['pending', 'running'] } }).select('+billingKey').lean();
    // A transient polling error does not turn a paid task into a failed candidate.
    await Promise.allSettled(active.map(r => this.refreshRecord(r)));
    const records = await this.records.find({ ownerId, projectId: id, kind: 'candidate' }).sort({ createdAt: -1 }).limit(2000).lean();
    // Backfill legacy selected results and recover enqueue interruptions without resubmitting paid jobs.
    const selected = new Set(project.nodes.map(n => n.selectedCandidateId));
    await Promise.allSettled(records.filter(r => selected.has(r.id) && r.data.archive?.status !== 'failed').map(r => this.archive.enqueue(r)));
    const pending = await this.records.find({ ownerId, projectId: id, kind: 'quote', status: 'submitting' }).lean();
    return { project, candidates: records.map(r => this.candidateView(r)), pendingSubmissions: pending.map(r => ({ id: r.id, estimatedCost: r.data.estimatedCost, canResume: !r.leaseUntil || r.leaseUntil.getTime() < Date.now() })) };
  }
  private candidateView(r: StudioRecord): StudioCandidate { return { id: r.id, projectId: r.projectId!, nodeId: r.data.nodeId, status: r.status as StudioCandidate['status'], url: r.data.archive?.url || r.data.url, storageStatus: r.data.assetId || r.data.archive?.url ? 'ready' : r.data.archive?.status === 'failed' ? 'failed' : r.status === 'succeeded' && r.data.url ? 'pending' : undefined, storageError: r.data.archive?.error, text: r.data.text, error: r.data.error, taskId: r.data.taskId, inputFingerprint: r.data.inputFingerprint, createdAt: r.data.createdAt, audioBinding: r.data.audioBinding, voiceBinding: r.data.voiceBinding }; }
  private async refreshRecord(r: StudioRecord) {
    if (!r.data.taskId || !r.billingKey) return;
    const task = await this.gateway.task(r.billingKey, r.data.taskId);
    if (!['SUCCESS', 'FAILED', 'TIMEOUT', 'CANCELLED'].includes(task.status)) { await this.records.updateOne({ ownerId: r.ownerId, id: r.id, status: { $in: ['pending', 'running'] } }, { $set: { 'data.lastPolledAt': new Date().toISOString() } }); return; }
    const output = task.status === 'SUCCESS' ? studioOutput(task.result, r.data.media, r.data.model.outputSchema) : {};
    const status = task.status === 'CANCELLED' ? 'cancelled' : task.status === 'SUCCESS' && (output.url || output.text) ? 'succeeded' : 'failed';
    await this.records.updateOne({ ownerId: r.ownerId, id: r.id, status: { $in: ['pending', 'running'] } }, { $set: { status, 'data.url': output.url, 'data.text': output.text, 'data.error': status === 'failed' ? studioTaskError({ status: task.status, error: task.error }) : undefined } });
    if (status === 'succeeded') await this.archive.enqueue({ ...r, status, data: { ...r.data, url: output.url } });
  }
  private prompt(p: StudioProject, id: string): StudioInput {
    const n = nodeOf(p, id), shot = p.shots.find(s => s.id === n.shotId);
    return { prompt: productionPrompt(p, n), duration: shot?.duration, ratio: p.settings.ratio };
  }
  async quote(ownerId: string, id: string, nodeIds: string[], configId: string, parameters: Record<string, unknown>) {
    const p = await this.find(ownerId, id); const unique = [...new Set(nodeIds)]; ensure(unique.length > 0 && unique.length <= 12, '请选择 1–12 项生成');
    const nodes = unique.map(id => nodeOf(p, id)), kind = nodes[0].type; ensure(nodes.every(n => n.type === kind), '请对同类型节点分批生成');
    let effectiveParameters = { ...parameters };
    if (kind === 'voice') {
      const roles = nodes.map(n => voiceCharacter(p, n));
      if (roles.some(Boolean)) {
        ensure(roles.every(Boolean) && roles.every(r => r!.id === roles[0]!.id), '请按角色分别制作配音，以保持不同角色的声音');
        const role = roles[0]!, profile = role.voiceProfile; ensure(profile?.configId, `请先为角色“${role.name}”分析声线、选择模型并试听`);
        ensure(profile.configId === configId, `请使用角色“${role.name}”已保存的配音模型，修改音色请回角色选角`);
        const sample = p.nodes.find(n => n.id === profile.sampleNodeId);
        ensure(nodes.every(n => !n.shotId) || profile.approvedCandidateId && sample?.selectedCandidateId === profile.approvedCandidateId && !sample.needsReview, `角色“${role.name}”的音色尚未试听确认`);
        ensure(Object.entries(parameters).every(([k, v]) => JSON.stringify(v) === JSON.stringify(profile.parameters?.[k])), '镜头配音必须继承角色音色；请在角色选角中修改参数并重新试听');
        effectiveParameters = { ...profile.parameters };
      }
    }
    const requests: StudioInput[] = [], items: any[] = [];
    for (const n of nodes) {
      const shot = p.shots.find(s => s.id === n.shotId);
      if (n.type === 'video' && shot) { const issue = frameIssue(p, shot); ensure(!issue, issue || '');
        const trial = trialIssue(p,shot); ensure(!trial,trial || '');
        if (speechMode(shot) === 'dialogue') ensure(n.refs.some(r => r.purpose === 'voice' && r.nodeId === shot.voiceNodeId), '出镜对白必须关联已试听的本镜最终配音，或明确改为画外旁白');
      }
      const refs: string[] = [], labels: string[] = []; let audioReference: string | undefined, audioBinding: StudioCandidate['audioBinding'];
      for (const ref of n.refs) {
        const target = nodeOf(p, ref.nodeId); labels.push(`${target.name}（${ref.purpose}）`);
        if (['identity', 'space', 'composition', 'first-frame', 'prop'].includes(ref.purpose)) {
          ensure(target.selectedCandidateId, `请先为参考“${target.name}”选用素材`);
          const candidate = await this.record(ownerId, target.selectedCandidateId, 'candidate', id);
          ensure(candidate.status === 'succeeded' && candidate.data.url && candidate.data.media === 'image', `参考“${target.name}”没有可用图片`); refs.push(await this.archivedCandidateUrl(ownerId, id, candidate.id));
        }
        if (ref.purpose === 'voice' && n.type === 'video') {
          ensure(n.type === 'video' && target.type === 'voice', '驱动音频应将视频关联到已选用的配音节点');
          ensure(!audioReference && target.selectedCandidateId, '请只关联一段已选用的最终配音');
          ensure(!target.needsReview, `请先复核配音“${target.name}”`);
          const c = await this.record(ownerId, target.selectedCandidateId, 'candidate', id);
          ensure(c.data.nodeId === target.id && c.status === 'succeeded' && c.data.url && c.data.media === 'audio', '驱动配音不可用');
          const role = voiceCharacter(p, target);
          if (role) ensure(role.voiceProfile?.approvedCandidateId && c.data.voiceBinding?.characterId === role.id && c.data.voiceBinding?.sampleCandidateId === role.voiceProfile.approvedCandidateId, `请先用角色“${role.name}”已试听的音色重制本镜配音`);
          audioReference = await this.archivedCandidateUrl(ownerId, id, c.id); audioBinding = { nodeId: target.id, candidateId: c.id };
        }
      }
      const request = this.prompt(p, n.id); ensure(request.prompt.trim(), '生成内容不能为空'); request.references = refs; request.audioReference = audioReference;
      if (audioReference) request.prompt += '使用输入配音驱动人物说话，嘴型、停顿与输入音频同步，不添加其他对白，不生成字幕或文字。';
      requests.push(request);
      const role = voiceCharacter(p, n);
      items.push({ id: randomUUID(), nodeId: n.id, title: n.name, inputFingerprint: nodeFingerprint(p, n.id), references: labels, audioBinding, voiceBinding: n.shotId && role?.voiceProfile?.approvedCandidateId ? { characterId: role.id, sampleCandidateId: role.voiceProfile.approvedCandidateId } : undefined });
    }
    const prepared = await this.gateway.prepare(ownerId, configId, kind, requests, effectiveParameters);
    const data = { ...prepared, items: items.map((item, i) => ({ ...item, ...prepared.items[i] })), expiresAt: new Date(Date.now() + 5 * 60000).toISOString(), mode: 'nodes', media: ['character', 'scene', 'prop'].includes(kind) ? 'image' : ['voice', 'audio'].includes(kind) ? 'audio' : kind };
    return this.storeQuote(ownerId, data, id);
  }
  private async storeQuote(ownerId: string, data: any, projectId?: string) {
    const id = randomUUID(); await this.records.create({ id, ownerId, kind: 'quote', projectId, status: 'quoted', data });
    return { id, estimatedCost: data.estimatedCost, expiresAt: data.expiresAt, modelName: data.model.name, items: data.items.map((i: any) => ({ nodeId: i.nodeId || '', title: i.title || data.mode, references: i.references || [] })), warnings: ['确认后提交付费模型任务，预估积分将由账户预留，最终按实际用量结算。', '生成结果作为候选保存，需要手动选用。', ...(data.items.some((i: any) => i.references?.length) ? ['参考图超过模型尺寸上限时，会为本次生成等比缩小；工程选用的原图保持不变。'] : [])] };
  }
  async textQuote(ownerId: string, configId: string, mode: 'idea' | 'agent' | 'analysis', request: string, config: Partial<StudioSettings>, projectId?: string, episodeId?: string, selected: string[] = [], parameters: Record<string, unknown> = {}, planningId?: string) {
    ensure(typeof request === 'string' && request.trim() && request.length <= (mode === 'analysis' ? 300000 : 12000), '请输入有效长度的剧本或调整要求');
    let prompt: string, fingerprint: string | undefined;
    if (mode === 'agent') { ensure(projectId && episodeId && planningId, '请先定位操作范围'); const p = await this.find(ownerId, projectId); const scope = await this.record(ownerId, planningId, 'agent', projectId); ensure(scope.status === 'planning' && scope.data.request === request && scope.data.fingerprint === semanticFingerprint(p), '工程内容或目标已变化，请重新定位'); prompt = scope.data.prompt; fingerprint = scope.data.fingerprint; }
    else if (mode === 'analysis') prompt = analysisPrompt(request);
    else prompt = `创作${settings(config).genre}短剧。用户想法：${request}。输出可编辑的完整剧本，不用JSON。明确每集标题、场次、角色、场景、道具、动作和单人对白。目标${settings(config).episodeCount}集。保留用户明确的设定。`;
    ensure(prompt.length <= 650000, '工程上下文过大，请选定更小范围后规划');
    const prepared = await this.gateway.prepare(ownerId, configId, 'text', [{ prompt }], parameters);
    return this.storeQuote(ownerId, { ...prepared, items: [{ id: randomUUID(), ...prepared.items[0] }], expiresAt: new Date(Date.now() + 5 * 60000).toISOString(), media: 'text', mode, request, fingerprint, settings: settings(config), draftId: randomUUID(), draftProjectId: randomUUID() }, projectId);
  }
  async confirm(ownerId: string, quoteId: string) {
    const prior = await this.record(ownerId, quoteId, 'quote');
    if (prior.status === 'complete') return { quoteId, candidateIds: prior.data.items.map((i: any) => i.id) };
    if (prior.status === 'quoted') {
      ensure(Date.parse(prior.data.expiresAt) > Date.now(), '报价已过期，请重新报价');
      if (prior.projectId) { const p = await this.find(ownerId, prior.projectId); ensure(prior.data.mode === 'nodes' ? prior.data.items.every((i: any) => nodeFingerprint(p, i.nodeId) === i.inputFingerprint) : semanticFingerprint(p) === prior.data.fingerprint, '目标内容已变化，请重新预览与报价'); }
      if(prior.projectId && prior.data.media==='video'){const p=await this.find(ownerId,prior.projectId);for(const item of prior.data.items){const s=p.shots.find(s=>s.videoNodeId===item.nodeId);if(s){const issue=frameIssue(p,s)||trialIssue(p,s);ensure(!issue,issue||'');}}}
    }
    await this.gateway.verify(ownerId, prior.data.model);
    const key = await this.gateway.billingKey(ownerId);
    const quote = await this.records.findOneAndUpdate({ ownerId, id: quoteId, kind: 'quote', $or: [{ status: 'quoted' }, { status: 'submitting', leaseUntil: { $lt: new Date() } }] }, { $set: { status: 'submitting', leaseUntil: new Date(Date.now() + 120000) } }, { new: true }).lean();
    if (!quote) throw new ConflictException('本次请求正在提交，请稍后刷新');
    try {
      for (const item of quote.data.items) {
        await this.records.updateOne({ ownerId, id: item.id }, { $setOnInsert: { id: item.id, ownerId, kind: 'candidate', projectId: quote.projectId, status: 'pending', billingKey: key, data: { nodeId: item.nodeId || '', model: quote.data.model, media: quote.data.media, inputFingerprint: item.inputFingerprint || quote.data.fingerprint || '', audioBinding: item.audioBinding, voiceBinding: item.voiceBinding, quoteId, createdAt: new Date().toISOString() } } }, { upsert: true });
        const candidate = await this.records.findOne({ ownerId, id: item.id }).select('+billingKey').lean();
        if (candidate!.data.taskId) continue;
        await this.records.updateOne({ ownerId, id: quoteId }, { $set: { leaseUntil: new Date(Date.now() + 120000) } });
        const task = await this.gateway.submit(candidate!.billingKey!, quote.data.model, item.input, `${quoteId}:${item.id}`, item.cost);
        await this.records.updateOne({ ownerId, id: item.id }, { $set: { status: 'running', 'data.taskId': task.taskId } });
      }
      await this.records.updateOne({ ownerId, id: quoteId }, { $set: { status: 'complete' } });
    } catch (e) {
      if (e instanceof BadRequestException) {
        await this.records.updateMany({ ownerId, projectId: quote.projectId, kind: 'candidate', status: 'pending', 'data.quoteId': quoteId, 'data.taskId': { $exists: false } }, { $set: { status: 'failed', 'data.error': '提交前校验未通过，请检查参考素材和参数后重新报价。' } });
        await this.records.updateOne({ ownerId, id: quoteId }, { $set: { status: 'failed', leaseUntil: new Date(0) } });
      } else await this.records.updateOne({ ownerId, id: quoteId }, { $set: { leaseUntil: new Date(0) } });
      throw e;
    }
    return { quoteId, candidateIds: quote.data.items.map((i: any) => i.id) };
  }
  async quoteResult(ownerId: string, quoteId: string) {
    const q = await this.record(ownerId, quoteId, 'quote'); const candidates = await this.records.find({ ownerId, id: { $in: q.data.items.map((i: any) => i.id) }, kind: 'candidate' }).select('+billingKey').lean();
    await Promise.allSettled(candidates.filter(c => ['pending', 'running'].includes(c.status)).map(c => this.refreshRecord(c)));
    const fresh = await this.records.find({ ownerId, id: { $in: q.data.items.map((i: any) => i.id) }, kind: 'candidate' }).lean();
    await Promise.allSettled(fresh.filter(c => c.data.archive?.status !== 'failed').map(c => this.archive.enqueue(c)));
    const result: any = { quoteId, status: q.status, candidates: fresh.map(c => this.candidateView(c)) };
    if (q.data.mode === 'analysis' && fresh[0]?.status === 'succeeded') {
      let draft = await this.records.findOne({ id: q.data.draftId, ownerId, kind: 'draft' }).lean();
      if (!draft) { const parsed = parseModelAnalysis(q.data.request, fresh[0].data.text); await this.records.updateOne({ id: q.data.draftId, ownerId }, { $setOnInsert: { id: q.data.draftId, ownerId, kind: 'draft', status: 'preview', data: { source: q.data.request, settings: q.data.settings, parsed, projectId: q.data.draftProjectId } } }, { upsert: true }); draft = await this.records.findOne({ id: q.data.draftId, ownerId, kind: 'draft' }).lean(); }
      result.draft = { id: draft!.id, ...draft!.data };
    }
    if (q.data.mode === 'agent' && fresh[0]?.status === 'succeeded') {
      const existing = await this.records.findOne({ ownerId, kind: 'agent', 'data.quoteId': quoteId }).lean();
      if (existing) result.plan = existing.data.plan;
      else { const p = await this.find(ownerId, q.projectId!); ensure(semanticFingerprint(p) === q.data.fingerprint, '工程已修改，请重新规划'); const plan = planFromModel(p, q.data.request, fresh[0].data.text); await this.records.updateOne({ id: quoteId + ':plan', ownerId }, { $setOnInsert: { id: quoteId + ':plan', ownerId, kind: 'agent', projectId: p.id, status: 'preview', data: { plan, quoteId } } }, { upsert: true }); const stored = await this.records.findOne({ id: quoteId + ':plan', ownerId }).lean(); result.plan = stored!.data.plan; }
    }
    return result;
  }
  async adopt(ownerId: string, id: string, revision: number, nodeId: string, candidateId: string, acceptStale = false) {
    const p = await this.find(ownerId, id); ensure(p.revision === revision, '工程已修改，请刷新'); const n = nodeOf(p, nodeId), c = await this.record(ownerId, candidateId, 'candidate', id);
    ensure(c.status === 'succeeded' && c.data.nodeId === nodeId, '不能选用其他目标或未完成的候选');
    const stale = c.data.inputFingerprint !== nodeFingerprint(p, nodeId); ensure(!stale || acceptStale, '这份候选对应较早设定，请确认仍要选用');
    n.selectedCandidateId = candidateId; n.version++; n.needsReview = stale; markDependents(p, [n.id]); return this.persist(ownerId, p, p);
  }
  async upload(ownerId: string, id: string, revision: number, nodeId: string, file: { buffer: Buffer; mimetype: string; originalname: string }) {
    const p = await this.find(ownerId, id); ensure(p.revision === revision, '工程已修改，请刷新'); const n = nodeOf(p, nodeId);
    const expected = ['character', 'scene', 'prop', 'image'].includes(n.type) ? 'image' : ['voice', 'audio'].includes(n.type) ? 'audio' : n.type;
    ensure(file && file.mimetype.split('/')[0] === expected || expected === 'text' && file?.mimetype === 'text/plain', '素材类型与节点不一致');
    const asset = await this.assets.upload(ownerId, file); const candidateId = randomUUID();
    await this.records.create({ id: candidateId, ownerId, projectId: id, kind: 'candidate', status: 'succeeded', data: { nodeId, media: expected, assetId: asset.id, url: asset.url, text: asset.text, inputFingerprint: nodeFingerprint(p, nodeId), createdAt: new Date().toISOString() } });
    return this.get(ownerId, id);
  }
  async media(ownerId: string, id: string, candidateId: string) { await this.find(ownerId, id); const c = await this.record(ownerId, candidateId, 'candidate', id); ensure(c.status === 'succeeded' && c.data.url && ['image', 'video', 'audio'].includes(c.data.media), '没有可读取的媒体结果');
    try { const buffer = await downloadDramaMedia(await this.archive.readable(ownerId, id, candidateId)); return { buffer, mime: dramaMediaMime(buffer, c.data.media) }; } catch (e) { throw new BadRequestException(e instanceof DramaMediaHttpError ? e.message : '素材读取失败，结果已保留，可重试读取或检查源文件是否过期'); }
  }
  private async archivedCandidateUrl(ownerId: string, id: string, candidateId: string) { try { return await this.archive.ensure(ownerId, id, candidateId); } catch (e) { if (e instanceof DramaMediaHttpError) throw new BadRequestException(e.message); throw e; } }
  async archiveCandidate(ownerId: string, id: string, candidateId: string) { await this.find(ownerId, id); await this.archivedCandidateUrl(ownerId, id, candidateId); return this.get(ownerId, id); }
  async candidateReadUrl(ownerId: string, id: string, candidateId: string) { await this.find(ownerId, id); return this.archive.readable(ownerId, id, candidateId); }
  async cancel(ownerId: string, id: string, candidateId: string) { await this.find(ownerId, id); const c = await this.records.findOne({ ownerId, projectId: id, id: candidateId, kind: 'candidate' }).select('+billingKey').lean(); if (!c) throw new NotFoundException('候选不存在'); ensure(c.data.taskId && c.billingKey && ['pending', 'running'].includes(c.status), '该任务不能取消'); await this.gateway.cancel(c.billingKey, c.data.taskId); return this.get(ownerId, id); }
  async agent(ownerId: string, id: string, episodeId: string, selected: string[], request: string) {
    const p = await this.find(ownerId, id), plan = quickAgentPlan(p, episodeId, selected, request);
    if (!plan) { const planningId = randomUUID(); const prompt = agentPrompt(p, episodeId, selected, request); await this.records.create({ id: planningId, ownerId, projectId: id, kind: 'agent', status: 'planning', data: { request, prompt, fingerprint: semanticFingerprint(p) } }); return { needsModel: true, planningId }; }
    await this.records.create({ id: plan.id, ownerId, kind: 'agent', projectId: id, status: 'preview', data: { plan } }); return { plan };
  }
  async executeAgent(ownerId: string, id: string, planId: string) {
    const r = await this.records.findOne({ ownerId, projectId: id, kind: 'agent', 'data.plan.id': planId }).lean(); if (!r) throw new NotFoundException('计划不存在');
    const record = await this.projects.findOne({ ownerId, id }).lean(); if (!record) throw new NotFoundException('工程不存在'); const plan = r.data.plan as StudioAgentPlan;
    if (record.appliedPlans.includes(planId)) return { project: record.data, generateNodeIds: plan.generateNodeIds };
    ensure(Date.parse(plan.expiresAt) > Date.now() && semanticFingerprint(record.data) === plan.fingerprint, '计划已过期或内容已变化，请重新预览');
    const p = plan.commands.length ? applyCommands(record.data, plan.commands) : record.data;
    const project = await this.persist(ownerId, record.data, p, planId); await this.records.updateOne({ ownerId, id: r.id }, { $set: { status: 'applied', 'data.plan.status': 'applied' } });
    return { project, generateNodeIds: plan.generateNodeIds };
  }
}
