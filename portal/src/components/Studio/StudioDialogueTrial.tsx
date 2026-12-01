import {useState} from 'react';
import {Alert,Button,Input,InputNumber,Select} from 'antd';
import type {StudioProject,StudioCommand} from '../../services/studio-api';
import {dialogueTrialPassed,speechMode} from '../../../../src/drama-studio/studio-quality';
export default function StudioDialogueTrial({project:p,episodeId,busy,command,onInspect}:{project:StudioProject;episodeId:string;busy:boolean;command:(c:StudioCommand[])=>Promise<unknown>;onInspect:(id:string)=>void}){
 const shots=p.shots.filter(s=>s.episodeId===episodeId), trial=shots.find(s=>s.dialogueTrial), sources=shots.filter(s=>speechMode(s)==='dialogue'&&!s.dialogueTrial);
 const [source,setSource]=useState(sources[0]?.id),[dialogue,setDialogue]=useState(''),[duration,setDuration]=useState(4);
 return <section className="studio-dialogue-trial"><Alert showIcon type={dialogueTrialPassed(p,episodeId)?'success':'warning'} message={dialogueTrialPassed(p,episodeId)?'对白试拍逐项验收已通过':'先完成3–5秒对白试拍，再批量制作'} description="固定机位、嘴部清晰可见，使用角色已确认声线；逐项检查起音、停顿、闭口。试拍保留在工程中，不进入本集导出。"/>
 {trial?<div><Button onClick={()=>onInspect(trial.voiceNodeId)}>1 试拍配音</Button><Button onClick={()=>onInspect(trial.imageNodeId)}>2 融合首帧</Button><Button onClick={()=>onInspect(trial.videoNodeId)}>3 定位对白试拍与验收</Button></div>:<div className="studio-param-grid"><Select aria-label="试拍来源镜头" value={source} options={sources.map(s=>({value:s.id,label:s.title+' · '+s.speaker}))} onChange={setSource}/><Input aria-label="试拍台词" placeholder="填写含停顿的短句，例如：请留步，我有一言相赠。" value={dialogue} maxLength={120} onChange={e=>setDialogue(e.target.value)}/><InputNumber aria-label="试拍秒数" min={3} max={5} value={duration} onChange={v=>setDuration(v||4)}/><Button disabled={busy||!source||!dialogue.trim()} onClick={()=>void command([{type:'shot.trial.create',shotId:source!,dialogue,duration}])}>建立对白试拍（不调用模型）</Button></div>}
 </section>;
}
