import type { StudioNode, StudioProject } from './studio.types';

export function voiceCharacter(p: StudioProject, n: StudioNode) {
  if (n.type !== 'voice') return undefined;
  const speaker = p.shots.find(s => s.id === n.shotId)?.speaker;
  return p.nodes.find(a => a.type === 'character' && (a.voiceProfile?.sampleNodeId === n.id || a.name === speaker || n.refs.some(r => r.purpose === 'voice' && r.nodeId === a.id)));
}
export function voiceBrief(description: string) {
  const age = description.match(/\d{1,3}\s*岁/), known = [age?.[0], /老年|老人|年迈|[七八九]十|[6789]\d岁/.test(description) && '老年感', /青年|年轻/.test(description) && '青年感', /男性|男人|男生/.test(description) ? '男声' : /女性|女人|女生/.test(description) ? '女声' : '性别待确认', /慈祥|温和|平静/.test(description) && '温和沉稳'];
  return `${known.filter(Boolean).join('，')}；语言与口音请结合台词确认，保持自然对白，避免夸张播音腔。`;
}
/** Curated MiniMax system IDs verified against the official system voice list. No provider aliases. */
export const minimaxCastingVoices = [
  { id: 'Chinese (Mandarin)_Gentle_Senior', label: '普通话 · 温和长者', tags: '老年 老人 男声 温和 沉稳' },
  { id: 'Chinese (Mandarin)_Kind-hearted_Elder', label: '普通话 · 慈祥长者', tags: '老年 老人 温和' },
  { id: 'Chinese (Mandarin)_Humorous_Elder', label: '普通话 · 幽默长者', tags: '老年 老人 男声' },
  { id: 'Chinese (Mandarin)_Gentleman', label: '普通话 · 温润男声', tags: '男声 温和 沉稳' },
  { id: 'Chinese (Mandarin)_Gentle_Youth', label: '普通话 · 温柔青年', tags: '青年 年轻 男声' },
  { id: 'Chinese (Mandarin)_Mature_Woman', label: '普通话 · 成熟女声', tags: '女性 女声 成熟' },
  { id: 'Chinese (Mandarin)_Warm_Girl', label: '普通话 · 温暖少女', tags: '女性 女声 青年' },
];
export function castingOptions(modelId: string | undefined, description: string, allowed?: unknown[]) {
  if (!modelId?.startsWith('minimax/')) return [];
  if (/英语|英文|English|日语|韩语|粤语|Cantonese/.test(description) && !/普通话|中文|Mandarin/.test(description)) return [];
  const score = (tags: string) => tags.split(' ').filter(t => description.includes(t)).length;
  return minimaxCastingVoices.filter(v => !allowed || allowed.includes(v.id)).map(v => ({ ...v, score: score(v.tags) })).sort((a, b) => b.score - a.score);
}
