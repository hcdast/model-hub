/** Shared wire contract. Keep this file free of server and browser dependencies. */
import type { MaasModelCapability } from '../common/interfaces/maas-capability.interface';
export type StudioStage = 'assets' | 'storyboard' | 'production' | 'delivery';
export type StudioNodeType = 'character' | 'scene' | 'prop' | 'image' | 'video' | 'voice' | 'audio' | 'text';
export interface StudioSettings { genre: string; style: string; ratio: '9:16' | '16:9' | '1:1'; episodeCount: number }
export interface StudioScript { text: string; revision: number; parsedRevision: number; versions: { revision: number; text: string; savedAt: string }[] }
export interface StudioMix { voiceVolume: number; originalVolume: number; musicVolume: number; musicNodeId?: string }
export interface StudioEpisode { id: string; title: string; script: StudioScript; mix: StudioMix }
export interface StudioReference { nodeId: string; purpose: 'identity' | 'space' | 'composition' | 'first-frame' | 'voice' | 'prop' }
export interface StudioVoiceProfile { description: string; configId?: string; parameters?: Record<string, unknown>; sampleNodeId?: string; approvedCandidateId?: string }
export interface StudioDirection { framing: 'close' | 'medium' | 'wide'; lighting: string; blocking: string; faceVisible: boolean }
export interface StudioQualityReview { fingerprint: string; composition: boolean; identity: boolean; motion: boolean; voice: boolean; lipSync: boolean; speechStart?: boolean; speechPause?: boolean; speechEnd?: boolean }
export interface StudioNode {
  id: string; type: StudioNodeType; name: string; description: string; episodeId?: string; shotId?: string;
  refs: StudioReference[]; selectedCandidateId?: string; version: number; needsReview: boolean;
  voiceProfile?: StudioVoiceProfile;
  assetView?: 'front' | 'side' | 'back' | 'face';
}
export interface StudioShot {
  id: string; episodeId: string; title: string; description: string; dialogue: string; speaker: string;
  duration: number; order: number; sourceLine?: number; scriptRevision: number; needsReview: boolean;
  imageNodeId: string; videoNodeId: string; voiceNodeId: string;
  speechMode?: 'dialogue' | 'voiceover' | 'silent'; visualMode?: 'motion' | 'still'; audioSource?: 'voice' | 'video';
  performanceReview?: string;
  direction?: StudioDirection; frameReview?: string; qualityReview?: StudioQualityReview;
  dialogueTrial?: boolean;
}
export interface StudioProject {
  id: string; title: string; revision: number; settings: StudioSettings; episodes: StudioEpisode[];
  nodes: StudioNode[]; shots: StudioShot[];
  layout: Record<string, { x: number; y: number }>; hidden: string[];
  createdAt: string; updatedAt: string;
}
export interface StudioParse {
  method?: 'format' | 'ai'; sourceFormat?: 'screenplay' | 'prose';
  title: string; episodes: { title: string; text: string; characters: { name: string; description: string; voiceDescription?: string }[];
    scenes: { name: string; description: string }[]; props: { name: string; description: string }[]; audio?: { name: string; description: string }[];
    shots: { title: string; description: string; dialogue: string; speaker: string; duration: number; sourceLine: number; characters: string[]; scene: string; direction?: StudioDirection }[] }[];
  warnings: string[];
}
export type StudioCommand =
  | { type: 'project.update'; title?: string; settings?: Partial<StudioSettings> }
  | { type: 'episode.add'; title: string }
  | { type: 'delivery.update'; episodeId: string; voiceVolume?: number; originalVolume?: number; musicVolume?: number; musicNodeId?: string }
  | { type: 'script.save'; episodeId: string; text: string; scriptRevision: number }
  | { type: 'node.add'; nodeType: StudioNodeType; episodeId: string; name: string; description?: string }
  | { type: 'node.update'; nodeId: string; name?: string; description?: string }
  | { type: 'node.references'; nodeId: string; refs: StudioReference[] }
  | { type: 'character.voice'; nodeId: string; description: string; configId?: string; parameters?: Record<string, unknown> }
  | { type: 'character.voice.approve'; nodeId: string }
  | { type: 'character.views'; nodeId: string }
  | { type: 'canvas.move'; positions: Record<string, { x: number; y: number }> }
  | { type: 'canvas.hide'; nodeId: string; hidden: boolean }
  | { type: 'shot.add'; episodeId: string; title: string; mediaNodeId?: string }
  | { type: 'shot.bind'; shotId: string; mediaNodeId: string }
  | { type: 'shot.update'; shotId: string; title?: string; description?: string; dialogue?: string; speaker?: string; duration?: number; speechMode?: StudioShot['speechMode']; visualMode?: StudioShot['visualMode']; audioSource?: StudioShot['audioSource']; direction?: StudioDirection }
  | { type: 'shot.frame.accept'; shotId: string }
  | { type: 'shot.trial.create'; shotId: string; dialogue: string; duration: number }
  | { type: 'shot.performance.accept'; shotId: string; checks?: Omit<StudioQualityReview, 'fingerprint'> }
  | { type: 'shot.order'; episodeId: string; shotIds: string[] }
  | { type: 'review.accept'; nodeIds: string[]; shotIds: string[] };
export interface StudioCandidate {
  id: string; projectId: string; nodeId: string; status: 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  url?: string; text?: string; error?: string; taskId?: string; inputFingerprint: string; createdAt: string;
  storageStatus?: 'pending' | 'ready' | 'failed'; storageError?: string;
  audioBinding?: { nodeId: string; candidateId: string };
  voiceBinding?: { characterId: string; sampleCandidateId: string };
}
export interface StudioModel { configId: string; modelId?: string; speechDrive?: boolean; name: string; type: string; provider?: string; available?: boolean; unavailableReason?: string; capability?: MaasModelCapability & { syncedAt: string }; params: { name: string; [key: string]: unknown }[] }
export interface StudioQuote {
  id: string; estimatedCost: number; expiresAt: string; modelName: string; warnings: string[];
  items: { nodeId: string; title: string; references: string[] }[];
}
export interface StudioAgentPlan {
  id: string; request: string; summary: string; targets: { id: string; label: string }[];
  commands: StudioCommand[]; generateNodeIds: string[]; fingerprint: string; expiresAt: string;
  status: 'preview' | 'applied';
}
export interface StudioView { project: StudioProject; candidates: StudioCandidate[]; pendingSubmissions?: { id: string; estimatedCost: number; canResume: boolean }[] }
export const STUDIO_STAGES: { id: StudioStage; label: string }[] = [
  { id: 'assets', label: '角色与场景' }, { id: 'storyboard', label: '分镜' },
  { id: 'production', label: '试拍与制作' }, { id: 'delivery', label: '成片' },
];
export const STUDIO_NODE_LABELS: Record<StudioNodeType, string> = { character: '角色', scene: '场景', prop: '道具', image: '画面', video: '视频', voice: '配音', audio: '音乐音效', text: '文字' };
export const DEFAULT_STUDIO_SETTINGS: StudioSettings = { genre: '悬疑', style: '电影写实', ratio: '9:16', episodeCount: 1 };
