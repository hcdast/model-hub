import { addNode, addShot, applyCommands, newProject, nodeFingerprint, projectFromParse, semanticFingerprint } from './studio.domain';
import { buildAgentPlan, quickAgentPlan, resolveAgentTargets } from './studio.agent';
import { parseScript } from './studio.parser';
import { studioOutput } from './studio.gateway';
import { subtitleText } from './studio.render';

const source = '第1集 午夜来信\n1-1 旧钟表铺 内 夜\n人物：林晚、陌生人\n道具：旧怀表、信\n林晚（外套）打开信。\n林晚：“午夜前，我只能救一个人。”\n陌生人：“你终于收到它了。”\n第2集 新的选择\n2-1 街道 外 日\n人物：林晚\n林晚：“这次我要改变答案。”';
describe('Studio shared engineering domain', () => {
  it('parses episodes, assets, dialogue, scene and source lines before production', () => {
    const parsed = parseScript(source), p = projectFromParse(parsed, {});
    expect(p.episodes).toHaveLength(2); expect(p.nodes.filter(n => n.type === 'character').map(n => n.name)).toEqual(['林晚', '陌生人']);
    expect(p.nodes.filter(n => n.type === 'prop')).toHaveLength(2);
    expect(p.shots[1].dialogue).toBe('“午夜前，我只能救一个人。”'); expect(p.shots[1].sourceLine).toBe(6);
    expect(p.nodes.find(n => n.id === p.shots[1].imageNodeId)?.refs.map(r => r.purpose)).toEqual(['identity', 'space']);
    expect(p.shots.every(s => s.scriptRevision === 1)).toBe(true);
  });
  it('supports canvas-first without script and keeps geometry independent of semantic state', () => {
    const p = newProject('自由创作'), shot = addShot(p, p.episodes[0].id, '开场');
    const before = semanticFingerprint(p), fingerprint = nodeFingerprint(p, shot.imageNodeId);
    const moved = applyCommands(p, [{ type: 'canvas.move', positions: { [shot.imageNodeId]: { x: 400, y: 900 } } }]);
    expect(semanticFingerprint(moved)).toBe(before); expect(nodeFingerprint(moved, shot.imageNodeId)).toBe(fingerprint); expect(moved.shots[0].order).toBe(0);
    expect(p.layout[shot.imageNodeId]).not.toEqual(moved.layout[shot.imageNodeId]);
  });
  it('keeps selected media while marking transitive dependencies for review', () => {
    const p = newProject('一致性'), actor = addNode(p, 'character', '林晚', '蓝衣'), shot = addShot(p, p.episodes[0].id, '开场');
    const image = p.nodes.find(n => n.id === shot.imageNodeId)!; image.refs = [{ nodeId: actor.id, purpose: 'identity' }]; image.selectedCandidateId = 'old-candidate';
    const next = applyCommands(p, [{ type: 'node.update', nodeId: actor.id, description: '红衣' }]);
    expect(next.nodes.find(n => n.id === image.id)).toMatchObject({ selectedCandidateId: 'old-candidate', needsReview: true });
    expect(next.nodes.find(n => n.id === shot.videoNodeId)?.needsReview).toBe(true); expect(next.shots[0].needsReview).toBe(true);
  });
  it('rejects cyclic and cross-episode references atomically', () => {
    const p = newProject('引用'), a = addNode(p, 'image', 'A', '', p.episodes[0].id), b = addNode(p, 'image', 'B', '', p.episodes[0].id);
    expect(() => applyCommands(p, [{ type: 'node.references', nodeId: a.id, refs: [{ nodeId: b.id, purpose: 'composition' }] }, { type: 'node.references', nodeId: b.id, refs: [{ nodeId: a.id, purpose: 'composition' }] }])).toThrow('循环');
    expect(p.nodes.every(n => !n.refs.length)).toBe(true);
    const other = applyCommands(p, [{ type: 'episode.add', title: '第二集' }]); const c = addNode(other, 'image', 'C', '', other.episodes[1].id);
    expect(() => applyCommands(other, [{ type: 'node.references', nodeId: a.id, refs: [{ nodeId: c.id, purpose: 'composition' }] }])).toThrow('其他剧集');
  });
  it('versions script and protects editing against a changed script base', () => {
    const p = projectFromParse(parseScript(source), {}), id = p.episodes[0].id;
    const next = applyCommands(p, [{ type: 'script.save', episodeId: id, scriptRevision: 1, text: '修改后的剧情' }]);
    expect(next.episodes[0].script.revision).toBe(2); expect(next.episodes[0].script.versions[0].text).toBe(p.episodes[0].script.text);
    expect(next.shots.filter(s => s.episodeId === id).every(s => s.needsReview)).toBe(true);
    expect(next.shots.filter(s => s.episodeId !== id).some(s => s.needsReview)).toBe(false);
    expect(() => applyCommands(next, [{ type: 'script.save', episodeId: id, scriptRevision: 1, text: '过期编辑' }])).toThrow('原文已');
  });
  it('requires a complete timeline permutation and binds free media to empty shots', () => {
    const p = newProject('时间线'), e = p.episodes[0].id, a = addShot(p, e, 'A'), b = addShot(p, e, 'B'), free = addNode(p, 'image', '自由构图', '', e);
    expect(() => applyCommands(p, [{ type: 'shot.order', episodeId: e, shotIds: [b.id, b.id] }])).toThrow('全部正片镜头');
    const bound = applyCommands(p, [{ type: 'shot.bind', shotId: a.id, mediaNodeId: free.id }, { type: 'shot.order', episodeId: e, shotIds: [b.id, a.id] }]);
    expect(bound.shots[0].imageNodeId).toBe(free.id); expect(bound.shots.find(s => s.id === a.id)?.order).toBe(1);
    expect(bound.nodes.find(n => n.id === a.videoNodeId)?.refs[0].nodeId).toBe(free.id);
  });
  it('addresses exact episodes/shots and refuses missing or ambiguous targets', () => {
    const p = projectFromParse(parseScript(source), {}), e = p.episodes[0].id;
    expect(resolveAgentTargets(p, e, [], '第2集镜头1台词改为：不一样了')).toEqual([p.shots.find(s => s.episodeId === p.episodes[1].id)!.voiceNodeId]);
    const plan = quickAgentPlan(p, e, [], '第1集镜头2台词改为：你终于来了。')!;
    expect(plan.commands[0]).toMatchObject({ type: 'shot.update', shotId: p.shots[1].id, dialogue: '你终于来了。' });
    expect(() => quickAgentPlan(p, e, [], '台词改为：走吧')).toThrow('选中');
    expect(() => resolveAgentTargets(p, e, [], '第9集镜头1')).toThrow('剧集不存在');
    expect(resolveAgentTargets(p, e, [], '第二集第一个镜头台词改为：再见')).toEqual([p.shots.find(s => s.episodeId === p.episodes[1].id)!.voiceNodeId]);
    expect(resolveAgentTargets(p, e, [], '第1集镜头1到2时长改为5秒')).toEqual([p.shots[0].imageNodeId, p.shots[1].imageNodeId]);
    expect(() => buildAgentPlan(p, '恶意计划', [], [{ type: 'project.delete' } as any], [], '删除')).toThrow('未允许');
  });
  it('extracts configured model outputs and creates gap-aware subtitles', () => {
    expect(studioOutput({ choices: [{ message: { content: '{"commands":[]}' } }] }, 'text')).toEqual({ text: '{"commands":[]}' });
    expect(studioOutput({ result: { audio_url: 'https://example.com/voice.mp3' } }, 'audio').url).toBe('https://example.com/voice.mp3');
    expect(subtitleText([{ duration: 3, dialogue: '' }, { duration: 2, dialogue: '你好' }])).toContain('00:00:03,000 --> 00:00:05,000');
  });
  it('extracts sound requirements and shares delivery mix validation with Agent operations', () => {
    const p = projectFromParse(parseScript(source + '\n音乐：低沉悬疑音乐'), {}), e = p.episodes[1], audio = p.nodes.find(n => n.type === 'audio')!;
    const next = applyCommands(p, [{ type: 'delivery.update', episodeId: e.id, musicNodeId: audio.id, musicVolume: 15, voiceVolume: 120 }]);
    expect(next.episodes[1].mix).toMatchObject({ musicNodeId: audio.id, musicVolume: 15, voiceVolume: 120 });
    expect(() => applyCommands(p, [{ type: 'delivery.update', episodeId: e.id, voiceVolume: -1 }])).toThrow('音量');
    expect(() => applyCommands(p, [{ type: 'delivery.update', episodeId: p.episodes[0].id, musicNodeId: audio.id }])).toThrow('本集');
  });
});
