import type { StudioProject, StudioShot } from './studio.types';
import { voiceCharacter } from './studio-voice';

export const speechMode = (s: StudioShot) => s.speechMode || (!s.dialogue.trim() ? 'silent' : /画外音|旁白/.test(s.speaker + s.description) ? 'voiceover' : 'dialogue');
export function performanceFingerprint(p: StudioProject, s: StudioShot) {
  return JSON.stringify([s.description, s.dialogue, s.duration, s.direction, speechMode(s), s.visualMode || 'motion', s.audioSource || 'voice',
    voiceCharacter(p, p.nodes.find(n => n.id === s.voiceNodeId)!)?.voiceProfile,
    [s.imageNodeId, s.videoNodeId, s.voiceNodeId].map(id => { const n = p.nodes.find(n => n.id === id); return [id, n?.version, n?.selectedCandidateId]; })]);
}
export function dialogueTrialPassed(p: StudioProject, episodeId: string) {
  return p.shots.some(s => s.episodeId === episodeId && s.dialogueTrial && speechMode(s)==='dialogue' && s.duration>=3 && s.duration<=5 && !s.needsReview && ![s.imageNodeId,s.videoNodeId,s.voiceNodeId].some(id => p.nodes.find(n => n.id === id)?.needsReview) && !frameIssue(p,s) && !finalShotIssue(p,s));
}
export function trialIssue(p: StudioProject, s: StudioShot) {
  if (speechMode(s) !== 'dialogue') return undefined;
  if (s.dialogueTrial) {
    if (s.duration < 3 || s.duration > 5 || !s.dialogue.includes('，') && !/[。！？；,;!?]/.test(s.dialogue)) return '对白试拍需为3–5秒，台词包含自然停顿';
    return undefined;
  }
  if (!dialogueTrialPassed(p,s.episodeId)) return '请先完成一条3–5秒对白试拍，逐项验收起音、停顿和闭口，再制作本集对白视频';
}
export function frameFingerprint(p: StudioProject, s: StudioShot) {
  const image = p.nodes.find(n => n.id === s.imageNodeId);
  return JSON.stringify([s.description, s.direction, image?.version, image?.selectedCandidateId, image?.refs.map(r => { const n = p.nodes.find(n => n.id === r.nodeId); return [r.nodeId, n?.version, n?.selectedCandidateId]; })]);
}
export function frameIssue(p: StudioProject, s: StudioShot) {
  const image = p.nodes.find(n => n.id === s.imageNodeId);
  if (!image?.selectedCandidateId) return '请先选用融合后的分镜首帧';
  if (image.needsReview || s.frameReview !== frameFingerprint(p, s)) return '首帧尚未确认人物身份、光影融合、比例与接地';
  if (speechMode(s) === 'dialogue' && (!s.direction?.faceVisible || s.direction.framing === 'wide')) return '出镜对白请设置嘴部可见的近景或中近景；全景说话请拆分镜头或改旁白';
}
export function finalShotIssue(p: StudioProject, s: StudioShot): string | undefined {
  const video = p.nodes.find(n => n.id === s.videoNodeId);
  if (s.visualMode !== 'still' && !video?.selectedCandidateId) return '缺少动态视频';
  if (s.visualMode === 'still' && speechMode(s) === 'dialogue') return '出镜对白不能使用静帧，请改为动态视频或旁白';
  const voice = p.nodes.find(n => n.id === s.voiceNodeId), role = voice && voiceCharacter(p, voice);
  if (s.dialogue && role && !role.voiceProfile?.approvedCandidateId) return `角色“${role.name}”的声音尚未试听确认`;
  const review = s.qualityReview;
  if (s.dialogueTrial && (!review?.speechStart || !review.speechPause || !review.speechEnd)) return '对白试拍尚未逐项确认起音、停顿和闭口';
  if (video?.selectedCandidateId && (!review || review.fingerprint !== performanceFingerprint(p, s) || !review.composition || !review.identity || !review.motion || !!s.dialogue && !review.voice || speechMode(s) === 'dialogue' && !review.lipSync)) return '请逐项复核身份、画面融合、动作、声音与对白口型';
}
