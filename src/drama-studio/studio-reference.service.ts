import { BadRequestException, Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import type { MediaConstraints } from '../common/interfaces/param-definition.interface';
import { checkMediaRange, probeMedia } from '../metadata/media-input-validator.service';
import { downloadDramaMedia } from '../short-drama/drama-render.service';
import { WorkflowAssetService } from '../workflow/workflow-asset.service';
import { studioFfmpeg } from './studio-media-tools';

const execute = promisify(execFile);
export function referenceSize(width: number, height: number, media: MediaConstraints) {
  const maximum = (r?: { max?: number; exclusive?: boolean }) => r?.max === undefined ? Infinity : r.max - (r.exclusive ? 1 : 0);
  const scale = Math.min(1, maximum(media.width) / width, maximum(media.height) / height, maximum(media.resolution) / Math.max(width, height));
  const size = { width: Math.max(1, Math.floor(width * scale + 1e-8)), height: Math.max(1, Math.floor(height * scale + 1e-8)) };
  checkMediaRange(size.width, media.width, '参考图宽度'); checkMediaRange(size.height, media.height, '参考图高度');
  checkMediaRange(Math.min(size.width, size.height), media.resolution && { min: media.resolution.min }, '参考图短边');
  checkMediaRange(size.width / size.height, media.aspectRatio, '参考图宽高比');
  return size;
}

/** Keep the selected original; only the model input receives a bounded, proportional copy. */
@Injectable()
export class StudioReferenceService {
  private readonly cache = new Map<string, { expires: number; result: Promise<string> }>();
  protected download = downloadDramaMedia;
  constructor(private readonly assets: WorkflowAssetService) {}
  async prepareAudio(ownerId: string, url: string, duration: number, media?: MediaConstraints): Promise<string> {
    if (!Number.isFinite(duration) || duration < 1 || duration > 120) throw new BadRequestException('驱动音频目标时长无效');
    checkMediaRange(duration, media?.duration, '驱动音频时长');
    const key = createHash('sha256').update(JSON.stringify(['audio', ownerId, url, duration, media])).digest('hex');
    const cached = this.cache.get(key); if (cached && cached.expires > Date.now()) return cached.result;
    const result = this.adaptAudio(ownerId, url, duration, media);
    this.cache.set(key, { expires: Date.now() + 10 * 60000, result });
    while (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value!);
    try { return await result; } catch (e) { this.cache.delete(key); throw e; }
  }
  private async adaptAudio(ownerId: string, url: string, duration: number, media?: MediaConstraints) {
    const dir = await fs.mkdtemp(join(tmpdir(), 'studio-driving-audio-'));
    try {
      const input = join(dir, 'source'), output = join(dir, 'driving.wav');
      await fs.writeFile(input, await this.download(await this.assets.modelInputUrl(ownerId, url))); const source = await probeMedia(input);
      if (source.kind !== 'audio' || !source.duration || source.duration > duration + .05) throw new BadRequestException('配音超过视频时长或格式无效，请延长视频或重新配音');
      if (media?.accept?.length && !media.accept.some(v => ['audio/*', 'audio/wav', 'audio/x-wav'].includes(v))) throw new BadRequestException('当前通道不接受对齐后的WAV驱动音频');
      await execute(studioFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe', '-i', input, '-vn', '-af', 'apad', '-t', String(duration), '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', output], { timeout: 20000, maxBuffer: 65536, windowsHide: true });
      const buffer = await fs.readFile(output);
      if (buffer.length > Math.min(media?.maxBytes ?? 15 * 1024 * 1024, 15 * 1024 * 1024)) throw new BadRequestException('驱动音频超过模型大小限制');
      const asset = await this.assets.upload(ownerId, { buffer, mimetype: 'audio/wav', originalname: `driving-${duration}s.wav` });
      return this.assets.modelInputUrl(ownerId, asset.url);
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      throw new BadRequestException('驱动音频对齐失败，请检查配音素材是否可读取');
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  }
  async prepare(ownerId: string, url: string, media?: MediaConstraints): Promise<string> {
    if (media?.kind !== 'image' || ![media.width?.max, media.height?.max, media.resolution?.max].some(v => v !== undefined)) return this.assets.modelInputUrl(ownerId, url);
    const key = createHash('sha256').update(JSON.stringify([ownerId, url, media])).digest('hex');
    const cached = this.cache.get(key); if (cached && cached.expires > Date.now()) return cached.result;
    const result = this.adapt(ownerId, url, media);
    this.cache.set(key, { expires: Date.now() + 10 * 60000, result });
    while (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value!);
    try { return await result; } catch (error) { this.cache.delete(key); throw error; }
  }
  private async adapt(ownerId: string, url: string, media: MediaConstraints) {
    const dir = await fs.mkdtemp(join(tmpdir(), 'studio-reference-'));
    try {
      const input = join(dir, 'input'), source = await this.download(await this.assets.modelInputUrl(ownerId, url)); await fs.writeFile(input, source);
      const original = await probeMedia(input);
      if (original.kind !== 'image' || original.width! * original.height! > 40_000_000) throw new Error('参考图格式无效或像素总量过大');
      const target = referenceSize(original.width!, original.height!, media);
      // Keep transparency and unsupported formats intact. Large opaque references need not be multi-MB PNGs.
      const opaque = original.mime === 'image/jpeg' || original.mime === 'image/png' && source[25] === 2 && !source.includes(Buffer.from('tRNS'));
      const jpeg = opaque && source.length > 512 * 1024 && (!media.accept?.length || media.accept.some(v => ['image/jpeg', 'image/*'].includes(v)));
      if (target.width === original.width && target.height === original.height && !jpeg) return this.assets.modelInputUrl(ownerId, url);
      const extension = jpeg ? 'jpg' : 'png', output = join(dir, `reference.${extension}`);
      await execute(studioFfmpeg(), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe', '-i', input, '-vf', `scale=${target.width}:${target.height}`, ...(jpeg ? ['-q:v', '2'] : []), '-frames:v', '1', output], { timeout: 15000, maxBuffer: 65536, windowsHide: true });
      const buffer = await fs.readFile(output);
      if (buffer.length > Math.min(media.maxBytes ?? 60 * 1024 * 1024, 60 * 1024 * 1024)) throw new Error('适配后的参考图超过模型大小限制');
      const asset = await this.assets.upload(ownerId, { buffer, mimetype: jpeg ? 'image/jpeg' : 'image/png', originalname: `reference-${target.width}x${target.height}.${extension}` });
      return this.assets.modelInputUrl(ownerId, asset.url);
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('参考图适配失败，请检查素材能否读取，或上传符合模型尺寸要求的参考图');
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  }
}
