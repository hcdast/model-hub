import { Button, Collapse, Input } from 'antd';
import type { DramaPlan } from '../../services/drama-api';
import { CHARACTER_CONSTRAINTS, TURNAROUND_PROMPT } from '../../../../src/short-drama/drama-direction';

export default function DramaDirectionSettings({ plan, change }: { plan: DramaPlan; change: (patch: Partial<DramaPlan>) => void }) {
  return <section className="sd-direction-settings" aria-label="全剧美术规范">
    <label>统一风格描述 · 全剧共用</label>
    <Input.TextArea aria-label="统一风格描述" value={plan.styleDescription || ''} rows={3} maxLength={3000} placeholder="自动拆解剧情时整理，也可填写：造型比例、色彩、材质、光影。角色和场景将共用这段规范。" onChange={e => change({ styleDescription: e.target.value })} />
    <p className="sd-note">自动拆解会补充空白描述；已有内容保留，可随时编辑。修改美术规范后，各集需要重新检查角色与分镜。</p>
    <Collapse items={[{ key: 'constraints', label: '角色生成规则与多视图模板', children: <>
      <label>角色限制模板</label><Input.TextArea aria-label="角色限制模板" rows={4} maxLength={3000} value={plan.characterConstraints ?? CHARACTER_CONSTRAINTS} onChange={e => change({ characterConstraints: e.target.value })} />
      <Button type="link" onClick={() => change({ characterConstraints: CHARACTER_CONSTRAINTS })}>恢复角色限制模板</Button>
      <label>多视图图生图模板</label><Input.TextArea aria-label="多视图模板" rows={4} maxLength={3000} value={plan.turnaroundPrompt ?? TURNAROUND_PROMPT} onChange={e => change({ turnaroundPrompt: e.target.value })} />
      <p className="sd-note">默认按参考图生成正面、四分之三侧面、背面和胸像特写，横排在同一张图中。</p>
      <Button type="link" onClick={() => change({ turnaroundPrompt: TURNAROUND_PROMPT })}>恢复多视图模板</Button>
    </> }]} />
  </section>;
}
