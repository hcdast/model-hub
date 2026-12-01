import { portalApi } from './auth-api';
import type { StudioAgentPlan, StudioCandidate, StudioCommand, StudioModel, StudioParse, StudioProject, StudioQuote, StudioSettings, StudioView } from '../../../src/drama-studio/studio.types';
export type { StudioAgentPlan, StudioCandidate, StudioCommand, StudioModel, StudioParse, StudioProject, StudioQuote, StudioSettings, StudioView };
export interface StudioSummary { id: string; title: string; episodeCount: number; shotCount: number; updatedAt: string }
export interface StudioVoice { id: string; name: string; preview?: string; locale?: string; language?: string; model: string; gender?: string; age: string[]; style: string[]; scenario: string[] }
export interface StudioDraft { id: string; source: string; settings: StudioSettings; parsed: StudioParse }
export interface StudioExport { id: string; episodeId: string; revision: number; title: string; status: string; progress: number; url?: string; srt?: string; error?: string; fingerprint?: string }
const base = '/drama-studio';
function unwrap<T>(body: unknown): T { const envelope = body as { code: number; data: T; message?: string }; if (envelope.code !== 0) throw new Error(envelope.message || '短剧接口请求失败'); return envelope.data; }
async function get<T>(path: string): Promise<T> { return unwrap<T>(await portalApi.get(base + path)); }
async function post<T>(path: string, body: unknown = {}, timeout?: number): Promise<T> { return unwrap<T>(await portalApi.post(base + path, body, timeout ? { timeout } : undefined)); }
export const studioApi = {
  voices: (configId: string, page = 1, filters: Record<string, string> = {}) => get<{ items: StudioVoice[]; page: number; hasMore: boolean }>(`/models/${encodeURIComponent(configId)}/voices?${new URLSearchParams({ page: String(page), ...filters })}`),
  list: () => get<StudioSummary[]>('/projects'), models: (types?: string[]) => get<StudioModel[]>('/models' + (types?.length ? `?types=${encodeURIComponent(types.join(','))}` : '')),
  capabilities: () => get<{ mp4: boolean; reason?: string }>('/capabilities'),
  create: (title: string, settings: StudioSettings) => post<StudioProject>('/projects', { title, settings }),
  draft: (source: string, settings: StudioSettings, title = '') => post<StudioDraft>('/drafts', { source, settings, title }),
  fromDraft: (id: string) => post<StudioProject>(`/drafts/${id}/project`),
  get: (id: string) => get<StudioView>(`/projects/${id}`),
  media: async (id: string, candidateId: string) => await portalApi.get(`${base}/projects/${id}/candidates/${candidateId}/media`, { responseType: 'blob' }) as unknown as Blob,
  archive: (id: string, candidateId: string) => post<StudioView>(`/projects/${id}/candidates/${candidateId}/archive`, {}, 180000),
  commands: (id: string, revision: number, commands: StudioCommand[]) => post<StudioProject>(`/projects/${id}/commands`, { revision, commands }),
  quote: (id: string, nodeIds: string[], configId: string, parameters: Record<string, unknown>) => post<StudioQuote>(`/projects/${id}/quotes`, { nodeIds, configId, parameters }, 180000),
  textQuote: (body: { planningId?: string; mode: 'idea' | 'agent' | 'analysis'; configId: string; request: string; settings: StudioSettings; projectId?: string; episodeId?: string; selected?: string[]; parameters: Record<string, unknown> }) => post<StudioQuote>('/text-quotes', body),
  confirm: (id: string) => post<{ quoteId: string; candidateIds: string[] }>(`/quotes/${id}/confirm`, {}, 180000),
  quoteResult: (id: string) => get<{ status: string; candidates: StudioCandidate[]; plan?: StudioAgentPlan; draft?: StudioDraft }>(`/quotes/${id}`),
  adopt: (id: string, revision: number, nodeId: string, candidateId: string, acceptStale = false) => post<StudioProject>(`/projects/${id}/adopt`, { revision, nodeId, candidateId, acceptStale }),
  cancel: (id: string, candidateId: string) => post<StudioView>(`/projects/${id}/candidates/${candidateId}/cancel`),
  upload: (id: string, revision: number, nodeId: string, file: File) => { const form = new FormData(); form.set('file', file); form.set('revision', String(revision)); form.set('nodeId', nodeId); return post<StudioView>(`/projects/${id}/upload`, form); },
  agent: (id: string, episodeId: string, selected: string[], request: string) => post<{ needsModel?: boolean; planningId?: string; plan?: StudioAgentPlan }>(`/projects/${id}/agent`, { episodeId, selected, request }),
  applyAgent: (id: string, planId: string) => post<{ project: StudioProject; generateNodeIds: string[] }>(`/projects/${id}/agent/apply`, { planId }),
  parseEpisode: (id: string, episodeId: string) => post<StudioDraft>(`/projects/${id}/episodes/${episodeId}/parse`),
  applyEpisode: (id: string, episodeId: string, revision: number, draftId: string) => post<StudioProject>(`/projects/${id}/episodes/${episodeId}/draft`, { revision, draftId }),
  exports: (id: string) => get<StudioExport[]>(`/projects/${id}/exports`),
  lipSyncStatus: () => get<{configured:boolean;models:string[];reason:string}>('/lip-sync-status'),
  export: (id: string, revision: number, episodeId: string, requestId: string, mode: 'preview' | 'final' = 'final') => post<StudioExport>(`/projects/${id}/exports`, { revision, episodeId, requestId, mode }),
};
