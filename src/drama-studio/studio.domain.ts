import { randomUUID, createHash } from 'crypto';
import { DEFAULT_STUDIO_SETTINGS, StudioCommand, StudioNode, StudioNodeType, StudioParse, StudioProject, StudioReference, StudioSettings, StudioShot } from './studio.types';
import { frameFingerprint, performanceFingerprint } from './studio-quality';
import { voiceBrief, voiceCharacter } from './studio-voice';
import { defaultDirection } from './studio-prompts';
export { performanceFingerprint, speechMode } from './studio-quality';

export class StudioDomainError extends Error {}
export function ensure(value: unknown, message: string): asserts value { if (!value) throw new StudioDomainError(message); }
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = (v: unknown, max = 12000) => { ensure(typeof v === 'string' && v.length <= max, `文字不能为空或超过 ${max} 字符`); return v.trim(); };
const nodeTypes: StudioNodeType[] = ['character', 'scene', 'prop', 'image', 'video', 'voice', 'audio', 'text'];
export function settings(input: Partial<StudioSettings> = {}): StudioSettings {
  ensure(input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).every(k => ['genre', 'style', 'ratio', 'episodeCount'].includes(k)), '创作设置包含不支持的字段');
  const result = { ...DEFAULT_STUDIO_SETTINGS, ...input };
  result.genre = text(result.genre, 80); result.style = text(result.style, 2000);
  ensure(['9:16', '16:9', '1:1'].includes(result.ratio), '不支持的画幅');
  ensure(Number.isInteger(result.episodeCount) && result.episodeCount >= 1 && result.episodeCount <= 100, '集数应为 1–100'); return result;
}
export function newProject(title: string, config: Partial<StudioSettings> = {}, id = randomUUID()): StudioProject {
  const now = new Date().toISOString();
  return { id, revision: 0, title: text(title || '未命名短剧', 120), settings: settings(config), episodes: [newEpisode('第 1 集')], nodes: [], shots: [], layout: {}, hidden: [], createdAt: now, updatedAt: now };
}
function newEpisode(title: string) { return { id: randomUUID(), title: text(title, 120), mix: { voiceVolume: 100, originalVolume: 100, musicVolume: 20 }, script: { text: '', revision: 0, parsedRevision: 0, versions: [] as { revision: number; text: string; savedAt: string }[] } }; }
export function nodeOf(p: StudioProject, id: string) { const n = p.nodes.find(n => n.id === id); ensure(n, '目标节点不存在'); return n; }
export function episodeOf(p: StudioProject, id: string) { const e = p.episodes.find(e => e.id === id); ensure(e, '剧集不存在'); return e; }
export function shotOf(p: StudioProject, id: string) { const s = p.shots.find(s => s.id === id); ensure(s, '镜头不存在'); return s; }
export function addNode(p: StudioProject, type: StudioNodeType, name: string, description: string, episodeId?: string): StudioNode {
  ensure(nodeTypes.includes(type), '节点类型不正确'); if (episodeId) episodeOf(p, episodeId);
  ensure(p.nodes.length < 1500, '工程最多支持 1500 个节点');
  const n: StudioNode = { id: randomUUID(), type, name: text(name, 120) || '未命名', description: text(description), refs: [], version: 1, needsReview: false,
    ...(!['character', 'scene', 'prop'].includes(type) && episodeId ? { episodeId } : {}) };
  p.nodes.push(n); p.layout[n.id] = { x: (p.nodes.length - 1) % 4 * 300, y: Math.floor((p.nodes.length - 1) / 4) * 330 }; return n;
}
export function addShot(p: StudioProject, episodeId: string, title: string, mediaNodeId?: string): StudioShot {
  const episode = episodeOf(p, episodeId); ensure(p.shots.length < 500, '工程最多支持 500 个镜头');
  let media: StudioNode | undefined;
  if (mediaNodeId) { media = nodeOf(p, mediaNodeId); ensure(['image', 'video'].includes(media.type) && !media.shotId && media.episodeId === episodeId, '请选择本集尚未绑定镜头的画面或视频'); }
  const id = randomUUID();
  const image = media?.type === 'image' ? media : addNode(p, 'image', `${title} · 画面`, media?.description || '', episodeId);
  const video = media?.type === 'video' ? media : addNode(p, 'video', `${title} · 视频`, media?.description || '', episodeId);
  const voice = addNode(p, 'voice', `${title} · 配音`, '', episodeId);
  image.shotId = video.shotId = voice.shotId = id;
  video.refs = [{ nodeId: image.id, purpose: 'first-frame' }];
  const shot: StudioShot = { id, episodeId, title: text(title, 120), description: media?.description || '', dialogue: '', speaker: '', duration: 5,
    order: p.shots.filter(s => s.episodeId === episodeId).length, scriptRevision: episode.script.revision, needsReview: false,
    imageNodeId: image.id, videoNodeId: video.id, voiceNodeId: voice.id };
  p.shots.push(shot); return shot;
}
export function markDependents(p: StudioProject, ids: string[]) {
  const changed = new Set(ids); let more = true;
  for (const n of p.nodes.filter(n => n.type === 'voice')) { const actor = voiceCharacter(p, n); if (actor && changed.has(actor.id)) { changed.add(n.id); n.version++; n.needsReview = true; } }
  while (more) { more = false; for (const n of p.nodes) if (!changed.has(n.id) && n.refs.some(r => changed.has(r.nodeId))) { changed.add(n.id); n.needsReview = true; more = true; } }
  for (const s of p.shots) if ([s.imageNodeId, s.videoNodeId, s.voiceNodeId].some(id => changed.has(id))) s.needsReview = true;
}
function validateRefs(p: StudioProject, n: StudioNode, refs: StudioReference[]) {
  ensure(Array.isArray(refs) && refs.length <= 20, '每个节点最多 20 项参考');
  const visited = new Set<string>();
  const visit = (id: string) => { ensure(id !== n.id, '参考关系不能形成循环'); if (visited.has(id)) return; visited.add(id); nodeOf(p, id).refs.forEach(r => visit(r.nodeId)); };
  const purposes = ['identity', 'space', 'composition', 'first-frame', 'voice', 'prop'];
  const unique = new Set<string>();
  for (const r of refs) { ensure(r && purposes.includes(r.purpose), '参考用途不正确'); ensure(!unique.has(r.nodeId), '请勿重复引用同一节点'); unique.add(r.nodeId); const target = nodeOf(p, r.nodeId);
    ensure(!target.episodeId || target.episodeId === n.episodeId, '不能引用其他剧集的镜头素材');
    if (r.purpose === 'identity') ensure(target.type === 'character' || target.type === 'image' && !!target.assetView, '身份参考应关联角色或角色视角图');
    if (r.purpose === 'space') ensure(target.type === 'scene', '空间参考应关联场景');
    if (r.purpose === 'first-frame') ensure(target.type === 'image', '首帧参考应关联画面');
    if (r.purpose === 'voice') ensure(['voice', 'character'].includes(target.type), '声音参考应关联角色或配音');
    visit(r.nodeId);
  }
}
/** Every UI and Agent mutation passes through this same allowlisted reducer. */
export function applyCommands(original: StudioProject, commands: StudioCommand[]): StudioProject {
  ensure(Array.isArray(commands) && commands.length > 0 && commands.length <= 80, '每次操作需包含 1–80 项修改');
  const p: StudioProject = JSON.parse(JSON.stringify(original));
  for (const c of commands) {
    ensure(c && typeof c.type === 'string', '操作格式不正确');
    switch (c.type) {
      case 'project.update': if (c.title !== undefined) p.title = text(c.title, 120) || '未命名短剧'; if (c.settings) { const prior = JSON.stringify(p.settings); p.settings = settings({ ...p.settings, ...c.settings }); if (prior !== JSON.stringify(p.settings)) { p.nodes.forEach(n => { n.version++; n.needsReview = true; }); p.shots.forEach(s => s.needsReview = true); } } break;
      case 'episode.add': ensure(p.episodes.length < 100, '最多 100 集'); p.episodes.push(newEpisode(c.title)); break;
      case 'delivery.update': { const e = episodeOf(p, c.episodeId); for (const key of ['voiceVolume', 'originalVolume', 'musicVolume'] as const) if (c[key] !== undefined) { ensure(Number.isFinite(c[key]) && c[key]! >= 0 && c[key]! <= 200, '音量应为 0–200'); e.mix[key] = c[key]!; }
        if (c.musicNodeId !== undefined) { if (c.musicNodeId) { const n = nodeOf(p, c.musicNodeId); ensure(n.type === 'audio' && n.episodeId === e.id, '配乐必须是本集的音乐音效节点'); } e.mix.musicNodeId = c.musicNodeId || undefined; } break; }
      case 'script.save': { const e = episodeOf(p, c.episodeId), value = text(c.text, 300000); if (value === e.script.text) break;
        ensure(e.script.revision === c.scriptRevision, '剧本原文已在其他位置更新，请核对最新版本再保存');
        e.script.versions = [...e.script.versions, { revision: e.script.revision, text: e.script.text, savedAt: new Date().toISOString() }].slice(-5);
        e.script.text = value; e.script.revision++;
        p.shots.filter(s => s.episodeId === e.id).forEach(s => { s.needsReview = true; [s.imageNodeId, s.videoNodeId, s.voiceNodeId].forEach(id => nodeOf(p, id).needsReview = true); }); break; }
      case 'node.add': addNode(p, c.nodeType, c.name, c.description || '', c.episodeId); break;
      case 'node.update': { const n = nodeOf(p, c.nodeId); if (c.name !== undefined) n.name = text(c.name, 120) || n.name; if (c.description !== undefined) n.description = text(c.description); n.version++; n.needsReview = true; markDependents(p, [n.id]); break; }
      case 'node.references': { const n = nodeOf(p, c.nodeId); validateRefs(p, n, c.refs); n.refs = c.refs.map(r => ({ nodeId: r.nodeId, purpose: r.purpose })); n.version++; n.needsReview = true; markDependents(p, [n.id]); break; }
      case 'character.voice': { const n = nodeOf(p, c.nodeId); ensure(n.type === 'character', '只能为角色设置声线');
        ensure(c.configId === undefined || /^[a-f\d]{24}$/i.test(c.configId), '请选择有效配音模型');
        ensure(c.parameters === undefined || c.parameters && typeof c.parameters === 'object' && !Array.isArray(c.parameters) && JSON.stringify(c.parameters).length <= 12000 && Object.keys(c.parameters).every(k => !['__proto__', 'constructor', 'prototype', 'text', 'prompt'].includes(k)), '音色参数不正确');
        const description = text(c.description, 2000); ensure(description, '请先填写角色声线分析');
        let sample = p.nodes.find(a => a.id === n.voiceProfile?.sampleNodeId);
        if (!sample) { sample = addNode(p, 'voice', `${n.name} · 声音试镜`, p.shots.find(s => s.speaker === n.name && s.dialogue)?.dialogue || '请填写符合角色语言的试音台词。'); sample.refs = [{ nodeId: n.id, purpose: 'voice' }]; }
        n.voiceProfile = { description, configId: c.configId, parameters: c.parameters || {}, sampleNodeId: sample.id };
        const voices = p.nodes.filter(a => a.type === 'voice' && voiceCharacter(p, a)?.id === n.id);
        voices.forEach(a => { a.version++; a.needsReview = true; }); markDependents(p, voices.map(a => a.id)); break; }
      case 'character.voice.approve': { const n = nodeOf(p, c.nodeId), v = n.voiceProfile; ensure(n.type === 'character' && v?.configId && v.sampleNodeId, '请先保存选角并生成试音'); const sample = nodeOf(p, v.sampleNodeId); ensure(sample.selectedCandidateId && !sample.needsReview, '请先选用并试听当前音色样本'); v.approvedCandidateId = sample.selectedCandidateId;
        const voices = p.nodes.filter(a => a.type === 'voice' && a.shotId && voiceCharacter(p, a)?.id === n.id); voices.forEach(a => { a.version++; a.needsReview = true; }); markDependents(p, voices.map(a => a.id)); break; }
      case 'character.views': { const n = nodeOf(p, c.nodeId); ensure(n.type === 'character', '请选择角色');
        for (const [view, label] of [['front', '全身正面'], ['side', '全身侧面'], ['back', '全身背面'], ['face', '面部近景']] as const) { if (p.nodes.some(a => a.assetView === view && a.refs.some(r => r.nodeId === n.id))) continue; const a = addNode(p, 'image', `${n.name} · ${label}`, `${label}身份参考，单人单幅，中性背景，服装与角色主参考一致${view === 'face' ? '，五官和嘴部清晰' : '，头顶到鞋子完整可见'}。`); a.assetView = view; a.refs = [{ nodeId: n.id, purpose: 'identity' }]; }
        break; }
      case 'canvas.move': { ensure(c.positions && Object.keys(c.positions).length <= 1500, '画布位置数量不正确'); for (const [id, pos] of Object.entries(c.positions)) { nodeOf(p, id); ensure(pos && Number.isFinite(pos.x) && Number.isFinite(pos.y) && Math.abs(pos.x) <= 100000 && Math.abs(pos.y) <= 100000, '节点位置超出范围'); p.layout[id] = { x: pos.x, y: pos.y }; } break; }
      case 'canvas.hide': nodeOf(p, c.nodeId); ensure(typeof c.hidden === 'boolean', '隐藏状态不正确'); p.hidden = c.hidden ? [...new Set([...p.hidden, c.nodeId])] : p.hidden.filter(id => id !== c.nodeId); break;
      case 'shot.add': addShot(p, c.episodeId, c.title, c.mediaNodeId); break;
      case 'shot.bind': { const s = shotOf(p, c.shotId), n = nodeOf(p, c.mediaNodeId); ensure(!n.shotId && n.episodeId === s.episodeId && ['image', 'video'].includes(n.type), '只能绑定本集未使用的画面或视频');
        const oldId = n.type === 'image' ? s.imageNodeId : s.videoNodeId, old = nodeOf(p, oldId); ensure(!old.selectedCandidateId, '已有选用素材，请在镜头节点中替换候选');
        old.shotId = undefined; n.shotId = s.id;
        if (n.type === 'image') { s.imageNodeId = n.id; const video = nodeOf(p, s.videoNodeId); video.refs = video.refs.map(r => r.nodeId === oldId ? { ...r, nodeId: n.id } : r); validateRefs(p, video, video.refs); video.version++; video.needsReview = true; }
        else { s.videoNodeId = n.id; if (!n.refs.length) n.refs = [{ nodeId: s.imageNodeId, purpose: 'first-frame' }]; validateRefs(p, n, n.refs); }
        s.needsReview = true; break; }
      case 'shot.update': { const s = shotOf(p, c.shotId); const metadataOnly = (['title', 'description', 'dialogue', 'speaker', 'duration'] as const).every(key => c[key] === undefined || c[key] === s[key]); if (c.duration !== undefined) { ensure(Number.isFinite(c.duration) && c.duration >= 1 && c.duration <= 120, '镜头时长应为 1–120 秒'); s.duration = c.duration; }
        if (c.direction !== undefined) { const d = c.direction; ensure(d && ['close', 'medium', 'wide'].includes(d.framing) && typeof d.faceVisible === 'boolean', '请正确设置景别与嘴部可见性'); s.direction = { framing: d.framing, faceVisible: d.faceVisible, lighting: text(d.lighting, 2000), blocking: text(d.blocking, 2000) }; const image = nodeOf(p, s.imageNodeId); image.version++; image.needsReview = true; }
        for (const [key, values] of [['speechMode', ['dialogue', 'voiceover', 'silent']], ['visualMode', ['motion', 'still']], ['audioSource', ['voice', 'video']]] as const) if (c[key] !== undefined) { ensure((values as readonly string[]).includes(c[key]!), '镜头制作方式不正确'); (s as any)[key] = c[key]; }
        for (const key of ['title', 'description', 'dialogue', 'speaker'] as const) if (c[key] !== undefined) s[key] = text(c[key], key === 'title' || key === 'speaker' ? 120 : 12000);
        for (const id of metadataOnly ? [s.videoNodeId] : [s.imageNodeId, s.videoNodeId, s.voiceNodeId]) { const n = nodeOf(p, id); n.version++; n.needsReview = true; } s.needsReview = true; break; }
      case 'shot.frame.accept': { const s = shotOf(p, c.shotId), image = nodeOf(p, s.imageNodeId); ensure(image.selectedCandidateId && !image.needsReview, '请先选用并复核当前分镜图'); s.frameReview = frameFingerprint(p, s); break; }
      case 'shot.trial.create': { const source = shotOf(p,c.shotId); ensure(!p.shots.some(s=>s.episodeId===source.episodeId && s.dialogueTrial), '本集已有对白试拍，请先定位并完善该镜头');
        ensure(Number.isFinite(c.duration) && c.duration>=3 && c.duration<=5, '对白试拍时长应为3–5秒'); const dialogue=text(c.dialogue,120); ensure(dialogue && /[，。！？；,;!?]/.test(dialogue), '试拍台词应包含自然停顿');
        const trial=addShot(p,source.episodeId,'对白试拍'); trial.dialogueTrial=true; trial.speaker=source.speaker; ensure(trial.speaker && !/旁白|画外音/.test(trial.speaker),'请选择出镜对白角色'); trial.dialogue=dialogue; trial.duration=c.duration; trial.description='单人中近景，固定机位，人物面对镜头自然说话，保持头部稳定；按配音停顿，说完自然闭口，不转身。';
        trial.direction={framing:'medium',faceVisible:true,lighting:source.direction?.lighting || '',blocking:'固定镜头，胸部以上，嘴部无遮挡，先静止，再说话，停顿后继续，说完闭口。'}; trial.speechMode='dialogue';trial.visualMode='motion';trial.audioSource='video';
        const actor=p.nodes.find(n=>n.type==='character'&&n.name===trial.speaker);ensure(actor,'请先建立试拍角色');
        nodeOf(p,trial.imageNodeId).refs=JSON.parse(JSON.stringify(nodeOf(p,source.imageNodeId).refs.filter(r=>r.purpose==='space')));nodeOf(p,trial.imageNodeId).refs.unshift({nodeId:actor.id,purpose:'identity'}); nodeOf(p,trial.imageNodeId).description=trial.description;nodeOf(p,trial.videoNodeId).description=trial.description;nodeOf(p,trial.videoNodeId).refs.push({nodeId:trial.voiceNodeId,purpose:'voice'}); break; }
      case 'shot.performance.accept': { const s = shotOf(p, c.shotId); ensure(nodeOf(p, s.videoNodeId).selectedCandidateId, '请先选用动态视频，再复核人物动作和对白口型'); ensure(!s.needsReview && [s.videoNodeId, s.voiceNodeId].every(id => !nodeOf(p, id).needsReview), '请先复核设定和上游素材');
        ensure(c.checks && (['composition', 'identity', 'motion', 'voice', 'lipSync'] as const).every(k => typeof c.checks![k] === 'boolean'), '请逐项填写画面、身份、动作、声音与口型复核'); if(s.dialogueTrial) ensure((['speechStart','speechPause','speechEnd'] as const).every(k=>typeof c.checks![k]==='boolean'),'试拍需分别填写起音、停顿与闭口复核'); s.qualityReview = { ...c.checks, fingerprint: performanceFingerprint(p, s) }; s.performanceReview = s.qualityReview.fingerprint; break; }
      case 'shot.order': { episodeOf(p, c.episodeId); const all = p.shots.filter(s => s.episodeId === c.episodeId && !s.dialogueTrial), trials=p.shots.filter(s=>s.episodeId===c.episodeId&&s.dialogueTrial); ensure(Array.isArray(c.shotIds) && c.shotIds.length === all.length && new Set(c.shotIds).size === all.length && all.every(s => c.shotIds.includes(s.id)), '镜头顺序必须完整包含本集全部正片镜头'); c.shotIds.forEach((id, order) => shotOf(p, id).order = order);trials.forEach((s,i)=>s.order=all.length+i); break; }
      case 'review.accept': ensure(Array.isArray(c.nodeIds) && Array.isArray(c.shotIds), '复核目标不正确'); c.nodeIds.forEach(id => nodeOf(p, id).needsReview = false); c.shotIds.forEach(id => { const s = shotOf(p, id); s.needsReview = false; s.scriptRevision = episodeOf(p, s.episodeId).script.revision; }); break;
      default: throw new StudioDomainError('不支持的操作');
    }
  }
  ensure(Buffer.byteLength(JSON.stringify(p)) <= 12 * 1024 * 1024, '工程内容过大，请拆分项目');
  return p;
}
/** Canvas geometry is deliberately excluded from semantic snapshots. */
export function semanticFingerprint(p: StudioProject) { const { layout: _layout, hidden: _hidden, revision: _revision, updatedAt: _updated, ...semantic } = p; return digest(semantic); }
export function nodeFingerprint(p: StudioProject, nodeId: string): string {
  const n = nodeOf(p, nodeId); const s = n.shotId ? shotOf(p, n.shotId) : undefined;
  const visited = new Set<string>();
  const dependency = (id: string): unknown => { ensure(!visited.has(id), '参考关系存在循环'); visited.add(id); const a = nodeOf(p, id); const value = [a.id, a.name, a.type, a.description, a.version, a.selectedCandidateId, a.refs.map(r => [r.purpose, dependency(r.nodeId)])]; visited.delete(id); return value; };
  const refs = n.refs.map(r => [r.purpose, dependency(r.nodeId)]);
  return digest([{ id: n.id, name: n.name, type: n.type, description: n.description, refs: n.refs, voiceProfile: n.type === 'voice' ? n.voiceProfile : undefined, assetView: n.assetView }, refs, voiceCharacter(p, n)?.voiceProfile, s && { ...s, order: undefined, needsReview: undefined, performanceReview: undefined, frameReview: undefined, qualityReview: undefined }, p.settings]);
}
export function projectFromParse(parsed: StudioParse, config: Partial<StudioSettings>, id = randomUUID()): StudioProject {
  ensure(parsed.episodes.length > 0 && parsed.episodes.length <= 100, '没有可用剧集');
  const p = newProject(parsed.title, config, id); p.episodes = [];
  for (const item of parsed.episodes) {
    const e = newEpisode(item.title); e.script = { text: item.text, revision: 1, parsedRevision: 1, versions: [] }; p.episodes.push(e);
    const assets = (type: StudioNodeType, values: { name: string; description: string }[]) => values.forEach(value => { if (!p.nodes.some(n => n.type === type && n.name === value.name)) addNode(p, type, value.name, value.description); });
    assets('character', item.characters); assets('scene', item.scenes); assets('prop', item.props);
    for (const character of item.characters) { const n = p.nodes.find(n => n.type === 'character' && n.name === character.name)!; n.voiceProfile ||= { description: character.voiceDescription || voiceBrief(character.description) }; }
    for (const audio of item.audio || []) addNode(p, 'audio', audio.name, audio.description, e.id);
    for (const draft of item.shots) {
      const s = addShot(p, e.id, draft.title); Object.assign(s, { description: draft.description, dialogue: draft.dialogue, speaker: draft.speaker, duration: draft.duration, sourceLine: draft.sourceLine });
      s.direction = draft.direction || defaultDirection(s);
      const image = nodeOf(p, s.imageNodeId); image.description = draft.description;
      image.refs = p.nodes.filter(n => n.type === 'character' && draft.characters.includes(n.name) || n.type === 'scene' && n.name === draft.scene || n.type === 'prop' && draft.description.includes(n.name)).map(n => ({ nodeId: n.id, purpose: n.type === 'character' ? 'identity' as const : n.type === 'scene' ? 'space' as const : 'prop' as const }));
    }
  }
  return p;
}
