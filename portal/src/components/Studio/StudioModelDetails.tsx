import { Alert, Collapse, Tag } from 'antd';
import type { StudioModel } from '../../services/studio-api';

const dimensions: [string, string][] = [['duration', '时长'], ['resolution', '分辨率'], ['aspect_ratio', '画幅'], ['image', '图片输入'], ['images', '多图输入'], ['audio_url', '音频输入'], ['voice_id', '音色']];
function support(model: StudioModel) {
  return dimensions.flatMap(([key, label]) => {
    const parameter = model.params.find(p => p.name === key);
    if (!parameter) return [];
    const choices = Array.isArray(parameter.enum) ? parameter.enum.map(String).join(' / ') : '';
    return [`${label}${choices ? '：' + choices : ''}`];
  });
}
export default function StudioModelDetails({ model, models }: { model?: StudioModel; models: StudioModel[] }) {
  const profile = model?.capability;
  return <div style={{ marginBottom: 16 }}>
    {model && <><b>{model.name}</b><p>{support(model).map(label => <Tag key={label}>{label}</Tag>)}</p>
      {profile ? <><p>{profile.description}</p><small>来源：<a href={profile.sourceUrl} target="_blank" rel="noreferrer">MaaS 官方模型文档</a> · 同步于 {new Date(profile.syncedAt).toLocaleDateString()}</small></> : <small>暂无匹配的 MaaS 文档快照，以当前通道参数为准。</small>}
    </>}
    <Collapse style={{ marginTop: 12 }} items={[{ key: 'compare', label: '比较模型能力与文档', children: <>
      <Alert type="info" message="文档说明不代表实测排名。实际可用能力取决于当前通道开放参数，费用请按当前任务预估。" />
      {models.map(m => <section key={m.configId} style={{ marginTop: 16, paddingBottom: 12, borderBottom: '1px solid #333' }}><b>{m.name}</b> <Tag>{m.available === false ? m.unavailableReason : '当前通道可用'}</Tag><p>{support(m).join('；') || '请查看模型参数'}</p>{m.capability && <><p>{m.capability.description}</p><a href={m.capability.sourceUrl} target="_blank" rel="noreferrer">查看官方详情与限制</a><details><summary>文档参数范围（与当前通道配置可能不同）</summary>{m.capability.parameters.map(p => <p key={p.key}><b>{p.label}</b> · {p.key}{p.required ? ' · 必填' : ''}{p.options?.length ? ' · ' + p.options.join(' / ') : ''}{p.min !== undefined ? ` · 最小 ${p.min}` : ''}{p.max !== undefined ? ` · 最大 ${p.max}` : ''}{p.max_files !== undefined ? ` · 最多 ${p.max_files} 个文件` : ''}<br />{p.description}</p>)}</details></>}</section>)}
    </> }]} />
  </div>;
}
