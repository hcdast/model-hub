import { useEffect, useState } from 'react';
import { Alert, Button, Input, Tag } from 'antd';
import type { StudioAgentPlan, StudioProject, StudioQuote } from '../../services/studio-api';
import { studioApi } from '../../services/studio-api';
import { QuoteDialog, studioError } from './StudioCommon';
import { nodeLabel, shotLabel } from './studio-labels';

interface Props { project: StudioProject; episodeId: string; selected: string[]; context: string; disabled: boolean; onLocate: (ids: string[]) => void; onApplied: (project: StudioProject, generateIds: string[]) => void; onRefresh: () => Promise<unknown> }
function describe(p: StudioProject, c: StudioAgentPlan['commands'][number]): string {
  if (c.type === 'shot.update') { const s = p.shots.find(s => s.id === c.shotId); return `${shotLabel(p, c.shotId) || '镜头'}：${c.dialogue !== undefined ? `对白“${s?.dialogue || '空'}” → “${c.dialogue}”` : c.duration ? `时长 ${s?.duration} → ${c.duration} 秒` : `画面调整为“${c.description}”`}`; }
  if (c.type === 'node.update') { const n = p.nodes.find(n => n.id === c.nodeId); return `${n?.name}：${c.name !== undefined ? `名称改为“${c.name}”` : ''}${c.description !== undefined ? `设定改为“${c.description}”` : ''}`; }
  if (c.type === 'node.references') return `${p.nodes.find(n => n.id === c.nodeId)?.name}：引用调整为 ${c.refs.map(r => p.nodes.find(n => n.id === r.nodeId)?.name).join('、') || '无引用'}`;
  if (c.type === 'script.save') return `${p.episodes.find(e => e.id === c.episodeId)?.title}：更新剧本原文，已有制作内容将标记待复核`;
  if (c.type === 'shot.order') return '调整本集镜头播放顺序';
  if (c.type === 'delivery.update') return `本集混音：${c.voiceVolume !== undefined ? `旁白 ${c.voiceVolume}% ` : ''}${c.originalVolume !== undefined ? `原声 ${c.originalVolume}% ` : ''}${c.musicVolume !== undefined ? `配乐 ${c.musicVolume}% ` : ''}${c.musicNodeId !== undefined ? `背景音乐 ${p.nodes.find(n => n.id === c.musicNodeId)?.name || '无'}` : ''}`;
  if (c.type === 'review.accept') return '将指定内容标记为已复核'; return c.type;
}
export default function StudioAgent({ project: p, episodeId, selected, context, disabled, onLocate, onApplied, onRefresh }: Props) {
  const [collapsed, setCollapsed] = useState(() => window.matchMedia('(max-width: 768px)').matches), [request, setRequest] = useState(''), [plan, setPlan] = useState<StudioAgentPlan>(), [error, setError] = useState(''), [busy, setBusy] = useState(false), [modelOpen, setModelOpen] = useState(false), [job, setJob] = useState<StudioQuote>();
  const [planContext, setPlanContext] = useState(p);
  const [frozen, setFrozen] = useState<{ projectId: string; episodeId: string; selected: string[]; request: string; settings: StudioProject['settings']; planningId?: string }>();
  const jobKey = `studio-agent-job:${p.id}`;
  useEffect(() => { try { const saved = sessionStorage.getItem(jobKey); if (saved) setJob(JSON.parse(saved)); } catch { sessionStorage.removeItem(jobKey); } }, [jobKey]);
  useEffect(() => { if (!job) return; let active = true, timer: ReturnType<typeof setTimeout>;
    const poll = async () => { try { const result = await studioApi.quoteResult(job.id); if (!active) return; if (result.plan) { setPlan(result.plan); setJob(undefined); sessionStorage.removeItem(jobKey); } else if (result.candidates.some(c => ['failed', 'cancelled'].includes(c.status))) { setError(result.candidates.find(c => c.error)?.error || '规划任务未完成'); setJob(undefined); sessionStorage.removeItem(jobKey); } else timer = setTimeout(() => void poll(), 3000); }
      catch (e) { if (active) { setError(studioError(e)); setJob(undefined); } } }; void poll(); return () => { active = false; clearTimeout(timer); };
  }, [job]);
  async function preview() { setBusy(true); setError(''); setPlan(undefined); setPlanContext(p); const scope = { projectId: p.id, episodeId, selected: [...selected], request, settings: p.settings }; setFrozen(scope);
    try { const result = await studioApi.agent(p.id, episodeId, selected, request); if (result.plan) { setPlan(result.plan); onLocate(result.plan.targets.map(t => t.id)); } else { setFrozen({ ...scope, planningId: result.planningId }); setModelOpen(true); } }
    catch (e) { setError(studioError(e)); } finally { setBusy(false); }
  }
  async function apply() { if (!plan) return; setBusy(true); setError(''); try { const result = await studioApi.applyAgent(p.id, plan.id); setPlan({ ...plan, status: 'applied' }); onApplied(result.project, result.generateNodeIds); await onRefresh(); } catch (e) { setError(studioError(e)); } finally { setBusy(false); } }
  return <section className={`studio-agent ${collapsed ? 'collapsed' : ''}`} aria-label="项目 Agent">
    <div className="studio-agent-heading"><b><span>✦</span> 项目 Agent</b><Tag>全阶段互通</Tag><small>{context}</small><Button type="text" size="small" onClick={() => setCollapsed(v => !v)}>{collapsed ? '展开' : '收起'}</Button></div>
    {!collapsed && <>{error && <Alert message={error} type="error" closable onClose={() => setError('')} />}
      {job && <Alert type="info" showIcon message="Agent 正在读取工程并制定计划，完成后会展示变更供你检查" />}
      {plan && <div className="studio-agent-plan"><div><b>{plan.summary}</b><Tag color={plan.status === 'applied' ? 'green' : 'purple'}>{plan.status === 'applied' ? '已应用' : '待应用预览'}</Tag></div><p>已固定目标：{plan.targets.map(t => p.nodes.some(n => n.id === t.id) ? nodeLabel(planContext, t.id) : t.label).join('、')}</p><ul>{plan.commands.map((c, i) => <li key={i}>{describe(planContext, c)}{c.type === 'script.save' && <details><summary>查看新剧本</summary><pre>{c.text}</pre></details>}</li>)}{plan.generateNodeIds.length > 0 && <li>准备为 {plan.generateNodeIds.length} 个节点生成新候选；应用后另行确认模型与消耗。</li>}</ul><div><Button size="small" onClick={() => onLocate(plan.targets.map(t => t.id))}>定位目标</Button>{plan.status === 'preview' && <Button size="small" type="primary" disabled={disabled} loading={busy} onClick={() => void apply()}>应用以上修改</Button>}<Button size="small" onClick={() => setPlan(undefined)}>关闭预览</Button></div></div>}
      <div className="studio-agent-input"><div><div className="studio-agent-scope">操作范围：{selected.length ? selected.map(id => nodeLabel(p, id)).filter(Boolean).join('、') : '当前剧集；可在指令中明确指定位置'}<small>发送时固定目标</small></div><Input.TextArea aria-label="Agent 调整要求" autoSize={{ minRows: 2, maxRows: 5 }} maxLength={12000} value={request} onChange={e => setRequest(e.target.value)} placeholder={'例如：第1集镜头2台词改为：“你终于来了。”\n也可以选中角色后输入：把外套改成红色，保留面容。'} onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && request.trim() && !busy && !job) { e.preventDefault(); void preview(); } }} /></div><Button type="primary" disabled={disabled || !request.trim() || !!job} loading={busy} onClick={() => void preview()}>定位并预览</Button></div>
      <div className="studio-agent-shortcuts"><Button size="small" onClick={() => setRequest('第1集镜头2台词改为：你终于来了。')}>改台词</Button><Button size="small" onClick={() => setRequest('重拍选中视频')}>局部重拍</Button><Button size="small" onClick={() => setRequest('将选中角色的外套改成红色，保持面容和其他设定不变')}>调整造型</Button><Button size="small" onClick={() => setRequest('选中镜头时长改为5秒')}>调整时长</Button><small>Ctrl + Enter 发送 · 修改先预览，生成先确认消耗</small></div>
    </>}
    {modelOpen && frozen && <QuoteDialog title="Agent 规划 · 预估消耗" types={['textGenerate']} create={(configId, parameters) => studioApi.textQuote({ mode: 'agent', configId, parameters, ...frozen })} onCancel={() => setModelOpen(false)} onSubmitted={q => { sessionStorage.setItem(jobKey, JSON.stringify(q)); setJob(q); setModelOpen(false); }} />}
  </section>;
}
