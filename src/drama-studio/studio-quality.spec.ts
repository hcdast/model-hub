import { addShot, applyCommands, newProject, nodeFingerprint } from './studio.domain';
import { finalShotIssue, speechMode } from './studio-quality';

describe('Formal motion delivery', () => {
  it('rejects static dialogue and invalidates performance review after changing voice', () => {
    let p = newProject('试拍'); const s = addShot(p, p.episodes[0].id, '对白'); s.dialogue = '你好';
    expect(finalShotIssue(p, s)).toBe('缺少动态视频'); s.visualMode = 'still'; expect(finalShotIssue(p, s)).toContain('不能使用静帧');
    s.description = '画外音，人物行走'; expect(speechMode(s)).toBe('voiceover'); expect(finalShotIssue(p, s)).toBeUndefined();
    s.visualMode = 'motion'; p.nodes.find(n => n.id === s.videoNodeId)!.selectedCandidateId = 'video';
    expect(finalShotIssue(p, s)).toContain('逐项复核'); const before = nodeFingerprint(p, s.videoNodeId);
    p = applyCommands(p, [{ type: 'shot.performance.accept', shotId: s.id, checks: { identity: true, composition: true, motion: true, voice: true, lipSync: true } }]);
    expect(nodeFingerprint(p, s.videoNodeId)).toBe(before); expect(finalShotIssue(p, p.shots[0])).toBeUndefined();
    p.nodes.find(n => n.id === s.voiceNodeId)!.selectedCandidateId = 'new-voice';
    expect(finalShotIssue(p, p.shots[0])).toContain('逐项复核');
  });
  it('requires selected video and current dependency review before accepting performance', () => {
    const p = newProject('试拍'), s = addShot(p, p.episodes[0].id, '镜头');
    expect(() => applyCommands(p, [{ type: 'shot.performance.accept', shotId: s.id, checks: { identity: true, composition: true, motion: true, voice: true, lipSync: true } }])).toThrow('先选用动态视频');
    p.nodes.find(n => n.id === s.videoNodeId)!.selectedCandidateId = 'video'; s.needsReview = true;
    expect(() => applyCommands(p, [{ type: 'shot.performance.accept', shotId: s.id, checks: { identity: true, composition: true, motion: true, voice: true, lipSync: true } }])).toThrow('先复核设定');
  });
});
