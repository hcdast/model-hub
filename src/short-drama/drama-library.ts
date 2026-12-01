import type { DramaProject } from './drama.types';
import { dramaGuide } from './drama-guide';
import { resumeStep } from './drama-workspace';

/** Card data only. Full plans and media histories remain on the owned detail route. */
export function dramaLibraryEntry(project: DramaProject) {
  const guide = dramaGuide(project), action = guide.next.action;
  return {
    id: project.id, revision: project.revision, archived: project.archived, updatedAt: project.updatedAt,
    title: project.plan.title, style: project.plan.style, shotCount: project.plan.shots.length,
    episodeCount: (project.plan.episodes?.length || 0) + 1,
    coverUrl: project.candidates.find(candidate => candidate.id === project.plan.shots[0]?.image)?.url,
    running: project.candidates.filter(candidate => ['pending', 'running'].includes(candidate.status)).length,
    exports: project.candidates.filter(candidate => candidate.kind === 'export' && candidate.status === 'succeeded').length,
    nextTitle: guide.next.title, resumeStep: resumeStep(project),
    voice: !!('voice' in action && action.voice || 'kind' in action && action.kind === 'voice'),
    budget: project.budget,
  };
}

export type DramaLibraryItem = ReturnType<typeof dramaLibraryEntry>;
