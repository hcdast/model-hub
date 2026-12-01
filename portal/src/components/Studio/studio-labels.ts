import type { StudioProject } from '../../services/studio-api';

export function shotLabel(p: StudioProject, shotId?: string) {
  const shot = p.shots.find(s => s.id === shotId);
  if (!shot) return '';
  const episode = p.episodes.findIndex(e => e.id === shot.episodeId) + 1;
  const index = p.shots.filter(s => s.episodeId === shot.episodeId).sort((a, b) => a.order - b.order).findIndex(s => s.id === shot.id) + 1;
  return `${episode}-${index} ${shot.title}`;
}
export function nodeLabel(p: StudioProject, nodeId: string) {
  const node = p.nodes.find(n => n.id === nodeId);
  return node?.shotId ? shotLabel(p, node.shotId) : node?.name || '素材';
}
