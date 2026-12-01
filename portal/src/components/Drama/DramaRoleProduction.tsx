import { Button, Collapse, Input, Select } from 'antd';
import type { DramaModel, DramaPlan } from '../../services/drama-api';
import type { DramaRole } from '../../../../src/short-drama/drama.types';
import { characterPrompt } from '../../../../src/short-drama/drama-direction';
import ModelParamField from '../Node/ModelParamField';
import DramaVoiceChoice, { isMiniMaxMaasVoice } from './DramaVoiceChoice';
import DramaVoicePicker from './DramaVoicePicker';

export default function DramaRoleProduction({ plan, role, models, update, turnaround }: {
  plan: DramaPlan; role: DramaRole; models: DramaModel[]; update: (patch: Partial<DramaRole>) => void; turnaround: () => void;
}) {
  const binding = role.voiceBinding, voices = models.filter(m => m.kinds.includes('voice'));
  const model = voices.find(m => m.configId === binding?.configId);
  const setParameter = (name: string, value: unknown) => binding && update({ voiceBinding: { ...binding, parameters: { ...binding.parameters, [name]: value } } });
  return <Collapse className="sd-role-production-options" items={[{ key: 'production', label: '角色提示词、多视图与音色' + (binding ? ' · ' + binding.name : ''), children: <section className="sd-role-production" aria-label="角色生成与音色">
    <Collapse items={[{ key: 'prompt', label: '查看完整角色提示词 · 风格 + 限制 + 描述', children: <Input.TextArea aria-label="完整角色提示词" readOnly value={characterPrompt(plan, role)} rows={8} /> }]} />
    <Button disabled={!role.selected} onClick={turnaround}>从定妆图生成三视图 / 多视图</Button>
    <p className="sd-note">先选用角色定妆图，再以该图生成多视图；原定妆图保留。各集均可查看和复用。</p>
    <label>角色音色模型 · 全剧复用</label>
    <Select aria-label="角色音色模型" allowClear value={binding?.configId} placeholder="选择音色模型" options={voices.map(m => ({ value: m.configId, label: m.name }))} onChange={configId => {
      const selected = voices.find(m => m.configId === configId);
      update({ voiceBinding: selected ? { name: binding?.name || `${role.name}的声音`, configId, parameters: Object.fromEntries(selected.params.filter(p => p.default !== undefined && !p.hide && !['text','prompt'].includes(p.name)).map(p => [p.name,p.default])) } : undefined });
    }} />
    {binding && <><label>音色名称</label><Input aria-label="角色音色名称" value={binding.name} maxLength={60} onChange={e => update({ voiceBinding: { ...binding, name: e.target.value } })} />
      {model?.provider === 'akool-openapi' ? <DramaVoicePicker configId={model.configId} value={String(binding.parameters.voice_id || '')} onChange={voice => setParameter('voice_id',voice)} />
        : model && isMiniMaxMaasVoice(model) ? <DramaVoiceChoice model={model} value={String(binding.parameters.voice_id || '')} onChange={value => setParameter('voice_id',value)} />
        : model?.params.filter(p => !p.hide && ['voice_id','voice','speaker','voice_model_name'].includes(p.name)).map(p => <ModelParamField key={p.name} param={p} parameters={binding.parameters} value={binding.parameters[p.name]} onChange={value => setParameter(p.name,value)} />)}
      {!model && <p role="alert">已绑定的模型当前不可用，请重新选择。</p>}
      <p className="sd-note">分镜选择此角色为“说话角色”后，制作台词配音会自动使用此音色，并在成片中合成。多人对话请拆为不同镜头。</p>
    </>}
  </section> }]} />;
}
