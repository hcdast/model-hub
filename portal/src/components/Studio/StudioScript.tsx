import { useEffect, useState } from 'react';
import { Alert, Button, Input, Modal, Select } from 'antd';
import { studioApi } from '../../services/studio-api';
import type { StudioCommand, StudioDraft, StudioProject } from '../../services/studio-api';
import { DraftPreview, studioError } from './StudioCommon';
interface Props { project: StudioProject; episodeId: string; busy: boolean; command: (c: StudioCommand[]) => Promise<unknown>; onContinue: () => void; onImported: (p: StudioProject) => void; setError: (e: string) => void }
export default function StudioScript({ project: p, episodeId, busy, command, onContinue, onImported, setError }: Props) {
  const episode = p.episodes.find(e => e.id === episodeId)!, shots = p.shots.filter(s => s.episodeId === episodeId);
  const draftKey = `studio-script:${p.id}:${episodeId}`;
  const [localDraft] = useState(() => { try { return JSON.parse(sessionStorage.getItem(draftKey) || 'null') as { text: string; revision: number } | null; } catch { return null; } });
  const [editing, setEditing] = useState(!!localDraft), [text, setText] = useState(localDraft?.text || ''), [baseRevision, setBaseRevision] = useState(localDraft?.revision ?? episode.script.revision), [draft, setDraft] = useState<StudioDraft>(), [working, setWorking] = useState(false), [modal, context] = Modal.useModal();
  const dirty = editing && text !== episode.script.text;
  useEffect(() => { if (dirty) sessionStorage.setItem(draftKey, JSON.stringify({ text, revision: baseRevision })); else if (!editing) sessionStorage.removeItem(draftKey); }, [dirty, text, editing, baseRevision, draftKey]);
  useEffect(() => { const guard = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } }; window.addEventListener('beforeunload', guard); return () => window.removeEventListener('beforeunload', guard); }, [dirty]);
  async function parse() { setWorking(true); try { setDraft(await studioApi.parseEpisode(p.id, episodeId)); } catch (e) { setError(studioError(e)); } finally { setWorking(false); } }
  async function apply() { if (!draft) return; setWorking(true); try { const project = await studioApi.applyEpisode(p.id, episodeId, p.revision, draft.id); setDraft(undefined); onImported(project); } catch (e) { setError(studioError(e)); } finally { setWorking(false); } }
  return <section className="studio-script-page">{context}<div className="studio-section-heading"><div><h2>剧本原文</h2><p>{episode.title} · v{episode.script.revision} · 已关联 {shots.length} 个镜头</p></div><div><Button onClick={onContinue}>继续制作 →</Button>{!editing && <Button type="primary" onClick={() => { setText(episode.script.text); setBaseRevision(episode.script.revision); setEditing(true); }}>编辑剧本</Button>}</div></div>
    {editing && <Alert type={baseRevision === episode.script.revision ? 'info' : 'warning'} message={baseRevision === episode.script.revision ? '未保存的内容会在当前浏览器会话中保留，切换页面后可继续编辑。' : '工程剧本已有新版本。请先复制你的修改，再取消编辑并核对最新原文。'} />}
    {episode.script.revision !== episode.script.parsedRevision && <Alert type="warning" message="剧本已更新，已有镜头保留并标记待复核；请核对改动或通过 Agent 调整制作内容" />}
    {editing ? <><Input.TextArea aria-label="编辑剧本原文" className="studio-script-editor" value={text} maxLength={300000} onChange={e => setText(e.target.value)} /><div className="studio-script-actions"><Button disabled={busy || baseRevision !== episode.script.revision} type="primary" onClick={() => void command([{ type: 'script.save', episodeId, text, scriptRevision: baseRevision }]).then(result => { if (result) { sessionStorage.removeItem(draftKey); setEditing(false); } })}>保存新版本</Button><Button onClick={() => setEditing(false)}>取消</Button><small>保存后保留已选素材，关联镜头需要复核</small></div></> : <pre className="studio-script-document">{episode.script.text || '这是一个从画布开始的工程。可以直接制作，也可以点击“编辑剧本”补充原文。'}</pre>}
    <div className="studio-script-actions"><Button loading={working} disabled={busy || !episode.script.text.trim() || editing || shots.length > 0} onClick={() => void parse()}>解析为制作清单</Button><Select aria-label="查看剧本版本" placeholder="查看历史版本" value={undefined} disabled={!episode.script.versions.length} options={episode.script.versions.map(v => ({ value: v.revision, label: `v${v.revision} · ${new Date(v.savedAt).toLocaleString()}` }))} onChange={revision => { const v = episode.script.versions.find(v => v.revision === revision)!; modal.info({ title: `剧本原文 v${revision}`, width: 800, content: <pre className="studio-history-text">{v.text || '空白原文'}</pre> }); }} /></div>
    {draft && <DraftPreview draft={draft} busy={working} onCancel={() => setDraft(undefined)} onConfirm={() => void apply()} />}
  </section>;
}
