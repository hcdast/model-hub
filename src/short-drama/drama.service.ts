import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { CreationTemplateSubmission } from '../creation/creation-template.schema';
import { WorkflowBudgetService } from '../creation/workflow-budget.service';
import { appendDramaStage } from '../creation/drama-stage-template';
import { createHash, randomUUID } from 'crypto';
import { ShortDramaProject, ShortDramaCandidate, ShortDramaQuote } from './drama.schema';
import { DramaKind, DramaPlan, DramaCandidate, emptyDramaPlan } from './drama.types';
import { characterPrompt, roleVoice, TURNAROUND_PROMPT, visualDirection } from './drama-direction';
import { allEpisodePlans, invalidateSharedCast } from './drama-series';
import { boundedDramaHistory, DRAMA_PLAN_MAX_BYTES } from './drama-history';
import { dramaFingerprint, generationFingerprint, normalizeDramaPlan, readDramaOutput, validateSelections } from './drama-plan';
import { ModelConfig } from '../database/schemas/model-config.schema';
import { WorkflowAsset } from '../database/schemas/workflow-asset.schema';
import { PortalApiKeyService } from '../portal-auth/portal-api-key.service';
import { TaskService } from '../task/task.service';
import { WorkflowPolicyService } from '../workflow/workflow-policy.service';
import { validateParams } from '../common/utils/param-validator';
import { estimateModelPrice } from '../common/utils/model-pricing';
import { applyFrameInput, budgetSummary, roleInputs } from './drama-production';
import { WorkflowAssetService } from '../workflow/workflow-asset.service';
import { downloadDramaMedia } from './drama-render.service';
import { DRAMA_RENDER_MAX_BYTES } from '../common/storage/asset-storage-limits';
import { Interval } from '@nestjs/schedule';
import { DRAMA_TEMPLATES, templatePlan } from './drama-templates';
import { dramaMediaMime } from './drama-media';
import { AkoolOpenapiAdapter } from '../provider/adapters/akool-openapi.adapter';
import { ProviderRegistry } from '../provider/provider.registry';
import { ProviderConfigService } from '../provider/provider-config.service';
import { generationDuration, MAAS_DRAMA_VOICE_MODEL } from './drama-experience';
import { applyShotReferences, referenceUsage, shotReferences } from './drama-continuity';
import { dramaLibraryEntry } from './drama-library';

export const DRAMA_MODEL_TYPES: Partial<Record<DramaKind, string[]>> = {
  script: ['textGenerate'], character: ['textToImage', 'imageToImage'], scene: ['textToImage'], image: ['imageToImage', 'textToImage'],
  video: ['imageToVideo', 'textToVideo'], voice: ['tts'], music: ['music'],
};
export const dramaMedia = (kind: DramaKind): 'text' | 'image' | 'video' | 'audio' => kind === 'script' ? 'text' : ['voice', 'music'].includes(kind) ? 'audio' : ['video', 'export'].includes(kind) ? 'video' : 'image';
const configFingerprint = (config: ModelConfig) => createHash('sha256').update(JSON.stringify([config.revision, config.params, config.params_rules, config.unit_price_map, config.pricing, config.provider])).digest('hex');
const OUTPUT_FORMAT_ERROR = '任务成功，但返回格式中没有可使用的结果。请检查模型输出配置。';
// Also translate legacy failures on read; never expose internal billing identifiers.
function candidateError(message?: string, code?: string): string | undefined {
  message = message?.replace('项目预算不会增加账号余额。', '');
  if (/^Unsupported provider(?: from model_configs)?:/.test(message || '')) {
    return '所选模型的供应商尚未接入。请更换可用模型后重新制作，或联系管理员完成接入。已有素材已保留。';
  }
  if (/^供应商已停用或未配置:/.test(message || '')) {
    return '原模型供应商已停用或未配置。请重新选择可用的配音或制作模型；已有素材已保留。';
  }
  if (message && (/_401$/.test(code || '') || /status code 401|Invalid Token/i.test(message))) {
    return '模型服务认证失败。请联系管理员检查供应商凭证，修复后再重新制作。已有作品和素材已保留。';
  }
  if (!message || !message.startsWith('Insufficient balance for client ')) return message;
  const required = message.match(/required: (\d+(?:\.\d+)?)/)?.[1];
  return `账号可用余额不足${required ? `，此项需要 ${required} 积分` : ''}。请联系管理员补足账号余额后重试。已有作品和素材已保留。`;
}
export function dramaPrompt(plan: DramaPlan, kind: DramaKind, targetId: string, purpose?: 'turnaround'): string {
  const visualStyle = visualDirection(plan);
  if (kind === 'script') return `你是短剧编剧。基于下方故事，整理一集约 ${plan.duration} 秒的${plan.style}短剧。${plan.scriptGoal === 'optimize' ? '优化剧本：删减无关紧要的支线与重复信息，保留主线、因果、伏笔回收、人物动机、出入场和前后衔接，台词在保持语义和情绪连贯的前提下尽可能缩短。不得凭空改变结局。' : '自动拆解角色、场景与分镜，忠于原剧情；已有完整剧本保留关键台词，创意输入则补齐必要情节。'}返回纯 JSON，不用 Markdown：{"title":"标题","story":"完整连贯故事","styleDescription":"全剧统一的造型、材质、色彩和光影规范，角色和场景共用","characters":[{"name":"姓名","description":"从剧情整理的稳定外貌与服装设定"}],"scenes":[{"name":"名称","description":"环境描述"}],"shots":[{"title":"镜头标题","description":"画面内容","shotSize":"中近景","cameraAngle":"平视","cameraMovement":"固定镜头","narration":"精简台词或旁白，不带说话人前缀","speaker":"说话角色名，旁白时留空","soundEffects":"环境音和动作音效","duration":5,"characters":["姓名"],"scene":"场景名称"}]}。每镜头2至15秒，总时长不超过180秒，最多24镜头，角色和场景各不超过8个。单个镜头仅一位说话角色，多人对话拆成不同镜头。角色同名即同一人，始终沿用已有设定；仅返回本集出现的角色和场景。已有全剧角色库：${JSON.stringify(plan.characters.map(r=>({name:r.name,description:r.description})))}。已有场景库：${JSON.stringify(plan.scenes.map(r=>({name:r.name,description:r.description})))}。美术规范：${visualStyle}。\n故事：${plan.story}`;
  if (kind === 'character' || kind === 'scene') {
    const role = (kind === 'character' ? plan.characters : plan.scenes).find(x => x.id === targetId);
    if (!role) throw new BadRequestException('角色或场景不存在');
    if (kind === 'character') return purpose === 'turnaround' ? `${visualStyle}。${plan.turnaroundPrompt ?? TURNAROUND_PROMPT}。角色：${role.name}，${role.description}` : characterPrompt(plan, role);
    return `${visualStyle}，${role.name}，${role.description}，统一美术风格，无文字无水印。`;
  }
  if (kind === 'music') return `${plan.style}短剧配乐，${plan.duration}秒，无人声，轻柔衬托旁白。故事：${plan.story.slice(0, 1000)}`;
  const shot = plan.shots.find(s => s.id === targetId); if (!shot) throw new BadRequestException('镜头不存在');
  if (kind === 'voice') { if (!shot.narration.trim()) throw new BadRequestException('这个镜头还没有旁白'); return shot.narration; }
  // A product style name is not a request for a comic page or a storyboard sheet.
  const composition = kind === 'image' ? '单幅完整画面，单一连续构图，只描绘一个镜头中的一个瞬间，画面铺满整个画布。' : '连续的单镜头视频，保持统一构图。';
  return `${visualStyle}。${composition}画面：${shot.description}。景别：${shot.shotSize || '按画面描述'}。视角：${shot.cameraAngle || '平视'}。运镜：${shot.cameraMovement || '固定镜头'}。${kind === 'video' && shot.soundEffects ? `音效设计：${shot.soundEffects}。` : ''}角色设定：${shot.characterIds.map(id => { const r = plan.characters.find(x => x.id === id); return r ? `${r.name}：${r.description}` : ''; }).join('；')}。场景：${plan.scenes.find(x => x.id === shot.sceneId)?.description || '按画面描述'}。保持角色外貌与服装一致，无文字无水印。`;
}

