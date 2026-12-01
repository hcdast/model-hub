import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { InjectQueue, Process, Processor } from '@nestjs/bull';
import { Job, Queue } from 'bull';
import { Model } from 'mongoose';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { StudioRecord } from './studio.schema';
import { StudioService } from './studio.service';
import { ensure, semanticFingerprint, StudioDomainError } from './studio.domain';
import { WorkflowAssetService } from '../workflow/workflow-asset.service';
import { downloadDramaMedia, DramaMediaHttpError } from '../short-drama/drama-render.service';
import { StudioMix } from './studio.types';
import { DRAMA_RENDER_MAX_BYTES } from '../common/storage/asset-storage-limits';
import { studioFfmpeg, studioFfprobe } from './studio-media-tools';
import { finalShotIssue, speechMode } from './studio-quality';
import { StudioMediaCache } from './studio-media-cache';
import { voiceCharacter } from './studio-voice';

const exec = promisify(execFile), binary = studioFfmpeg;
interface RenderSnapshot { ownerId: string; projectId?: string; id: string; episodeId: string; revision: number; title: string; ratio: string; fingerprint: string; mix: StudioMix; music?: string; musicCandidateId?: string; mode?: 'preview' | 'final'; clips: { visual: string; visualCandidateId?: string; image: boolean; voice?: string; voiceCandidateId?: string; audioSource?: 'voice' | 'video'; duration: number; dialogue: string }[] }
const probeBinary = studioFfprobe;
const transientDownloadCodes = new Set(['ECONNRESET', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ERR_STREAM_PREMATURE_CLOSE']);
export function studioRenderFailureReason(e: unknown) {
  const error = e as NodeJS.ErrnoException;
  const known = ['素材下载超时', '素材下载失败，请检查链接是否已过期', '素材地址不可访问', '素材地址必须解析为公网地址', '素材链接不符合媒体下载要求'];
  return e instanceof ServiceUnavailableException || e instanceof StudioDomainError || e instanceof DramaMediaHttpError ? e.message : known.includes(error.message) ? error.message : transientDownloadCodes.has(error.code || '') ? `网络读取失败（${error.code}）` : '处理失败，请检查素材编码及 FFmpeg 配置';
}
export async function saveRenderProgress(save: () => PromiseLike<unknown>) {
  for (let attempt = 0; ; attempt++) {
    try { return await save(); }
    catch (error) {
      if (attempt >= 2 || !/^Mongo(?:Network|ServerSelection|PoolCleared)/.test((error as Error).name)) throw error;
      await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
}
/** Retry only transport failures, sharing a bounded deadline across all attempts. */
export async function downloadStudioMedia(url: string) {
  const deadline = Date.now() + 180000;
  for (let attempt = 0; ; attempt++) {
    try { return await downloadDramaMedia(url, 0, Math.min(deadline, Date.now() + 120000)); }
    catch (error) {
      const e = error as NodeJS.ErrnoException;
      if (!(transientDownloadCodes.has(e.code || '') || e.message === '素材下载超时') || attempt >= 2 || Date.now() >= deadline) throw error;
    }
  }
}
export function subtitleText(clips: { duration: number; dialogue: string }[]) {
  const time = (s: number) => { const ms = Math.round(s * 1000); return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor(ms / 60000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };
  let cursor = 0, index = 0;
  return clips.map(c => { const start = cursor; cursor += c.duration; return c.dialogue.trim() ? `${++index}\n${time(start)} --> ${time(cursor)}\n${c.dialogue.replace(/\r/g, '').replace(/\n\n+/g, '\n')}\n` : ''; }).filter(Boolean).join('\n');
}
@Injectable()
@Processor('drama-studio-render')
export class StudioRenderService {
  private readonly mediaCache = new StudioMediaCache();
  constructor(@InjectModel(StudioRecord.name) private readonly records: Model<StudioRecord>, private readonly studio: StudioService, private readonly assets: WorkflowAssetService, @InjectQueue('drama-studio-render') private readonly queue: Queue<RenderSnapshot>) {}
  async capabilities() { try { await Promise.all([exec(binary(), ['-version'], { timeout: 5000, windowsHide: true }), exec(probeBinary(), ['-version'], { timeout: 5000, windowsHide: true })]); return { mp4: process.env.DRAMA_EXPORT_ENABLED !== 'false', subtitles: 'srt' }; } catch { return { mp4: false, subtitles: 'srt', reason: '成片服务未配置 FFmpeg / FFprobe，可先下载分镜清单和字幕' }; } }
  async start(ownerId: string, projectId: string, episodeId: string, revision: number, requestId: string, mode: 'preview' | 'final' = 'final') {
    const id = `${projectId}-${requestId}`, existing = await this.records.findOne({ id, ownerId, kind: 'export' }).lean();
    if (existing) { ensure(existing.data.snapshot.episodeId === episodeId && (existing.data.snapshot.mode || 'preview') === mode, '导出请求已用于其他剧集或模式，请重新发起'); if (existing.status === 'queued') await this.queue.add(existing.data.snapshot, { jobId: id, attempts: 1, removeOnComplete: 100, removeOnFail: 100 }); return this.view(existing); }
    if (!(await this.capabilities()).mp4) throw new ServiceUnavailableException('成片服务不可用，请管理员配置 FFmpeg');
    const p = await this.studio.find(ownerId, projectId); ensure(p.revision === revision, '工程已更新，请重新导出');
    const episode = p.episodes.find(e => e.id === episodeId); ensure(episode, '剧集不存在');
    const shots = p.shots.filter(s => s.episodeId === episodeId && !s.dialogueTrial).sort((a, b) => a.order - b.order); ensure(shots.length > 0 && shots.length <= 120, '每次导出需包含 1–120 镜头');
    const clips: RenderSnapshot['clips'] = [];
    const media = async (nodeId: string, required: boolean) => { const n = p.nodes.find(n => n.id === nodeId)!; ensure(!n.needsReview, `${n.name}需要复核后才能导出`); if (!n.selectedCandidateId) { ensure(!required, `请先选用${n.name}的素材`); return undefined; } const c = await this.studio.record(ownerId, n.selectedCandidateId, 'candidate', projectId); ensure(c.status === 'succeeded' && c.data.url, '所选素材不可用'); ensure(c.data.assetId || c.data.archive?.url, `“${n.name}”尚未保存到平台，请在候选中重试保存素材后导出`); return (c.data.archive?.url || c.data.url) as string; };
    for (const shot of shots) {
      if (mode === 'final') { const issue = finalShotIssue(p, shot); ensure(!issue, `镜头“${shot.title}”：${issue}`); }
      ensure(!shot.needsReview, `请先复核镜头“${shot.title}”`);
      const video = p.nodes.find(n => n.id === shot.videoNodeId)!, voice = p.nodes.find(n => n.id === shot.voiceNodeId)!;
      const role = voiceCharacter(p, voice);
      if (mode === 'final' && shot.dialogue && role) {
        const profile = role.voiceProfile, sample = p.nodes.find(n => n.id === profile?.sampleNodeId);
        ensure(profile?.approvedCandidateId && sample?.selectedCandidateId === profile.approvedCandidateId && !sample.needsReview, `角色“${role.name}”尚未确认当前声音选角`);
        ensure(voice.selectedCandidateId, `镜头“${shot.title}”缺少已选角色配音`);
        const c = await this.studio.record(ownerId, voice.selectedCandidateId, 'candidate', projectId);
        ensure(!voice.needsReview && c.data.voiceBinding?.characterId === role.id && c.data.voiceBinding?.sampleCandidateId === profile.approvedCandidateId, `镜头“${shot.title}”的配音不是当前角色选角，请重新制作`);
      }
      if (video.selectedCandidateId) {
        const candidate = await this.studio.record(ownerId, video.selectedCandidateId, 'candidate', projectId);
        if (candidate.data.audioBinding) ensure(candidate.data.audioBinding.nodeId === voice.id && candidate.data.audioBinding.candidateId === voice.selectedCandidateId, `镜头“${shot.title}”的驱动配音已变化，请重新生成视频`);
        if(mode==='final' && speechMode(shot)==='dialogue') ensure(candidate.data.audioBinding?.nodeId===voice.id && candidate.data.audioBinding?.candidateId===voice.selectedCandidateId,`镜头“${shot.title}”未绑定当前最终配音，请重新制作并验收口型`);
      }
      const visual = await media(video.selectedCandidateId ? shot.videoNodeId : shot.imageNodeId, true);
      clips.push({ visual: visual!, visualCandidateId: p.nodes.find(n => n.id === (video.selectedCandidateId ? shot.videoNodeId : shot.imageNodeId))!.selectedCandidateId, image: !video.selectedCandidateId, audioSource: shot.audioSource || 'voice', voice: shot.audioSource === 'video' ? undefined : await media(shot.voiceNodeId, false), voiceCandidateId: shot.audioSource === 'video' ? undefined : voice.selectedCandidateId, duration: shot.duration, dialogue: shot.dialogue });
    }
    ensure(clips.reduce((sum, c) => sum + c.duration, 0) <= 1800, '单集成片最长 30 分钟');
    const music = episode.mix.musicNodeId ? await media(episode.mix.musicNodeId, true) : undefined;
    const snapshot: RenderSnapshot = { id, ownerId, projectId, episodeId, revision, mode, title: `${p.title}-${episode.title}${mode === 'preview' ? '（分镜预览）' : ''}`, ratio: p.settings.ratio, fingerprint: semanticFingerprint(p), mix: episode.mix, music, musicCandidateId: p.nodes.find(n => n.id === episode.mix.musicNodeId)?.selectedCandidateId, clips };
    try { await this.records.create({ id, ownerId, kind: 'export', projectId, status: 'queued', data: { snapshot, srt: subtitleText(clips), progress: 0 } }); } catch (e) { if ((e as any).code !== 11000) throw e; }
    await this.queue.add(snapshot, { jobId: id, attempts: 1, removeOnComplete: 100, removeOnFail: 100 }); return { id, episodeId, revision, title: snapshot.title, status: 'queued', progress: 0 };
  }
  private view(r: StudioRecord) { return { id: r.id, episodeId: r.data.snapshot.episodeId, revision: r.data.snapshot.revision, title: r.data.snapshot.title, status: r.status, progress: r.data.progress, url: r.data.url, srt: r.data.srt, error: r.data.error, fingerprint: r.data.snapshot.fingerprint }; }
  async list(ownerId: string, projectId: string) {
    await this.studio.find(ownerId, projectId);
    const records = await this.records.find({ ownerId, projectId, kind: 'export' }).sort({ createdAt: -1 }).limit(20).lean();
    await Promise.all(records.filter(r => ['queued', 'rendering'].includes(r.status)).map(async r => {
      const job = await this.queue.getJob(r.id);
      if (job && await job.getState() === 'failed') {
        const error = '合成任务已中断，请重新导出；已选素材保持不变。';
        const result = await this.records.updateOne({ ownerId, id: r.id, kind: 'export', status: { $in: ['queued', 'rendering'] } }, { $set: { status: 'failed', 'data.error': error } });
        if (result.modifiedCount) { r.status = 'failed'; r.data.error = error; }
      }
    }));
    return records.map(r => this.view(r));
  }
  @Process({ concurrency: 1 })
  async render(job: Job<RenderSnapshot>) {
    const snapshot = job.data, dir = await fs.mkdtemp(join(tmpdir(), 'studio-render-'));
    const update = (values: any) => saveRenderProgress(() => this.records.updateOne({ id: snapshot.id, ownerId: snapshot.ownerId }, { $set: values }));
    let downloaded = 0, phase = '合成初始化';
    const download = async (url: string, name: string, candidateId?: string) => { const readable = candidateId && snapshot.projectId ? await this.studio.candidateReadUrl(snapshot.ownerId, snapshot.projectId, candidateId) : await this.assets.modelInputUrl(snapshot.ownerId, url); const buffer = await this.mediaCache.read(snapshot.ownerId, url, () => downloadStudioMedia(readable)); downloaded += buffer.length; ensure(downloaded <= 512 * 1024 * 1024, '本次导出引用素材超过 512 MiB，请压缩素材或拆分剧集'); await fs.writeFile(join(dir, name), buffer); };
    const run = (args: string[]) => exec(binary(), ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], { cwd: dir, windowsHide: true, timeout: 180000, maxBuffer: 1024 * 1024 });
    try {
      await update({ status: 'rendering' }); const [w, h] = snapshot.ratio === '16:9' ? [1280, 720] : snapshot.ratio === '1:1' ? [720, 720] : [720, 1280];
      // Validate and persist every selected source before spending time encoding any clip.
      for (let i = 0; i < snapshot.clips.length; i++) {
        const c = snapshot.clips[i]; phase = `第 ${i + 1} 镜素材归档与读取`;
        await download(c.visual, `visual-${i}.media`, c.visualCandidateId);
        if (c.voice) await download(c.voice, `voice-${i}.media`, c.voiceCandidateId);
      }
      if (snapshot.music) { phase = '背景音乐读取'; await download(snapshot.music, 'music.media', snapshot.musicCandidateId); }
      for (let i = 0; i < snapshot.clips.length; i++) {
        const c = snapshot.clips[i]; phase = `第 ${i + 1} 镜配音检查`;
        if (c.voice) { const probe = await exec(probeBinary(), ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries', 'format=duration', '-of', 'json', `voice-${i}.media`], { cwd: dir, timeout: 10000, windowsHide: true }); const seconds = Number(JSON.parse(probe.stdout).format?.duration); ensure(Number.isFinite(seconds) && seconds <= c.duration + .2, `镜头 ${i + 1} 的旁白超过 ${c.duration} 秒，请延长镜头或重新制作配音`); }
        phase = `第 ${i + 1} 镜视频检查`;
        const probe = c.image ? undefined : await exec(probeBinary(), ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries', 'stream=codec_type,duration:format=duration', '-of', 'json', `visual-${i}.media`], { cwd: dir, timeout: 10000, windowsHide: true });
        const info = probe ? JSON.parse(probe.stdout) : undefined;
        if (snapshot.mode === 'final' && !c.image) { const seconds = Number(info?.streams?.find((s: any) => s.codec_type === 'video')?.duration || info?.format?.duration); ensure(Number.isFinite(seconds) && seconds + .25 >= c.duration, `镜头 ${i + 1} 的动态视频不足目标时长，请延长生成或调整剪辑，禁止冻结补尾`); }
        const originalAudio = !c.voice && !!info?.streams?.some((s: any) => s.codec_type === 'audio');
        if (c.audioSource === 'video') ensure(originalAudio, `镜头 ${i + 1} 没有视频原声，请检查生成结果或改用对应配音`);
        phase = `第 ${i + 1} 镜编码`;
        const input = [...(c.image ? ['-loop', '1'] : []), '-protocol_whitelist', 'file,pipe', '-i', `visual-${i}.media`, ...(c.voice ? ['-protocol_whitelist', 'file,pipe', '-i', `voice-${i}.media`] : originalAudio ? [] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'])];
        await run([...input, '-map', '0:v:0', '-map', originalAudio ? '0:a:0' : '1:a:0', '-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25,tpad=stop_mode=clone:stop_duration=120`, '-af', `volume=${(c.voice ? snapshot.mix.voiceVolume : snapshot.mix.originalVolume) / 100},apad`, '-t', String(c.duration), '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', `clip-${i}.mkv`]);
        await update({ 'data.progress': Math.floor((i + 1) / snapshot.clips.length * 90) });
      }
      phase = '片段拼接';
      await fs.writeFile(join(dir, 'clips.txt'), snapshot.clips.map((_, i) => `file 'clip-${i}.mkv'`).join('\n'));
      // Encode AAC once after joining: per-clip AAC padding shifts later cuts and subtitles.
      await run(['-protocol_whitelist', 'file,pipe', '-f', 'concat', '-safe', '1', '-i', 'clips.txt', '-c:v', 'copy', '-c:a', 'aac', '-t', String(snapshot.clips.reduce((sum, c) => sum + c.duration, 0)), '-movflags', '+faststart', 'output.mp4']);
      if (snapshot.music) { await run(['-protocol_whitelist', 'file,pipe', '-i', 'output.mp4', '-stream_loop', '-1', '-protocol_whitelist', 'file,pipe', '-i', 'music.media', '-filter_complex', `[1:a]volume=${snapshot.mix.musicVolume / 100}[music];[0:a][music]amix=inputs=2:duration=first:normalize=0[a]`, '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-movflags', '+faststart', 'mixed.mp4']); }
      phase = '成片保存';
      ensure((await fs.stat(join(dir, snapshot.music ? 'mixed.mp4' : 'output.mp4'))).size <= DRAMA_RENDER_MAX_BYTES, '合成文件过大，请拆分剧集后导出');
      const asset = await this.assets.upload(snapshot.ownerId, { buffer: await fs.readFile(join(dir, snapshot.music ? 'mixed.mp4' : 'output.mp4')), mimetype: 'video/mp4', originalname: `${snapshot.title}.mp4` }, 'drama-render');
      await update({ status: 'succeeded', 'data.progress': 100, 'data.url': asset.url, 'data.assetId': asset.id });
    } catch (e) {
      await update({ status: 'failed', 'data.error': `${phase}：${studioRenderFailureReason(e)}` }); throw new Error('Studio render failed');
    }
    finally { await fs.rm(dir, { recursive: true, force: true }); }
  }
}
