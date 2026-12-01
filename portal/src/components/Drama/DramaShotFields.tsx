import { Input, Select } from 'antd';
import type { DramaPlan } from '../../services/drama-api';
import type { DramaShot } from '../../../../src/short-drama/drama.types';

export default function DramaShotFields({ plan, shot, update }: { plan: DramaPlan; shot: DramaShot; update: (patch: Partial<DramaShot>) => void }) {
  return <section className="sd-shot-direction" aria-label="分镜元素">
    <div className="sd-form-grid">{([
      ['shotSize','景别','如：中近景，人物正面'],
      ['cameraAngle','视角','如：平视，焦点在脸上'],
      ['cameraMovement','运镜','如：固定镜头，缓慢推近'],
    ] as const).map(([key,label,placeholder]) => <div key={key}><label>{label}</label><Input aria-label={label} value={shot[key] || ''} maxLength={1000} placeholder={placeholder} onChange={e => update({ [key]: e.target.value })} /></div>)}</div>
    <label>音效</label><Input.TextArea aria-label="分镜音效" value={shot.soundEffects || ''} rows={2} maxLength={1000} placeholder="如：极轻的风声，远处隐约车流" onChange={e => update({ soundEffects: e.target.value })} />
    <label>说话角色</label><Select aria-label="说话角色" allowClear placeholder="旁白（使用默认音色）" value={shot.speakerId} options={plan.characters.filter(r => shot.characterIds.includes(r.id)).map(r => ({ value: r.id, label: `${r.name}${r.voiceBinding ? ` · ${r.voiceBinding.name}` : ' · 未绑定音色'}` }))} onChange={speakerId => update({ speakerId })} />
    <p className="sd-note">画面内容、景别、视角、运镜、关联角色、场景名称、台词、音效分别保存；音效描述会进入视频生成提示词，实际音轨取决于视频模型能力。</p>
  </section>;
}
