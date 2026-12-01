import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongoSchema } from 'mongoose';
import { StudioProject } from './studio.types';

@Schema({ collection: 'drama_studio_projects', timestamps: true, versionKey: false, minimize: false })
export class StudioProjectRecord {
  @Prop({ required: true, unique: true }) id!: string;
  @Prop({ required: true, index: true }) ownerId!: string;
  @Prop({ required: true, default: 0 }) revision!: number;
  @Prop({ type: MongoSchema.Types.Mixed, required: true }) data!: StudioProject;
  @Prop({ type: [String], default: [] }) appliedPlans!: string[];
}
export const StudioProjectSchema = SchemaFactory.createForClass(StudioProjectRecord);
StudioProjectSchema.index({ ownerId: 1, updatedAt: -1 });

/** Private durable records for draft / quote / candidate / agent / export. Never return raw records. */
@Schema({ collection: 'drama_studio_records', timestamps: true, versionKey: false, minimize: false })
export class StudioRecord {
  @Prop({ required: true, unique: true }) id!: string;
  @Prop({ required: true, index: true }) ownerId!: string;
  @Prop({ required: true }) kind!: 'draft' | 'quote' | 'candidate' | 'agent' | 'export';
  @Prop({ index: true }) projectId?: string;
  @Prop({ required: true }) status!: string;
  @Prop({ type: MongoSchema.Types.Mixed, default: {} }) data!: any;
  @Prop({ select: false }) billingKey?: string;
  @Prop() leaseUntil?: Date;
}
export const StudioRecordSchema = SchemaFactory.createForClass(StudioRecord);
StudioRecordSchema.index({ ownerId: 1, projectId: 1, kind: 1 });
