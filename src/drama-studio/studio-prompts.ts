import type { StudioNode, StudioProject, StudioShot } from './studio.types';
import { speechMode } from './studio-quality';

/** Legacy asset prose may contain instructions for shooting an asset card, not a scene. */
export function identityFacts(description: string) {
  return description.split(/[。；;\n，,]/).filter(s => !/背景|无人物|不出现|无文字|无水印|单人半身|双手自然下垂|人物设定参考|角色参考|单颗石子置于|单幅|三视图|柔和自然光|单独展示|全身|半身|构图|景别|棚光|棚拍/.test(s)).join('；');
}
export function defaultDirection(shot: Pick<StudioShot, 'dialogue' | 'speaker' | 'description'>) {
  const talking = speechMode(shot as StudioShot) === 'dialogue';
  return { framing: talking ? 'medium' as const : 'wide' as const, lighting: '', blocking: '', faceVisible: talking };
}
export function productionPrompt(p: StudioProject, n: StudioNode) {
  const shot = p.shots.find(s => s.id === n.shotId), mode = shot && speechMode(shot);
  if (n.type === 'voice') return shot?.dialogue || n.description;
  const base = `短剧${p.settings.style}，${p.settings.genre}。`;
  if (n.type === 'character') return base + `角色身份：${identityFacts(n.description)}。单一角色全身正面参考，头顶和鞋子完整可见，服装清楚，中性背景，无文字无水印。此图用于角色身份参考。`;
  if (n.assetView) return base + `${n.description}。参考图仅提取同一角色身份、发型与服装；单幅单人，不生成拼板，不复制参考的背景、构图或光影。`;
  if (!shot) return base + n.description;
  const direction = shot.direction || defaultDirection(shot);
  const sceneAction = (value: string) => direction.framing === 'wide' ? value : value.split(/[。；;\n，,]/).filter(v=>! /全身|全景|远景|脚部|脚底|鞋子|地面道具/.test(v)).join('，');
  const refs = n.refs.filter(r => r.purpose !== 'voice').map((r, i) => {
    const a = p.nodes.find(a => a.id === r.nodeId)!;
    const rule = r.purpose === 'identity' ? `只提取人物身份、五官、发型、服装；忽略参考图的背景、棚拍光线、姿态与景别。身份事实：${identityFacts(a.description)}`
      : r.purpose === 'space' ? '决定场景空间、透视、时间、天气和环境光照；允许本镜人物自然进入，不继承空场景的无人要求'
      : r.purpose === 'prop' ? `只参考道具外观与真实尺寸，不复制其展示背景，不放大道具。设定：${identityFacts(a.description)}`
      : r.purpose === 'first-frame' ? '作为已经融合好的连续镜头首帧；保持人物、环境、位置和光影一致' : '仅参考构图关系';
    return `图${i + 1}（${a.name}）：${rule}`;
  }).join('。');
  const framing = { close: '面部近景', medium: '胸部以上中近景', wide: '全景' }[direction.framing];
  const crop = direction.framing === 'wide' ? '可见的脚部接地并具有自然接触阴影，道具保持真实比例。' : direction.framing === 'close' ? '画面以面部为主体，清晰呈现嘴部，裁切到肩部；不展示腿脚、地面或地面道具。' : '人物头顶至胸部占画面主体，下沿裁切在胸部；不展示腰部以下、腿脚、地面或地面道具。';
  return `${base}镜头：${sceneAction(shot.description)}。${n.description !== shot.description ? sceneAction(n.description) : ''}。景别以本项为准，覆盖旧描述和参考构图：${framing}。${crop}${direction.lighting ? `环境光线：${direction.lighting}。` : ''}${direction.blocking ? `站位与动作：${sceneAction(direction.blocking)}。` : ''}人物与环境采用一致的光向、色温、曝光、透视与景深。${refs}。${n.type === 'image' ? '首帧为表演开始前的静止瞬间，人物嘴唇自然闭合，不露齿；不将对白或字幕绘入画面。' : mode === 'dialogue' ? `唯一说话人：${shot.speaker}。台词：${shot.dialogue}。从首帧起嘴部清晰可见，说完前保持脸部可见，避免边转身边说话。${shot.dialogueTrial ? '试拍固定镜头，不运镜、不转头，按音频完成起音、句中停顿及句末闭口。' : ''}` : '画中人物不配合画外音张嘴说话。'}${n.type === 'image' ? '单幅完整场景，不生成分镜拼板，不生成字幕或文字。' : `剪辑使用前${shot.duration}秒，表演与输入配音对齐，结束后自然停顿；不增加台词、字幕或音乐。`}`;
}