@Injectable()
export class ShortDramaService {
  private synchronizing = false;
  constructor(
    @InjectModel(ShortDramaProject.name) private readonly projects: Model<ShortDramaProject>,
    @InjectModel(ShortDramaCandidate.name) private readonly candidates: Model<ShortDramaCandidate>,
    @InjectModel(ShortDramaQuote.name) private readonly quotes: Model<ShortDramaQuote>,
    @InjectModel(ModelConfig.name) private readonly models: Model<ModelConfig>,
    @InjectModel(WorkflowAsset.name) private readonly assets: Model<WorkflowAsset>,
    private readonly keys: PortalApiKeyService,
    private readonly tasks: TaskService,
    private readonly policy: WorkflowPolicyService,
    private readonly providers: ProviderRegistry,
    private readonly providerConfig: ProviderConfigService,
    @Optional() private readonly assetStorage?: WorkflowAssetService,
    @Optional() private readonly openapi?: AkoolOpenapiAdapter,
    @Optional() @InjectModel(CreationTemplateSubmission.name) private readonly templateSubmissions?: Model<CreationTemplateSubmission>,
    @Optional() private readonly workflowBudget?: WorkflowBudgetService,
  ) {}

  async find(ownerId: string, id: string) {
    const project = await this.projects.findOne({ ownerId, id }).lean();
    if (!project) throw new NotFoundException('作品不存在或无权访问');
    return project;
  }
  candidateView(c: any): DramaCandidate { return { id: c.id, projectId: c.projectId, kind: c.kind, purpose: c.purpose, episodeId: c.episodeId, targetId: c.targetId, status: c.status, source: c.source, workflowOrigin: c.workflowOrigin,
    url: c.url, assetId: c.assetId, text: c.text, error: candidateError(c.error), taskId: c.taskId, createdAt: c.createdAt, inputFingerprint: c.inputFingerprint, renderSource: c.renderSource, references: c.references, manualReferenceCount: c.manualReferenceCount, archiveStatus: c.archiveStatus, archiveError: c.archiveError }; }
  async view(project: ShortDramaProject & { updatedAt?: Date }) {
    const items = await this.candidates.find({ projectId: project.id, ownerId: project.ownerId }).sort({ createdAt: 1 }).lean();
    const pending = await this.quotes.find({ projectId: project.id, ownerId: project.ownerId, status: 'submitting' }).select('id kind items').lean();
    return this.projectView(project, items, pending.map(q => ({ id: q.id, kind: q.kind, count: q.items.length })));
  }
  private projectView(project: ShortDramaProject & { updatedAt?: Date }, items: ShortDramaCandidate[], pendingRequests: Array<{ id: string; kind: DramaKind; count: number }>) {
    return { id: project.id, revision: project.revision, plan: project.plan, stageTemplates: project.stageTemplates || [], updatedAt: project.updatedAt, budget: budgetSummary(project), archived: project.archived, history: (project.history || []).map(h => ({ revision: h.revision, savedAt: h.savedAt })), pendingRequests, candidates: items.map(c => ({ ...this.candidateView(c), stale: !!c.inputFingerprint && c.kind !== 'export' && c.inputFingerprint !== generationFingerprint(project.plan, c.kind, c.targetId, c.purpose) })) };
  }
  async create(ownerId: string, input?: unknown, templateSource?: { id: string; version: number }) {
    if (process.env.DRAMA_CREATE_ENABLED === 'false') throw new ServiceUnavailableException('新建短剧暂时暂停，已有作品仍可查看和下载');
    const plan = input ? this.normalize(input) : emptyDramaPlan();
    validateSelections(plan, []);
    return this.view(await this.projects.create({ id: randomUUID(), ownerId, revision: 0, plan, ...(templateSource ? { templateSource } : {}) }));
  }
  async list(ownerId: string, page = 1, archived = false, search = '', summary = false) {
    const filter = { ownerId, archived: archived ? true : { $ne: true }, ...(search ? { 'plan.title': { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } } : {}) };
    const [items, total] = await Promise.all([this.projects.find(filter).select(summary ? '-history -stageTemplates' : '-history.plan').sort({ updatedAt: -1 }).skip((page - 1) * 24).limit(24).lean(), this.projects.countDocuments(filter)]);
    if (!items.length) return { items: [], total, page, pageSize: 24 };
    const projectIds = items.map(project => project.id);
    // Fetch relations once per page, rather than two extra queries per project.
    const [candidates, pending] = await Promise.all([
      this.candidates.find({ ownerId, projectId: { $in: projectIds } })
        .select(summary ? 'id projectId kind purpose episodeId targetId status source url inputFingerprint renderSource' : 'id projectId kind purpose episodeId targetId status source workflowOrigin url text error taskId createdAt inputFingerprint renderSource references manualReferenceCount archiveStatus archiveError')
        .sort({ createdAt: 1 }).lean(),
      this.quotes.aggregate<{ projectId: string; id: string; kind: DramaKind; count: number }>([
        { $match: { ownerId, projectId: { $in: projectIds }, status: 'submitting' } },
        { $project: { _id: 0, projectId: 1, id: 1, kind: 1, count: { $size: '$items' } } },
      ]),
    ]);
    const candidatesByProject = new Map<string, typeof candidates>(), pendingByProject = new Map<string, typeof pending>();
    for (const candidate of candidates) {
      const group = candidatesByProject.get(candidate.projectId) || [];
      group.push(candidate); candidatesByProject.set(candidate.projectId, group);
    }
    for (const request of pending) {
      const group = pendingByProject.get(request.projectId) || [];
      group.push(request); pendingByProject.set(request.projectId, group);
    }
    return { items: items.map(project => this.projectView(project, candidatesByProject.get(project.id) || [], (pendingByProject.get(project.id) || []).map(({ id, kind, count }) => ({ id, kind, count })))), total, page, pageSize: 24 };
  }
  async listSummaries(ownerId: string, page = 1, archived = false, search = '') {
    const result = await this.list(ownerId, page, archived, search, true);
    return { ...result, items: result.items.map(project => dramaLibraryEntry({ ...project, updatedAt: project.updatedAt?.toISOString(), history: undefined, stageTemplates: undefined })) };
  }
  async get(ownerId: string, id: string) { await this.find(ownerId, id); await this.refresh(ownerId, id); await this.reconcileBudget(ownerId, id); return this.view(await this.find(ownerId, id)); }
  normalize(input: unknown) {
    try {
      const plan = normalizeDramaPlan(input);
      if (Buffer.byteLength(JSON.stringify(plan),'utf8') > DRAMA_PLAN_MAX_BYTES) throw new Error('全剧草稿超过 2 MB，请精简剧情、分镜描述或字幕');
      return plan;
    } catch (e) { throw new BadRequestException((e as Error).message); }
  }
  async update(ownerId: string, id: string, revision: number, input: unknown, stageSource?: { id: string; version: number; stage: string }) {
    const previous = await this.find(ownerId, id), before = this.normalize(previous.plan);
    let plan = this.normalize(input);
    // Upstream edits invalidate confirmations; successful results remain selectable and recoverable.
    const beforeEpisode = allEpisodePlans(before).find(p => (p.episodeId || 'episode-1') === (plan.episodeId || 'episode-1'));
    if (beforeEpisode && beforeEpisode.story !== plan.story) { plan.storyConfirmed = false; plan.castConfirmed = false; plan.storyboardConfirmed = false; }
    if (before.style !== plan.style || before.styleDescription !== plan.styleDescription || before.characterConstraints !== plan.characterConstraints) plan = invalidateSharedCast(plan);
    // BSON can round-trip undefined as null; compare normalized optional references so
    // saving a keyframe or selecting a video does not revoke unchanged cast approval.
    if (JSON.stringify(roleInputs(before)) !== JSON.stringify(roleInputs(plan))) plan = invalidateSharedCast(plan);
    if ((before.frame?.ratio || '9:16') !== (plan.frame?.ratio || '9:16')) plan.storyboardConfirmed = false;
    if (beforeEpisode && JSON.stringify(beforeEpisode.shots.map(s => [s.id, s.description, s.duration, s.image, s.characterIds, s.sceneId, s.shotSize, s.cameraAngle, s.cameraMovement])) !== JSON.stringify(plan.shots.map(s => [s.id, s.description, s.duration, s.image, s.characterIds, s.sceneId, s.shotSize, s.cameraAngle, s.cameraMovement]))) plan.storyboardConfirmed = false;
    const candidates = await this.candidates.find({ ownerId, projectId: id }).lean();
    try { validateSelections(plan, candidates as DramaCandidate[]); } catch (e) { throw new BadRequestException((e as Error).message); }
    const history = boundedDramaHistory(previous.history || [], { revision, plan: before, savedAt: new Date() });
    const saved = await this.projects.findOneAndUpdate({ ownerId, id, revision, ...(stageSource ? { archived: { $ne: true } } : {}) }, { $set: { plan, history }, $inc: { revision: 1 }, ...(stageSource ? { $push: { stageTemplates: { $each: [{ ...stageSource, appliedAt: new Date(), revision: revision + 1 }], $slice: -50 } } } : {}) }, { new: true }).lean();
    if (!saved) throw new ConflictException({ code: 'DRAMA_REVISION_CONFLICT', message: '作品已在其他窗口更新。你的编辑已保留在本机，请先比较最新版本。' });
    return this.view(saved);
  }
  async catalog() {
    const items = await this.models.find({ disabled: { $ne: true }, model_type: { $in: [...new Set(Object.values(DRAMA_MODEL_TYPES).flat())] } }).sort({ sort: 1, _id: 1 }).lean();
    const names = [...new Set(items.map(c => String(c.provider || '').trim()))].filter(name => this.providers.hasAdapter(name));
    const enabled = new Set((await Promise.all(names.map(async name => (await this.providerConfig.getResolved(name)).enabled ? name : undefined))).filter((name): name is string => !!name));
    return items.filter(c => enabled.has(String(c.provider || '').trim())).map(c => ({ configId: String(c._id), modelId: c.model_id, name: c.model_name || c.model_id, type: c.model_type, provider: c.provider,
      kinds: Object.entries(DRAMA_MODEL_TYPES).filter(([, types]) => types.includes(c.model_type)).map(([kind]) => kind),
      params: Object.entries(c.params || {}).filter(([, d]) => !d.hide).map(([name, d]) => ({ name, ...d })) }));
  }
  private async assertProvider(config: ModelConfig) {
    const provider = String(config.provider || '').trim();
    if (!this.providers.hasAdapter(provider)) {
      throw new BadRequestException('所选模型的供应商尚未接入。请在“更多设置”中更换可用模型，或联系管理员完成接入。本次未提交生成。');
    }
    if (!(await this.providerConfig.getResolved(provider)).enabled) {
      throw new BadRequestException('所选模型的供应商已停用或未配置。请在“更多设置”中更换可用模型，或联系管理员检查供应商配置。本次未提交生成。');
    }
  }
  async voices(ownerId: string, configId: string, page = 1) {
    if (!/^[a-f\d]{24}$/i.test(configId)) throw new BadRequestException('模型配置 ID 不正确');
    const config = await this.models.findOne({ _id: configId, disabled: { $ne: true }, provider: 'akool-openapi', model_type: 'tts' }).lean();
    if (!config || !this.openapi) throw new BadRequestException('当前配音配置不可用，请联系管理员配置 TTS 模型');
    await this.assertProvider(config);
    await this.policy.assertNodesAllowed(ownerId, [{ id: 'voice-list', type: 'model', position: { x: 0, y: 0 }, data: { modelId: config.model_id } }]);
    try { return await this.openapi.voices(page); }
    catch (e: any) { throw new BadRequestException(e?.isAxiosError ? '音色读取失败，请管理员检查 akool-openapi 账号池与权限' : e.message); }
  }
  private async billingKey(ownerId: string) {
    return this.keys.ensureExecutionBillingKey(ownerId);
  }
  private assertStage(plan: DramaPlan, kind: DramaKind) {
    if (!plan.story.trim()) throw new BadRequestException('先写下你要讲的故事');
    if (kind !== 'script' && !plan.storyConfirmed) throw new BadRequestException('先确认故事，再制作素材');
    if (['image', 'video', 'voice'].includes(kind) && !plan.castConfirmed) throw new BadRequestException('先确认角色与场景设定');
    if (kind === 'video' && !plan.storyboardConfirmed) throw new BadRequestException('先检查分镜并选好画面');
  }
  async quote(ownerId: string, id: string, kind: DramaKind, targetIds: string[], configId?: string, overrides: Record<string, unknown> = {}, purpose?: 'turnaround') {
    this.assertGenerationEnabled();
    if (configId && !/^[a-f\d]{24}$/i.test(configId)) throw new BadRequestException('模型配置 ID 不正确');
    const project = await this.find(ownerId, id); this.assertStage(project.plan, kind);
    if (purpose && kind !== 'character') throw new BadRequestException('多视图仅支持角色');
    const bindings = kind === 'voice' ? targetIds.map(target => roleVoice(project.plan,target)) : [];
    const voiceConfigs = new Set(bindings.map(binding => binding?.configId || configId || project.plan.production?.models?.voice || 'default'));
    if (voiceConfigs.size > 1) throw new BadRequestException('本批镜头使用不同配音模型，请按角色音色分批制作');
    const boundConfig = bindings.find(Boolean)?.configId;
    if (boundConfig) configId = boundConfig;
    if (project.archived) throw new BadRequestException('请先恢复已归档作品再制作');
    if (!purpose) configId ||= project.plan.production?.models?.[kind];
    if (kind === 'voice' && configId && configId === project.plan.production?.models?.voice) overrides = { ...project.plan.production?.voiceParameters, ...overrides };
    const types = kind === 'character' ? [purpose ? 'imageToImage' : 'textToImage'] : DRAMA_MODEL_TYPES[kind]; if (!types) throw new BadRequestException('不支持的生成类型');
    const unique = [...new Set(targetIds)]; if (!unique.length || unique.length > 12) throw new BadRequestException('每次请选择 1–12 项制作');
    if (['script', 'music'].includes(kind) && (unique.length !== 1 || unique[0] !== 'project')) throw new BadRequestException('生成目标不正确');
    const provider = boundConfig ? undefined : project.plan.production?.providers?.[kind] || project.plan.production?.provider;
    const configs = await this.models.find({ disabled: { $ne: true }, model_type: { $in: types }, ...(configId ? { _id: configId } : {}), ...(provider ? { provider } : {}) }).sort({ sort: 1, _id: 1 }).lean();
    if (!configs.length) throw new BadRequestException('当前没有可用的模型配置，请联系管理员启用对应能力，或先上传自己的素材');
    if (!configId && kind === 'voice') configs.sort((a, b) => Number(b.provider === 'akool-maas' && b.model_id === MAAS_DRAMA_VOICE_MODEL) - Number(a.provider === 'akool-maas' && a.model_id === MAAS_DRAMA_VOICE_MODEL));
    if (!configId && ['image','video'].includes(kind)) {
      const coverage = (cfg: ModelConfig) => unique.reduce((sum,targetId)=>sum+referenceUsage(shotReferences(project.plan,kind,targetId),Object.entries(cfg.params || {}).map(([name,def])=>({name,...def}))).used.length,0);
      configs.sort((a,b)=>coverage(b)-coverage(a));
    }
    const candidates = await this.candidates.find({ ownerId, projectId: id }).lean();
    const errors: string[] = [];
    for (const cfg of configs) {
      try {
        await this.assertProvider(cfg);
        await this.policy.assertNodesAllowed(ownerId, [{ id: 'drama', type: 'model', position: { x: 0, y: 0 }, data: { modelId: cfg.model_id } }]);
        let estimatedCostMicros = 0;
        const voiceChecks = new Map<string, Promise<unknown>>();
        const items = await Promise.all(unique.map(async targetId => {
          const input: Record<string, any> = {};
          for (const [name, def] of Object.entries(cfg.params || {})) if (def.default !== undefined) input[name] = def.default;
          for (const [name, value] of Object.entries(overrides)) if (cfg.params?.[name] && !cfg.params[name].hide) input[name] = value;
          const binding = kind === 'voice' ? roleVoice(project.plan,targetId) : undefined;
          for (const [name,value] of Object.entries(binding?.parameters || {})) if (cfg.params?.[name] && !cfg.params[name].hide) input[name] = value;
          const prompt = dramaPrompt(project.plan, kind, targetId, purpose);
          const promptField = kind === 'voice' && cfg.params?.text ? 'text' : cfg.params?.prompt ? 'prompt' : cfg.params?.text ? 'text' : 'prompt';
          input[promptField] = prompt;
          const shot = project.plan.shots.find(s => s.id === targetId);
          if (cfg.params?.duration && overrides.duration === undefined) {
            const duration = shot?.duration || project.plan.duration; const def = cfg.params.duration;
            input.duration = generationDuration(duration,def);
          }
          if (['character', 'scene', 'image', 'video'].includes(kind)) applyFrameInput(input, cfg.params || {}, purpose ? { ...project.plan, frame: { ratio: '16:9', fit: 'contain', voiceVolume: 100 } } : project.plan, overrides);
          const reference = applyShotReferences(project.plan, kind, targetId, candidates as DramaCandidate[], Object.entries(cfg.params || {}).map(([name, def]) => ({ name, ...def })), input, purpose);
          const validation = validateParams(input, cfg.params || {}, cfg.params_rules);
          if (!validation.valid) throw new Error(validation.errors.map(x => `${x.field}: ${x.message}`).join('；'));
          if (kind === 'voice' && cfg.provider === 'akool-openapi') {
            if (!this.openapi) throw new Error('配音供应商未就绪');
            const key = JSON.stringify([validation.sanitized.voice_id, validation.sanitized.voice_model_name]);
            if (!voiceChecks.has(key)) voiceChecks.set(key, this.openapi.validateVoice(validation.sanitized));
            await voiceChecks.get(key);
          }
          const cost = estimateModelPrice(cfg, validation.sanitized);
          if (!Number.isFinite(cost.estimatedCost) || cost.unitPrice <= 0) throw new Error('模型未配置有效积分价格');
          estimatedCostMicros += Math.ceil(cost.estimatedCost * 1e6);
          return { id: randomUUID(), targetId, input: validation.sanitized, fingerprint: generationFingerprint(project.plan, kind, targetId, purpose), ...(['image','video'].includes(kind) || purpose ? {references:reference.used,omittedReferences:reference.omitted,manualReferenceCount:reference.manualReferenceCount} : {}) };
        }));
        const quote = await this.quotes.create({ id: randomUUID(), ownerId, projectId: id, revision: project.revision, kind, purpose, episodeId: project.plan.episodeId || 'episode-1',
          items, estimatedCost: estimatedCostMicros / 1e6, expiresAt: new Date(Date.now() + 5 * 60 * 1000), status: 'quoted',
          model: { id: String(cfg._id), modelId: cfg.model_id, revision: cfg.revision, name: cfg.model_name || cfg.model_id, type: cfg.model_type, fingerprint: configFingerprint(cfg), outputSchema: cfg.output_schema } });
        return { id: quote.id, kind, count: items.length, estimatedCost: quote.estimatedCost, currency: 'credit', expiresAt: quote.expiresAt, modelName: quote.model.name, provider: cfg.provider,
          items:items.map(item=>{const shot=project.plan.shots.find(s=>s.id===item.targetId);return {targetId:item.targetId,title:shot?.title || item.targetId,references:item.references,omittedReferences:item.omittedReferences,manualReferenceCount:item.manualReferenceCount,...(kind==='video' ? {duration:Number(item.input.duration) || undefined,requestedDuration:shot?.duration} : {})};}),
          warnings: ['本次为预估消耗，将预留相应账号余额；最终按实际用量结算，可能高于或低于预估。失败退款以任务结算状态为准。', ...(['character','scene','image','video'].includes(kind) ? [`作品画幅 ${purpose ? '16:9' : project.plan.frame?.ratio || '9:16'}。${cfg.params?.aspect_ratio || cfg.params?.width && cfg.params?.height ? '已按模型尺寸能力检查；上游返回后仍需检查实际画幅。' : cfg.model_type==='imageToVideo' ? '此模型没有独立画幅参数，通常跟随参考图；请先检查所选图片。' : '此模型未声明可控画幅，返回尺寸可能不同，请检查后选用。'}`,'角色一致性取决于模型能力，请逐镜头检查后再选用。'] : [])] };
      } catch (error) { errors.push(`${cfg.model_name || cfg.model_id}：${(error as Error).message}`); }
    }
    throw new BadRequestException({ code: 'DRAMA_PREFLIGHT_FAILED', message: `生成前检查未通过。${errors.slice(0, 2).join('；')}。${kind === 'voice' ? '本次未提交配音生成，请按提示重试、重新选择音色或检查配音配置。' : '可展开“更多设置”补充必填项或切换模型。'}` });
  }
  async confirm(ownerId: string, id: string, quoteId: string) {
    const project = await this.find(ownerId, id);
    const previous = await this.quotes.findOne({ ownerId, projectId: id, id: quoteId }).lean();
    if (!previous) throw new NotFoundException('报价不存在');
    if (previous.status === 'complete') return previous.kind === 'voice' ? this.view(project) : this.get(ownerId, id);
    this.assertGenerationEnabled();
    if (project.archived) throw new BadRequestException('请先恢复已归档作品再制作');
    if (previous.status === 'quoted') {
      // Saving a different shot must not revoke an unchanged narration quote.
      // Its inputs, selected model/settings and stage approvals remain checked.
      const unchangedVoice = previous.kind === 'voice' && previous.items.every(item => project.plan.shots.some(s => s.id === item.targetId) && dramaFingerprint(project.plan, 'voice', item.targetId) === item.fingerprint);
      if (previous.expiresAt.getTime() <= Date.now() || project.revision !== previous.revision && !unchangedVoice) throw new ConflictException('报价已过期或作品已修改，请重新查看消耗');
      this.assertStage(project.plan, previous.kind);
    }
    const config = await this.models.findOne({ _id: previous.model.id, disabled: { $ne: true } }).lean();
    if (!config || configFingerprint(config) !== previous.model.fingerprint) {
      if (previous.status === 'submitting') {
        // A missing response does not prove no paid task exists. Keep its hold until reconciled.
        throw new ConflictException('模型配置已更新，之前的提交结果尚待核实。请联系管理员核实请求，避免重复制作');
      }
      throw new ConflictException('模型配置或价格已更新，请重新查看消耗');
    }
    await this.assertProvider(config);
    const key = await this.billingKey(ownerId);
    const quote = await this.quotes.findOneAndUpdate({ ownerId, projectId: id, id: quoteId, $or: [{ status: 'quoted' }, { status: 'submitting', leaseUntil: { $lt: new Date() } }] },
      { $set: { status: 'submitting', leaseUntil: new Date(Date.now() + 5 * 60 * 1000) } }, { new: true }).lean();
    if (!quote) throw new ConflictException('这次请求正在提交，请稍后刷新，避免重复制作');
    try {
      // Track pending spend once; the account wallet authorizes payment.
      const reserved = await this.projects.updateOne({ ownerId, id, archived: { $ne: true }, 'budgetHolds.quoteId': { $ne: quoteId } },
        { $push: { budgetHolds: { quoteId, amount: quote.estimatedCost, settled: false } } });
      if (!reserved.modifiedCount && !(await this.find(ownerId, id)).budgetHolds?.some(h => h.quoteId === quoteId)) {
        await this.quotes.updateOne({ id: quoteId }, { $set: { status: 'quoted' } });
        throw new ConflictException('作品状态已变化，请刷新后重试');
      }
      for (const item of quote.items) {
        await this.quotes.updateOne({ id: quoteId }, { $set: { leaseUntil: new Date(Date.now() + 5 * 60 * 1000) } });
        await this.candidates.updateOne({ id: item.id }, { $setOnInsert: { id: item.id, ownerId, projectId: id, kind: quote.kind, purpose: quote.purpose, episodeId: quote.episodeId, targetId: item.targetId, source: 'model', status: 'pending', billingKey: key, outputSchema: quote.model.outputSchema, inputFingerprint: item.fingerprint, ...(item.references ? {references:item.references,manualReferenceCount:item.manualReferenceCount} : {}) } }, { upsert: true });
        const existing = await this.candidates.findOne({ id: item.id }).select('+billingKey').lean();
        if (existing?.taskId || existing?.status === 'failed') continue;
        try {
          // A pre-upgrade or interrupted submission keeps its original wallet and
          // idempotency scope, even if the account now has a different billing binding.
          const task = await this.tasks.createTask(existing?.billingKey || key, { model: quote.model.modelId, input: { ...item.input }, options: { configId: quote.model.id, configRevision: quote.model.revision, featureType: quote.model.type },
            metadata: { dramaProjectId: id, dramaCandidateId: item.id } }, `drama:${quote.id}:${item.id}`, { reserveEstimate: true });
          await this.candidates.updateOne({ id: item.id }, { $set: { taskId: task.taskId, status: 'running' } });
        } catch (e) {
          // A lost response is ambiguous: leave the quote resumable with the same task idempotency key.
          if (!(e instanceof BadRequestException) && (e as any)?.getStatus?.() !== 402 && (e as any)?.getStatus?.() !== 403) throw e;
          await this.candidates.updateOne({ id: item.id }, { $set: { status: 'failed', completedAt: new Date(), error: candidateError((e as Error).message.slice(0, 500)) } });
        }
      }
      await this.quotes.updateOne({ id: quoteId }, { $set: { status: 'complete' } });
    } catch (e) { await this.quotes.updateOne({ id: quoteId }, { $set: { leaseUntil: new Date(0) } }); throw e; }
    // A narration submission acknowledges the durable queued tasks immediately.
    // Polling/synchronization updates results and settles spend independently;
    // waiting for every other shot here made this button unnecessarily slow.
    return quote.kind === 'voice' ? this.view(await this.find(ownerId, id)) : this.get(ownerId, id);
  }
  private async refresh(ownerId: string, projectId: string) {
    // Retry extraction of already paid successful tasks after an output parser fix.
    // Actual provider failures and cancelled candidates must remain terminal.
    const active = await this.candidates.find({ ownerId, projectId, taskId: { $exists: true }, $or: [
      { status: { $in: ['pending', 'running'] } }, { status: 'failed', error: OUTPUT_FORMAT_ERROR },
    ] }).select('+billingKey +outputSchema').lean();
    await Promise.all(active.map(async c => {
      try {
        const task = await this.tasks.getTask(c.billingKey!, c.taskId!);
        if (task.status === 'SUCCESS') {
          const result = readDramaOutput(task.result, dramaMedia(c.kind), c.outputSchema);
          const succeeded = !!(result.url || result.text);
          await this.candidates.updateOne({ id: c.id, ownerId, projectId, status: c.status, ...(c.status === 'failed' ? { error: OUTPUT_FORMAT_ERROR } : {}) }, {
            $set: { ...result, status: succeeded ? 'succeeded' : 'failed', completedAt: new Date(), ...(!succeeded ? { error: OUTPUT_FORMAT_ERROR } : {}) },
            ...(succeeded ? { $unset: { error: 1 } } : {}),
          });
        } else if (['FAILED', 'TIMEOUT', 'CANCELLED'].includes(task.status)) await this.candidates.updateOne({ id: c.id }, { $set: { status: 'failed', completedAt: new Date(), error: candidateError(task.error?.message || '制作没有完成，可以只重做这一项', task.error?.code) } });
      } catch { /* A query outage must not turn a running task into a failure. */ }
    }));
  }
  @Interval(15000)
  async synchronize() {
    if (this.synchronizing) return;
    this.synchronizing = true;
    try {
      const projects = await this.projects.find({}).sort({ synchronizedAt: 1 }).limit(10).lean();
      for (const p of projects) {
        try { await this.refresh(p.ownerId, p.id); await this.reconcileBudget(p.ownerId, p.id); await this.archiveResults(p.ownerId, p.id); }
        catch { /* Retry durable states on the next synchronization pass. */ }
        await this.projects.updateOne({ id: p.id }, { $set: { synchronizedAt: new Date() } });
      }
    } finally { this.synchronizing = false; }
  }
  assertGenerationEnabled() {
    if (process.env.DRAMA_GENERATION_ENABLED === 'false') throw new ServiceUnavailableException('新生成暂时暂停，已有作品仍可编辑、查看和下载');
  }
  async templates() {
    if (process.env.DRAMA_TEMPLATES_ENABLED === 'false') return [];
    const models = await this.catalog();
    return DRAMA_TEMPLATES.map(t => ({ id: t.id, version: t.version, name: t.name, description: t.description, shotCount: t.shots.length, generatedMedia: false,
      provider: 'akool-maas', missing: ['textToImage', 'imageToVideo', 'tts', 'music'].filter(type => !models.some(m => m.type === type && (type === 'tts' ? ['akool-maas', 'akool-openapi'].includes(m.provider) : m.provider === 'akool-maas'))) }));
  }
  async fromTemplate(ownerId: string, templateId: string) {
    if (process.env.DRAMA_TEMPLATES_ENABLED === 'false') throw new NotFoundException('项目模板暂未开放');
    let plan = templatePlan(templateId);
    if (!plan && isValidObjectId(templateId) && this.templateSubmissions) {
      const template = await this.templateSubmissions.findOne({ _id: templateId, kind: 'short-drama', status: 'published' }).select('+dramaPlan').lean();
      if (template?.dramaPlan) plan = structuredClone(template.dramaPlan);
    }
    if (!plan) throw new NotFoundException('模板不存在或版本已下架');
    const models = await this.catalog();
    const image = models.find(m => m.provider === 'akool-maas' && m.modelId === 'seedream-4-0/text-to-image' && m.type === 'textToImage');
    const video = models.find(m => m.provider === 'akool-maas' && m.modelId === 'pixverse-v6-max/image-to-video' && m.type === 'imageToVideo');
    if (image) (['character', 'scene', 'image'] as const).forEach(kind => { plan.production!.models[kind] = image.configId; });
    if (video) plan.production!.models.video = video.configId;
    // Fix only unambiguous language capabilities to this new project. No automatic generation.
    for (const [kind, type, provider] of [['script', 'textGenerate', 'akool-maas'], ['voice', 'tts', 'akool-openapi']] as const) {
      const hd = kind === 'voice' ? models.filter(m => m.type === 'tts' && m.provider === 'akool-maas' && m.modelId === MAAS_DRAMA_VOICE_MODEL) : [];
      const available = hd.length ? hd : models.filter(m => m.type === type && m.provider === provider);
      if (available.length === 1) {
        plan.production!.models[kind] = available[0].configId;
        plan.production!.providers = { ...plan.production!.providers, [kind]: available[0].provider };
      }
    }
    return this.create(ownerId, plan, { id: templateId, version: DRAMA_TEMPLATES.find(t => t.id === templateId)?.version || 1 });
  }
  async applyStageTemplate(ownerId: string, id: string, revision: number, templateId: string, stage: 'characters' | 'storyboard') {
    if (process.env.DRAMA_TEMPLATES_ENABLED === 'false') throw new NotFoundException('项目模板暂未开放');
    const project = await this.find(ownerId, id);
    if (project.archived) throw new BadRequestException('请先恢复作品，再应用模板');
    if (project.revision !== revision) throw new ConflictException('作品已更新，请刷新后重试');
    let source = templatePlan(templateId), version = DRAMA_TEMPLATES.find(t => t.id === templateId)?.version || 1;
    if (!source && isValidObjectId(templateId) && this.templateSubmissions) source = (await this.templateSubmissions.findOne({ _id: templateId, kind: 'short-drama', status: 'published' }).select('+dramaPlan').lean())?.dramaPlan;
    if (!source) throw new NotFoundException('模板不存在或已下架');
    if (stage === 'characters' && !source.characters.length || stage === 'storyboard' && !source.shots.length) throw new BadRequestException('模板没有该阶段内容');
    let plan: DramaPlan;
    try { plan = appendDramaStage(project.plan, source, stage); } catch (error) { throw new BadRequestException(`无法追加模板：${(error as Error).message}`); }
    return this.update(ownerId, id, revision, plan, { id: templateId, version, stage });
  }
  async reconcileBudget(ownerId: string, projectId: string) {
    await this.workflowBudget?.reconcile(ownerId, projectId);
    const project = await this.find(ownerId, projectId);
    const quotes = await this.quotes.find({ ownerId, projectId, status: 'complete' }).lean();
    for (const q of quotes) {
      const hold = project.budgetHolds?.find(h => h.quoteId === q.id);
      if (hold?.settled) continue;
      const candidates = await this.candidates.find({ ownerId, projectId, id: { $in: q.items.map(i => i.id) } }).select('+billingKey').lean();
      if (candidates.length !== q.items.length) continue;
      let amount = 0, complete = true;
      for (const c of candidates) {
        if (!c.taskId) { if (c.status !== 'failed') complete = false; continue; }
        try {
          const task = await this.tasks.getTask(c.billingKey!, c.taskId);
          if (task.billing?.status === 'settled') amount += task.billing.actualCost || 0;
          else if (task.billing?.status !== 'refunded') complete = false;
        } catch { complete = false; }
      }
      if (!complete) continue;
      amount = Math.round(amount * 1e6) / 1e6;
      if (hold) await this.projects.updateOne({ ownerId, id: projectId, budgetHolds: { $elemMatch: { quoteId: q.id, settled: false } } },
        { $set: { 'budgetHolds.$.amount': amount, 'budgetHolds.$.settled': true } });
      else await this.projects.updateOne({ ownerId, id: projectId, 'budgetHolds.quoteId': { $ne: q.id } }, { $push: { budgetHolds: { quoteId: q.id, amount, settled: true } } });
    }
  }
  private async archiveResults(ownerId: string, projectId: string) {
    if (!this.assetStorage) return;
    const items = await this.candidates.find({ ownerId, projectId, source: { $in: ['model', 'workflow'] }, kind: { $ne: 'script' }, status: 'succeeded', url: { $exists: true }, archiveStatus: { $ne: 'archived' },
      $or: [{ archiveLeaseUntil: { $exists: false } }, { archiveLeaseUntil: { $lt: new Date() } }] }).limit(3).lean();
    for (const c of items) {
      const claimed = await this.candidates.updateOne({ id: c.id, archiveStatus: { $ne: 'archived' }, $or: [{ archiveLeaseUntil: { $exists: false } }, { archiveLeaseUntil: { $lt: new Date() } }] },
        { $set: { archiveStatus: 'archiving', archiveLeaseUntil: new Date(Date.now() + 180000) } });
      if (!claimed.modifiedCount) continue;
      try {
        const buffer = await downloadDramaMedia(c.url!);
        const media = dramaMedia(c.kind);
        if (media === 'text') continue;
        const mime = dramaMediaMime(buffer, media);
        const asset = await this.assetStorage.upload(ownerId, { buffer, mimetype: mime, originalname: `${c.kind}-${c.id}.${mime.split('/')[1]}` }, 'drama-archive');
        await this.candidates.updateOne({ id: c.id }, { $set: { url: asset.url, assetId: asset.id, archiveStatus: 'archived' }, $unset: { archiveError: 1, archiveLeaseUntil: 1 } });
      } catch {
        await this.candidates.updateOne({ id: c.id }, { $set: { archiveStatus: 'failed', archiveError: '素材归档尚未完成，源结果已保留。稍后可重试；归档前请勿依赖长期链接。', archiveLeaseUntil: new Date(Date.now() + 300000) } });
      }
    }
  }
  async retryArchives(ownerId: string, id: string) {
    const project = await this.find(ownerId, id);
    await this.candidates.updateMany({ ownerId, projectId: id, archiveStatus: 'failed' }, { $set: { archiveLeaseUntil: new Date(0) } });
    // The durable background synchronizer owns downloads; this action never creates model tasks.
    return this.view(project);
  }
  async media(ownerId: string, id: string, candidateId: string) {
    await this.find(ownerId, id);
    const c = await this.candidates.findOne({ ownerId, projectId: id, id: candidateId, status: 'succeeded' }).lean();
    const media = c && dramaMedia(c.kind);
    if (!c?.url || !media || media === 'text') throw new NotFoundException('素材尚未就绪');
    const data = c.kind === 'export'
      ? await downloadDramaMedia(c.url, 0, Date.now() + 90000, DRAMA_RENDER_MAX_BYTES)
      : await downloadDramaMedia(c.url);
    try { return { data, type: dramaMediaMime(data, media) }; }
    catch { throw new BadRequestException('素材内容不是支持的媒体文件，请重新上传或检查供应商结果'); }
  }
  async copy(ownerId: string, id: string) {
    const p = await this.find(ownerId, id), plan = structuredClone(p.plan);
    plan.title = `${plan.title.slice(0, 90)}（副本）`; plan.step = 0; plan.storyConfirmed = false; plan.castConfirmed = false; plan.storyboardConfirmed = false;
    plan.characters.forEach(r => { delete r.selected; delete r.turnaround; }); plan.scenes.forEach(r => delete r.selected);
    plan.episodes?.forEach(e => { e.storyConfirmed = false; e.castConfirmed = false; e.storyboardConfirmed = false; e.step = 0; delete e.settings.music; e.shots.forEach(s => { delete s.image; delete s.video; delete s.voice; }); });
    plan.shots.forEach(s => { delete s.image; delete s.video; delete s.voice; }); delete plan.settings.music;
    return this.create(ownerId, plan);
  }
  async archive(ownerId: string, id: string, revision: number, archived: boolean) {
    const p = await this.projects.findOneAndUpdate({ ownerId, id, revision }, { $set: { archived }, $inc: { revision: 1 } }, { new: true }).lean();
    if (!p) throw new ConflictException('作品已更新，请刷新后重试');
    return this.view(p);
  }
  async restore(ownerId: string, id: string, revision: number, target: number) {
    const p = await this.find(ownerId, id), h = p.history?.find(h => h.revision === target);
    if (!h) throw new NotFoundException('历史版本已不存在');
    return this.update(ownerId, id, revision, h.plan);
  }
  async attach(ownerId: string, id: string, kind: DramaKind, targetId: string, assetId: string) {
    const project = await this.find(ownerId, id);
    if (['script', 'export'].includes(kind)) throw new BadRequestException('此步骤不支持素材导入');
    if (kind === 'music' && targetId !== 'project') throw new BadRequestException('配乐目标不正确');
    dramaPrompt(project.plan, kind, targetId);
    const asset = await this.assets.findOne({ id: assetId, ownerId }).lean();
    if (!asset || asset.kind !== dramaMedia(kind)) throw new BadRequestException('素材不存在或类型不匹配');
    const candidate = await this.candidates.create({ id: randomUUID(), ownerId, projectId: id, kind, targetId, source: 'upload', status: 'succeeded', url: asset.url, inputFingerprint: dramaFingerprint(project.plan, kind, targetId) });
    return this.candidateView(candidate);
  }
  async cancel(ownerId: string, id: string, candidateId: string) {
    await this.find(ownerId, id);
    const c = await this.candidates.findOne({ id: candidateId, ownerId, projectId: id }).select('+billingKey').lean();
    if (!c?.taskId) throw new BadRequestException('这项没有可以取消的模型任务');
    await this.tasks.cancelTask(c.billingKey!, c.taskId, `drama:${id}`);
    await this.candidates.updateOne({ id: c.id }, { $set: { status: 'failed', completedAt: new Date(), error: '已取消，可重新制作' } });
    return this.get(ownerId, id);
  }
}
