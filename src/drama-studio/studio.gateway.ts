import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ModelConfig } from '../database/schemas/model-config.schema';
import { ProviderRegistry } from '../provider/provider.registry';
import { ProviderConfigService } from '../provider/provider-config.service';
import { WorkflowPolicyService } from '../workflow/workflow-policy.service';
import { PortalApiKeyService } from '../portal-auth/portal-api-key.service';
import { TaskService } from '../task/task.service';
import { estimateModelPrice } from '../common/utils/model-pricing';
import { validateParams } from '../common/utils/param-validator';
import { digest, ensure, StudioDomainError } from './studio.domain';
import { StudioModel } from './studio.types';
import { AccountPoolService } from '../provider/account-pool/account-pool.service';
import { StudioReferenceService } from './studio-reference.service';
import { speechDriveCapability, lipSyncRepairCapability } from './studio-speech-capability';
import { AkoolOpenapiAdapter, OpenapiVoiceFilters } from '../provider/adapters/akool-openapi.adapter';
import { maasModelCapability } from './studio-model-capability';

export const STUDIO_MODEL_TYPES: Record<string, string[]> = { character: ['textToImage', 'imageToImage'], scene: ['textToImage', 'imageToImage'], prop: ['textToImage', 'imageToImage'], image: ['textToImage', 'imageToImage'], video: ['imageToVideo', 'textToVideo'], voice: ['tts'], audio: ['music'], text: ['textGenerate'] };
export const modelFingerprint = (c: ModelConfig) => digest([c.model_id, c.model_type, c.provider, c.revision, c.params, c.params_rules, c.pricing, c.unit_price_map, c.output_schema, c.tags]);
export interface FrozenModel { configId: string; modelId: string; type: string; name: string; revision?: number; fingerprint: string; outputSchema?: unknown }
export interface StudioInput { prompt: string; duration?: number; ratio?: string; references?: string[]; audioReference?: string }
@Injectable()
export class StudioGateway {
  constructor(@InjectModel(ModelConfig.name) private readonly models: Model<ModelConfig>, private readonly providers: ProviderRegistry,
    private readonly config: ProviderConfigService, private readonly policy: WorkflowPolicyService, private readonly keys: PortalApiKeyService, private readonly tasks: TaskService, private readonly accounts: AccountPoolService, private readonly references: StudioReferenceService, @Optional() private readonly openapi?: AkoolOpenapiAdapter) {}
  async voices(ownerId: string, configId: string, page = 1, filters: OpenapiVoiceFilters = {}) {
    ensure(/^[a-f\d]{24}$/i.test(configId), '请选择有效配音模型');
    const model = await this.models.findOne({ _id: configId, disabled: { $ne: true }, model_type: 'tts', provider: 'akool-openapi' }).lean();
    ensure(model && this.openapi, '该模型不使用 AKOOL OpenAPI 音色库，请选择对应配音模型');
    await this.allowed(ownerId, model);
    try { return await this.openapi.voices(page, 20, filters); }
    catch (e) { throw new BadRequestException(e instanceof Error ? e.message : '音色读取失败，请稍后重试'); }
  }
  async catalog(ownerId: string, types?: string[]) {
    const supported = [...new Set(Object.values(STUDIO_MODEL_TYPES).flat())];
    ensure(!types || types.length > 0 && types.every(type => supported.includes(type)), '不支持的模型类型');
    const configs = await this.models.find({ disabled: { $ne: true }, model_type: { $in: types || supported } }).sort({ sort: 1 }).lean();
    const allowed = new Set(await this.policy.filterAllowedModels(ownerId, configs.map(c => c.model_id)));
    const result: StudioModel[] = [];
    const runtime = new Map<string, boolean>();
    const authenticated = new Map<string, boolean>();
    for (const c of configs) {
      if (!allowed.has(c.model_id)) continue;
      const provider = String(c.provider || '').trim();
      let unavailableReason: string | undefined;
      if (!this.providers.hasAdapter(provider)) unavailableReason = '供应商尚未接入，请联系管理员';
      else {
        if (!runtime.has(provider)) runtime.set(provider, (await this.config.getResolved(provider)).enabled);
        if (!runtime.get(provider)) unavailableReason = '供应商未配置或已停用，请联系管理员';
        else {
          if (!authenticated.has(provider)) { await this.accounts.refreshPool(provider); authenticated.set(provider, this.accounts.getActiveAccounts(provider).length > 0); }
          if (!authenticated.get(provider)) unavailableReason = '供应商未配置可用认证账号，请联系管理员';
        }
      }
      result.push({ configId: String(c._id), modelId: c.model_id, capability: maasModelCapability(c), speechDrive: speechDriveCapability(c), name: c.model_name || c.model_id, type: c.model_type, provider, available: !unavailableReason, unavailableReason,
        params: Object.entries(c.params || {}).filter(([, d]) => !d.hide).map(([name, d]) => ({ name, ...d })) });
    }
    return result;
  }
  async repairStatus(ownerId: string) {
    const configs = await this.models.find({disabled:{$ne:true},$or:[{tags:'studio:lip-sync'},{'tags.value':'studio:lip-sync'}]}).lean();
    const allowed = new Set(await this.policy.filterAllowedModels(ownerId,configs.map(c=>c.model_id)));
    const available: string[]=[];
    for(const c of configs.filter(c=>allowed.has(c.model_id) && lipSyncRepairCapability(c))) {
      try { await this.allowed(ownerId,c); available.push(c.model_name || c.model_id); }
      catch (error) { if (!(error instanceof StudioDomainError) && !(error instanceof BadRequestException)) throw error; }
    }
    return {configured:available.length>0,models:available,reason:available.length ? '已配置专用视频与音频修复通道；需先核验源视频，再通过工作流调用并回传候选复核。' : '未配置当前账号可用的专用视频+音频口型修复通道；不能使用图生视频或普通配乐模型代替。'};
  }
  private async allowed(ownerId: string, c: ModelConfig) {
    const provider = String(c.provider || '').trim();
    ensure(this.providers.hasAdapter(provider) && (await this.config.getResolved(provider)).enabled, '模型供应商未配置或已停用');
    await this.accounts.refreshPool(provider);
    ensure(this.accounts.getActiveAccounts(provider).length > 0, '供应商未配置可用认证账号，请联系管理员');
    await this.policy.assertNodesAllowed(ownerId, [{ id: 'studio', type: 'model', position: { x: 0, y: 0 }, data: { modelId: c.model_id } }]);
  }
  async prepare(ownerId: string, configId: string, kind: string, requests: StudioInput[], parameters: Record<string, unknown> = {}) {
    ensure(process.env.DRAMA_GENERATION_ENABLED !== 'false', '模型生成暂时暂停，已有工程与素材仍可编辑');
    ensure(/^[a-f\d]{24}$/i.test(configId), '请选择有效模型');
    const c = await this.models.findOne({ _id: configId, disabled: { $ne: true } }).lean();
    ensure(c && STUDIO_MODEL_TYPES[kind]?.includes(c.model_type), '所选模型不支持当前操作'); await this.allowed(ownerId, c);
    const items = await Promise.all(requests.map(async request => {
      const input: Record<string, any> = {};
      for (const [k, d] of Object.entries(c.params || {})) if (d.default !== undefined) input[k] = d.default;
      for (const [k, v] of Object.entries(parameters)) { ensure(Object.prototype.hasOwnProperty.call(c.params || {}, k) && !['__proto__', 'prototype', 'constructor'].includes(k) && !c.params[k].hide, `不支持的模型参数：${k}`); input[k] = v; }
      input[c.params?.text && (kind === 'voice' || !c.params?.prompt) ? 'text' : 'prompt'] = request.prompt;
      if (request.ratio && c.params?.aspect_ratio) input.aspect_ratio = request.ratio;
      if (request.duration && c.params?.duration && parameters.duration === undefined) {
        const choices = c.params.duration.enum?.filter((v: unknown): v is number => typeof v === 'number' && v >= request.duration!).sort((a: number, b: number) => a - b);
        input.duration = choices?.length ? choices[0] : request.duration;
      }
      if (request.audioReference) {
        ensure(kind === 'video', '驱动音频只能用于视频生成');
        ensure(speechDriveCapability(c), '此通道尚未确认语音驱动口型能力，音频输入不等于口型驱动；请管理员核实后配置 studio:speech-drive 标签');
        const field = ['audio_url', 'audios', 'driving_audio'].find(k => c.params?.[k]?.media?.kind === 'audio' && ['string', 'array'].includes(c.params[k].type));
        ensure(field, '所选模型通道未开放驱动音频，请选择支持音频输入的图生视频模型');
        ensure(parameters[field] === undefined, '已关联本镜配音，请勿同时手填驱动音频');
        ensure(input.generate_audio !== false && input.audio !== false, '配音驱动视频需要开启声音生成');
        const def = c.params[field];
        const url = await this.references.prepareAudio(ownerId, request.audioReference, Number(input.duration || request.duration), def.media || def.items?.media);
        input[field] = def.type === 'array' ? [url] : url;
        if (c.params.generate_audio?.type === 'boolean') input.generate_audio = true;
      }
      if (kind === 'video' && request.duration) input.prompt += `。实际生成时长${input.duration || request.duration}秒；剪辑采用前${request.duration}秒。若有输入配音，声音开始即说话，尾部静音时自然闭口，不拉伸语速。`;
      const refs = request.references || [];
      if (refs.length) {
        const plural = ['images', 'image_urls', 'reference_images'].find(k => c.params?.[k]);
        const single = ['image', 'image_url', 'start_image', 'first_frame_image'].find(k => c.params?.[k]);
        if (!plural && !(single && refs.length === 1)) throw new BadRequestException('所选模型无法接收全部图片参考；请调整引用或选择支持多参考的模型');
        const def = c.params[plural || single || ''];
        const prepared = await Promise.all(refs.map(url => this.references.prepare(ownerId, url, def?.media || def?.items?.media)));
        if (plural) input[plural] = prepared; else if (single && refs.length === 1) input[single] = prepared[0];
      }
      const checked = validateParams(input, c.params || {}, c.params_rules);
      ensure(checked.valid, checked.errors.map(e => `${e.field}：${e.message}`).join('；'));
      const cost = estimateModelPrice(c, checked.sanitized); ensure(Number.isFinite(cost.estimatedCost) && cost.unitPrice > 0, '模型没有有效价格配置');
      return { input: checked.sanitized, cost: Math.ceil(cost.estimatedCost * 1e6) / 1e6 };
    }));
    const model: FrozenModel = { configId, modelId: c.model_id, type: c.model_type, name: c.model_name || c.model_id, revision: c.revision, fingerprint: modelFingerprint(c), outputSchema: c.output_schema };
    return { model, items, estimatedCost: items.reduce((sum, i) => sum + i.cost, 0) };
  }
  async verify(ownerId: string, model: FrozenModel) { ensure(process.env.DRAMA_GENERATION_ENABLED !== 'false', '模型生成暂时暂停'); const c = await this.models.findOne({ _id: model.configId, disabled: { $ne: true } }).lean(); ensure(c && modelFingerprint(c) === model.fingerprint, '模型配置或价格已改变，请重新报价'); await this.allowed(ownerId, c); }
  billingKey(ownerId: string) { return this.keys.ensureExecutionBillingKey(ownerId); }
  submit(key: string, model: FrozenModel, input: Record<string, unknown>, token: string, cost: number) {
    return this.tasks.createTask(key, { model: model.modelId, input, options: { configId: model.configId, configRevision: model.revision, featureType: model.type }, metadata: { studioRequest: token } }, `studio:${token}`, { reserveEstimate: true, maxCharge: cost });
  }
  task(key: string, id: string) { return this.tasks.getTask(key, id); }
  cancel(key: string, id: string) { return this.tasks.cancelTask(key, id, 'studio-user'); }
}

export function studioOutput(result: unknown, media: 'text' | 'image' | 'video' | 'audio', schema?: any): { text?: string; url?: string } {
  const found: string[] = [];
  const visit = (v: any, def: any, depth: number) => {
    if (depth > 9 || v == null || def?.hide) return;
    if (typeof v === 'string') { if (media === 'text' ? !/^https?:\/\//i.test(v) : /^https?:\/\//i.test(v) && (!def?.media || def.media.kind === media)) found.push(v); }
    else if (Array.isArray(v)) v.forEach(x => visit(x, def?.items, depth + 1));
    else if (typeof v === 'object') {
      if (media === 'text' && (v.commands || v.episodes)) { found.push(JSON.stringify(v)); return; }
      if (def?.properties) Object.entries(def.properties).forEach(([k, d]) => visit(v[k], d, depth + 1));
      else ['result', 'output', 'data', 'url', 'urls', 'images', 'image', 'videos', 'video', 'audio', 'audio_url', 'audios', 'text', 'content', 'choices', 'message'].forEach(k => { if (k in v) visit(v[k], undefined, depth + 1); });
    }
  }; visit(result, schema, 0);
  return media === 'text' ? { text: found.join('\n').slice(0, 300000) || undefined } : { url: found[0] };
}
