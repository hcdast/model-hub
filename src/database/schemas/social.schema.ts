import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { MediaSnapshot, PostContent, PublishMode, SocialPlatform, TargetState, TARGET_STATES } from '../../social/social.types';

@Schema({ timestamps: true, collection: 'social_accounts' })
export class SocialAccount {
  @Prop({ required: true, unique: true }) id!: string;
  @Prop({ required: true, index: true }) ownerId!: string;
  @Prop({ required: true, enum: ['douyin', 'kuaishou'] }) platform!: SocialPlatform;
  @Prop({ required: true }) appId!: string;
  @Prop({ required: true }) openId!: string;
  @Prop({ required: true }) nickname!: string;
  @Prop() avatar?: string;
  @Prop({ default: '' }) remark!: string;
  @Prop({ type: [String], default: [] }) scopes!: string[];
  @Prop({ default: 'active', enum: ['active', 'needs_auth', 'revoked'] }) status!: string;
  @Prop({ default: false }) paused!: boolean;
  @Prop({ default: 1 }) authVersion!: number;
  @Prop() expiresAt?: Date;
  @Prop() refreshExpiresAt?: Date;
  @Prop() checkedAt?: Date;
  @Prop({ default: 'not_connected', enum: ['not_connected', 'active', 'needs_auth'] }) businessStatus!: string;
  @Prop({ type: [String], default: [] }) businessScopes!: string[];
  @Prop() businessExpiresAt?: Date;
  @Prop() businessCheckedAt?: Date;
}
export type SocialAccountDocument = HydratedDocument<SocialAccount>;
export const SocialAccountSchema = SchemaFactory.createForClass(SocialAccount);
// 解绑保留身份占位，避免未经审核的账号归属转移。
SocialAccountSchema.index({ platform: 1, appId: 1, openId: 1 }, { unique: true });
SocialAccountSchema.index({ ownerId: 1, status: 1 });

@Schema({ timestamps: true, collection: 'social_credentials' })
export class SocialCredential {
  @Prop({ required: true, unique: true }) accountId!: string;
  @Prop({ required: true, select: false }) encrypted!: string;
  @Prop({ required: true }) version!: number;
}
export type SocialCredentialDocument = HydratedDocument<SocialCredential>;
export const SocialCredentialSchema = SchemaFactory.createForClass(SocialCredential);

@Schema({ timestamps: true, collection: 'social_posts' })
export class SocialPost {
  @Prop({ required: true, unique: true }) id!: string;
  @Prop({ required: true }) ownerId!: string;
  @Prop({ default: 0 }) revision!: number;
  @Prop({ default: 'draft', enum: ['draft', 'confirmed'] }) status!: string;
  @Prop({ required: true, type: Object }) content!: PostContent;
  @Prop({ type: Array, default: [] }) media!: MediaSnapshot[];
  @Prop({ type: Object }) cover?: MediaSnapshot;
  @Prop({ type: Array, default: [] }) targets!: Array<{ id: string; accountId: string; platform: SocialPlatform; authVersion: number; mode: PublishMode; title: string; scheduledAt: Date; timezone: string }>;
  @Prop({ type: Array, default: [] }) draftTargets!: import('../../social/social.types').TargetInput[];
  @Prop() confirmationKey?: string;
  @Prop() confirmedAt?: Date;
  @Prop({ default: false }) projected!: boolean;
  createdAt?: Date;
}
export type SocialPostDocument = HydratedDocument<SocialPost>;
export const SocialPostSchema = SchemaFactory.createForClass(SocialPost);
SocialPostSchema.index({ ownerId: 1, createdAt: -1 });
SocialPostSchema.index({ ownerId: 1, confirmationKey: 1 }, { unique: true, partialFilterExpression: { confirmationKey: { $type: 'string' } } });

