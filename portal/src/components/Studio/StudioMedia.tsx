import { useEffect, useRef, useState } from 'react';
import { studioApi } from '../../services/studio-api';
import type { StudioCandidate } from '../../services/studio-api';
import { studioError } from './StudioCommon';
/** Public media loads directly; blocked media is read through the owned, authenticated endpoint. */
export default function StudioMedia({ candidate, kind, name, controls = false, onEnded }: { candidate: StudioCandidate; kind: 'image' | 'video' | 'audio'; name: string; controls?: boolean; onEnded?: () => void }) {
  const [url, setUrl] = useState(candidate.url), [error, setError] = useState(false), [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false), [saveError, setSaveError] = useState(''), [saved, setSaved] = useState(false);
  const local = useRef<string>(), active = useRef(true), fallback = useRef(false), reading = useRef(false);
  useEffect(() => { active.current = true; fallback.current = false; setUrl(candidate.url); setError(false); setSaved(false); setSaveError(''); return () => { active.current = false; if (local.current) URL.revokeObjectURL(local.current); }; }, [candidate.id, candidate.url]);
  async function read() { if (reading.current) return; reading.current = true; setLoading(true); setError(false); fallback.current = true;
    try { const blob = await studioApi.media(candidate.projectId, candidate.id); if (active.current) { if (local.current) URL.revokeObjectURL(local.current); local.current = URL.createObjectURL(blob); setUrl(local.current); } }
    catch { if (active.current) setError(true); } finally { reading.current = false; if (active.current) setLoading(false); }
  }
  function failed() { if (!fallback.current) void read(); else setError(true); }
  async function save() { setSaving(true); setSaveError(''); try { const view = await studioApi.archive(candidate.projectId, candidate.id); const next = view.candidates.find(c => c.id === candidate.id); if (active.current) { setSaved(true); if (next?.url) { setUrl(next.url); setError(false); fallback.current = false; } } } catch(e) { if (active.current) setSaveError(studioError(e)); } finally { if (active.current) setSaving(false); } }
  const media = error || loading ? <div className="studio-media-error">{loading ? '读取素材中…' : <><span>素材暂时无法读取，生成记录已保留</span><button onClick={e => { e.stopPropagation(); void read(); }}>重试读取</button></>}</div> : kind === 'image' ? <img src={url} alt={name} loading="lazy" draggable={false} onError={failed} /> : kind === 'video' ? <video src={url} controls={controls} muted={!controls} preload="metadata" onError={failed} onEnded={onEnded} /> : <audio src={url} controls onError={failed} onEnded={onEnded} />;
  return <>{media}{controls && candidate.storageStatus && <div className="studio-media-storage" role="status">{saved || candidate.storageStatus === 'ready' ? '已保存到平台' : candidate.storageStatus === 'pending' ? '模型已生成 · 平台保存中' : <><span>模型已生成 · 平台保存失败</span><p>{saveError || candidate.storageError}</p><button disabled={saving} onClick={e => { e.stopPropagation(); void save(); }}>{saving ? '保存中…' : '重试保存素材'}</button></>}</div>}</>;
}
