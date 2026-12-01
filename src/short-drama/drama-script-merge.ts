import type { DramaPlan } from './drama.types';

export type ScriptAdoption = { mode: 'story'|'episode'|'append'|'replace'; shots: string[] };
/** Appending never replaces existing roles, shot IDs or selected media. */
export function adoptScript(original: DramaPlan, incoming: DramaPlan, choice: ScriptAdoption): {plan:DramaPlan;impact:string[]} {
  if (choice.mode === 'episode') {
    const characters = [...original.characters], scenes = [...original.scenes];
    const remap = (source: DramaPlan['characters'], library: DramaPlan['characters'], sourceId: string) => {
      const role = source.find(r => r.id === sourceId);
      if (!role) throw new Error('镜头引用的角色或场景不存在');
      const existing = library.find(r => r.name.trim() === role.name.trim());
      if (existing) return existing.id;
      if (library.length >= 8) throw new Error('全剧角色或场景库最多 8 个，请合并同一人物或删减无关角色');
      library.push({ ...role }); return role.id;
    };
    incoming.characters.forEach(r => remap(incoming.characters, characters, r.id));
    incoming.scenes.forEach(r => remap(incoming.scenes, scenes, r.id));
    const shots = incoming.shots.map(s => ({ ...s,
      characterIds: s.characterIds.map(id => remap(incoming.characters, characters, id)),
      sceneId: s.sceneId ? remap(incoming.scenes, scenes, s.sceneId) : undefined,
      speakerId: s.speakerId ? remap(incoming.characters, characters, s.speakerId) : undefined }));
    return { plan: { ...original, story: incoming.story, characters, scenes, shots,
      styleDescription: original.styleDescription || incoming.styleDescription,
      storyConfirmed: true, castConfirmed: false, storyboardConfirmed: false, step: 1 },
      impact: [`采用本集整理后的剧情和 ${shots.length} 个分镜，并自动整理关联角色和场景。`, '同名角色和场景复用全剧设定、参考图与音色；新增人物加入全剧角色库。', '本集原选片保留在候选历史中，其他集的剧情与分镜保留。'] };
  }
  if (choice.mode === 'story') return { plan: { ...original, title: incoming.title, story: incoming.story,
    storyConfirmed: false, castConfirmed: false, storyboardConfirmed: false, step: 0 },
    impact: ['只更新标题和故事文字；原角色、镜头、选片与配乐保留。', '故事修改后需要重新确认制作阶段。'] };
  if (choice.mode === 'replace') {
    const settings = { ...original.settings }; delete settings.music;
    return { plan: { ...incoming, production: original.production, frame: original.frame, guide: original.guide, settings,
      storyConfirmed: false, castConfirmed: false, storyboardConfirmed: false, step: 0 },
      impact: [`替换 ${original.shots.length} 个原镜头为 ${incoming.shots.length} 个新镜头，同时更新故事、角色和场景。`, '清除当前选片和配乐引用；已有候选与成片文件保留，可通过草稿历史恢复原计划。'] };
  }
  const selected = incoming.shots.filter(s => choice.shots.includes(s.id));
  if (!selected.length) throw new Error('请至少勾选一个要追加的镜头');
  if (original.shots.length + selected.length > 24) throw new Error('追加后超过 24 个镜头，请减少勾选范围');
  if ([...original.shots, ...selected].reduce((n,s) => n+s.duration,0) > 180) throw new Error('追加后超过 180 秒，请减少勾选范围');
  if (selected.some(s => original.shots.some(old => old.id === s.id))) throw new Error('镜头标识重复，请重新打开剧本预览');
  const characters = [...original.characters], scenes = [...original.scenes], reused = new Set<string>();
  const mapRole = (id: string, kind: 'character'|'scene') => {
    const source = (kind === 'character' ? incoming.characters : incoming.scenes).find(r => r.id === id);
    if (!source) throw new Error('所选镜头引用了不存在的角色或场景');
    const list = kind === 'character' ? characters : scenes;
    const existing = list.find(r => r.name === source.name);
    if (existing) { if (existing.description !== source.description) reused.add(source.name); return existing.id; }
    if (list.length >= 8) throw new Error('追加后角色或场景超过 8 个，请减少勾选范围');
    list.push({ id: source.id, name: source.name, description: source.description }); return source.id;
  };
  const appended = selected.map(s => ({ id: s.id, title: s.title, description: s.description, narration: s.narration, duration: s.duration,
    shotSize: s.shotSize, cameraAngle: s.cameraAngle, cameraMovement: s.cameraMovement, soundEffects: s.soundEffects,
    speakerId: s.speakerId ? mapRole(s.speakerId,'character') : undefined,
    characterIds: s.characterIds.map(id => mapRole(id,'character')), sceneId: s.sceneId ? mapRole(s.sceneId,'scene') : undefined }));
  const addedRoles = characters.length + scenes.length - original.characters.length - original.scenes.length;
  return { plan: { ...original, characters, scenes, shots: [...original.shots,...appended],
    castConfirmed: addedRoles ? false : original.castConfirmed, storyboardConfirmed: false, step: addedRoles ? 1 : 2 },
    impact: [`追加 ${selected.length} 个勾选镜头；原 ${original.shots.length} 个镜头及选片、故事和配乐保留。`,
      `只补入关联的新角色或场景 ${addedRoles} 项，追加镜头尚无选片，不自动生成。`,
      ...(reused.size ? [`同名角色或场景沿用原设定：${[...reused].join('、')}，不会覆盖已有外貌或环境。`] : [])] };
}
