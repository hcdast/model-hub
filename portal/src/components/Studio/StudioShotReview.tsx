import { useEffect, useState } from 'react';
import { Alert, Button, Checkbox, Input, Select, Switch } from 'antd';
import type { StudioCandidate, StudioCommand, StudioProject } from '../../services/studio-api';
import type { StudioShot } from '../../../../src/drama-studio/studio.types';
import { defaultDirection } from '../../../../src/drama-studio/studio-prompts';
import { frameFingerprint, speechMode } from '../../../../src/drama-studio/studio-quality';
import StudioMedia from './StudioMedia';
import {studioApi} from '../../services/studio-api';
import {studioError} from './StudioCommon';

export default function StudioShotReview({ project: p, shot: s, candidates, busy, command }: { project: StudioProject; shot: StudioShot; candidates: StudioCandidate[]; busy: boolean; command: (commands: StudioCommand[]) => Promise<unknown> }) {
  const [direction, setDirection] = useState(s.direction || defaultDirection(s)), [watched, setWatched] = useState(false), [frameChecked, setFrameChecked] = useState(false);
  const [checks, setChecks] = useState<{identity: boolean; composition: boolean; motion: boolean; voice: boolean; lipSync: boolean} & Record<string, boolean>>({ identity: false, composition: false, motion: false, voice: false, lipSync: false, speechStart:false,speechPause:false,speechEnd:false });
  const [repair,setRepair]=useState<{configured:boolean;models:string[];reason:string}>(),[repairError,setRepairError]=useState('');
  useEffect(()=>{void studioApi.lipSyncStatus().then(setRepair).catch(e=>setRepairError(studioError(e)));},[]);
  const image = p.nodes.find(n => n.id === s.imageNodeId)!, video = p.nodes.find(n => n.id === s.videoNodeId)!;
  const candidate = candidates.find(c => c.id === video.selectedCandidateId), first = candidates.find(c => c.id === image.selectedCandidateId);
  useEffect(() => { setDirection(s.direction || defaultDirection(s)); }, [s.id, JSON.stringify(s.direction)]);
  const reviewVersion=JSON.stringify([s.description,s.direction,s.dialogue,s.duration,s.audioSource,s.speechMode,[s.imageNodeId,s.videoNodeId,s.voiceNodeId].map(id=>{const n=p.nodes.find(n=>n.id===id);return [n?.version,n?.selectedCandidateId];}),p.nodes.filter(n=>n.type==='character').map(n=>n.voiceProfile)]);
  useEffect(() => { setWatched(false); setChecks({ identity: false, composition: false, motion: false, voice: false, lipSync: false,speechStart:false,speechPause:false,speechEnd:false }); }, [reviewVersion,candidate?.id]);
  useEffect(() => setFrameChecked(false), [first?.id, s.frameReview]);
  const dirty = JSON.stringify(direction) !== JSON.stringify(s.direction || defaultDirection(s));
  return <div className="studio-inspector-form"><h3>镜头设计与首帧验收</h3><label>景别<Select aria-label="镜头景别" value={direction.framing} options={[{ value: 'close', label: '面部近景' }, { value: 'medium', label: '胸部以上中近景' }, { value: 'wide', label: '全景 / 动作镜头' }]} onChange={framing => setDirection(d => ({ ...d, framing }))} /></label>
    <label>说话时嘴部始终可见<Switch checked={direction.faceVisible} onChange={faceVisible => setDirection(d => ({ ...d, faceVisible }))} /></label>
    <label>环境光线<Input.TextArea value={direction.lighting} maxLength={2000} placeholder="光线方向、色温和时间，与场景一致" onChange={e => setDirection(d => ({ ...d, lighting: e.target.value }))} /></label>
    <label>站位与动作<Input.TextArea value={direction.blocking} maxLength={2000} onChange={e => setDirection(d => ({ ...d, blocking: e.target.value }))} /></label>
    <Button disabled={busy || !dirty} onClick={() => void command([{ type: 'shot.update', shotId: s.id, direction }])}>保存镜头设计</Button>
    {first && <><StudioMedia candidate={first} kind="image" name="当前融合首帧" /><Checkbox checked={frameChecked} onChange={e => setFrameChecked(e.target.checked)}>已检查身份、环境光影、透视比例、景别及{direction.framing==='wide'?'道具尺寸与脚底接地':'面部和嘴部清晰度'}</Checkbox><Button disabled={busy || dirty || image.needsReview || !frameChecked} onClick={() => void command([{ type: 'shot.frame.accept', shotId: s.id }])}>{s.frameReview === frameFingerprint(p, s) ? '✓ 当前首帧已确认' : '确认当前融合首帧'}</Button></>}
    <h3>视频质量复核</h3><Alert type="info" message="生成完成只代表任务成功" description="完整播放后逐项填写。声音对齐不等于嘴型正确；有问题的项目保持未通过，返回重制。" />
    {s.dialogueTrial && <Alert type="info" message="这是对白试拍，不进入整片" description="必须分别确认起音、句中停顿、句末闭口，再放行其他对白镜头。"/>}
    {candidate && <><StudioMedia candidate={candidate} kind="video" name="当前视频复核" controls onEnded={() => setWatched(true)} /><p>台词：{s.dialogue || '无对白'}</p>{Object.entries({ identity: '人物身份与服装一致', composition: '人物与环境融合、比例和接地自然', motion: '动作自然，无明显形变', voice: '声线符合角色，语言和情绪自然', lipSync: '逐句嘴型、起音、停顿和闭口与台词一致',...(s.dialogueTrial?{speechStart:'起音：声音开始与嘴部启动一致',speechPause:'停顿：句中停顿时嘴部自然停止',speechEnd:'闭口：最后音节结束后自然闭口'}:{}) }).filter(([key]) => (key !== 'voice' || !!s.dialogue) && (key !== 'lipSync' || speechMode(s) === 'dialogue')).map(([key, label]) => <Checkbox key={key} checked={checks[key]} disabled={!watched} onChange={e => setChecks(c => ({ ...c, [key]: e.target.checked }))}>{label}</Checkbox>)}<Button disabled={busy || !watched || dirty || s.needsReview || video.needsReview} onClick={() => void command([{ type: 'shot.performance.accept', shotId: s.id, checks }])}>保存逐项复核结果</Button>{!watched && <small>请先完整播放当前选用的视频，再填写复核。</small>}</>}
    <h3>专用口型修复</h3><Alert type={repair?.configured?'info':'warning'} message={repair?.reason || repairError || '正在核查已配置通道…'} description="先检查上游音频与人脸可见性。只有试拍仍不合格时，才考虑专用视频+音频口型修复；音轨对齐或画面不冻结不能替代嘴型验收。"/>
  </div>;
}
