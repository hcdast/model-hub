import api from './auth-api';
export interface SocialCapabilities {
  platform: 'douyin' | 'kuaishou'; configured: boolean; active: boolean;
  directVideo: boolean; platformConfirm: boolean; query: boolean; aiDirect: boolean; reason: string;
  queryMode?: 'oauth' | 'business'; businessConnect?: boolean;
}
export interface SocialAccount {
  id: string; platform: 'douyin' | 'kuaishou'; nickname: string; avatar?: string; remark: string;
  scopes: string[]; status: string; paused: boolean; expiresAt?: string; capabilities: SocialCapabilities;
  businessStatus?: string; businessScopes?: string[]; businessExpiresAt?: string;
}
export interface SocialContent {
  title: string; assetIds: string[]; coverAssetId?: string; aiGenerated: boolean; rightsConfirmed: boolean; aiLabelConfirmed: boolean;
  source?: { kind: 'workflow' | 'short-drama'; id: string; revision?: number };
}
export interface SocialTargetInput { accountId: string; mode: 'direct' | 'platform_confirm'; title: string; scheduledAt?: string; timezone: string }
export interface SocialTarget extends SocialTargetInput {
  id: string; platform: string; status: string; remoteId?: string; remoteUrl?: string; errorMessage?: string; scheduledAt: string;
}
export interface SocialPost {
  id: string; revision: number; status: string; content: SocialContent; targets: SocialTarget[];
  createdAt: string; draftTargets?: SocialTargetInput[]; media: Array<{ id: string; name: string; kind: string; url: string }>;
}
export interface Preflight { revision: number; ok: boolean; targets: Array<SocialTargetInput & { ok: boolean; error: string }>; media: Array<{ name: string; url: string; kind: string; width: number; height: number; seconds?: number }> }
export interface SocialAnalytics {
  id: string; title: string; platform: string; accountId: string; status: string; remoteUrl?: string;
  snapshot: { sampledAt: string; basis: string; metrics: Record<string, number | null> } | null;
}
interface Envelope<T> { code: number; data: T; message: string }
export interface SocialPage<T> { items: T[]; page: number; pageSize: number; total: number }
const base = '/social';
export const socialApi = {
  platforms: () => api.get<never, Envelope<SocialCapabilities[]>>(`${base}/platforms`),
  accounts: () => api.get<never, Envelope<SocialAccount[]>>(`${base}/accounts`),
  authorize: (platform: string, accountId?: string) => api.post<never, Envelope<{ url: string }>>(`${base}/accounts/${platform}/authorizations`, { accountId }),
  unbind: (id: string) => api.delete(`${base}/accounts/${encodeURIComponent(id)}`),
  remark: (id: string, remark: string) => api.patch(`${base}/accounts/${encodeURIComponent(id)}`, { remark }),
  connectBusiness: (id: string) => api.post(`${base}/accounts/${encodeURIComponent(id)}/business-connection`, {}, { timeout: 90000 }),
  list: (page = 1) => api.get<never, Envelope<SocialPage<SocialPost>>>(`${base}/posts`, { params: { page, pageSize: 20 } }),
  get: (id: string) => api.get<never, Envelope<SocialPost>>(`${base}/posts/${encodeURIComponent(id)}`),
  draft: (content: SocialContent, targets: SocialTargetInput[] = []) => api.post<never, Envelope<SocialPost>>(`${base}/posts`, { content, targets }),
  update: (id: string, revision: number, content: SocialContent, targets: SocialTargetInput[] = []) => api.patch<never, Envelope<SocialPost>>(`${base}/posts/${encodeURIComponent(id)}`, { revision, content, targets }),
  check: (post: SocialPost, targets: SocialTargetInput[]) => api.post<never, Envelope<Preflight>>(`${base}/posts/${post.id}/preflight`, { revision: post.revision, targets }, { timeout: 180000 }),
  confirm: (post: SocialPost, targets: SocialTargetInput[], key: string) => api.post<never, Envelope<SocialPost>>(`${base}/posts/${post.id}/confirm`, { revision: post.revision, targets, accepted: true }, { headers: { 'Idempotency-Key': key }, timeout: 600000 }),
  cancel: (id: string) => api.post(`${base}/targets/${encodeURIComponent(id)}/cancel`),
  retry: (id: string) => api.post(`${base}/targets/${encodeURIComponent(id)}/retry`),
  resync: (id: string) => api.post(`${base}/targets/${encodeURIComponent(id)}/resync`),
  link: (id: string) => api.post<never, Envelope<{ url: string; expiresAt: string }>>(`${base}/targets/${encodeURIComponent(id)}/platform-link`, {}, { timeout: 180000 }),
  resolve: (id: string, remoteId: string) => api.post(`${base}/targets/${encodeURIComponent(id)}/resolve`, { remoteId }),
  details: (id: string) => api.get<never, Envelope<{ attempts: Array<{ stage: string; result: string; code?: string; createdAt: string }> }>>(`${base}/targets/${encodeURIComponent(id)}/details`),
  analytics: (page = 1) => api.get<never, Envelope<SocialPage<SocialAnalytics>>>(`${base}/analytics`, { params: { page, pageSize: 20 } }),
};
