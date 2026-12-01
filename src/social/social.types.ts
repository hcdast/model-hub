import { HttpException } from '@nestjs/common';

export const SOCIAL_PLATFORMS = ['douyin', 'kuaishou'] as const;
export type SocialPlatform = typeof SOCIAL_PLATFORMS[number];
// 对外创建前的状态屏障和用户确认必须多数派落盘，避免主节点切换回滚后重复投稿。
export const SOCIAL_DURABLE_WRITE = { writeConcern: { w: 'majority' as const, wtimeout: 10000 } };
export type PublishMode = 'direct' | 'platform_confirm';
export const TARGET_STATES = ['scheduled', 'preparing', 'uploading', 'submitting', 'processing', 'published', 'awaiting_confirmation', 'needs_auth', 'retryable', 'failed', 'rejected', 'cancelled', 'unknown', 'missed'] as const;
export type TargetState = typeof TARGET_STATES[number];
export interface SocialPlatformConfig {
  enabled?: boolean;
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  scopes?: string[];
  directPublish?: boolean;
  h5Publish?: boolean;
  queryEnabled?: boolean;
  /** 抖音经营数据使用独立凭证，不能把普通 OAuth token 传入经营接口。 */
  queryMode?: 'oauth' | 'business';
  businessTokenSecret?: string;
  webhookSecret?: string;
  paused?: boolean;
  /** 仅在确认接口能保留适用 AI 标识及声明时开启直接投稿。 */
  aiDirectPublishApproved?: boolean;
}
export interface SocialConfig {
  enabled?: boolean;
  publicUrl?: string;
  activeKeyId?: string;
  encryptionKeys?: Record<string, string>;
  platforms?: Partial<Record<SocialPlatform, SocialPlatformConfig>>;
  mediaHosts?: string[];
  maxMediaBytes?: number;
  maxAccounts?: number;
  maxDailyPosts?: number;
  lateWindowMinutes?: number;
  /** 未配置时保留全量模式；白名单模式下用户或已有账号命中任一范围即可发布。 */
  rollout?: { mode: 'all' | 'allowlist'; ownerIds?: string[]; accountIds?: string[] };
  monitoring?: { backlogMinutes?: number; authExpiryHours?: number; cooldownMinutes?: number };
}
export interface TokenGrant {
  accessToken: string; refreshToken?: string; openId?: string;
  expiresIn: number; refreshExpiresIn?: number; scopes?: string[];
}
export interface BusinessGrant {
  token: string; refreshToken?: string; expiresIn: number; refreshExpiresIn?: number;
}
export interface MediaSnapshot {
  id: string; url: string; kind: 'image' | 'video'; mimeType: string;
  name: string; sha256: string; size: number; width: number; height: number;
  seconds?: number; workflowId?: string; runId?: string; nodeId?: string;
  aiGenerated?: boolean;
}
export interface PostContent {
  title: string; assetIds: string[]; coverAssetId?: string;
  aiGenerated: boolean; rightsConfirmed: boolean; aiLabelConfirmed: boolean;
  source?: { kind: 'workflow' | 'short-drama'; id: string; revision?: number };
}
export interface TargetInput {
  accountId: string; mode: PublishMode; title: string; scheduledAt?: string; timezone: string;
}
export class SocialError extends HttpException {
  constructor(public readonly kind: 'auth' | 'retryable' | 'invalid' | 'unknown', public readonly code: string, message: string) {
    super(message, kind === 'retryable' ? 503 : kind === 'invalid' ? 422 : 409);
  }
}
export function safeSocialError(error: unknown): SocialError {
  return error instanceof SocialError ? error : new SocialError('retryable', 'SERVICE_UNAVAILABLE', '平台暂时不可用，请稍后再试');
}
export function grantScopes(value: unknown): string[] | undefined {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  return typeof value === 'string' ? value.split(/[,\s]+/).filter(Boolean) : undefined;
}
export function numberMetric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}
