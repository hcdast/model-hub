import { addNode, addShot, applyCommands, newProject, nodeFingerprint, nodeOf, projectFromParse } from './studio.domain';
import { frameIssue, frameFingerprint, finalShotIssue } from './studio-quality';
import { productionPrompt } from './studio-prompts';
import { parseScript } from './studio.parser';
import { castingOptions } from './studio-voice';
import { speechDriveCapability } from './studio-speech-capability';

describe('Reusable production design', () => {
  it('keeps spoken dialogue out of image prompts while preserving speech driving in video prompts', () => {
    const p = newProject('测试'), s = addShot(p, p.episodes[0].id, '对白');
    s.description = '青年站在街道边'; s.dialogue = '难道这辈子就这样过去'; s.speaker = '青年';
    const imagePrompt = productionPrompt(p, nodeOf(p, s.imageNodeId));
    expect(imagePrompt).not.toContain(s.dialogue);
    expect(imagePrompt).toContain('嘴唇自然闭合');
    expect(productionPrompt(p, nodeOf(p, s.videoNodeId))).toContain(`台词：${s.dialogue}`);
  });
  it('compiles reference purposes without asset-card instructions leaking into scenes', () => {
    const p = newProject('另一个故事'), s = addShot(p, p.episodes[0].id, '对话'); s.description = '老人抬手，傍晚街道'; s.dialogue = '等等'; s.speaker = '甲';
    const role = addNode(p, 'character', '甲', '70岁男性，蓝袍。单人半身正面人物设定参考，双手自然下垂，浅灰中性背景，柔和自然光。');
    const scene = addNode(p, 'scene', '街道', '傍晚街道，不出现主角人物');
    const image = nodeOf(p, s.imageNodeId); image.refs = [{ nodeId: role.id, purpose: 'identity' }, { nodeId: scene.id, purpose: 'space' }];
    const prompt = productionPrompt(p, image);
    expect(prompt).toContain('70岁男性'); expect(prompt).toContain('图2'); expect(prompt).toContain('不展示腰部以下'); expect(prompt).not.toContain('脚部接地');
    expect(prompt).not.toContain('双手自然下垂'); expect(prompt).not.toContain('浅灰中性背景'); expect(prompt).not.toContain('不出现主角人物');
  });
  it('requires current frame approval and a visible mouth before dialogue video', () => {
    const p = newProject('测试'), s = addShot(p, p.episodes[0].id, '对白'); s.dialogue = '你好'; const image = nodeOf(p, s.imageNodeId); image.selectedCandidateId = 'frame';
    expect(frameIssue(p, s)).toContain('首帧尚未'); s.frameReview = frameFingerprint(p, s); expect(frameIssue(p, s)).toContain('嘴部可见');
    s.direction = { framing: 'medium', faceVisible: true, lighting: '傍晚', blocking: '' }; s.frameReview = frameFingerprint(p, s); expect(frameIssue(p, s)).toBeUndefined();
    image.selectedCandidateId = 'replacement'; expect(frameIssue(p, s)).toContain('首帧尚未');
  });
  it('keeps casting consistent across shots and invalidates it when casting changes', () => {
    let p = projectFromParse(parseScript('人物：甲（70岁男性，温和）、乙（年轻女性）\n甲：你好\n乙：再见'), {}); const role = p.nodes.find(n => n.name === '甲')!;
    p = applyCommands(p, [{ type: 'character.voice', nodeId: role.id, description: '普通话老年男声温和', configId: '012345678901234567890123', parameters: { voice_id: 'a' } }]);
    const r = nodeOf(p, role.id), sample = nodeOf(p, r.voiceProfile!.sampleNodeId!); sample.selectedCandidateId = 'audition'; sample.needsReview = false;
    p = applyCommands(p, [{ type: 'character.voice.approve', nodeId: role.id }]); expect(nodeOf(p, sample.id).needsReview).toBe(false);
    const voice = p.nodes.find(n => n.id === p.shots[0].voiceNodeId)!, before = nodeFingerprint(p, voice.id);
    const image = nodeOf(p, p.shots[0].imageNodeId); image.refs = [{ nodeId: role.id, purpose: 'identity' }]; image.needsReview = false;
    const visualBefore = nodeFingerprint(p, image.id), roleBefore = nodeFingerprint(p, role.id);
    p = applyCommands(p, [{ type: 'character.voice', nodeId: role.id, description: '换声线', configId: '012345678901234567890123', parameters: { voice_id: 'b' } }]);
    expect(nodeOf(p, role.id).voiceProfile?.approvedCandidateId).toBeUndefined(); expect(nodeFingerprint(p, voice.id)).not.toBe(before); expect(nodeOf(p, voice.id).needsReview).toBe(true);
    expect(nodeFingerprint(p, image.id)).toBe(visualBefore); expect(nodeOf(p, image.id).needsReview).toBe(false); expect(nodeFingerprint(p, role.id)).toBe(roleBefore);
  });
  it('does not equate audio input with speech driving or old approval with quality', () => {
    expect(speechDriveCapability({ params: { audio_url: { type: 'string' } } })).toBe(false);
    expect(speechDriveCapability({ tags: ['studio:speech-drive'] })).toBe(true);
    const p = newProject('测试'), s = addShot(p, p.episodes[0].id, '镜头'); nodeOf(p, s.videoNodeId).selectedCandidateId = 'video'; s.performanceReview = 'legacy';
    expect(finalShotIssue(p, s)).toContain('逐项复核');
    expect(() => applyCommands(p, [{ type: 'shot.performance.accept', shotId: s.id }])).toThrow('逐项填写');
  });
  it('offers provider-specific voice candidates and never substitutes Chinese voices for English', () => {
    expect(castingOptions('minimax/speech-test', '普通话老年男声温和')[0].id).toBe('Chinese (Mandarin)_Gentle_Senior');
    expect(castingOptions('other/tts', '老年')).toEqual([]); expect(castingOptions('minimax/tts', 'English elderly')).toEqual([]);
    expect(castingOptions('minimax/tts', '老年', ['not-in-catalog'])).toEqual([]);
  });
});
