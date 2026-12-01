import { saveRenderProgress, studioRenderFailureReason, StudioRenderService } from './studio.render';
import { DramaMediaHttpError } from '../short-drama/drama-render.service';
import { addShot, applyCommands, newProject } from './studio.domain';
import * as mediaDownload from '../short-drama/drama-render.service';

describe('Studio render quality and sound routing', () => {
  it('archives and checks all selected sources before encoding the first clip', async () => {
    const records = { updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }) };
    const read = jest.fn().mockResolvedValueOnce('https://platform.example/signed-first').mockRejectedValueOnce(new DramaMediaHttpError(403));
    const assets = { upload: jest.fn() };
    const service = new StudioRenderService(records as any, { candidateReadUrl: read } as any, assets as any, {} as any);
    const download = jest.spyOn(mediaDownload, 'downloadDramaMedia').mockResolvedValue(Buffer.from('deliberately invalid video; must not encode yet'));
    try {
      await expect(service.render({ data: { id: 'export', ownerId: 'alice', projectId: 'project', ratio: '9:16', mix: {}, clips: [{ visual: 'https://provider.example/old-1', visualCandidateId: 'one', duration: 5 }, { visual: 'https://provider.example/old-2', visualCandidateId: 'two', duration: 5 }] } } as any)).rejects.toThrow('Studio render failed');
      expect(read.mock.calls).toEqual([['alice', 'project', 'one'], ['alice', 'project', 'two']]);
      expect(download.mock.calls[0][0]).toBe('https://platform.example/signed-first');
      expect(records.updateOne).toHaveBeenLastCalledWith(expect.objectContaining({ ownerId: 'alice', id: 'export' }), { $set: { status: 'failed', 'data.error': expect.stringContaining('第 2 镜素材归档与读取：素材服务拒绝访问') } });
      expect(assets.upload).not.toHaveBeenCalled();
    } finally { download.mockRestore(); }
  });
  it('preserves safe HTTP diagnostics while hiding arbitrary provider or encoder errors', () => {
    expect(studioRenderFailureReason(new DramaMediaHttpError(403))).toContain('拒绝访问');
    expect(studioRenderFailureReason(new DramaMediaHttpError(403))).toContain('HTTP 403');
    expect(studioRenderFailureReason(new Error('https://private.example/video?token=secret'))).not.toContain('secret');
    expect(studioRenderFailureReason(new Error('素材服务拒绝访问 secret'))).not.toContain('secret');
  });
  it('retries transient Mongo progress writes without retrying validation failures', async () => {
    const network = Object.assign(new Error('temporary connection loss'), { name: 'MongoNetworkError' });
    const save = jest.fn().mockRejectedValueOnce(network).mockResolvedValue({ modifiedCount: 1 });
    await expect(saveRenderProgress(save)).resolves.toEqual({ modifiedCount: 1 });
    expect(save).toHaveBeenCalledTimes(2);
    const invalid = jest.fn().mockRejectedValue(new Error('invalid state'));
    await expect(saveRenderProgress(invalid)).rejects.toThrow('invalid state');
    expect(invalid).toHaveBeenCalledTimes(1);
  });
  it('reconciles a failed queue job when its final database write was lost', async () => {
    const rows = ['rendering', 'queued', 'succeeded'].map((status, index) => ({ id: String(index), status, data: { snapshot: { episodeId: 'episode', revision: 1 }, progress: 30 } }));
    const records = { find: () => ({ sort: () => ({ limit: () => ({ lean: async () => rows }) }) }), updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }) };
    const queue = { getJob: jest.fn(async (id: string) => ({ getState: async () => id === '0' ? 'failed' : 'active' })) };
    const service = new StudioRenderService(records as any, { find: async () => ({}) } as any, {} as any, queue as any);
    const result = await service.list('owner', 'project');
    expect(result.map(r => r.status)).toEqual(['failed', 'queued', 'succeeded']);
    expect(result[0].error).toContain('重新导出');
    expect(queue.getJob).not.toHaveBeenCalledWith('2');
    expect(records.updateOne).toHaveBeenCalledWith(expect.objectContaining({ ownerId: 'owner', id: '0', status: { $in: ['queued', 'rendering'] } }), expect.anything());
  });
  function fixture() {
    let p = newProject('试拍'); const s = addShot(p, p.episodes[0].id, '镜头'); s.dialogue = '你好';
    p.nodes.find(n => n.id === s.imageNodeId)!.selectedCandidateId = 'image';
    p.nodes.find(n => n.id === s.voiceNodeId)!.selectedCandidateId = 'voice';
    const values: any[] = [], records = { findOne: () => ({ lean: async () => undefined }), create: async (value: any) => values.push(value) };
    const studio = { find: async () => p, record: async (_owner: string, id: string) => ({ status: 'succeeded', data: { assetId: id, url: `https://media.example/${id}`, ...(id === 'video' ? { audioBinding: { nodeId: s.voiceNodeId, candidateId: 'voice' } } : {}) } }) };
    const queue = { add: jest.fn(async () => undefined) };
    const service = new StudioRenderService(records as any, studio as any, {} as any, queue as any); jest.spyOn(service, 'capabilities').mockResolvedValue({ mp4: true, subtitles: 'srt' });
    return { service, s, values, queue, p, ready: () => { p.nodes.find(n => n.id === s.videoNodeId)!.selectedCandidateId = 'video'; s.audioSource = 'video'; p = applyCommands(p, [{ type: 'shot.performance.accept', shotId: s.id, checks: { identity: true, composition: true, motion: true, voice: true, lipSync: true } }]); return p; } };
  }
  it('rejects image fallback for final delivery but explicitly allows storyboard preview', async () => {
    const f = fixture(); await expect(f.service.start('owner', f.p.id, f.s.episodeId, 0, 'final')).rejects.toThrow('缺少动态视频');
    expect(f.queue.add).not.toHaveBeenCalled();
    await f.service.start('owner', f.p.id, f.s.episodeId, 0, 'preview', 'preview');
    expect(f.values[0].data.snapshot).toMatchObject({ mode: 'preview', clips: [{ image: true }] });
  });
  it('preserves audio-driven video sound and refuses a different selected dubbing', async () => {
    const f = fixture(), p = f.ready(); await f.service.start('owner', p.id, f.s.episodeId, 0, 'final');
    expect(f.values[0].data.snapshot.clips[0]).toMatchObject({ image: false, audioSource: 'video', voice: undefined });
    p.nodes.find(n => n.id === f.s.voiceNodeId)!.selectedCandidateId = 'new-voice';
    await expect(f.service.start('owner', p.id, f.s.episodeId, 0, 'another', 'preview')).rejects.toThrow('驱动配音已变化');
  });
  it('excludes unfinished dialogue trials from the exported edit', async () => {
    const f=fixture(); const trial=addShot(f.p,f.s.episodeId,'未完成的试拍');trial.dialogueTrial=true;trial.needsReview=true;
    await f.service.start('owner',f.p.id,f.s.episodeId,0,'preview','preview');
    expect(f.values[0].data.snapshot.clips).toHaveLength(1);
    expect(f.values[0].data.snapshot.clips[0].dialogue).toBe('你好');
  });
  it('does not enqueue an export when the provider succeeded but durable media was not saved', async () => {
    const f = fixture();
    (f.service as any).studio.record = async () => ({ status: 'succeeded', data: { url: 'https://provider.example/not-archived' } });
    await expect(f.service.start('owner', f.p.id, f.s.episodeId, 0, 'preview', 'preview')).rejects.toThrow('尚未保存到平台');
    expect(f.queue.add).not.toHaveBeenCalled(); expect(f.values).toHaveLength(0);
  });
});
