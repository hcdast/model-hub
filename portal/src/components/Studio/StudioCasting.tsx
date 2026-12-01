import { useEffect, useState } from 'react';
import { Alert, Button, Input, InputNumber, Select, Tag } from 'antd';
import { studioApi } from '../../services/studio-api';
import type { StudioCandidate, StudioCommand, StudioModel, StudioProject } from '../../services/studio-api';
import type { StudioNode } from '../../../../src/drama-studio/studio.types';
import { voiceBrief } from '../../../../src/drama-studio/studio-voice';
import StudioMedia from './StudioMedia';
import { studioError } from './StudioCommon';
import StudioVoicePicker from './StudioVoicePicker';
import StudioModelDetails from './StudioModelDetails';

export default function StudioCasting({ node, project, candidates, busy, command, onGenerate }: { node: StudioNode; project: StudioProject; candidates: StudioCandidate[]; busy: boolean; command: (c: StudioCommand[]) => Promise<unknown>; onGenerate: (ids: string[]) => void }) {
  const v = node.voiceProfile;
  const [description, setDescription] = useState(v?.description || voiceBrief(node.description)), [models, setModels] = useState<StudioModel[]>([]), [configId, setConfigId] = useState(v?.configId), [params, setParams] = useState<Record<string, unknown>>(v?.parameters || {}), [error, setError] = useState('');
  const [loadingModels, setLoadingModels] = useState(false);
  const loadModels = () => { setError(''); setLoadingModels(true); void studioApi.models(['tts']).then(setModels).catch(e => setError(studioError(e))).finally(() => setLoadingModels(false)); };
  useEffect(loadModels, []);
  useEffect(() => { setDescription(v?.description || voiceBrief(node.description)); setConfigId(v?.configId); setParams(v?.parameters || {}); }, [node.id, JSON.stringify(v)]);
  const model = models.find(m => m.configId === configId);
  const sample = project.nodes.find(n => n.id === v?.sampleNodeId), audio = candidates.find(c => c.id === sample?.selectedCandidateId);
  const dirty = description !== v?.description || configId !== v?.configId || JSON.stringify(params) !== JSON.stringify(v?.parameters || {});
  const openapi = model?.provider === 'akool-openapi';
  const defs = model?.params.filter(p => !['prompt', 'text'].includes(p.name) && !(p.media as { kind?: string })?.kind) || [];
  return <div className="studio-inspector-form"><Alert type="info" showIcon message="先按角色选声，再批量配音" description="年龄感、语言口音和人物气质决定选角。推荐只是候选，须试听确认；降调不等于老年声线。" />
    {error && <Alert type="error" message={error} action={<Button size="small" loading={loadingModels} onClick={loadModels}>重新加载模型</Button>} />}
    <label>角色声线分析<Input.TextArea rows={4} maxLength={2000} value={description} onChange={e => setDescription(e.target.value)} /><small>此分析用于推荐和审核音色；实际声音由下方音色及模型参数控制，填写“沙哑”等描述不会直接改变系统音色。</small></label>
    <label>配音模型<Select loading={loadingModels} aria-label="角色配音模型" value={configId} options={models.map(m => ({ value: m.configId, label: m.name, disabled: m.available === false }))} onChange={id => { setConfigId(id); setParams({}); }} /></label>
    {!!models.length && <StudioModelDetails model={model} models={models} />}
    {openapi && configId && <StudioVoicePicker key={configId} configId={configId} value={params.voice_id as string | undefined} disabled={busy || model?.available === false} onChange={voice => setParams(p => ({ ...p, voice_id: voice.id, voice_model_name: voice.model }))} />}
    {model && !openapi && <small>此通道使用自身音色参数，与 AKOOL OpenAPI 音色不可互换。使用官方音色库请选择 AKOOL OpenAPI 配音模型。</small>}
    {defs.filter(d => !openapi || !['voice_id', 'voice_model_name'].includes(d.name)).map(d => { const value = params[d.name] ?? d.default; const change = (x: unknown) => setParams(p => ({ ...p, [d.name]: x })); return <label key={d.name}>{String(d.label || d.name)}{Array.isArray(d.enum) ? <Select value={value as string} options={d.enum.map(x => ({ value: x as string, label: String(x) }))} onChange={change} /> : ['integer', 'number'].includes(String(d.type)) ? <InputNumber value={value as number} min={d.min as number} max={d.max as number} onChange={change} /> : <Input value={value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)} onChange={e => change(e.target.value)} />}</label>; })}
    <Button disabled={busy || loadingModels || !model || model.available === false || !description.trim() || !dirty || !!model.params.some(d => d.name === 'voice_id') && !params.voice_id} onClick={() => void command([{ type: 'character.voice', nodeId: node.id, description, configId, parameters: Object.fromEntries(defs.map(d => [d.name, params[d.name] ?? d.default]).filter(([, value]) => value !== undefined)) }])}>保存声音选角</Button>
    {sample && <><label>试音台词<small>{sample.description}</small></label><Button disabled={busy || dirty || !v?.configId} onClick={() => onGenerate([sample.id])}>生成角色试音</Button><small>生成后在“{sample.name}”节点选用候选；可编辑该节点修改试音台词。</small></>}
    {audio && <><StudioMedia candidate={audio} kind="audio" name="角色试音" controls /><Button disabled={busy || dirty || sample?.needsReview || v?.approvedCandidateId === audio.id} onClick={() => void command([{ type: 'character.voice.approve', nodeId: node.id }])}>{v?.approvedCandidateId === audio.id ? '✓ 声音已确认' : '已试听，确认符合角色'}</Button></>}
    <Tag color={v?.approvedCandidateId ? 'green' : 'orange'}>{v?.approvedCandidateId ? '后续对白继承此声音' : '待选角与试听确认'}</Tag>
  </div>;
}
