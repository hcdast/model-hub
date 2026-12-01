import { Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { InjectQueue, Process, Processor } from '@nestjs/bull';
import { Job, Queue } from 'bull';
import { Model } from 'mongoose';
import { StudioRecord } from './studio.schema';
import { WorkflowAssetService } from '../workflow/workflow-asset.service';
import { downloadDramaMedia, DramaMediaHttpError } from '../short-drama/drama-render.service';
import { dramaMediaMime } from '../short-drama/drama-media';

interface ArchiveJob { ownerId: string; projectId: string; candidateId: string }
/** Generated URLs are temporary inputs, never the sole durable copy of a paid result. */
@Injectable()
@Processor('drama-studio-archive')
export class StudioArchiveService {
  private readonly active = new Map<string, Promise<string>>();
  constructor(@InjectModel(StudioRecord.name) private readonly records: Model<StudioRecord>, private readonly assets: WorkflowAssetService, @InjectQueue('drama-studio-archive') private readonly queue: Queue<ArchiveJob>) {}

  async enqueue(record: StudioRecord) {
    if (record.status !== 'succeeded' || !record.data.url || record.data.assetId || record.data.archive?.url || !['image', 'video', 'audio'].includes(record.data.media)) return;
    await this.queue.add({ ownerId: record.ownerId, projectId: record.projectId!, candidateId: record.id }, { jobId: record.id, attempts: 3, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: 100, removeOnFail: 100 });
  }

  @Process({ concurrency: 2 })
  async process(job: Job<ArchiveJob>) {
    try { await this.ensure(job.data.ownerId, job.data.projectId, job.data.candidateId); }
    catch (e) { if (e instanceof DramaMediaHttpError && [401, 403, 404, 410].includes(e.status)) job.discard(); throw new Error('素材归档失败，请检查候选的保存状态'); }
  }

  async ensure(ownerId: string, projectId: string, candidateId: string): Promise<string> {
    const key = JSON.stringify([ownerId, projectId, candidateId]);
    if (this.active.has(key)) return this.active.get(key)!;
    const result = this.save(ownerId, projectId, candidateId);
    this.active.set(key, result);
    try { return await result; } finally { this.active.delete(key); }
  }

  private async save(ownerId: string, projectId: string, candidateId: string) {
    const filter = { ownerId, projectId, id: candidateId, kind: 'candidate' };
    const record = await this.records.findOne(filter).lean();
    if (!record || record.status !== 'succeeded' || !record.data.url || !['image', 'video', 'audio'].includes(record.data.media)) throw new NotFoundException('没有可归档的媒体结果');
    if (record.data.archive?.url) return record.data.archive.url as string;
    if (record.data.assetId) return record.data.url as string;
    try {
      const source = await this.assets.modelInputUrl(ownerId, record.data.url);
      const buffer = await downloadDramaMedia(source, 0, Date.now() + 120000);
      const mime = dramaMediaMime(buffer, record.data.media);
      const asset = await this.assets.upload(ownerId, { buffer, mimetype: mime, originalname: `candidate-${candidateId}.${mime.split('/')[1]}` }, 'drama-archive');
      // Keep the original result and all creative/voice bindings unchanged.
      await this.records.updateOne({ ...filter, 'data.archive.url': { $exists: false } }, { $set: { 'data.archive': { status: 'ready', url: asset.url, assetId: asset.id, savedAt: new Date().toISOString() } } });
      const current = await this.records.findOne(filter).lean();
      return current?.data.archive?.url || asset.url;
    } catch (e) {
      const error = e instanceof DramaMediaHttpError ? e.message : '素材尚未保存到平台，请重试；原始生成记录已保留';
      await this.records.updateOne({ ...filter, 'data.archive.url': { $exists: false } }, { $set: { 'data.archive.status': 'failed', 'data.archive.error': error } });
      if (e instanceof DramaMediaHttpError) throw e;
      throw new ServiceUnavailableException(error);
    }
  }

  async readable(ownerId: string, projectId: string, candidateId: string) {
    return this.assets.modelInputUrl(ownerId, await this.ensure(ownerId, projectId, candidateId));
  }
}
