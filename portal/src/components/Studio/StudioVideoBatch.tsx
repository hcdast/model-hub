import { Button } from 'antd';
import type { StudioCandidate, StudioProject } from '../../services/studio-api';
import { frameIssue,trialIssue } from '../../../../src/drama-studio/studio-quality';

export default function StudioVideoBatch({ project, episodeId, candidates, busy, onGenerate }: { project: StudioProject; episodeId: string; candidates: StudioCandidate[]; busy: boolean; onGenerate: (ids: string[]) => void }) {
  const remaining = project.shots.filter(s => s.episodeId === episodeId && s.visualMode !== 'still').sort((a, b) => a.order - b.order).filter(s => {
    const node = project.nodes.find(n => n.id === s.videoNodeId);
    return node && !node.selectedCandidateId && !candidates.some(c => c.nodeId === node.id && (['pending', 'running'].includes(c.status) || c.status === 'succeeded'));
  });
  const ready = remaining.filter(s=>!frameIssue(project,s)&&!trialIssue(project,s)), next=ready.slice(0,4);
  return <Button size="small" disabled={busy || !next.length} onClick={() => onGenerate(next.map(s => s.videoNodeId))} title="仅制作首帧已确认且对白试拍已通过的镜头，每批最多4镜；跳过制作中和已有候选的镜头。">批量制作视频（可制作{ready.length}镜 / 被前置检查阻止{remaining.length-ready.length}镜）</Button>;
}
