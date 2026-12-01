import { StudioMediaCache } from './studio-media-cache';

describe('Studio media retry cache', () => {
  it('reuses validated bytes across exports without sharing between owners', async () => {
    const cache = new StudioMediaCache(), download = jest.fn(async () => Buffer.from('media'));
    await cache.read('a', 'https://example.com/video', download);
    await cache.read('a', 'https://example.com/video', download);
    expect(download).toHaveBeenCalledTimes(1);
    await cache.read('b', 'https://example.com/video', download);
    expect(download).toHaveBeenCalledTimes(2);
  });
  it('evicts the least recently used item when bounded capacity is reached', async () => {
    const cache = new StudioMediaCache(4), download = jest.fn(async (_url: string) => Buffer.alloc(2));
    await cache.read('a', 'one', download); await cache.read('a', 'two', download); await cache.read('a', 'one', download);
    await cache.read('a', 'three', download); await cache.read('a', 'two', download);
    expect(download.mock.calls.map(args => args[0])).toEqual(['one', 'two', 'three', 'two']);
  });
  it('expires cached bytes and does not cache failed or oversized downloads', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(0), cache = new StudioMediaCache(2, 10);
    const download = jest.fn(async () => Buffer.alloc(2));
    try {
      await cache.read('a', 'one', download); now.mockReturnValue(11); await cache.read('a', 'one', download);
      expect(download).toHaveBeenCalledTimes(2);
      const failed = jest.fn(async () => { throw Error('unavailable'); });
      await expect(cache.read('a', 'bad', failed)).rejects.toThrow('unavailable');
      await expect(cache.read('a', 'bad', failed)).rejects.toThrow('unavailable'); expect(failed).toHaveBeenCalledTimes(2);
      const large = jest.fn(async () => Buffer.alloc(3));
      await cache.read('a', 'large', large); await cache.read('a', 'large', large); expect(large).toHaveBeenCalledTimes(2);
    } finally { now.mockRestore(); }
  });
});
