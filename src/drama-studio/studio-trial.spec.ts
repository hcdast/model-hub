import {addNode,addShot,applyCommands,newProject,nodeOf} from './studio.domain';
import {dialogueTrialPassed,frameFingerprint,trialIssue} from './studio-quality';
import {productionPrompt} from './studio-prompts';
import {lipSyncRepairCapability} from './studio-speech-capability';
describe('Dialogue trial workflow',()=>{
 function fixture(){const p=newProject('另一个故事'),actor=addNode(p,'character','甲','青年男性，灰背景，蓝衣'),s=addShot(p,p.episodes[0].id,'对白');actor.voiceProfile={description:'青年',approvedCandidateId:'audition'};s.speaker=actor.name;s.dialogue='你好，再见。';nodeOf(p,s.imageNodeId).refs=[{nodeId:actor.id,purpose:'identity'}];return {p,s,actor};}
 it('creates a separate fixed dialogue trial without changing the source edit',()=>{
  const {p,s}=fixture(),next=applyCommands(p,[{type:'shot.trial.create',shotId:s.id,dialogue:'你好，请留步。',duration:4}]),trial=next.shots[1];
  expect(next.shots[0]).toEqual(s);expect(trial).toMatchObject({dialogueTrial:true,duration:4,speaker:'甲',audioSource:'video',direction:{framing:'medium',faceVisible:true}});
  expect(productionPrompt(next,nodeOf(next,trial.videoNodeId))).toContain('固定镜头，不运镜、不转头');
  expect(()=>applyCommands(next,[{type:'shot.trial.create',shotId:s.id,dialogue:'等等。',duration:4}])).toThrow('已有对白试拍');
  expect(()=>applyCommands(p,[{type:'shot.trial.create',shotId:s.id,dialogue:'你好。',duration:7}])).toThrow('3–5秒');
 });
 it('blocks production until current trial passes and revokes the pass on voice replacement',()=>{
  let {p,s}=fixture();expect(trialIssue(p,s)).toContain('先完成');p=applyCommands(p,[{type:'shot.trial.create',shotId:s.id,dialogue:'你好，请留步。',duration:4}]);const t=p.shots[1];
  expect(trialIssue(p,t)).toBeUndefined();for(const id of [t.imageNodeId,t.videoNodeId,t.voiceNodeId])nodeOf(p,id).selectedCandidateId=id+'-asset';t.frameReview=frameFingerprint(p,t);
  expect(()=>applyCommands(p,[{type:'shot.performance.accept',shotId:t.id,checks:{identity:true,composition:true,motion:true,voice:true,lipSync:true}}])).toThrow('起音');
  p=applyCommands(p,[{type:'shot.performance.accept',shotId:t.id,checks:{identity:true,composition:true,motion:true,voice:true,lipSync:true,speechStart:true,speechPause:true,speechEnd:true}}]);
  expect(dialogueTrialPassed(p,s.episodeId)).toBe(true);expect(trialIssue(p,p.shots[0])).toBeUndefined();nodeOf(p,t.voiceNodeId).selectedCandidateId='replacement';expect(dialogueTrialPassed(p,s.episodeId)).toBe(false);expect(trialIssue(p,p.shots[0])).toContain('先完成');
 });
 it('requires an explicit repair capability and both media contracts',()=>{
  expect(lipSyncRepairCapability({params:{video_url:{media:{kind:'video'}},audio_url:{media:{kind:'audio'}}}})).toBe(false);
  expect(lipSyncRepairCapability({tags:['studio:lip-sync'],params:{video_url:{media:{kind:'video'}},audio_url:{media:{kind:'audio'}}}})).toBe(true);
 });
 it('reorders the main edit without requiring its excluded trial',()=>{
  const {p,s}=fixture();addShot(p,s.episodeId,'第二镜');let next=applyCommands(p,[{type:'shot.trial.create',shotId:s.id,dialogue:'你好，请留步。',duration:4}]);
  const ids=next.shots.filter(s=>!s.dialogueTrial).map(s=>s.id).reverse();next=applyCommands(next,[{type:'shot.order',episodeId:s.episodeId,shotIds:ids}]);
  expect(next.shots.find(s=>s.id===ids[0])?.order).toBe(0);expect(next.shots.find(s=>s.dialogueTrial)?.order).toBe(2);
 });
});
