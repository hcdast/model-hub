import { dramaPrompt } from './drama.service';
import { emptyDramaPlan } from './drama.types';
import { DRAMA_STYLE_GROUPS } from './drama-styles';
import { normalizeDramaPlan } from './drama-plan';

describe('Single-shot production prompts', () => {
  it.each(DRAMA_STYLE_GROUPS.flatMap(group => group.options))('preserves $value on save and uses its visual direction throughout production', style => {
    const plan = normalizeDramaPlan({ ...emptyDramaPlan(), style: style.value,
      characters: [{ id: 'c', name: '小雨', description: '短发，米色风衣' }],
      scenes: [{ id: 'place', name: '咖啡馆', description: '午后窗边' }],
      shots: [{ id: 's', title: '读信', description: '窗边拿着信', narration: '雨后，信来了。', duration: 5, characterIds: ['c'], sceneId: 'place' }],
    });
    expect(plan.style).toBe(style.value);
    for (const [kind, id] of [['character', 'c'], ['scene', 'place'], ['image', 's'], ['video', 's']] as const) {
      expect(dramaPrompt(plan, kind, id)).toContain(style.prompt);
    }
    expect(dramaPrompt(plan, 'script', 'project')).toContain(style.value);
    expect(dramaPrompt(plan, 'image', 's')).toContain('单一连续构图');
    expect(dramaPrompt(plan, 'voice', 's')).toBe('雨后，信来了。');
  });

  it('keeps the existing default and normalizes unsupported styles to it', () => {
    expect(emptyDramaPlan().style).toBe('绘本漫剧');
    expect(normalizeDramaPlan({ ...emptyDramaPlan(), style: 'unknown' }).style).toBe('绘本漫剧');
  });

  it('translates the comic product label into one visual frame without sending dialogue as image text', () => {
    const plan = {...emptyDramaPlan(),characters:[{id:'c',name:'小雨',description:'短发，米色风衣'}],shots:[{id:'s',title:'读信',description:'窗边拿着信',narration:'雨后，信来了。',duration:5,characterIds:['c']}]};
    const image = dramaPrompt(plan,'image','s');
    expect(image).toContain('绘本插画风格');
    expect(image).toContain('单一连续构图');
    expect(image).toContain('小雨：短发，米色风衣');
    expect(image).not.toContain('绘本漫剧');
    expect(image).not.toContain(plan.shots[0].narration);
    expect(dramaPrompt(plan,'video','s')).toContain('连续的单镜头视频');
    expect(dramaPrompt(plan,'voice','s')).toBe(plan.shots[0].narration);
  });
});
