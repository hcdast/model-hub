import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Collapse, Input, InputNumber, Select, Spin, Switch } from 'antd';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../store/auth-store';
import { studioApi } from '../../services/studio-api';
import type { StudioDraft, StudioQuote, StudioSettings, StudioSummary } from '../../services/studio-api';
import { DEFAULT_STUDIO_SETTINGS } from '../../../../src/drama-studio/studio.types';
import { scriptSourceFormat } from '../../../../src/drama-studio/studio-script-format';
import { DraftPreview, QuoteDialog, studioError, StudioTheme } from './StudioCommon';
import '../../pages/Creation.css';

const SAMPLE = '第1集 午夜前的选择\n1-1 旧钟表铺 内 夜 雨\n人物：林晚、陌生人\n道具：旧怀表、信\n林晚（日常外套）打开信，拿起旧怀表。\n林晚：“午夜前，我只能救下一个人。”\n陌生人（雨衣）站在店门口，手里握着同款旧怀表。\n陌生人：“你终于收到它了。”\n林晚：“这一次，我要改变答案。”\n音效：雨声、钟表滴答。';
export function StudioLibrary() {
  const [items, setItems] = useState<StudioSummary[]>([]), [error, setError] = useState(''), [busy, setBusy] = useState(true);
  const authenticated = useAuthStore(s => s.isAuthenticated);
  useEffect(() => { let active = true; if (!authenticated) { setBusy(false); return; } studioApi.list().then(data => active && setItems(data)).catch(e => active && setError(studioError(e))).finally(() => active && setBusy(false)); return () => { active = false; }; }, [authenticated]);
  if (busy) return <Spin />;
  return <div className="studio-library">{error && <Alert message={error} type="error" />}{!items.length && <p className="studio-muted">{authenticated ? '还没有短剧工程，从一个剧本或想法开始。' : '登录后可查看和继续你的短剧工程。'}</p>}{items.map(p => <Link className="studio-project-card" key={p.id} to={`/short-dramas/${p.id}`}><div className="studio-project-poster">{p.title.slice(0, 1)}</div><div><h3>{p.title}</h3><p>{p.episodeCount} 集 · {p.shotCount} 个镜头</p><small>更新于 {new Date(p.updatedAt).toLocaleString()}</small></div><span>继续制作 ↗</span></Link>)}</div>;
}
export default function StudioHome() {
  const navigate = useNavigate(), authenticated = useAuthStore(s => s.isAuthenticated);
  const userId = useAuthStore(s => s.user?.id), jobKey = `studio-home-job:${userId || 'visitor'}`;
  const [mode, setMode] = useState<'import' | 'idea' | 'canvas'>('import'), [script, setScript] = useState(''), [idea, setIdea] = useState(''), [config, setConfig] = useState<StudioSettings>({ ...DEFAULT_STUDIO_SETTINGS });
  const [title, setTitle] = useState(''), [draft, setDraft] = useState<StudioDraft>(), [busy, setBusy] = useState(false), [error, setError] = useState(''), [quoteOpen, setQuoteOpen] = useState(false), [pendingQuote, setPendingQuote] = useState<StudioQuote>();
  const [smartParseOverride, setSmartParse] = useState<boolean>(), [quotePurpose, setQuotePurpose] = useState<'idea' | 'analysis'>('idea');
  const prose = useMemo(() => !!script.trim() && scriptSourceFormat(script) === 'prose', [script]);
  const smartParse = smartParseOverride ?? prose;
  const file = useRef<HTMLInputElement>(null);
  const source = mode === 'idea' ? idea : script;
  function requireAuth() { if (authenticated) return true; sessionStorage.setItem('studio-home-draft', JSON.stringify({ script, idea, config, title, mode })); navigate('/login', { state: { from: '/create' } }); return false; }
  useEffect(() => { const saved = sessionStorage.getItem('studio-home-draft'); if (saved) { try { const data = JSON.parse(saved); setScript(data.script || ''); setIdea(data.idea || ''); setConfig(data.config || DEFAULT_STUDIO_SETTINGS); setTitle(data.title || ''); setMode(data.mode || 'import'); } catch { /* Invalid local draft may be discarded. */ } sessionStorage.removeItem('studio-home-draft'); } }, []);
  useEffect(() => { if (!userId) return; try { const value = sessionStorage.getItem(jobKey); if (value) setPendingQuote(JSON.parse(value)); } catch { sessionStorage.removeItem(jobKey); } }, [userId, jobKey]);
  useEffect(() => { if (!script && !idea && !title) return; const timer = setTimeout(() => sessionStorage.setItem('studio-home-draft', JSON.stringify({ script, idea, config, title, mode })), 200); return () => clearTimeout(timer); }, [script, idea, config, title, mode]);
  useEffect(() => {
    if (!pendingQuote) return; let active = true, timer: ReturnType<typeof setTimeout>;
    const poll = async () => { try { const result = await studioApi.quoteResult(pendingQuote.id); if (!active) return; const c = result.candidates[0]; if (result.draft) { setDraft(result.draft); setPendingQuote(undefined); sessionStorage.removeItem(jobKey); } else if (c?.status === 'succeeded') { setScript(c.text || ''); setMode('import'); setPendingQuote(undefined); sessionStorage.removeItem(jobKey); }
      else if (c && ['failed', 'cancelled'].includes(c.status)) { setError(c.error || '剧本创作已取消'); setPendingQuote(undefined); sessionStorage.removeItem(jobKey); } else timer = setTimeout(() => void poll(), 3000);
    } catch (e) { if (active) { setError(studioError(e)); setPendingQuote(undefined); } } }; void poll(); return () => { active = false; clearTimeout(timer); };
  }, [pendingQuote]);
  async function parseFree() {
    setBusy(true); setError('');
    try { setDraft(await studioApi.draft(script, config, title)); } catch (e) { setError(studioError(e)); } finally { setBusy(false); }
  }
  async function start() {
    if (!requireAuth()) return; setError('');
    if (mode === 'idea' || mode === 'import' && smartParse) { setQuotePurpose(mode === 'idea' ? 'idea' : 'analysis'); setQuoteOpen(true); return; }
    if (mode === 'import') { await parseFree(); return; }
    setBusy(true); try { const p = await studioApi.create(title || '未命名短剧', config); navigate(`/short-dramas/${p.id}?view=canvas`); } catch (e) { setError(studioError(e)); } finally { setBusy(false); }
  }
  return <StudioTheme><main className="creation-page studio-home">
    <header className="creation-heading studio-home-heading"><div><h1>和短剧 Agent 一起开始创作</h1><p>带来一个故事，或从一句想法开始</p></div><Link to="/works"><Button>我的作品</Button></Link></header>
    {error && <Alert showIcon type="error" message={error} closable onClose={() => setError('')} />}
    <section className="studio-entry"><nav>{([['import', '导入剧本'], ['idea', '灵感创作'], ['canvas', '直接画布']] as const).map(([id, label]) => <button key={id} className={mode === id ? 'active' : ''} onClick={() => setMode(id)}>{label}</button>)}</nav>
      {mode === 'canvas' ? <div className="studio-canvas-entry"><h2>从自由画布开始</h2><p>创建角色、场景和素材，自由探索后再编排镜头。剧本可以稍后补充。</p><Input aria-label="工程名称" placeholder="给短剧取个名字（可选）" value={title} maxLength={120} onChange={e => setTitle(e.target.value)} /></div> : <div className="studio-input-row"><button className="studio-upload-tile" onClick={() => file.current?.click()}><span>＋</span><b>上传{mode === 'idea' ? '故事参考' : '剧本文件'}</b><small>UTF-8 TXT / Markdown · 最大 300000 字符</small></button><div className="studio-home-editor"><Input.TextArea aria-label={mode === 'idea' ? '创作想法' : '剧本原文'} value={source} maxLength={mode === 'idea' ? 12000 : 300000} onChange={e => mode === 'idea' ? setIdea(e.target.value) : setScript(e.target.value)} placeholder={mode === 'idea' ? '例如：旧钟表铺里，一封来自未来的信，让女主必须在午夜前作出选择……' : '粘贴已有剧本，也可以在左侧上传\n\n第1集…\n1-1 场景 内/外 日/夜\n人物动作与对白…'} /><small>{source.length.toLocaleString()} / {mode === 'idea' ? '12,000' : '300,000'}</small></div></div>}
      <input ref={file} type="file" hidden accept=".txt,.md,.markdown,text/plain,text/markdown" onChange={e => { const f = e.target.files?.[0]; if (!f) return; if (f.size > 2 * 1024 * 1024) { setError('文本文件过大，请拆分后上传'); return; } void f.text().then(value => { if (value.includes('\u0000') || value.includes('\ufffd') || value.length > 300000) throw new Error('请使用 300000 字符以内的 UTF-8 文本'); if (mode === 'idea') { setScript(value); setMode('import'); } else setScript(value); setError(''); }).catch(e => setError(studioError(e))); e.target.value = ''; }} />
      <div className="studio-entry-bottom"><span>{!authenticated && <small style={{ display: 'block' }}>制作和调用模型需要登录，登录时会保留已输入的剧本。</small>}{config.genre} · {config.style} · {config.ratio} · 目标 {config.episodeCount} 集{mode === 'import' && <label style={{ display: 'block', marginTop: 8 }}><Switch size="small" checked={smartParse} onChange={setSmartParse} /> AI 精细拆解 <small>{prose ? '识别为小说或散文，建议用 AI 提取人物、场景和分镜；先确认模型与积分' : '开启后先确认模型与积分；关闭则按格式免费提取'}</small></label>}</span><Button type="primary" disabled={!!pendingQuote || mode !== 'canvas' && !source.trim()} loading={busy} onClick={() => void start()}>{mode === 'import' ? '解析剧本 →' : mode === 'idea' ? '创作剧本草稿 →' : '进入空白画布 →'}</Button></div>
      <Collapse ghost items={[{ key: 'settings', label: '创作设置', children: <div className="studio-settings"><label>题材<Input value={config.genre} maxLength={80} onChange={e => setConfig(c => ({ ...c, genre: e.target.value }))} /></label><label>视觉风格<Input value={config.style} maxLength={2000} onChange={e => setConfig(c => ({ ...c, style: e.target.value }))} /></label><label>画幅<Select value={config.ratio} options={['9:16', '16:9', '1:1'].map(value => ({ value }))} onChange={ratio => setConfig(c => ({ ...c, ratio }))} /></label><label>目标集数<InputNumber min={1} max={100} value={config.episodeCount} onChange={n => setConfig(c => ({ ...c, episodeCount: n || 1 }))} /></label></div> }]} />
    </section>
    <div className="studio-home-shortcuts"><Button shape="round" onClick={() => { setMode('import'); setScript(SAMPLE); }}>载入示例剧本</Button><Button shape="round" onClick={() => setMode(mode === 'idea' ? 'import' : 'idea')}>{mode === 'idea' ? '已有剧本？直接导入' : '没有剧本？从想法开始'}</Button></div>
    {pendingQuote && <Alert type="info" showIcon message="文本模型正在处理，完成后会展示可编辑剧本或制作清单。" />}
    <section className="studio-continue"><div className="studio-section-heading"><h2>继续制作</h2><Link to="/works">全部工程 →</Link></div><StudioLibrary /></section>
    <footer className="studio-home-footer"><Link to="/discover?type=short-drama">浏览短剧模板</Link><Link to="/workflows/new">专业工作流</Link><span>解析后先核对清单，再开始素材制作</span></footer>
    {draft && <DraftPreview draft={draft} busy={busy} onCancel={() => setDraft(undefined)} onAnalyze={() => { setDraft(undefined); setSmartParse(true); setQuotePurpose('analysis'); setQuoteOpen(true); }} onConfirm={() => { setBusy(true); void studioApi.fromDraft(draft.id).then(p => navigate(`/short-dramas/${p.id}?handoff=1&stage=assets`)).catch(e => setError(studioError(e))).finally(() => setBusy(false)); }} />}
    {quoteOpen && <QuoteDialog title={`${quotePurpose === 'analysis' ? 'AI 精细拆解' : '创作剧本'} · 预估消耗`} types={['textGenerate']} create={(configId, parameters) => studioApi.textQuote({ mode: quotePurpose, configId, parameters, request: quotePurpose === 'analysis' ? script : idea, settings: config })} onSubmitted={q => { sessionStorage.setItem(jobKey, JSON.stringify(q)); setPendingQuote(q); setQuoteOpen(false); }} onFallback={quotePurpose === 'analysis' ? () => { setQuoteOpen(false); setSmartParse(false); void parseFree(); } : undefined} onCancel={() => setQuoteOpen(false)} />}
  </main></StudioTheme>;
}