@Schema({ timestamps: true, collection: 'social_publish_targets' })
export class SocialPublishTarget {
  @Prop({ required: true, unique: true }) id!: string;
  @Prop({ required: true }) postId!: string;
  @Prop({ required: true }) ownerId!: string;
  @Prop({ required: true }) accountId!: string;
  @Prop({ required: true }) platform!: SocialPlatform;
  @Prop({ required: true }) authVersion!: number;
  @Prop({ required: true }) mode!: PublishMode;
  @Prop({ required: true }) title!: string;
  @Prop({ required: true }) scheduledAt!: Date;
  @Prop({ required: true }) timezone!: string;
  @Prop({ enum: TARGET_STATES, default: 'scheduled' }) status!: TargetState;
  @Prop({ default: 0 }) attempt!: number;
  @Prop({ default: false }) cancelled!: boolean;
  @Prop() leaseId?: string;
  @Prop() leaseUntil?: Date;
  @Prop() nextRunAt?: Date;
  @Prop() remoteId?: string;
  @Prop() shareId?: string;
  @Prop() shareExpiresAt?: Date;
  @Prop() remoteUrl?: string;
  @Prop() errorCode?: string;
  @Prop() errorMessage?: string;
  @Prop() publishedAt?: Date;
  @Prop() checkedAt?: Date;
  @Prop({ default: false }) notificationRead!: boolean;
  @Prop() notificationAt?: Date;
  @Prop({ default: 0 }) pollCount!: number;
  createdAt?: Date;
}
export type SocialPublishTargetDocument = HydratedDocument<SocialPublishTarget>;
export const SocialPublishTargetSchema = SchemaFactory.createForClass(SocialPublishTarget);
SocialPublishTargetSchema.index({ postId: 1, accountId: 1 }, { unique: true });
SocialPublishTargetSchema.index({ status: 1, nextRunAt: 1, leaseUntil: 1 });
SocialPublishTargetSchema.index({ ownerId: 1, createdAt: -1 });
SocialPublishTargetSchema.index({ accountId: 1, remoteId: 1 }, { unique: true, partialFilterExpression: { remoteId: { $type: 'string' } } });

@Schema({ timestamps: true, collection: 'social_publish_attempts' })
export class SocialPublishAttempt {
  @Prop({ required: true }) targetId!: string;
  @Prop({ required: true }) ownerId!: string;
  @Prop({ required: true }) stage!: string;
  @Prop({ required: true }) result!: string;
  @Prop() code?: string;
  @Prop() durationMs?: number;
}
export type SocialPublishAttemptDocument = HydratedDocument<SocialPublishAttempt>;
export const SocialPublishAttemptSchema = SchemaFactory.createForClass(SocialPublishAttempt);
SocialPublishAttemptSchema.index({ targetId: 1, createdAt: -1 });

@Schema({ timestamps: true, collection: 'social_metric_snapshots' })
export class SocialMetricSnapshot {
  @Prop({ required: true }) targetId!: string;
  @Prop({ required: true }) ownerId!: string;
  @Prop({ required: true }) platform!: SocialPlatform;
  @Prop({ required: true }) sampledAt!: Date;
  @Prop({ type: Object, required: true }) metrics!: Record<string, number | null>;
  @Prop({ default: 'platform-cumulative' }) basis!: string;
}
export type SocialMetricSnapshotDocument = HydratedDocument<SocialMetricSnapshot>;
export const SocialMetricSnapshotSchema = SchemaFactory.createForClass(SocialMetricSnapshot);
SocialMetricSnapshotSchema.index({ ownerId: 1, targetId: 1, sampledAt: -1 });

@Schema({ timestamps: true, collection: 'social_controls' })
export class SocialControl {
  @Prop({ required: true, unique: true }) key!: string;
  @Prop({ default: false }) paused!: boolean;
}
export type SocialControlDocument = HydratedDocument<SocialControl>;
export const SocialControlSchema = SchemaFactory.createForClass(SocialControl);
