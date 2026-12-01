import { Button } from 'antd';
import type { StudioCommand, StudioProject } from '../../services/studio-api';
import { speechMode } from '../../../../src/drama-studio/studio-quality';

export default function StudioMotionSetup({ project, episodeId, busy, command }: { project: StudioProject; episodeId: string; busy: boolean; command: (commands: StudioCommand[]) => Promise<unknown> }) {
  async function prepare() {
    const commands: StudioCommand[] = [];
    for (const s of project.shots.filter(s => s.episodeId === episodeId).sort((a,b) => a.order-b.order)) {
      const mode = speechMode(s), video = project.nodes.find(n => n.id === s.videoNodeId)!;
      const audioSource = mode === 'dialogue' ? 'video' : 'voice';
      const refs = [...video.refs.filter(r => !['first-frame', 'voice'].includes(r.purpose)), { nodeId: s.imageNodeId, purpose: 'first-frame' as const }, ...(mode === 'dialogue' ? [{ nodeId: s.voiceNodeId, purpose: 'voice' as const }] : [])];
      if (s.speechMode !== mode || s.visualMode !== 'motion' || s.audioSource !== audioSource) commands.push({ type: 'shot.update', shotId: s.id, speechMode: mode, visualMode: 'motion', audioSource });
      if (JSON.stringify(video.refs) !== JSON.stringify(refs)) commands.push({ type: 'node.references', nodeId: video.id, refs });
      if (commands.length >= 78) break;
    }
    if(commands.length) await command(commands);
  }
  return <Button disabled={busy || !project.shots.some(s => s.episodeId === episodeId)} onClick={() => void prepare()} title="关联首帧与出镜对白配音，保留其他参考；每次最多保存78项变更，可再次点击继续，已准备的镜头会跳过。只保存设置，不提交任务。">准备本集动态制作</Button>;
}
