import { useEffect, useState } from 'react';
import { Alert, Button, Collapse, ConfigProvider, Input, InputNumber, Modal, Select, Switch, Tag, theme } from 'antd';
import type { ReactNode } from 'react';
import { getApiErrorMessage } from '../../store/auth-store';
import { studioApi } from '../../services/studio-api';
import type { StudioDraft, StudioModel, StudioQuote } from '../../services/studio-api';
import './Studio.css';
import StudioModelDetails from './StudioModelDetails';

export const studioError = (e: unknown) => {
  const request = e as { code?: string; response?: { status?: number } };
  if (['ECONNABORTED', 'ETIMEDOUT'].includes(request?.code || '')) return '请求超时，请重试；若持续发生，请联系管理员检查服务状态';
  if (request?.code === 'ERR_NETWORK') return '无法连接服务，请检查网络后重试';
  return getApiErrorMessage(e, e instanceof Error ? e.message : '操作失败，请稍后重试');
};
export function StudioTheme({ children }: { children: ReactNode }) { return <ConfigProvider button={{ autoInsertSpace: false }} theme={{ algorithm: theme.darkAlgorithm, token: { colorPrimary: '#b49aff', colorBgContainer: '#1a1924', borderRadius: 10, fontFamily: 'Inter, "Microsoft YaHei", sans-serif' } }}>{children}</ConfigProvider>; }
export function DraftPreview({ draft, busy, onCancel, onConfirm, onAnalyze }: { draft: StudioDraft; busy: boolean; onCancel: () => void; onConfirm: () => void; onAnalyze?: () => void }) {
  const incomplete = draft.parsed.episodes.some(e => !e.characters.length || !e.scenes.length || !e.shots.length);
  const fragments = draft.parsed.method !== 'ai' && draft.parsed.sourceFormat === 'prose';
  return <Modal className="studio-modal" width={900} title={fragments ? '原文片段预览 · 尚未完成语义拆解' : '核对剧本与制作清单'} open onCancel={onCancel} footer={<><Button onClick={onCancel}>返回编辑</Button>{onAnalyze && (incomplete || fragments) && <Button disabled={busy} onClick={onAnalyze}>用 AI 重新拆解</Button>}<Button type="primary" loading={busy} onClick={onConfirm}>{incomplete || fragments ? '保留草案，手动补充' : '确认清单，进入角色与场景'}</Button></>}>
    {draft.parsed.warnings.map(w => <Alert key={w} message={w} type="info" showIcon style={{ marginBottom: 8 }} />)}
    <div className="studio-parse-list">{draft.parsed.episodes.map((e, i) => <section key={i}><h3>{e.title}</h3>
      <p>{e.characters.length} 个角色 · {e.scenes.length} 个场景 · {e.props.length} 个道具 · {e.shots.length} 个{fragments ? '原文片段' : '镜头草案'}</p>
      {(!e.characters.length || !e.scenes.length) && <Alert type="warning" showIcon message={`尚未提取到${[!e.characters.length && '角色', !e.scenes.length && '场景'].filter(Boolean).join('、')}`} description="这些信息会影响人物一致性与镜头构图。可以使用 AI 语义拆解，或在原文中补充“人物：姓名”“场景：地点”后重新提取。" style={{ marginBottom: 12 }} />}
      <div>{e.characters.map(a => <Tag key={`c${a.name}`}>角色 · {a.name}</Tag>)}{e.scenes.map(a => <Tag key={`s${a.name}`}>场景 · {a.name}</Tag>)}{e.props.map(a => <Tag key={`p${a.name}`}>道具 · {a.name}</Tag>)}</div>
      {!e.shots.length && <Alert type="warning" message="尚未提取到镜头，可返回补充剧本，或进入画布后手动创建" />}
      <ol>{e.shots.slice(0, 15).map((s, n) => <li key={n}>{s.title} <small>{s.duration}秒 · 原文第{s.sourceLine}行</small></li>)}</ol>
      {e.shots.length > 15 && <small>另有 {e.shots.length - 15} 个镜头，进入工程后查看全部</small>}
    </section>)}</div>
  </Modal>;
}
export interface QuoteDialogProps { title: string; types: string[]; referenceCount?: number; drivingAudio?: boolean; fixedConfigId?: string; create: (configId: string, params: Record<string, unknown>) => Promise<StudioQuote>; onSubmitted: (quote: StudioQuote) => void; onCancel: () => void; onFallback?: () => void }
const referenceFields = ['images', 'image_urls', 'reference_images', 'image', 'image_url', 'start_image', 'first_frame_image'];
const modelTypeLabels: Record<string, string> = { textToImage: '文生图', imageToImage: '图生图', textToVideo: '文生视频', imageToVideo: '图生视频', tts: '配音', music: '音乐', textGenerate: '文本' };
export function QuoteDialog({ title, types, referenceCount, drivingAudio, fixedConfigId, create, onSubmitted, onCancel, onFallback }: QuoteDialogProps) {
  const [models, setModels] = useState<StudioModel[]>([]), [selected, setSelected] = useState(''), [parameters, setParameters] = useState<Record<string, unknown>>({});
  const [quote, setQuote] = useState<StudioQuote>(), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [loading, setLoading] = useState(true), [reload, setReload] = useState(0);
  const typeKey = types.join(',');
  useEffect(() => {
    let active = true; setLoading(true); setError(''); setSelected(''); setParameters({}); setModels([]);
    studioApi.models(typeKey.split(',')).then(items => {
      if (!active) return;
      const matching = items.filter(m => typeKey.split(',').includes(m.type) && (!fixedConfigId || m.configId === fixedConfigId)).map(m => {
        if (drivingAudio && (!m.speechDrive || !m.params.some(p => ['audio_url', 'audios', 'driving_audio'].includes(p.name) && (p.media as {kind?: string})?.kind === 'audio'))) return { ...m, available: false, unavailableReason: '当前通道未确认语音驱动口型能力' };
        if (m.available === false || referenceCount === undefined) return m;
        const required = m.params.some(p => referenceFields.includes(p.name) && p.required && p.default === undefined);
        const plural = m.params.some(p => ['images', 'image_urls', 'reference_images'].includes(p.name));
        const single = m.params.some(p => referenceFields.includes(p.name));
        const reason = referenceCount === 0 && (required || ['imageToImage', 'imageToVideo'].includes(m.type)) ? '需要参考图片，请先选用上游素材' : referenceCount > 0 && (!single || referenceCount > 1 && !plural) ? '无法接收当前全部参考图片' : '';
        return reason ? { ...m, available: false, unavailableReason: reason } : m;
      });
      setModels(matching); setSelected(matching.find(m => m.available !== false)?.configId || '');
    }).catch(e => active && setError(studioError(e))).finally(() => active && setLoading(false));
    return () => { active = false; };
  }, [typeKey, reload, referenceCount, drivingAudio, fixedConfigId]);
  const model = models.find(m => m.configId === selected);
  const catalogFailed = !loading && !models.length && !!error;
  const noAvailableModels = !loading && !error && !models.some(m => m.available !== false);
  const capability = types.includes('textGenerate') ? '文本生成' : '当前制作能力';
  const hidden = new Set(['prompt', 'text', 'images', 'image_urls', 'reference_images', 'image', 'image_url', 'start_image', 'first_frame_image']);
  const defs = fixedConfigId ? [] : model?.params.filter(p => !hidden.has(p.name) && !(drivingAudio && ['audio_url', 'audios', 'driving_audio', 'generate_audio', 'audio'].includes(p.name))) || [];
  async function action() { setBusy(true); setError(''); try { if (!quote) setQuote(await create(selected, parameters)); else { await studioApi.confirm(quote.id); onSubmitted(quote); } } catch (e) { setError(studioError(e)); } finally { setBusy(false); } }
  return <Modal title={title} open onCancel={busy ? undefined : onCancel} maskClosable={false} width={650} footer={<><Button disabled={busy} onClick={onCancel}>取消</Button>{!quote && <Button loading={loading} disabled={busy} onClick={() => setReload(n => n + 1)}>重新加载模型</Button>}{(noAvailableModels || catalogFailed) && onFallback && <Button disabled={busy} onClick={onFallback}>按格式免费解析</Button>}{quote && <Button disabled={busy} onClick={() => setQuote(undefined)}>重新设置</Button>}<Button type="primary" disabled={loading || !selected || model?.available === false} loading={busy} onClick={() => void action()}>{quote ? '确认消耗并提交' : '检查参数并预估消耗'}</Button></>}>
    {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} />}
    {fixedConfigId && <Alert type="info" message="继承角色已试听的声音与参数；如需更换，请回角色的声音选角重新试音。" />}
    {busy && <Alert type="info" showIcon message={quote ? '正在校验参考素材并创建任务，请稍候；请勿重复提交。' : '正在检查参数与参考素材；较大图片会按模型要求等比适配。'} style={{ marginBottom: 12 }} />}
    {noAvailableModels && !error && <Alert type="warning" showIcon message={models.length ? `${capability}模型暂不可用` : `当前账号暂无可用的${capability}模型`} description={models.length ? models.map(m => `${m.name}：${m.unavailableReason || '暂不可用'}`).join('；') : `请管理员检查${capability}模型是否已配置、启用，并向当前账号开放。${onFallback ? '也可以按格式免费解析剧本，稍后再使用 AI 精细拆解。' : ''}`} style={{ marginBottom: 12 }} />}
    {!quote ? <><label>制作模型</label><Select aria-label="制作模型" showSearch optionFilterProp="label" loading={loading} disabled={loading || noAvailableModels || catalogFailed} placeholder={loading ? '正在加载模型…' : catalogFailed ? '模型加载失败，请重新加载' : noAvailableModels ? `暂无可用的${capability}模型` : '请选择制作模型'} style={{ width: '100%', margin: '8px 0 14px' }} value={selected || undefined} options={models.map(m => ({ value: m.configId, label: `${m.name} · ${modelTypeLabels[m.type] || m.type}${m.provider ? ` · ${m.provider}` : ''} · ${m.configId.slice(-6)}${m.available === false ? `（${m.unavailableReason || '暂不可用'}）` : ''}`, disabled: m.available === false }))} onChange={id => { setSelected(id); setParameters({}); }} />
      {models.length > 0 && <StudioModelDetails model={model} models={models} />}
      {defs.length > 0 && <Collapse items={[{ key: 'params', label: '模型参数与音色设置', children: <div className="studio-param-grid">{defs.map(def => {
        const choices = Array.isArray(def.enum) ? def.enum : Array.isArray(def.options) ? def.options : undefined;
        const value = parameters[def.name] ?? def.default;
        const set = (v: unknown) => setParameters(p => ({ ...p, [def.name]: v }));
        return <label key={def.name}><span>{String(def.label || def.name)}{def.required ? ' *' : ''}</span>{choices ? <Select value={value as string} allowClear options={choices.map((v: unknown) => typeof v === 'object' && v ? v as { value: string; label: string } : { value: typeof v === 'number' ? v : String(v), label: String(v) })} onChange={set} /> : ['number', 'integer'].includes(String(def.type)) ? <InputNumber value={value as number} onChange={set} /> : def.type === 'boolean' ? <Switch checked={Boolean(value)} onChange={set} /> : <Input value={value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)} placeholder={String(def.description || '')} onChange={e => set(e.target.value)} />}</label>;
      })}</div> }]} />}
    </> : <div className="studio-quote"><h2>{quote.estimatedCost > 0 && quote.estimatedCost < .01 ? quote.estimatedCost.toFixed(6).replace(/0+$/, '') : quote.estimatedCost.toFixed(2)} <small>预估积分</small></h2><p>{quote.modelName} · {quote.items.length} 项任务</p><p>有效期至 {new Date(quote.expiresAt).toLocaleTimeString()}</p>{quote.items.map((i, n) => <div key={n}><b>{i.title}</b><p>{i.references.join(' / ') || '无图片参考'}</p></div>)}{quote.warnings.map(w => <Alert key={w} message={w} type="info" style={{ marginTop: 8 }} />)}</div>}
  </Modal>;
}
export function downloadText(name: string, text: string, type = 'text/plain') { const url = URL.createObjectURL(new Blob([text], { type })); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
