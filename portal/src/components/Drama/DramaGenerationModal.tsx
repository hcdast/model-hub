import { useEffect, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import { Alert, Button, Collapse, Modal, Select, Space, Spin } from 'antd';
import ModelParamField from '../Node/ModelParamField';
import { dramaApi, type DramaKind, type DramaModel, type DramaPlan, type DramaCandidate, type DramaProject } from '../../services/drama-api';
import { referenceIds, systemGenerationField, generationDuration, preferredDramaVoice } from '../../../../src/short-drama/drama-experience';
import { visualWarnings, type DramaVisualReport } from '../../../../src/short-drama/drama-visual';
import { getApiErrorMessage } from '../../store/auth-store';
import { needsWorkflowApiKey } from '../../utils/workflow-billing';
import { referenceUsage, shotReferences } from '../../../../src/short-drama/drama-continuity';
import DramaImage from './DramaImage';
import DramaVoicePicker from './DramaVoicePicker';
import DramaVoiceSettings, { voiceSettingNames } from './DramaVoiceSettings';
import { projectEvent } from '../../services/creation-events';
import DramaVoiceChoice, { isMiniMaxMaasVoice, voiceDisplayName } from './DramaVoiceChoice';
import { useDramaGenerationState } from '../../hooks/useDramaGenerationState';

export interface GenerationRequest { kind: DramaKind; ids: string[]; label: string; purpose?: 'turnaround' }
export default function DramaGenerationModal({ projectId, plan, visualReport, visualBusy, request, models, preferredConfigId, preferredParameters, onClose, beforeQuote, onStarted, candidates = [], inline = false, disabled = false, onSettingsChange, onSubmissionChange }: {
  projectId: string; preferredConfigId?: string; request: GenerationRequest; models: DramaModel[]; onClose: () => void;
  plan: DramaPlan; candidates?: DramaCandidate[]; visualReport?: DramaVisualReport; visualBusy?: boolean;
  preferredParameters?: Record<string, unknown>; beforeQuote: (configId?: string, parameters?: Record<string, unknown>) => Promise<unknown>; onStarted: (project: DramaProject) => void;
  inline?: boolean; disabled?: boolean;
  onSettingsChange?: (configId: string | undefined, parameters: Record<string, unknown>) => void;
  onSubmissionChange?: (ids: string[], pending: boolean) => void;
}) {
  const options = models.filter(m => m.kinds.includes(request.kind) && (request.kind !== 'character' || m.type === (request.purpose ? 'imageToImage' : 'textToImage')));
  const initialModel = options.find(m => m.configId === preferredConfigId) || (request.kind === 'voice' ? preferredDramaVoice(options) : undefined);
  const [configId, setConfigId] = useState<string | undefined>(initialModel?.configId);
  const [parameters, setParameters] = useState<Record<string, unknown>>(!preferredConfigId || initialModel?.configId === preferredConfigId ? preferredParameters || {} : {});
  const { estimate, quoteError, submitting, submitError, retry, attemptedQuote, read, update } = useDramaGenerationState(JSON.stringify([projectId, request.kind, request.ids, request.purpose]));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const callbacks = useRef({ beforeQuote });
  callbacks.current = { beforeQuote };
  const model = options.find(m => m.configId === configId);
  const unavailablePreference = !!preferredConfigId && !options.some(m => m.configId === preferredConfigId);
  const openapiVoice = request.kind === 'voice' && model?.provider === 'akool-openapi';
  const batchVoice = request.kind === 'voice' && !inline;
  const miniMaxVoice = request.kind === 'voice' && isMiniMaxMaasVoice(model);
  const voiceField = request.kind === 'voice' && !openapiVoice ? model?.params.find(p => p.name === 'voice_id' && !p.hide) : undefined;
  const voiceMissing = openapiVoice ? !parameters.voice_id : !!(voiceField?.required && !String(parameters.voice_id ?? voiceField.default ?? '').trim());
  const checkingVisual = request.kind === 'video' && !!visualBusy;
  const voiceTargets = request.kind === 'voice' ? request.ids.map(id => plan.shots.find(s => s.id === id)) : undefined;
  const voiceBusy = request.kind === 'voice' && request.ids.some(id => candidates.some(c => c.kind === 'voice' && c.targetId === id && ['pending', 'running'].includes(c.status)));
  const emptyVoice = !!voiceTargets?.some(s => !s?.narration.trim());
  const canQuote = !disabled && !voiceBusy && !emptyVoice && !!options.length && (request.kind !== 'voice' || !!model) && (!configId || !!model) && !voiceMissing && !checkingVisual;
  // Another shot's edits or task updates do not change this narration's price.
  const voicePlan = voiceTargets?.map(s => s?.narration);
  const inputKey = JSON.stringify([projectId, request.kind, request.ids, configId, parameters, voicePlan, request.purpose, request.purpose ? plan.characters.map(r=>[r.id,r.selected]) : undefined]);
  const latestInput = useRef(inputKey);
  latestInput.current = inputKey;
  const retainedAttempt = !!estimate && attemptedQuote === estimate.quote.id;
  const quote = estimate && (estimate.key === inputKey || retainedAttempt) && canQuote ? estimate.quote : undefined;
  const error = quoteError?.key === inputKey ? quoteError.message : '';
  const hasReferences = request.ids.every(id => request.purpose ? shotReferences(plan,request.kind,id,request.purpose).length > 0 : referenceIds(plan, request.kind, id).length > 0);
  const durationDef = model?.params.find(p => p.name === 'duration');
  const scope = request.ids.map(id => plan.shots.find(s => s.id === id)?.title || [...plan.characters, ...plan.scenes].find(r => r.id === id)?.name || plan.title);
  const referenceWarnings = request.kind === 'video' ? visualReport?.entries.filter(e => e.kind === 'image' && request.ids.includes(e.shotId)).flatMap(e => visualWarnings(plan, e).map(note => `${plan.shots.find(s => s.id === e.shotId)?.title}：${note}`)) || [] : [];

  useEffect(() => {
    if (request.kind !== 'voice' || model || read().submitting) return;
    setConfigId(preferredDramaVoice(options)?.configId); setParameters({});
    // The catalog may arrive after the modal opens or lose a previously selected model.
  }, [request.kind, model?.configId, preferredDramaVoice(options)?.configId]);

  useEffect(() => {
    if (!canQuote || read().submitting) return;
    // Leaving and returning to the inline panel must preserve an uncertain
    // submission's request ID rather than minting a second paid request.
    if (retainedAttempt || estimate?.key === inputKey && new Date(estimate.quote.expiresAt).getTime() > Date.now()) return;
    let disposed = false;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      update({ estimate: undefined, quoteError: undefined, submitError: '' });
      void (async () => {
        try {
          await callbacks.current.beforeQuote(configId, parameters);
          if (disposed || latestInput.current !== inputKey) return;
          const result = await dramaApi.quote(projectId, request.kind, request.ids, configId, parameters, controller.signal, request.purpose);
          if (disposed || latestInput.current !== inputKey) return;
          update({ estimate: { key: inputKey, quote: result } });
          projectEvent('quote_viewed', projectId, result.id);
        } catch (e) {
          if (!disposed && latestInput.current === inputKey) update({ quoteError: { key: inputKey, message: needsWorkflowApiKey(e) ? '生成服务暂时不可用，请稍后重试或联系管理员。已有作品已保留。' : getApiErrorMessage(e, '预估消耗读取失败，请重试或调整设置') } });
        }
      })();
    }, 300);
    return () => { disposed = true; clearTimeout(timer); if (inline) controller.abort(); };
    // The key covers all request inputs. Saving changes the parent callback and
    // must not trigger another estimate or save loop.
  }, [inputKey, canQuote, retry]);

  useEffect(() => {
    if (!quote || attemptedQuote === quote.id) return;
    const expires = new Date(quote.expiresAt).getTime();
    if (!Number.isFinite(expires)) return;
    const timer = setTimeout(() => {
      if (read().attemptedQuote === quote.id) return;
      update(state => ({ estimate: undefined, retry: state.retry + 1 }));
    }, Math.max(0, expires - Date.now()));
    return () => clearTimeout(timer);
  }, [quote]);

  const changeParameters = (name: string, value: unknown) => {
    if (read().submitting || disabled) return;
    update({ attemptedQuote: undefined, estimate: undefined, quoteError: undefined, submitError: '' });
    const next = { ...parameters, [name]: value };
    setParameters(next); onSettingsChange?.(configId, next);
  };
  const confirm = async () => {
    if (!quote || checkingVisual || disabled || read().submitting) return;
    if (attemptedQuote !== quote.id && new Date(quote.expiresAt).getTime() <= Date.now()) {
      update(state => ({ estimate: undefined, retry: state.retry + 1 })); return;
    }
    update({ submitting: true, attemptedQuote: quote.id, submitError: '' });
    onSubmissionChange?.(request.ids, true);
    try { const started = await dramaApi.generate(projectId, quote.id); update(state => ({ estimate: undefined, attemptedQuote: undefined, retry: state.retry + 1 })); onStarted(started); onSubmissionChange?.(request.ids, false); if (!inline) onClose(); }
    catch (e) {
      if (isAxiosError(e) && e.response && e.response.status < 500 && ![408, 409].includes(e.response.status)) onSubmissionChange?.(request.ids, false);
      update({ submitError: isAxiosError(e) && !e.response
      ? `${['ECONNABORTED', 'ETIMEDOUT'].includes(e.code || '') ? '提交响应超时' : '提交连接中断'}，结果尚未确认。可再次点击开始制作，复用本次请求核实结果。`
      : getApiErrorMessage(e, '提交结果尚未确认。可再次点击开始制作重试，同一请求不会重复制作。') }); }
    finally { update({ submitting: false }); }
  };
  const price = quote?.estimatedCost.toLocaleString(undefined, { maximumFractionDigits: 6 });
  const fields = model?.params.filter(p => !p.hide && !systemGenerationField(p.name, request.kind, hasReferences, p.media?.kind) && !(voiceField && p.name === 'voice_id') && !(openapiVoice && ['voice_id', ...voiceSettingNames].includes(p.name))) || [];
  const details = <>
    <ol className="sd-generation-scope">{scope.map((name, i) => <li key={request.ids[i]}>{name}</li>)}</ol>
    {quote && <p>报价有效期至 {new Date(quote.expiresAt).toLocaleTimeString()}</p>}
    {request.kind === 'video' && quote?.items?.map(item => <p key={item.targetId}>{item.title}：剪辑 {item.requestedDuration} 秒 · {item.duration ? `模型生成 ${item.duration} 秒${item.duration < (item.requestedDuration || 0) ? '（源片不足时延长末帧）' : item.duration > (item.requestedDuration || 0) ? '（成片按镜头时长裁剪）' : ''}` : '模型时长未声明，请检查返回视频'}</p>)}
    {['image', 'video'].includes(request.kind) && <section aria-label="参考图使用情况">{request.ids.map(id => {
      const actual = quote?.items?.find(item => item.targetId === id);
      const preview = model ? referenceUsage(shotReferences(plan, request.kind, id), model.params) : undefined;
      const used = actual?.references ?? preview?.used;
      return <div key={id}><p>{plan.shots.find(s => s.id === id)?.title || id}：{used?.length ? `使用 ${used.length} 张参考图（${used.map(r => r.name).join('、')}）` : actual?.manualReferenceCount ? `使用 ${actual.manualReferenceCount} 张手动参考图` : quote ? '仅使用文字描述' : '估价后显示实际参考图'}</p>
        <div className="sd-reference-thumbnails">{used?.map(ref => { const media = candidates.find(c => c.id === ref.candidateId && c.kind === ref.kind && c.targetId === ref.targetId); return media?.url ? <figure key={ref.candidateId}><DramaImage projectId={projectId} candidate={media} alt={ref.name + '参考图'} /><figcaption>{ref.name}</figcaption></figure> : null; })}</div>
      </div>;
    })}</section>}
    {quote?.warnings.map(w => <p className="sd-note" key={w}>{w}</p>)}
  </>;

  const errors = <>
    {!options.length && <Alert type="info" message="当前没有可用模型，可先上传素材或联系管理员配置。" />}
    {error && <Alert role="alert" type="error" message={error} action={<Button disabled={disabled || submitting} onClick={() => update(state => ({ quoteError: undefined, retry: state.retry + 1 }))}>重新估价</Button>} />}
    {submitError && <Alert role="alert" type="error" message={submitError} />}
  </>;
  const settings = <Collapse ghost activeKey={settingsOpen ? ['settings'] : []} onChange={keys => setSettingsOpen(keys.includes('settings'))} items={[{ key: 'settings', label: '更多设置', children: <fieldset className="sd-generation-settings" disabled={submitting || disabled}>
    <label>制作配置</label><Select aria-label="制作配置" disabled={submitting || disabled} style={{ width: '100%' }} value={configId} allowClear={request.kind !== 'voice'} placeholder="系统推荐（按可用能力匹配）" showSearch optionFilterProp="label"
      onChange={value => { if (read().submitting || disabled) return; update({ attemptedQuote: undefined, estimate: undefined, quoteError: undefined, submitError: '' }); setConfigId(value); setParameters({}); onSettingsChange?.(value, {}); }}
      options={options.map(m => ({ value: m.configId, disabled: ['character', 'scene', 'image', 'video'].includes(request.kind) && !!m.params.find(p => p.name === 'aspect_ratio')?.enum?.length && !m.params.find(p => p.name === 'aspect_ratio')?.enum?.includes(plan.frame?.ratio || '9:16'), label: [m.name, m.provider].filter(Boolean).join(' · ') }))} />
    {['character', 'scene', 'image', 'video'].includes(request.kind) && <p className="sd-note">作品画幅 {plan.frame?.ratio || '9:16'}，参考图与画幅自动填写。</p>}
    {request.kind === 'video' && <div aria-label="本次镜头时长">{request.ids.map(id => { const shot = plan.shots.find(s => s.id === id); return <p key={id}>{shot?.title} · 剪辑 {shot?.duration} 秒 · {durationDef ? `预计生成 ${generationDuration(shot?.duration || 5, durationDef)} 秒` : '实际生成时长以报价为准'}</p>; })}</div>}
    {openapiVoice && <DramaVoiceSettings model={model!} parameters={parameters} onChange={changeParameters} />}
    {voiceField && <ModelParamField key={`${configId}-voice`} param={voiceField} value={parameters.voice_id ?? voiceField.default} parameters={parameters} onChange={voice_id => changeParameters('voice_id', voice_id)} />}
    {fields.map(p => <ModelParamField key={p.name} param={p} value={parameters[p.name] ?? p.default} parameters={parameters} onChange={value => changeParameters(p.name, value)} />)}
    {!model && <p className="sd-note">系统自动匹配模型；选择制作配置后可调整参数。</p>}
  </fieldset> }]} />;
  const voiceChoice = miniMaxVoice ? <DramaVoiceChoice model={model!} value={String(parameters.voice_id ?? voiceField?.default ?? '') || undefined} disabled={submitting || disabled} onChange={voice_id => changeParameters('voice_id', voice_id)} />
    : openapiVoice ? <fieldset className="sd-generation-settings" disabled={submitting || disabled}><DramaVoicePicker key={configId} configId={configId!} value={parameters.voice_id as string | undefined} onChange={voice_id => changeParameters('voice_id', voice_id)} /></fieldset> : null;
  const voiceButtonLabel = submitting ? '正在提交旁白…' : voiceBusy ? '旁白正在制作' : quote ? `制作旁白 · 预计 ${price} 积分` : canQuote && !error ? '正在估算消耗…' : '制作旁白';
  if (inline) return <section className="sd-generation-content sd-voice-inline" aria-label="旁白制作设置" aria-busy={submitting}>
    {unavailablePreference && options.length > 0 && <p className="sd-note">原配音模型已不可用，已切换至可用模型，请选择音色。</p>}
    {voiceChoice}
    {settings}
    {errors}
    {voiceMissing && <p className="sd-note">请先选择旁白音色{!voiceChoice ? '，可在更多设置中填写' : ''}。</p>}
    {emptyVoice && <p className="sd-note">填写旁白文字后即可制作，空台词保持静音。</p>}
    {quote?.warnings.map(w => <p className="sd-note" key={w}>{w}</p>)}
    <Button type="primary" aria-label={voiceButtonLabel} aria-busy={submitting} loading={submitting} disabled={submitting || !quote || disabled} onClick={() => void confirm()}>{voiceButtonLabel}</Button>
    <p className="sd-note">点击即开始制作，按实际用量结算。设置用于后续配音，已有候选保留。</p>
  </section>;
  if (batchVoice) return <Modal open title={request.label} className="sd-generation-modal" onCancel={submitting ? undefined : onClose} maskClosable={!submitting} closable={!submitting}
    footer={<Space><Button disabled={submitting} onClick={onClose}>取消</Button><Button type="primary" loading={submitting} disabled={!quote} onClick={() => void confirm()}>{quote ? `开始制作 · 预计 ${price} 积分` : '开始制作'}</Button></Space>}>
    <div className="drama-studio sd-generation-content"><p>制作 {request.ids.length} 条旁白 · {voiceDisplayName(model, parameters.voice_id ?? voiceField?.default)}</p>
      <div className="sd-generation-price" aria-live="polite">{quote ? <>预计 <strong>{price}</strong> 积分</> : voiceMissing ? '请先返回旁白面板选择音色' : error ? '暂时无法估价' : <><Spin size="small" /> 正在估算消耗…</>}</div>
      {errors}<p className="sd-note">使用面板中的音色与配音设置，最终按实际用量结算。已有选片和候选保留。</p>
      {quote?.warnings.map(w => <p className="sd-note" key={w}>{w}</p>)}
    </div>
  </Modal>;
  return <Modal open title={request.label} className="sd-generation-modal" onCancel={submitting ? undefined : onClose} maskClosable={!submitting} closable={!submitting} destroyOnClose
    styles={{ body: { maxHeight: 'calc(100dvh - 230px)', overflowY: 'auto' } }}
    footer={<Space wrap><Button disabled={submitting} onClick={onClose}>取消</Button><Button type="primary" loading={submitting} disabled={!quote || checkingVisual} onClick={() => void confirm()}>{quote ? `开始制作 · 预计 ${price} 积分` : '开始制作'}</Button></Space>}>
    <div className="drama-studio sd-generation-content">
      <div className="sd-generation-summary" aria-label="本次制作">
        <strong>{scope.length === 1 ? scope[0] : `${scope.length} 项内容`}</strong>
        <p>{quote?.modelName || model?.name || '系统推荐模型'}{quote?.provider ? ` · ${quote.provider}` : ''}</p>
        <div className="sd-generation-price" aria-live="polite">{quote ? <>预计 <strong>{price}</strong> 积分</> : checkingVisual ? <><Spin size="small" /> 正在检查参考图…</> : voiceMissing ? '请先选择旁白音色' : error || !options.length ? '暂时无法估价' : <><Spin size="small" /> 正在估算消耗…</>}</div>
      </div>
      <p className="sd-note">最终按实际用量结算，可能高于或低于预估。已有候选会保留。</p>
      {!options.length && <Alert type="info" message="当前没有可用模型，可先上传素材或联系管理员配置。" />}
      {unavailablePreference && options.length > 0 && <Alert type="info" message={request.kind === 'voice' ? '原配音模型已不可用，已切换至可用模型，请重新确认音色和设置。' : '原制作模型已不可用，请重新确认模型和设置。'} />}
      {referenceWarnings.length > 0 && <Alert type="warning" message="参考图画幅或尺寸需要检查" description={referenceWarnings.map(note => <p key={note}>{note}</p>)} />}
      {quote?.items?.filter(item => item.omittedReferences?.length).map(item => <Alert key={item.targetId} type="warning" message={`${item.title}未传入参考图：${item.omittedReferences!.map(r => r.name).join('、')}`} description="当前模型参考图数量不足；需要全部参考图时，请在更多设置中更换模型。" />)}
      {error && <Alert role="alert" type="error" message={error} action={<Button onClick={() => update(state => ({ quoteError: undefined, retry: state.retry + 1 }))}>重新估价</Button>} />}
      {submitError && <Alert role="alert" type="error" message={submitError} />}
      {settings}
      <Collapse ghost items={[{ key: 'details', label: '制作与参考图明细', children: details }]} />
    </div>
  </Modal>;
}
