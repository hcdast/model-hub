import { useEffect, useState } from 'react';
import { Alert, Button, Input, Select, Spin, Tag } from 'antd';
import { studioApi } from '../../services/studio-api';
import type { StudioVoice } from '../../services/studio-api';
import { studioError } from './StudioCommon';

export default function StudioVoicePicker({ configId, value, onChange, disabled = false }: { configId: string; value?: string; onChange: (voice: StudioVoice) => void; disabled?: boolean }) {
  const [filters, setFilters] = useState({ name: '', gender: '', age: '' }), [query, setQuery] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1), [reload, setReload] = useState(0), [voices, setVoices] = useState<StudioVoice[]>([]), [hasMore, setHasMore] = useState(false), [loading, setLoading] = useState(false), [error, setError] = useState('');
  const [selected, setSelected] = useState<StudioVoice>();
  useEffect(() => { setSelected(undefined); setPage(1); setQuery({}); setFilters({ name: '', gender: '', age: '' }); }, [configId]);
  useEffect(() => {
    let active = true; setLoading(true); setError(''); setVoices([]); setHasMore(false);
    studioApi.voices(configId, page, query).then(data => { if (active) { setVoices(data.items); setHasMore(data.hasMore); } }).catch(e => active && setError(studioError(e))).finally(() => active && setLoading(false));
    return () => { active = false; };
  }, [configId, page, query, reload]);
  const current = voices.find(v => v.id === value) || (selected?.id === value ? selected : undefined);
  return <section aria-label="官方角色音色库" className="studio-inspector-form">
    <b>AKOOL 官方音色库</b><small>从 OpenAPI 实时读取，与当前配音通道匹配。官方样音用于选角；本剧台词仍需生成试音并确认。</small>
    <Input aria-label="搜索官方音色" placeholder="按音色名称搜索" value={filters.name} onChange={e => setFilters(f => ({ ...f, name: e.target.value }))} onPressEnter={() => { setPage(1); setQuery(Object.fromEntries(Object.entries(filters).filter(([, v]) => v))); }} />
    <Select aria-label="音色性别" value={filters.gender} options={[{ value: '', label: '全部性别' }, { value: 'Male', label: '男声' }, { value: 'Female', label: '女声' }]} onChange={gender => setFilters(f => ({ ...f, gender }))} />
    <Select aria-label="音色年龄" value={filters.age} options={[{ value: '', label: '全部年龄' }, { value: 'Young', label: '青年' }, { value: 'Middle', label: '中年' }, { value: 'Elderly', label: '长者' }]} onChange={age => setFilters(f => ({ ...f, age }))} />
    <Button disabled={loading} onClick={() => { setPage(1); setQuery(Object.fromEntries(Object.entries(filters).filter(([, v]) => v))); }}>筛选音色</Button>
    {error && <Alert type="error" message={error} action={<Button size="small" onClick={() => setReload(n => n + 1)}>重试</Button>} />}
    {loading ? <Spin /> : <>
      <Select aria-label="官方角色音色" value={value} disabled={disabled || !!error || !voices.length} placeholder="选择音色，先听官方样音" options={[...(value && !voices.some(v => v.id === value) ? [{ value, label: current?.name || '已保存的音色（未在当前页）' }] : []), ...voices.map(v => ({ value: v.id, label: `${v.name} · ${v.language || v.locale || '语言未标注'}` }))]} onChange={id => { const voice = voices.find(v => v.id === id); if (voice) { setSelected(voice); onChange(voice); } }} />
      {!error && !voices.length && <Alert type="info" message="当前页没有兼容音色，可调整筛选或继续翻页" />}
      {current && <div><p>{current.name} · {current.language || current.locale} · {current.model}</p><div>{[current.gender, ...current.age, ...current.style, ...current.scenario].filter(Boolean).map((tag, i) => <Tag key={i}>{tag}</Tag>)}</div>{current.preview ? <audio aria-label="官方音色样音" key={current.preview} src={current.preview} controls preload="none" /> : <small>此音色暂无官方样音，请生成角色试音后确认。</small>}</div>}
    </>}
    <div><Button size="small" disabled={loading || page === 1} onClick={() => setPage(n => n - 1)}>上一页</Button> 第 {page} 页 <Button size="small" disabled={loading || !hasMore} onClick={() => setPage(n => n + 1)}>下一页</Button><Button size="small" disabled={loading} onClick={() => setReload(n => n + 1)}>刷新音色</Button></div>
  </section>;
}
