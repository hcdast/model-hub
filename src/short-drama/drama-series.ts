import type { DramaEpisode, DramaPlan } from './drama.types';

export const episodeFields = ['story', 'inputMode', 'duration', 'step', 'storyConfirmed', 'castConfirmed', 'storyboardConfirmed', 'shots', 'settings'] as const;
export function episodeSnapshot(plan: DramaPlan): DramaEpisode {
  const fields = Object.fromEntries(episodeFields.map(key => [key, structuredClone(plan[key])]));
  return { ...fields, id: plan.episodeId || 'episode-1', name: plan.episodeName || '第 1 集' } as DramaEpisode;
}
export function switchDramaEpisode(plan: DramaPlan, target: string): DramaPlan {
  if (target === (plan.episodeId || 'episode-1')) return plan;
  const episode = plan.episodes?.find(e => e.id === target);
  if (!episode) throw new Error('剧集不存在');
  const { id, name, ...fields } = episode;
  return { ...plan, ...structuredClone(fields), episodeId: id, episodeName: name,
    episodes: [...(plan.episodes || []).filter(e => e.id !== target), episodeSnapshot(plan)] };
}
export function addDramaEpisode(plan: DramaPlan, id: string): DramaPlan {
  if ((plan.episodes?.length || 0) >= 19) throw new Error('一部短剧最多 20 集');
  if (id === (plan.episodeId || 'episode-1') || plan.episodes?.some(e => e.id === id)) throw new Error('剧集 ID 不能重复');
  const settings = { ...plan.settings }; delete settings.music;
  return { ...plan, episodeId: id, episodeName: `第 ${(plan.episodes?.length || 0) + 2} 集`, story: '', shots: [], settings,
    step: 0, storyConfirmed: false, castConfirmed: false, storyboardConfirmed: false,
    episodes: [...(plan.episodes || []), episodeSnapshot(plan)] };
}
export function allEpisodePlans(plan: DramaPlan): DramaPlan[] {
  return [plan, ...(plan.episodes || []).map(({ id, name, ...episode }) => ({ ...plan, ...episode, episodeId: id, episodeName: name, episodes: undefined }))];
}
export function invalidateSharedCast(plan: DramaPlan): DramaPlan {
  return { ...plan, castConfirmed: false, storyboardConfirmed: false,
    episodes: plan.episodes?.map(e => ({ ...e, castConfirmed: false, storyboardConfirmed: false })) };
}
