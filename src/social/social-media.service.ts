import { BadRequestException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHash } from 'crypto';
import { promises as fs, existsSync } from 'fs';
import { join, resolve, sep } from 'path';
import { tmpdir } from 'os';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { APP_CONFIG } from '../config/config.module';
import { AppConfig } from '../config/interfaces/config.interface';
import { WorkflowAsset } from '../database/schemas/workflow-asset.schema';
import { WorkflowAssetService } from '../workflow/workflow-asset.service';
import { downloadSocialMedia } from './social-download';
import { dramaMediaMime } from '../short-drama/drama-media';
import { MediaSnapshot, SocialError } from './social.types';

const execute = promisify(execFile);
export const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
export const socialMediaTools = () => ({
  ffmpeg: process.env.SOCIAL_FFMPEG_PATH || process.env.DRAMA_FFMPEG_PATH || 'ffmpeg',
  ffprobe: process.env.SOCIAL_FFPROBE_PATH || process.env.DRAMA_FFPROBE_PATH || 'ffprobe',
});

@Injectable()
export class SocialMediaService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig,
    @InjectModel(WorkflowAsset.name) private readonly assets: Model<WorkflowAsset>,
    private readonly storage: WorkflowAssetService) {}

  async read(url: string): Promise<Buffer> {
    const parsed = new URL(url);
    const hosts = this.config.social?.mediaHosts || [];
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !hosts.includes(parsed.hostname)) {
      throw new BadRequestException('发布素材必须位于已配置的 HTTPS 存储域名');
    }
    // 下载器在每次跳转和建立连接时校验、固定公网 IP，并限制大小及总耗时。
    try { return await downloadSocialMedia(url, hosts, Math.min(this.config.social?.maxMediaBytes || 128 * 1024 * 1024, 128 * 1024 * 1024)); }
    catch { throw new SocialError('retryable', 'MEDIA_DOWNLOAD', '素材下载失败、链接过期或超过大小限制'); }
  }

  async inspect(ownerId: string, id: string): Promise<MediaSnapshot> {
    const asset = await this.assets.findOne({ ownerId, id }).lean();
    if (!asset || !['image', 'video'].includes(asset.kind)) throw new BadRequestException('请选择自己已保存的图片或视频素材');
    const data = await this.read(asset.url);
    const kind = asset.kind as 'image' | 'video';
    let mimeType: string;
    try { mimeType = dramaMediaMime(data, kind); } catch { throw new BadRequestException('素材文件内容无效'); }
    if (!['video/mp4', 'image/jpeg', 'image/png'].includes(mimeType)) throw new BadRequestException('发布仅接受 MP4、JPEG 和 PNG，请先转换格式');
    const measured = await this.withFile(data, async (dir) => {
      try {
        const result = await execute(socialMediaTools().ffprobe,
          ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries', 'stream=codec_type,codec_name,width,height:format=duration', '-of', 'json', 'input.media'],
          { cwd: dir, timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true });
        const info = JSON.parse(result.stdout);
        const stream = info.streams?.find((s: { codec_type: string }) => s.codec_type === 'video');
        if (!(stream?.width > 0 && stream.height > 0)) throw new Error();
        const seconds = kind === 'video' ? Number(info.format?.duration) : undefined;
        if (kind === 'video' && (!seconds || !Number.isFinite(seconds) || seconds > 900 || stream.codec_name !== 'h264')) throw new BadRequestException('视频须为 H.264 MP4，时长不超过 15 分钟');
        return { width: stream.width as number, height: stream.height as number, seconds };
      } catch (e) {
        if (e instanceof BadRequestException) throw e;
        throw new ServiceUnavailableException('媒体检查失败，请检查 FFprobe 和素材完整性');
      }
    });
    return { id, name: asset.name, kind, url: asset.url, mimeType, sha256: digest(data), size: data.length, ...measured,
      workflowId: asset.workflowId, runId: asset.runId, nodeId: asset.nodeId,
      aiGenerated: asset.aiGenerated === true || !!asset.runId || ['output-reference', 'drama-render', 'drama-archive'].includes(asset.source) };
  }

  async freeze(ownerId: string, media: MediaSnapshot, aiGenerated: boolean): Promise<MediaSnapshot> {
    let data = await this.read(media.url);
    if (digest(data) !== media.sha256) throw new BadRequestException('素材已变化，请重新检查');
    if (aiGenerated) {
      data = await this.withFile(data, async dir => {
        const font = [process.env.SOCIAL_FONT_FILE, 'C:/Windows/Fonts/msyh.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'].find((p): p is string => !!p && existsSync(p));
        if (!font) throw new ServiceUnavailableException('AI 内容标识字体未配置');
        await fs.copyFile(font, join(dir, 'label-font.ttf'));
        const ext = media.kind === 'video' ? 'mp4' : media.mimeType === 'image/png' ? 'png' : 'jpg';
        const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe', '-i', 'input.media',
          '-vf', "drawtext=fontfile=label-font.ttf:text='AI generated':fontsize=h/28:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=8:x=16:y=16",
          '-metadata', `comment=${JSON.stringify({ aiGenerated: true, provider: 'Model-Hub', sourceId: media.id })}`];
        if (media.kind === 'video') args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac', '-movflags', '+faststart+use_metadata_tags');
        else args.push('-frames:v', '1');
        args.push(`output.${ext}`);
        try {
          await execute(socialMediaTools().ffmpeg, args, { cwd: dir, timeout: 180000, maxBuffer: 1024 * 1024, windowsHide: true });
          return await fs.readFile(join(dir, `output.${ext}`));
        } catch { throw new ServiceUnavailableException('AI 内容标识处理失败，请检查 FFmpeg 配置'); }
      });
    }
    const asset = await this.storage.upload(ownerId, { buffer: data, mimetype: media.mimeType, originalname: `发布副本-${media.name}` }, 'social-publish');
    await this.assets.updateOne({ id: asset.id, ownerId }, { $set: { aiGenerated: aiGenerated || media.aiGenerated === true } });
    // 独立存储对象固定已确认的字节内容，队列不依赖源素材是否仍存在。
    return { ...media, id: asset.id, url: asset.url, size: data.length, sha256: digest(data), aiGenerated: aiGenerated || media.aiGenerated === true };
  }

  async verified(media: MediaSnapshot): Promise<Buffer> {
    const data = await this.read(media.url);
    if (digest(data) !== media.sha256) throw new SocialError('invalid', 'MEDIA_CHANGED', '发布副本内容已变化，已阻止发布');
    return data;
  }

  private async withFile<T>(data: Buffer, fn: (dir: string) => Promise<T>): Promise<T> {
    const dir = await fs.mkdtemp(join(tmpdir(), 'modelhub-social-'));
    try { await fs.writeFile(join(dir, 'input.media'), data); return await fn(dir); }
    finally {
      const root = resolve(tmpdir()); const target = resolve(dir);
      if (target.startsWith(root + sep) && target.includes('modelhub-social-')) await fs.rm(target, { recursive: true, force: true });
    }
  }
}
