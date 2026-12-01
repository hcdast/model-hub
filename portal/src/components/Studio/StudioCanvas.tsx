import StudioMedia from './StudioMedia';
import { memo, useEffect, useMemo, useState } from 'react';
import ReactFlow, { Background, Controls, Handle, MiniMap, Position, applyNodeChanges, useReactFlow, ReactFlowProvider } from 'reactflow';
import type { Node, NodeProps, OnNodesChange } from 'reactflow';
import { Button, Select, Tag } from 'antd';
import type { StudioCandidate, StudioCommand, StudioProject } from '../../services/studio-api';
import type { StudioNodeType, StudioStage } from '../../../../src/drama-studio/studio.types';
import { STUDIO_NODE_LABELS } from '../../../../src/drama-studio/studio.types';
import 'reactflow/dist/style.css';
import { nodeLabel } from './studio-labels';

interface CanvasProps { project: StudioProject; candidates: StudioCandidate[]; episodeId: string; stage: StudioStage; selected: string[]; busy: boolean; onSelect: (ids: string[]) => void; onCommand: (commands: StudioCommand[]) => Promise<unknown>; onInspect: (id: string) => void; onGenerate: (ids: string[]) => void }
const MediaNode = memo(({ data, selected }: NodeProps) => <article className={`studio-canvas-node ${selected ? 'selected' : ''}`}>
  <Handle type="target" position={Position.Left} /><div className="studio-node-heading"><span>{STUDIO_NODE_LABELS[data.node.type as StudioNodeType]}</span><small>{data.node.needsReview ? '待复核' : data.current ? '已选用' : '待制作'}</small></div>
  <div className="studio-node-media">{data.current?.url ? <StudioMedia candidate={data.current} kind={['character', 'scene', 'prop', 'image'].includes(data.node.type) ? 'image' : data.node.type === 'video' ? 'video' : 'audio'} name={data.node.name} /> : <span>{data.node.name.slice(0, 1)}</span>}</div>
  <h3>{data.label}</h3><p>{data.description || '补充设定后，上传素材或生成候选'}</p>
  <div className="studio-node-footer"><small>{data.count} 份候选 {data.running ? '· 制作中' : ''}</small><button className="nodrag" onClick={() => data.inspect(data.node.id)}>编辑与候选 ↗</button></div><Handle type="source" position={Position.Right} />
</article>);
const nodeTypes = { studioMedia: MediaNode };
function Inner(props: CanvasProps) {
  const { project: p, episodeId, stage, candidates, selected, onCommand, onSelect, onInspect, onGenerate, busy } = props;
  const [all, setAll] = useState(false), [nodes, setNodes] = useState<Node[]>([]), [menu, setMenu] = useState<{ x: number; y: number }>();
  const flow = useReactFlow();
  const visible = useMemo(() => p.nodes.filter(n => (!n.episodeId || n.episodeId === episodeId) && !p.hidden.includes(n.id) && (all || !n.episodeId || stage === 'assets' && ['image', 'text'].includes(n.type) && !n.shotId || stage === 'storyboard' && ['image', 'text'].includes(n.type) || ['production', 'delivery'].includes(stage))), [p, episodeId, stage, all]);
  useEffect(() => { setNodes(visible.map(n => { const shot = p.shots.find(s => s.id === n.shotId); return { id: n.id, type: 'studioMedia', position: p.layout[n.id] || { x: 0, y: 0 }, selected: selected.includes(n.id), data: { node: n, label: nodeLabel(p, n.id), current: candidates.find(c => c.id === n.selectedCandidateId), count: candidates.filter(c => c.nodeId === n.id).length, running: candidates.some(c => c.nodeId === n.id && ['pending', 'running'].includes(c.status)), description: shot?.description || n.description, inspect: onInspect } }; })); }, [visible, p, candidates, selected, onInspect]);
  const ids = new Set(visible.map(n => n.id));
  const edges = visible.flatMap(n => n.refs.filter(r => ids.has(r.nodeId)).map(r => ({ id: `${r.nodeId}:${n.id}`, source: r.nodeId, target: n.id, label: ({ identity: '角色', space: '场景', composition: '构图', 'first-frame': '首帧', voice: '声音', prop: '道具' })[r.purpose], style: { stroke: '#8471ad', strokeWidth: 1.4 }, labelStyle: { fill: '#bbb2d2', fontSize: 10 }, labelBgStyle: { fill: '#191821' } })));
  const changes: OnNodesChange = values => setNodes(previous => applyNodeChanges(values, previous));
  function add(type: StudioNodeType) { setMenu(undefined); void onCommand([{ type: 'node.add', nodeType: type, name: `新建${STUDIO_NODE_LABELS[type]}`, episodeId }]); }
  function arrange() { const positions = Object.fromEntries(visible.map((n, i) => [n.id, { x: i % 4 * 300, y: Math.floor(i / 4) * 340 }])); void onCommand([{ type: 'canvas.move', positions }]).then(() => requestAnimationFrame(() => void flow.fitView({ padding: 0.12, duration: 250 }))); }
  return <div className="studio-canvas" data-testid="studio-canvas">
    <div className="studio-canvas-toolbar"><Select<string> aria-label="新建节点" value={undefined} placeholder="＋ 创建节点" disabled={busy} options={Object.entries(STUDIO_NODE_LABELS).map(([value, label]) => ({ value, label }))} onChange={value => add(value as StudioNodeType)} /><Button disabled={busy || !visible.length} onClick={arrange}>整理画布</Button><Button onClick={() => void flow.fitView({ padding: .15, duration: 200 })}>适合画布</Button><Button type={all ? 'primary' : 'default'} onClick={() => setAll(v => !v)}>{all ? '查看当前阶段' : '查看全部节点'}</Button><small>Ctrl / ⌘ 点击多选 · 移动仅调整排版</small></div>
    <ReactFlow style={{ height: 'calc(100% - 140px)', top: 76 }} nodeDragThreshold={5} nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={changes} onNodeDragStop={(_, n) => { const before = p.layout[n.id]; if (!before || before.x !== n.position.x || before.y !== n.position.y) void onCommand([{ type: 'canvas.move', positions: { [n.id]: n.position } }]); }} onNodeClick={(event, n) => onSelect(event.ctrlKey || event.metaKey || event.shiftKey ? selected.includes(n.id) ? selected.filter(id => id !== n.id) : [...selected, n.id] : [n.id])} onNodeDoubleClick={(_, n) => onInspect(n.id)} onPaneClick={() => { onSelect([]); setMenu(undefined); }} onPaneContextMenu={event => { event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); setMenu({ x: event.clientX - rect.left, y: event.clientY - rect.top }); }} nodesDraggable={!busy} nodesConnectable={false} deleteKeyCode={null} minZoom={.15} maxZoom={1.5} fitView fitViewOptions={{ padding: .12 }} proOptions={{ hideAttribution: true }}>
      <Background color="#45414d" gap={22} size={1} /><Controls showInteractive={false} /><MiniMap nodeColor="#665385" maskColor="rgba(12,12,17,.65)" pannable zoomable />
    </ReactFlow>
    {!visible.length && <div className="studio-canvas-empty"><h2>{p.nodes.length ? '这个阶段还没有节点' : '选择起点，开始短剧创作'}</h2><p>创建节点，自由排布。需要制作镜头时，再加入本集分镜。</p><div><section><h3>角色与场景</h3>{(['character', 'scene', 'prop'] as const).map(type => <Button key={type} disabled={busy} onClick={() => add(type)}>＋ 创建{STUDIO_NODE_LABELS[type]}</Button>)}</section><section><h3>素材与镜头</h3>{(['image', 'video', 'audio', 'text'] as const).map(type => <Button key={type} disabled={busy} onClick={() => add(type)}>＋ {STUDIO_NODE_LABELS[type]}</Button>)}<Button disabled={busy} onClick={() => void onCommand([{ type: 'shot.add', episodeId, title: `镜头 ${p.shots.filter(s => s.episodeId === episodeId).length + 1}` }])}>＋ 创建分镜</Button></section></div><small>右键画布可创建节点，也可以在底部向 Agent 描述调整要求</small></div>}
    {selected.length > 0 && <div className="studio-selection-bar"><Tag>已选 {selected.length} 项</Tag><Button size="small" disabled={busy || selected.length !== 1} onClick={() => onInspect(selected[0])}>属性与候选</Button><Button size="small" type="primary" disabled={busy} onClick={() => onGenerate(selected)}>生成候选</Button><Button size="small" disabled={busy} onClick={() => void onCommand(selected.map(nodeId => ({ type: 'canvas.hide', nodeId, hidden: true })))}>从画布隐藏</Button></div>}
    {menu && <div className="studio-canvas-menu" style={{ left: Math.min(menu.x, 600), top: Math.min(menu.y, 450) }}>{Object.entries(STUDIO_NODE_LABELS).map(([type, label]) => <button key={type} onClick={() => add(type as StudioNodeType)}>＋ 创建{label}</button>)}</div>}
  </div>;
}
export default function StudioCanvas(props: CanvasProps) { return <ReactFlowProvider><Inner {...props} /></ReactFlowProvider>; }
