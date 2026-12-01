import { StudioArchiveService } from './studio-archive.service';
import { downloadDramaMedia, DramaMediaHttpError } from '../short-drama/drama-render.service';

jest.mock('../short-drama/drama-render.service', () => ({ ...jest.requireActual('../short-drama/drama-render.service'), downloadDramaMedia: jest.fn() }));
const download = downloadDramaMedia as jest.Mock;
describe('Durable generated studio media', () => {
  function fixture() {
    const row: any = { id: 'candidate', ownerId: 'alice', projectId: 'project', status: 'succeeded', kind: 'candidate', data: { url: 'https://provider.example/video.mp4', media: 'video', audioBinding: { candidateId: 'voice' } } };
    const records = { findOne: jest.fn(filter => ({ lean: async () => filter.ownerId === row.ownerId && filter.projectId === row.projectId && filter.id === row.id ? row : null })), updateOne: jest.fn(async (_filter, update) => { for (const [key, value] of Object.entries(update.$set)) { if (key === 'data.archive') row.data.archive = value; else if (key === 'data.archive.status') (row.data.archive ||= {}).status = value; else if (key === 'data.archive.error') (row.data.archive ||= {}).error = value; } }) };
    const assets = { modelInputUrl: jest.fn(async (_owner, url) => url === 'https://platform.example/saved.mp4' ? 'https://origin.example/signed' : url), upload: jest.fn(async () => ({ id: 'asset', url: 'https://platform.example/saved.mp4' })) };
    const queue = { add: jest.fn() };
    const service = new StudioArchiveService(records as any, assets as any, queue as any);
    return { service, row, records, assets, queue };
  }
  beforeEach(() => { download.mockReset(); const bytes = Buffer.alloc(32); bytes.write('ftyp', 4); download.mockResolvedValue(bytes); });
  it('persists valid generated media once and serves the owned signed copy after a service restart', async () => {
    const f = fixture();
    await Promise.all([f.service.ensure('alice', 'project', 'candidate'), f.service.ensure('alice', 'project', 'candidate')]);
    expect(f.assets.upload).toHaveBeenCalledTimes(1);
    expect(f.assets.upload).toHaveBeenCalledWith('alice', expect.objectContaining({ mimetype: 'video/mp4' }), 'drama-archive');
    const restarted = new StudioArchiveService(f.records as any, f.assets as any, f.queue as any);
    download.mockRejectedValue(new DramaMediaHttpError(403));
    expect(await restarted.readable('alice', 'project', 'candidate')).toBe('https://origin.example/signed');
    expect(download).toHaveBeenCalledTimes(1);
    expect(f.row.data.url).toBe('https://provider.example/video.mp4');
    expect(f.row.data.audioBinding).toEqual({ candidateId: 'voice' });
  });
  it('rejects a foreign owner or project before downloading or signing anything', async () => {
    const f = fixture();
    await expect(f.service.readable('bob', 'project', 'candidate')).rejects.toThrow('没有可归档');
    await expect(f.service.readable('alice', 'other-project', 'candidate')).rejects.toThrow('没有可归档');
    expect(download).not.toHaveBeenCalled(); expect(f.assets.modelInputUrl).not.toHaveBeenCalled();
  });
  it('keeps a generated result on HTTP 403 and allows retry without another paid generation', async () => {
    const f = fixture(); download.mockRejectedValueOnce(new DramaMediaHttpError(403));
    await expect(f.service.ensure('alice', 'project', 'candidate')).rejects.toThrow('HTTP 403');
    expect(f.row.status).toBe('succeeded'); expect(f.row.data.archive).toMatchObject({ status: 'failed', error: expect.stringContaining('HTTP 403') });
    expect(f.assets.upload).not.toHaveBeenCalled();
    await expect(f.service.ensure('alice', 'project', 'candidate')).resolves.toBe('https://platform.example/saved.mp4');
  });
  it('does not archive invalid file bytes or expose raw downloader secrets', async () => {
    const f = fixture(); download.mockResolvedValueOnce(Buffer.from('<html>error</html>'));
    await expect(f.service.ensure('alice', 'project', 'candidate')).rejects.toThrow('素材尚未保存');
    expect(f.assets.upload).not.toHaveBeenCalled();
    download.mockRejectedValueOnce(new Error('https://secret.example?token=secret'));
    await expect(f.service.ensure('alice', 'project', 'candidate')).rejects.not.toThrow('token');
    expect(f.row.data.archive.error).not.toContain('secret');
  });
  it('queues idempotent archival and does not copy uploaded or already archived assets', async () => {
    const f = fixture(); await f.service.enqueue(f.row);
    expect(f.queue.add).toHaveBeenCalledWith({ ownerId: 'alice', projectId: 'project', candidateId: 'candidate' }, expect.objectContaining({ jobId: 'candidate', attempts: 3 }));
    f.row.data.assetId = 'uploaded'; await f.service.enqueue(f.row);
    expect(await f.service.ensure('alice', 'project', 'candidate')).toBe(f.row.data.url);
    expect(download).not.toHaveBeenCalled(); expect(f.queue.add).toHaveBeenCalledTimes(1);
  });
});
