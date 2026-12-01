import { downloadStudioMedia } from './studio.render';
import { downloadDramaMedia } from '../short-drama/drama-render.service';

jest.mock('../short-drama/drama-render.service', () => ({ downloadDramaMedia: jest.fn() }));
const download = downloadDramaMedia as jest.Mock;
describe('Studio media transport recovery', () => {
  beforeEach(() => download.mockReset());
  it('recovers a reset connection with the same bounded public downloader', async () => {
    download.mockRejectedValueOnce(Object.assign(new Error('reset'), { code: 'ECONNRESET' })).mockResolvedValueOnce(Buffer.from('video'));
    await expect(downloadStudioMedia('https://media.example/video')).resolves.toEqual(Buffer.from('video'));
    expect(download).toHaveBeenCalledTimes(2);
    expect(download.mock.calls.every(([url, redirects, deadline]) => url === 'https://media.example/video' && redirects === 0 && deadline <= Date.now() + 120000)).toBe(true);
  });
  it('stops after three transport failures', async () => {
    download.mockRejectedValue(new Error('素材下载超时'));
    await expect(downloadStudioMedia('https://media.example/video')).rejects.toThrow('素材下载超时');
    expect(download).toHaveBeenCalledTimes(3);
  });
  it.each(['素材地址必须解析为公网地址', '素材下载失败，请检查链接是否已过期', '单个素材超过 60 MiB 下载限制'])('does not retry policy, expired or oversized media: %s', async message => {
    download.mockRejectedValue(new Error(message));
    await expect(downloadStudioMedia('https://media.example/video')).rejects.toThrow(message);
    expect(download).toHaveBeenCalledTimes(1);
  });
});
